import { vi } from "vite-plus/test";
import { __test__ as requestTraces } from "@/lib/requestTrace.js";

export const usageDbWithoutStorage = () => ({
  appendRequestLog: async () => {},
  saveRequestDetail: async () => {},
  saveRequestUsage: async () => {},
  trackPendingRequest: () => {},
});

async function databaseOpened() {
  await global._dbAdapter?.initPromise;
}

export async function settleRequestBackgroundWork() {
  requestTraces.reset();
  await vi.dynamicImportSettled();
  await databaseOpened();
  await vi.dynamicImportSettled();
}
