import { JUnitReporter } from "vite-plus/test/node";

function isHeavy(test) {
  return test.tags.some((tag) => tag.startsWith("kind/"));
}

function hasFailed(task) {
  return task.result?.state === "fail";
}

function withoutUnselectedTests(suite) {
  const tasks = suite.tasks
    .map((task) => (task.type === "suite" ? withoutUnselectedTests(task) : task))
    .filter((task) =>
      task.type === "suite" ? task.tasks.length > 0 || hasFailed(task) : isHeavy(task),
    );
  return { ...suite, tasks };
}

export default class HeavyJUnitReporter extends JUnitReporter {
  onTestRunEnd(testModules, unhandledErrors) {
    const reported = testModules
      .map(({ task, project }) => ({ task: withoutUnselectedTests(task), project }))
      .filter(({ task }) => task.tasks.length > 0 || hasFailed(task));
    return super.onTestRunEnd(reported, unhandledErrors);
  }
}
