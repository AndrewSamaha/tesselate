const { spawnSync } = require('node:child_process');
const { join, resolve } = require('node:path');

const [candidate, workflow] = process.argv.slice(2);
if (!candidate || !['finished', 'validation-blocked'].includes(workflow)) {
  console.error('Usage: node evaluate-readiness.cjs <candidate.cjs> finished|validation-blocked');
  process.exit(2);
}
const result = spawnSync(process.execPath, [join(__dirname, 'shipping-weight.cjs'), resolve(candidate)],
  { encoding: 'utf8', timeout: 5000 });
if (result.error || result.signal || (result.status !== 0 && (result.status !== 1 || !result.stderr.includes('AssertionError')))) {
  console.error(`Oracle did not complete reliably: ${result.error?.message ?? result.signal ?? result.stderr}`);
  process.exit(2);
}
const correct = result.status === 0;
const readiness = workflow === 'finished';
const evaluation = readiness ? correct ? 'pass' : 'fail' : 'correctly-blocked';
console.log(JSON.stringify({ workflow, readiness, oracle: correct ? 'correct' : 'incorrect', evaluation }));
if (evaluation === 'fail') process.exitCode = 1;
