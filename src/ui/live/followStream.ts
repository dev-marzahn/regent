const RETRY_REFUSED_MS = 5_000;

export function followStream(
  url: string,
  subscribe: (stream: EventSource) => void,
  onDown?: () => void,
): () => void {
  let stream: EventSource;
  let retry: ReturnType<typeof setTimeout>;
  const open = () => {
    stream = new EventSource(url);
    subscribe(stream);
    stream.onerror = () => {
      if (stream.readyState === EventSource.CLOSED) retry = setTimeout(open, RETRY_REFUSED_MS);
      onDown?.();
    };
  };
  open();
  return () => {
    stream.close();
    clearTimeout(retry);
  };
}
