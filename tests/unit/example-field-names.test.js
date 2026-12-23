// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { EmbeddingExample } from "@/app/(dashboard)/dashboard/media-providers/workbench/examples/EmbeddingExample";
import { GenericExample } from "@/app/(dashboard)/dashboard/media-providers/workbench/examples/GenericExample";
import { SttExample } from "@/app/(dashboard)/dashboard/media-providers/workbench/examples/SttExample";
import { TtsExample } from "@/app/(dashboard)/dashboard/media-providers/workbench/examples/TtsExample";

const FIELDS =
  "input, textarea, [role=combobox], [role=radiogroup], [role=switch], button[aria-pressed], button.ui-field-box";
const account = { id: "demo", name: "Demo account", isActive: true };

let host;
let root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url) =>
    Response.json(url === "/api/tunnel/status" ? { publicUrl: "https://demo.example" } : {}),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function spokenText(element) {
  const copy = element.cloneNode(true);
  copy.querySelectorAll("[aria-hidden=true]").forEach((hidden) => hidden.remove());
  return copy.textContent;
}

function spokenName(control) {
  const labelIds = control.getAttribute("aria-labelledby")?.split(" ");
  if (labelIds) return labelIds.map((id) => spokenText(document.getElementById(id))).join(" ");
  return control.getAttribute("aria-label") ?? spokenText(control);
}

async function fieldNames(example) {
  await act(async () => root.render(example));
  return [...host.querySelectorAll(FIELDS)].map(spokenName);
}

describe("fields on the media example pages", () => {
  it("names the embedding fields by their rows", async () => {
    expect(await fieldNames(h(EmbeddingExample, { providerId: "openai" }))).toEqual([
      "Model",
      "Tunnel",
      "Input",
      "Dimensions",
    ]);
  });

  it("names the transcription fields by their rows and keeps the switches' own names", async () => {
    expect(await fieldNames(h(SttExample, { providerId: "elevenlabs" }))).toEqual([
      "Model",
      "Tunnel",
      "Audio file",
      "Language",
      "Format",
      "Timestamps",
      "Tag audio events",
      "Detect speakers",
      "Speaker count",
    ]);
  });

  it("names the language button by its row and its current choice", async () => {
    expect(await fieldNames(h(TtsExample, { providerId: "google-tts" }))).toEqual([
      "Tunnel",
      "Language enBrowse",
      "Voice English",
      "Input",
      "Output",
    ]);
  });

  it("names the voice buttons by their row and voice, and the style text by its row", async () => {
    const names = await fieldNames(h(TtsExample, { providerId: "xiaomi-mimo" }));
    expect(names).toContain("Voice Mia");
    expect(names.filter((name) => !name.startsWith("Voice "))).toEqual([
      "Tunnel",
      "Model",
      "Language",
      "Input",
      "Style",
      "Output",
    ]);
  });

  it("names the generic fields by their rows", async () => {
    const image = { providerId: "openai", kind: "image", connections: [account] };
    expect(await fieldNames(h(GenericExample, image))).toEqual([
      "Model",
      "Tunnel",
      "Account",
      "Prompt",
      "n",
      "Size",
      "Quality",
      "Format",
      "Output",
    ]);
  });
});
