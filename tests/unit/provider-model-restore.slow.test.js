// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { takesModelsOfKind } from "@/app/(dashboard)/dashboard/providers/[id]/modelPages";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { useNotificationStore } from "@/store/notificationStore";
import {
  action,
  addInDialog,
  button,
  chip,
  chips,
  click,
  dialog,
  failure,
  field,
  host,
  offeredTypes,
  open,
  pick,
  pickType,
  refused,
  row,
  rows,
  server,
  serveProviderPages,
  settle,
  type,
  unreachable,
} from "./helpers/providerPage.js";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));

const OFFERED = ["gemini", "groq", "openai", "openrouter", "xai"];
const NOT_ON_THE_PROVIDERS_PAGE = ["assemblyai", "deepgram", "elevenlabs", "selfhosted-stt"];
const API_IS_SENT_NO_MODEL = ["codex"];
const HIDDEN = ["huggingface"];

const COMPATIBLE = { id: "openai-compatible-acme", type: "openai-compatible", prefix: "acme" };
const EMBEDDING = { id: "custom-embedding-acme", type: "custom-embedding", prefix: "emb" };

const added = (id, kind, extra) => ({
  providerAlias: "openai",
  id,
  type: kind,
  name: id,
  ...extra,
});
const toggle = (label) => dialog().querySelector(`[role=switch][aria-label="${label}"]`);
const suggestions = () =>
  [...host.querySelectorAll("button[title^='Add ']")].map((b) => b.title.replace("Add ", ""));
const notifications = () => useNotificationStore.getState().notifications.map((n) => n.message);

serveProviderPages();

let browserAlert;
beforeEach(() => {
  browserAlert = vi.fn();
  vi.stubGlobal("alert", browserAlert);
});

describe("adding a disabled model in the dialog", () => {
  it.each([
    ["llm", undefined, "gpt-4o"],
    ["llm", undefined, "my-chat"],
    ["stt", "stt", "whisper-1"],
    ["stt", "stt", "my-transcriber"],
    ["image", "image", "my-painter"],
  ])("shows its row at once (%s page %s, %s)", async (_kind, page, id) => {
    server.disabled = [id];
    server.stored = id.startsWith("my-") ? [added(id, page ?? "llm")] : [];
    await open("openai", page);
    await settle(() => expect(chips()).toEqual([id]));

    await addInDialog(id);

    expect(dialog()).toBeNull();
    expect(chips()).toEqual([]);
    const shown = [...host.querySelectorAll(".group code")].map((code) => code.textContent);
    expect(shown.filter((text) => text.startsWith(`openai/${id}`)).length).toBeGreaterThan(0);
  });

  it("shows a free model from Kilo's live list once, and doesn't suggest it", async () => {
    server.kiloFree = [{ id: "acme/free-one", name: "Free One", isFree: true }];
    server.suggested = [{ id: "acme/free-one" }, { id: "acme/other" }];
    server.disabled = ["acme/free-one"];
    await open("kilocode");
    await settle(() => expect(suggestions()).toEqual(["acme/other"]));

    await addInDialog("acme/free-one");

    expect(chips()).toEqual([]);
    expect(rows().filter((id) => id === "kc/acme/free-one")).toHaveLength(1);
    expect(action("kc/acme/free-one", "Remove custom model")).toBeNull();
    expect(suggestions()).toEqual(["acme/other"]);
  });
});

describe("renaming a chat model", () => {
  const rename = async (stored) => {
    server.stored = [stored];
    await open("openai");
    await settle(() => expect(row("openai/my-chat")).toBeDefined());
    await click(action("openai/my-chat", "Edit custom model"));
    await type(field("name"), "Ours");
  };

  it.each([
    ["without stored capabilities", undefined],
    ["with one stored", { vision: true }],
  ])("stores no other capability (%s)", async (_which, caps) => {
    await rename(added("my-chat", "llm", { caps }));
    await click(button("Save", dialog()));
    expect(server.stored).toEqual([added("my-chat", "llm", { name: "Ours", caps })]);
  });

  it("stores the capabilities that were switched", async () => {
    await rename(added("my-chat", "llm", { caps: { vision: true } }));
    await click(toggle("Vision"));
    await click(toggle("Reasoning"));
    await click(button("Save", dialog()));
    expect(server.stored[0].caps).toEqual({ vision: false, reasoning: true });
  });
});

