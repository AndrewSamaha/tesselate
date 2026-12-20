function mutateReview(input, kind) {
  const review = structuredClone(input);
  switch (kind) {
    case 'omit-empty-findings':
      if (!Array.isArray(review.findings) || review.findings.length !== 0) throw new Error('Expected empty findings');
      delete review.findings;
      break;
    case 'omit-last-assessment':
      if (!Array.isArray(review.resolved_findings) || review.resolved_findings.length === 0) throw new Error('Expected an assessment');
      review.resolved_findings.pop();
      break;
    case 'pass-with-unverified':
      if (!Array.isArray(review.findings) || review.findings.length !== 0) throw new Error('Expected empty findings');
      review.passed = true;
      review.unverified = ['Browser not checked', 'Timing not checked', 'Live behavior not checked'];
      break;
    case 'pass-with-findings':
      if (!Array.isArray(review.findings) || review.findings.length === 0) throw new Error('Expected findings');
      review.passed = true;
      break;
    default:
      throw new Error(`Unknown review mutation: ${kind}`);
  }
  return review;
}
module.exports = { mutateReview };
