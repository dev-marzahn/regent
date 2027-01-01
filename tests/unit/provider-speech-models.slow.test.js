// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vite-plus/test";
import { takesSpeechModels } from "@/app/(dashboard)/dashboard/providers/[id]/speechModels";
import { AI_PROVIDERS, getProvidersByKind } from "@/shared/constants/providers";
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

const TAKES_SPEECH_MODELS = [
  "elevenlabs",
  "fish-audio",
  "gemini",
  "inworld",
  "minimax",
  "minimax-cn",
  "nvidia",
  "ollama-local",
  "openai",
  "openrouter",
  "selfhosted-tts",
  "xiaomi-mimo",
];
const MODEL_IS_THE_VOICE = ["edge-tts", "google-tts", "local-device"];
const API_TAKES_NO_MODEL = ["xai"];
const NOT_SENT_YET = ["aws-polly"];
const HIDDEN = ["cartesia", "coqui", "playht", "tortoise"];

serveProviderPages();

const openSpeechPage = (providerId) => open(providerId, "tts");

describe("which providers take a speech model", () => {
  it("sorts every provider with speech into one group or the other", () => {
    const speaks = Object.values(AI_PROVIDERS).filter((p) => p.serviceKinds?.includes("tts"));
    const [takes, refuses] = [true, false].map((answer) =>
      speaks
        .map((p) => p.id)
        .filter((id) => takesSpeechModels(id) === answer)
        .sort(),
    );
    expect(takes).toEqual(TAKES_SPEECH_MODELS);
    expect(refuses).toEqual(
      [...MODEL_IS_THE_VOICE, ...API_TAKES_NO_MODEL, ...NOT_SENT_YET, ...HIDDEN].sort(),
    );
  });

  it("takes none where there is no Speech page", () => {
    const withPage = new Set(getProvidersByKind("tts").map((p) => p.id));
    const withoutPage = Object.keys(AI_PROVIDERS).filter((id) => !withPage.has(id));
    expect(withoutPage).toContain("deepgram");
    expect(withoutPage.filter(takesSpeechModels)).toEqual([]);
  });

  it("offers no way to add one at the others", async () => {
    await openSpeechPage("xai");
    expect(button("Add model")).toBeUndefined();
    expect(host.textContent).not.toContain("Models");

    await open("xai");
    await click(button("Add model"));
    expect(await offeredTypes()).toEqual(["llm", "stt"]);
  });
});

