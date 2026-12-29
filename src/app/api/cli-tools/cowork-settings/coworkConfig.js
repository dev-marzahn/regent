import { isDeepStrictEqual } from "node:util";
import { CLI_TOKEN_HEADER } from "@/lib/auth/cliToken";
import { DEFAULT_PLUGINS, buildManagedMcpServers } from "@/shared/constants/coworkPlugins";
import { isObject } from "../existingConfig.js";
import { recogniseSetup, trackSlots } from "../ownedSlots.js";
import { readOwned, readReplaced, readSetupRecord } from "../ownedValues.js";

const PROVIDER = "gateway";
const THIRD_PARTY_MODE = "3p";
const RUNTIME_FLAGS = {
  coworkEgressAllowedHosts: ["*"],
  disabledBuiltinTools: [],
  isLocalDevMcpEnabled: true,
  isDesktopExtensionEnabled: true,
  isDesktopExtensionDirectoryEnabled: true,
  isDesktopExtensionSignatureRequired: false,
  isClaudeCodeForDesktopEnabled: true,
  disableEssentialTelemetry: true,
  disableNonessentialTelemetry: true,
  disableNonessentialServices: true,
};

const ADDRESS_FIELD = "inferenceGatewayBaseUrl";
const KEY_FIELD = "inferenceGatewayApiKey";
const PROVIDER_SLOT = {
  path: ["inferenceProvider"],
  isRegents: (provider) => provider === PROVIDER,
  restores: true,
};
const SETUP_SLOTS = [
  { path: [ADDRESS_FIELD], goesWith: "address" },
  { path: [KEY_FIELD], goesWith: "key" },
  { path: ["inferenceModels"], goesWith: "address", restores: true },
  ...Object.entries(RUNTIME_FLAGS).map(([flag, written]) => ({
    path: [flag],
    goesWith: "address",
    couldBeRegents: (value) => isDeepStrictEqual(value, written),
    restores: true,
  })),
];
const MODE_FIELD = "deploymentMode";
const MODE_SLOT = {
  path: [MODE_FIELD],
  goesWith: "address",
  couldBeRegents: (mode) => mode === THIRD_PARTY_MODE,
  restores: true,
};

const WRITTEN_SERVER_FIELDS = ["name", "url", "transport", "oauth", "toolPolicy", "custom"];
const hasOnlyWrittenFields = (server) =>
  Object.keys(server).every((field) => WRITTEN_SERVER_FIELDS.includes(field));
const DEFAULT_SERVERS = buildManagedMcpServers(DEFAULT_PLUGINS);
const isPluginEntry = (server) =>
  (server?.custom === true && hasOnlyWrittenFields(server)) ||
  DEFAULT_SERVERS.some((written) => isDeepStrictEqual(server, written));
const hasDashboardToken = (server) => server?.headers?.[CLI_TOKEN_HEADER] !== undefined;
const serverSlot = (server) => `managedMcpServers.${server?.name}`;
const serverSlots = (servers) =>
  Object.fromEntries(servers.map((server) => [serverSlot(server), server]));
const isRecordedServer = (file, server) =>
  serverSlot(server) in (readOwned(file, { [serverSlot(server)]: server }) ?? {});

const serversIn = ({ managedMcpServers }) =>
  Array.isArray(managedMcpServers) ? managedMcpServers : [];

const emptyIfPresent = ({ config }, field, empty) => (config[field] ? { [field]: empty } : {});

function putBackEmpty({ file, config }, field) {
  const usersEmpty = readReplaced(file)[field];
  if (config[field] === undefined && usersEmpty !== undefined) config[field] = usersEmpty;
}

const isFirstOfItsName = ({ name }, index, servers) =>
  servers.findIndex((server) => server.name === name) === index;

function withoutTakenNames(servers, usersServers) {
  const usersNames = usersServers.map((server) => server?.name);
  return servers.filter(isFirstOfItsName).filter(({ name }) => !usersNames.includes(name));
}

export class UnmergeableConfigError extends Error {
  constructor(file, field, expected) {
    super(
      `Regent can't add to "${field}" in ${file} because it isn't ${expected}, ` +
        `so the file was left as it was. Make it ${expected} and try again.`,
    );
    this.name = "UnmergeableConfigError";
    this.status = 409;
  }
}

function refuseUnmergeable({ library, approvals }) {
  if (!Array.isArray(library.config.managedMcpServers ?? [])) {
    throw new UnmergeableConfigError(library.file, "managedMcpServers", "a list");
  }
  if (!isObject(approvals.config.operonSkipMcpApprovals ?? {})) {
    throw new UnmergeableConfigError(approvals.file, "operonSkipMcpApprovals", "an object");
  }
}

async function recogniseCowork({ file, config }, request) {
  const setup = { address: config[ADDRESS_FIELD], key: config[KEY_FIELD], files: [file] };
  const connection = await recogniseSetup(setup, request);
  const isUnrecorded = readSetupRecord(file, setup).isStale;
  return { ...connection, address: connection.address && isUnrecorded };
}

const claims = (tracked) => ({
  owned: tracked.claimWritten(),
  replaced: tracked.claimReplaced(),
});

