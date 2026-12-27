// @vitest-environment happy-dom
import { createElement as h } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { clickedPage } from "./helpers/clickedPage.js";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));

const { default: AddApiKeyModal } =
  await import("@/app/(dashboard)/dashboard/providers/[id]/AddApiKeyModal");
const { default: ProviderManager } =
  await import("@/app/(dashboard)/dashboard/providers/[id]/ProviderManager");
const { PastePanel } = await import("@/app/(dashboard)/dashboard/cli-tools/connect/PastePanel.tsx");
const { About } = await import("@/app/(dashboard)/dashboard/profile/settings/General.tsx");
const { RelayDialog } =
  await import("@/app/(dashboard)/dashboard/proxy-pools/workbench/dialogs.tsx");
const { Pxpipe } = await import("@/app/(dashboard)/dashboard/pxpipe/Pxpipe.tsx");
const { SkillsPage } = await import("@/app/(dashboard)/dashboard/skills/SkillsPage.tsx");
const { BuildInfoProvider } = await import("@/ui/BuildTag.tsx");
const { FrameSlotsProvider } = await import("@/ui/frame/slots.tsx");

const RELEASE = "https://github.com/dev-marzahn/regent/releases/tag/v900.0.0";

const page = clickedPage();

const build = { version: "100.0.0", buildKind: "stable" };
const about = h(BuildInfoProvider, { value: build }, h(About));
const relay = (initialKind) => h(RelayDialog, { api: {}, initialKind, onClose: () => {} });
const grokKey = h(AddApiKeyModal, {
  isOpen: true,
  provider: "grok-web",
  providerName: "Grok Web",
  authType: "cookie",
  authHint: "Paste your cookie",
  website: "https://grok.com",
  proxyPools: [],
  onSave: () => {},
  onClose: () => {},
});

const providerPage = (providerId) => h(ProviderManager, { providerId });
const linkNamed = (name) =>
  page.settle(() => {
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent.startsWith(name));
    expect(link, `a link named "${name}"`).toBeDefined();
    return link;
  });

describe("links below a text", () => {
  it.each([
    ["v900.0.0 available", about, RELEASE],
    ["Get token →", relay("cloudflare"), "https://dash.cloudflare.com/profile/api-tokens"],
    ["Get token →", relay("vercel"), "https://vercel.com/account/tokens"],
    [
      "Get token →",
      relay("netlify"),
      "https://app.netlify.com/user/applications#personal-access-tokens",
    ],
    ["Open grok.com", grokKey, "https://grok.com"],
    ["Get API Key", providerPage("deepseek"), "https://platform.deepseek.com/api_keys"],
    ["Sign up / Learn more", providerPage("cline"), "https://cline.bot"],
    ["Get API key", providerPage("nace"), "https://console.nace.ai/dashboard/api-keys"],
    ["Amp CLI docs", h(PastePanel, { toolId: "amp" }), "/docs?section=cli-tools&tool=amp"],
    [
      "Browse the source and examples on GitHub",
      h(SkillsPage),
      "https://github.com/dev-marzahn/regent/tree/master/skills",
    ],
  ])("opens %s in a new tab that can't reach Regent", async (name, element, href) => {
    page.routes["GET /api/settings/updates"] = { update: { version: "900.0.0", url: RELEASE } };
    await page.render(element);
    const link = await linkNamed(name);
    expect(link.getAttribute("href")).toBe(href);
    expect(link.target).toBe("_blank");
    expect(link.rel).toContain("noopener");
  });

  it.each([
    [
      "Token Saver settings",
      "PXPIPE",
      h(FrameSlotsProvider, null, h(Pxpipe)),
      "/dashboard/token-saver",
    ],
    ["Back to Providers", "a provider", providerPage("deepseek"), "/dashboard/providers"],
    ["Back to Providers", "a missing provider", providerPage("missing"), "/dashboard/providers"],
  ])("opens %s on the page of %s in the same tab", async (name, _place, element, href) => {
    await page.render(element);
    const link = await linkNamed(name);
    expect(link.getAttribute("href")).toBe(href);
    expect(link.target).toBe("");
  });
});
