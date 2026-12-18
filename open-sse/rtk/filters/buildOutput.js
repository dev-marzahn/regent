const DEPRECATION_KEEP = 3;
const NPM_WARN_KEEP = 5;

const FAILURE_TOKEN_RE = /^(?:error|err!|fail(?:ed|ure)?|fatal|exception|panic(?:ked)?|aborted):?$/i;
const TRAILING_FAILURE_RE = /(?<![\w-])(?:error|err!|fail(?:ed|ure|s)?|fatal|exception|panic(?:ked)?|refused|denied|timeout|timed\s+out|abort(?:ed|ing)?|cannot|unable|not\s+found|corrupt|invalid)(?![\w-])/i;

const PROGRESS_KINDS = [
  { re: /^Compiling\s+(\S+)(.*)$/i, summary: (n) => `Compiled ${n} packages` },
  { re: /^(?:Downloading|Downloaded|Fetching)\s+(\S+)(.*)$/i, summary: (n) => `Downloaded ${n} packages` },
  { re: /^(?:(?:Collecting|Using cached)\s+|Requirement already satisfied:\s*)(\S+)(.*)$/i, summary: (n) => `Resolved ${n} pip requirement lines` },
];

function progressKind(trimmed) {
  for (const kind of PROGRESS_KINDS) {
    const match = trimmed.match(kind.re);
    if (!match) continue;
    const [, target, rest] = match;
    if (FAILURE_TOKEN_RE.test(target) || TRAILING_FAILURE_RE.test(rest)) return null;
    return kind;
  }
  return null;
}

export function buildOutput(input) {
  const lines = input.split("\n");
  const out = [];

  let runKind = null;
  let runFirstLine = null;
  let runCount = 0;
  const flushRun = () => {
    if (!runKind) return;
    if (runCount > 1) out.push(runKind.summary(runCount));
    else if (runFirstLine !== null) out.push(runFirstLine);
    runKind = null;
    runFirstLine = null;
    runCount = 0;
  };

  let deprecations = 0;
  let deprecationSlot = -1;
  let npmWarnings = 0;
  let npmWarnSlot = -1;
  let prevBlank = false;

  for (const line of lines) {
    const trimmed = line.trim();

    const kind = trimmed ? progressKind(trimmed) : null;
    if (kind) {
      if (runKind !== kind) flushRun();
      runKind = kind;
      if (runCount === 0) runFirstLine = line;
      runCount++;
      prevBlank = false;
      continue;
    }
    flushRun();

    if (!trimmed) {
      if (!prevBlank) out.push(line);
      prevBlank = true;
      continue;
    }
    prevBlank = false;

    if (/^npm warn deprecated/i.test(trimmed)) {
      deprecations++;
      if (deprecations <= DEPRECATION_KEEP) out.push(line);
      else if (deprecationSlot === -1) deprecationSlot = out.push(null) - 1;
      continue;
    }

    if (/^(npm|yarn) warn/i.test(trimmed)) {
      npmWarnings++;
      if (npmWarnings <= NPM_WARN_KEEP) out.push(line);
      else if (npmWarnSlot === -1) npmWarnSlot = out.push(null) - 1;
      continue;
    }

    out.push(line);
  }
  flushRun();

  if (deprecationSlot !== -1) {
    out[deprecationSlot] = `... +${deprecations - DEPRECATION_KEEP} more deprecated packages`;
  }
  if (npmWarnSlot !== -1) {
    out[npmWarnSlot] = `... +${npmWarnings - NPM_WARN_KEEP} more warnings`;
  }

  const result = out.join("\n").replace(/\n+$/, "");
  return result || input;
}

buildOutput.filterName = "build-output";
