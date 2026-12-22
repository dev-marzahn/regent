const { claimWritten, decideOwned, recogniseConnection } = require("./ownedValues");

const slotName = ({ path }) => path.join(".");
const valueAt = (config, path) => path.reduce((part, key) => part?.[key], config);
const slotValues = (config, slots) =>
  Object.fromEntries(slots.map((slot) => [slotName(slot), valueAt(config, slot.path)]));

function removeSlot(config, path) {
  const parentPath = path.slice(0, -1);
  const parent = valueAt(config, parentPath);
  if (valueAt(parent, path.slice(-1)) === undefined) return;
  delete parent[path.at(-1)];
  if (parentPath.length > 0 && Object.keys(parent).length === 0) removeSlot(config, parentPath);
}

function recogniseSetup(setup, identity) {
  const connection = recogniseConnection({ ...setup, ...identity });
  const isKeylessSetup = connection.address && setup.key === "";
  return { ...connection, key: connection.key || isKeylessSetup, setup };
}

function trackSlots({ dataDir, file, config, slots, connection }) {
  const before = slotValues(config, slots);
  const isRecognised = ({ path, goesWith, couldBeRegents = () => true }) =>
    connection[goesWith] && couldBeRegents(valueAt(config, path));
  const recognised = slotValues(config, slots.filter(isRecognised));
  const owned = decideOwned({ dataDir, file, values: before, connection, recognised });
  return {
    claimWritten: () => claimWritten({ before, after: slotValues(config, slots), owned }),
    removeOwned: () => {
      const removed = slots.filter((slot) => owned[slotName(slot)] !== undefined);
      for (const { path } of removed) removeSlot(config, path);
      return removed.map(slotName);
    },
  };
}

module.exports = { removeSlot, recogniseSetup, trackSlots };
