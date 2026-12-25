// @vitest-environment happy-dom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Gatehouse } from "@/app/(dashboard)/dashboard/endpoint/gatehouse/Gatehouse";
import { GET as readStatus } from "@/app/api/tunnel/status/route";
import { clickedPage } from "./helpers/clickedPage.js";

const POLL_MS = 10_000;
const DROPPED_URL = "https://dropped.trycloudflare.com";
const NEW_URL = "https://new.trycloudflare.com";
const OFF = { settingsEnabled: false, tunnelUrl: "" };
const START_FAILED = "The tunnel was stopped or replaced while it was starting.";
const CUT_OFF = "Failed to fetch";
const STOP_FAILED = "Regent couldn't check the tunnel's process.";

const server = vi.hoisted(() => ({
  tunnel: null,
  tailscale: null,
  answeringUrl: null,
  enable: null,
  disable: null,
  statusAnswerArrives: Promise.resolve(),
}));

vi.mock("@/lib/tunnel", () => ({
  getTunnelStatus: async () => ({ ...server.tunnel }),
  getTailscaleStatus: async () => ({ ...server.tailscale }),
  getDownloadStatus: () => ({ downloading: false }),
}));

const failure = (error) => Response.json({ error }, { status: 500 });

async function readStatusOverTheNetwork() {
  const arrives = server.statusAnswerArrives;
  const response = await readStatus();
  await arrives;
  return response;
}

async function pingTunnel(origin) {
  if (origin !== server.answeringUrl) throw new TypeError("Failed to fetch");
  return Response.json({ ok: true });
}

const routes = {
  "/api/tunnel/status": readStatusOverTheNetwork,
  "/api/tunnel/enable": () => server.enable(),
  "/api/tunnel/disable": () => server.disable(),
  "/api/health": ({ origin }) => pingTunnel(origin),
  "/api/settings": () =>
    Response.json({ requireLogin: true, hasPassword: true, requireApiKey: true }),
  "/api/keys": () => Response.json({ keys: [{ id: "k1", name: "Demo", key: "sk-demo" }] }),
};

async function answer(path) {
  const url = new URL(path, "http://localhost");
  return routes[url.pathname]?.(url) ?? failure("Not part of this test");
}

const page = clickedPage();
const pass = (ms) => act(() => vi.advanceTimersByTimeAsync(ms));
const settle = () => pass(1);
const shownText = () => document.body.textContent;

async function press(name) {
  await page.press(page.findButton(name));
  await settle();
}

async function turnOff() {
  await press("Turn off Public URL");
  await press("Turn off");
}

function expectShownOn() {
  expect(page.findButton("Turn off Public URL")).toBeDefined();
  expect(shownText()).toContain("Reachable from the internet");
}

function expectShownOff() {
  expect(page.findButton("Turn on Public URL")).toBeDefined();
  expect(shownText()).toContain("Only your network");
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", answer);
  Object.assign(server, {
    tunnel: OFF,
    tailscale: OFF,
    answeringUrl: null,
    statusAnswerArrives: Promise.resolve(),
    enable: async () => {
      server.tunnel = { settingsEnabled: true, tunnelUrl: DROPPED_URL };
      return failure(START_FAILED);
    },
    disable: async () => {
      server.tunnel = OFF;
      return Response.json({ success: true });
    },
  });
  await page.render(createElement(Gatehouse));
  await settle();
});

afterEach(() => vi.useRealTimers());

describe("the public URL after turning it on fails", () => {
  it("is on while the server has it enabled, with the error until it answers", async () => {
    await press("Turn on Public URL");
    expectShownOn();
    expect(shownText()).toContain(START_FAILED);

    server.tunnel = { settingsEnabled: true, tunnelUrl: NEW_URL };
    server.answeringUrl = NEW_URL;
    await pass(POLL_MS);
    expectShownOn();
    expect(shownText()).toContain(NEW_URL);
    expect(shownText()).not.toContain(START_FAILED);
  });

  it("is off with the error when the server has it disabled", async () => {
    server.enable = async () => failure(START_FAILED);
    await press("Turn on Public URL");
    await pass(POLL_MS);
    expectShownOff();
    expect(shownText()).toContain(START_FAILED);
  });

  it("is on once the server finishes a start whose request was cut off", async () => {
    server.enable = async () => {
      throw new TypeError(CUT_OFF);
    };
    await press("Turn on Public URL");
    await pass(POLL_MS);
    expectShownOff();
    expect(shownText()).toContain(CUT_OFF);

    server.tunnel = { settingsEnabled: true, tunnelUrl: NEW_URL };
    server.answeringUrl = NEW_URL;
    await pass(POLL_MS);
    expectShownOn();
    expect(shownText()).not.toContain(CUT_OFF);
  });
});

describe("the public URL after it is turned off", () => {
  it("stays off when the start it cancelled fails", async () => {
    const start = Promise.withResolvers();
    server.enable = () => start.promise;
    await press("Turn on Public URL");
    server.tunnel = { settingsEnabled: true, tunnelUrl: DROPPED_URL };
    await pass(POLL_MS);
    await press("Stop");
    expectShownOff();

    start.resolve(failure("tunnel cancelled"));
    await settle();
    expectShownOff();
    expect(shownText()).not.toContain("tunnel cancelled");
  });

  it("stays off when a status read before the turn-off arrives after it", async () => {
    await press("Turn on Public URL");
    const late = Promise.withResolvers();
    server.statusAnswerArrives = late.promise;
    await pass(POLL_MS);
    server.statusAnswerArrives = Promise.resolve();
    await turnOff();
    expectShownOff();

    late.resolve();
    await settle();
    expectShownOff();
  });

  it("stays off when a status is read before the server has turned it off", async () => {
    server.tailscale = { settingsEnabled: true, tunnelUrl: "https://demo.example.ts.net" };
    await press("Turn on Public URL");
    const turnedOff = Promise.withResolvers();
    server.disable = () => turnedOff.promise;
    await turnOff();
    await pass(POLL_MS);
    expect(page.findButton("Turn on Public URL")).toBeDefined();

    const late = Promise.withResolvers();
    server.statusAnswerArrives = late.promise;
    await pass(POLL_MS);
    server.statusAnswerArrives = Promise.resolve();
    server.tunnel = OFF;
    turnedOff.resolve(Response.json({ success: true }));
    await settle();
    late.resolve();
    await settle();
    expect(page.findButton("Turn on Public URL")).toBeDefined();
  });

  it("is on with the error when the turn-off fails, also while it answers", async () => {
    server.answeringUrl = DROPPED_URL;
    await press("Turn on Public URL");
    server.disable = async () => failure(STOP_FAILED);
    await turnOff();
    await pass(POLL_MS);
    expectShownOn();
    expect(shownText()).toContain(STOP_FAILED);
  });
});
