import { Window } from "happy-dom";
import { expect, it } from "vite-plus/test";
import { junitReport } from "../../scripts/ui-smoke/junit.mjs";

function parseXml(text) {
  return new new Window().DOMParser().parseFromString(text, "application/xml");
}

it("names a finding whose text holds markup and a terminal colour code", () => {
  const report = parseXml(
    junitReport([
      {
        route: "/dashboard/usage?view=a&b",
        viewport: "mobile",
        width: 375,
        check: "console",
        detail: '\u001b[31muncaught: <Chart> got "NaN" & stopped',
        extra: "a <b> & c",
      },
    ]),
  );

  const testCase = report.querySelector("testcase");
  expect(testCase.getAttribute("classname")).toBe("/dashboard/usage?view=a&b (mobile, 375px)");
  expect(testCase.getAttribute("name")).toBe('\u{FFFD}[31muncaught: <Chart> got "NaN" & stopped');
  const failure = testCase.querySelector("failure");
  expect(failure.getAttribute("type")).toBe("console");
  expect(failure.textContent).toBe("a <b> & c");
});
