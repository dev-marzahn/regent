// @vitest-environment happy-dom
// ModelPicker: filtering / grouping / recent logic, keyboard navigation, and the
// Playground helpers that feed it (picker groups, stored recents, keyboard inset).
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { buildPickerSections, filterModelGroups, moveActive, pushRecent } =
  await import("@/ui/modelPickerLogic");
const { ModelPicker } = await import("@/ui/ModelPicker");
const {
  getProviderLabel,
  isChatModel,
  isChatProvider,
  keyboardInset,
  normalizeLiveModel,
  parseRecentModels,
  recentIdsWithProvider,
  staticModelsFor,
  toPickerGroups,
} = await import(
  "@/app/(dashboard)/dashboard/basic-chat/workbench/chat"
);

const { useKeyboardInset, useRecentModels } = await import(
  "@/app/(dashboard)/dashboard/basic-chat/workbench/hooks"
);

const GROUPS = [
  {
    providerId: "anthropic",
    providerName: "Anthropic",
    models: [
      { id: "claude/opus", name: "Claude Opus", detail: "claude/opus" },
      { id: "claude/haiku", name: "Claude Haiku", detail: "claude/haiku" },
    ],
  },
  {
    providerId: "openai",
    providerName: "OpenAI",
    models: [
      { id: "openai/gpt-5", name: "GPT-5", detail: "openai/gpt-5" },
      { id: "openai/gpt-5-mini", name: "GPT-5 mini", detail: "openai/gpt-5-mini" },
    ],
  },
  { providerId: "empty", providerName: "Empty", models: [] },
];

describe("filterModelGroups", () => {
  it("keeps every non-empty group in order when the query is blank", () => {
    expect(filterModelGroups(GROUPS, "  ").map((g) => g.providerId)).toEqual([
      "anthropic",
      "openai",
    ]);
  });

  it("matches the model name case-insensitively and drops groups without matches", () => {
    const out = filterModelGroups(GROUPS, "HAIKU");
    expect(out).toHaveLength(1);
    expect(out[0].providerName).toBe("Anthropic");
    expect(out[0].models.map((m) => m.id)).toEqual(["claude/haiku"]);
  });

  it("matches the id a row shows", () => {
    expect(filterModelGroups(GROUPS, "gpt-5-mini")[0].models.map((m) => m.id)).toEqual([
      "openai/gpt-5-mini",
    ]);
  });

  it("requires every term, and a provider-name term keeps that provider's models", () => {
    expect(filterModelGroups(GROUPS, "openai mini")[0].models.map((m) => m.id)).toEqual([
      "openai/gpt-5-mini",
    ]);
    expect(filterModelGroups(GROUPS, "anthropic")[0].models).toHaveLength(2);
    expect(filterModelGroups(GROUPS, "nothing-like-this")).toEqual([]);
  });

  it("does not match a provider's internal id", () => {
    const custom = {
      providerId: "openai-compatible-7f3a",
      providerName: "Team gateway",
      models: [{ id: "openai-compatible-7f3a/large", name: "Large", detail: "team/large" }],
    };
    expect(filterModelGroups([custom], "gateway")).toHaveLength(1);
    expect(filterModelGroups([custom], "team/")).toHaveLength(1);
    expect(filterModelGroups([custom], "compatible-7f3a")).toEqual([]);
  });
});

describe("buildPickerSections", () => {
  it("groups by provider with the provider display name as the header", () => {
    const s = buildPickerSections(GROUPS, "");
    expect(s.map((x) => [x.title, x.models.length])).toEqual([
      ["Anthropic", 2],
      ["OpenAI", 2],
    ]);
    expect(s[1].models[0]).toMatchObject({ providerId: "openai", providerName: "OpenAI" });
  });

  it("puts recent models first, skipping unknown ids, but not while searching", () => {
    const recent = ["openai/gpt-5", "gone/model", "claude/haiku"];
    const s = buildPickerSections(GROUPS, "", recent);
    expect(s[0].title).toBe("Recent");
    expect(s[0].models.map((m) => m.id)).toEqual(["openai/gpt-5", "claude/haiku"]);
    expect(buildPickerSections(GROUPS, "gpt", recent).map((x) => x.title)).toEqual(["OpenAI"]);
    expect(buildPickerSections(GROUPS, "", ["gone"]).map((x) => x.title)).toEqual([
      "Anthropic",
      "OpenAI",
    ]);
  });

  it("caps each provider group but not recents, keeping the full count", () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ id: `big/m${i}`, name: `Model ${i}` }));
    const groups = [{ providerId: "big", providerName: "Big", models: many }];
    const recent = many.slice(0, 5).map((m) => m.id);
    const s = buildPickerSections(groups, "", recent, 50);
    expect(s[0].models).toHaveLength(5);
    expect(s[1].models).toHaveLength(50);
    expect(s[1].total).toBe(120);
    const narrowed = buildPickerSections(groups, "model 11", [], 50);
    expect(narrowed[0].total).toBe(11);
    expect(narrowed[0].models).toHaveLength(11);
  });

  it("gives each option a unique key even when a model is listed twice", () => {
    const keys = buildPickerSections(GROUPS, "", ["claude/opus"]).flatMap((section) =>
      section.models.map((option) => option.key),
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys[0]).toBe("__recent::claude/opus");
  });
});

