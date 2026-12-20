import { describe, it, expect } from "vite-plus/test";
import fs from "node:fs";
import path from "node:path";
import { marked } from "marked";
import { CLI_TOOLS } from "@/shared/constants/cliTools.js";
import { hasManual, manualFiles } from "@/app/(dashboard)/dashboard/cli-tools/connect/manual.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CLIENTS_DIR = path.join(ROOT, "docs", "clients");

const NON_V1_TOOLS = new Set(["devin", "opendesign"]);
const REQUIRED_HEADINGS = ["Configuration", "Known limits"];
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bsk_[A-Za-z0-9_-]{16,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /\bghp_[A-Za-z0-9]{20,}\b/,
];
const STALE_UI_PATTERNS = [
  /\bApply\b/,
  /\bReset\b/,
  /Endpoint → API Keys/,
  /Settings → Tunnel/,
  /OpenAI Compatible/,
];
const ALLOWED_URL_HOSTS = new Set(["localhost", "127.0.0.1"]);

const BASE_URL = "http://localhost:20128/v1";
const PLACEHOLDER_KEY = "YOUR_REGENT_API_KEY";
const DEFAULT_MODEL = "cc/claude-sonnet-5-5";

const SAMPLE_OVERRIDES = {
  claude: {
    models: [],
    slots: {
      fable: "cc/claude-fable-5",
      opus: "cc/claude-opus-5",
      sonnet: "cc/claude-sonnet-5",
      haiku: "cc/claude-haiku-4-5-20251001",
    },
  },
  codex: { models: ["cx/gpt-6.2-astra"] },
  "deepseek-tui": { models: ["deepseek/deepseek-chat"] },
};

function buildSampleValues(id) {
  return {
    baseUrl: BASE_URL,
    apiKey: PLACEHOLDER_KEY,
    models: [DEFAULT_MODEL],
    slots: {},
    options: {},
    extra: {},
    scope: "",
    ...SAMPLE_OVERRIDES[id],
  };
}

const v1ToolIds = Object.keys(CLI_TOOLS).filter((id) => !NON_V1_TOOLS.has(id));

function readClientFile(filename) {
  return fs.readFileSync(path.join(CLIENTS_DIR, filename), "utf8");
}

function findDisallowedHosts(markdown) {
  const disallowed = [];
  for (const match of markdown.matchAll(/https?:\/\/([a-zA-Z0-9.-]+)/g)) {
    const host = match[1].toLowerCase();
    if (ALLOWED_URL_HOSTS.has(host) || host.endsWith(".example")) continue;
    disallowed.push(host);
  }
  return disallowed;
}

function extractJsonBlocks(markdown) {
  const blocks = [];
  for (const match of markdown.matchAll(/```json\n([\s\S]*?)```/g)) {
    blocks.push(JSON.parse(match[1]));
  }
  return blocks;
}

