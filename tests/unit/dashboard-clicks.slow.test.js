// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import { createElement as h, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CombosWorkbench } from "@/app/(dashboard)/dashboard/combos/workbench/CombosWorkbench";
import { Gatehouse } from "@/app/(dashboard)/dashboard/endpoint/gatehouse/Gatehouse";
import { KeyCard } from "@/app/(dashboard)/dashboard/endpoint/gatehouse/KeyCard";
import { MediaDetail } from "@/app/(dashboard)/dashboard/media-providers/workbench/MediaDetail";
import { kindById } from "@/app/(dashboard)/dashboard/media-providers/workbench/model";
import { About, Appearance, Routing } from "@/app/(dashboard)/dashboard/profile/settings/General";
import { useSettings } from "@/app/(dashboard)/dashboard/profile/settings/useSettings";
import { Updates } from "@/app/(dashboard)/dashboard/profile/settings/Updates";
import AddApiKeyModal from "@/app/(dashboard)/dashboard/providers/[id]/AddApiKeyModal";
import CompatibleModelsSection from "@/app/(dashboard)/dashboard/providers/[id]/CompatibleModelsSection";
import ProviderManager from "@/app/(dashboard)/dashboard/providers/[id]/ProviderManager";
import { ProvidersWorkbench } from "@/app/(dashboard)/dashboard/providers/workbench/ProvidersWorkbench";
import { ProxyPoolsWorkbench } from "@/app/(dashboard)/dashboard/proxy-pools/workbench/ProxyPoolsWorkbench";
import { QuotaWorkbench } from "@/app/(dashboard)/dashboard/quota/workbench/QuotaWorkbench";
import { PipelinesWorkbench } from "@/app/(dashboard)/dashboard/request-pipelines/workbench/PipelinesWorkbench";
import { TokenSaver } from "@/app/(dashboard)/dashboard/token-saver/TokenSaver";
import { LiveTraffic } from "@/app/(dashboard)/dashboard/usage/live/LiveTraffic";
import PricingSettingsPage from "@/app/dashboard/settings/pricing/page";
import ModelSelectModal from "@/shared/components/ModelSelectModal";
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

  it("opens the running Headroom's dashboard in a new tab", async () => {
    page.routes["GET /api/headroom/status"] = { installed: true, running: true };
    await page.render(h(TokenSaver));
    const link = await page.settle(() => {
      const found = document.querySelector('a[href="/api/headroom/proxy/dashboard"]');
      expect(found).not.toBeNull();
      return found;
    });
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noreferrer");
  });
});

