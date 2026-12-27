import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { Field, Input } from "@/ui/Field";
import { LinkBelow } from "@/ui/LinkBelow";
import { launchUiBrowser, tokenOf } from "./helpers/uiBrowser.js";

const h = React.createElement;

let ui;

beforeAll(async () => {
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

describe("a link below a text in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([
    [375, "--target-touch"],
    [800, "--target-touch"],
    [1440, "--target-dense"],
  ])("has a whole tap area on its own line in a field's hint at %i", async (width, target) => {
    const hint = h(
      React.Fragment,
      null,
      h("span", { id: "text" }, "Used once."),
      h(LinkBelow, { href: "https://example.com", newTab: true }, "Go"),
    );
    const page = await ui.openPage(
      renderToStaticMarkup(h(Field, { label: "Token", hint }, h(Input))),
      { contextOptions: { viewport: { width, height: 800 }, reducedMotion: "reduce" } },
    );
    const text = await page.locator("#text").boundingBox();
    const link = await page.getByRole("link", { name: "Go" }).boundingBox();
    const smallest = await tokenOf(page, target);
    expect(link.width).toBeGreaterThanOrEqual(smallest);
    expect(link.height).toBeGreaterThanOrEqual(smallest);
    expect(link.x).toBe(text.x);
    expect(link.y).toBeGreaterThanOrEqual(text.y + text.height);
    await page.context().close();
  });
});
