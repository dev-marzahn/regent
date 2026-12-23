// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import CallbackPage from "@/app/callback/page.js";

let query;
vi.mock("next/navigation", () => ({ useSearchParams: () => query }));

let host;
let root;
let opener;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "close").mockImplementation(() => {});
  opener = { postMessage: vi.fn() };
  vi.spyOn(window, "opener", "get").mockReturnValue(opener);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const openWith = async (search) => {
  query = new URLSearchParams(search);
  await act(async () => root.render(createElement(CallbackPage)));
};
const pass = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));

it("hands the code to the two windows it trusts, says so and closes", async () => {
  await openWith("code=demo-code&state=demo-state");
  await pass(1);
  expect(host.textContent).toContain("Authorization Successful!");
  expect(opener.postMessage.mock.calls.map(([, origin]) => origin)).toEqual([
    window.location.origin,
    "http://localhost:1455",
  ]);
  expect(opener.postMessage.mock.calls[0][0].data).toMatchObject({
    code: "demo-code",
    state: "demo-state",
  });
  expect(window.close).not.toHaveBeenCalled();

  await pass(2000);
  expect(window.close).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("You can close this tab now.");
});

it("asks to copy the address when it carries no code, and stays open", async () => {
  await openWith("");
  await pass(2000);
  expect(host.textContent).toContain("Copy This URL");
  expect(window.close).not.toHaveBeenCalled();
});
