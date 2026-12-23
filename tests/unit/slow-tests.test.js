import { describe, expect, it } from "vite-plus/test";
import {
  NEVER_PASSED,
  refusedAlone,
  SLOW_TEST_MS,
  testsOverLimit,
} from "../../scripts/ci/slow-tests.mjs";

const OVER = SLOW_TEST_MS + 500;
const UNDER = SLOW_TEST_MS - 500;

const suspect = (name) => ({ file: "/r/tests/unit/a.test.js", name, ms: 3 * SLOW_TEST_MS });

function timingsAlone(timesByName) {
  const remaining = structuredClone(timesByName);
  return async (tests) => tests.map(({ name }) => remaining[name].shift());
}

describe("slow fast tests", () => {
  it("suspects only the tests of a run that took over the limit", () => {
    const report = {
      testResults: [
        {
          name: "/r/tests/unit/a.test.js",
          assertionResults: [
            { ancestorTitles: ["suite", "group"], title: "slow", duration: OVER },
            { ancestorTitles: ["suite"], title: "quick", duration: UNDER },
            { ancestorTitles: ["suite"], title: "skipped" },
          ],
        },
      ],
    };

    expect(testsOverLimit(report)).toEqual([
      { file: "/r/tests/unit/a.test.js", name: "suite > group > slow", ms: OVER },
    ]);
  });

  it("clears a test the busy machine slowed, even when it is slow alone at first", async () => {
    const timeAlone = timingsAlone({ "quick alone": [UNDER], "quick later": [OVER, OVER, UNDER] });

    expect(await refusedAlone([suspect("quick alone"), suspect("quick later")], timeAlone)).toEqual(
      { slow: [], failing: [] },
    );
  });

  it("reports a test that is slow every time, with its best time", async () => {
    const timeAlone = timingsAlone({ slow: [OVER + 200, OVER, OVER + 100], quick: [UNDER] });

    expect(await refusedAlone([suspect("slow"), suspect("quick")], timeAlone)).toEqual({
      slow: [{ ...suspect("slow"), ms: OVER }],
      failing: [],
    });
  });

  it("reports a test that never passes alone as failing, not as slow", async () => {
    const timeAlone = timingsAlone({ dependent: [NEVER_PASSED, NEVER_PASSED, NEVER_PASSED] });

    expect(await refusedAlone([suspect("dependent")], timeAlone)).toEqual({
      slow: [],
      failing: [{ file: "/r/tests/unit/a.test.js", name: "dependent" }],
    });
  });
});
