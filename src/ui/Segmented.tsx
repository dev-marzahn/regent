"use client";

import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { HitArea } from "./HitArea";
import { cn } from "./cn";
import { isRightToLeft } from "./direction";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

function placeTab(track: HTMLElement, selected: HTMLElement) {
  if (!selected.offsetWidth) return;
  const { offsetLeft, offsetWidth } = selected;
  const start = isRightToLeft(track) ? track.clientWidth - offsetLeft - offsetWidth : offsetLeft;
  track.style.setProperty("--tab-start", `${start}px`);
  track.style.setProperty("--tab-width", `${offsetWidth}px`);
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

function segmentAfterKey(key: string, index: number, count: number, mirrored: boolean) {
  switch (key) {
    case "ArrowDown":
    case mirrored ? "ArrowLeft" : "ArrowRight":
      return (index + 1) % count;
    case "ArrowUp":
    case mirrored ? "ArrowRight" : "ArrowLeft":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
  }
}

export function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
  disabled,
  className,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: SegmentedOption<T>[];
  disabled?: boolean;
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

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const mirrored = isRightToLeft(event.currentTarget);
    const next = segmentAfterKey(event.key, index, options.length, mirrored);
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    onChange(options[next].value);
    trackRef.current
      ?.querySelectorAll<HTMLElement>('[role="radio"]')
      [next].focus({ preventScroll: true });
  };

  const tabStop = options.some((o) => o.value === value) ? value : options[0]?.value;

  return (
    <div className={cn("ui-segmented text-label-large", className)}>
      <div ref={scrollerRef} className="ui-segment-scroller">
        <div
          ref={trackRef}
          role="radiogroup"
          aria-label={label}
          aria-disabled={disabled || undefined}
          className="ui-segment-track"
        >
          <span aria-hidden className="ui-segment-tab">
            <span key={value} className="ui-segment-notch" />
          </span>
          {options.map((o, index) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={value === o.value}
              aria-label={o.label}
              tabIndex={o.value === tabStop ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange(o.value)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className="ui-segment ui-control ui-press-shape"
            >
              <HitArea />
              {o.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
