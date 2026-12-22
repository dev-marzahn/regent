import { NextResponse } from "next/server";

export function errorResponse(error, fallbackMessage) {
  return error.status
    ? NextResponse.json({ error: error.message }, { status: error.status })
    : NextResponse.json({ error: fallbackMessage }, { status: 500 });
}
