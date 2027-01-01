// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useNotificationStore } from "@/store/notificationStore";
import {
  addInDialog,
  button,
  chips,
  click,
  host,
  open,
  refused,
  server,
  serveProviderPages,
  settle,
  type,
  unreachable,
} from "./helpers/providerPage.js";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));

const COMPATIBLE = { id: "openai-compatible-acme", type: "openai-compatible", prefix: "acme" };
const FAILURES = [
  ["refused", refused],
  ["unreachable", unreachable],
];

serveProviderPages();

let browserAlert;
beforeEach(() => {
  browserAlert = vi.fn();
  vi.stubGlobal("alert", browserAlert);
});

const note = () => {
  const shown = host.querySelector(".cf-note[data-open=true]:has(button[aria-label=Dismiss])");
  return shown && [shown.getAttribute("role"), shown.querySelector("p").textContent];
};
const idField = () => host.querySelector("#new-compatible-model-input");
const addTypedId = () => click(button("Add", idField().parentElement.parentElement));
const lists =
  (...models) =>
  () =>
    Response.json({ models });
const failFor =
  (...ids) =>
  (sent) =>
    ids.includes(sent.id) ? refused() : undefined;
const storedIds = () => server.stored.map(({ id }) => id);

const openWithAccount = async (providerId) => {
  server.connections = [{ id: "account-1", provider: providerId, name: "Demo" }];
  await open(providerId);
};
const openCompatible = async () => {
  server.nodes = [COMPATIBLE];
  await openWithAccount(COMPATIBLE.id);
};
const importModels = async (label = "Import from /models") => {
  await click(button(label));
  await settle(() => expect(note()).not.toBeNull());
  expect(browserAlert).not.toHaveBeenCalled();
  return note();
};

describe("a compatible provider's id field", () => {
  it.each(FAILURES)("keeps the id of an add that is %s, until it is saved", async (_why, fail) => {
    await openCompatible();
    await type(idField(), "my-chat");
    server.failing = fail;
    await addTypedId();

    expect(note()).toEqual(["alert", "Couldn't add the model. Try again."]);
    expect(idField().value).toBe("my-chat");
    expect(browserAlert).not.toHaveBeenCalled();

    server.failing = null;
    await addTypedId();
    expect(note()).toBeNull();
    expect(idField().value).toBe("");
    expect(storedIds()).toEqual(["my-chat"]);
  });

  it("says when the id is already a row, until the id changes", async () => {
    server.stored = [{ providerAlias: COMPATIBLE.id, id: "my-chat", type: "llm" }];
    await openCompatible();
    await settle(() => expect(host.textContent).toContain("acme/my-chat"));
    await type(idField(), "my-chat");
    await addTypedId();

    expect(note()).toEqual(["status", "Model already exists for this provider."]);
    expect(idField().value).toBe("my-chat");
    expect(browserAlert).not.toHaveBeenCalled();

    await type(idField(), "my-chat-2");
    expect(note()).toBeNull();
  });
});

describe("a suggested model", () => {
  it.each(FAILURES)("keeps its button when the add is %s", async (_why, fail) => {
    server.suggested = [{ id: "acme/free-one" }];
    await open("openrouter");
    const suggestion = () => host.querySelector("button[title='Add acme/free-one']");
    await settle(() => expect(suggestion()).not.toBeNull());
    server.failing = fail;
    await click(suggestion());

    expect(useNotificationStore.getState().notifications).toMatchObject([
      { type: "error", message: "Couldn't add the model. Try again." },
    ]);
    expect(suggestion()).not.toBeNull();
    expect(browserAlert).not.toHaveBeenCalled();
  });
});

