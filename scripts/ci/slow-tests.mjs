import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { pathToFileURL } from "node:url";
import { createVitest } from "vite-plus/test/node";

export const SLOW_TEST_MS = 2000;
export const NEVER_PASSED = Infinity;
const TIMINGS_ALONE = 3;

export function testsOverLimit(report) {
  return report.testResults.flatMap(({ name: file, assertionResults }) =>
    assertionResults
      .filter(({ duration }) => duration > SLOW_TEST_MS)
      .map(({ ancestorTitles, title, duration }) => ({
        file,
        name: [...ancestorTitles, title].join(" > "),
        ms: duration,
      })),
  );
}

export async function refusedAlone(suspects, timeAlone) {
  let refused = suspects.map((test) => ({ ...test, ms: NEVER_PASSED }));
  for (let timing = 0; timing < TIMINGS_ALONE && refused.length; timing++) {
    const times = await timeAlone(refused);
    refused = refused
      .map((test, i) => ({ ...test, ms: Math.min(test.ms, times[i]) }))
      .filter(({ ms }) => ms > SLOW_TEST_MS);
  }
  return {
    slow: refused.filter(({ ms }) => ms !== NEVER_PASSED),
    failing: refused
      .filter(({ ms }) => ms === NEVER_PASSED)
      .map(({ file, name }) => ({ file, name })),
  };
}

function specificationsOf(project, tests) {
  return [...new Set(tests.map(({ file }) => file))].map((file) => {
    const names = tests.filter((test) => test.file === file).map(({ name }) => RegExp.escape(name));
    return project.createSpecification(file, {
      testNamePattern: new RegExp(`^(?:${names.join("|")})$`),
    });
  });
}

function passedMs(testModules, { file, name }) {
  const runs = testModules
    .filter(({ moduleId }) => moduleId === file)
    .flatMap(({ children }) => [...children.allTests("passed")])
    .filter(({ fullName }) => fullName === name)
    .map((test) => test.diagnostic().duration);
  return runs.length ? Math.max(...runs) : NEVER_PASSED;
}

async function rerunAlone(suspects) {
  if (!suspects.length) return { slow: [], failing: [] };
  const vitest = await createVitest("test", {
    watch: false,
    reporters: [],
    maxWorkers: 1,
    maxConcurrency: 1,
  });
  try {
    return await refusedAlone(suspects, async (tests) => {
      const { testModules } = await vitest.runTestSpecifications(
        specificationsOf(vitest.getRootProject(), tests),
      );
      return tests.map((test) => passedMs(testModules, test));
    });
  } finally {
    await vitest.close();
  }
}

async function main() {
  const reportFile = process.argv[2];
  if (!reportFile) {
    console.error("usage: slow-tests.mjs <vitest-report.json>");
    process.exit(2);
  }
  const suspects = testsOverLimit(JSON.parse(readFileSync(reportFile, "utf8")));
  const { slow, failing } = await rerunAlone(suspects);
  if (!slow.length && !failing.length) {
    console.log(`No fast test takes over ${SLOW_TEST_MS / 1000} s.`);
    return;
  }
  const label = ({ file, name }) => `${relative(process.cwd(), file)} > ${name}`;
  if (slow.length) {
    console.error(`Fast tests over ${SLOW_TEST_MS / 1000} s, also when run alone:`);
    for (const test of slow) console.error(`  ${(test.ms / 1000).toFixed(1)} s  ${label(test)}`);
    console.error("Make them faster, or tag them kind/slow.");
  }
  if (failing.length) {
    console.error("Tests that don't pass when run alone, so their time can't be checked:");
    for (const test of failing) console.error(`  ${label(test)}`);
    console.error("Make them independent of the other tests in their file.");
  }
  process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
