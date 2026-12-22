import { Button, EmptyState } from "@/ui";

export function LoadFailed({
  title,
  loading,
  onRetry,
  className,
}: {
  title: string;
  loading: boolean;
  onRetry: () => void;
  className?: string;
}) {
  return (
    <EmptyState
      variant="failed"
      title={title}
      className={className}
      action={
        <Button variant="tonal" icon="refresh" loading={loading} onClick={onRetry}>
          Retry
        </Button>
      }
    >
      The server didn&rsquo;t answer.
    </EmptyState>
  );
}