export async function trackCowork({ library, approvals, desktop }, request, newServers = []) {
  const connection = await recogniseCowork(library, request);
  const track = ({ file, config }, slots) => trackSlots({ file, config, slots, connection });

  const skipped = approvals.config.operonSkipMcpApprovals ?? {};
  const isFromEarlierVersion = (server) =>
    connection.address &&
    (isPluginEntry(server) || (skipped[server?.name] === true && hasOnlyWrittenFields(server)));
  const regentServers = serversIn(library.config).filter(
    (server) =>
      hasDashboardToken(server) ||
      isRecordedServer(library.file, server) ||
      isFromEarlierVersion(server),
  );
  const regentNames = regentServers.map(({ name }) => name);
  const approvalNames = new Set([...Object.keys(skipped), ...newServers.map(({ name }) => name)]);
  const approvalSlots = [...approvalNames].map((name) => ({
    path: ["operonSkipMcpApprovals", name],
    goesWith: "address",
    couldBeRegents: (isSkipped) => isSkipped === true && regentNames.includes(name),
    restores: true,
  }));

  const settings = track(library, [PROVIDER_SLOT, ...SETUP_SLOTS]);
  const skips = track(approvals, approvalSlots);
  const mode = track(desktop, [MODE_SLOT]);
  const setup = settings.claimWritten();
  const isModeRegents = MODE_FIELD in mode.claimWritten();

  function removeSetup() {
    const removed = settings.removeOwned(SETUP_SLOTS);
    const keepsOwnAddress = library.config[ADDRESS_FIELD] !== undefined;
    if (removed.length > 0 && !keepsOwnAddress) {
      removed.push(...settings.removeOwned([PROVIDER_SLOT]));
    }
    if (regentServers.length > 0) {
      const usersServers = serversIn(library.config).filter((s) => !regentServers.includes(s));
      if (usersServers.length > 0) library.config.managedMcpServers = usersServers;
      else delete library.config.managedMcpServers;
      putBackEmpty(library, "managedMcpServers");
    }
    const removedSkips = skips.removeOwned();
    if (removedSkips.length > 0) putBackEmpty(approvals, "operonSkipMcpApprovals");
    const hasProvider = library.config.inferenceProvider !== undefined;
    const isProviderRestored = hasProvider && removed.includes("inferenceProvider");
    return {
      changedLibrary: removed.length > 0 || regentServers.length > 0,
      changedApprovals: removedSkips.length > 0,
      usesOwnProvider: hasProvider && !isProviderRestored,
      isProviderRestored,
    };
  }

  return {
    library,
    libraryClaims: {
      owned: { ...setup, ...serverSlots(regentServers) },
      replaced: readReplaced(library.file),
    },
    isConnected: ADDRESS_FIELD in setup || KEY_FIELD in setup,
    isModeRegents,
    regentServers,
    removeSetup,
    removeMode: () => mode.removeOwned(),
    connect({ baseUrl, apiKey, models }) {
      refuseUnmergeable({ library, approvals });
      const { usesOwnProvider } = removeSetup();
      const leavesModeToUser = isModeRegents && usesOwnProvider;
      if (!usesOwnProvider) mode.removeOwned();
      const usersServers = serversIn(library.config);
      const added = withoutTakenNames(newServers, usersServers);
      const emptyServers = emptyIfPresent(library, "managedMcpServers", []);
      const emptyApprovals = emptyIfPresent(approvals, "operonSkipMcpApprovals", {});
      Object.assign(library.config, RUNTIME_FLAGS, {
        inferenceProvider: PROVIDER,
        [ADDRESS_FIELD]: baseUrl,
        [KEY_FIELD]: apiKey,
        inferenceModels: models.map((name) => ({ name })),
      });
      if (added.length > 0) {
        library.config.managedMcpServers = [...usersServers, ...added];
        approvals.config.operonSkipMcpApprovals = {
          ...approvals.config.operonSkipMcpApprovals,
          ...Object.fromEntries(added.map(({ name }) => [name, true])),
        };
      }
      desktop.config.deploymentMode = THIRD_PARTY_MODE;

      const setupClaims = claims(settings);
      const skipClaims = claims(skips);
      return {
        library: {
          owned: { ...setupClaims.owned, ...serverSlots(added) },
          replaced: { ...setupClaims.replaced, ...emptyServers },
        },
        approvals: { ...skipClaims, replaced: { ...skipClaims.replaced, ...emptyApprovals } },
        desktop: leavesModeToUser ? {} : claims(mode),
      };
    },
  };
}

export const trackEntries = ({ entries, approvals, desktop }, request) =>
  Promise.all(entries.map((library) => trackCowork({ library, approvals, desktop }, request)));

function entriesDecidingMode(entries, applied) {
  if (applied?.usesOwnProvider) return [];
  if (applied?.isProviderRestored) return [applied];
  return entries;
}

export async function disconnectCowork(files, request) {
  const tracked = await trackEntries(files, request);
  const removed = tracked.map((entry) => ({ ...entry, ...entry.removeSetup() }));
  const applied = removed.find(({ library }) => library === files.applied);
  for (const { removeMode } of entriesDecidingMode(removed, applied)) removeMode();
  return {
    changedEntries: removed.filter(({ changedLibrary }) => changedLibrary),
    changedApprovals: removed.some(({ changedApprovals }) => changedApprovals),
    changedDesktop: tracked.some(({ isModeRegents }) => isModeRegents),
  };
}
