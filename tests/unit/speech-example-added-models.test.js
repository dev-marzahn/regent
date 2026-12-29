// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { SttExample } from "@/app/(dashboard)/dashboard/media-providers/workbench/examples/SttExample";
import { TtsExample } from "@/app/(dashboard)/dashboard/media-providers/workbench/examples/TtsExample";

let host;
let root;
let readAddedModels;
let spoken;

const answers = {
  "/api/models/custom": () => readAddedModels(),
  "/api/v1/audio/speech": (init) => {
    spoken.push(JSON.parse(init.body).model);
    return new Response("audio", { headers: { "content-type": "audio/mpeg" } });
  },
};

beforeEach(() => {
  spoken = [];
  addedModels();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url, init) => answers[url]?.(init) ?? Response.json({}));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function addedModels(...models) {
  readAddedModels = async () => Response.json({ models });
}

const speechModel = (providerAlias, id, name = id) => ({ providerAlias, id, name, type: "tts" });
const open = (providerId) => act(async () => root.render(h(TtsExample, { providerId })));
const change = () =>
  act(async () => {
    window.dispatchEvent(new CustomEvent("customModelChanged"));
  });

const modelSelect = () => host.querySelector("select");
const listedNames = () => [...modelSelect().options].map((option) => option.textContent);
const pickedName = () => modelSelect().selectedOptions[0].textContent;
const button = (text) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent.includes(text));

async function pick(name) {
  await act(async () => {
    const select = modelSelect();
    select.value = [...select.options].find((option) => option.textContent === name).value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function type(placeholder, text) {
  await act(async () => {
    const input = host.querySelector(`input[placeholder^="${placeholder}"]`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function speak() {
  await act(async () => button("Speak").click());
  return spoken.at(-1);
}

it.each([
  ["openai", "openai"],
  ["openrouter", "openrouter"],
  ["nvidia", "nvidia"],
  ["ollama-local", "ollama-local"],
  ["elevenlabs", "el"],
  ["gemini", "gemini"],
  ["xiaomi-mimo", "mimo"],
  ["cartesia", "cartesia"],
  ["inworld", "inworld"],
  ["playht", "playht"],
  ["minimax", "minimax"],
  ["minimax-cn", "minimax-cn"],
  ["fish-audio", "fish"],
])("at %s an added model is listed by name and spoken without a voice", async (provider, alias) => {
  addedModels(
    speechModel(alias, "acme/newspeech-9", "New Speech"),
    speechModel("another-provider", "elsewhere", "Elsewhere"),
    { ...speechModel(alias, "listener", "Listener"), type: "stt" },
  );
  await open(provider);
  const names = listedNames();
  expect(names.length).toBeGreaterThan(1);
  expect(names.at(-1)).toBe("New Speech");
  expect(names).not.toContain("Elsewhere");
  expect(names).not.toContain("Listener");

  await pick("New Speech");
  expect(await speak()).toBe(`${alias}/acme/newspeech-9`);
});

it("a voice picked for one model stays off the others", async () => {
  addedModels(
    speechModel("fish", "one"),
    speechModel("fish-audio", "two"),
    speechModel("fish", "s1", "My S1"),
  );
  await open("fish-audio");
  expect(listedNames()).toEqual(["S2.1 Pro Free", "S2.1 Pro", "S2 Pro", "My S1", "one", "two"]);

  await type("e.g. CwhRB", "ann");
  expect(await speak()).toBe("fish/s2.1-pro-free/ann");
  await pick("one");
  expect(await speak()).toBe("fish/one");
  await type("e.g. CwhRB", "ben");
  expect(await speak()).toBe("fish/one/ben");
  await pick("two");
  expect(await speak()).toBe("fish/two");
  await pick("My S1");
  expect(await speak()).toBe("fish/s1/ann");
});

it("the list follows an add, a rename and a removal, and a removed pick falls back to the first model", async () => {
  await open("openai");
  const builtIn = listedNames();

  addedModels(speechModel("openai", "newspeech-9"));
  await change();
  expect(listedNames()).toEqual([...builtIn, "newspeech-9"]);
  await pick("newspeech-9");

  addedModels(speechModel("openai", "newspeech-9", "New Speech"));
  await change();
  expect(pickedName()).toBe("New Speech");
  expect(await speak()).toBe("openai/newspeech-9");

  addedModels();
  await change();
  expect(listedNames()).toEqual(builtIn);
  expect(pickedName()).toBe(builtIn[0]);
  expect(await speak()).toBe("openai/gpt-4o-mini-tts/alloy");
});

it("a removed model that is added again comes back unpicked and without its old voice", async () => {
  addedModels(speechModel("fish", "one"));
  await open("fish-audio");
  await pick("one");
  await type("e.g. CwhRB", "ben");

  addedModels();
  await change();
  addedModels(speechModel("fish", "one"));
  await change();

  expect(pickedName()).toBe("S2.1 Pro Free");
  await pick("one");
  expect(await speak()).toBe("fish/one");
});

it.each([
  ["xai", "xai/grok-tts/eve"],
  ["coqui", "coqui/tts_models/en/ljspeech/tacotron2-DDC"],
  ["tortoise", "tortoise/tortoise-v2"],
])("%s, whose API takes no model, offers none", async (provider, spokenId) => {
  addedModels(speechModel(provider, "newspeech-9"));
  await open(provider);
  expect(modelSelect()).toBeNull();
  expect(await speak()).toBe(spokenId);
});

it("a slow answer from before a change does not bring the old list back", async () => {
  await open("openai");
  let answerLate;
  readAddedModels = () => new Promise((resolve) => (answerLate = resolve));
  await change();
  addedModels(speechModel("openai", "fresh"));
  await change();
  await act(async () => answerLate(Response.json({ models: [speechModel("openai", "stale")] })));

  expect(listedNames()).toContain("fresh");
  expect(listedNames()).not.toContain("stale");
});

it.each([
  ["an error answer", async () => Response.json({ error: "locked" }, { status: 500 })],
  ["no answer", () => Promise.reject(new Error("offline"))],
])("with %s for the added models the built-in ones still speak", async (_case, unreadable) => {
  readAddedModels = unreadable;
  await open("openai");
  expect(listedNames()).toHaveLength(3);
  await pick("TTS-1");
  await act(async () => button("Nova").click());
  expect(await speak()).toBe("openai/tts-1/nova");
});

it("self-hosted TTS keeps its typed model", async () => {
  addedModels(speechModel("selfhosted-tts", "newspeech-9"));
  await open("selfhosted-tts");
  expect(modelSelect()).toBeNull();

  await type("e.g. kokoro", "my-model");
  await type("e.g. af_heart", "ann");
  expect(await speak()).toBe("selfhosted-tts/my-model/ann");
});

it("the transcription example lists added transcription models only", async () => {
  addedModels(
    { ...speechModel("openai", "listener", "Listener"), type: "stt" },
    speechModel("openai", "newspeech-9", "New Speech"),
  );
  await act(async () => root.render(h(SttExample, { providerId: "openai" })));
  expect(listedNames()).toContain("Listener");
  expect(listedNames()).not.toContain("New Speech");
});
