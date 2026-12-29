import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

function changeRoutingInTx(db, change) {
  const row = db.get(`SELECT data FROM settings WHERE id = 1`);
  const settings = parseJson(row?.data, {});
  const before = settings.comboStrategies ?? {};
  const comboStrategies = change(before);
  if (comboStrategies === before) return;
  db.run(
    `INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
    [stringifyJson({ ...settings, comboStrategies })],
  );
}

export function removeComboRoutingInTx(db, name) {
  changeRoutingInTx(db, (all) => {
    if (!Object.hasOwn(all, name)) return all;
    const { [name]: _removed, ...others } = all;
    return others;
  });
}

export function renameComboRoutingInTx(db, oldName, newName) {
  changeRoutingInTx(db, (all) => {
    if (!Object.hasOwn(all, oldName)) return all;
    const { [oldName]: routing, ...others } = all;
    return { ...others, [newName]: routing };
  });
}

const withoutCleared = (routing) =>
  Object.fromEntries(Object.entries(routing).filter(([, value]) => value !== null));

export async function patchComboRouting(comboId, patch) {
  const db = await getAdapter();
  let saved = null;
  db.transaction(() => {
    const combo = db.get(`SELECT name FROM combos WHERE id = ?`, [comboId]);
    if (!combo) return;
    changeRoutingInTx(db, (all) => {
      const current = Object.hasOwn(all, combo.name) ? all[combo.name] : {};
      const routing = withoutCleared({ ...current, ...patch });
      saved = { name: combo.name, routing };
      return { ...all, [combo.name]: routing };
    });
  });
  return saved;
}