describe("an add or rename that fails", () => {
  const failures = [
    ["refused", refused],
    ["unreachable", unreachable],
  ];

  it.each(failures)("keeps a chat model's dialog as it was when %s", async (_why, fail) => {
    await open("openai");
    await click(button("Add model"));
    await type(field("id"), "my-chat");
    await type(field("name"), "Mine");
    await click(toggle("Vision"));
    server.failing = fail;
    await click(button("Add Model", dialog()));

    expect(failure()).toBe("Couldn't add the model. Try again.");
    expect([field("id").value, field("name").value]).toEqual(["my-chat", "Mine"]);
    expect(toggle("Vision").getAttribute("aria-checked")).toBe("true");
    expect(browserAlert).not.toHaveBeenCalled();

    await click(toggle("Reasoning"));
    expect(failure()).toBeUndefined();
  });

  it.each(failures)("keeps a transcription model's dialog when %s", async (_why, fail) => {
    await open("openai", "stt");
    await click(button("Add model"));
    await type(field("id"), "my-transcriber");
    server.failing = fail;
    await click(button("Add Model", dialog()));
    expect(failure()).toBe("Couldn't add the model. Try again.");

    await pick("Transport", "gemini-live");
    expect(failure()).toBeUndefined();
    expect(browserAlert).not.toHaveBeenCalled();
  });

  it.each(failures)("keeps the rename when %s, and saves it on a retry", async (_why, fail) => {
    server.stored = [added("my-chat", "llm", { name: "Mine" })];
    await open("openai");
    const renameButton = () =>
      host.querySelector(".group:has(code) button[aria-label='Edit custom model']");
    await settle(() => expect(renameButton()).not.toBeNull());
    await click(renameButton());
    await type(field("name"), "Ours");
    server.failing = fail;
    await click(button("Save", dialog()));
    expect(failure()).toBe("Couldn't save the model. Try again.");
    expect(field("name").value).toBe("Ours");
    expect(browserAlert).not.toHaveBeenCalled();

    server.failing = null;
    await click(button("Save", dialog()));
    expect(dialog()).toBeNull();
    expect(server.stored).toMatchObject([{ id: "my-chat", name: "Ours" }]);
  });
});

