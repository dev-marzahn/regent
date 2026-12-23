// @vitest-environment happy-dom
import { existsSync } from "node:fs";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { toPickerGroups } from "@/app/(dashboard)/dashboard/basic-chat/workbench/chat";
import { useChat } from "@/app/(dashboard)/dashboard/basic-chat/workbench/useChat";
import { buildProviders } from "@/app/(dashboard)/dashboard/providers/model";
import { TEMPLATES } from "@/app/(dashboard)/dashboard/providers/workbench/CustomEndpointForm";
import ModelSelectModal from "@/shared/components/ModelSelectModal";
import { ModelPicker } from "@/ui/ModelPicker";

const NODES = [
  { id: "openai-compatible-chat-1", type: "openai-compatible", apiType: "chat", name: "Chat" },
  {
    id: "openai-compatible-responses-2",
    type: "openai-compatible",
    apiType: "responses",
    name: "Responses",
  },
  { id: "anthropic-compatible-3", type: "anthropic-compatible", name: "Messages" },
  {
    id: "openai-compatible-chat-4",
    type: "openai-compatible",
    apiType: "responses",
    name: "Switched",
  },
];
const PROVIDER_PAGE_ICONS = {
  Chat: "/providers/oai-cc.png",
  Responses: "/providers/oai-r.png",
  Messages: "/providers/anthropic-m.png",
  Switched: "/providers/oai-r.png",
};
const CONNECTIONS = [
  ...NODES.map(({ id, name, apiType }) => ({
    id: `conn-${id}`,
    provider: id,
    name,
    providerSpecificData: { nodeName: name, apiType },
  })),
  { id: "conn-openai", provider: "openai", name: "OpenAI account" },
  { id: "conn-embedding", provider: "custom-embedding-5", name: "Embedding" },
];
const RESPONSES = {
  "/api/providers": { connections: CONNECTIONS },
  "/api/models/custom": {
    models: [{ id: "embed", name: "embed", providerAlias: "custom-embedding-5" }],
  },
  ...Object.fromEntries(
    NODES.map(({ id }) => [`/api/providers/conn-${id}/models`, { models: [{ id: "m" }] }]),
  ),
};

let root;

async function render(element) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(element));
}

function shownIcons() {
  return Object.fromEntries(
    [...document.querySelectorAll("img")].map((img) => [img.alt, img.getAttribute("src")]),
  );
}

function stubApi(nodesResponse) {
  vi.stubGlobal("fetch", async (url) =>
    Response.json(url === "/api/provider-nodes" ? await nodesResponse : (RESPONSES[url] ?? {})),
  );
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("a custom provider's icon", () => {
  it("is the provider page's icon in the CLI Tools picker, and exists before the details load", async () => {
    let sendNodes;
    stubApi(new Promise((resolve) => (sendNodes = resolve)));
    await render(h(ModelSelectModal, { isOpen: true, onClose() {}, onSelect() {} }));

    const firstPaint = Object.values(shownIcons());
    expect(firstPaint).toContain("/providers/oai-cc.png");
    expect(firstPaint.filter((src) => !existsSync(`public${src}`))).toEqual([]);

    await act(async () => sendNodes({ nodes: NODES }));
    expect(shownIcons()).toMatchObject({
      ...PROVIDER_PAGE_ICONS,
      OpenAI: "/providers/openai.png",
    });
  });

  it("is the same in the providers list and on the create form", () => {
    const listed = buildProviders([], NODES).filter((p) => p.kind === "custom");
    expect(Object.fromEntries(listed.map((p) => [p.name, p.iconSrc]))).toEqual(PROVIDER_PAGE_ICONS);
    expect(TEMPLATES.map((t) => t.icon)).toEqual([
      PROVIDER_PAGE_ICONS.Chat,
      PROVIDER_PAGE_ICONS.Messages,
    ]);
  });

  it("shows in the playground's picker", async () => {
    stubApi({ nodes: NODES });
    function PlaygroundPicker() {
      const { providerGroups } = useChat();
      return h(ModelPicker, {
        groups: toPickerGroups(providerGroups),
        value: null,
        onChange() {},
      });
    }
    await render(h(PlaygroundPicker));
    await act(async () => document.querySelector("[data-model-picker]").click());

    expect(shownIcons()).toEqual({ ...PROVIDER_PAGE_ICONS, OpenAI: "/providers/openai.png" });
  });
});
