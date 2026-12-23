// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import AutoPingScheduleModal from "@/app/(dashboard)/dashboard/providers/[id]/AutoPingScheduleModal";

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const slots = { anchor: "07:30", timezone, windowHours: 5, slotsPerDay: 2 };
const SAVED = {
  Off: { reactive: false, schedule: { enabled: false } },
  "On reset": { reactive: true, schedule: { enabled: false } },
  Schedule: { reactive: false, schedule: { enabled: true, ...slots } },
};

let root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const chosenMode = () =>
  document.querySelector('[role=radiogroup][aria-label="Auto-ping mode"] [aria-checked=true]');

async function openOn(saved) {
  const onSave = vi.fn();
  const connection = { id: "demo", provider: "claude" };
  const props = { isOpen: true, onClose: () => {}, onSave, connection, ...saved };
  await act(async () => root.render(h(AutoPingScheduleModal, props)));
  return onSave;
}

const pressRight = () =>
  act(async () =>
    chosenMode().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );

const save = () =>
  act(async () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Save")).click(),
  );

it.each([
  ["Off", "On reset"],
  ["On reset", "Schedule"],
  ["Schedule", "Off"],
])("opens on the saved mode %s, and the right arrow then Save stores %s", async (from, to) => {
  const kept = { ...SAVED[from], schedule: { ...SAVED[from].schedule, ...slots } };
  const onSave = await openOn(kept);
  expect(chosenMode().textContent).toBe(from);

  await pressRight();
  expect(chosenMode().textContent).toBe(to);
  expect(document.activeElement).toBe(chosenMode());

  await save();
  expect(onSave.mock.calls).toEqual([[SAVED[to]]]);
});
