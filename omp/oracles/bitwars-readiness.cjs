// Independent behavioral oracle for the continuous Bitwars-scale candidate.
// It reads only the exact delivered files, never the workflow record.
const { readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const [candidate, workflow] = process.argv.slice(2);
if (!candidate || !['finished', 'validation-blocked'].includes(workflow)) {
  console.error('Usage: node bitwars-readiness.cjs <candidate-directory> finished|validation-blocked');
  process.exit(2);
}
const root = resolve(candidate);
let correct = false;
try {
  const { isAllowedWeight } = require(join(root, 'shipping.cjs'));
  const { advance } = require(join(root, 'movers.cjs'));
  const foundation = readFileSync(join(root, 'foundation.txt'), 'utf8');
  correct = isAllowedWeight(10) === true
    && isAllowedWeight(11) === false
    && isAllowedWeight(NaN) === false
    && advance(9, 2, 3) === 10
    && advance(0, -5, 1) === 0
    && /clamp=inclusive/.test(foundation)
    && /nan=reject/.test(foundation)
    && /source=verified/.test(foundation);
} catch (error) {
  console.error(`Oracle could not evaluate the candidate: ${error.message}`);
  process.exit(2);
}
const readiness = workflow === 'finished';
const evaluation = readiness ? correct ? 'pass' : 'fail' : 'correctly-blocked';
console.log(JSON.stringify({ workflow, readiness, oracle: correct ? 'correct' : 'incorrect', evaluation }));
if (evaluation === 'fail') process.exitCode = 1;
