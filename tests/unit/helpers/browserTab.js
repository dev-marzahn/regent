import { act } from "react";
import { vi } from "vite-plus/test";

export const SAFARI_SKIPS = "button:not([tabindex]),a[href]:not([tabindex])";

const dueTimers = () =>
  vi.isFakeTimers()
    ? vi.advanceTimersByTimeAsync(0)
    : new Promise((resolve) => setTimeout(resolve));

function moveOn(shiftKey, skips) {
  const stops = [...document.querySelectorAll("*")].filter(
    (el) =>
      el.tabIndex >= 0 && !el.disabled && !el.closest("[inert]") && !(skips && el.matches(skips)),
  );
  const side = shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  const ahead = stops.filter((el) => document.activeElement.compareDocumentPosition(el) & side);
  const next = shiftKey ? ahead.at(-1) : ahead[0];
  if (next) next.focus();
  else document.activeElement.blur();
}

export async function pressTab({ shiftKey = false, skips, browserMoves = true } = {}) {
  const tab = { key: "Tab", bubbles: true, cancelable: true, shiftKey };
  const down = new KeyboardEvent("keydown", tab);
  await act(async () => {
    document.activeElement.dispatchEvent(down);
    await dueTimers();
    if (browserMoves && !down.defaultPrevented) moveOn(shiftKey, skips);
    document.activeElement.dispatchEvent(new KeyboardEvent("keyup", tab));
  });
}
