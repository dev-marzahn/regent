import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { runPageChecks } from "../../scripts/ui-smoke/page-checks.mjs";
import { launchUiBrowser } from "./helpers/uiBrowser.js";

const h = React.createElement;
const { Button, IconButton } = await import("@/ui/Button");
const { Switch } = await import("@/ui/Switch");
const { Checkbox } = await import("@/ui/Checkbox");
const { FilterChip } = await import("@/ui/Filter");

const ICON_STUB =
  ".material-symbols-outlined{display:inline-block;width:1em;height:1em;overflow:hidden}";

let ui;

beforeAll(async () => {
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

function openMobile(markup) {
  return ui.openPage(markup, {
    extraCss: ICON_STUB,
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
        h(Button, { size: "sm", variant: "primary" }, "Save"),
        h(IconButton, { size: "sm", icon: "edit", label: "Edit" }),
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

    it("reports real Buttons when their touch span ignores pointer events or is clipped", async () => {
      const markup = renderContainer(
        "broken",
        h(Button, { id: "no-pointer", size: "sm", variant: "secondary" }, "No ptr"),
        h(
          Button,
          { id: "clipped-btn", size: "sm", variant: "secondary", className: "overflow-hidden" },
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
