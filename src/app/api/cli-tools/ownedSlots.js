import { getDataDir } from "@/lib/dataDir.js";
import ownedSlots from "../../../../cli/src/cli/utils/ownedSlots.js";
import { readServerIdentity } from "./ownedValues.js";

export const { removeSlot } = ownedSlots;

export const recogniseSetup = async (setup, request) =>
  ownedSlots.recogniseSetup(setup, await readServerIdentity(request));

export const trackSlots = (options) =>
  ownedSlots.trackSlots({ dataDir: getDataDir(), ...options });
