import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { getDeactivatedProviderIds } from "@/shared/utils/connectionStatus.js";
import { buildModelGroups, NO_AUTH_PROVIDER_IDS } from "@/shared/utils/selectableModels.js";

const PROVIDER_POOL = [
  "openai",
  "anthropic",
  "gemini",
  "openai-compatible-chat-1",
  "local-ollama-node",
  "deepseek",
];

describe("getDeactivatedProviderIds", () => {
  it("returns exactly the providers whose connections are all inactive, excluding active and absent providers", async () => {
    const providerPlan = fc.tuple(
      ...PROVIDER_POOL.map((provider) =>
        fc.oneof(
          fc.integer({ min: 1, max: 4 }).map((count) => ({
            provider,
            role: "all-inactive",
            flags: Array.from({ length: count }, () => false),
          })),
          fc
            .tuple(
              fc.constantFrom(true, undefined),
              fc.array(fc.constantFrom(true, false, undefined), { maxLength: 3 }),
            )
            .map(([activeFlag, extras]) => ({
              provider,
              role: "has-active",
              flags: [activeFlag, ...extras],
            })),
          fc.constant({ provider, role: "absent", flags: [] }),
        ),
      ),
    );

    const scenario = providerPlan.chain((plans) => {
      const entries = plans.flatMap((plan) =>
        plan.flags.map((isActive) => ({ provider: plan.provider, isActive })),
      );
      return fc
        .array(fc.integer(), { minLength: entries.length, maxLength: entries.length })
        .map((keys) => ({
          plans,
          connections: entries
            .map((entry, idx) => ({ entry, key: keys[idx] }))
            .sort((a, b) => a.key - b.key)
            .map(({ entry }) => entry),
        }));
    });

    await fc.assert(
      fc.property(scenario, ({ plans, connections }) => {
        const deactivated = getDeactivatedProviderIds(connections);
        const allInactive = plans.filter((p) => p.role === "all-inactive").map((p) => p.provider);
        const withActive = plans.filter((p) => p.role === "has-active").map((p) => p.provider);
        const absent = plans.filter((p) => p.role === "absent").map((p) => p.provider);

        expect(deactivated).toEqual(new Set(allInactive));
        for (const id of withActive) expect(deactivated.has(id)).toBe(false);
        for (const id of absent) expect(deactivated.has(id)).toBe(false);
      }),
    );
  });

  it("handles empty, null, and undefined connection lists safely", () => {
    expect(getDeactivatedProviderIds([]).size).toBe(0);
    expect(getDeactivatedProviderIds(null).size).toBe(0);
    expect(getDeactivatedProviderIds(undefined).size).toBe(0);
  });
});

describe("buildModelGroups deactivated provider hiding", () => {
  it("hides deactivated standard, compatible, and no-auth providers while keeping keyless nodes", () => {
    expect(NO_AUTH_PROVIDER_IDS.length).toBeGreaterThan(0);
    const pausedCompat = "openai-compatible-chat-paused";
    const keylessCompat = "openai-compatible-chat-local";
    const pausedNoAuth = NO_AUTH_PROVIDER_IDS[0];

    const groups = buildModelGroups({
      connections: [{ provider: "anthropic", isActive: true }],
      allConnections: [
        { provider: "anthropic", isActive: true },
        { provider: "openai", isActive: false },
        { provider: pausedCompat, isActive: false },
        { provider: pausedNoAuth, isActive: false },
      ],
      providerNodes: [
        { id: pausedCompat, name: "Paused Relay", prefix: "paused" },
        { id: keylessCompat, name: "Local Ollama", prefix: "ollama" },
      ],
      customModels: [
        { providerAlias: pausedCompat, id: "m-paused" },
        { providerAlias: keylessCompat, id: "llama3" },
      ],
    });

    expect(groups.anthropic).toBeDefined();
    expect(groups[keylessCompat]).toBeDefined();
    expect(groups.openai).toBeUndefined();
    expect(groups[pausedCompat]).toBeUndefined();
    expect(groups[pausedNoAuth]).toBeUndefined();
  });
});
