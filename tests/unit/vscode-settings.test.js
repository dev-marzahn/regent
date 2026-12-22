import { describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import vscodeSettings from "../../cli/src/cli/utils/vscodeSettings.js";

const { editVscodeSettings, parseVscodeSettings } = vscodeSettings;

const PROVIDER = { name: "Regent", baseURL: "http://localhost:20128/v1", apiKey: "sk-demo" };
const REGENTS = { "kilocode.customProvider": PROVIDER, "kilocode.defaultModel": "cc/demo" };

const comment = fc.constantFrom(
  "// note, with {braces}  ",
  '// "old": 1,',
  "/* block, */",
  "/* a\n b */",
);
const member = fc.record({
  above: fc.array(comment, { maxLength: 2 }),
  value: fc.oneof(fc.jsonValue(), fc.constantFrom("https://a//b", "a,}", "/* text */")),
  beforeComma: fc.constantFrom("", " ", " /* c */ "),
  afterComma: fc.oneof(
    fc.constant(""),
    comment.map((text) => ` ${text}`),
  ),
});
const settingsFile = fc
  .record({
    members: fc.array(member, { minLength: 1, maxLength: 4 }),
    header: fc.constantFrom("", "// my settings\n"),
    footer: fc.constantFrom("", "\n", "\n// end\n"),
    lastLine: fc.constantFrom("", "// last\n", "\n"),
    indent: fc.constantFrom("  ", "    ", "\t", ""),
    trailingComma: fc.boolean(),
    lineEnding: fc.constantFrom("\n", "\r\n"),
    mark: fc.constantFrom("", "\uFEFF"),
  })
  .map(({ members, header, footer, lastLine, indent, trailingComma, lineEnding, mark }) => {
    const lines = members.map(({ above, value, beforeComma, afterComma }, index) => {
      const comma = trailingComma || index < members.length - 1 ? "," : "";
      const own = `"own.${index}": ${JSON.stringify(value, null, indent)}${beforeComma}${comma}${afterComma}`;
      return [...above, own].map((line) => `${indent}${line}\n`).join("");
    });
    const text = `${header}{\n${lines.join("")}${lastLine}}${footer}`;
    return mark + text.replaceAll("\n", lineEnding);
  });

describe("editing VS Code's settings", () => {
  it("adds keys to any commented file, and removing them restores it byte for byte", async () => {
    await fc.assert(
      fc.property(settingsFile, (before) => {
        const connected = editVscodeSettings(before, { set: REGENTS });
        expect(parseVscodeSettings(connected)).toEqual({
          ...parseVscodeSettings(before),
          ...REGENTS,
        });
        expect(editVscodeSettings(connected, { remove: Object.keys(REGENTS) })).toBe(before);
      }),
    );
  });

  it.each([
    [
      "first",
      '{ // mine\n\t"x": 1, // was x\n\t/* a */ "a": 1\n}',
      '{ // mine\n\t // was x\n\t/* a */ "a": 1\n}',
    ],
    [
      "between",
      '{\n  "a": 1, // a\n  // about x\n  "x": {\n    "y": [1]\n  },\n  "b": 2,\n}',
      '{\n  "a": 1, // a\n  // about x\n  "b": 2,\n}',
    ],
    ["last", '{\n  "a": 1, // a\n  "x": 1 // x\n}', '{\n  "a": 1 // a\n   // x\n}'],
    ["only", '{\n  "x": 1,\n  // b\n}', "{\n  // b\n}"],
    ["on one line", '{ "a": 1, "x": 2, "b": 3, "x": 4 }', '{ "a": 1, "b": 3 }'],
    ["apart from its comma", '{\n  "x": 1 /* c */ ,\n  "a": 1\n}', '{\n   /* c */ \n  "a": 1\n}'],
  ])("removes a key that comes %s and keeps the comments around it", (_place, before, after) => {
    expect(editVscodeSettings(before, { remove: ["x"] })).toBe(after);
  });

  it.each([
    ["", '{\n  "a": {\n    "b": 1\n  }\n}\n'],
    ["\uFEFF", '\uFEFF{\n  "a": {\n    "b": 1\n  }\n}\n'],
    ["// mine", '// mine\n{\n  "a": {\n    "b": 1\n  }\n}\n'],
    ["{}", '{\n  "a": {\n    "b": 1\n  }\n}'],
    ['{ "c": 1 }', '{ "c": 1, "a": {"b":1} }'],
    ['{\r\n\t"c": 1\r\n}', '{\r\n\t"c": 1,\r\n\t"a": {\r\n\t\t"b": 1\r\n\t}\r\n}'],
  ])("sets a key in %j", (before, after) => {
    expect(editVscodeSettings(before, { set: { a: { b: 1 } } })).toBe(after);
    expect(editVscodeSettings(after, { set: { a: { b: 1 } } })).toBe(after);
  });

  it("changes only the fields that differ inside a key", () => {
    const before =
      '{ "a": {\n  "key": "old", // mine\n  "gone": 1,\n  "list": [1, /* two */ 2]\n} }';
    const after = '{ "a": {\n  "key": "new", // mine\n  "list": [1, /* two */ 2]\n} }';
    expect(editVscodeSettings(before, { set: { a: { list: [1, 2], key: "new" } } })).toBe(after);
  });

  it.each([
    [
      "the key",
      '{\n  "a": { "key": "sk-demo", "own": 1 }, // old\n  "b": 2,\n  "a": { "own": 1, "key": "sk-demo" }\n}',
      '{\n   // old\n  "b": 2,\n  "a": { "own": 1 }\n}',
    ],
    ["a field in it", '{ "a": { "own": "sk-demo", "own": 1 } }', '{ "a": { "own": 1 } }'],
    [
      "a deeper field",
      '{ "a": { "own": { "x": "sk-demo", "x": 1 }, "key": 2 } }',
      '{ "a": { "own": { "x": 1 } } }',
    ],
  ])("drops earlier duplicates of %s when setting it", (_place, before, after) => {
    const { a } = parseVscodeSettings(after);
    expect(editVscodeSettings(before, { set: { a } })).toBe(after);
  });

  it.each([
    '{"a" "sk-demo"}',
    '{"a": 1 "b": "sk-demo"}',
    '{"a": "sk-demo"',
    '["sk-demo"]',
    "{} sk-demo",
    '{"a": 1,, "b": 2}',
  ])("refuses %s without quoting it", (broken) => {
    const refusal = /^VS Code's settings are not a valid JSON object$/;
    expect(() => parseVscodeSettings(broken)).toThrow(refusal);
    expect(() => editVscodeSettings(broken, { set: REGENTS })).toThrow(refusal);
  });
});
