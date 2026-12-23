import { cn } from "@/ui/cn";

export function InlineGap({ className }: { className?: string }) {
  return <span className={cn("inline-block w-2", className)}> </span>;
}
