const {
  claimWritten,
  decideOwned,
  pickValues,
  readReplaced,
  recogniseConnection,
} = require("./ownedValues");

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

function setSlot(config, path, value) {
  valueAt(config, path.slice(0, -1))[path.at(-1)] = value;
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
  const alwaysRegents = slots.filter(({ path, isRegents }) => isRegents?.(valueAt(config, path)));
  const owned = {
    ...decideOwned({ dataDir, file, values: before, connection, recognised }),
    ...slotValues(config, alwaysRegents),
  };
  const replacedEarlier = readReplaced(dataDir, file);
  const claimSlots = () => claimWritten({ before, after: slotValues(config, slots), owned });
  return {
    claimWritten: claimSlots,
    claimReplaced: () => {
      const written = claimSlots();
      const restorable = slots.filter(({ restores }) => restores).map(slotName);
      const usersValues = restorable.map((name) => [
        name,
        Object.hasOwn(owned, name) ? replacedEarlier[name] : before[name],
      ]);
      return pickValues(Object.fromEntries(usersValues), (name) => Object.hasOwn(written, name));
    },
    removeOwned: (removable = slots) => {
      const removed = removable.filter((slot) => owned[slotName(slot)] !== undefined);
      for (const slot of removed) {
        const name = slotName(slot);
        const usersValue = replacedEarlier[name];
        if (usersValue === undefined) removeSlot(config, slot.path);
        else setSlot(config, slot.path, usersValue);
        delete owned[name];
        before[name] = usersValue;
      }
      return removed.map(slotName);
    },
  };
}

module.exports = { removeSlot, recogniseSetup, trackSlots };
