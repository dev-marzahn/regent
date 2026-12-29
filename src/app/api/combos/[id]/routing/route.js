import { NextResponse } from "next/server";
import { patchComboRouting } from "@/lib/db/index.js";
import { resetComboRotation } from "open-sse/services/combo.js";
import {
  SMART_POLICIES,
  isRouterModel,
  isSmartThreshold,
} from "open-sse/services/systemoneRouter.js";

export const dynamic = "force-dynamic";

const STRATEGIES = ["fallback", "round-robin", "per-chat", "smart", "fusion"];
const isModel = (value) => typeof value === "string" && /^[^\r\n]{1,300}$/.test(value);

const IS_VALID = {
  fallbackStrategy: (value) => STRATEGIES.includes(value),
  stickAfterFallback: (value) => typeof value === "boolean",
  judgeModel: isModel,
  routerModel: isRouterModel,
  smartPolicy: (value) => SMART_POLICIES.includes(value),
  confidenceThreshold: isSmartThreshold,
};

function routingPatchError(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return "Send the routing settings to change as an object";
  }
  const invalid = Object.keys(patch).find(
    (key) => !Object.hasOwn(IS_VALID, key) || (patch[key] !== null && !IS_VALID[key](patch[key])),
  );
  return invalid === undefined ? null : `Invalid routing setting: ${invalid}`;
}

export async function PATCH(request, { params }) {
  const { id } = await params;
  const patch = await request.json().catch(() => null);
  const error = routingPatchError(patch);
  if (error) return NextResponse.json({ error }, { status: 400 });
  try {
    const saved = await patchComboRouting(id, patch);
    if (!saved) return NextResponse.json({ error: "Combo not found" }, { status: 404 });
    resetComboRotation(saved.name);
    return NextResponse.json(saved.routing);
  } catch (failure) {
    console.log("Error saving combo routing:", failure);
    return NextResponse.json({ error: "Failed to save the routing settings" }, { status: 500 });
  }
}
