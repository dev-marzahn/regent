// @vitest-environment happy-dom
import { createElement as h, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CombosWorkbench } from "@/app/(dashboard)/dashboard/combos/workbench/CombosWorkbench";
import { About, Appearance, Routing } from "@/app/(dashboard)/dashboard/profile/settings/General";
import { useSettings } from "@/app/(dashboard)/dashboard/profile/settings/useSettings";
import { Updates } from "@/app/(dashboard)/dashboard/profile/settings/Updates";
import AddApiKeyModal from "@/app/(dashboard)/dashboard/providers/[id]/AddApiKeyModal";
import { ProvidersWorkbench } from "@/app/(dashboard)/dashboard/providers/workbench/ProvidersWorkbench";
import { ProxyPoolsWorkbench } from "@/app/(dashboard)/dashboard/proxy-pools/workbench/ProxyPoolsWorkbench";
import { PipelinesWorkbench } from "@/app/(dashboard)/dashboard/request-pipelines/workbench/PipelinesWorkbench";
import { TokenSaver } from "@/app/(dashboard)/dashboard/token-saver/TokenSaver";
import XiaomiMimoAuthModal from "@/shared/components/XiaomiMimoAuthModal";
import { BuildInfoProvider } from "@/ui/BuildTag";
import { FrameSlotsProvider } from "@/ui/frame/slots";
import { PICKED_MODEL, clickedPage } from "./helpers/clickedPage.js";

const nav = vi.hoisted(() => {
  const listeners = new Set();
  const go = (url) => {
    nav.search = new URL(url, "http://localhost").search;
    for (const listener of listeners) listener();
  };
  const nav = {
    search: "",
    router: { push: go, replace: go },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return nav;
});

vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(useSyncExternalStore(nav.subscribe, () => nav.search)),
}));
vi.mock("@/shared/components", async (original) => ({
  ...(await original()),
  ModelSelectModal: (await import("./helpers/clickedPage.js")).ModelPickerStub,
}));
vi.mock("@/shared/components/LanguageSwitcher", () => ({
  default: ({ isOpen }) => (isOpen ? h("div", { role: "dialog" }, "Languages") : null),
}));

const page = clickedPage();

beforeEach(() => {
  nav.search = "";
});

describe("Settings", () => {
  beforeEach(() => {
    page.routes["GET /api/settings/updates"] = {
      webhook: { set: true, host: "deploy.example.test", channel: "any" },
    };
  });

  it("opens the languages", async () => {
    await page.render(h(Appearance));
    expect(page.dialog("Languages")).toBeUndefined();
    await page.click("Change");
    expect(page.dialog("Languages")).toBeTruthy();
  });

  it("saves how many requests each model gets", async () => {
    page.routes["GET /api/settings"] = {
      comboStrategy: "round-robin",
      comboStickyRoundRobinLimit: 1,
    };
    const RoutingWithSettings = () => h(Routing, { api: useSettings() });
    await page.render(h(RoutingWithSettings));
    const limit = await page.settle(() => {
      const found = document.querySelector('input[type="number"]');
      expect(found).not.toBeNull();
      return found;
    });
    await page.type(limit, "5");
    await page.click("Save");
    expect(page.requests).toEqual([
      { method: "PATCH", path: "/api/settings", body: { comboStickyRoundRobinLimit: 5 } },
    ]);
  });

  const buildInfo = { version: "100.0.0", buildKind: "stable" };
  const openAbout = () => page.render(h(BuildInfoProvider, { value: buildInfo }, h(About)));

  it("signs out", async () => {
    await openAbout();
    await page.click("Sign out");
    expect(page.requests).toEqual([{ method: "POST", path: "/api/auth/logout", body: undefined }]);
  });

  it("asks before it stops the gateway", async () => {
    await openAbout();
    await page.click("Stop");
    expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
    expect(page.requests).toEqual([]);
  });

  it("sends a test to the redeploy hook", async () => {
    page.routes["POST /api/settings/updates/test"] = {
      result: { ok: true, test: true, status: 202, at: "2026-01-02T03:04:05Z" },
    };
    await page.render(h(Updates));
    await page.click("Send test");
    await page.settle(() => expect(document.body.textContent).toContain("Test: accepted (202)"));
  });
});

describe("Token Saver", () => {
  it("discards an unsaved instruction", async () => {
    page.routes["GET /api/settings"] = {
      customPromptEnabled: true,
      customPrompt: "Answer in British English.",
    };
    await page.render(h(TokenSaver));
    const text = await page.settle(() => {
      const found = document.querySelector("textarea");
      expect(found).not.toBeNull();
      return found;
    });
    await page.type(text, "Something else");
    await page.click("Discard");
    expect(document.querySelector("textarea").value).toBe("Answer in British English.");
    expect(page.requests).toEqual([]);
  });
});

