// @vitest-environment happy-dom
import { act, createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));

const { AppFrame } = await import("@/ui/frame/AppFrame");
const { ListAddRow, ListGroup, ListRow } = await import("@/ui/ListRow");
const { WorkbenchDetail, WorkbenchList } = await import("@/ui/Workbench");

let host;
let root;
let endMotions;

beforeEach(() => {
  endMotions = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({})),
  );
  Element.prototype.animate = () => {
    const { promise, resolve } = Promise.withResolvers();
    endMotions.push(resolve);
    return { finished: promise };
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete Element.prototype.animate;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const showPage = (pathname, page) =>
  act(async () =>
    root.render(h(PathnameContext.Provider, { value: pathname }, h(AppFrame, null, page))),
  );
const click = (el) => act(async () => el.click());
const leaving = () => [...document.querySelectorAll(".ui-leaving")];
const named = (name) => document.querySelector(`[aria-label="${name}"]`);

function Workbench() {
  const [selected, setSelected] = useState(null);
  return h(
    "div",
    null,
    h(
      WorkbenchList,
      { selected, header: null, hints: [["esc", "overview"]] },
      h(
        ListGroup,
        { title: "Working" },
        h(ListRow, { id: "a", title: "Alpha", onClick: () => setSelected("a") }),
      ),
      h(ListAddRow, { onClick: () => setSelected("a") }, "Add provider"),
    ),
    h(
      WorkbenchDetail,
      { detailOpen: !!selected, backLabel: "All providers", onBack: () => setSelected(null) },
      h("input", { id: "name", name: "name", readOnly: true, value: selected ?? "overview" }),
    ),
  );
}

describe("content that leaves while its replacement enters", () => {
  it("is an inert copy without the live page's ids and names, and goes when its motion ends", async () => {
    await showPage("/dashboard/providers", h(Workbench));
    await click(document.querySelector("[data-id=a]"));
    expect(document.querySelector("#name").value).toBe("a");
    const [copy] = leaving();
    expect(copy.inert).toBe(true);
    expect(copy.querySelectorAll("[id], [name]")).toHaveLength(0);
    endMotions.forEach((end) => end());
    await vi.waitFor(() => expect(leaving()).toHaveLength(0));
    await click(named("Back to All providers"));
    expect(document.querySelector("#name").value).toBe("overview");
  });

  it.each([
    ["ltr", "700px"],
    ["rtl", "100px"],
  ])("stays where the original was in %s", async (direction, distanceFromStart) => {
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(700, 40, 200, 50),
    );
    host.style.direction = direction;
    await showPage("/dashboard/providers");
    await showPage("/dashboard/combos");
    const [copy] = leaving();
    expect(copy.style.insetInlineStart).toBe(distanceFromStart);
    expect(copy.style.width).toBe("200px");
  });

  it("keeps the frame's title and current destination right at once", async () => {
    await showPage("/dashboard/providers");
    await showPage("/dashboard/combos");
    expect(document.querySelector("header h1").textContent).toBe("Combos");
    expect(document.querySelector("nav a[aria-current=page]").getAttribute("href")).toBe(
      "/dashboard/combos",
    );
    await showPage("/dashboard/profile");
    expect(document.querySelector("nav a[aria-current=page]")).toBeNull();
    expect(named("Settings & account").getAttribute("aria-current")).toBe("page");
    await showPage("/dashboard/cli-tools/claude");
    const crumbs = named("Breadcrumb");
    expect(crumbs.querySelector("a").getAttribute("href")).toBe("/dashboard/cli-tools");
    expect(crumbs.querySelector("[aria-current=page]").textContent).toBe("claude");
  });
});

describe("navigation drawer", () => {
  it("is a named modal that takes focus and marks the current page", async () => {
    await showPage("/dashboard/combos");
    await click(named("Open menu"));
    const drawer = document.querySelector("[role=dialog]");
    expect(document.activeElement).toBe(drawer);
    expect(document.getElementById(drawer.getAttribute("aria-labelledby")).textContent).toContain(
      "Proxy",
    );
    expect(drawer.querySelector("[aria-current=page]").textContent).toContain("Combos");
    await click(named("Close"));
    expect(document.querySelector("[aria-modal]")).toBeNull();
    expect(document.activeElement).toBe(named("Open menu"));
  });
});
