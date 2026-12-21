import assert from "node:assert/strict";
import { IntakeRejected, intakeSpecification, validateIntake, validateIntakeFields, validateSupervisionIntake } from "../tesselate.ts";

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
const rejected = (overrides: Record<string, unknown>, pattern: RegExp) =>
  assert.throws(() => validateIntakeFields(spec(overrides)),
    (error: unknown) => error instanceof IntakeRejected && pattern.test(error.message));

// Missing, blank, wrong type and oversized are distinct facts. None echoes the
// private value; byte counts are UTF-8, not JavaScript character counts.
rejected({ goal: undefined }, /Missing goal:.*one nonempty string.*4000 UTF-8 bytes/);
rejected({ goal: "   \n\t" }, /Blank goal:.*received 5 bytes containing only whitespace/);
rejected({ goal: ["first", "second"] }, /Invalid goal:.*JSON array.*single JSON string/);
rejected({ acceptance_criteria: 42 }, /Invalid acceptance criteria:.*JSON number/);
rejected({ validation_command: { command: "cargo test" } }, /Invalid verification command:.*JSON object/);
rejected({ goal: `private-token-value\0` }, /Invalid goal:.*NUL.*not echoed|Invalid goal:.*without NUL/);
assert.throws(() => validateIntakeFields(spec({ goal: `private-token-value\0` })),
  (error: unknown) => error instanceof IntakeRejected && !error.message.includes("private-token-value"));

// Exact limits and one byte over.
validateIntakeFields(spec({ goal: "g".repeat(4000), acceptance_criteria: "a", validation_command: "v" }));
rejected({ goal: "g".repeat(4001) }, /Oversized goal:.*at most 4000 UTF-8 bytes.*received 4001 bytes.*1 over/);
validateIntakeFields(spec({ acceptance_criteria: "a".repeat(8000) }));
rejected({ acceptance_criteria: "a".repeat(8001) }, /Oversized acceptance criteria:.*at most 8000 UTF-8 bytes.*received 8001 bytes/);
validateIntakeFields(spec({ validation_command: "v".repeat(4000) }));
rejected({ validation_command: "v".repeat(4001) }, /Oversized verification command:.*at most 4000 UTF-8 bytes.*received 4001 bytes/);

// Multibyte text counts UTF-8 bytes: three-byte euro signs and four-byte emoji.
validateIntakeFields(spec({ goal: "€".repeat(1333), acceptance_criteria: "a" })); // 3999 bytes
rejected({ goal: "€".repeat(1334) }, /received 4002 bytes/);
validateIntakeFields(spec({ goal: "😀".repeat(1000) })); // exactly 4000 bytes
rejected({ goal: "😀".repeat(1001) }, /received 4004 bytes/);

// The oversize error points at the supported large-specification pattern.
assert.throws(() => validateIntakeFields(spec({ goal: "g".repeat(4001) })),
  /reference it by immutable commit SHA.*git show <sha>:<path>/);

// Supervision-only checks stay separate from field-shape validation.
assert.throws(() => validateSupervisionIntake(spec({ constraints: "Read-only planning; do not edit files." }) as never),
  /planning-only restriction/);
validateSupervisionIntake(spec({ constraints: "Read-only planning; do not edit files.", supervision: { enabled: true, phase: "planning" } }) as never);
for (const fraction of [0.09, 0.76, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
  assert.throws(() => validateSupervisionIntake(spec({ supervision: { enabled: true, stall_warning_fraction: fraction } }) as never),
    /stall_warning_fraction/);
}
validateSupervisionIntake(spec({ supervision: { enabled: true, stall_warning_fraction: 0.1 } }) as never);
validateSupervisionIntake(spec({ supervision: { enabled: true, stall_warning_fraction: 0.75 } }) as never);

// The exact object sent to initialize is the object counted against 16 KiB,
// including serde's `supervision: null` field.
const empty = intakeSpecification(spec({ constraints: "" }) as never, repository, base);
assert.equal(empty.supervision, null);
assert.deepEqual(empty.requirements, [{ id: "acceptance", acceptance: "the feature works" }]);
assert.deepEqual(empty.references, [`git:${repository}:${base}`]);
const room = 16 * 1024 - Buffer.byteLength(JSON.stringify(empty), "utf8");
validateIntake(spec({ constraints: "c".repeat(room) }) as never, repository, base);
assert.throws(() => validateIntake(spec({ constraints: "c".repeat(room + 1) }) as never, repository, base),
  /Oversized specification:.*received 16385 bytes.*1 over/);

console.log("intake validation passed");
