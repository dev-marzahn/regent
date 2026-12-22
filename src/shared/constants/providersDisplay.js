// UI display config — all providers derive from registry.display.
import REGISTRY from "open-sse/providers/registry/index.js";

const RISK_NOTICE = "Using your account here, outside this provider's own apps, can get it restricted or banned. Use an account you can afford to lose.";

const resolveRiskNotice = (display) =>
  display.riskNotice === "RISK_NOTICE" ? { ...display, riskNotice: RISK_NOTICE } : display;

export const PROVIDER_DISPLAY = Object.fromEntries(
  REGISTRY.filter((r) => r.display).map((r) => [r.id, resolveRiskNotice(r.display)]),
);
