//! Read-only, ID-based immutable blobs. No filesystem path is accepted from reasoning.
use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct RetrievalLimits {
    pub max_count: u32,
    pub max_bytes: u32,
    pub max_seconds: u32,
}
impl Default for RetrievalLimits {
    fn default() -> Self {
        Self {
            max_count: 8,
            max_bytes: 65536,
            max_seconds: 30,
        }
    }
}
impl RetrievalLimits {
    pub(super) fn validate(&self) -> CoreResult<()> {
        if self.max_count == 0
            || self.max_count > 8
            || self.max_bytes == 0
            || self.max_bytes > 65536
            || self.max_seconds == 0
            || self.max_seconds > 30
        {
            return Err(invalid(
                "retrieval limits must be finite and within controller ceilings",
            ));
        }
        Ok(())
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ReasoningArtifact {
    pub id: Uuid,
    pub checkpoint_id: Uuid,
    pub spec_revision: u32,
    pub candidate: Option<CommitRef>,
    pub kind: ArtifactKind,
    pub content: String,
    pub hash: String,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactKind {
    AdvisoryMarkdown,
    CandidateDiff,
    CheckLog,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Retrieval {
    pub id: Uuid,
    pub checkpoint_id: Uuid,
    pub artifact_id: Uuid,
    pub offset: u32,
    pub length: u32,
    pub at: DateTime<Utc>,
    pub excerpt: Option<String>,
    pub error: Option<String>,
}
pub(super) fn apply(state: &mut SupervisionState, command: &Command) -> CoreResult<()> {
    match command {
        Command::AdmitArtifact { artifact } => {
            let scoped = if artifact.checkpoint_id.is_nil() {
                // Run-scoped evidence, such as a full review body referenced by a
                // packet, is still bounded and hashed but belongs to no checkpoint.
                artifact.kind == ArtifactKind::AdvisoryMarkdown && artifact.candidate.is_none()
            } else {
                state.checkpoints.iter().any(|c| {
                    c.id == artifact.checkpoint_id
                        && c.spec_revision == artifact.spec_revision
                        && c.candidate == artifact.candidate
                })
            };
            if !scoped
                || artifact.spec_revision != state.current().revision
                || artifact.content.len() > 64 * 1024
                || artifact.content.contains('\0')
                || digest(&artifact.content)? != artifact.hash
            {
                return Err(invalid("artifact identity, scope, size or hash mismatch"));
            }
            // Admission is controller-only and typed; credential/environment/transcript blobs have no supported kind.
            if [
                "-----BEGIN PRIVATE KEY",
                "-----BEGIN RSA PRIVATE KEY",
                "TESSELATE_CREDENTIAL=",
                "api_key=",
                "token=",
            ]
            .iter()
            .any(|s| artifact.content.contains(s))
            {
                return Err(invalid(
                    "private content is not admissible reasoning evidence",
                ));
            }
            if let Some(prior) = state.artifacts.iter().find(|a| a.id == artifact.id) {
                if prior == artifact {
                    return Ok(());
                }
                return Err(invalid("immutable artifact ID reused"));
            }
            state.artifacts.push(artifact.clone());
        }
        Command::Retrieve {
            id,
            checkpoint_id,
            artifact_id,
            offset,
            length,
        } => {
            let c = state
                .checkpoints
                .iter()
                .find(|c| c.id == *checkpoint_id)
                .ok_or(CoreError::NotFound)?;
            if c.spec_revision != state.current().revision || c.status != CheckpointStatus::Running
            {
                return Err(invalid("retrieval requires a current running checkpoint"));
            }
            if let Some(prior) = state.retrievals.iter().find(|r| r.id == *id) {
                if prior.checkpoint_id == *checkpoint_id
                    && prior.artifact_id == *artifact_id
                    && prior.offset == *offset
                    && prior.length == *length
                {
                    return Ok(());
                }
                return Err(invalid("retrieval request identity reused"));
            }
            let history: Vec<_> = state
                .retrievals
                .iter()
                .filter(|r| r.checkpoint_id == *checkpoint_id)
                .collect();
            let bytes: usize = history
                .iter()
                .map(|r| r.excerpt.as_ref().map_or(0, String::len))
                .sum();
            // The persisted checkpoint start is shared with retries; reconnect does not refill the clock or counts.
            let elapsed = c
                .started_at
                .map_or(chrono::Duration::MAX, |t| Utc::now() - t);
            let mut result = Retrieval {
                id: *id,
                checkpoint_id: *checkpoint_id,
                artifact_id: *artifact_id,
                offset: *offset,
                length: *length,
                at: Utc::now(),
                excerpt: None,
                error: None,
            };
            let error = if history.len() >= c.retrieval_limits.max_count as usize {
                Some("retrieval count exhausted")
            } else if elapsed > chrono::Duration::seconds(c.retrieval_limits.max_seconds as i64) {
                Some("retrieval time exhausted")
            } else if *length == 0
                || *length > 8192
                || bytes + *length as usize > c.retrieval_limits.max_bytes as usize
            {
                Some("retrieval byte limit exhausted")
            } else {
                None
            };
            if let Some(error) = error {
                result.error = Some(error.into());
            } else if let Some(a) = state.artifacts.iter().find(|a| {
                a.id == *artifact_id
                    && (a.checkpoint_id == *checkpoint_id
                        || (a.checkpoint_id.is_nil()
                            && c.packet["artifact_manifest"]
                                .as_array()
                                .is_some_and(|refs| {
                                    refs.iter().any(|r| {
                                        r["id"] == json!(a.id) && r["hash"] == json!(a.hash)
                                    })
                                })))
                    && a.spec_revision == c.spec_revision
                    && (a.checkpoint_id.is_nil() || a.candidate == c.candidate)
            }) {
                let start = *offset as usize;
                let end = start.saturating_add(*length as usize).min(a.content.len());
                if let Some(slice) = a.content.get(start..end) {
                    result.excerpt = Some(slice.into());
                } else {
                    result.error = Some("invalid UTF-8 byte boundary or offset".into());
                }
            } else {
                result.error = Some("artifact not authorized in this checkpoint".into());
            }
            // Persist denial as well as success, but bound even hostile exhaustion history.
            if history.len() >= c.retrieval_limits.max_count as usize + 2 {
                return Err(invalid(
                    "retrieval exhausted; assessment must remain incomplete",
                ));
            }
            state.retrievals.push(result);
        }
        _ => unreachable!(),
    }
    Ok(())
}
