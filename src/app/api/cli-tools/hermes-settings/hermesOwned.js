import ownedSlots from "../../../../../cli/src/cli/utils/ownedSlots.js";
import {
  UnreadableConfigError,
  parseConfigText,
  readTextWithByteOrderMark,
} from "../existingConfig.js";
import { trackSlots } from "../ownedSlots.js";
import { API_KEY_REF, isCustomBlock, parseHermesConfig, readEnvVar } from "./hermesYaml.js";

export const API_KEY_ENV = "OPENAI_API_KEY";

const { recogniseSetup } = ownedSlots;
const parseEnv = (text) => ({ [API_KEY_ENV]: readEnvVar(text, API_KEY_ENV) });

const modelBlock = (path, modelField) => ({
  provider: "custom",
  providerPath: [...path, "provider"],
  endpointPath: path,
  settingSlots: [{ path: [...path, modelField] }],
});

const STT_BLOCK = {
  provider: "openai",
  providerPath: ["stt", "provider"],
  endpointPath: ["stt", "openai"],
  settingSlots: [
    { path: ["stt", "enabled"], couldBeRegents: (enabled) => enabled === "true" },
    { path: ["stt", "openai", "model"] },
  ],
};

const hermesBlocks = (auxiliaryRoles) => [
  modelBlock(["model"], "default"),
  modelBlock(["delegation"], "model"),
  ...auxiliaryRoles.map((role) => modelBlock(["auxiliary", role], "model")),
  STT_BLOCK,
];

const valueAt = (config, path) => path.reduce((part, key) => part?.[key], config);

const trackGroup = ({ file, config }, { slots, connection }) =>
  trackSlots({ file, config, slots, connection });

function findRegentPaths({ file, text, parse, groups }) {
  const draft = { file, config: parse(text) };
  return groups.flatMap((group) => {
    const removed = trackGroup(draft, group).removeOwned();
    const paths = group.slots
      .map(({ path }) => path)
      .filter((path) => removed.includes(path.join(".")));
    return paths.includes(group.anchorPath) ? paths : [];
  });
}

function claimAfterWrite({ file, text, parse, groups }, writtenText) {
  const config = parse(text);
  const tracked = groups.map((group) => trackGroup({ file, config }, group));
  Object.assign(config, parse(writtenText));
  return Object.assign({}, ...tracked.map((group) => group.claimWritten()));
}

const trackText = (source) => ({
  text: source.text,
  regentPaths: findRegentPaths(source),
  claimWritten: (writtenText) => claimAfterWrite(source, writtenText),
});

function trackConfig({ files, text, envKey, identity, newRoles }) {
  const config = parseHermesConfig(text);
  const { model } = config;
  const envKeyAddress =
    isCustomBlock(model) && model.api_key === API_KEY_REF ? model.base_url : undefined;

  const recogniseBlock = ({ endpointPath }) => {
    const { base_url: address, api_key: blockKey } = valueAt(config, endpointPath) ?? {};
    const readsEnvKey = blockKey === API_KEY_REF;
    const key = readsEnvKey ? envKey : blockKey;
    const connection = recogniseSetup({ address, key, files }, identity);
    const keyVouchesForAddress = !readsEnvKey || address === envKeyAddress;
    return {
      ...connection,
      address: connection.isOwnAddress || (keyVouchesForAddress && connection.address),
    };
  };

  const trackedBlock = (block) => {
    const connection = recogniseBlock(block);
    const addressPath = [...block.endpointPath, "base_url"];
    const slots = [
      { path: addressPath },
      {
        path: [...block.endpointPath, "api_key"],
        couldBeRegents: (key) => key === API_KEY_REF || connection.key,
      },
      { path: block.providerPath, couldBeRegents: (provider) => provider === block.provider },
      ...block.settingSlots,
    ];
    return {
      anchorPath: addressPath,
      connection,
      slots: slots.map((slot) => ({ ...slot, goesWith: "address" })),
    };
  };

  const roles = new Set([...Object.keys(config.auxiliary), ...newRoles]);
  const tracked = trackText({
    file: files[0],
    text,
    parse: parseHermesConfig,
    groups: hermesBlocks([...roles]).map(trackedBlock),
  });
  return { ...tracked, settings: config };
}

function trackEnv({ file, text, envKey, identity }) {
  const path = [API_KEY_ENV];
  const connection = recogniseSetup({ key: envKey }, identity);
  const slots = [{ path, goesWith: "key" }];
  return trackText({
    file,
    text,
    parse: parseEnv,
    groups: [{ anchorPath: path, connection, slots }],
  });
}

async function readHermesTexts({ configPath, envPath }) {
  const texts = await Promise.all([configPath, envPath].map(readTextWithByteOrderMark));
  const [configText, envText] = texts.map((text) => text ?? "");
  parseConfigText(configPath, configText, "yamlWithRepeatedKeys");
  return { configText, envText };
}

function trackHermesHome({ configPath, envPath }, { configText, envText }, identity, newRoles) {
  const envKey = parseEnv(envText)[API_KEY_ENV];
  const files = [configPath, envPath];
  const config = trackConfig({ files, text: configText, envKey, identity, newRoles });
  const env = trackEnv({ file: envPath, text: envText, envKey, identity });
  const hasRegent = config.regentPaths.length > 0 || env.regentPaths.length > 0;
  return { config, env, hasRegent };
}

export const readHermesHome = async (home, identity, newRoles = []) =>
  trackHermesHome(home, await readHermesTexts(home), identity, newRoles);

export async function readHermesHomeForStatus(home, identity) {
  try {
    return await readHermesHome(home, identity);
  } catch (error) {
    if (!(error instanceof UnreadableConfigError)) throw error;
    return trackHermesHome(home, { configText: "", envText: "" }, identity, []);
  }
}

export const isSttPath = ([block]) => block === "stt";
