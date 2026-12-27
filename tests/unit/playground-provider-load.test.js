// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { STORAGE_KEYS } from "@/app/(dashboard)/dashboard/basic-chat/workbench/chat";
import { ChatWorkbench } from "@/app/(dashboard)/dashboard/basic-chat/workbench/ChatWorkbench";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const LOAD_FAILED = "Couldn't load your providers.";
const NONE_CONNECTED = "No providers connected yet.";
const NO_MODELS = "Providers connected but no models available.";
const CONNECT_ONE = "Connect a provider to chat with its models.";
const SAVED_CHAT = {
  id: "s1",
  title: "Release notes",
  providerId: "openai",
  modelId: "openai/demo",
  modelName: "Demo",
  updatedAt: "2026-01-01T00:00:00.000Z",
  messages: [{ id: "m1", role: "user", content: "Draft the release notes" }],
};

let host;
let root;

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const noAnswer = () => {
  throw new TypeError("Failed to fetch");
};
const detailPane = () => host.querySelector("[data-detail-pane]");
const chatList = () => detailPane().previousElementSibling;
const messageIn = (pane) => pane.querySelector("[role=alert] p")?.textContent;

async function openPlayground(routes) {
  vi.stubGlobal("fetch", async (url, init) => routes[url]?.(init) ?? json({}));
  await act(async () => root.render(React.createElement(ChatWorkbench)));
}

const waitForMessage = (text) =>
  vi.waitFor(() => {
    expect(messageIn(detailPane())).toBe(text);
    expect(messageIn(chatList())).toBe(text);
  });

describe("the Playground's provider list", () => {
  describe.each([
    ["an error status", () => json({ error: "Database is locked" }, 500)],
    ["an error status with a list", () => json({ connections: [] }, 503)],
    ["no answer", noAnswer],
    ["an answer that isn't JSON", () => new Response("<html></html>")],
    ["an answer without a list", () => json({})],
    ["an answer of null", () => json(null)],
    ["a list of something else", () => json({ connections: [null] })],
  ])("after %s", (_, answer) => {
    it("says the load failed and doesn't ask to connect a provider", async () => {
      await openPlayground({ "/api/providers": answer });
      await waitForMessage(LOAD_FAILED);
      expect(host.textContent).not.toContain(CONNECT_ONE);
    });

    it("says so in a saved chat, with the model picker disabled", async () => {
      localStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify([SAVED_CHAT]));
      localStorage.setItem(STORAGE_KEYS.activeSessionId, SAVED_CHAT.id);
      await openPlayground({ "/api/providers": answer });
      await waitForMessage(LOAD_FAILED);
      expect(detailPane().textContent).toContain("Draft the release notes");
      expect(host.querySelector("[data-model-picker]").disabled).toBe(true);
    });
  });

  it("asks to connect a provider when the list is empty", async () => {
    await openPlayground({ "/api/providers": () => json({ connections: [] }) });
    await waitForMessage(NONE_CONNECTED);
    expect(detailPane().textContent).toContain(CONNECT_ONE);
  });

  it("doesn't ask to connect a provider when the connected ones have no models", async () => {
    const connections = [{ id: "c1", provider: "openai-compatible-bare" }];
    await openPlayground({
      "/api/providers": () => json({ connections }),
      "/api/providers/c1/models": () => json({ models: [] }),
    });
    await waitForMessage(NO_MODELS);
    expect(host.textContent).not.toContain(CONNECT_ONE);
  });

  it("keeps a failed send's message out of the chat list", async () => {
    localStorage.setItem(STORAGE_KEYS.draft, "Hello");
    const connections = [{ id: "c1", provider: "openai-compatible-working" }];
    await openPlayground({
      "/api/providers": () => json({ connections }),
      "/api/providers/c1/models": () => json({ models: [{ id: "demo", name: "Demo Model" }] }),
      "/api/dashboard/chat/keys": () => json({ keys: [] }),
      "/api/dashboard/chat/completions": () => json({ error: "Upstream is down" }, 502),
    });
    const sendButton = () =>
      [...detailPane().querySelectorAll("button")].find((b) => b.textContent.includes("Send"));
    await vi.waitFor(() => expect(sendButton()?.disabled).toBe(false));
    await act(async () => sendButton().click());
    await vi.waitFor(() => expect(messageIn(detailPane())).toBe("Upstream is down"));
    expect(messageIn(chatList())).toBeUndefined();
  });

  it.each([
    ["an error status", () => json({}, 500)],
    ["no answer", noAnswer],
  ])("keeps the other providers' models when one's end in %s", async (_, answer) => {
    const connections = [
      { id: "c1", provider: "openai-compatible-broken" },
      { id: "c2", provider: "openai-compatible-working" },
    ];
    await openPlayground({
      "/api/providers": () => json({ connections }),
      "/api/providers/c1/models": answer,
      "/api/providers/c2/models": () => json({ models: [{ id: "demo", name: "Demo Model" }] }),
    });
    await vi.waitFor(() =>
      expect(host.querySelector("[data-model-picker]")?.textContent).toContain("Demo Model"),
    );
    expect(host.querySelector("[role=alert]")).toBeNull();
  });
});

