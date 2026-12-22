import { useLayoutEffect, type RefObject } from "react";
import { prefersReducedMotion } from "./live/motion";

const PART = "[data-overlay-part]";
const MOVING = ["opacity", "scale", "translate", "transform", "height"] as const;

type Pose = Record<(typeof MOVING)[number], string>;
type OverlayIdentity = string | RefObject<HTMLElement | null>;

const closingCopies = new Map<OverlayIdentity, HTMLElement>();

const partsOf = (root: HTMLElement) => [root, ...root.querySelectorAll<HTMLElement>(PART)];
const motionsOf = (part: HTMLElement) => part.getAnimations?.() ?? [];

const readPoses = (root: HTMLElement) =>
  partsOf(root).map((part): Pose => {
    const { opacity, scale, translate, transform, height } = getComputedStyle(part);
    return { opacity, scale, translate, transform, height };
  });

function startMotionFrom({ effect }: Animation, pose: Pose) {
  if (!(effect instanceof KeyframeEffect)) return;
  const frames = effect.getKeyframes();
  const moved = MOVING.filter((property) => frames.some((frame) => property in frame));
  const start = Object.fromEntries(moved.map((property) => [property, pose[property]]));
  effect.setKeyframes([{ ...frames[0], ...start }, ...frames.slice(1)]);
}

function startFrom(root: HTMLElement, poses: Pose[]) {
  for (const [index, part] of partsOf(root).entries()) {
    const pose = poses[index];
    if (pose) motionsOf(part).forEach((motion) => startMotionFrom(motion, pose));
  }
}

function retire(root: HTMLElement) {
  root.inert = true;
  root.dataset.closing = "";
  for (const el of root.querySelectorAll("[id]:not(svg *)")) el.removeAttribute("id");
  for (const el of root.querySelectorAll("[aria-modal]")) el.removeAttribute("aria-modal");
}

function removeCopy(copy: HTMLElement, identity: OverlayIdentity) {
  copy.remove();
  if (closingCopies.get(identity) === copy) closingCopies.delete(identity);
}

function takeOverClosingCopy(root: HTMLElement, identity: OverlayIdentity) {
  const copy = closingCopies.get(identity);
  if (!copy) return;
  const poses = readPoses(copy);
  removeCopy(copy, identity);
  startFrom(root, poses);
}

export function useClosingMotion(
  rootRef: RefObject<HTMLElement | null>,
  identity: OverlayIdentity,
) {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    takeOverClosingCopy(root, identity);
    return () => {
      if (prefersReducedMotion()) return;
      const poses = readPoses(root);
      const scrolled = [root, ...root.querySelectorAll("*")]
        .filter((el) => el.scrollTop || el.scrollLeft)
        .map((el) => ({ el, left: el.scrollLeft, top: el.scrollTop }));
      const place = document.createComment("");
      root.before(place);
      queueMicrotask(() => {
        if (root.isConnected || !place.isConnected) return place.remove();
        retire(root);
        closingCopies.set(identity, root);
        place.replaceWith(root);
        startFrom(root, poses);
        for (const { el, left, top } of scrolled) el.scrollTo({ left, top, behavior: "instant" });
        const motions = partsOf(root).flatMap(motionsOf);
        void Promise.allSettled(motions.map((motion) => motion.finished)).then(() =>
          removeCopy(root, identity),
        );
      });
    };
  }, [rootRef, identity]);
}
