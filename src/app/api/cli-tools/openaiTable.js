import { stringifyTOML } from "confbox";
import { DISPLAY_NAME, LEGACY_DISPLAY_NAME } from "@/shared/constants/brand.js";
import { removeConfigFile, writeConfigFile } from "./configFile.js";
import { trackEndpoint, wouldDisconnectRemove } from "./endpointSlots.js";

const MANAGED_HEADER = new RegExp(`^#.*managed by (?:${DISPLAY_NAME}|${LEGACY_DISPLAY_NAME})`, "m");
const paths = {
  address: ["openai", "base_url"],
  key: ["openai", "api_key"],
  model: ["openai", "model"],
};

const hasManagedHeader = (content) => MANAGED_HEADER.test(content);

export const trackOpenaiTable = ({ file, config }, request) =>
  trackEndpoint({ file, config, paths }, request);

export const isOpenaiTableConnected = async ({ file, config, content }, request) =>
  hasManagedHeader(content) || wouldDisconnectRemove({ file, config, paths }, request);

export async function disconnectOpenaiTable(toolId, { file, config, content }, request) {
  const removed = (await trackOpenaiTable({ file, config }, request)).removeOwned();
  if (removed.length === 0 && !hasManagedHeader(content)) return;
  if (Object.keys(config).length === 0) await removeConfigFile(toolId, file);
  else await writeConfigFile(toolId, file, stringifyTOML(config));
}
