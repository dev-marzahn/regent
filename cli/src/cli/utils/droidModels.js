const { LEGACY_DISPLAY_NAME, PROVIDER_KEY } = require("./brand");

const REGENT_ID_PREFIXES = [`custom:${PROVIDER_KEY}-`, `custom:${LEGACY_DISPLAY_NAME}`];

const isRegentModel = (model) =>
  typeof model?.id === "string" && REGENT_ID_PREFIXES.some((prefix) => model.id.startsWith(prefix));

const moveIndexes = (models, move) =>
  models.map((model) =>
    Number.isInteger(model?.index) ? { ...model, index: move(model.index) } : model,
  );

function removeRegentModels(models) {
  const regentIndexes = models.filter(isRegentModel).map((model) => model.index);
  const closeGaps = (index) => index - regentIndexes.filter((taken) => taken < index).length;
  return moveIndexes(
    models.filter((model) => !isRegentModel(model)),
    closeGaps,
  );
}

const numberFrom = (start, models) =>
  models.map((model, position) => ({ ...model, index: start + position }));

const putFirst = (models, regentModels) => [
  ...numberFrom(0, regentModels),
  ...moveIndexes(removeRegentModels(models), (index) => index + regentModels.length),
];

function putLast(models, regentModels) {
  const own = removeRegentModels(models);
  const ownIndexes = own.map((model) => model?.index).filter(Number.isInteger);
  const nextFree = Math.max(own.length, ...ownIndexes.map((index) => index + 1));
  return [...own, ...numberFrom(nextFree, regentModels)];
}

module.exports = { isRegentModel, removeRegentModels, putFirst, putLast };
