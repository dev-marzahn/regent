import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DELETE, POST } from "../../src/app/api/cli-tools/droid-settings/route.js";

let home;
let settingsPath;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "regent-droid-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  settingsPath = path.join(home, ".factory", "settings.json");
  fs.mkdirSync(path.dirname(settingsPath));
  const customModels = [
    { id: "custom:mine-a", model: "mine-a", index: 0 },
    { id: "custom:regent-0", model: "old/pick", index: 1 },
    { id: "custom:mine-b", model: "mine-b", index: 2 },
  ];
  fs.writeFileSync(settingsPath, JSON.stringify({ customModels }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const readModels = () => JSON.parse(fs.readFileSync(settingsPath, "utf-8")).customModels;

async function connect(selection) {
  const response = await POST(
    new Request("http://localhost/api", {
      method: "POST",
      body: JSON.stringify({
        baseUrl: "http://localhost:20128",
        apiKey: "sk-demo-0123456789",
        ...selection,
      }),
    }),
  );
  expect(response.status).toBe(200);
  return readModels();
}

async function modelsAfterConnect(selection) {
  const customModels = await connect(selection);
  expect(customModels.map((m) => m.index)).toEqual(customModels.map((_, i) => i));
  return customModels.map((m) => m.model);
}

describe("Factory Droid model order", () => {
  it("puts the picked model first and the user's own models after Regent's", async () => {
    const models = ["demo/one", "demo/two", "demo/three"];
    expect(await modelsAfterConnect({ models, activeModel: "demo/two" })).toEqual([
      "demo/two",
      "demo/one",
      "demo/three",
      "mine-a",
      "mine-b",
    ]);
  });

  it("takes the first selected model when the request names no active one", async () => {
    expect(await modelsAfterConnect({ model: "demo/one" })).toEqual([
      "demo/one",
      "mine-a",
      "mine-b",
    ]);
  });

  it("leaves the user's first model first when no active model is picked", async () => {
    expect(await modelsAfterConnect({ models: ["demo/one"], activeModel: "" })).toEqual([
      "mine-a",
      "mine-b",
      "demo/one",
    ]);
  });

  describe.each([
    ["one own model", [{ id: "custom:mine-a", model: "mine-a", index: 0 }]],
    [
      "own models listed out of order",
      [
        { id: "custom:mine-b", model: "mine-b", index: 1 },
        { id: "custom:mine-a", model: "mine-a", index: 0 },
        { id: "custom:mine-c", model: "mine-c", index: 2 },
      ],
    ],
    [
      "own models with no index or a gap",
      [
        { id: "custom:mine-a", model: "mine-a" },
        { id: "custom:mine-b", model: "mine-b", index: 4 },
      ],
    ],
  ])("with %s", (_label, own) => {
    it.each(["demo/one", ""])(
      "disconnect puts them back (active model %j)",
      async (activeModel) => {
        fs.writeFileSync(settingsPath, JSON.stringify({ customModels: own }));
        for (const models of [["demo/one"], ["demo/one", "demo/two"]]) {
          const connected = await connect({ models, activeModel });
          const indexes = connected.flatMap(({ index }) => index ?? []);
          expect(new Set(indexes).size).toBe(indexes.length);
        }
        expect((await DELETE()).status).toBe(200);
        expect(readModels()).toEqual(own);
      },
    );
  });
});
