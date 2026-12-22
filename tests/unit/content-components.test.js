// @vitest-environment happy-dom
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { cn } from "@/ui/cn";
import { CodeBlock } from "@/ui/CodeBlock";
import { EmptyState, ExpandablePanel, LinkedPanel } from "@/ui/Panel";
import { ProviderLogo } from "@/ui/ProviderLogo";
import { Note, ResultNote } from "@/ui/SettingRow";
import { InlineStat, StatGrid } from "@/ui/Stat";
import { RunningLine, StatusLabel } from "@/ui/StatusDot";

const h = React.createElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (el) => act(async () => root.render(el));

describe("panels", () => {
  it("keeps a collapsed panel's body out of the keyboard order until it is expanded", async () => {
    await render(h(ExpandablePanel, { title: "Advanced" }, h("a", { href: "#x" }, "Inner link")));
    const toggle = host.querySelector("button");
    const body = host.querySelector(".cf-reveal");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(body.hasAttribute("inert")).toBe(true);

    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(body.hasAttribute("inert")).toBe(false);
  });

  it("opens a linked panel through the router, without reloading the document", async () => {
    const router = { push: vi.fn(async () => true), prefetch: vi.fn(async () => {}) };
    await render(
      h(
        RouterContext.Provider,
        { value: router },
        h(LinkedPanel, { href: "/dashboard/providers" }, "Providers"),
      ),
    );
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => host.querySelector("a").dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(router.push.mock.calls[0][0]).toBe("/dashboard/providers");
  });

  it("shows a heading, a line and the caller's action for the empty, filtered and failed forms", async () => {
    for (const variant of ["empty", "filtered", "failed"]) {
      await render(
        h(EmptyState, { variant, title: "No keys", action: h("button", null, "Retry") }, "Add one"),
      );
      expect(host.querySelector("h3").textContent).toBe("No keys");
      expect(host.querySelector("p").textContent).toBe("Add one");
      expect(host.querySelector("button").textContent).toBe("Retry");
    }
  });
});

describe("notes", () => {
  it("announces danger as an alert the reader can dismiss", async () => {
    const onDismiss = vi.fn();
    await render(h(Note, { tone: "danger", onDismiss }, "Couldn't save"));
    expect(host.querySelector("[role=alert]").textContent).toContain("Couldn't save");
    await act(async () => host.querySelector("button[aria-label=Dismiss]").click());
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("keeps the last result's words while its note closes, then shows the next result", async () => {
    await render(h(ResultNote, { result: null }));
    expect(host.textContent).toBe("");

    await render(h(ResultNote, { result: { tone: "danger", text: "Wrong password" } }));
    expect(host.querySelector("[role=alert]").dataset.open).toBe("true");

    await render(h(ResultNote, { result: null }));
    const closing = host.querySelector("[role=alert]");
    expect(closing.dataset.open).toBe("false");
    expect(closing.textContent).toContain("Wrong password");

    await render(h(ResultNote, { result: { tone: "success", text: "Password saved" } }));
    expect(host.querySelector("[role=status]").dataset.open).toBe("true");
    expect(host.textContent).not.toContain("Wrong password");
  });
});

describe("marks, stats and logos", () => {
  it("labels a status and a running line in words", async () => {
    await render(
      h(
        "div",
        null,
        h(StatusLabel, { status: "paused" }),
        h(RunningLine, { verb: "Testing" }, "3 accounts"),
      ),
    );
    expect(host.textContent).toBe("PausedTesting 3 accounts");
    expect(host.querySelectorAll("[data-halo=on]")).toHaveLength(2);
  });

  it("keeps the type slot when a colour follows it", () => {
    expect(cn("text-body-medium text-text-muted", "text-danger-text")).toBe(
      "text-body-medium text-danger-text",
    );
    expect(cn("text-body-medium", "text-label-small")).toBe("text-label-small");
  });

  it("shows a dash for a missing value and keeps zero as a measured zero", async () => {
    await render(
      h(StatGrid, {
        items: [
          { label: "Errors", value: null },
          { label: "Requests", value: "0" },
        ],
      }),
    );
    expect(host.textContent).toBe("Errors—Not availableRequests0");
  });

  it("adds a dot to an inline stat only when it has a tone and a value", async () => {
    const dots = () => host.querySelectorAll("[aria-hidden=true].rounded-full");
    await render(h(InlineStat, { value: "2", label: "live" }));
    expect(dots()).toHaveLength(0);
    await render(h(InlineStat, { value: "2", label: "errors", tone: "danger" }));
    expect(dots()).toHaveLength(1);
    await render(h(InlineStat, { value: null, label: "errors", tone: "danger" }));
    expect(dots()).toHaveLength(0);
  });

  it.each(["row", "tile", 22])(
    "replaces a logo that fails to load with the provider's initial in the shared colours (size %s)",
    async (size) => {
      await render(
        h(ProviderLogo, {
          src: "https://example.test/logo.png",
          name: "openai",
          color: "#10a37f",
          fallbackText: "OAI",
          size,
        }),
      );
      await act(async () => host.querySelector("img").dispatchEvent(new Event("error")));
      expect(host.querySelector("img")).toBeNull();
      const fallback = host.querySelector("[role=img]");
      expect(fallback.getAttribute("aria-label")).toBe("openai");
      expect(fallback.textContent).toBe("O");
      expect(fallback.style.color).toBe("");
    },
  );

  it("still tries the bundled icon after a custom one for the same provider failed", async () => {
    await render(
      h(ProviderLogo, { providerId: "groq", src: "https://example.test/x.png", name: "Groq" }),
    );
    await act(async () => host.querySelector("img").dispatchEvent(new Event("error")));
    await render(h(ProviderLogo, { key: "bundled", providerId: "groq", name: "Groq" }));
    expect(host.querySelector("img").getAttribute("src")).toBe("/providers/groq.png");
  });

  it("names a code block's scroll region after its title", async () => {
    await render(h(CodeBlock, { inset: true, title: "curl", text: "curl /v1/models" }));
    expect(host.querySelector("pre").getAttribute("aria-label")).toBe("curl");
  });

  it("says below the code block that copying failed, until it is dismissed or the text changes", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const show = (text) => render(h(CodeBlock, { title: "curl", copy: text, text }));
    const press = (name) =>
      act(async () => host.querySelector(`button[aria-label=${name}]`).click());
    const alert = () => host.querySelector("[role=alert]");

    await show("curl /v1/models");
    await press("Copy");
    expect(alert().dataset.open).toBe("true");
    expect(alert().textContent).toContain("Couldn't copy. Select the text and copy it by hand.");
    expect(alert().closest(".overflow-hidden")).toBeNull();
    const order = host.querySelector("pre").compareDocumentPosition(alert());
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await press("Dismiss");
    expect(alert().dataset.open).toBe("false");

    await press("Copy");
    expect(alert().dataset.open).toBe("true");
    await show("curl /v1/chat/completions");
    expect(alert().dataset.open).toBe("false");
    await show("curl /v1/models");
    expect(alert().dataset.open).toBe("false");
    vi.unstubAllGlobals();
  });
});
