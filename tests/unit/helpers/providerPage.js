import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import ProviderManager from "@/app/(dashboard)/dashboard/providers/[id]/ProviderManager";
import { useNotificationStore } from "@/store/notificationStore";

export const server = {};
export let host;
let root;

const ok = (body = {}) => Response.json(body);
const isSame = (a) => (b) =>
  a.providerAlias === b.providerAlias && a.id === b.id && a.type === b.type;

function answerCustomModels(method, params, body) {
  if (method === "GET") return ok({ models: server.stored });
  if (method === "DELETE") {
    server.stored = server.stored.filter((model) => !isSame(Object.fromEntries(params))(model));
    return ok();
  }
  const { name, caps, transport, keepDisabled, ...rest } = body;
  const known = server.stored.find(isSame(body));
  const savedCaps = { ...(method === "POST" && known?.caps), ...caps };
  const model = {
    name: body.id,
    ...known,
    ...rest,
    ...(name && { name }),
    ...((transport || method === "PATCH") && { transport }),
    caps: Object.keys(savedCaps).length > 0 ? savedCaps : undefined,
  };
  server.stored = known
    ? server.stored.map((m) => (m === known ? model : m))
    : [...server.stored, model];
  if (method === "POST" && !keepDisabled) {
    server.disabled = server.disabled.filter((id) => id !== body.id);
  }
  return ok({ success: true, model });
}

function answerDisabledModels(method, params, body) {
  if (method === "GET") return ok({ ids: server.disabled });
  const restored = params.getAll("id");
  if (method === "POST") server.disabled = [...server.disabled, ...body.ids];
  else
    server.disabled = restored.length ? server.disabled.filter((id) => !restored.includes(id)) : [];
  return ok();
}

async function serve(url, { method = "GET", body } = {}) {
  const { pathname, searchParams } = new URL(url, "http://localhost");
  const sent = body && JSON.parse(body);
  const failure = method !== "GET" && server.failing?.(sent);
  if (failure) return failure;
  if (pathname === "/api/providers") return ok({ connections: server.connections });
  if (pathname === `/api/providers/${server.connections[0]?.id}/models`) return server.modelList();
  if (pathname === "/api/models/custom") {
    await server.customModelsHeldBack;
    return answerCustomModels(method, searchParams, sent);
  }
  if (pathname === "/api/models/disabled") return answerDisabledModels(method, searchParams, sent);
  if (pathname === "/api/models/alias") return ok({ aliases: server.aliases });
  if (pathname === "/api/provider-nodes") return ok({ nodes: server.nodes });
  if (pathname === "/api/providers/suggested-models") return ok({ data: server.suggested });
  if (pathname === "/api/providers/kilo/free-models") return ok({ models: server.kiloFree });
  if (pathname === "/api/settings") {
    return ok({ providerThinking: { gemini: { mode: "high" }, openai: { mode: "high" } } });
  }
  return ok();
}

const countAnnouncement = () => {
  server.announced += 1;
};

export function serveProviderPages() {
  beforeEach(() => {
    Object.assign(server, {
      stored: [],
      disabled: [],
      aliases: {},
      nodes: [],
      suggested: [],
      kiloFree: [],
      connections: [],
      modelList: () => ok({ models: [] }),
      failing: null,
      customModelsHeldBack: null,
      announced: 0,
    });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", serve);
    window.addEventListener("customModelChanged", countAnnouncement);
    useNotificationStore.getState().clearAll();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    window.removeEventListener("customModelChanged", countAnnouncement);
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });
}

export const settle = (check) =>
  vi.waitFor(async () => {
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    check();
  });
export const open = async (providerId, mediaKind) => {
  await act(async () =>
    root.render(
      h(ProviderManager, {
        key: `${providerId}:${mediaKind}`,
        providerId,
        embedded: true,
        ...(mediaKind && { mediaKind }),
      }),
    ),
  );
  await settle(() => expect(host.textContent).toMatch(/Accounts|proxy/i));
};

export const click = (element) => act(async () => element.click());
export const button = (label, within = document) =>
  [...within.querySelectorAll("button")].find((b) => b.textContent.includes(label));
export const dialog = () => document.querySelector("[role=dialog]");
export const field = (id) => dialog().querySelector(`#custom-model-${id}`);
export const type = (input, value) =>
  act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
export const failure = () => dialog().querySelector("[role=alert][data-open=true] p")?.textContent;
export const refused = () => new Response("{}", { status: 500 });
export const unreachable = () => Promise.reject(new TypeError("Failed to fetch"));

export const row = (id) =>
  [...host.querySelectorAll("code")].find((code) => code.textContent === id)?.closest(".group");
export const rows = () => [...host.querySelectorAll(".group code")].map((code) => code.textContent);
export const action = (id, label) => row(id).querySelector(`button[aria-label="${label}"]`);
export const chips = () =>
  [...host.querySelectorAll("button[title^='Restore ']")].map((chip) =>
    chip.title.replace("Restore ", ""),
  );
export const chip = (id) => host.querySelector(`button[title='Restore ${id}']`);

export const addInDialog = async (id, name = "") => {
  await click(button("Add model"));
  await type(field("id"), id);
  await type(field("name"), name);
  await click(button("Add Model", dialog()));
};
export const picker = (label) =>
  [...dialog().querySelectorAll("[role=combobox]")].find((box) =>
    document.getElementById(box.getAttribute("aria-labelledby"))?.textContent.includes(label),
  );
export const pick = async (label, value) => {
  await click(picker(label));
  await click(document.querySelector(`[role=option][data-value="${value}"]`));
};
export const pickType = (value) => pick("Model type", value);
export const offeredTypes = async () => {
  await click(picker("Model type"));
  return [...document.querySelectorAll("[role=option]")].map((option) => option.dataset.value);
};
