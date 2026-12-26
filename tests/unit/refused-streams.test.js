// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ConsoleLog } from "@/app/(dashboard)/dashboard/console-log/ConsoleLog";
import { useProviders } from "@/app/(dashboard)/dashboard/providers/useProviders";
import { FrameSlotsProvider, useFrameSlots } from "@/ui/frame/slots";
import { createLimitedEventSource } from "./helpers/limitedEventSource.js";

const h = React.createElement;

let host;
let root;
let streams;
let accounts;

const TopBar = () => h("header", { ref: useFrameSlots().setCenter });
const ConsoleLogPage = () => h(FrameSlotsProvider, null, h(TopBar), h(ConsoleLog));

function ProvidersPage() {
  const { live, connections } = useProviders();
  return `${live ? "Live" : "Reconnecting"}: ${connections.map(({ id }) => id).join()}`;
}

const settle = (change = () => {}) =>
  act(async () => {
    change();
    await vi.advanceTimersByTimeAsync(0);
  });
const wait = (ms) => act(() => vi.advanceTimersByTimeAsync(ms));
const open = (page) => settle(() => root.render(h(page)));
const text = () => host.textContent;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const limited = createLimitedEventSource();
  streams = limited.streams;
  accounts = ["first"];
  vi.stubGlobal("EventSource", limited.LimitedEventSource);
  vi.stubGlobal("fetch", async () =>
    Response.json({ connections: accounts.map((id) => ({ id, provider: "openai" })) }),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each([
  ["Console Log", ConsoleLogPage, "/api/translator/console-logs/stream"],
  ["Providers", ProvidersPage, "/api/providers/stream"],
])("a %s page without a free stream", (_, page, url) => {
  it("goes live by itself once a place is free", async () => {
    await open(page);
    await settle(() => streams[0].refuse());
    await wait(5_000);
    await settle(() => streams[1].refuse());
    await wait(5_000);
    expect(streams.map((stream) => stream.url)).toEqual([url, url, url]);
    expect(text()).not.toContain("Live");

    await settle(() => streams[2].accept());
    expect(text()).toContain("Live");
    await wait(60_000);
    expect(streams).toHaveLength(3);
  });

  it("stops trying once the page is left", async () => {
    await open(page);
    await settle(() => streams[0].refuse());
    await settle(() => root.render(null));
    await wait(60_000);
    expect(streams).toHaveLength(1);
  });

  it("leaves a dropped stream to the browser, which reconnects it", async () => {
    await open(page);
    await settle(() => streams[0].accept());
    await settle(() => streams[0].drop());
    await wait(60_000);
    expect(streams).toHaveLength(1);
  });
});

describe("Console Log's connection", () => {
  it("says it is connecting until a page refused at first is live", async () => {
    await open(ConsoleLogPage);
    await settle(() => streams[0].refuse());
    expect(text()).toContain("Connecting…");
    await wait(5_000);
    expect(text()).toContain("Connecting…");
    await settle(() => streams[1].accept());
    expect(text()).not.toContain("Connecting…");
  });

  it("says it is reconnecting until a page refused after a drop is live again", async () => {
    await open(ConsoleLogPage);
    await settle(() => streams[0].accept());
    await settle(() => streams[0].drop());
    await settle(() => streams[0].refuse());
    expect(text()).toContain("Reconnecting…");
    await wait(5_000);
    expect(text()).toContain("Reconnecting…");
    await settle(() => streams[1].accept());
    expect(text()).not.toContain("Reconnecting…");
  });
});

describe("Providers after missed changes", () => {
  it("shows an account added while its stream was refused", async () => {
    await open(ProvidersPage);
    await settle(() => streams[0].refuse());
    accounts = ["first", "second"];
    await wait(5_000);
    expect(text()).toBe("Reconnecting: first");
    await settle(() => streams[1].accept());
    expect(text()).toBe("Live: first,second");
  });

  it("shows an account added while its stream was dropped", async () => {
    await open(ProvidersPage);
    await settle(() => streams[0].accept());
    await settle(() => streams[0].drop());
    accounts = ["first", "second"];
    await settle(() => streams[0].accept());
    expect(text()).toBe("Live: first,second");
  });
});
