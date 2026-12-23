import { cn } from "./cn";

const ALONG_READING_DIRECTION = new Set([
  "arrow_forward",
  "arrow_back",
  "arrow_right",
  "chevron_left",
  "chevron_right",
  "subdirectory_arrow_right",
]);

/** Material Symbols Outlined glyph. `size` is the font size in px. */
export function Icon({
  name,
  size = 18,
  filled,
  className,
}: {
  name: string;
  size?: number;
  filled?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "material-symbols-outlined shrink-0 leading-none",
        filled && "fill-1",
        ALONG_READING_DIRECTION.has(name) && "rtl:-scale-x-100",
        className,
      )}
      style={{ fontSize: size }}
    >
      {name}
    </span>
  );
}
