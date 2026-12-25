import { NextRequest, NextResponse } from "next/server";
import { accessRefusal, maySendLargeBody } from "@/dashboardGuard";

const ANY_ORIGIN = "http://localhost";

function withRelativeLocation(refusal) {
  const location = refusal.headers.get("location");
  if (location) {
    const { pathname, search } = new URL(location);
    refusal.headers.set("location", pathname + search);
  }
  return refusal;
}

async function refusalBeforeBody({ method, url, headers }) {
  if (!URL.canParse(url, ANY_ORIGIN)) return new NextResponse("Bad Request", { status: 400 });
  const request = new NextRequest(new URL(url, ANY_ORIGIN), {
    method,
    headers: new Headers(headers),
  });
  const refusal = await accessRefusal(request);
  if (refusal) return withRelativeLocation(refusal);
  if (await maySendLargeBody(request)) return null;
  return NextResponse.json(
    { error: "Request body too large without an API key or sign-in" },
    { status: 413 },
  );
}

export function installRefusalBeforeBody() {
  globalThis[Symbol.for("regent.refusalBeforeBody")] = refusalBeforeBody;
}
