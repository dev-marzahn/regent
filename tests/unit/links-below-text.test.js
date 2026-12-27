// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));

const { default: AddApiKeyModal } =
  await import("@/app/(dashboard)/dashboard/providers/[id]/AddApiKeyModal");
const { About } = await import("@/app/(dashboard)/dashboard/profile/settings/General.tsx");
const { RelayDialog } =
  await import("@/app/(dashboard)/dashboard/proxy-pools/workbench/dialogs.tsx");
const { Pxpipe } = await import("@/app/(dashboard)/dashboard/pxpipe/Pxpipe.tsx");
const { BuildInfoProvider } = await import("@/ui/BuildTag.tsx");
const { FrameSlotsProvider } = await import("@/ui/frame/slots.tsx");

const RELEASE = "https://github.com/dev-marzahn/regent/releases/tag/v900.0.0";

let root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) =>
      url === "/api/settings/updates"
        ? Response.json({ update: { version: "900.0.0", url: RELEASE } })
        : new Response(null, { status: 404 }),
    ),
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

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
  ])("opens %s in a new tab that can't reach Regent", async (name, page, href) => {
    await act(async () => root.render(page));
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent === name);
    expect(link.getAttribute("href")).toBe(href);
    expect(link.target).toBe("_blank");
    expect(link.rel).toContain("noopener");
  });

  it("stays in the same tab on the way to Token Saver", async () => {
    await act(async () => root.render(h(FrameSlotsProvider, null, h(Pxpipe))));
    const link = [...document.querySelectorAll("header a")].find(
      (a) => a.textContent === "Token Saver settings",
    );
    expect(link.getAttribute("href")).toBe("/dashboard/token-saver");
    expect(link.target).toBe("");
  });
});