describe("Combos", () => {
  const judging = { fallbackStrategy: "fusion", judgeModel: "openai/gpt-judge" };
  const judgeSaved = (judgeModel) => ({
    method: "PATCH",
    path: "/api/settings",
    body: { comboStrategies: { "demo-combo": { fallbackStrategy: "fusion", judgeModel } } },
  });

  beforeEach(() => {
    page.routes["GET /api/combos"] = {
      combos: [{ id: "c1", name: "demo-combo", kind: "llm", models: ["openai/gpt-first"] }],
    };
    page.routes["GET /api/settings"] = { comboStrategies: { "demo-combo": judging } };
  });

  it("starts a new combo", async () => {
    await page.render(h(CombosWorkbench));
    await page.settle(() => expect(document.body.textContent).toContain("demo-combo"));
    await page.click("New");
    expect(document.querySelector("[role=dialog] input")).not.toBeNull();
  });

  it("chooses the judge", async () => {
    nav.search = "combo=demo-combo";
    await page.render(h(CombosWorkbench));
    await page.click("Choose");
    await page.click("Pick the demo model");
    expect(page.requests).toEqual([judgeSaved(PICKED_MODEL)]);
  });

  it("adds a step", async () => {
    nav.search = "combo=demo-combo";
    await page.render(h(CombosWorkbench));
    await page.click("Add step");
    await page.click("Pick the demo model");
    expect(page.requests).toEqual([
      {
        method: "PUT",
        path: "/api/combos/c1",
        body: { models: ["openai/gpt-first", PICKED_MODEL] },
      },
    ]);
  });

  it("adds a model to the vision fallback", async () => {
    nav.search = "combo=__vision";
    page.routes["GET /api/settings"] = {
      capacityAdapter: { vision: { enabled: true, models: ["openai/gpt-first"] } },
    };
    await page.render(h(CombosWorkbench));
    await page.settle(() => expect(document.body.textContent).toContain("openai/gpt-first"));
    await page.click("Add model");
    await page.click("Pick the demo model");
    expect(page.requests[0].body.capacityAdapter.vision.models).toEqual([
      "openai/gpt-first",
      PICKED_MODEL,
    ]);
  });
});

describe("Providers", () => {
  it("opens a failing provider's accounts", async () => {
    page.routes["GET /api/providers"] = {
      connections: [
        { id: "a1", provider: "openai", authType: "apikey", name: "Demo", testStatus: "error" },
      ],
    };
    await page.render(h(FrameSlotsProvider, null, h(ProvidersWorkbench)));
    await page.click("Inspect accounts");
    await page.settle(() => expect(page.findButton("Test accounts")).toBeTruthy());
    expect(document.querySelector("h1").textContent).toBe("OpenAI");
  });

  it("switches between adding one key and many", async () => {
    await page.render(
      h(AddApiKeyModal, {
        isOpen: true,
        provider: "openai",
        providerName: "OpenAI",
        authType: "apikey",
        proxyPools: [],
        onClose: () => {},
      }),
    );
    expect(document.querySelector("textarea")).toBeNull();
    await page.click("Bulk Add");
    expect(document.querySelector("textarea")).not.toBeNull();
    await page.click("Single");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("opens and closes the clusters of a Xiaomi MiMo account", async () => {
    await page.render(h(XiaomiMimoAuthModal, { isOpen: true, onClose: () => {} }));
    await page.click("Choose cluster & sign in");
    const clusterChoice = () =>
      [...document.querySelectorAll("button")].find((el) => el.textContent.includes("Singapore"));
    const choices = page.closestWithButton(clusterChoice(), "Cancel");
    await page.click("Cancel", choices);
    expect(clusterChoice()).toBeUndefined();
    expect(page.requests).toEqual([]);
  });
});

describe("Proxy Pools", () => {
  it("starts a new proxy", async () => {
    await page.render(h(FrameSlotsProvider, null, h(ProxyPoolsWorkbench)));
    await page.click("New");
    expect(document.querySelector('input[placeholder="Office Proxy"]')).not.toBeNull();
  });
});

describe("Request Pipelines", () => {
  it("attaches a key", async () => {
    nav.search = "pipeline=demo";
    page.routes["GET /api/settings"] = { requestPipelines: [{ name: "demo", rules: [] }] };
    page.routes["GET /api/keys"] = { keys: [{ id: "k1", name: "Demo key" }] };
    await page.render(h(FrameSlotsProvider, null, h(PipelinesWorkbench)));
    await page.click("Attach to key or combo");
    await page.click("Demo key");
    expect(page.findButton("Detach Demo key")).toBeTruthy();
  });
});