describe("where a disabled model's button is", () => {
  const disableOneOfEach = () => {
    server.stored = [
      added("my-chat", "llm"),
      added("my-transcriber", "stt"),
      added("both", "llm"),
      added("both", "stt"),
    ];
    server.aliases = { house: "openai/aliased" };
    server.disabled = [
      "gpt-4o",
      "whisper-1",
      "tts-1",
      "my-chat",
      "my-transcriber",
      "both",
      "no-longer-listed",
      "aliased",
    ];
  };

  it.each([
    ["Providers", undefined, ["aliased", "both", "gpt-4o", "my-chat", "no-longer-listed"]],
    ["Transcription", "stt", ["both", "my-transcriber", "whisper-1"]],
    ["Speech", "tts", ["tts-1"]],
    ["Images", "image", []],
  ])("on the %s page", async (_name, page, expected) => {
    disableOneOfEach();
    await open("openai", page);
    await settle(() => expect(chips().sort()).toEqual(expected));

    const shown = [...host.querySelectorAll(".group code")].map((code) => code.textContent);
    const disabledRows = server.disabled.filter((id) => shown.includes(`openai/${id}`));
    expect(disabledRows).toEqual([]);
    expect(Boolean(button("Enable all"))).toBe(expected.length > 0);
    if (expected.length === 0) return;

    expect(host.textContent).toContain(`Disabled models · ${expected.length}`);
    const others = server.disabled.filter((id) => !expected.includes(id));
    await click(button("Enable all"));
    expect(server.disabled).toEqual(others);
    expect(chips()).toEqual([]);
    expect(button("Enable all")).toBeUndefined();
  });

  it.each([
    {
      which: "an added media model",
      providerId: "openai",
      chat: "gpt-4o",
      others: ["my-transcriber", "no-longer-listed"],
      shownOnceKnown: "no-longer-listed",
    },
    {
      which: "a built-in model of a kind without a page there",
      providerId: "nvidia",
      chat: "nvidia/nemotron-3.5-lightning-30b-a3b",
      others: ["nvidia/parakeet-ctc-1.1b-asr"],
      shownOnceKnown: "nvidia/parakeet-ctc-1.1b-asr",
    },
  ])(
    "waits for the added models ($which)",
    async ({ providerId, chat, others, shownOnceKnown }) => {
      let release;
      server.customModelsHeldBack = new Promise((resolve) => {
        release = resolve;
      });
      server.stored = [added("my-transcriber", "stt")];
      server.disabled = [chat, ...others];
      await open(providerId);
      await settle(() => expect(chips()).toEqual([chat]));

      await act(async () => release());
      await settle(() => expect(chips()).toEqual([chat, shownOnceKnown]));
    },
  );

  it.each(["tts", "stt"])(
    "on every media page of a provider the Providers page doesn't list (%s)",
    async (page) => {
      server.disabled = ["no-longer-listed"];
      await open("elevenlabs", page);
      await settle(() => expect(chips()).toEqual(["no-longer-listed"]));
    },
  );

  it("on the Embeddings page of a custom embedding endpoint", async () => {
    server.nodes = [EMBEDDING];
    server.disabled = ["no-longer-listed"];
    await open(EMBEDDING.id, "embedding");
    await settle(() => expect(chips()).toEqual(["no-longer-listed"]));
  });

  it("not among the suggested models meanwhile", async () => {
    server.suggested = [{ id: "acme/free-one" }, { id: "acme/free-two" }];
    server.stored = [{ ...added("acme/free-one", "llm"), providerAlias: "openrouter" }];
    server.disabled = ["acme/free-one"];
    await open("openrouter");
    await settle(() => expect(suggestions()).toEqual(["acme/free-two"]));
    expect(chips()).toEqual(["acme/free-one"]);
  });
});

describe("a compatible provider", () => {
  it("shows disabled models as buttons and restores them all", async () => {
    server.nodes = [COMPATIBLE];
    server.stored = ["on", "off"].map((id) => ({
      ...added(id, "llm"),
      providerAlias: COMPATIBLE.id,
    }));
    server.disabled = ["off", "aliased"];
    server.aliases = { house: `${COMPATIBLE.id}/aliased` };
    await open(COMPATIBLE.id);
    await settle(() => expect(chips()).toEqual(["off", "aliased"]));
    const listed = () =>
      [...host.querySelectorAll("code")]
        .map((code) => code.textContent)
        .filter((text) => text.startsWith("acme/"));
    expect(listed()).toEqual(["acme/on"]);
    expect(button("Disable all")).toBeUndefined();

    await click(chip("off"));
    expect(listed()).toEqual(["acme/on", "acme/off"]);

    await click(button("Enable all"));
    expect(server.disabled).toEqual([]);
    expect(listed()).toEqual(["acme/on", "acme/off", "acme/aliased"]);
    expect(button("Enable all")).toBeUndefined();
  });
});

