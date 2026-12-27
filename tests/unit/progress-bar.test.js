// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { initRuntimeI18n, reloadTranslations } from "@/i18n/runtime";
import { ProgressBar } from "@/ui/ProgressBar";
import { ReferenceThatSurvivesGarbageCollection } from "./helpers/heldReference.js";

const ANNOUNCEMENT_MS = 4000;
const GERMAN = { "Monthly budget": "Monatsbudget", "Near the limit": "Kurz vor dem Limit" };
const ON_TRACK = { ratio: 0.6, tone: "success", word: "On track" };
const NEAR_LIMIT = { ratio: 0.82, tone: "warning", word: "Near the limit" };
const AT_LIMIT = { ratio: 1, tone: "danger", word: "Limit reached" };
const OVER_LIMIT = { ratio: 1.24, tone: "danger", word: "Over the limit" };

let host;
let root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WeakRef", ReferenceThatSurvivesGarbageCollection);
  document.documentElement.style.setProperty("--motion-snackbar-timeout", `${ANNOUNCEMENT_MS}ms`);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.documentElement.removeAttribute("style");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const show = (props) =>
  act(async () => root.render(h(ProgressBar, { label: "Monthly budget", ...props })));
const bar = () => host.querySelector("[role=progressbar]");
const spoken = () => bar().getAttribute("aria-valuetext");
const announced = () => host.querySelector("[aria-live=polite]").textContent;

it.each([
  [0, "0%"],
  [1e-12, "Under 1%"],
  [0.0099, "Under 1%"],
  [0.01, "1%"],
  [0.29, "29%"],
  [4.35 / 15, "29%"],
  [0.299, "29%"],
  [0.999, "99%"],
  [1 - Number.EPSILON, "99%"],
  [1, "100%"],
  [1 + Number.EPSILON, "101%"],
  [1.004, "101%"],
  [1.1, "110%"],
  [1.101, "111%"],
])("reads a share of %d as %s", async (ratio, text) => {
  await show({ ...ON_TRACK, ratio });
  expect(spoken()).toBe(`${text}, On track`);
  expect(host.querySelector("[aria-hidden]").textContent).toBe(`Monthly budget${text} · On track`);
});

it("shows amounts in place of the percentage and still tells the share", async () => {
  await show({ ...NEAR_LIMIT, value: "€41 of €50" });
  expect(spoken()).toBe("€41 of €50, Near the limit");
  expect(bar().getAttribute("aria-valuenow")).toBe("82");
});

it("holds the spoken share at the end of its range past the limit", async () => {
  await show(OVER_LIMIT);
  expect(spoken()).toBe("124%, Over the limit");
  expect(bar().getAttribute("aria-valuenow")).toBe("100");
});

it("announces each move to a worse tone once and nothing else", async () => {
  await show(NEAR_LIMIT);
  expect(announced()).toBe("");

  await show(AT_LIMIT);
  expect(announced()).toBe("Monthly budget, Limit reached");
  await show(OVER_LIMIT);
  expect(announced()).toBe("Monthly budget, Limit reached");
  await act(async () => vi.advanceTimersByTime(ANNOUNCEMENT_MS));
  expect(announced()).toBe("");

  await show(ON_TRACK);
  expect(announced()).toBe("");
  await show({ ...ON_TRACK, ratio: 0.7 });
  expect(announced()).toBe("");
  await show(NEAR_LIMIT);
  expect(announced()).toBe("Monthly budget, Near the limit");
});

it("speaks the reader's language, also when it loads after the bar", async () => {
  vi.stubGlobal("fetch", async () => Response.json(GERMAN));
  await show(NEAR_LIMIT);
  document.cookie = "locale=de";
  await act(async () => initRuntimeI18n());
  expect(document.getElementById(bar().getAttribute("aria-labelledby")).textContent).toBe(
    "Monatsbudget",
  );
  expect(spoken()).toBe("82%, Kurz vor dem Limit");

  document.cookie = "locale=en";
  await act(async () => reloadTranslations());
  expect(spoken()).toBe("82%, Near the limit");
});
