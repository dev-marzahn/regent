import { NextResponse } from "next/server";
import { getCombos, getProviderNodes, getSettings } from "@/lib/db/index.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { getStepReadiness } from "@/sse/services/stepReadiness.js";

export const dynamic = "force-dynamic";

function modelsAskedBy(combos, comboStrategies) {
  const steps = combos.flatMap(({ models }) => models ?? []);
  const judgesAndRouters = Object.values(comboStrategies ?? {})
    .flatMap((settings) => [settings?.judgeModel, settings?.routerModel])
    .filter((model) => typeof model === "string")
    .map((model) => model.trim())
    .filter(Boolean);
  return [...new Set([...steps, ...judgesAndRouters])];
}

function promptsAt(provider, node) {
  if (node) return node.encryptionPublicKey ? "encrypted" : "readable";
  return AI_PROVIDERS[provider] && "readable";
}

export async function GET() {
  try {
    const [combos, nodes, { comboStrategies }] = await Promise.all([
      getCombos(),
      getProviderNodes(),
      getSettings(),
    ]);
    const entries = await Promise.all(
      modelsAskedBy(combos, comboStrategies).map(async (model) => {
        const readiness = await getStepReadiness(model);
        const node = nodes.find(({ id }) => id === readiness.provider);
        const prompts = promptsAt(readiness.provider, node);
        return [model, { ...readiness, endpointName: node?.name, prompts }];
      }),
    );
    return NextResponse.json({ steps: Object.fromEntries(entries) });
  } catch (error) {
    console.log("Error reading combo readiness:", error);
    return NextResponse.json({ error: "Failed to read readiness" }, { status: 500 });
  }
}
