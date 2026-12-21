import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";

const GLOBAL_KEYS = [
  "window",
  "self",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "IS_REACT_ACT_ENVIRONMENT",
];

export function mountHappyDom({ url = "http://localhost:20137/dashboard" } = {}) {
  const saved = new Map(
    GLOBAL_KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const win = new Window({ url });
  for (const key of GLOBAL_KEYS) {
    if (key !== "IS_REACT_ACT_ENVIRONMENT") {
      globalThis[key] = win[key];
    }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const container = document.createElement("div");
  document.body.appendChild(container);
  let root = createRoot(container);

  return {
    win,
    container,
    get root() {
      return root;
    },
    async remount() {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
    },
    async cleanup() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      win.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) {
          Object.defineProperty(globalThis, key, descriptor);
        } else {
          delete globalThis[key];
        }
      }
    },
  };
}
