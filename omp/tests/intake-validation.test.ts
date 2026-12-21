import assert from "node:assert/strict";
import { IntakeRejected, intakeSpecification, validateIntake, validateIntakeFields } from "../tesselate.ts";

const repository = "00000000-0000-4000-8000-000000000001";
const base = "a".repeat(40);
const spec = (overrides: Record<string, unknown> = {}) => ({
  goal: "ship the feature",
  acceptance_criteria: "the feature works",
  constraints: "",
  validation_command: "cargo test",
  base_branch: "main",
  supervision: { enabled: true as const },
  ...overrides,
});

// The coordinator's byte checks count UTF-8 bytes, not JavaScript characters.
validateIntakeFields(spec({ goal: "g".repeat(4000), acceptance_criteria: "a" }));
assert.throws(() => validateIntakeFields(spec({ goal: "g".repeat(4001) })), IntakeRejected);
validateIntakeFields(spec({ goal: "€".repeat(1333), acceptance_criteria: "a" }));
assert.throws(() => validateIntakeFields(spec({ goal: "€".repeat(1334) })), /at most 4000 UTF-8 bytes/);

validateIntakeFields(spec({ acceptance_criteria: "a".repeat(8000) }));
assert.throws(() => validateIntakeFields(spec({ acceptance_criteria: "a".repeat(8001) })), IntakeRejected);
validateIntakeFields(spec({ validation_command: "v".repeat(4000) }));
assert.throws(() => validateIntakeFields(spec({ validation_command: "v".repeat(4001) })), IntakeRejected);

assert.throws(() => validateIntakeFields(spec({ constraints: "Read-only planning; do not edit files." })),
  /planning-only restriction/);
validateIntakeFields(spec({ constraints: "Read-only planning; do not edit files.", supervision: { enabled: true, phase: "planning" } }));
assert.throws(() => validateIntakeFields(spec({ goal: "goal\0" })), IntakeRejected);
for (const fraction of [0.09, 0.76, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
  assert.throws(() => validateIntakeFields(spec({ supervision: { enabled: true, stall_warning_fraction: fraction } })),
    /stall_warning_fraction/);
}
validateIntakeFields(spec({ supervision: { enabled: true, stall_warning_fraction: 0.1 } }));
validateIntakeFields(spec({ supervision: { enabled: true, stall_warning_fraction: 0.75 } }));

// The exact object sent to initialize is the object counted against 16 KiB,
// including serde's `supervision: null` field.
const empty = intakeSpecification(spec({ constraints: "" }) as never, repository, base);
assert.equal(empty.supervision, null);
assert.deepEqual(empty.requirements, [{ id: "acceptance", acceptance: "the feature works" }]);
assert.deepEqual(empty.references, [`git:${repository}:${base}`]);
const room = 16 * 1024 - Buffer.byteLength(JSON.stringify(empty), "utf8");
validateIntake(spec({ constraints: "c".repeat(room) }) as never, repository, base);
assert.throws(() => validateIntake(spec({ constraints: "c".repeat(room + 1) }) as never, repository, base),
  /16385 UTF-8 bytes/);

// The limits are safe for a specification that only exercises the acceptance and
// verification fields, and the error names the exact field and byte count.
assert.throws(() => validateIntakeFields(spec({ acceptance_criteria: "a".repeat(8001) })),
  (error: unknown) => error instanceof IntakeRejected && /acceptance criteria/.test(error.message) && /8001/.test(error.message));

console.log("intake validation passed");
