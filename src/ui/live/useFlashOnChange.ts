import { useState } from "react";
import { prefersReducedMotion } from "./motion";

export function useFlashOnChange(value: unknown, flashOnMount = false): number {
  const [state, setState] = useState(() => ({
    prev: value,
    count: flashOnMount && !prefersReducedMotion() ? 1 : 0,
  }));
  if (!Object.is(state.prev, value)) {
    setState({ prev: value, count: prefersReducedMotion() ? 0 : state.count + 1 });
  }
  return state.count;
}
