const TEST_ACTIONS = new Set(["run", "pause", "cont", "pass", "bench", "fail", "output", "skip", "start", "build-output", "build-fail"]);

function parseEvent(line) {
  const trimmed = line.trim().replace(/^﻿/, "");
  if (!trimmed.startsWith("{")) return null;
  try {
    const event = JSON.parse(trimmed);
    if (!event || typeof event !== "object" || typeof event.Action !== "string") return null;
    return event;
  } catch {
    return null;
  }
}

export function isGoTestJson(text) {
  for (const raw of text.split("\n")) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("go: downloading ")) continue;

    const event = parseEvent(trimmed);
    if (!event || !TEST_ACTIONS.has(event.Action)) return false;
    if (event.Package || event.Test || event.Output !== undefined || event.Elapsed !== undefined) {
      return true;
    }
  }
  return false;
}

export function goTest(input) {
  if (!isGoTestJson(input)) return input;

  return renderGoTests(collectEvents(input), input);
}

function collectEvents(input) {
  const packages = new Map();
  const buildByImport = new Map();
  const outputsByTest = new Map();
  const residual = [];

  const pkgFor = (name) => {
    const key = name || "unknown";
    if (!packages.has(key)) {
      packages.set(key, {
        pass: 0, fail: 0, skip: 0,
        failedTests: [],
        packageOutput: [],
        buildFailed: false,
        buildImport: null,
        packageFailed: false
      });
    }
    return packages.get(key);
  };

  for (const raw of input.split("\n")) {
    const event = parseEvent(raw);
    if (!event || !TEST_ACTIONS.has(event.Action)) {
      if (raw.trim()) residual.push(raw);
      continue;
    }

    if (event.Action === "build-output") {
      if (event.ImportPath && typeof event.Output === "string") {
        if (!buildByImport.has(event.ImportPath)) buildByImport.set(event.ImportPath, []);
        buildByImport.get(event.ImportPath).push(event.Output.trimEnd());
      }
      continue;
    }
    if (event.Action === "build-fail") continue;

    const pkg = pkgFor(event.Package);

    if (event.Action === "output") {
      if (typeof event.Output !== "string") continue;
      if (event.Test) {
        const key = `${event.Package || "unknown"}\0${event.Test}`;
        if (!outputsByTest.has(key)) outputsByTest.set(key, []);
        outputsByTest.get(key).push(event.Output.trimEnd());
      } else if (event.Output.trim()) {
        pkg.packageOutput.push(event.Output.trimEnd());
      }
      continue;
    }

    if (event.Action === "pass" && event.Test) { pkg.pass++; continue; }
    if (event.Action === "skip" && event.Test) { pkg.skip++; continue; }
    if (event.Action !== "fail") continue;

    if (event.Test) {
      pkg.fail++;
      pkg.failedTests.push(event.Test);
    } else if (event.FailedBuild) {
      pkg.buildFailed = true;
      pkg.buildImport = event.FailedBuild;
    } else {
      pkg.packageFailed = true;
    }
  }

  return { packages, buildByImport, outputsByTest, residual };
}

function renderGoTests({ packages, buildByImport, outputsByTest, residual }, input) {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  const out = [];
  for (const [name, pkg] of packages) {
    passed += pkg.pass;
    failed += pkg.fail;
    skipped += pkg.skip;
    if (pkg.buildFailed) {
      failed++;
      out.push(`\n${compactPackage(name)} [build failed]`);
      for (const line of buildByImport.get(pkg.buildImport) || []) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("#")) out.push(`  ${trimmed}`);
      }
    } else if (pkg.packageFailed && !pkg.fail) {
      failed++;
      out.push(`\n${compactPackage(name)} [FAIL]`);
      for (const line of pkg.packageOutput) out.push(`  ${line.trim()}`);
    }
    if (pkg.fail === 0) continue;
    out.push(`\n${compactPackage(name)} (${pkg.pass} passed, ${pkg.fail} failed)`);
    for (const test of pkg.failedTests) {
      out.push(`  [FAIL] ${test}`);
      for (const line of outputsByTest.get(`${name}\0${test}`) || []) {
        out.push(`     ${line.trim()}`);
      }
    }
  }

  if (!passed && !failed) return input;
  const skipCount = skipped ? `, ${skipped} skipped` : "";
  out.unshift(`Go test: ${passed} passed, ${failed} failed${skipCount} in ${packages.size} packages`);
  const residualText = residual.join("\n").replace(/\n+$/, "");
  if (residualText.trim()) out.push(`\n${residualText}`);

  return out.join("\n").replace(/\n+$/, "");
}

function compactPackage(name) {
  if (!name) return "unknown";
  const pos = name.lastIndexOf("/");
  return pos === -1 ? name : name.slice(pos + 1);
}

goTest.filterName = "go-test";
