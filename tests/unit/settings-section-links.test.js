// @vitest-environment happy-dom
import { createElement as h } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { Gatehouse } from "@/app/(dashboard)/dashboard/endpoint/gatehouse/Gatehouse";
import { SettingsPage } from "@/app/(dashboard)/dashboard/profile/settings/SettingsPage";
import { LiveTraffic } from "@/app/(dashboard)/dashboard/usage/live/LiveTraffic";
import { BuildInfoProvider } from "@/ui/BuildTag";
import { FrameSlotsProvider } from "@/ui/frame/slots";
import { clickedPage } from "./helpers/clickedPage.js";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));

const page = clickedPage();

const linkIn = (selector, sentence, name) =>
  page.settle(() => {
    const around = [...document.querySelectorAll(selector)].find((el) =>
      el.textContent.includes(sentence),
    );
    const link = [...(around?.querySelectorAll("a") ?? [])].find((el) => el.textContent === name);
    expect(link, `the link "${name}" beside "${sentence}"`).toBeDefined();
    return link;
  });

async function openEndpointWithEveryGateOpen() {
  page.routes["GET /api/settings"] = {
    requireLogin: false,
    hasPassword: false,
    requireApiKey: false,
  };
  await page.render(h(Gatehouse));
}

async function openUsageWithoutRequestLogging() {
  page.routes["GET /api/usage/stats"] = {
    recentRequests: [{ id: "r1", model: "demo-1", timestamp: "2026-01-01T00:00:00Z" }],
  };
  await page.render(h(FrameSlotsProvider, null, h(LiveTraffic)));
}

async function expectSettingsSection(href, title) {
  const { pathname, hash } = new URL(href, "http://localhost");
  expect(pathname).toBe("/dashboard/profile");
  page.routes["GET /api/pricing/plans"] = { plans: {}, keyPlans: {} };
  const buildInfo = { version: "100.0.0", buildKind: "stable" };
  await page.render(h(BuildInfoProvider, { value: buildInfo }, h(SettingsPage)));
  const section = document.getElementById(hash.slice(1));
  expect(section, `a Settings section for "${href}"`).not.toBeNull();
  expect(section.querySelector("h2").textContent).toContain(title);
}

describe("links to a section of Settings", () => {
  it.each(["Require login", "Password changed from default"])(
    "fixes %s in Login & password",
    async (gate) => {
      await openEndpointWithEveryGateOpen();
      const link = await linkIn("li", gate, "Fix");
      await expectSettingsSection(link.getAttribute("href"), "Login & password");
    },
  );

  it("turns on request logging in Request logging", async () => {
    await openUsageWithoutRequestLogging();
    const link = await linkIn("p", "Turn on request logging", "Settings");
    await expectSettingsSection(link.getAttribute("href"), "Request logging");
  });

  it("keeps the Settings link in the request logging sentence to its own line", async () => {
    await openUsageWithoutRequestLogging();
    const link = await linkIn("p", "Turn on request logging", "Settings");
    expect(link.querySelector("[data-hit-area]")).toBeNull();
  });

  it("fixes Require API key on the same page", async () => {
    await openEndpointWithEveryGateOpen();
    const link = await linkIn("li", "Require API key", "Fix");
    const href = link.getAttribute("href");
    expect(href).toMatch(/^#/);
    expect(document.getElementById(href.slice(1))).not.toBeNull();
  });
});
