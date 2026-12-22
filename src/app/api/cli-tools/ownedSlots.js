import { claimWritten, readOwned, readServerIdentity, recogniseConnection } from "./ownedValues.js";

const slotName = ({ path }) => path.join(".");
const valueAt = (config, path) => path.reduce((part, key) => part?.[key], config);
const slotValues = (config, slots) =>
  Object.fromEntries(slots.map((slot) => [slotName(slot), valueAt(config, slot.path)]));

export function removeSlot(config, path) {
  const parentPath = path.slice(0, -1);
  const parent = valueAt(config, parentPath);
  if (valueAt(parent, path.slice(-1)) === undefined) return;
  delete parent[path.at(-1)];
  if (parentPath.length > 0 && Object.keys(parent).length === 0) removeSlot(config, parentPath);
}

export async function recogniseSetup({ address, key }, request) {
  const identity = await readServerIdentity(request);
  const connection = recogniseConnection({ address, key, ...identity });
  const isKeylessSetup = connection.address && key === "";
  return { address: connection.address, key: connection.key || isKeylessSetup };
}

export function trackSlots({ file, config, slots, connection }) {
  const before = slotValues(config, slots);
  const isRecognised = ({ path, goesWith, couldBeRegents = () => true }) =>
    connection[goesWith] && couldBeRegents(valueAt(config, path));
  const owned = readOwned(file, before) ?? slotValues(config, slots.filter(isRecognised));
  return {
    claimWritten: () => claimWritten({ before, after: slotValues(config, slots), owned }),
    removeOwned: () => {
      const removed = slots.filter((slot) => owned[slotName(slot)] !== undefined);
      for (const { path } of removed) removeSlot(config, path);
      return removed.map(slotName);
    },
  };
}