describe("adding an id that is already added", () => {
  it("only turns capabilities on", async () => {
    server.stored = [added("my-chat", "llm", { name: "Mine", caps: { vision: true } })];
    await open("openai");
    await click(button("Add model"));
    await type(field("id"), "my-chat");
    await click(toggle("Reasoning"));
    await click(button("Add Model", dialog()));
    expect(server.stored).toEqual([
      added("my-chat", "llm", { name: "Mine", caps: { vision: true, reasoning: true } }),
    ]);
  });

  it("keeps the transport", async () => {
    const stored = added("my-transcriber", "stt", { transport: "gemini-live" });
    server.stored = [stored];
    await open("openai", "stt");
    await addInDialog("my-transcriber");
    expect(server.stored).toEqual([stored]);
  });

  it("isn't hidden by a built-in model of another kind", async () => {
    await open("openai", "stt");
    await addInDialog("gpt-4o");
    expect(action("openai/gpt-4o", "Remove custom model")).not.toBeNull();
  });
});

describe("a page whose API is sent no model", () => {
  const addedEarlier = { ...added("my-transcriber", "stt"), providerAlias: "cx" };

  it("lists the built-in model and has no way to add another", async () => {
    await open("codex", "stt");
    await settle(() => expect(rows()).toEqual(["cx/transcribe"]));
    expect(button("Add model")).toBeUndefined();
  });

  it("restores and removes a model added earlier", async () => {
    server.stored = [addedEarlier];
    server.disabled = [addedEarlier.id];
    await open("codex", "stt");
    await settle(() => expect(chips()).toEqual([addedEarlier.id]));

    await click(chip(addedEarlier.id));
    expect(rows()).toEqual(["cx/my-transcriber", "cx/transcribe"]);

    await click(action("cx/my-transcriber", "Remove custom model"));
    await settle(() => expect(rows()).toEqual(["cx/transcribe"]));
    expect(server.stored).toEqual([]);
  });

  it("points to the disabled models when none is listed", async () => {
    server.disabled = ["transcribe"];
    await open("codex", "stt");
    await settle(() => expect(chips()).toEqual(["transcribe"]));
    expect(host.textContent).toContain("All models here are disabled. Restore one below.");
    expect(host.textContent).not.toContain("add one by id");
  });

  it.each([
    ["codex", undefined],
    ["codex", "image"],
    ...["openai", ...NOT_ON_THE_PROVIDERS_PAGE].map((id) => [id, "stt"]),
  ])("leaves the button on other pages (%s, %s)", async (providerId, page) => {
    await open(providerId, page);
    expect(button("Add model")).toBeDefined();
  });
});

describe("a transcription model on the Providers page", () => {
  it("is offered at the providers whose transcription API is sent the model", () => {
    const transcribes = Object.values(AI_PROVIDERS)
      .filter((provider) => provider.serviceKinds?.includes("stt"))
      .map(({ id }) => id);
    const [offered, notOffered] = [true, false].map((answer) =>
      transcribes.filter((id) => takesModelsOfKind(id, "stt") === answer).sort(),
    );
    expect(offered).toEqual(OFFERED);
    expect(notOffered).toEqual(
      [...NOT_ON_THE_PROVIDERS_PAGE, ...API_IS_SENT_NO_MODEL, ...HIDDEN].sort(),
    );
  });

  it.each(["codex", "nvidia", "mistral"])("isn't offered at %s", async (providerId) => {
    await open(providerId);
    await click(button("Add model"));
    expect(await offeredTypes()).not.toContain("stt");
  });

  it.each([
    ["my-transcriber", "House ears", "House ears"],
    ["whisper-1", "House ears", "Whisper 1"],
  ])("says where %s went, under the name shown there", async (id, name, shownName) => {
    server.disabled = [id];
    await open("openai");
    await click(button("Add model"));
    await pickType("stt");
    expect(dialog().textContent).toContain(
      "Transcription models are listed on this provider's Transcription page in Media Providers.",
    );
    await type(field("id"), id);
    await type(field("name"), name);
    await click(button("Add Model", dialog()));
    expect(notifications()).toEqual([
      `Added ${shownName}. It's on OpenAI's Transcription page in Media Providers.`,
    ]);

    await open("openai", "stt");
    await settle(() => expect(row(`openai/${id}`)?.textContent).toContain(shownName));
  });
});