describe("a provider's Speech page", () => {
  it("adds, renames and removes a model without a reload", async () => {
    await openSpeechPage("elevenlabs");
    await addInDialog("el/eleven_v5", "Eleven v5");
    expect(dialog()).toBeNull();
    expect(row("el/eleven_v5").textContent).toContain("Eleven v5");
    const record = { providerAlias: "el", id: "eleven_v5", type: "tts", name: "Eleven v5" };
    expect(server.stored).toEqual([record]);

    await click(action("el/eleven_v5", "Edit custom model"));
    expect(field("id").readOnly).toBe(true);
    await type(field("name"), "Narrator");
    await click(button("Save", dialog()));
    expect(row("el/eleven_v5").textContent).toContain("Narrator");
    expect(server.stored).toEqual([{ ...record, name: "Narrator" }]);

    await click(action("el/eleven_v5", "Remove custom model"));
    expect(row("el/eleven_v5")).toBeUndefined();
    expect(server.stored).toEqual([]);
    expect(server.announced).toBe(3);
    expect(useNotificationStore.getState().notifications).toEqual([]);
  });

  it("lists every built-in model once, under its first name", async () => {
    await openSpeechPage("elevenlabs");
    expect(rows()).toEqual([
      "el/eleven_v4",
      "el/eleven_v4_turbo",
      "el/eleven_flash_v2_5",
      "el/eleven_flash_v2",
      "el/eleven_multilingual_v2",
      "el/eleven_v3",
    ]);
    expect(row("el/eleven_v4").textContent).toMatch(/^Eleven v4el\/eleven_v4/);
  });

  it("offers Disable only where it hides a listed model", async () => {
    await openSpeechPage("elevenlabs");
    expect(action("el/eleven_v4", "Disable this model")).toBeNull();
    expect(button("Disable all")).toBeUndefined();

    await openSpeechPage("openai");
    await settle(() => expect(row("openai/tts-1")).toBeDefined());
    expect(action("openai/tts-1", "Disable this model")).not.toBeNull();
  });

  it("gives an added model its built-in's row, and the row back when it goes", async () => {
    server.stored = [{ providerAlias: "openai", id: "tts-1", type: "tts", name: "House voice" }];
    await openSpeechPage("openai");
    expect(rows()).toEqual(["openai/tts-1", "openai/tts-1-hd", "openai/gpt-4o-mini-tts"]);
    expect(row("openai/tts-1").textContent).toContain("House voice");

    await click(action("openai/tts-1", "Remove custom model"));
    expect(row("openai/tts-1").textContent).toContain("TTS-1");
    expect(action("openai/tts-1", "Disable this model")).not.toBeNull();
  });

  it("shows a model stored as added and disabled as a chip until it is restored", async () => {
    server.stored = [{ providerAlias: "openai", id: "tts-9", type: "tts", name: "Nine" }];
    server.disabled = ["tts-9"];
    await openSpeechPage("openai");
    expect(row("openai/tts-9")).toBeUndefined();
    expect(chips()).toEqual(["tts-9"]);

    await click(chip("tts-9"));
    expect(chips()).toEqual([]);
    expect(action("openai/tts-9", "Edit custom model")).not.toBeNull();
  });

  it("restores a disabled model by adding it", async () => {
    server.disabled = ["tts-1"];
    await openSpeechPage("openai");
    expect(chips()).toEqual(["tts-1"]);
    await addInDialog("tts-1");
    expect(chips()).toEqual([]);
    expect(action("openai/tts-1", "Remove custom model")).not.toBeNull();
  });

  it("disables and restores speech models only", async () => {
    server.disabled = ["gpt-4o"];
    await openSpeechPage("openai");
    expect(button("Enable all")).toBeUndefined();

    await click(button("Disable all"));
    await click(button("Confirm", document.querySelector("[role=alertdialog]") ?? dialog()));
    expect(rows()).toEqual([]);
    expect(host.textContent).toContain("No models listed yet — add one by id.");
    expect(server.disabled).toEqual(["gpt-4o", "tts-1", "tts-1-hd", "gpt-4o-mini-tts"]);

    await click(button("Enable all"));
    expect(rows()).toHaveLength(3);
    expect(server.disabled).toEqual(["gpt-4o"]);
  });

  it("shows the id that works, without the chat models' thinking level", async () => {
    await open("gemini");
    await settle(() => expect(rows().some((id) => id.endsWith("(high)"))).toBe(true));

    await openSpeechPage("gemini");
    expect(row("gemini/gemini-2.5-flash-preview-tts")).toBeDefined();
  });

  it("shows no alias on a row", async () => {
    server.aliases = { "house-voice": "openai/tts-1", "house-chat": "openai/gpt-4o" };
    await open("openai");
    await settle(() => expect(host.textContent).toContain("house-chat"));

    await openSpeechPage("openai");
    expect(row("openai/tts-1")).toBeDefined();
    expect(host.textContent).not.toContain("house-voice");
  });

  it.each([
    ["elevenlabs", "el"],
    ["fish-audio", "fish"],
    ["xiaomi-mimo", "mimo"],
  ])("edits the record of a model stored under %s, not its alias", async (providerId, alias) => {
    const record = { providerAlias: providerId, id: "nine", type: "tts", name: "Nine" };
    server.stored = [record];
    await openSpeechPage(providerId);
    await addInDialog("nine", "Neun");
    expect(server.stored).toEqual([{ ...record, name: "Neun" }]);

    await click(action(`${alias}/nine`, "Edit custom model"));
    await type(field("name"), "Neuf");
    await click(button("Save", dialog()));
    expect(server.stored).toEqual([{ ...record, name: "Neuf" }]);

    await click(action(`${alias}/nine`, "Remove custom model"));
    expect(row(`${alias}/nine`)).toBeUndefined();
    expect(server.stored).toEqual([]);
  });
});

describe("a speech model that can't be saved", () => {
  const pages = [
    ["Speech page", "tts"],
    ["Providers page", undefined],
  ];

  it.each(
    pages.flatMap(([page, kind]) => [
      [page, "refused", kind, refused],
      [page, "unreachable", kind, unreachable],
    ]),
  )("keeps the dialog on the %s when the add is %s", async (_page, _why, kind, fail) => {
    await open("openai", kind);
    await click(button("Add model"));
    if (!kind) await pickType("tts");
    await type(field("id"), "tts-9");
    await type(field("name"), "Nine");
    server.failing = fail;
    await click(button("Add Model", dialog()));
    expect(failure()).toContain("Couldn't add the model. Try again.");
    expect([field("id").value, field("name").value]).toEqual(["tts-9", "Nine"]);
    expect(useNotificationStore.getState().notifications).toEqual([]);

    await type(field("name"), "Nine!");
    expect(failure()).toBeUndefined();
  });

  it("keeps the dialog when a rename fails, and closes it once a retry saves", async () => {
    server.stored = [{ providerAlias: "openai", id: "tts-9", type: "tts", name: "Nine" }];
    await openSpeechPage("openai");
    await click(action("openai/tts-9", "Edit custom model"));
    await type(field("name"), "Neun");
    server.failing = refused;
    await click(button("Save", dialog()));
    expect(failure()).toContain("Couldn't save the model. Try again.");

    server.failing = null;
    await click(button("Save", dialog()));
    expect(dialog()).toBeNull();
    expect(row("openai/tts-9").textContent).toContain("Neun");
  });
});

describe("adding a speech model on the Providers page", () => {
  it("says where it went, under its stored name", async () => {
    server.stored = [{ providerAlias: "openai", id: "tts-9", type: "tts", name: "Nine" }];
    await open("openai");
    await click(button("Add model"));
    await pickType("tts");
    expect(dialog().textContent).not.toMatch(/Capabilities|Transport/);
    await type(field("id"), "tts-9");
    await click(button("Add Model", dialog()));

    expect(useNotificationStore.getState().notifications).toMatchObject([
      {
        type: "success",
        message: "Added Nine. It's on OpenAI's Speech page in Media Providers.",
      },
    ]);
    expect(row("openai/tts-9")).toBeUndefined();
  });
});
