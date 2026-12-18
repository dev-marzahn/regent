import { describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import {
  buildModelBlock,
  buildDelegationBlock,
  buildAuxRoleBlock,
  parseModelBlock,
  parseDelegationBlock,
  parseAuxRoles,
  upsertModelBlock,
  upsertDelegationBlock,
  upsertAuxRole,
  removeModelBlock,
  removeDelegationBlock,
  removeAuxRole,
  upsertEnvVar,
  removeEnvVar,
  hasRegentConfig,
  isCustomBlock,
  parseSttBlock,
  isRegentStt,
  buildSttBlock,
  upsertSttRegent,
  removeSttRegent,
  assertRoleName,
} from "../../src/app/api/cli-tools/hermes-settings/hermesYaml.js";

const modelKeys = (yaml) => yaml.match(/^model:/gm) || [];
const countOf = (yaml, pattern) => (yaml.match(pattern) || []).length;
const linesOf = (text) => text.split("\n").filter((line) => line !== "");

const modelArb = fc.stringMatching(/^[a-z][a-z0-9]{0,8}\/[a-z0-9][a-z0-9.-]{0,12}$/);
const baseUrlArb = fc
  .integer({ min: 1024, max: 65535 })
  .map((port) => `http://127.0.0.1:${port}/v1`);
const valueArb = fc.stringMatching(/^[a-z0-9]{1,8}$/);
const roleArb = fc.constantFrom("vision", "compression", "web_extract", "approval");

const foreignArb = fc
  .tuple(
    fc.uniqueArray(fc.constantFrom("agent", "display", "memory", "terminal"), { maxLength: 3 }),
    valueArb,
    fc.boolean(),
  )
  .map(([keys, value, withAliases]) => {
    const sections = keys.map((key) => `${key}:\n  setting: ${value}\n`).join("");
    const aliases = withAliases
      ? "model_aliases:\n  fav:\n    model: x\n    provider: anthropic\n"
      : "";
    return `${sections}${aliases}`;
  });

const modelStateArb = fc
  .tuple(foreignArb, fc.constantFrom("none", "sentinel", "mapping"))
  .map(([foreign, state]) => {
    const head = {
      none: "",
      sentinel: 'model: ""\n',
      mapping:
        'model:\n  provider: openrouter\n  default: anthropic/claude-opus-4.7\n  base_url: ""\n',
    }[state];
    return { foreign, yaml: `${head}${foreign}` };
  });

const sttStates = [
  { yaml: "", kept: [] },
  { yaml: 'stt:\n  enabled: true\n  language: "en"\n', kept: ['  language: "en"'] },
  {
    yaml: 'stt:\n  enabled: true\n  language: "id"\n  echo_transcripts: false\n  local:\n    model: base\n    auto_install: false\n',
    kept: [
      '  language: "id"',
      "  echo_transcripts: false",
      "    model: base",
      "    auto_install: false",
    ],
  },
  {
    yaml: 'stt:\n  provider: "local"\n  openai:\n    model: "old"\n  language: "fr"\n',
    kept: ['  language: "fr"'],
  },
  { yaml: 'stt:\n  openai:\n    base_url: "https://old.example/v1"', kept: [] },
];
const sttStateArb = fc.tuple(foreignArb, fc.constantFrom(...sttStates)).map(([foreign, state]) => ({
  yaml: `${foreign}${state.yaml}`,
  kept: [...state.kept, ...linesOf(foreign)],
}));

const envKeyArb = fc.uniqueArray(
  fc.constantFrom("TELEGRAM_BOT_TOKEN", "DISCORD_ALLOWED_USERS", "A", "B"),
  { maxLength: 4 },
);
const envValueArb = fc.stringMatching(/^[A-Za-z0-9_.-]{1,20}$/);
const envFileArb = fc
  .tuple(envKeyArb, envValueArb)
  .map(([keys, value]) => keys.map((key) => `${key}=${value}\n`).join(""));

describe("hermes model block", () => {
  it("writes one parseable block, is stable on re-write, and removes cleanly", async () => {
    await fc.assert(
      fc.property(modelStateArb, modelArb, baseUrlArb, ({ foreign, yaml }, model, baseUrl) => {
        const out = upsertModelBlock(yaml, buildModelBlock(model, baseUrl));
        expect(modelKeys(out)).toHaveLength(1);
        expect(parseModelBlock(out)).toMatchObject({
          default: model,
          provider: "custom",
          base_url: baseUrl,
        });
        const settled = upsertModelBlock(out, buildModelBlock(model, baseUrl));
        expect(upsertModelBlock(settled, buildModelBlock(model, baseUrl))).toBe(settled);
        expect(parseModelBlock(settled)).toEqual(parseModelBlock(out));
        expect(out).toContain(foreign);
        expect(removeModelBlock(out)).toBe(foreign);
      }),
    );
  });

  it("removes the scalar sentinel line and keeps the other settings", async () => {
    await fc.assert(
      fc.property(foreignArb, (foreign) => {
        expect(removeModelBlock(`model: ""\n${foreign}`)).toBe(foreign);
      }),
    );
  });

  it("leaves a file without a model key untouched on remove", async () => {
    await fc.assert(
      fc.property(foreignArb, (foreign) => {
        expect(removeModelBlock(foreign)).toBe(foreign);
      }),
    );
  });

  it("prepends the block to a file without a model key and handles an empty file", () => {
    expect(
      upsertModelBlock(
        "agent:\n  timeout: 30\n",
        buildModelBlock("m", "http://127.0.0.1:1/v1"),
      ).startsWith("model:"),
    ).toBe(true);
    expect(upsertModelBlock("", buildModelBlock("m", "http://127.0.0.1:1/v1"))).toContain(
      'default: "m"',
    );
  });

  it("reads nothing from the unconfigured sentinel", () => {
    expect(parseModelBlock('model: ""\nagent:\n  reasoning_effort: medium\n')).toBeNull();
    expect(parseModelBlock("")).toBeNull();
  });
});

describe("hermes delegation and auxiliary blocks", () => {
  it("round-trips the delegation block without duplicating or disturbing foreign content", async () => {
    await fc.assert(
      fc.property(foreignArb, modelArb, modelArb, baseUrlArb, (foreign, first, second, baseUrl) => {
        const once = upsertDelegationBlock(foreign, buildDelegationBlock(first, baseUrl));
        expect(parseDelegationBlock(once)).toMatchObject({
          model: first,
          provider: "custom",
          base_url: baseUrl,
        });
        const twice = upsertDelegationBlock(once, buildDelegationBlock(second, baseUrl));
        expect(countOf(twice, /^delegation:/gm)).toBe(1);
        expect(parseDelegationBlock(twice).model).toBe(second);
        expect(upsertDelegationBlock(twice, buildDelegationBlock(second, baseUrl))).toBe(twice);
        expect(removeDelegationBlock(twice)).toBe(foreign);
      }),
    );
  });

  it("appends a newline before the delegation block when the file lacks one", () => {
    const out = upsertDelegationBlock(
      "agent:\n  timeout: 30",
      buildDelegationBlock("m", "http://127.0.0.1:1/v1"),
    );
    expect(out.startsWith("agent:\n  timeout: 30\ndelegation:")).toBe(true);
  });

  it("tracks auxiliary roles through upsert, replace and removal", async () => {
    await fc.assert(
      fc.property(
        foreignArb,
        fc.uniqueArray(roleArb, { minLength: 1, maxLength: 4 }),
        fc.array(modelArb, { minLength: 4, maxLength: 4 }),
        modelArb,
        baseUrlArb,
        (foreign, roles, models, replacement, baseUrl) => {
          let yaml = foreign;
          roles.forEach((role, index) => {
            yaml = upsertAuxRole(yaml, role, buildAuxRoleBlock(role, models[index], baseUrl));
          });
          const parsed = parseAuxRoles(yaml);
          expect(Object.keys(parsed).sort()).toEqual([...roles].sort());
          roles.forEach((role, index) => expect(parsed[role].model).toBe(models[index]));

          const replaced = upsertAuxRole(
            yaml,
            roles[0],
            buildAuxRoleBlock(roles[0], replacement, baseUrl),
          );
          expect(parseAuxRoles(replaced)[roles[0]].model).toBe(replacement);
          expect(Object.keys(parseAuxRoles(replaced))).toHaveLength(roles.length);
          expect(
            upsertAuxRole(replaced, roles[0], buildAuxRoleBlock(roles[0], replacement, baseUrl)),
          ).toBe(replaced);

          let remaining = replaced;
          roles.forEach((role, index) => {
            remaining = removeAuxRole(remaining, role);
            expect(Object.keys(parseAuxRoles(remaining))).toHaveLength(roles.length - index - 1);
          });
          expect(remaining).toBe(foreign);
          expect(removeAuxRole(foreign, roles[0])).toBe(foreign);
        },
      ),
    );
  });

  it.each([["../x"], ["a b"], [""], ["x".repeat(65)]])("rejects the role name %j", (role) => {
    expect(() => assertRoleName(role)).toThrow(/Invalid Hermes role name/);
  });
});

describe("hermes stt block", () => {
  it("parses the block it built and reads the openai sub-block", async () => {
    await fc.assert(
      fc.property(modelArb, baseUrlArb, (model, baseUrl) => {
        const parsed = parseSttBlock(buildSttBlock(model, baseUrl));
        expect(parsed).toMatchObject({
          enabled: "true",
          provider: "openai",
          model,
          base_url: baseUrl,
          api_key: "${OPENAI_API_KEY}",
        });
        expect(isRegentStt(parsed)).toBe(true);
      }),
    );
  });

  it("writes parseable wiring, is stable on re-write, and removes only what it wrote", async () => {
    await fc.assert(
      fc.property(
        sttStateArb,
        modelArb,
        modelArb,
        baseUrlArb,
        ({ yaml, kept }, model, nextModel, baseUrl) => {
          const out = upsertSttRegent(yaml, model, baseUrl);
          expect(countOf(out, /^stt:/gm)).toBe(1);
          expect(parseSttBlock(out)).toMatchObject({
            provider: "openai",
            model,
            base_url: baseUrl,
          });
          expect(isRegentStt(parseSttBlock(out))).toBe(true);
          expect(upsertSttRegent(out, model, baseUrl)).toBe(out);
          expect(countOf(out, /^ {4}model: "/gm)).toBe(1);

          const rewritten = upsertSttRegent(out, nextModel, baseUrl);
          expect(parseSttBlock(rewritten).model).toBe(nextModel);
          expect(countOf(rewritten, /^stt:/gm)).toBe(1);

          const removed = removeSttRegent(out);
          expect(isRegentStt(parseSttBlock(removed))).toBe(false);
          for (const line of kept) expect(linesOf(removed)).toContain(line);
          for (const leaked of [model, baseUrl, "${OPENAI_API_KEY}"])
            expect(removed).not.toContain(leaked);
        },
      ),
    );
  });

  it("drops the whole block when it only ever contained our keys", async () => {
    await fc.assert(
      fc.property(foreignArb, modelArb, baseUrlArb, (foreign, model, baseUrl) => {
        const removed = removeSttRegent(upsertSttRegent(foreign, model, baseUrl));
        expect(removed).toBe(foreign);
      }),
    );
  });

  it("keeps stt.local.model out of reach and the fresh-install sentinel intact", () => {
    const out = upsertSttRegent(
      'model: ""\nstt:\n  local:\n    model: base\n',
      "groq/whisper-large-v3",
      "http://127.0.0.1:1/v1",
    );
    expect(out).toContain('model: ""');
    expect(out).toContain("    model: base");
    expect(parseSttBlock(out).model).toBe("groq/whisper-large-v3");
  });

  it("returns null when there is no stt section", () => {
    expect(parseSttBlock('model: ""\n')).toBeNull();
    expect(isRegentStt(null)).toBe(false);
  });

  it.each([
    ["foreign settings", 'stt:\n  language: "id"\n  local:\n    model: base\n'],
    ["no stt section", 'model: ""\nagent:\n  reasoning_effort: medium\n'],
  ])("treats removal as a no-op for %s", (_label, yaml) => {
    expect(removeSttRegent(yaml)).toBe(yaml);
  });

  it.each([
    [
      "the user's own openai key",
      'stt:\n  provider: "openai"\n  openai:\n    base_url: "https://api.openai.com/v1"\n    api_key: sk-user\n',
    ],
    [
      "a different backend",
      'stt:\n  provider: "local"\n  openai:\n    api_key: ${OPENAI_API_KEY}\n',
    ],
    [
      "only foreign settings",
      'stt:\n  enabled: true\n  language: "id"\n  local:\n    model: base\n',
    ],
  ])("does not claim %s as ours", (_label, yaml) => {
    expect(isRegentStt(parseSttBlock(yaml))).toBe(false);
  });
});

describe("hermes .env helpers", () => {
  it("upserts one key line, replaces an old value, and removes only that key", async () => {
    await fc.assert(
      fc.property(
        envFileArb,
        envValueArb,
        envValueArb,
        fc.boolean(),
        (env, first, second, trailingNewline) => {
          const base = trailingNewline ? env : env.replace(/\n$/, "");
          const once = upsertEnvVar(base, "OPENAI_API_KEY", first);
          expect(countOf(once, /^OPENAI_API_KEY=/gm)).toBe(1);
          expect(linesOf(once)).toContain(`OPENAI_API_KEY=${first}`);
          for (const line of linesOf(base)) expect(linesOf(once)).toContain(line);
          expect(upsertEnvVar(once, "OPENAI_API_KEY", first)).toBe(once);

          const twice = upsertEnvVar(once, "OPENAI_API_KEY", second);
          expect(countOf(twice, /^OPENAI_API_KEY=/gm)).toBe(1);
          expect(linesOf(twice)).toContain(`OPENAI_API_KEY=${second}`);
          expect(linesOf(removeEnvVar(twice, "OPENAI_API_KEY"))).toEqual(linesOf(base));
        },
      ),
    );
  });

  it("writes a lone key into an empty file", async () => {
    await fc.assert(
      fc.property(envValueArb, (value) => {
        expect(upsertEnvVar("", "OPENAI_API_KEY", value)).toBe(`OPENAI_API_KEY=${value}\n`);
      }),
    );
  });
});

describe("9router detection", () => {
  it.each([
    [{ provider: "custom", base_url: "http://127.0.0.1:20128/v1" }, true],
    [{ provider: "custom", base_url: "http://localhost:20128/v1" }, true],
    [{ provider: "openrouter", base_url: "http://127.0.0.1:1/v1" }, false],
    [{ provider: "custom", base_url: "https://abc.ngrok.app/v1" }, false],
    [{ provider: "custom" }, false],
    [null, false],
  ])("hasRegentConfig(%j) is %s", (cfg, expected) => {
    expect(hasRegentConfig(cfg)).toBe(expected);
  });

  it.each([
    [{ provider: "custom" }, true],
    [{ provider: "openrouter" }, false],
    [null, false],
  ])("isCustomBlock(%j) is %s", (cfg, expected) => {
    expect(isCustomBlock(cfg)).toBe(expected);
  });
});
