interface ActivationEvent {
  currentTarget: EventTarget | null;
  preventDefault(): void;
  stopPropagation(): void;
}

interface KeyActivationEvent extends ActivationEvent {
  key: string;
}

const INERT_CONTROL = '[aria-busy="true"], [aria-disabled="true"]';
const ACTIVATION_KEYS = new Set(["Enter", " "]);

function isInertControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.matches(INERT_CONTROL);
}

export function guardActivation<E extends ActivationEvent>(
  onActivate?: (event: E) => void,
): (event: E) => void {
  return (event) => {
    if (isInertControl(event.currentTarget)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onActivate?.(event);
  };
}

export function guardKeyActivation<E extends KeyActivationEvent>(
  onKeyDown?: (event: E) => void,
): (event: E) => void {
  return (event) => {
    if (ACTIVATION_KEYS.has(event.key) && isInertControl(event.currentTarget)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onKeyDown?.(event);
  };
}
