import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { cn } from "./cn";
import { useFocusClearOfFades } from "./useFocusClearOfFades";

const SCROLL_ROUNDING = 1;
const FADE =
  "absolute inset-x-0 -z-1 h-(--space-24) from-surface to-transparent opacity-0 transition-opacity duration-(--motion-effects-fast-duration) ease-effects-fast data-shown:opacity-100 motion-reduce:transition-none";

export type DialogBodyProps = Pick<
  ComponentProps<"div">,
  "ref" | "role" | "aria-label" | "tabIndex"
>;

export function DialogBody({
  ref,
  aboveFooter,
  children,
  ...region
}: DialogBodyProps & { aboveFooter: boolean; children: ReactNode }) {
  const viewRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState<{ above: boolean; below: boolean }>();
  useImperativeHandle<HTMLDivElement | null, HTMLDivElement | null>(ref, () => viewRef.current, []);
  useFocusClearOfFades(viewRef, contentRef);

  const measure = (view: HTMLElement) =>
    setHidden({
      above: view.scrollTop > SCROLL_ROUNDING,
      below: view.scrollHeight - view.clientHeight - view.scrollTop > SCROLL_ROUNDING,
    });

  useLayoutEffect(() => {
    const view = viewRef.current;
    const content = contentRef.current;
    if (!view || !content) return;
    const sizes = new ResizeObserver(() => flushSync(() => measure(view)));
    sizes.observe(view);
    sizes.observe(content);
    return () => sizes.disconnect();
  }, []);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        {...region}
        ref={viewRef}
        data-dialog-body
        onScroll={(event) => measure(event.currentTarget)}
        className="isolate min-h-0 flex-1 scroll-py-[calc(var(--space-24)+var(--focus-width)+var(--focus-offset))] overflow-y-auto overscroll-contain px-6 pt-3"
      >
        <div ref={contentRef} data-sheet-part className={aboveFooter ? "pb-3" : "pb-6"}>
          {children}
        </div>
      </div>
      <div
        aria-hidden="true"
        data-dialog-fades
        className="pointer-events-none absolute inset-0 isolate"
      >
        {hidden && (
          <>
            <span
              data-edge="top"
              data-shown={hidden.above || undefined}
              className={cn(FADE, "top-0 bg-linear-to-b")}
            />
            {aboveFooter && (
              <span
                data-edge="bottom"
                data-shown={hidden.below || undefined}
                className={cn(FADE, "bottom-0 bg-linear-to-t")}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
