import { Component } from "react";
import { isRightToLeft } from "./direction";
import { captureScroll, stripIdentity } from "./leavingSurface";
import { prefersReducedMotion, readMotionMs } from "./live/motion";

type Spring = "spatial-default" | "spatial-fast" | "effects-default" | "effects-fast";
type PlayChange = () => void;

export const spring = (name: Spring): KeyframeAnimationOptions => ({
  duration: readMotionMs(`--motion-${name}-duration`),
  easing: getComputedStyle(document.documentElement).getPropertyValue(`--motion-${name}-easing`),
});

export function slide(el: HTMLElement, from: string, to: string, name: Spring) {
  return el.animate({ translate: [from, to] }, spring(name));
}

export const changeHeight = (el: HTMLElement, from: number, to: number) =>
  el.animate({ height: [`${from}px`, `${to}px`] }, spring("spatial-default"));

export function fadeIn(el: HTMLElement, name: Spring, from = "0") {
  el.animate({ opacity: from, offset: 0 }, spring(name));
}

export function leave(el: HTMLElement, opacity: string, name: Spring, surface = el) {
  const fade = el.animate({ opacity: [opacity, "0"] }, { ...spring(name), fill: "forwards" });
  const remove = () => surface.remove();
  void fade.finished.then(remove, remove);
}

export function fadeInAfterLeaving(el: HTMLElement) {
  el.animate(
    { opacity: [0, 1] },
    {
      ...spring("effects-default"),
      delay: readMotionMs("--motion-effects-fast-duration"),
      fill: "backwards",
    },
  );
}

export function captureLeaving(el: HTMLElement) {
  const { left, right, top, width, height } = el.getBoundingClientRect();
  const start = isRightToLeft(el) ? document.documentElement.clientWidth - right : left;
  const { opacity, zIndex } = getComputedStyle(el);
  const parent = el.parentElement;
  const copy = el.cloneNode(true) as HTMLElement;
  stripIdentity(copy);
  const restoreScroll = captureScroll(el, copy);

  return (travelTo?: string) => {
    const frame = document.createElement("div");
    frame.className = "ui-leaving pointer-events-none fixed overflow-hidden";
    frame.inert = true;
    Object.assign(frame.style, {
      insetInlineStart: `${start}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
      zIndex,
    });
    frame.append(copy);
    parent?.append(frame);
    restoreScroll();
    if (travelTo) slide(copy, "0 0", travelTo, "spatial-default");
    leave(copy, opacity, "effects-fast", frame);
  };
}

export const isShown = (el: HTMLElement) => el.getClientRects().length > 0;

export const supportsMotion = () => "animate" in Element.prototype;

export const canMove = () => !prefersReducedMotion() && supportsMotion();

type Watched = Record<string, unknown>;
type BeforeChangeProps<T extends Watched> = {
  of: T;
  capture: (previous: T, current: T) => PlayChange | null;
};

const differs = <T extends Watched>(a: T, b: T) => Object.keys(b).some((key) => a[key] !== b[key]);

export class BeforeChange<T extends Watched> extends Component<BeforeChangeProps<T>> {
  getSnapshotBeforeUpdate({ of: previous }: BeforeChangeProps<T>) {
    const { of: current, capture } = this.props;
    return differs(previous, current) && canMove() ? capture(previous, current) : null;
  }

  componentDidUpdate(_props: BeforeChangeProps<T>, _state: unknown, play: PlayChange | null) {
    play?.();
  }

  render() {
    return null;
  }
}
