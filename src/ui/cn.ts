import { extendTailwindMerge } from "tailwind-merge";

type ClassValue = string | false | null | undefined | 0;

const TYPE_SLOTS = [
  "headline-large",
  "headline-small",
  "title-large",
  "title-medium",
  "body-large",
  "body-medium",
  "body-small",
  "label-large",
  "label-medium",
  "label-small",
  "code",
];

const mergeClasses = extendTailwindMerge({
  extend: { classGroups: { "font-size": [{ text: TYPE_SLOTS }] } },
});

export function cn(...classes: ClassValue[]): string {
  return mergeClasses(classes.filter(Boolean).join(" "));
}
