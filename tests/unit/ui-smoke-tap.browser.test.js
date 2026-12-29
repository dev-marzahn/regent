import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { runPageChecks } from "../../scripts/ui-smoke/page-checks.mjs";
import { ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

const h = React.createElement;
const { Button, IconButton } = await import("@/ui/Button");
const { Switch } = await import("@/ui/Switch");
const { Checkbox } = await import("@/ui/Checkbox");
const { FilterChip } = await import("@/ui/Filter");
const { Field, Input } = await import("@/ui/Field");
const { LinkBelow } = await import("@/ui/LinkBelow");
const { Select } = await import("@/ui/Select");

let ui;

beforeAll(async () => {
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

function openMobile(markup) {
  return ui.openPage(markup, {
    extraCss: ICON_FOOTPRINT_CSS,
    contextOptions: {
      viewport: { width: 375, height: 812 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    },
  });
}

const CONTAINER_STYLE = {
  display: "flex",
  flexWrap: "wrap",
  gap: "24px",
  padding: "32px",
  alignItems: "center",
};

function renderContainer(id, ...children) {
  return renderToStaticMarkup(h("div", { id, style: CONTAINER_STYLE }, ...children));
}

describe(
  "ui-smoke mobile tap check on real src/ui controls",
  { tags: ["kind/ui", "feature/ui"] },
  () => {
    it("passes real Button, IconButton, Switch, Checkbox and FilterChip at a mobile viewport", async () => {
      const noop = () => {};
      const markup = renderContainer(
        "controls",
        h(Button, { size: "xs", variant: "primary" }, "Save"),
        h(IconButton, { size: "xs", icon: "edit", label: "Edit" }),
        h(Switch, { checked: false, onChange: noop, label: "Enable provider" }),
        h(Checkbox, { checked: false, onChange: noop, "aria-label": "Select row" }),
        h(Checkbox, { checked: true, onChange: noop, label: "With label" }),
        h(FilterChip, { label: "Status", picker: true, onClick: noop }),
      );

      const page = await openMobile(markup);
      try {
        const findings = await page.evaluate(runPageChecks, { selector: "#controls", minTap: 40 });
        expect(findings.filter((f) => f.check === "tap")).toEqual([]);
      } finally {
        await page.context().close();
      }
    });

    it.each([375, 800, 1440])(
      "reports a LinkBelow under another link at %i wide, and no control against its own parts",
      async (width) => {
        const markup = renderToStaticMarkup(
          h(
            "div",
            null,
            h(LinkBelow, { href: "/dashboard/providers" }, "Back to Providers"),
            h(
              "a",
              { href: "/dashboard/usage", style: { marginTop: "-12px", float: "left" } },
              "Usage",
            ),
            h(
              "div",
              { style: { clear: "both", paddingTop: "48px" } },
              h(
                Field,
                { label: "Plan" },
                h(
                  Select,
                  { value: "basic", onChange: () => {} },
                  h("option", { value: "basic" }, "Basic"),
                ),
              ),
              h(Field, { label: "Name" }, h(Input)),
              h(Checkbox, { checked: true, onChange: () => {}, label: "With label" }),
            ),
          ),
        );

        const page = await ui.openPage(markup, {
          extraCss: ICON_FOOTPRINT_CSS,
          contextOptions: { viewport: { width, height: 812 }, hasTouch: width < 1024 },
        });
        try {
          const findings = await page.evaluate(runPageChecks, {});
          expect(findings.filter((f) => f.check === "tap-overlap").map((f) => f.detail)).toEqual([
            'a "Back to Providers" and a "Usage"',
          ]);
        } finally {
          await page.context().close();
        }
      },
    );

    it("reports real Buttons when their touch span ignores pointer events or is clipped", async () => {
      const markup = renderContainer(
        "broken",
        h(Button, { id: "no-pointer", size: "xs", variant: "secondary" }, "No ptr"),
        h(
          Button,
          { id: "clipped-btn", size: "xs", variant: "secondary", className: "overflow-hidden" },
          "Clipped",
        ),
      );

      const page = await openMobile(markup);
      try {
        await page.evaluate(() => {
          document.querySelector("#no-pointer > span").style.pointerEvents = "none";
        });
        const findings = await page.evaluate(runPageChecks, { selector: "#broken", minTap: 40 });
        expect(findings.filter((f) => f.check === "tap").map((f) => f.detail)).toEqual([
          "button#no-pointer",
          "button#clipped-btn",
        ]);
      } finally {
        await page.context().close();
      }
    });

    it("reports a small button whose only absolute child is a non-covering corner badge", async () => {
      const markup = renderContainer(
        "badge",
        h(
          "button",
          {
            type: "button",
            "aria-label": "Notifications",
            style: { position: "relative", width: "32px", height: "32px", padding: 0, border: 0 },
          },
          h("span", {
            style: {
              position: "absolute",
              top: "-10px",
              right: "-10px",
              width: "18px",
              height: "18px",
            },
          }),
        ),
      );

      const page = await openMobile(markup);
      try {
        const findings = await page.evaluate(runPageChecks, { selector: "#badge", minTap: 40 });
        expect(findings.filter((f) => f.check === "tap").map((f) => f.detail)).toEqual([
          'button "Notifications"',
        ]);
      } finally {
        await page.context().close();
      }
    });

    it("does not clip an absolute touch span inside a non-positioned overflow-hidden wrapper", async () => {
      const markup = renderContainer(
        "wrapped",
        h(
          "button",
          {
            type: "button",
            "aria-label": "Wrapped touch span",
            style: { position: "relative", width: "32px", height: "32px", padding: 0, border: 0 },
          },
          h(
            "span",
            { style: { display: "block", width: "32px", height: "32px", overflow: "hidden" } },
            h("span", {
              style: { position: "absolute", inset: "-8px" },
            }),
          ),
        ),
      );

      const page = await openMobile(markup);
      try {
        const findings = await page.evaluate(runPageChecks, { selector: "#wrapped", minTap: 40 });
        expect(findings.filter((f) => f.check === "tap")).toEqual([]);
      } finally {
        await page.context().close();
      }
    });
  },
);
