// Service-free acceptance gate. Run from any directory with: bun omp/validate.ts
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const validationSteps = [
  ["cargo", "build"],
  ["cargo", "test"],
  ["bun", "omp/tests/supervisor-handoff.test.ts"],
  ["bun", "omp/tests/correction-dispatch.test.ts"],
  ["bun", "omp/tests/readiness-reviews.test.ts"],
  ["bun", "omp/tests/attempt-deadline.test.ts"],
  ["bun", "omp/tests/liveness-intervention.test.ts"],
  ["bun", "omp/tests/deadline-reminder.test.ts"],
  ["bun", "omp/tests/deadline-shim.test.ts"],
  ["bun", "omp/tests/deadline-omp-headless.test.ts"],
  ["bun", "omp/tests/deadline-freehand-headless.test.ts"],
  ["bun", "omp/tests/correction-scope.test.ts"],
  ["bun", "omp/tests/review-scope.test.ts"],
  ["bun", "omp/tests/probe-dependencies.test.ts"],
  ["bun", "omp/tests/reviewer-reconciliation.test.ts"],
  ["bun", "omp/tests/review-size.test.ts"],
  ["bun", "omp/tests/ack-placement.test.ts"],
  ["bun", "omp/tests/preview-context.test.ts"],
  ["bun", "omp/tests/regression-footer.test.ts"],
  ["bun", "omp/tests/finding-id-uniqueness.test.ts"],
  ["bun", "omp/tests/review-scope-feedback.test.ts"],
  ["bun", "omp/tests/run-policy.test.ts"],
  ["bun", "omp/tests/review-exemption.test.ts"],
  ["bun", "omp/tests/mid-run-batch.test.ts"],
  ["bun", "omp/tests/regression-nudge.test.ts"],
  ["bun", "omp/tests/reservation-release.test.ts"],
  ["bun", "omp/tests/review-retry-safety.test.ts"],
  ["bun", "omp/tests/resume-checkpoints.test.ts"],
  ["bun", "omp/tests/intake-validation.test.ts"],
  ["bun", "omp/tests/intake-recovery.test.ts"],
  ["bun", "omp/run-tests.ts"],
  ["node", "omp/commands.test.ts"],
  ["node", "omp/tests/run-state.test.ts"],
  ["bun", "omp/tests/prune-worktrees.test.ts"],
  ["node", "omp/tests/provisioning.test.ts"],
] as const;
export async function runValidation(
  run: (command: readonly string[], index: number) => Promise<number>,
): Promise<number> {
  for (const [index, command] of validationSteps.entries()) {
    const code = await run(command, index);
    if (code !== 0) return code;
  }
  return 0;
}
export function runValidationStep(command:readonly string[],index:number,root:string):Promise<number> {
  return new Promise(resolve => {
    console.log(`\n> ${command.join(" ")}`);
    const child = spawn(command[0], command.slice(1), {
      cwd: root, stdio: "inherit", env: { ...process.env, ...(index === 1 ? { TMPDIR: "/tmp" } : {}) },
    });
    child.once("error", error => { console.error(error.message); resolve(127); });
    child.once("close", (code, signal) => {
      if (signal) console.error(`Validation child terminated by ${signal}`);
      resolve(code ?? 1);
    });
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  process.exitCode = await runValidation((command,index)=>runValidationStep(command,index,root));
}