describe.each([
  ["a compatible provider", openCompatible],
  ["Cline", () => openWithAccount("cline")],
])("an import at %s", (_where, openPage) => {
  const [a, b, c] = ["a", "b", "c"].map((id) => ({ id }));

  it.each([
    ["all added", [a, b], [], ["status", "Added 2 models."], ["a", "b"]],
    ["one added", [a, a], [], ["status", "Added 1 model."], ["a"]],
    [
      "some failed",
      [a, b, c],
      ["a"],
      ["status", "Added 2 models. Couldn't add 1. Try again."],
      ["b", "c"],
    ],
    ["all failed", [a, b], ["a", "b"], ["alert", "Couldn't add the models. Try again."], []],
    ["the only one failed", [a], ["a"], ["alert", "Couldn't add the model. Try again."], []],
  ])("says what happened: %s", async (_outcome, listed, failing, said, stored) => {
    server.modelList = lists(...listed);
    server.failing = failFor(...failing);
    await openPage();
    expect(await importModels()).toEqual(said);
    expect(storedIds()).toEqual(stored);
  });

  it.each([
    [
      "Regent's error",
      () => Response.json({ error: "No valid token found" }, { status: 401 }),
      "No valid token found",
    ],
    [
      "an error without words",
      () => Response.json({}, { status: 500 }),
      "Couldn't fetch the models. Try again.",
    ],
    [
      "an answer that isn't JSON",
      () => new Response("<html>", { status: 502 }),
      "Couldn't fetch the models. Try again.",
    ],
    ["no answer", unreachable, "Couldn't fetch the models. Try again."],
  ])("says why the list couldn't be fetched: %s", async (_why, modelList, said) => {
    server.modelList = modelList;
    await openPage();
    expect(await importModels()).toEqual(["alert", said]);
    expect(storedIds()).toEqual([]);
  });

  it("leaves disabled models disabled, also one disabled while it runs", async () => {
    server.modelList = lists(a, b, c);
    server.disabled = ["a"];
    await openPage();
    await settle(() => expect(chips()).toEqual(["a"]));
    server.failing = ({ id }) => {
      if (id === "b") server.disabled = ["a", "c"];
    };

    expect(await importModels()).toEqual(["status", "Added 2 models."]);
    expect(storedIds()).toEqual(["b", "c"]);
    expect(server.disabled).toEqual(["a", "c"]);
    expect(chips().sort()).toEqual(["a", "c"]);

    expect(await importModels()).toEqual([
      "status",
      "All models already exist, no new models added",
    ]);
    expect(storedIds()).toEqual(["b", "c"]);
  });
});

describe("an import at a compatible provider", () => {
  it("says when the list is empty", async () => {
    await openCompatible();
    expect(await importModels()).toEqual(["status", "No models returned"]);
  });

  it("skips an entry that isn't a model, and can run again", async () => {
    server.modelList = lists(null, { id: "a" });
    await openCompatible();
    expect(await importModels()).toEqual(["status", "Added 1 model."]);
    expect(storedIds()).toEqual(["a"]);

    expect(await importModels()).toEqual([
      "status",
      "All models already exist, no new models added",
    ]);
  });
});

describe("an import at Cline", () => {
  it("adds nothing from the built-in list Regent falls back to", async () => {
    server.modelList = () =>
      Response.json({ models: [{ id: "a" }], warning: "Cline returned no live models." });
    await openWithAccount("cline");
    expect(await importModels()).toEqual(["alert", "Cline returned no live models."]);
    expect(storedIds()).toEqual([]);
  });

  it("skips built-in models, and its Note goes with the next add", async () => {
    server.modelList = lists({ id: "openai/gpt-5.4" });
    await openWithAccount("cline");
    expect(await importModels()).toEqual([
      "status",
      "All models already exist, no new models added",
    ]);
    await addInDialog("my-chat");
    expect(note()).toBeNull();
  });
});

describe("Fetch Qoder Models", () => {
  const LISTED = [
    { id: "qoder/auto", name: "Auto 2" },
    { id: "qoder/lite", name: "Lite 2" },
  ];

  it("gives every listed model its latest name, and restores none", async () => {
    server.modelList = lists(...LISTED);
    server.stored = [{ providerAlias: "qd", id: "auto", type: "llm", name: "Auto 1" }];
    server.disabled = ["lite"];
    await openWithAccount("qoder");

    expect(await importModels("Fetch Qoder Models")).toEqual(["status", "Updated 2 models."]);
    expect(server.stored).toMatchObject([
      { providerAlias: "qd", id: "auto", name: "Auto 2" },
      { providerAlias: "qd", id: "lite", name: "Lite 2" },
    ]);
    expect(server.disabled).toEqual(["lite"]);
    expect(host.textContent).toContain("Auto 2");
  });

  const [auto, lite] = LISTED;

  it.each([
    [
      "some failed",
      [auto, lite],
      ["auto"],
      ["status", "Updated 1 model. Couldn't update 1. Try again."],
      ["lite"],
    ],
    [
      "all failed",
      [auto, lite],
      ["auto", "lite"],
      ["alert", "Couldn't update the models. Try again."],
      [],
    ],
    ["one updated", [auto], [], ["status", "Updated 1 model."], ["auto"]],
    [
      "the only one failed",
      [auto],
      ["auto"],
      ["alert", "Couldn't update the model. Try again."],
      [],
    ],
    ["an empty list", [], [], ["status", "No models returned"], []],
  ])("says what happened: %s", async (_outcome, listed, failing, said, stored) => {
    server.modelList = lists(...listed);
    server.failing = failFor(...failing);
    await openWithAccount("qoder");
    expect(await importModels("Fetch Qoder Models")).toEqual(said);
    expect(storedIds()).toEqual(stored);
  });

  it("says why the list couldn't be fetched", async () => {
    server.modelList = () =>
      Response.json({ models: [], warning: "Failed to fetch Qoder models." });
    await openWithAccount("qoder");
    expect(await importModels("Fetch Qoder Models")).toEqual([
      "alert",
      "Failed to fetch Qoder models.",
    ]);
  });
});