function guideStepTargets(guideSteps = []) {
  const targets = [];
  for (const step of guideSteps) {
    if (!step.desc) continue;
    for (const match of step.desc.matchAll(/['"]([^'"]+)['"]/g)) {
      targets.push(match[1]);
    }
    const arrow = step.desc.match(/→\s*([^"'.,]+)/);
    if (arrow) targets.push(arrow[1].trim());
  }
  return targets;
}

function renderGuideCodeBlock(code) {
  return code
    .replaceAll("{{baseUrl}}", BASE_URL)
    .replaceAll("{{apiKey}}", PLACEHOLDER_KEY)
    .replaceAll("{{model}}", DEFAULT_MODEL)
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n")
    .trim();
}

const FENCED_CURL_LINE_PATTERN = /^\s*(?:\$\s+)?curl\b/m;
const README_LINK_PATTERN = /(?:^|\/)README\.md(?:$|[?#])/i;
const README_FACTS = [
  ["Base URL", BASE_URL],
  ["API key", PLACEHOLDER_KEY],
  ["Model name", "provider/model"],
];

function collectTokens(rootTokens) {
  const tokens = [];
  void marked.walkTokens(rootTokens, (token) => {
    tokens.push(token);
  });
  return tokens;
}

function hasFactBullet(tokens, label, value) {
  return tokens.some(
    (token) =>
      token.type === "list_item" &&
      token.text.startsWith(`**${label}:**`) &&
      collectTokens(token.tokens?.slice(0, 1) ?? []).some(
        (child) => child.type === "codespan" && child.text === value,
      ),
  );
}

function readmeLinksInIntro(rootTokens) {
  const firstSectionIndex = rootTokens.findIndex((t) => t.type === "heading" && t.depth === 2);
  const introTokens = collectTokens(
    firstSectionIndex === -1 ? rootTokens : rootTokens.slice(0, firstSectionIndex),
  );
  return introTokens.filter((t) => t.type === "link" && README_LINK_PATTERN.test(t.href));
}

function missingClientPageRequirements(markdown) {
  const rootTokens = marked.lexer(markdown);
  const tokens = collectTokens(rootTokens);
  const headings = new Set(
    tokens.filter((t) => t.type === "heading" && t.depth === 2).map((t) => t.text.trim()),
  );
  const missing = REQUIRED_HEADINGS.filter((h) => !headings.has(h)).map((h) => `missing ## ${h}`);
  const sharedFactsLinks = readmeLinksInIntro(rootTokens);
  if (sharedFactsLinks.length === 0) {
    missing.push("missing shared-facts link to README.md");
  }
  for (const link of sharedFactsLinks) {
    if (link.href !== "README.md") {
      missing.push(`non-plain README.md link: ${link.href}`);
    }
  }
  return missing;
}

function missingReadmeRequirements(markdown) {
  const tokens = collectTokens(marked.lexer(markdown));
  const missing = README_FACTS.filter(([label, value]) => !hasFactBullet(tokens, label, value)).map(
    ([label]) => `missing ${label} bullet`,
  );
  const hasFencedCurl = tokens.some(
    (t) =>
      t.type === "code" && t.codeBlockStyle !== "indented" && FENCED_CURL_LINE_PATTERN.test(t.text),
  );
  if (!hasFencedCurl) missing.push("missing fenced test block");
  return missing;
}

describe("docs/clients coverage", () => {
  it("covers every /v1 tool in docs/clients and links it from docs/clients/README.md", () => {
    const expected = new Set(["README.md", ...v1ToolIds.map((id) => `${id}.md`)]);
    const actual = fs.readdirSync(CLIENTS_DIR).filter((f) => f.endsWith(".md"));
    const readme = readClientFile("README.md");

    expect({
      unknownNonV1Tools: [...NON_V1_TOOLS].filter((id) => !(id in CLI_TOOLS)),
      missingClientPages: v1ToolIds.filter(
        (id) => !fs.existsSync(path.join(CLIENTS_DIR, `${id}.md`)),
      ),
      orphanClientPages: actual.filter((f) => !expected.has(f)),
      unlinkedInReadme: v1ToolIds.filter((id) => !readme.includes(`(${id}.md)`)),
    }).toEqual({
      unknownNonV1Tools: [],
      missingClientPages: [],
      orphanClientPages: [],
      unlinkedInReadme: [],
    });
  });

  it("includes required sections and a README.md link on every client page", () => {
    for (const id of v1ToolIds) {
      const issues = missingClientPageRequirements(readClientFile(`${id}.md`));
      expect(issues, `${id}.md layout issues`).toEqual([]);
    }
  });

  it("documents shared connection facts and a fenced test block in docs/clients/README.md", () => {
    expect(missingReadmeRequirements(readClientFile("README.md"))).toEqual([]);
  });

  it("matches manualFiles output for every tool with a manual builder", () => {
    for (const id of v1ToolIds) {
      if (!hasManual(id)) continue;
      const content = readClientFile(`${id}.md`);
      const files = manualFiles(id, buildSampleValues(id), PLACEHOLDER_KEY);
      expect(files.length, `${id} returned no manual files`).toBeGreaterThan(0);
      for (const file of files) {
        const expected = file.content.trim();
        if (expected.startsWith("{")) {
          expect(
            extractJsonBlocks(content),
            `${id}.md missing JSON manual config for ${file.file}`,
          ).toContainEqual(JSON.parse(expected));
        } else {
          expect(content, `${id}.md missing manual config for ${file.file}`).toContain(expected);
        }
      }
    }
  });

  it("matches guide code blocks and required guide steps from CLI_TOOLS", () => {
    for (const id of v1ToolIds) {
      const tool = CLI_TOOLS[id];
      if (tool.configType !== "guide") continue;
      const content = readClientFile(`${id}.md`);
      if (tool.codeBlock?.code) {
        expect(content, `${id}.md missing guide codeBlock`).toContain(
          renderGuideCodeBlock(tool.codeBlock.code),
        );
      } else {
        const targets = guideStepTargets(tool.guideSteps);
        expect(targets.length, `${id} has no verifiable guideSteps`).toBeGreaterThan(0);
        for (const target of targets) {
          expect(content, `${id}.md missing guide step term "${target}"`).toContain(target);
        }
      }
    }
  });

  it("uses current dashboard UI labels instead of stale controls", () => {
    const files = fs.readdirSync(CLIENTS_DIR).filter((f) => f.endsWith(".md"));
    for (const file of files) {
      const content = readClientFile(file);
      for (const pattern of STALE_UI_PATTERNS) {
        expect(content, `${file} contains stale UI label ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it("contains no secrets or real hosts in any docs/clients page", () => {
    const files = fs.readdirSync(CLIENTS_DIR).filter((f) => f.endsWith(".md"));
    for (const file of files) {
      const content = readClientFile(file);
      for (const pattern of SECRET_PATTERNS) {
        expect(content, `${file} matched secret pattern ${pattern}`).not.toMatch(pattern);
      }
      expect(findDisallowedHosts(content), `${file} contains disallowed host`).toEqual([]);
    }
  });
});
