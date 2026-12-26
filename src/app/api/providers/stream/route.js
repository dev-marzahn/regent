import { onLive } from "@/lib/liveEvents";
import { refuseStream, takeStreamPlace, whenClientLeaves } from "@/lib/streamLimit";

export const dynamic = "force-dynamic";

// Server-sent "providers changed" signals for the dashboard. Lives under
// /api/providers so dashboardGuard's auth applies. Payload is a timestamp only;
// the client refetches /api/providers (which strips credentials).
const COALESCE_MS = 400;
const KEEPALIVE_MS = 25_000;

export async function GET(request) {
  const freePlace = takeStreamPlace("providers");
  if (!freePlace) return refuseStream();

  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      let timer = null;
      let closed = false;
      const write = (chunk) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      // Many DB writes can land at once (a test batch, a request burst):
      // send at most one signal per COALESCE_MS.
      const off = onLive("providers", () => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          write(`event: providers\ndata: ${Date.now()}\n\n`);
        }, COALESCE_MS);
      });
      const keepalive = setInterval(() => write(`: ping\n\n`), KEEPALIVE_MS);

      cleanup = () => {
        if (closed) return;
        closed = true;
        off();
        clearInterval(keepalive);
        clearTimeout(timer);
        freePlace();
        try {
          controller.close();
        } catch {}
      };
      whenClientLeaves(request.signal, cleanup);
      write(`retry: 3000\n\n`);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
