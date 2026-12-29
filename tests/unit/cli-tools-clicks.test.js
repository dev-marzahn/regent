// @vitest-environment happy-dom
import { createElement as h, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import MitmServerCard from "@/app/(dashboard)/dashboard/cli-tools/components/MitmServerCard";
import MitmToolCard from "@/app/(dashboard)/dashboard/cli-tools/components/MitmToolCard";
import { ConnectPanel } from "@/app/(dashboard)/dashboard/cli-tools/connect/ConnectPanel";
import { PastePanel } from "@/app/(dashboard)/dashboard/cli-tools/connect/PastePanel";
import {
  CodexProfiles,
  CoworkPlugins,
  ModelPick,
} from "@/app/(dashboard)/dashboard/cli-tools/connect/extras";
import { CLI_TOOLS } from "@/shared/constants/cliTools";
import { PICKED_MODEL, clickedPage } from "./helpers/clickedPage.js";

vi.mock("@/shared/components", async (original) => ({
  ...(await original()),
  ModelSelectModal: (await import("./helpers/clickedPage.js")).ModelPickerStub,
}));

const page = clickedPage();

describe("connecting a tool", () => {
  const openPanel = (toolId) => {
    page.routes[`GET /api/cli-tools/${toolId}-settings`] = { installed: true };
    return page.render(h(ConnectPanel, { toolId, toolName: "Demo tool", onChanged: () => {} }));
  };

  it("creates a combo without leaving the tool and adds it to the models", async () => {
    await openPanel("cowork");
    await page.click("New combo");
    const dialog = page.dialog("New combo for Demo tool");
    await page.type(dialog.querySelector("input"), "demo-combo");
    await page.click("Add model", dialog);
    await page.click("Pick the demo model");
    await page.click("Create combo");

    expect(page.requests).toEqual([
      {
        method: "POST",
        path: "/api/combos",
        body: { name: "demo-combo", models: [PICKED_MODEL] },
      },
    ]);
    await page.click("Remove demo-combo");
    expect(page.findButton("Remove demo-combo")).toBeUndefined();
  });

  it("adds every active model", async () => {
    page.routes["GET /api/providers"] = {
      connections: [{ id: "a1", provider: "openai", isActive: true }],
    };
    await openPanel("pi");
    await page.click("Add all active");
    await page.settle(() =>
      expect(document.querySelectorAll('[aria-label^="Remove openai/"]').length).toBeGreaterThan(1),
    );
  });

  it("shows the model slots that are folded away", async () => {
    await openPanel("hermes");
    await page.settle(() => expect(document.body.textContent).toContain("Vision"));
    expect(document.body.textContent).not.toContain("Curator");
    await page.click(`Show all ${CLI_TOOLS.hermes.roles.length}`);
    expect(document.body.textContent).toContain("Curator");
  });
});

describe("the values to paste into a tool", () => {
  it("shows and hides the key", async () => {
    const key = "demo-key-0123456789";
    page.routes["GET /api/keys"] = { keys: [{ id: "k1", name: "Demo", key, isActive: true }] };
    await page.render(h(PastePanel, { toolId: "cursor" }));
    await page.settle(() => expect(document.body.textContent).toContain("demo-k••••6789"));
    expect(document.body.textContent).not.toContain(key);

    await page.click("Show key");
    expect(document.body.textContent).toContain(key);
    await page.click("Hide key");
    expect(document.body.textContent).not.toContain(key);
  });

  it("puts the chosen model among them", async () => {
    await page.render(h(PastePanel, { toolId: "cursor" }));
    const values = document.querySelector("dl");
    expect(values.textContent).not.toContain(PICKED_MODEL);

    await page.click("Choose…");
    await page.click("Pick the demo model");
    expect(values.textContent).toContain(PICKED_MODEL);
    expect(page.findButton(PICKED_MODEL)).toBeTruthy();
  });
});

describe("a tool's own settings", () => {
  it("changes a model through the picker", async () => {
    const onChange = vi.fn();
    await page.render(h(ModelPick, { value: "", title: "Demo model", onChange }));
    await page.click("Choose");
    expect(page.dialog("Demo model")).toBeTruthy();
    await page.click("Pick the demo model");
    expect(onChange).toHaveBeenCalledWith(PICKED_MODEL);
  });

  it("opens the form for a Codex profile and closes it without saving", async () => {
    await page.render(h(CodexProfiles, {}));
    await page.click("Add profile");
    expect(document.querySelector('input[placeholder="sonnet"]')).not.toBeNull();
    await page.click("Cancel");
    expect(document.querySelector('input[placeholder="sonnet"]')).toBeNull();
    expect(page.requests).toEqual([]);
  });
});

describe("Cowork's MCP servers", () => {
  const Cowork = () => {
    const [extra, setExtra] = useState({});
    return h(CoworkPlugins, { status: {}, extra, setExtra });
  };

  it("adds a server by hand", async () => {
    await page.render(h(Cowork));
    await page.click("Custom");
    const dialog = page.dialog("Add a custom MCP server");
    const [name, url] = dialog.querySelectorAll("input");
    await page.type(name, "demo-mcp");
    await page.type(url, "https://mcp.example.test/sse");
    await page.click("Add", dialog);
    await page.settle(() => expect(page.findButton("Remove demo-mcp")).toBeTruthy());
  });

  it("turns all of a marketplace server's tools off and on", async () => {
    page.routes["GET /api/cli-tools/cowork-mcp-registry"] = {
      servers: [{ name: "demo", title: "Demo server", url: "https://mcp.example.test" }],
    };
    page.routes["POST /api/cli-tools/cowork-mcp-tools"] = {
      tools: [{ name: "search" }, { name: "fetch" }],
    };
    await page.render(h(Cowork));
    await page.click("Browse");
    const row = await page.settle(() => {
      const found = document.querySelector('[data-id="https://mcp.example.test"]');
      expect(found).not.toBeNull();
      return found;
    });
    await page.press(row);
    const enabled = () => page.dialog("MCP marketplace").textContent;
    await page.settle(() => expect(enabled()).toContain("2/2 tools enabled"));
    await page.click("None");
    expect(enabled()).toContain("0/2 tools enabled");
    await page.click("All");
    expect(enabled()).toContain("2/2 tools enabled");
    await page.click("Back to All servers");
    expect(document.querySelector('[data-id="https://mcp.example.test"]')).not.toBeNull();
  });
});

describe("the MITM cards", () => {
  const MITM = "/api/cli-tools/antigravity-mitm";
  const passwordField = () => document.querySelector('input[type="password"]');

  beforeEach(() => {
    page.routes[`GET ${MITM}`] = { running: false, needsSudoPassword: true };
  });

  it("forgets the password when starting the server is cancelled", async () => {
    await page.render(h(MitmServerCard, { apiKeys: [] }));
    await page.settle(() => expect(page.findButton("Start Server").disabled).toBe(false));
    await page.click("Start Server");
    await page.type(passwordField(), "demo-password");
    await page.click("Cancel");
    expect(passwordField()).toBeNull();
    expect(page.requests).toEqual([]);

    await page.click("Start Server");
    expect(passwordField().value).toBe("");
  });

  it("leaves the process on port 443 alone when that is cancelled", async () => {
    page.routes[`GET ${MITM}`] = { running: false, needsSudoPassword: false };
    page.routes[`POST ${MITM}`] = {
      status: 409,
      code: "PORT_443_BUSY",
      portOwner: { name: "demo-server", pid: 4321 },
    };
    await page.render(h(MitmServerCard, { apiKeys: [] }));
    await page.settle(() => expect(page.findButton("Start Server").disabled).toBe(false));
    await page.click("Start Server");
    await page.settle(() => expect(document.body.textContent).toContain("demo-server (PID 4321)"));

    await page.click("Cancel");
    expect(document.body.textContent).not.toContain("Port 443 Already In Use");
    expect(page.requests).toHaveLength(1);
    expect(page.requests[0].body.forceKillPort443).toBe(false);
  });

  it("trusts the certificate and stops the server", async () => {
    page.routes[`GET ${MITM}`] = { running: true, certExists: true, needsSudoPassword: false };
    await page.render(h(MitmServerCard, { apiKeys: [] }));
    await page.click("Trust Cert");
    await page.settle(() => expect(page.findButton("Stop Server").disabled).toBe(false));
    await page.click("Stop Server");
    expect(page.requests).toEqual([
      { method: "PATCH", path: MITM, body: { action: "trust-cert", sudoPassword: "" } },
      { method: "DELETE", path: MITM, body: { sudoPassword: "" } },
    ]);
  });

  it("clears a tool's model and picks another", async () => {
    const tool = {
      id: "demo",
      name: "Demo tool",
      image: "/demo.png",
      defaultModels: [{ name: "Demo model", alias: "demo-model" }],
    };
    page.routes[`GET ${MITM}/alias`] = { aliases: { "demo-model": "openai/gpt-old" } };
    await page.render(
      h(MitmToolCard, {
        tool,
        isExpanded: true,
        serverRunning: true,
        dnsActive: true,
        hasActiveProviders: true,
      }),
    );
    const field = () => document.querySelector('input[aria-label="Demo model"]');
    await page.settle(() => expect(field().value).toBe("openai/gpt-old"));
    await page.click("Clear");
    expect(field().value).toBe("");
    expect(page.findButton("Clear")).toBeUndefined();

    await page.click("Select");
    await page.click("Pick the demo model");
    expect(field().value).toBe(PICKED_MODEL);
    expect(page.requests.map(({ body }) => body.mappings)).toEqual([
      { "demo-model": "" },
      { "demo-model": PICKED_MODEL },
    ]);
  });

  it("forgets the password when starting a tool's DNS is cancelled", async () => {
    const tool = { id: "demo", name: "Demo tool", image: "/demo.png", defaultModels: [] };
    await page.render(
      h(MitmToolCard, { tool, isExpanded: true, serverRunning: true, needsSudoPassword: true }),
    );
    await page.click("Start DNS");
    await page.type(passwordField(), "demo-password");
    await page.click("Cancel");
    expect(passwordField()).toBeNull();
    expect(page.requests).toEqual([]);

    await page.click("Start DNS");
    expect(passwordField().value).toBe("");
  });
});
