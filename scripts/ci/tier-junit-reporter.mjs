import { JUnitReporter } from "vite-plus/test/node";

function isHeavy(test) {
  return test.tags.some((tag) => tag.startsWith("kind/"));
}

function isFast(test) {
  return !isHeavy(test);
}

const TIER_OF_FILTER = new Map([
  ["!kind/*", isFast],
  ["kind/*", isHeavy],
]);

function tierOf(tagsFilter = []) {
  const filter = tagsFilter.join(" and ");
  const isInTier = TIER_OF_FILTER.get(filter);
  if (!isInTier) {
    const known = [...TIER_OF_FILTER.keys()].join(" or ");
    throw new Error(`The tier reporter needs --tagsFilter ${known}, but got: ${filter || "none"}`);
  }
  return isInTier;
}

function hasFailed(task) {
  return task.result?.state === "fail";
}

function onlyTests(isInTier, suite) {
  const tasks = suite.tasks
    .map((task) => (task.type === "suite" ? onlyTests(isInTier, task) : task))
    .filter((task) =>
      task.type === "suite" ? task.tasks.length > 0 || hasFailed(task) : isInTier(task),
    );
  return { ...suite, tasks };
}

export default class TierJUnitReporter extends JUnitReporter {
  async onInit(vitest) {
    this.isInTier = tierOf(vitest.config.tagsFilter);
    await super.onInit(vitest);
  }

  onTestRunEnd(testModules, unhandledErrors) {
    const reported = testModules
      .map(({ task, project }) => ({ task: onlyTests(this.isInTier, task), project }))
      .filter(({ task }) => task.tasks.length > 0 || hasFailed(task));
    return super.onTestRunEnd(reported, unhandledErrors);
  }
}
