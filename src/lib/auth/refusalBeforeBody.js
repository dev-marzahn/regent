import { NextRequest } from "next/server";
import { accessRefusal } from "@/dashboardGuard";

const ANY_ORIGIN = "http://localhost";

async function refusalBeforeBody({ method, url, headers }) {
  const refusal = await accessRefusal(
    new NextRequest(new URL(url, ANY_ORIGIN), { method, headers: new Headers(headers) }),
  );
  const location = refusal?.headers.get("location");
  if (location) {
    const { pathname, search } = new URL(location);
    refusal.headers.set("location", pathname + search);
  }
  return refusal;
}

export function installRefusalBeforeBody() {
  globalThis[Symbol.for("regent.refusalBeforeBody")] = refusalBeforeBody;
}
