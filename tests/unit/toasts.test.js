// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useNotificationStore } from "@/store/notificationStore";
import { Toasts } from "@/ui/frame/Toasts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TIMEOUT = "--motion-snackbar-timeout";
const notify = (kind, ...words) =>
  act(async () => useNotificationStore.getState()[kind](...words));
const pass = (ms) => act(async () => vi.advanceTimersByTime(ms));
const messages = () =>
  [...document.querySelectorAll(".snackbar p:last-child")].map((el) => el.textContent);
const dismissButton = () => document.querySelector("[aria-label=Dismiss]");

let root;

beforeEach(async () => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty(TIMEOUT, "4000ms");
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(React.createElement(Toasts)));
});

afterEach(async () => {
  await pass(60_000);
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  document.documentElement.style.removeProperty(TIMEOUT);
  vi.useRealTimers();
});

describe("toasts", () => {
  it("leave after the timeout, an error after twice that", async () => {
    await notify("success", "Saved");
    await notify("error", "Not saved");
    await pass(3999);
    expect(messages()).toEqual(["Saved", "Not saved"]);
    await pass(1);
    expect(messages()).toEqual(["Not saved"]);
    await pass(4000);
    expect(messages()).toEqual([]);
  });

  it("show three at most, and a later one's time starts when it appears", async () => {
    for (const message of ["One", "Two", "Three", "Four"]) await notify("info", message);
    expect(messages()).toEqual(["One", "Two", "Three"]);
    await pass(4000);
    expect(messages()).toEqual(["Four"]);
    await pass(3999);
    expect(messages()).toEqual(["Four"]);
    await pass(1);
    expect(messages()).toEqual([]);
  });

  it("are read out in a polite live region with the kind first, and never take focus", async () => {
    const region = document.querySelector("[aria-live=polite]");
    const focusedBefore = document.activeElement;
    await notify("error", "Upstream refused", "Test failed");
    await notify("warning", "Key expires soon");
    const spoken = [...region.querySelectorAll(".snackbar > div")].map((el) => el.textContent);
    expect(spoken).toEqual(["Error: Test failedUpstream refused", "Warning: Key expires soon"]);
    expect(document.activeElement).toBe(focusedBefore);
  });

  it("wait while focused, and Escape dismisses without reaching the page's own keys", async () => {
    const pageKeys = vi.fn();
    window.addEventListener("keydown", pageKeys);
    await notify("success", "Saved");
    const opener = document.body.appendChild(document.createElement("button"));
    opener.focus();
    await act(async () => dismissButton().focus());
    await pass(10_000);
    expect(messages()).toEqual(["Saved"]);
    await act(async () =>
      dismissButton().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    window.removeEventListener("keydown", pageKeys);
    expect(messages()).toEqual([]);
    expect(pageKeys).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  });
});
