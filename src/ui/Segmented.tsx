"use client";

import { useLayoutEffect, useRef } from "react";
import { cn } from "./cn";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

function placeTab(track: HTMLElement, selected: HTMLElement) {
  if (!selected.offsetWidth) return;
  track.style.setProperty("--tab-left", `${selected.offsetLeft}px`);
  track.style.setProperty("--tab-width", `${selected.offsetWidth}px`);
}

function distanceOutOfView(scroller: HTMLElement, track: HTMLElement, selected: HTMLElement) {
  const inset = selected.offsetTop;
  const start = track.offsetLeft + selected.offsetLeft - scroller.scrollLeft - inset;
  const end = start + selected.offsetWidth + 2 * inset - scroller.clientWidth;
  return Math.min(Math.max(0, end), start);
}

function slideFrom(track: HTMLElement, distance: number) {
  track.style.transition = "none";
  track.style.translate = `${distance}px`;
  track.getBoundingClientRect();
  track.style.transition = "";
  track.style.translate = "";
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  options: SegmentedOption<T>[];
  className?: string;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const placedValue = useRef(value);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const track = trackRef.current;
    const selected = track?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!scroller || !track || !selected) return;
    placeTab(track, selected);
    const distance = distanceOutOfView(scroller, track, selected);
    scroller.scrollLeft += distance;
    if (placedValue.current !== value) {
      placedValue.current = value;
      track.dataset.moved = "";
      if (distance) slideFrom(track, distance);
    }
    const observer = new ResizeObserver(() => placeTab(track, selected));
    observer.observe(track);
    track.querySelectorAll('[role="radio"]').forEach((segment) => observer.observe(segment));
    return () => observer.disconnect();
  }, [value]);

  return (
    <div ref={scrollerRef} className={cn("ui-segmented ui-label-large", className)}>
      <div ref={trackRef} role="radiogroup" className="ui-segment-track">
        <span aria-hidden className="ui-segment-tab">
          <span key={value} className="ui-segment-notch" />
        </span>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className="ui-segment ui-control ui-press-shape"
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