describe("Combos", () => {
  const judging = { fallbackStrategy: "fusion", judgeModel: "openai/gpt-judge" };
  const judgeSaved = (judgeModel) => ({
    method: "PATCH",
    path: "/api/combos/c1/routing",
    body: { judgeModel },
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

  it("goes back to the first step as the judge", async () => {
    nav.search = "combo=demo-combo";
    await page.render(h(CombosWorkbench));
    await page.click("Use first step");
    expect(page.requests).toEqual([judgeSaved(null)]);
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

  it.each(["OpenAI-compatible", "Anthropic-compatible"])(
    "starts a new %s endpoint",
    async (kind) => {
      await page.render(h(FrameSlotsProvider, null, h(ProvidersWorkbench)));
      await page.click(`Add ${kind} endpoint`);
      await page.settle(() =>
        expect(document.querySelector("h1").textContent).toBe(`New ${kind} endpoint`),
      );
    },
  );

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

    await page.click("Choose cluster & sign in");
    await page.click("Close", page.closestWithButton(clusterChoice(), "Cancel"));
    expect(clusterChoice()).toBeUndefined();
    expect(page.requests).toEqual([]);
  });

  describe("an account row", () => {
    const accountBoxes = () => [...document.querySelectorAll('input[aria-label^="Select "]')];
    const names = () => accountBoxes().map((box) => box.getAttribute("aria-label"));
    const rowOf = (name) =>
      page.closestWithButton(
        accountBoxes().find((box) => box.getAttribute("aria-label") === `Select ${name}`),
        "Delete account",
      );
    const saved = (name, body) => ({ method: "PUT", path: `/api/providers/${name}`, body });

    beforeEach(async () => {
      page.routes["GET /api/providers"] = {
        connections: ["First", "Second"].map((name, priority) => ({
          id: name,
          name,
          priority,
          provider: "openai",
          authType: "apikey",
        })),
      };
      page.routes["GET /api/proxy-pools"] = {
        proxyPools: [{ id: "p1", name: "Demo pool", isActive: true }],
      };
      await page.render(h(ProviderManager, { providerId: "openai", embedded: true }));
      await page.settle(() => expect(names()).toEqual(["Select First", "Select Second"]));
    });

    it.each([
      ["down", "First"],
      ["up", "Second"],
    ])("moves %s", async (direction, name) => {
      await page.click(`Move ${direction}`, rowOf(name));
      expect(names()).toEqual(["Select Second", "Select First"]);
      expect(page.requests).toHaveLength(2);
      expect(page.requests).toContainEqual(saved("Second", { priority: 0 }));
      expect(page.requests).toContainEqual(saved("First", { priority: 1 }));
    });

    it("is selected by its checkbox", async () => {
      await page.press(accountBoxes()[1]);
      expect(accountBoxes().map((box) => box.checked)).toEqual([false, true]);
    });

    it("takes a proxy", async () => {
      await page.click("Proxy", rowOf("Second"));
      await page.click("Demo pool");
      expect(page.requests).toEqual([saved("Second", { proxyPoolId: "p1" })]);
      expect(rowOf("Second").textContent).toContain("Demo pool");
      expect(rowOf("First").textContent).not.toContain("Demo pool");
    });

    it("opens the account to edit", async () => {
      await page.click("Edit account", rowOf("Second"));
      const fields = [...document.querySelectorAll("[role=dialog] input")];
      expect(fields.map((field) => field.value)).toContain("Second");
    });

    it("asks before it deletes the account", async () => {
      await page.click("Delete account", rowOf("Second"));
      expect(page.requests).toEqual([]);
      await page.click("Delete", page.dialog("Delete account?"));
      expect(page.requests).toEqual([
        { method: "DELETE", path: "/api/providers/Second", body: undefined },
      ]);
      expect(names()).toEqual(["Select First"]);
    });

    it("turns the account off", async () => {
      await page.press(rowOf("Second").querySelector('[aria-label="Disable account"]'));
      expect(page.requests).toEqual([saved("Second", { isActive: false })]);
      expect(rowOf("Second").querySelector('[aria-label="Enable account"]')).not.toBeNull();
    });
  });

  it("describes each suggested model with what is known about it, and adds it", async () => {
    page.routes["GET /api/providers/suggested-models"] = {
      data: [
        { id: "demo/large", name: "Demo Large", contextLength: 262144 },
        { id: "demo/unnamed" },
        { id: "demo/same", name: "demo/same", contextLength: 200000 },
      ],
    };
    await page.render(h(ProviderManager, { providerId: "openrouter", embedded: true }));
    await page.settle(() => expect(page.findButton("Add demo/large")).toBeTruthy());
    const tooltips = [...document.querySelectorAll('button[title^="Add demo/"]')];
    expect(tooltips.map((button) => button.title)).toEqual([
      "Add demo/large · Demo Large · 262k ctx",
      "Add demo/unnamed",
      "Add demo/same · 200k ctx",
    ]);
    await page.click("Add demo/unnamed");
    expect(page.requests[0].body).toMatchObject({ id: "demo/unnamed", type: "llm" });
  });

  it("copies, tests and removes a model of a compatible endpoint", async () => {
    const onDeleteCustomModel = vi.fn();
    await page.render(
      h(CompatibleModelsSection, {
        providerStorageAlias: "demo",
        providerDisplayAlias: "demo",
        modelAliases: {},
        customModels: [{ providerAlias: "demo", id: "large", name: "large", type: "llm" }],
        onDeleteAlias: () => {},
        onAddCustomModel: () => {},
        onDeleteCustomModel,
        connections: [{ id: "a1" }],
      }),
    );
    const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await page.click("Copy model id");
    expect(copied.mock.calls).toEqual([["demo/large"]]);
    await page.click("Test model");
    expect(page.requests).toEqual([
      { method: "POST", path: "/api/models/test", body: { model: "demo/large" } },
    ]);
    await page.click("Remove model");
    expect(onDeleteCustomModel).toHaveBeenCalledWith("large");
  });
});

describe("Media Providers", () => {
  it("switches to another kind of the provider", async () => {
    const onSwitchKind = vi.fn();
    const openai = {
      id: "openai",
      name: "OpenAI",
      connections: [],
      stats: { total: 0 },
      status: "none",
    };
    await page.render(h(MediaDetail, { p: openai, kind: kindById("tts"), onSwitchKind }));
    await page.click(kindById("embedding").short);
    expect(onSwitchKind).toHaveBeenCalledWith("embedding");
  });
});

describe("Usage", () => {
  it("shows every request in flight and folds them again", async () => {
    const models = ["demo-1", "demo-2", "demo-3", "demo-4", "demo-5"];
    page.routes["GET /api/usage/stats"] = {
      activeRequests: models.map((model) => ({ model, provider: "openai", count: 1 })),
    };
    await page.render(h(FrameSlotsProvider, null, h(LiveTraffic)));
    const shown = () => models.filter((model) => document.body.textContent.includes(model));

    await page.settle(() => expect(shown()).toEqual(["demo-1", "demo-2", "demo-3"]));
    await page.click("+2 more");
    expect(shown()).toEqual(models);
    await page.click("Show less");
    expect(shown()).toEqual(["demo-1", "demo-2", "demo-3"]);
    expect(page.findButton("+2 more")).toBeTruthy();
  });
});

describe("Quota", () => {
  it("hides a limit and shows it again", async () => {
    nav.search = "account=a1";
    const setHidden = vi.fn();
    const limit = (name) => ({ key: name, name, remaining: 50 });
    const account = {
      id: "a1",
      provider: "groq",
      label: "Demo",
      isActive: true,
      status: "ok",
      sortStatus: "ok",
      worst: 50,
      windows: [limit("Requests / day")],
      hidden: [limit("Tokens / day")],
    };
    await page.render(
      h(
        FrameSlotsProvider,
        null,
        h(QuotaWorkbench, {
          accounts: [account],
          actions: { autoPingFor: () => ({}), setHidden },
          onRefreshAll: async () => {},
          onRetryList: () => {},
        }),
      ),
    );
    await page.click("Hide this limit for every account of this provider");
    await page.click("Show Tokens / day");
    expect(setHidden.mock.calls).toEqual([
      ["groq", "Requests / day", true],
      ["groq", "Tokens / day", false],
    ]);
  });
});

describe("Pricing", () => {
  it.each(["Edit Pricing", "View Full Details"])("opens the prices with %s", async (name) => {
    await page.render(h(PricingSettingsPage));
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await page.click(name);
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
  });
});

describe("the model picker", () => {
  it("selects and deselects every model the search leaves", async () => {
    const onSelectBatch = vi.fn();
    const onDeselectBatch = vi.fn();
    page.routes["GET /api/providers"] = { connections: [{ id: "a1", provider: "openai" }] };
    page.routes["GET /api/models/custom"] = {
      models: ["demo-pick-added", "demo-pick-new", "demo-pick-hidden"].map((id) => ({
        id,
        name: id,
        providerAlias: "openai",
        type: "llm",
      })),
    };
    await page.render(
      h(ModelSelectModal, {
        isOpen: true,
        title: "Pick models",
        closeOnSelect: false,
        addedModelValues: ["openai/demo-pick-added"],
        onClose: () => {},
        onSelect: () => {},
        onSelectBatch,
        onDeselectBatch,
      }),
    );
    await page.type(
      document.querySelector('input[placeholder="Search models"]'),
      "demo-pick -hidden",
    );
    expect(page.dialog("Pick models").textContent).toContain("!exclude");
    await page.click("Select All (1)");
    await page.click("Deselect All (1)");
    const values = (batch) => batch.mock.calls.map(([models]) => models.map((m) => m.value));
    expect(values(onSelectBatch)).toEqual([["openai/demo-pick-new"]]);
    expect(values(onDeselectBatch)).toEqual([["openai/demo-pick-added"]]);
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

  it("detaches the key or combo whose × is pressed", async () => {
    nav.search = "pipeline=demo";
    page.routes["GET /api/settings"] = {
      requestPipelines: [
        { name: "demo", rules: [], attach: { keys: ["k1", "k2"], combos: ["fast", "smart"] } },
      ],
    };
    page.routes["GET /api/keys"] = {
      keys: [
        { id: "k1", name: "First key" },
        { id: "k2", name: "Second key" },
      ],
    };
    await page.render(h(FrameSlotsProvider, null, h(PipelinesWorkbench)));
    await page.click("Detach First key");
    await page.click("Detach smart");
    const attached = [...document.querySelectorAll('[aria-label^="Detach "]')];
    expect(attached.map((el) => el.getAttribute("aria-label"))).toEqual([
      "Detach Second key",
      "Detach fast",
    ]);
  });
});

describe("Endpoint", () => {
  it("asks before it stops requiring a key", async () => {
    page.routes["GET /api/settings"] = { requireApiKey: true };
    const savedSettings = () =>
      page.requests.filter(({ path }) => path === "/api/settings").map(({ body }) => body);
    await page.render(h(Gatehouse));
    const keyRequired = await page.settle(() => {
      const found = document.querySelector("#require-api-key [role=switch]");
      expect(found).toBeTruthy();
      return found;
    });
    await page.press(keyRequired);
    expect(savedSettings()).toEqual([]);
    await page.click("Stop requiring");
    expect(savedSettings()).toEqual([{ requireApiKey: false }]);
  });
});

describe("An API key's card", () => {
  const openCard = async (allow) => {
    const handlers = { onAccess: vi.fn(), onDelete: vi.fn(), confirm: vi.fn() };
    const k = {
      id: "k1",
      name: "Demo key",
      key: "demo-key-0123456789",
      isActive: true,
      createdAt: "2026-01-01T00:00:00Z",
      access: { restricted: true, allow },
    };
    await page.render(h(KeyCard, { k, plans: null, planId: "default", ...handlers }));
    return handlers;
  };

  it("copies the whole key while it stays masked, and shows it only on request", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await openCard([]);
    await page.click("Copy key");
    expect(writeText).toHaveBeenCalledWith("demo-key-0123456789");
    expect(document.body.innerHTML).not.toContain("demo-key-0123456789");
    await page.click("Show key");
    expect(document.body.textContent).toContain("demo-key-0123456789");
    await page.click("Hide key");
    expect(document.body.innerHTML).not.toContain("demo-key-0123456789");
  });

  it("removes the model whose × is pressed", async () => {
    const { onAccess } = await openCard(["openai/gpt-first", "openai/gpt-second"]);
    await page.click("Remove openai/gpt-first");
    expect(onAccess).toHaveBeenCalledWith({ restricted: true, allow: ["openai/gpt-second"] });
  });

  it("allows another model", async () => {
    const { onAccess } = await openCard(["openai/gpt-first"]);
    await page.click("Add model or combo");
    await page.click("Pick the demo model");
    expect(onAccess).toHaveBeenCalledWith({
      restricted: true,
      allow: ["openai/gpt-first", PICKED_MODEL],
    });
  });

  it("opens the budget", async () => {
    await openCard([]);
    await page.click("Set budget");
    expect(page.dialog('Budget for "Demo key"')).toBeTruthy();
  });

  it("asks before it deletes the key", async () => {
    const { confirm, onDelete } = await openCard([]);
    await page.click("Delete");
    expect(onDelete).not.toHaveBeenCalled();
    confirm.mock.calls[0][0].run();
    expect(onDelete).toHaveBeenCalledOnce();
  });
});
