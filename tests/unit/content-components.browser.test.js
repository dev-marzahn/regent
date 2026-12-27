import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { CopyButton } from "@/ui/CopyButton";
import { EmptyState, ExpandablePanel, LinkedPanel, NoMatches, Panel } from "@/ui/Panel";
import { ProviderLogo } from "@/ui/ProviderLogo";
import { Select } from "@/ui/Select";
import { Note, SettingRow, SettingRowSkeleton } from "@/ui/SettingRow";
import { ListSkeleton } from "@/ui/Skeleton";
import { InlineStat, StatGrid } from "@/ui/Stat";
import { RunningLine, StatusLabel } from "@/ui/StatusDot";
import { ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

const h = React.createElement;

let ui;

beforeAll(async () => {
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

const open = (width, reducedMotion, ...children) =>
  ui.openPage(renderToStaticMarkup(h("main", null, ...children)), {
    extraCss: ICON_FOOTPRINT_CSS,
    contextOptions: { viewport: { width, height: 800 }, reducedMotion },
  });

describe("content components in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each(["no-preference", "reduce"])(
    "expands, collapses and fades on springs, or switches at once under reduced motion (%s)",
    async (reducedMotion) => {
      const page = await open(
        1440,
        reducedMotion,
        h(ExpandablePanel, { title: "Advanced" }, "Body"),
        h(Note, { tone: "success" }, "Saved"),
      );
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((animation) => animation.finished)),
      );
      const running = await page.evaluate(
        (added) => {
          const animated = (el) =>
            el.getAnimations().map((animation) => animation.transitionProperty);
          const reveal = document.querySelector(".cf-reveal");
          const note = document.querySelector(".cf-note");
          const switchTo = (el, isOpen) => {
            el.dataset.open = String(isOpen);
            return animated(el).toSorted();
          };
          const expand = switchTo(reveal, true);
          reveal.getAnimations().forEach((animation) => animation.finish());
          const collapse = switchTo(reveal, false);
          const leave = switchTo(note, false);
          document.querySelector("main").insertAdjacentHTML("beforeend", added);
          const entered = [...document.querySelectorAll(".cf-fade, .cf-note[data-open=true]")];
          return { expand, collapse, leave, enter: entered.map(animated) };
        },
        renderToStaticMarkup(
          h(
            "div",
            null,
            h(EmptyState, { variant: "failed", title: "Couldn't load" }),
            h(NoMatches, { query: "gpt-9" }),
            h(Note, { tone: "danger" }, "Couldn't save"),
          ),
        ),
      );
      const moves = reducedMotion === "no-preference";
      expect(running).toEqual({
        expand: moves ? ["grid-template-rows", "opacity"] : [],
        collapse: moves ? ["grid-template-rows", "opacity"] : [],
        leave: moves ? ["display", "opacity"] : [],
        enter: Array(3).fill(moves ? ["opacity"] : []),
      });
      await page.context().close();
    },
  );

  it.each([
    ["no-preference", ["background-color", "border-color"]],
    ["reduce", []],
  ])(
    "fades a note's box from one tone to the next, or switches it at once under reduced motion (%s)",
    async (reducedMotion, expected) => {
      const page = await open(
        1440,
        reducedMotion,
        h(Note, { tone: "success" }, "Saved"),
        h(Note, { tone: "danger" }, "Couldn't save"),
      );
      const fading = await page.evaluate(async () => {
        await Promise.all(document.getAnimations().map((animation) => animation.finished));
        const [note, danger] = document.querySelectorAll(".cf-note");
        note.className = danger.className;
        return note.getAnimations().map((animation) => animation.transitionProperty);
      });
      const properties = fading.map((name) => name.replace(/^border-.*-color$/, "border-color"));
      expect(new Set(properties)).toEqual(new Set(expected));
      await page.context().close();
    },
  );

  it.each([
    ["Retry", "ltr", "beside"],
    ["Erneut versuchen", "ltr", "below"],
    ["Retry", "rtl", "beside"],
    ["Erneut versuchen", "rtl", "below"],
  ])(
    "leaves a note's text at least half its room at 351px: %s in %s goes %s",
    async (label, dir, place) => {
      const action = h("button", { style: { paddingInline: "24px", height: "40px" } }, label);
      const note = { tone: "danger", action, onDismiss() {} };
      const page = await open(
        375,
        "reduce",
        h(
          "div",
          { dir, style: { width: "351px" } },
          h(Note, note, "Limits may be old. ".repeat(4)),
        ),
      );
      const { text, button, icon, dismiss, firstLine } = await page.evaluate(() => {
        const box = (el) => el.getBoundingClientRect().toJSON();
        const note = document.querySelector(".cf-note");
        const words = document.createRange();
        words.selectNodeContents(note.querySelector("p"));
        return {
          text: box(note.querySelector("p")),
          button: box(note.querySelector("button")),
          icon: box(note.querySelector(".status-fade")),
          dismiss: box(note.querySelector("[aria-label=Dismiss]")),
          firstLine: words.getClientRects()[0].toJSON(),
        };
      });
      const middle = ({ top, height }) => top + height / 2;
      const endGap = (a, b) => (dir === "ltr" ? b.left - a.right : a.left - b.right);
      expect(middle(icon)).toBeCloseTo(middle(text), 0);
      expect(middle(dismiss)).toBeCloseTo(middle(firstLine), 0);
      if (place === "beside") {
        expect(middle(button)).toBeCloseTo(middle(text), 0);
        expect(endGap(text, button)).toBeGreaterThan(0);
      } else {
        const end = dir === "ltr" ? "right" : "left";
        expect(button.top).toBeCloseTo(text.bottom, 0);
        expect(button[end]).toBeCloseTo(text[end], 0);
      }
      expect(endGap(place === "beside" ? button : text, dismiss)).toBeGreaterThan(0);
      await page.context().close();
    },
  );

  const switchRow = h(SettingRow, {
    title: "Require login",
    hint: "Ask for a password",
    toggle: { checked: true, onChange: () => {} },
  });

  it.each([
    [375, "a switch", "100%", switchRow, "beside"],
    [
      1440,
      "a select in a 199px panel",
      "199px",
      h(
        SettingRow,
        { title: "Scope", hint: "Where the settings are written" },
        h(Select, { "aria-label": "Scope" }, h("option", null, "This user, every project")),
      ),
      "below",
    ],
  ])(
    "places a setting's control by the row's own room at %i: %s",
    async (width, _name, panel, row, place) => {
      const page = await open(
        width,
        "reduce",
        h("div", { style: { width: panel } }, h(Panel, { className: "px-(--space-16)" }, row)),
      );
      const { text, control, frame } = await page.evaluate(() => {
        const box = (el) => el.getBoundingClientRect().toJSON();
        const row = document.querySelector("main > div > div").firstElementChild;
        return {
          text: box(row.querySelector(".text-body-medium")),
          control: box(document.querySelector("[role=switch] > span, [role=combobox]")),
          frame: box(row),
        };
      });
      expect(control.right).toBeLessThanOrEqual(frame.right);
      if (place === "beside") {
        expect(control.left).toBeGreaterThanOrEqual(text.right);
        expect(control.top).toBeLessThan(text.bottom);
      } else {
        expect(control.top).toBeGreaterThanOrEqual(text.bottom);
        expect(text.width).toBe(frame.width);
      }
      await page.context().close();
    },
  );

  it.each([375, 1440])(
    "keeps a settings row's text placeholders clear of its switch placeholder in a 199px panel at %i",
    async (width) => {
      const page = await open(
        width,
        "reduce",
        h(
          "div",
          { style: { width: "199px" } },
          h(Panel, { className: "px-(--space-16)" }, h(SettingRowSkeleton)),
        ),
      );
      const [title, hint, control] = await page.evaluate(() =>
        [...document.querySelectorAll(".skeleton")].map((el) =>
          el.getBoundingClientRect().toJSON(),
        ),
      );
      expect(title.width).toBeGreaterThan(0);
      expect(Math.max(title.right, hint.right)).toBeLessThan(control.left);
      await page.context().close();
    },
  );

  it("adds no page height below a live number at the end of a scrolled pane", async () => {
    const page = await open(
      375,
      "reduce",
      h(
        "div",
        { style: { height: "100vh", overflow: "auto" } },
        h("div", { style: { height: "1200px" } }),
        h(StatGrid, { items: [{ label: "Requests", value: 12 }] }),
      ),
    );
    const { content, screen } = await page.evaluate(() => ({
      content: document.documentElement.scrollHeight,
      screen: window.innerHeight,
    }));
    expect(content).toBe(screen);
    await page.context().close();
  });

  it("lays the shared hover layer and focus outline over a linked panel", async () => {
    const page = await open(1440, "reduce", h(LinkedPanel, { href: "/x" }, "Providers"));
    const layers = () =>
      page.evaluate(() => {
        const link = document.querySelector("a");
        return {
          layer: Number(getComputedStyle(link, "::after").opacity),
          outline: Number(getComputedStyle(link, "::before").opacity),
        };
      });
    expect(await layers()).toEqual({ layer: 0, outline: 0 });
    await page.hover("a");
    expect((await layers()).layer).toBeGreaterThan(0);
    await page.keyboard.press("Tab");
    expect((await layers()).outline).toBe(1);
    await page.context().close();
  });

  it.each([
    [375, "touch"],
    [1440, "dense"],
  ])(
    "never sets stats or status words below the smallest type slot at %i",
    async (width, density) => {
      const items = [{ label: "Failing", value: "2", sub: "of 9" }];
      const page = await open(
        width,
        "reduce",
        h(StatGrid, { items }),
        h(StatGrid, { items, compactOnMobile: true }),
        h(InlineStat, { value: "3", label: "live" }),
        h(StatusLabel, { status: "ok" }),
        h(RunningLine, { verb: "Testing" }, "3 accounts"),
      );
      const { smallest, floor } = await page.evaluate((density) => {
        const probe = document.createElement("p");
        probe.style.fontSize = `var(--type-label-small-${density}-size)`;
        document.body.append(probe);
        const size = (el) => Number.parseFloat(getComputedStyle(el).fontSize);
        const worded = [...document.querySelectorAll("main *")].filter((el) =>
          [...el.childNodes].some((node) => node.nodeType === 3 && node.data.trim()),
        );
        return { smallest: Math.min(...worded.map(size)), floor: size(probe) };
      }, density);
      expect(smallest).toBeGreaterThanOrEqual(floor);
      await page.context().close();
    },
  );

  it("shows only the copy mark on an idle copy button once the icon font is in", async () => {
    const page = await open(1440, "reduce", h(CopyButton, { value: "sk-demo" }));
    const shown = await page.evaluate(() => {
      document.documentElement.classList.add("fonts-loaded");
      return [...document.querySelectorAll("button .material-symbols-outlined")]
        .filter((mark) => getComputedStyle(mark).opacity !== "0")
        .map((mark) => mark.textContent);
    });
    expect(shown).toEqual(["content_copy"]);
    await page.context().close();
  });

  it.each([375, 1440])(
    "gives placeholders the footprint of what they stand for at %i",
    async (width) => {
      const page = await open(
        width,
        "reduce",
        h("div", { id: "row" }, switchRow),
        h("div", { id: "row-skeleton" }, h(SettingRowSkeleton)),
        h(ProviderLogo, { name: "OpenAI", size: "row" }),
        h(ListSkeleton, { rows: 1 }),
      );
      const boxes = await page.evaluate(() => {
        const size = (selector) => {
          const { width, height } = document.querySelector(selector).getBoundingClientRect();
          return { width, height };
        };
        return {
          row: size("#row"),
          rowSkeleton: size("#row-skeleton"),
          logo: size("[role=img]"),
          listMark: size(".ui-list-row .skeleton"),
        };
      });
      expect(boxes.rowSkeleton).toEqual(boxes.row);
      expect(boxes.listMark).toEqual(boxes.logo);
      await page.context().close();
    },
  );
});