describe.each(["openai-compatible-chat-7f3a", "anthropic-compatible-7f3a"])(
  "a model of the custom provider %s",
  (provider) => {
    const customChat = { ...SAVED_CHAT, providerId: provider };
    const connections = [
      { id: "c1", provider, providerSpecificData: { nodeName: "Harbor", prefix: "harbor" } },
    ];
    const models = [{ id: "harbor-large" }, { id: "meta/llama-4", name: "Llama 4" }];
    const sent = [];
    const loaded = {
      "/api/providers": () => json({ connections }),
      "/api/providers/c1/models": () => json({ models }),
      "/api/dashboard/chat/keys": () => json({ keys: [] }),
      "/api/dashboard/chat/completions": (init) => {
        sent.push(JSON.parse(init.body));
        return json({ choices: [{ message: { content: "Hi" } }] });
      },
    };
    const restore = (chat, recent = []) => {
      localStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify([chat]));
      localStorage.setItem(STORAGE_KEYS.activeSessionId, chat.id);
      localStorage.setItem(STORAGE_KEYS.recentModels, JSON.stringify(recent));
    };
    const tag = () => detailPane().querySelector("header h2 + div > :first-child").textContent;
    const picker = () => host.querySelector("[data-model-picker]");
    const loadedWith = (name) => vi.waitFor(() => expect(picker()?.textContent).toContain(name));
    const rows = () =>
      [...document.querySelectorAll("[role=option]")].map((option) =>
        option.textContent.replace(/check$/, ""),
      );

    it("shows its prefix in the picker, in Recent and in the header", async () => {
      restore({ ...customChat, modelId: `${provider}/harbor-large` }, [
        "meta/llama-4",
        `${provider}/harbor-large`,
      ]);
      await openPlayground(loaded);
      await loadedWith("harbor-large");
      expect(tag()).toBe("harbor/harbor-large");

      await act(async () => picker().click());
      expect(rows()).toEqual([
        "Llama 4Harbor · harbor/meta/llama-4",
        "harbor-largeHarbor · harbor/harbor-large",
        "harbor-largeharbor/harbor-large",
        "Llama 4harbor/meta/llama-4",
      ]);
    });

    it("opens a chat saved without the provider on its model and sends to that provider", async () => {
      sent.length = 0;
      localStorage.setItem(STORAGE_KEYS.draft, "Hello");
      restore({ ...customChat, modelId: "meta/llama-4" });
      await openPlayground(loaded);
      await loadedWith("Llama 4");
      expect(tag()).toBe("harbor/meta/llama-4");

      const send = [...detailPane().querySelectorAll("button")].find((b) =>
        b.textContent.includes("Send"),
      );
      await vi.waitFor(() => expect(send.disabled).toBe(false));
      await act(async () => send.click());
      expect(sent.map((body) => body.model)).toEqual([`${provider}/meta/llama-4`]);
    });

    it.each([
      [`${provider}/harbor-large`, "harbor-large"],
      ["meta/llama-4", "meta/llama-4"],
    ])("shows %s without the internal id when no model is loaded", async (modelId, shown) => {
      restore({ ...customChat, modelId });
      await openPlayground({ "/api/providers": noAnswer });
      await waitForMessage(LOAD_FAILED);
      expect(tag()).toBe(shown);
    });
  },
);

it.each([
  ["model is gone opens on its own provider's", "openai-compatible-chat-b", "a", "b/second"],
  ["provider is gone opens on the picker's", "openai-compatible-chat-gone", "b", "a/first"],
])("a saved chat whose %s first model", async (_, providerId, lastActive, shown) => {
  const providers = ["openai-compatible-chat-a", "openai-compatible-chat-b"];
  const connections = providers.map((provider, i) => ({
    id: `c${i}`,
    provider,
    providerSpecificData: { nodeName: provider.slice(-1), prefix: provider.slice(-1) },
  }));
  const chat = { ...SAVED_CHAT, providerId, modelId: `${providerId}/gone` };
  localStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify([chat]));
  localStorage.setItem(STORAGE_KEYS.activeProviderId, `openai-compatible-chat-${lastActive}`);
  await openPlayground({
    "/api/providers": () => json({ connections }),
    "/api/providers/c0/models": () => json({ models: [{ id: "first" }] }),
    "/api/providers/c1/models": () => json({ models: [{ id: "second" }] }),
  });
  await vi.waitFor(() => expect(detailPane().textContent).toContain(shown));
});
