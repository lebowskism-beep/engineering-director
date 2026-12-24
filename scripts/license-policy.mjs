export function getLicenseReviewReasons(license) {
  if (typeof license !== "string" || license.trim().length === 0) {
    return ["Missing license expression: identify and review the package license."];
  }

  const expression = license.trim();
  const reasons = [];

  if (/\\b(?:AGPL|LGPL|GPL)-/i.test(expression)) {
    reasons.push(
      "Copyleft license expression: confirm notices, source/relinking obligations, and whether the package is shipped.",
    );
  }
  if (/\\bMPL-2\\.0\\b/i.test(expression)) {
    reasons.push(
      "MPL-2.0: preserve notices and review source obligations for modified covered files.",
    );
  }
  if (/\\bCC-BY(?:-|\\b)/i.test(expression)) {
    reasons.push(
      "Attribution license: include the required attribution and notices.",
    );
  }
  if (/\\bPython-2\\.0\\b/i.test(expression)) {
    reasons.push(
      "Python-2.0: verify required notices and attribution in the distributed notices bundle.",
    );
  }
  if (/\\b(?:AFL-\\d|WTFPL)\\b/i.test(expression)) {
    reasons.push(
      "Unusual or alternative license expression: document the selected option and rationale.",
    );
  }

  return reasons;
}
