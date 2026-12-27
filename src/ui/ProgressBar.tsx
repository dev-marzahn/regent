"use client";

import { useEffect, useId, useState, useSyncExternalStore, type CSSProperties } from "react";
import { onLocaleChange, translate } from "@/i18n/runtime";
import { cn } from "./cn";
import { readMotionMs } from "./live/motion";

const TONES = {
  success: { severity: 0, ink: "text-success-text" },
  warning: { severity: 1, ink: "text-warning-text" },
  danger: { severity: 2, ink: "text-danger-text" },
} as const;

type Tone = keyof typeof TONES;

interface ProgressBarProps {
  label: string;
  spokenSubject?: string;
  ratio: number;
  tone: Tone;
  word: string;
  value?: string;
}

const DECIMALS_FREE_OF_FLOAT_ERROR = 9;

const percentOf = (ratio: number) => Number((ratio * 100).toFixed(DECIMALS_FREE_OF_FLOAT_ERROR));

function percentText(ratio: number) {
  const percent = percentOf(ratio);
  if (ratio > 1) return `${Math.max(101, Math.ceil(percent))}%`;
  if (ratio === 1) return "100%";
  if (ratio > 0 && percent < 1) return "Under 1%";
  return `${Math.min(99, Math.floor(percent))}%`;
}

function extentOf(ratio: number) {
  if (ratio === 0) return "empty";
  return ratio < 1 ? "part" : "full";
}

function useSpokenValue(value: string, word: string) {
  return useSyncExternalStore(
    onLocaleChange,
    () => `${translate(value)}, ${translate(word)}`,
    () => `${value}, ${word}`,
  );
}

type Announcement = Pick<ProgressBarProps, "spokenSubject" | "label" | "word">;

function useWorseToneAnnouncement({ spokenSubject, label, tone, word }: ProgressBarProps) {
  const [lastTone, setLastTone] = useState(tone);
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  if (tone !== lastTone) {
    const worsened = TONES[tone].severity > TONES[lastTone].severity;
    setLastTone(tone);
    setAnnouncement(worsened ? { spokenSubject, label, word } : null);
  }
  useEffect(() => {
    if (!announcement) return;
    const timer = setTimeout(
      () => setAnnouncement(null),
      readMotionMs("--motion-snackbar-timeout"),
    );
    return () => clearTimeout(timer);
  }, [announcement]);
  return announcement;
}

export function ProgressBar(props: ProgressBarProps) {
  const { label, spokenSubject, ratio, tone, word, value = percentText(ratio) } = props;
  const labelId = useId();
  const subjectId = useId();
  const spokenValue = useSpokenValue(value, word);
  const announcement = useWorseToneAnnouncement(props);
  const percent = Math.min(100, percentOf(ratio));
  const share: CSSProperties & Record<"--share", string> = { "--share": `${percent}%` };
  return (
    <div className={cn("ui-progress status-fade", TONES[tone].ink)}>
      <div aria-hidden="true" className="ui-progress-words text-label-medium">
        <span id={labelId} className="text-text">
          {label}
        </span>
        <span className="tabular-nums">
          <bdi>{value}</bdi> · <bdi>{word}</bdi>
        </span>
      </div>
      {spokenSubject && <span id={subjectId} hidden>{`${spokenSubject},`}</span>}
      <div
        role="progressbar"
        aria-labelledby={spokenSubject ? `${subjectId} ${labelId}` : labelId}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={spokenValue}
        data-extent={extentOf(ratio)}
        className="ui-progress-bar"
        style={share}
      >
        <span className="ui-progress-fill" />
        <span className="ui-progress-track" />
      </div>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement && (
          <>
            {announcement.spokenSubject && `${announcement.spokenSubject}, `}
            {announcement.label}, {announcement.word}
          </>
        )}
      </span>
    </div>
  );
}
