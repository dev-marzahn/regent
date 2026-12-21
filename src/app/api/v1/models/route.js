import { getKeyAccessContext, filterModelsListForKey } from "@/sse/services/keyAccess.js";
import { buildModelsList, INTERNAL_MODELS_FETCH_HEADER, LLM_KIND } from "./modelsList.js";

export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    },
  });
}

export async function GET(request) {
  try {
    const skipDynamicFetch = request?.headers?.get(INTERNAL_MODELS_FETCH_HEADER) === "1";
    const keyAccess = await getKeyAccessContext(request);
    if (keyAccess?.denied) return keyAccess.denied;
    const data = await filterModelsListForKey(
      keyAccess,
      await buildModelsList([LLM_KIND], { skipDynamicFetch }),
    );
    return Response.json(
      { object: "list", data },
      {
        headers: { "Access-Control-Allow-Origin": "*" },
      },
    );
  } catch (error) {
    console.log("Error fetching models:", error);
    return Response.json(
      { error: { message: error.message, type: "server_error" } },
      { status: 500 },
    );
  }
}