describe("pushRecent / moveActive", () => {
  it("moves the id to the front, dedupes and caps", () => {
    expect(pushRecent(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    expect(pushRecent(["a", "b"], "c", 2)).toEqual(["c", "a"]);
  });

  it("wraps arrows and handles Home/End and other keys", () => {
    expect(moveActive("ArrowDown", -1, 3)).toBe(0);
    expect(moveActive("ArrowDown", 2, 3)).toBe(0);
    expect(moveActive("ArrowUp", 0, 3)).toBe(2);
    expect(moveActive("ArrowUp", 2, 3)).toBe(1);
    expect(moveActive("Home", 2, 3)).toBe(0);
    expect(moveActive("End", 0, 3)).toBe(2);
    expect(moveActive("a", 0, 3)).toBeNull();
    expect(moveActive("ArrowDown", 0, 0)).toBeNull();
  });
});

describe("Playground helpers", () => {
  it("maps provider groups to picker groups with the shown id as detail", () => {
    const out = toPickerGroups([
      {
        providerId: "p",
        providerName: "P",
        connections: [],
        models: [{ id: "p/m", requestModel: "p/m", shownId: "shown/m", name: "M" }],
      },
    ]);
    expect(out).toEqual([
      { providerId: "p", providerName: "P", models: [{ id: "p/m", name: "M", detail: "shown/m" }] },
    ]);
  });

  it("keeps a built-in provider's live model ids as the provider lists them", () => {
    const connection = {
      id: "c",
      provider: "openrouter",
      providerSpecificData: { prefix: "harbor" },
    };
    expect(normalizeLiveModel({ id: "meta/llama-4" }, connection)).toMatchObject({
      id: "meta/llama-4",
      requestModel: "meta/llama-4",
      shownId: "meta/llama-4",
    });
  });

  it("finds an old recent of a custom provider's slashed model, unless another provider lists that id", () => {
    const custom = { id: "openai-compatible-x/meta/llama-4", providerId: "openai-compatible-x" };
    const builtIn = { id: "meta/llama-4", providerId: "openrouter" };
    const recent = ["meta/llama-4", custom.id, "gone/model"];
    expect(recentIdsWithProvider(recent, [{ models: [custom] }])).toEqual([
      custom.id,
      "gone/model",
    ]);
    expect(recentIdsWithProvider(recent, [{ models: [builtIn] }, { models: [custom] }])).toEqual(
      recent,
    );
  });

  it("gives an old recent that two custom providers list to the last one", () => {
    const first = { id: "openai-compatible-x/meta/llama-4", providerId: "openai-compatible-x" };
    const last = { id: "anthropic-compatible-y/meta/llama-4", providerId: "anthropic-compatible-y" };
    expect(
      recentIdsWithProvider(["meta/llama-4"], [{ models: [first] }, { models: [last] }]),
    ).toEqual([last.id]);
  });

  it("labels groups with the provider's display name, not the account name", () => {
    expect(getProviderLabel({ id: "c1", provider: "openai", name: "ada@example.com" })).toBe(
      "OpenAI",
    );
    expect(
      getProviderLabel({
        id: "c2",
        provider: "openai-compatible-x",
        name: "Account 1",
        providerSpecificData: { nodeName: "My Node" },
      }),
    ).toBe("My Node");
    // Unknown provider: the humanized id, never the account name (often an OAuth email).
    const label = getProviderLabel({ id: "c3", provider: "unknown-thing", name: "ada@example.com" });
    expect(label).not.toContain("ada@example.com");
    expect(label.toLowerCase()).toContain("unknown");
  });

  it("keeps only chat models and chat providers", () => {
    expect(isChatModel({ id: "gpt", name: "GPT" })).toBe(true);
    expect(isChatModel({ id: "nova-3", kind: "stt" })).toBe(false);
    expect(isChatModel({ id: "aura", type: "tts" })).toBe(false);
    expect(isChatModel({ id: "embed", kind: "embedding" })).toBe(false);
    expect(isChatModel({ id: "img", kind: "image" })).toBe(false);
    expect(isChatModel("plain-live-id")).toBe(true);
    expect(isChatProvider("openai")).toBe(true);
    expect(isChatProvider("deepgram")).toBe(false);
    expect(isChatProvider("openai-compatible-anything")).toBe(true);
    expect(staticModelsFor("deepgram", { id: "c", provider: "deepgram" })).toEqual([]);
  });

  it("reads stored recents defensively", () => {
    expect(parseRecentModels('["a",1,"b"]')).toEqual(["a", "b"]);
    expect(parseRecentModels("{}")).toEqual([]);
    expect(parseRecentModels("not json")).toEqual([]);
    expect(parseRecentModels(null)).toEqual([]);
  });

  it("measures the keyboard only when it really covers the layout viewport", () => {
    expect(keyboardInset(800, { height: 450, offsetTop: 0, scale: 1 })).toBe(350);
    expect(keyboardInset(800, { height: 450, offsetTop: 100, scale: 1 })).toBe(250);
    expect(keyboardInset(800, { height: 760, offsetTop: 0, scale: 1 })).toBe(0);
    expect(keyboardInset(800, { height: 400, offsetTop: 0, scale: 2 })).toBe(0);
  });
});

describe("Playground hooks", () => {
  let root;
  let host;
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });
  function mount(useHook) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const out = { current: null };
    function Probe() {
      const value = useHook();
      useEffect(() => {
        out.current = value;
      });
      return null;
    }
    host = document.createElement("div");
    root = createRoot(host);
    act(() => {
      root.render(h(Probe));
    });
    return out;
  }

  it("remembers recently picked models in localStorage", () => {
    localStorage.setItem("basic-chat.recentModels", JSON.stringify(["a"]));
    const out = mount(() => useRecentModels([]));
    expect(out.current[0]).toEqual(["a"]);
    act(() => {
      out.current[1]("b");
    });
    expect(out.current[0]).toEqual(["b", "a"]);
    expect(JSON.parse(localStorage.getItem("basic-chat.recentModels"))).toEqual(["b", "a"]);
  });

  it("keeps five recents when a model stored without its provider is picked again", () => {
    const custom = { id: "openai-compatible-x/meta/llama-4", providerId: "openai-compatible-x" };
    localStorage.setItem(
      "basic-chat.recentModels",
      JSON.stringify(["meta/llama-4", "a", "b", "c", "d"]),
    );
    const out = mount(() => useRecentModels([{ models: [custom] }]));
    act(() => {
      out.current[1](custom.id);
    });
    const kept = [custom.id, "a", "b", "c", "d"];
    expect(out.current[0]).toEqual(kept);
    expect(JSON.parse(localStorage.getItem("basic-chat.recentModels"))).toEqual(kept);
  });

  it("follows the visual viewport for the keyboard inset", () => {
    const listeners = {};
    const vv = {
      height: 800,
      offsetTop: 0,
      scale: 1,
      addEventListener: (t, f) => (listeners[t] = f),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal("visualViewport", vv);
    vi.stubGlobal("innerHeight", 800);
    try {
      const out = mount(useKeyboardInset);
      expect(out.current).toBe(0);
      vv.height = 450;
      act(() => {
        listeners.resize();
      });
      expect(out.current).toBe(350);
      act(() => {
        root.unmount();
      });
      root = null;
      expect(vv.removeEventListener).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("<ModelPicker>", () => {
  let root;
  let host;
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    vi.unstubAllGlobals();
  });

  function render(props) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root.render(h(ModelPicker, { groups: GROUPS, ...props }));
    });
  }
  const click = (el) => {
    act(() => {
      el.click();
    });
  };
  const input = () => document.querySelector("[role=dialog] input");
  const type = (value) => {
    act(() => {
      const el = input();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const key = (k) => {
    act(() => {
      input().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    });
  };

  it("shows the current model, filters, and picks with the keyboard", () => {
    const onChange = vi.fn();
    render({ value: "claude/haiku", onChange, recent: ["openai/gpt-5"] });
    const trigger = host.querySelector("[data-model-picker]");
    expect(trigger.textContent).toContain("Claude Haiku");
    click(trigger);

    const headers = [...document.querySelectorAll("[role=listbox] [role=group]")].map(
      (g) => g.firstElementChild.textContent,
    );
    expect(headers).toEqual(["historyRecent 1", "Anthropic 2", "OpenAI 2"]);
    // starts on the current model
    expect(document.querySelector('[role=option][aria-selected="true"]').textContent).toContain(
      "Claude Haiku",
    );

    type("gpt");
    expect([...document.querySelectorAll("[role=option]")].map((o) => o.dataset.value)).toEqual([
      "openai::openai/gpt-5",
      "openai::openai/gpt-5-mini",
    ]);
    key("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe(
      document.querySelectorAll("[role=option]")[1].id,
    );
    key("Enter");
    expect(onChange).toHaveBeenCalledWith("openai/gpt-5-mini");
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("highlights the current model in Recent, then the first match, and returns when the search empties", () => {
    render({ value: "openai/gpt-5", onChange: vi.fn(), recent: ["openai/gpt-5"] });
    click(host.querySelector("[data-model-picker]"));
    const highlighted = () =>
      document.getElementById(input().getAttribute("aria-activedescendant")).dataset.value;

    expect(highlighted()).toBe("__recent::openai/gpt-5");
    key("End");
    expect(highlighted()).toBe("openai::openai/gpt-5-mini");
    type("claude");
    expect(highlighted()).toBe("anthropic::claude/opus");
    key("ArrowDown");
    type("claude/");
    expect(highlighted()).toBe("anthropic::claude/opus");
    type("");
    expect(highlighted()).toBe("__recent::openai/gpt-5");
  });

  it("highlights the row the pointer moves onto, and Enter picks it", () => {
    const onChange = vi.fn();
    render({ value: "claude/opus", onChange });
    click(host.querySelector("[data-model-picker]"));
    const [current, , hovered] = document.querySelectorAll("[role=option]");
    const movePointer = (clientX, clientY) => {
      act(() => {
        hovered.firstElementChild.dispatchEvent(
          new PointerEvent("pointermove", { clientX, clientY, bubbles: true }),
        );
      });
    };

    movePointer(10, 10);
    expect(input().getAttribute("aria-activedescendant")).toBe(current.id);
    movePointer(10, 14);
    expect(input().getAttribute("aria-activedescendant")).toBe(hovered.id);
    key("Enter");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("openai/gpt-5");
  });

  it.each([
    [
      "Cancel",
      () => [...document.querySelectorAll("[role=dialog] button")].at(-1).click(),
    ],
    [
      "Escape",
      () => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    ],
  ])("keeps the choice when %s closes it on another row", (_name, dismiss) => {
    const onChange = vi.fn();
    render({ value: "claude/haiku", onChange });
    click(host.querySelector("[data-model-picker]"));
    key("ArrowDown");
    act(() => {
      dismiss();
    });
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("says when there are no models", () => {
    render({ groups: [], value: null, onChange: vi.fn() });
    click(host.querySelector("[data-model-picker]"));
    expect(document.querySelector("[role=dialog] [role=status]").textContent).toBe(
      "No models available.",
    );
  });

  it("focuses the search with a fine pointer but not on touch", () => {
    for (const [fine, focused] of [
      [true, true],
      [false, false],
    ]) {
      vi.stubGlobal("matchMedia", (q) => ({ matches: fine, media: q, addEventListener() {}, removeEventListener() {} }));
      try {
        render({ value: null, onChange: vi.fn() });
        click(host.querySelector("[data-model-picker]"));
        expect(document.activeElement === input()).toBe(focused);
      } finally {
        act(() => {
          root.unmount();
        });
        root = null;
        host.remove();
        vi.unstubAllGlobals();
      }
    }
  });

  it("renders a capped group with a 'type to narrow' line", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ id: `big/m${i}`, name: `Model ${i}` }));
    render({ groups: [{ providerId: "big", providerName: "Big", models: many }], value: null, onChange: vi.fn() });
    click(host.querySelector("[data-model-picker]"));
    expect(document.querySelectorAll("[role=option]")).toHaveLength(50);
    expect(document.querySelector("[role=dialog]").textContent).toContain("30 more, type to narrow");
  });

  it("says when nothing matches and picks on click", () => {
    const onChange = vi.fn();
    render({ value: null, onChange });
    expect(host.querySelector("[data-model-picker]").textContent).toContain("Select model");
    click(host.querySelector("[data-model-picker]"));
    type("zzz");
    expect(document.querySelector("[role=dialog] [role=status]").textContent).toBe(
      "Nothing matches “zzz”.",
    );
    key("Enter");
    expect(onChange).not.toHaveBeenCalled();
    type("");
    click(document.querySelectorAll("[role=option]")[0]);
    expect(onChange).toHaveBeenCalledWith("claude/opus");
  });
});
