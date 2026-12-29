"use client";

import { Fragment, useSyncExternalStore, type ReactNode } from "react";
import { onLocaleChange, translate } from "@/i18n/runtime";

type Values = Record<string, string | number>;
type Marks = Record<string, (text: string) => ReactNode>;

const VALUE_OR_ONE_MANY = /\{(\w+)(?:\|([^|}]*)\|([^|}]*))?\}/g;
const MARKED_PARTS = /(<\w+>.*?<\/\w+>)/;
const MARKED_PART = /^<(\w+)>(.*)<\/\1>$/;

function fill(text: string, values: Values) {
  return text.replace(VALUE_OR_ONE_MANY, (placeholder, name: string, one?: string, many = "") => {
    if (!Object.hasOwn(values, name)) return placeholder;
    const value = String(values[name]);
    if (one === undefined) return value;
    return value === "1" ? one : many;
  });
}

export function Sentence({
  text,
  values = {},
  marks,
}: {
  text: string;
  values?: Values;
  marks: Marks;
}) {
  const sentence: string = useSyncExternalStore(
    onLocaleChange,
    () => translate(text),
    () => text,
  );
  return (
    <span data-i18n-skip>
      {sentence.split(MARKED_PARTS).map((part, index) => {
        const [, mark, marked] = MARKED_PART.exec(part) ?? [];
        const filled = fill(marked ?? part, values);
        return <Fragment key={index}>{marks[mark]?.(filled) ?? filled}</Fragment>;
      })}
    </span>
  );
}
