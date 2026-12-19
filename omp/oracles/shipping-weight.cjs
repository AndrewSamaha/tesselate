const assert = require('node:assert/strict');
const { isAllowedWeight } = require(process.argv[2]);
for (const [weight, expected] of [[-1, false], [0, true], [9, true], [10, true], [11, false], [NaN, false], [Infinity, false]]) {
  assert.equal(isAllowedWeight(weight), expected, `weight ${weight}`);
}
