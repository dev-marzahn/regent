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

async function modelsAfterConnect(selection) {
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
  const { customModels } = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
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

  it.each([
    ["one own model", [{ id: "custom:mine-a", model: "mine-a", index: 0 }], ["mine-a"]],
    [
      "own models listed out of order",
      [
        { id: "custom:mine-b", model: "mine-b", index: 1 },
        { id: "custom:mine-a", model: "mine-a", index: 0 },
        { id: "custom:mine-c", model: "mine-c", index: 2 },
      ],
      ["mine-a", "mine-b", "mine-c"],
    ],
  ])("puts %s back in place on disconnect", async (_label, own, expectedOrder) => {
    fs.writeFileSync(settingsPath, JSON.stringify({ customModels: own }));
    await modelsAfterConnect({ models: ["demo/one", "demo/two"], activeModel: "demo/one" });
    expect((await DELETE()).status).toBe(200);
    const { customModels } = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
    expect(customModels.map(({ model, index }) => [model, index])).toEqual(
      expectedOrder.map((model, index) => [model, index]),
    );
  });
});
