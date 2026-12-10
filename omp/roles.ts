// Suggested review roles. A graph may name one with `role_preset`; the text is
// inlined into the reviewer brief. These are nudges, not enforcement.
export type RolePreset = { name: string; role: string; brief: string; soft_tool_calls: number; soft_minutes: number };

export const ROLE_PRESETS: Record<string, RolePreset> = {
  "api-seam-reviewer": {
    name: "api-seam-reviewer",
    role: "API seam reviewer",
    brief: "Review the exported API and its real call sites: module boundaries, duplication, "
      + "leaky event or owner types, unnecessary registration or state, and whether another component "
      + "can adopt the result with little boilerplate. Do not inspect lockfiles, dependency setup, "
      + "test runners, or unrelated features. You are reviewing only the assigned slice.",
    soft_tool_calls: 20,
    soft_minutes: 10,
  },
  "behavior-parity-reviewer": {
    name: "behavior-parity-reviewer",
    role: "Behavior parity reviewer",
    brief: "Trace only the changed branches and the inputs that reach them. Check behavior parity, "
      + "authority, exact payloads, and per-event or per-frame cost. Do not tour unrelated code or "
      + "review other slices. If evidence is missing, list it as unverified rather than exploring.",
    soft_tool_calls: 20,
    soft_minutes: 10,
  },
  "integration-reviewer": {
    name: "integration-reviewer",
    role: "Integration reviewer",
    brief: "Review the combined result for cross-surface behavior the isolated slices could not show: "
      + "shared validation, event handoff, order of checks, and duplicate work. Do not re-review "
      + "approved slices or demand new unrelated tests. Report only integration regressions or gaps.",
    soft_tool_calls: 15,
    soft_minutes: 10,
  },
  "final-spec-auditor": {
    name: "final-spec-auditor",
    role: "Final spec auditor",
    brief: "Compare the final diff with the pinned spec and accepted plan. Report coverage, deviations, "
      + "unverified items, and a readiness verdict. Do not redesign, inspect dependency setup, or run "
      + "repo-wide searches; work from the supplied diff and named files.",
    soft_tool_calls: 10,
    soft_minutes: 10,
  },
};

export function rolePreset(name: string): RolePreset {
  const preset = ROLE_PRESETS[name];
  if (!preset) throw new Error(`Unknown role preset ${name}. Choose one of: ${Object.keys(ROLE_PRESETS).join(", ")}.`);
  return preset;
}

export function rolePrompt(preset: RolePreset | undefined): string {
  if (!preset) return "";
  return `\nReview role preset ${preset.name}: ${preset.brief}\nSoft budget: ${preset.soft_tool_calls} tool calls or ${preset.soft_minutes} minutes. `
    + "This is guidance, not a hard stop. If you approach it, return the verdict with an explicit unverified list instead of continuing.";
}
