const FORBIDDEN_IN_XML = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;
const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

function xmlText(value) {
  return value
    .replace(FORBIDDEN_IN_XML, "\u{FFFD}")
    .replace(/[&<>"]/g, (character) => ENTITIES[character]);
}

function failedTestCase({ route, viewport, width, check, detail, extra = "" }) {
  return [
    `  <testcase classname="${xmlText(`${route} (${viewport}, ${width}px)`)}" name="${xmlText(detail)}">`,
    `    <failure type="${xmlText(check)}">${xmlText(extra)}</failure>`,
    "  </testcase>",
  ].join("\n");
}

export function junitReport(findings) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="UI smoke" tests="${findings.length}" failures="${findings.length}">`,
    ...findings.map(failedTestCase),
    "</testsuite>",
    "",
  ].join("\n");
}
