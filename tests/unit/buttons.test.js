import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { mountHappyDom } from "./helpers/happyDom.js";

const h = React.createElement;

vi.mock("next/link", () => ({
  default: (props) => React.createElement("a", { "data-app-router": "", ...props }),
}));

let dom;
let container;
let reducedMotion = false;
let motionVars = {};

function installDom() {
  dom = mountHappyDom({ url: "http://localhost:20137/" });
  container = dom.container;
  const matchMedia = vi.fn((query) => ({
    matches: query.includes("prefers-reduced-motion") ? reducedMotion : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  dom.win.matchMedia = matchMedia;
  globalThis.matchMedia = matchMedia;
  const origGetComputedStyle = dom.win.getComputedStyle.bind(dom.win);
  globalThis.getComputedStyle = (el) => {
    const base = origGetComputedStyle(el);
    return {
      getPropertyValue: (name) => motionVars[name] ?? base.getPropertyValue(name),
    };
  };
  dom.win.getComputedStyle = globalThis.getComputedStyle;
}

const render = (el) => act(async () => dom.root.render(el));

const { AddButton, Button, IconButton } = await import("@/ui/Button");
const { CodeBlock } = await import("@/ui/CodeBlock");
const { CopyButton } = await import("@/ui/CopyButton");
const { FileButton } = await import("@/ui/FileButton");

beforeEach(() => {
  reducedMotion = false;
  motionVars = {
    "--motion-copy-feedback": "1200ms",
    "--motion-effects-default-duration": "167ms",
  };
  vi.useFakeTimers();
  installDom();
});

afterEach(async () => {
  try {
    await dom.cleanup();
  } finally {
    vi.useRealTimers();
  }
});

describe("Button structure, primary chip and FileButton", () => {
  it("renders a primary chip with arrow_forward fallback only on labeled primary buttons", async () => {
    for (const variant of [
      "primary",
      "tonal",
      "secondary",
      "ghost",
      "inverse",
      "danger",
      "dangerTonal",
    ]) {
      await render(h(Button, { variant }, "Action"));
      const btn = container.querySelector("button");
      const glyphs = [...btn.querySelectorAll(".material-symbols-outlined")].map(
        (el) => el.textContent,
      );
      if (variant === "primary") {
        expect(glyphs).toEqual(["arrow_forward"]);
      } else {
        expect(glyphs).toEqual([]);
      }
    }

    await render(h(Button, { variant: "primary", icon: "add", disabled: true }, "Create"));
    const disabledPrimary = container.querySelector("button");
    expect(disabledPrimary.disabled).toBe(true);
    expect(
      [...disabledPrimary.querySelectorAll(".material-symbols-outlined")].map(
        (el) => el.textContent,
      ),
    ).toEqual(["add"]);
    expect(disabledPrimary.querySelector(".bg-accent-chip")).toBeNull();
  });

  it("renders icon-only Button and FileButton without a primary chip", async () => {
    const onSelect = vi.fn();
    await render(
      h(
        "div",
        null,
        h(Button, { variant: "primary", icon: "add", "aria-label": "Add" }),
        h(FileButton, { variant: "tonal", size: "s", onSelect }, "Import"),
      ),
    );
    const [iconOnlyBtn, fileBtn] = container.querySelectorAll("button");
    expect(
      [...iconOnlyBtn.querySelectorAll(".material-symbols-outlined")].map((el) => el.textContent),
    ).toEqual(["add"]);
    expect(iconOnlyBtn.querySelector(".bg-accent-chip")).toBeNull();
    expect(fileBtn.textContent).toContain("Import");
  });
});

describe("Button as a link", () => {
  it("is a real link, not a button, that looks like the Button", async () => {
    await render(
      h(
        "div",
        null,
        h(Button, { icon: "add" }, "Open"),
        h(Button, { icon: "add", href: "/a" }, "Open"),
      ),
    );
    const [button, link] = container.firstChild.children;
    expect(link.tagName).toBe("A");
    expect(link.className).toBe(button.className);
  });

  it.each([
    ["a page of the app", { href: "/dashboard/token-saver" }, true],
    ["a new tab", { href: "/report", target: "_blank", rel: "noreferrer" }, false],
    ["a file", { href: "blob:http://localhost:20137/1", download: "speech.mp3" }, false],
  ])(
    "to %s keeps its attributes, and only the app's pages go through its router",
    async (_, attributes, loadedByRouter) => {
      await render(h(Button, attributes, "Open"));
      const link = container.querySelector("a");
      expect(link.hasAttribute("data-app-router")).toBe(loadedByRouter);
      for (const [name, value] of Object.entries(attributes))
        expect(link.getAttribute(name)).toBe(value);
    },
  );
});

describe("IconButton labels, toggles and primary chip exclusion", () => {
  it("never renders a primary chip or arrow_forward on a primary IconButton, pressed or not", async () => {
    for (const pressed of [undefined, false, true]) {
      await render(h(IconButton, { variant: "primary", icon: "star", label: "Pin", pressed }));
      const btn = container.querySelector("button");
      const glyphs = [...btn.querySelectorAll(".material-symbols-outlined")].map(
        (el) => el.textContent,
      );
      expect(glyphs).toEqual(["star"]);
      expect(btn.querySelector(".bg-accent-chip")).toBeNull();
    }
  });

  it("sets aria-label, aria-pressed and filled icon state across toggle variants", async () => {
    for (const variant of ["ghost", "primary", "tonal", "secondary"]) {
      for (const pressed of [false, true]) {
        await render(h(IconButton, { icon: "star", label: "Pin", variant, pressed }));
        const btn = container.querySelector("button");
        expect(btn.getAttribute("aria-label")).toBe("Pin");
        expect(btn.hasAttribute("title")).toBe(false);
        expect(btn.getAttribute("aria-pressed")).toBe(String(pressed));
        const glyph = btn.querySelector(".material-symbols-outlined");
        expect(glyph.classList.contains("fill-1")).toBe(pressed);
      }
    }

    await render(h(IconButton, { icon: "delete", label: "Delete", variant: "danger" }));
    expect(container.querySelector("button").getAttribute("aria-pressed")).toBeNull();
  });

  it("scales IconButton S to match M while keeping XS and labeled Button S smaller", async () => {
    await render(
      h(
        "div",
        null,
        h(IconButton, { icon: "star", label: "Pin", size: "xs" }),
        h(IconButton, { icon: "star", label: "Pin", size: "s" }),
        h(IconButton, { icon: "star", label: "Pin", size: "m" }),
        h(Button, { variant: "secondary", icon: "star", size: "xs" }, "Pin"),
        h(Button, { variant: "secondary", icon: "star", size: "s" }, "Pin"),
        h(Button, { variant: "secondary", icon: "star", size: "m" }, "Pin"),
      ),
    );
    const [iconXs, iconS, iconM, btnXs, btnS, btnM] = [...container.querySelectorAll("button")].map(
      (btn) => parseFloat(btn.querySelector(".material-symbols-outlined").style.fontSize),
    );
    expect(iconS).toBeGreaterThan(iconXs);
    expect(iconS).toBe(iconM);
    expect(iconS).toBeGreaterThan(btnS);
    expect(iconXs).toBe(btnXs);
    expect(iconM).toBe(btnM);
  });
});

describe("Default size", () => {
  it.each([
    ["Button", Button, { children: "Save" }],
    ["IconButton", IconButton, { icon: "star", label: "Pin" }],
    ["CopyButton", CopyButton, { value: "token-123" }],
    ["FileButton", FileButton, { onSelect: vi.fn(), children: "Import" }],
    ["AddButton", AddButton, { children: "Add key" }],
  ])("%s is S when no size is given", async (_name, Component, props) => {
    await render(h("div", null, h(Component, props), h(Component, { ...props, size: "s" })));
    const [unsized, s] = container.querySelectorAll("button");
    expect(unsized.className).toBe(s.className);
  });
});

describe("Busy button activation guards and announcements", () => {
  it("stays focusable, announces Working, and blocks click, pointer and keyboard repeats while leaving onMouseDown unguarded", async () => {
    const onClick = vi.fn();
    const onPointerDown = vi.fn();
    const onMouseDown = vi.fn();
    const onKeyDown = vi.fn();
    await render(
      h(
        Button,
        { variant: "primary", loading: true, onClick, onPointerDown, onMouseDown, onKeyDown },
        "Save changes",
      ),
    );
    const btn = container.querySelector("button");

    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(btn.textContent).toContain("Save changes");
    expect(btn.querySelector(".ui-busy-content").textContent).not.toContain("Save changes");
    expect(btn.querySelector(".bg-accent-chip .ui-busy-indicator")).not.toBeNull();
    expect(btn.querySelector('[aria-live="polite"]').textContent).toBe("Working");

    await act(async () => {
      btn.click();
      btn.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
      btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      btn.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      btn.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
      );
    });
    expect(onClick).not.toHaveBeenCalled();
    expect(onPointerDown).not.toHaveBeenCalled();
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onMouseDown).toHaveBeenCalledTimes(1);

    await render(
      h(Button, { variant: "primary", loading: false, onClick, onKeyDown }, "Save changes"),
    );
    await act(async () => {
      btn.click();
      btn.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it("keeps the label visible and places the loading arc in the trailing slot across sizes and modes", async () => {
    for (const size of ["xs", "s", "m"]) {
      await render(
        h(
          "div",
          null,
          h(Button, { variant: "primary", size, loading: true }, "Save"),
          h(Button, { variant: "secondary", size, icon: "save", loading: true }, "Save"),
          h(Button, { variant: "secondary", size, loading: true }, "Save"),
          h(IconButton, { variant: "secondary", size, icon: "save", label: "Save", loading: true }),
        ),
      );
      const [filled, withIcon, plain, iconBtn] = container.querySelectorAll("button");

      for (const btn of [filled, withIcon, plain]) {
        expect(btn.textContent).toContain("Save");
        expect(btn.querySelector(".ui-busy-content").textContent).not.toContain("Save");
        expect(btn.querySelector(".ui-busy-indicator")).not.toBeNull();
      }
      expect(filled.querySelector(".ui-busy-content").textContent).toBe("arrow_forward");
      expect(filled.querySelector(".bg-accent-chip .ui-busy-indicator")).not.toBeNull();
      expect(withIcon.querySelector(".ui-busy-content").textContent).toBe("save");
      expect(plain.querySelector(".ui-busy-content").textContent).toBe("");

      expect(iconBtn.querySelector(".ui-busy-content").textContent).toBe("save");
      expect(iconBtn.querySelector(".ui-busy-indicator")).not.toBeNull();
    }
  });
});

describe("CopyButton feedback, failure note exit and reduced motion", () => {
  it("shows the check icon for --motion-copy-feedback, announces Copied and crossfades back", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    await render(h(CopyButton, { value: "token-123", label: "Copy token" }));
    const btn = container.querySelector("button");
    const [copyIcon, checkIcon] = btn.querySelectorAll(".material-symbols-outlined");

    expect(copyIcon.textContent).toBe("content_copy");
    expect(checkIcon.textContent).toBe("check");

    await act(async () => btn.click());
    expect(btn.getAttribute("data-copied")).toBe("true");
    expect(
      [...container.querySelectorAll('[aria-live="polite"]')].map((el) => el.textContent),
    ).toContain("Copied");

    await act(async () => vi.advanceTimersByTime(1199));
    expect(btn.getAttribute("data-copied")).toBe("true");
    expect(container.querySelector('[role="alert"]')).toBeNull();

    await act(async () => vi.advanceTimersByTime(2));
    expect(btn.getAttribute("data-copied")).toBeNull();
  });

  it("closes the failure note when a second copy succeeds before React re-renders", async () => {
    let rejectFirst;
    let resolveSecond;
    const writeText = vi
      .fn()
      .mockImplementationOnce(() => new Promise((_, reject) => (rejectFirst = reject)))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveSecond = resolve)));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await render(h(CopyButton, { value: "token-123" }));
    const copyBtn = container.querySelector('button[aria-label="Copy"]');

    await act(async () => {
      copyBtn.click();
      copyBtn.click();
      rejectFirst(new Error("denied"));
      await Promise.resolve();
      resolveSecond();
      await Promise.resolve();
    });
    expect(copyBtn.getAttribute("data-copied")).toBe("true");
    expect(container.querySelector('[role="alert"][data-open="true"]')).toBeNull();
  });

  it("shows one dismissible danger Note on failure and closes it on dismiss or successful retry", async () => {
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error("denied"))
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await render(h(CopyButton, { value: "token-123" }));
    const copyBtn = container.querySelector('button[aria-label="Copy"]');

    await act(async () => copyBtn.click());
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(container.querySelectorAll('button[aria-label="Dismiss"]')).toHaveLength(1);
    const alert = container.querySelector('[role="alert"]');
    expect(alert.dataset.open).toBe("true");
    expect(alert.textContent).toContain("Couldn't copy");

    await act(async () => alert.querySelector('button[aria-label="Dismiss"]').click());
    expect(alert.dataset.open).toBe("false");

    await act(async () => copyBtn.click());
    expect(alert.dataset.open).toBe("true");
    await act(async () => copyBtn.click());
    expect(copyBtn.getAttribute("data-copied")).toBe("true");
    expect(alert.dataset.open).toBe("false");
  });

  it("closes the failure note on dismiss under reduced motion while keeping the copy hold", async () => {
    reducedMotion = true;
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await render(h(CodeBlock, { title: "Snippet", copy: "token-123", text: "token-123" }));

    const copyBtn = container.querySelector('button[aria-label="Copy"]');
    await act(async () => copyBtn.click());
    await act(async () => container.querySelector('button[aria-label="Dismiss"]').click());
    expect(container.querySelector('[role="alert"][data-open="true"]')).toBeNull();

    await act(async () => copyBtn.click());
    expect(copyBtn.getAttribute("data-copied")).toBe("true");
    await act(async () => vi.advanceTimersByTime(1199));
    expect(copyBtn.getAttribute("data-copied")).toBe("true");
    await act(async () => vi.advanceTimersByTime(2));
    expect(copyBtn.getAttribute("data-copied")).toBeNull();
  });
});
