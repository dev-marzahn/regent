import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";

const WINDOW_GLOBAL_KEYS = [
  "window",
  "self",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "ResizeObserver",
  "navigator",
  "matchMedia",
  "getComputedStyle",
];

const BOUND_WINDOW_METHODS = new Set(["matchMedia", "getComputedStyle"]);

const GLOBAL_KEYS = [...WINDOW_GLOBAL_KEYS, "IS_REACT_ACT_ENVIRONMENT"];

function defineGlobal(key, value) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value,
  });
}

export function mountHappyDom({ url = "http://localhost:20137/dashboard" } = {}) {
  const saved = new Map(
    GLOBAL_KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const win = new Window({ url });
  for (const key of WINDOW_GLOBAL_KEYS) {
    const value = BOUND_WINDOW_METHODS.has(key) ? win[key].bind(win) : win[key];
    defineGlobal(key, value);
  }
  defineGlobal("IS_REACT_ACT_ENVIRONMENT", true);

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
      try {
        await act(async () => {
          root.unmount();
        });
        container.remove();
      } finally {
        try {
          win.close();
        } finally {
          for (const [key, descriptor] of saved) {
            if (descriptor) {
              Object.defineProperty(globalThis, key, descriptor);
            } else {
              delete globalThis[key];
            }
          }
        }
      }
    },
  };
}
