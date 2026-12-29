// @vitest-environment happy-dom
import { createElement as h } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { clickedPage } from "./helpers/clickedPage.js";

vi.mock("@/shared/components", () => ({ ModelSelectModal: () => null }));
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { MediaComboDetail } =
  await import("@/app/(dashboard)/dashboard/media-providers/workbench/MediaComboDetail");

const page = clickedPage();

const openCombo = () =>
  page.render(
    h(MediaComboDetail, {
      combo: { id: "m1", name: "search", kind: "webSearch", models: ["tavily", "exa", "linkup"] },
      kind: { id: "webSearch", label: "Web Search", endpoint: { method: "POST", path: "/search" } },
      connections: [],
      onChanged: () => {},
      onDeleted: () => {},
    }),
  );
const rowAt = (index) => document.querySelectorAll("ol > li")[index];

describe("the order of a media combo's providers", () => {
  it.each([
    ["Move up", ["exa", "tavily", "linkup"]],
    ["Move down", ["tavily", "linkup", "exa"]],
  ])("saves the new order after %s", async (arrow, models) => {
    await openCombo();
    await page.click(arrow, rowAt(1));
    expect(page.requests).toEqual([{ method: "PUT", path: "/api/combos/m1", body: { models } }]);
  });
});
