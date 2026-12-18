import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import {
  mergeCoworkConfig,
  removeCoworkConfig,
} from "../../src/app/api/cli-tools/cowork-settings/coworkConfig.js";

const securityRelax = { isLocalDevMcpEnabled: true, coworkEgressAllowedHosts: ["*"] };
const ours = {
  ...securityRelax,
  inferenceProvider: "gateway",
  inferenceGatewayBaseUrl: "http://localhost:20128/v1",
  inferenceGatewayApiKey: "sk-r",
  inferenceModels: [{ name: "m" }],
  managedMcpServers: [{ name: "exa" }],
};
const managedKeys = new Set(Object.keys(ours));
const userConfigArb = fc.dictionary(
  fc.string({ minLength: 1, maxLength: 16 }).filter((k) => !managedKeys.has(k) && k !== "__proto__"),
  fc.oneof(fc.string({ maxLength: 20 }), fc.integer(), fc.boolean()),
  { maxKeys: 6 },
);

describe("Cowork config", () => {
  it("apply then reset restores any user config without managed keys", () => {
    fc.assert(
      fc.property(userConfigArb, (userCfg) => {
        const applied = mergeCoworkConfig(userCfg, ours);
        for (const [k, v] of Object.entries(userCfg)) {
          expect(applied[k]).toEqual(v);
        }
        expect(removeCoworkConfig(applied, { provider: "gateway", securityRelax })).toEqual(
          userCfg,
        );
      }),
    );
  });

  it("apply drops managedMcpServers when omitted from incoming config", () => {
    const merged = mergeCoworkConfig(
      { userSetting: 1, managedMcpServers: [{ name: "old" }] },
      { ...ours, managedMcpServers: undefined },
    );
    expect(merged.userSetting).toBe(1);
    expect(merged.managedMcpServers).toBeUndefined();
  });

  it("reset keeps relax keys the user changed and another provider's gateway", () => {
    const cfg = {
      inferenceProvider: "other",
      inferenceGatewayBaseUrl: "https://corp",
      isLocalDevMcpEnabled: false,
    };
    expect(removeCoworkConfig(cfg, { provider: "gateway", securityRelax })).toEqual(cfg);
  });
});
