import { useState } from "react";
import { prefersReducedMotion } from "./motion";

export type Flash = { prev: unknown; count: number };

export function useFlashOnChange(
  value: unknown,
  flashOnMount = false,
  beforeRemount?: Flash,
): Flash {
  const [state, setState] = useState<Flash>(
    () => beforeRemount ?? { prev: value, count: flashOnMount && !prefersReducedMotion() ? 1 : 0 },
  );
  if (!Object.is(state.prev, value)) {
    setState({ prev: value, count: prefersReducedMotion() ? 0 : state.count + 1 });
  }
  return state;
}
