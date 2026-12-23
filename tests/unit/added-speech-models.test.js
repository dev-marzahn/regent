import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AI_PROVIDERS } from "@/shared/constants/providers.js";

const fx = vi.hoisted(() => ({
  combos: [],
  customModels: [],
  readCustomModels: async () => fx.customModels,
  connections: [],
  upstream: () => {},
  spokenWith: [],
  cooledDown: [],
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false, comboStrategy: "fallback" }),
  getModelAliases: async () => ({}),
  getComboByName: async (name) => fx.combos.find((c) => c.name === name) || null,
  getProviderNodes: async () => [],
  getCombos: async () => fx.combos,
  getProviderConnections: async ({ provider } = {}) =>
    fx.connections.filter((c) => !provider || c.provider === provider),
  getCustomModels: () => fx.readCustomModels(),
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => fx.combos }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async () => null }));
vi.mock("@/sse/services/auth.js", async (importOriginal) => ({
  extractApiKey: (await importOriginal()).extractApiKey,
  isValidApiKey: async () => true,
  getProviderCredentials: async (provider, excludedIds) =>
    fx.connections.find((c) => c.provider === provider && !excludedIds.has(c.connectionId)) || null,
  markAccountUnavailable: async (connectionId) => {
    fx.cooledDown.push(connectionId);
    return { shouldFallback: true };
  },
  clearAccountError: async () => {},
}));
vi.mock("open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: (url, init) => fx.upstream(url, init),
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal()),
  execFile: (_command, args, done) => {
    fx.spokenWith.push(args);
    done(new Error("no speech in tests"));
  },
}));

const { POST: postSpeech } = await import("@/app/api/v1/audio/speech/route.js");
const { GET: getModelsOfKind } = await import("@/app/api/v1/models/[...model]/route.js");
const { builtInSpeechModels } = await import("open-sse/handlers/ttsProviders/speechModels.js");

const ELDRIN = "6WwXjDDEMyNmFG95zycZ";
const ELEVENLABS_VOICE = "abcdefghij0123456789";
const CARTESIA_VOICE = "a0e99841-438c-4a64-b679-ae501e7d6091";
const PLAYHT_VOICE = "s3://voices/jane/manifest.json";
const PLAYHT_DEFAULT_VOICE =
  "s3://voice-cloning-zero-shot/d9ff78ba-d016-47f6-b0ef-dd630f59414e/female-cs/manifest.json";
const FISH_VOICE = "0123456789abcdef0123456789abcdef";

const modelAndVoice = ({ body }) => [body.model, body.voice];
const minimaxFields = ({ body }) => [body.model, body.voice_setting.voice_id];

const MODEL_AND_VOICE_PROVIDERS = {
  openai: { sent: modelAndVoice, defaultVoice: "alloy" },
  openrouter: {
    sent: modelAndVoice,
    defaultVoice: undefined,
    builtInModelVoices: {
      "elevenlabs/eleven-v4-turbo": "george",
      "openai/gpt-4o-mini-tts": "alloy",
      "openai/tts-1": "alloy",
      "openai/tts-1-hd": "alloy",
    },
    takesVoiceField: true,
  },
  nvidia: { sent: modelAndVoice, defaultVoice: "default", takesVoiceField: true },
  "ollama-local": { sent: modelAndVoice, defaultVoice: "default" },
  "selfhosted-tts": { sent: modelAndVoice, defaultVoice: "af_heart" },
  elevenlabs: {
    sent: ({ url, body }) => [body.model_id, url.pathname.split("/").at(-1)],
    defaultVoice: ELDRIN,
    takesVoiceField: true,
  },
  gemini: {
    sent: ({ url, body }) => [
      decodeURIComponent(url.pathname.match(/\/models\/([^/]+):generateContent$/)[1]),
      body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    ],
    defaultVoice: "Kore",
  },
  "xiaomi-mimo": {
    sent: ({ body }) => [body.model, body.audio.voice],
    defaultVoice: "mimo_default",
  },
  cartesia: {
    sent: ({ body }) => [body.model_id, body.voice?.id],
    defaultVoice: undefined,
    takesVoiceField: true,
  },
  inworld: {
    sent: ({ body }) => [body.modelId, body.voiceId],
    defaultVoice: "Alex",
    takesVoiceField: true,
  },
  playht: {
    sent: ({ body }) => [body.voice_engine, body.voice],
    defaultVoice: PLAYHT_DEFAULT_VOICE,
    takesVoiceField: true,
  },
  minimax: {
    sent: minimaxFields,
    defaultVoice: "English_expressive_narrator",
    takesVoiceField: true,
  },
  "minimax-cn": {
    sent: minimaxFields,
    defaultVoice: "English_expressive_narrator",
    takesVoiceField: true,
  },
  "fish-audio": {
    sent: ({ headers, body }) => [headers.model, body.reference_id],
    defaultVoice: undefined,
    takesVoiceField: true,
  },
};

const xaiBody = (voice_id) => ({
  text: "hi",
  voice_id,
  language: "auto",
  output_format: { codec: "mp3" },
});
const VOICE_ONLY_PROVIDERS = {
  coqui: { withDefaultVoice: { text: "hi" }, withVoice: { text: "hi", speaker_id: "ann" } },
  tortoise: {
    withDefaultVoice: { text: "hi", voice: "random" },
    withVoice: { text: "hi", voice: "ann" },
  },
  xai: { withDefaultVoice: xaiBody("eve"), withVoice: xaiBody("ann") },
};

const MODEL_IS_THE_VOICE = ["edge-tts", "google-tts", "local-device"];
const NO_SPEECH_ROUTE = ["aws-polly"];

const SPEECH_PROVIDERS = Object.values(AI_PROVIDERS)
  .filter((p) => p.serviceKinds?.includes("tts"))
  .map((p) => p.id);

const AUDIO_IN_EVERY_SHAPE = JSON.stringify({
  audioContent: "aGk=",
  data: { audio: "00ff" },
  candidates: [{ content: { parts: [{ inlineData: { data: "aGk=" } }] } }],
  choices: [{ message: { audio: { data: "aGk=" } } }],
  notReadableAsText: "\u007f".repeat(2048),
});

const TOKEN_PAGES = {
  "https://www.bing.com/translator": 'params_AbusePreventionHelper = [1,"token",3600000]',
  "https://translate.google.com/": '"FdrFJe":"sid" "cfb2h":"bl"',
};

const speak = (model, fields = {}) =>
  postSpeech(
    new Request("http://localhost/v1/audio/speech", {
      method: "POST",
      body: JSON.stringify({ model, input: "hi", ...fields }),
    }),
  );

function lastRequest() {
  const [url, init] = fx.upstream.mock.lastCall;
  return { url: new URL(url), headers: init.headers, body: JSON.parse(init.body) };
}

async function sentFor(provider, model, fields) {
  const response = await speak(`${provider}/${model}`, fields);
  expect(response.status, `${provider}/${model}`).toBe(200);
  return MODEL_AND_VOICE_PROVIDERS[provider].sent(lastRequest());
}

async function listedSpeechIds() {
  const response = await getModelsOfKind(new Request("http://localhost/v1/models/tts"), {
    params: Promise.resolve({ model: ["tts"] }),
  });
  return (await response.json()).data.map((m) => m.id);
}

const addSpeechModels = (providerAlias, ...ids) => {
  fx.customModels = ids.map((id) => ({ providerAlias, id, type: "tts" }));
};

beforeEach(() => {
  fx.combos = [];
  fx.customModels = [];
  fx.readCustomModels = async () => fx.customModels;
  fx.spokenWith = [];
  fx.cooledDown = [];
  fx.connections = SPEECH_PROVIDERS.map((provider) => ({
    provider,
    apiKey: "test-key",
    connectionId: provider,
    connectionName: provider,
    isActive: true,
    providerSpecificData: {},
  }));
  fx.upstream = vi.fn(async (url) => new Response(TOKEN_PAGES[url] ?? AUDIO_IN_EVERY_SHAPE));
  vi.stubGlobal("fetch", fx.upstream);
});

afterEach(() => vi.unstubAllGlobals());

it("every speech provider in the registry is covered here", () => {
  expect(SPEECH_PROVIDERS.toSorted()).toEqual(
    [
      ...Object.keys(MODEL_AND_VOICE_PROVIDERS),
      ...Object.keys(VOICE_ONLY_PROVIDERS),
      ...MODEL_IS_THE_VOICE,
      ...NO_SPEECH_ROUTE,
    ].toSorted(),
  );
});

describe.each(["newspeech-9", "acme/newspeech-9"])("an added model %s", (added) => {
  it.each(Object.entries(MODEL_AND_VOICE_PROVIDERS))(
    "is the model at %s under its listed id, with the default or the requested voice",
    async (provider, { sent, defaultVoice, takesVoiceField }) => {
      addSpeechModels(provider, added);
      const listedId = (await listedSpeechIds()).find((id) => id.endsWith(`/${added}`));

      expect((await speak(listedId)).status).toBe(200);
      expect(sent(lastRequest())).toEqual([added, defaultVoice]);

      expect(await sentFor(provider, `${added}/ann`)).toEqual([added, "ann"]);
      if (takesVoiceField) {
        expect(await sentFor(provider, added, { voice: "ann" })).toEqual([added, "ann"]);
      }
    },
  );

  it.each(Object.entries(VOICE_ONLY_PROVIDERS))(
    "speaks at %s with the default voice, and no model is sent",
    async (provider, { withDefaultVoice, withVoice }) => {
      addSpeechModels(provider, added);

      expect((await speak(`${provider}/${added}`)).status).toBe(200);
      expect(lastRequest().body).toEqual(withDefaultVoice);
      expect((await speak(`${provider}/${added}/ann`)).status).toBe(200);
      expect(lastRequest().body).toEqual(withVoice);
    },
  );
});

it("an added model is found under the provider's id, its alias and the connection's prefix", async () => {
  fx.connections.find((c) => c.provider === "elevenlabs").providerSpecificData.prefix = "voices";
  for (const storedUnder of ["elevenlabs", "el", "voices"]) {
    addSpeechModels(storedUnder, "newspeech-9");
    expect(await sentFor("elevenlabs", "newspeech-9")).toEqual(["newspeech-9", ELDRIN]);
  }
  addSpeechModels("openai", "newspeech-9");
  expect(await sentFor("elevenlabs", "newspeech-9")).toEqual(["eleven_flash_v2_5", "newspeech-9"]);
});

it("an added model listed under one account's prefix is the model when another account speaks", async () => {
  const account = (connectionId, prefix) => ({
    provider: "elevenlabs",
    apiKey: connectionId,
    connectionId,
    connectionName: connectionId,
    isActive: true,
    providerSpecificData: { prefix },
  });
  fx.connections = [account("prefixed", "voices"), account("plain")];
  fx.upstream.mockImplementation(async (_url, init) =>
    init.headers["xi-api-key"] === "prefixed"
      ? new Response("down", { status: 500 })
      : new Response(AUDIO_IN_EVERY_SHAPE),
  );
  addSpeechModels("voices", "newspeech-9");

  expect(await sentFor("elevenlabs", "newspeech-9")).toEqual(["newspeech-9", ELDRIN]);
  expect(lastRequest().headers["xi-api-key"]).toBe("plain");
});

const TODAYS_REQUESTS = [
  ["openai", "nova", {}, ["gpt-4o-mini-tts", "nova"]],
  ["openai", "tts-1/nova", {}, ["tts-1", "nova"]],
  ["openai", "mystery", {}, ["mystery", "alloy"]],
  ["openrouter", "nova", {}, ["openai/gpt-4o-mini-tts", "nova"]],
  ["openrouter", "openai/tts-1/nova", {}, ["openai/tts-1", "nova"]],
  ["openrouter", "openai/tts-1", { voice: "echo" }, ["openai/tts-1", "echo"]],
  ["nvidia", "mystery", {}, ["fastpitch", "mystery"]],
  ["nvidia", "tacotron2/ann", {}, ["tacotron2", "ann"]],
  ["nvidia", "tacotron2", { voice: "ann" }, ["tacotron2", "ann"]],
  ["ollama-local", "Zoey", {}, ["phonon:multilingual", "Zoey"]],
  ["ollama-local", "phonon:en/Zoey", {}, ["phonon:en", "Zoey"]],
  ["selfhosted-tts", "mystery", {}, ["mystery", "af_heart"]],
  ["selfhosted-tts", "kokoro/af_sky", {}, ["kokoro", "af_sky"]],
  ["elevenlabs", "voice123", {}, ["eleven_flash_v2_5", "voice123"]],
  ["elevenlabs", "eleven_v4/voice123", {}, ["eleven_v4", "voice123"]],
  ["elevenlabs", "eleven_v4", { voice: "voice123" }, ["eleven_v4", "voice123"]],
  ["gemini", "Puck", {}, ["gemini-3.1-flash-tts-preview", "Puck"]],
  ["gemini", "gemini-2.5-pro-preview-tts/Puck", {}, ["gemini-2.5-pro-preview-tts", "Puck"]],
  ["xiaomi-mimo", "Mia", {}, ["mimo-v2.5-tts", "mimo_default"]],
  ["xiaomi-mimo", "mimo-v2.5-tts/Mia", {}, ["mimo-v2.5-tts", "Mia"]],
  ["cartesia", CARTESIA_VOICE, {}, ["sonic-2", CARTESIA_VOICE]],
  ["cartesia", `sonic-3/${CARTESIA_VOICE}`, {}, ["sonic-3", CARTESIA_VOICE]],
  ["cartesia", "sonic-3", { voice: CARTESIA_VOICE }, ["sonic-3", CARTESIA_VOICE]],
  ["inworld", "Ashley", {}, ["inworld-tts-1.5-mini", "Ashley"]],
  ["inworld", "inworld-tts-1.5-max/Ashley", {}, ["inworld-tts-1.5-max", "Ashley"]],
  ["inworld", "inworld-tts-1.5-max", { voice: "Ashley" }, ["inworld-tts-1.5-max", "Ashley"]],
  ["playht", "jane", {}, ["PlayDialog", "jane"]],
  ["playht", `Play3.0-mini/${PLAYHT_VOICE}`, {}, ["Play3.0-mini", PLAYHT_VOICE]],
  ["playht", "Play3.0-mini", { voice: PLAYHT_VOICE }, ["Play3.0-mini", PLAYHT_VOICE]],
  ["minimax", "Wise_Woman", {}, ["speech-2.8-hd", "Wise_Woman"]],
  ["minimax", "speech-02-hd/Wise_Woman", {}, ["speech-02-hd", "Wise_Woman"]],
  ["minimax", "speech-02-hd", { voice: "Wise_Woman" }, ["speech-02-hd", "Wise_Woman"]],
  ["minimax-cn", "speech-02-hd/Wise_Woman", {}, ["speech-02-hd", "Wise_Woman"]],
  ["fish-audio", FISH_VOICE, {}, ["s2.1-pro-free", FISH_VOICE]],
  ["fish-audio", `s1/${FISH_VOICE}`, {}, ["s1", FISH_VOICE]],
  ["fish-audio", "s1", { voice: FISH_VOICE }, ["s1", FISH_VOICE]],
];

describe.each([
  ["nothing added", async () => []],
  [
    "another model added",
    async () => SPEECH_PROVIDERS.map((p) => ({ providerAlias: p, id: "newspeech-9", type: "tts" })),
  ],
  ["the added models unreadable", () => Promise.reject(new Error("database is locked"))],
])("with %s", (_state, readCustomModels) => {
  beforeEach(() => {
    fx.readCustomModels = readCustomModels;
  });

  it.each(TODAYS_REQUESTS)("%s/%s %j is read as before", async (provider, model, fields, sent) => {
    expect(await sentFor(provider, model, fields)).toEqual(sent);
  });

  it("voice-only providers get the voice they got before", async () => {
    await speak("coqui/ann");
    expect(lastRequest().body).toEqual(VOICE_ONLY_PROVIDERS.coqui.withVoice);
    await speak("tortoise/tortoise-v2/ann");
    expect(lastRequest().body).toEqual(VOICE_ONLY_PROVIDERS.tortoise.withVoice);
    await speak("xai/grok-tts", { voice: "ann" });
    expect(lastRequest().body).toEqual(VOICE_ONLY_PROVIDERS.xai.withVoice);
    expect((await speak("xai/mystery")).status).toBe(400);
  });
});

it.each(["en-US-JennyNeural", "newspeech-9"])(
  "%s is the voice where the model is the voice, added or not",
  async (id) => {
    for (const added of [[], [id]]) {
      fx.customModels = MODEL_IS_THE_VOICE.flatMap((providerAlias) =>
        added.map((addedId) => ({ providerAlias, id: addedId, type: "tts" })),
      );

      await speak(`edge-tts/${id}`);
      const ssml = new URLSearchParams(fx.upstream.mock.lastCall[1].body).get("ssml");
      expect(ssml).toContain(`name='${id}'`);

      await speak(`google-tts/${id}`);
      expect(new URL(fx.upstream.mock.lastCall[0]).searchParams.get("hl")).toBe(id);

      await speak(`local-device/${id}`);
      expect(fx.spokenWith.at(-1).slice(0, 2)).toEqual(["-v", id]);
    }
  },
);

it.each([
  ["openai", "nova", ["gpt-4o-mini-tts", "nova"]],
  ["openrouter", "nova", ["openai/gpt-4o-mini-tts", "nova"]],
  ["gemini", "Puck", ["gemini-3.1-flash-tts-preview", "Puck"]],
  ["ollama-local", "Zoey", ["phonon:multilingual", "Zoey"]],
  ["xiaomi-mimo", "mimo-v2.5-tts/Mia", ["mimo-v2.5-tts", "Mia"]],
  ["elevenlabs", ELEVENLABS_VOICE, ["eleven_flash_v2_5", ELEVENLABS_VOICE]],
  ["elevenlabs", `eleven_turbo_v2/${ELEVENLABS_VOICE}`, ["eleven_turbo_v2", ELEVENLABS_VOICE]],
  ["elevenlabs", "eleven_v4/voice123", ["eleven_v4", "voice123"]],
  ["cartesia", CARTESIA_VOICE, ["sonic-2", CARTESIA_VOICE]],
  ["playht", PLAYHT_VOICE, ["PlayDialog", PLAYHT_VOICE]],
  ["playht", `PlayHT2.0/${PLAYHT_VOICE}`, ["PlayHT2.0", PLAYHT_VOICE]],
  ["fish-audio", FISH_VOICE, ["s2.1-pro-free", FISH_VOICE]],
])("at %s an added %s stays a voice", async (provider, added, sent) => {
  addSpeechModels(provider, added);
  expect(await sentFor(provider, added)).toEqual(sent);
});

it("MiMo drops an added bare voice, as it drops one nobody added", async () => {
  addSpeechModels("xiaomi-mimo", "Mia");
  expect(await sentFor("xiaomi-mimo", "Mia")).toEqual(["mimo-v2.5-tts", "mimo_default"]);
});

it.each([
  ["openai", "acme/echo"],
  ["openrouter", "acme/echo"],
  ["gemini", "acme/Puck"],
  ["ollama-local", "acme/default"],
  ["xiaomi-mimo", "acme/Mia"],
  ["elevenlabs", `acme/${ELEVENLABS_VOICE}`],
])("at %s an added %s is the model, though it ends like a voice", async (provider, added) => {
  addSpeechModels(provider, added);
  const { defaultVoice } = MODEL_AND_VOICE_PROVIDERS[provider];
  expect(await sentFor(provider, added)).toEqual([added, defaultVoice]);
  expect(await sentFor(provider, `${added}/ann`)).toEqual([added, "ann"]);
});

it.each(Object.entries(MODEL_AND_VOICE_PROVIDERS))(
  "at %s a built-in model that is added too is the model, with the default or the requested voice",
  async (provider, { sent, defaultVoice, builtInModelVoices, takesVoiceField }) => {
    fx.connections = fx.connections.filter((c) => c.provider === provider);
    for (const { id } of builtInSpeechModels(provider)) {
      addSpeechModels(provider, id);
      const listedId = (await listedSpeechIds()).find((listed) => listed.endsWith(`/${id}`));

      expect((await speak(listedId)).status, listedId).toBe(200);
      expect(sent(lastRequest())).toEqual([id, builtInModelVoices?.[id] ?? defaultVoice]);

      expect(await sentFor(provider, `${id}/ann`)).toEqual([id, "ann"]);
      if (takesVoiceField) {
        expect(await sentFor(provider, id, { voice: "ann" })).toEqual([id, "ann"]);
      }
    }
  },
);

it("a built-in ElevenLabs model nobody added is read as the voice, as before", async () => {
  expect(await sentFor("elevenlabs", "eleven_v4")).toEqual(["eleven_flash_v2_5", "eleven_v4"]);
});

it("an added id that starts a built-in model's id leaves that model alone", async () => {
  addSpeechModels("openrouter", "openai");
  expect(await sentFor("openrouter", "openai/tts-1/nova")).toEqual(["openai/tts-1", "nova"]);
});

it("the longest added id wins over one it extends", async () => {
  addSpeechModels("selfhosted-tts", "acme", "acme/newspeech-9");
  expect(await sentFor("selfhosted-tts", "acme/newspeech-9/ann")).toEqual([
    "acme/newspeech-9",
    "ann",
  ]);
  expect(await sentFor("selfhosted-tts", "acme/ann")).toEqual(["acme", "ann"]);
});

describe("when ElevenLabs refuses the default voice to a free account", () => {
  const refusal = "Free users cannot use library voices via the API.";
  const account = (connectionId) => ({
    provider: "elevenlabs",
    apiKey: connectionId,
    connectionId,
    connectionName: connectionId,
    isActive: true,
    providerSpecificData: {},
  });
  const refuseFreeAccount = (status, code) => {
    fx.upstream.mockImplementation(async (_url, init) =>
      init.headers["xi-api-key"] === "free"
        ? Response.json({ detail: { code, message: refusal } }, { status })
        : new Response(AUDIO_IN_EVERY_SHAPE),
    );
  };

  beforeEach(() => {
    addSpeechModels("elevenlabs", "newspeech-9");
    fx.connections = [account("free")];
  });

  it("its own error comes back and the account stays usable", async () => {
    refuseFreeAccount(402, "paid_plan_required");

    const response = await speak("elevenlabs/newspeech-9");

    expect(response.status).toBe(402);
    expect((await response.json()).error.message).toBe(refusal);
    expect(fx.cooledDown).toEqual([]);
  });

  it("a paid account is tried next", async () => {
    refuseFreeAccount(403, "voice_access_denied");
    fx.connections.push(account("paid"));

    expect((await speak("elevenlabs/newspeech-9")).status).toBe(200);
    expect(lastRequest().headers["xi-api-key"]).toBe("paid");
    expect(fx.cooledDown).toEqual([]);
  });

  it.each([
    [401, "invalid_api_key"],
    [402, "insufficient_credits"],
  ])("a %i %s still cools the account down", async (status, code) => {
    refuseFreeAccount(status, code);

    expect((await speak("elevenlabs/newspeech-9")).status).toBe(status);
    expect(fx.cooledDown).toEqual(["free"]);
  });
});

it("an added model works as a combo member and at a provider with no account", async () => {
  addSpeechModels("ollama-local", "acme/newspeech-9");
  fx.connections = [];
  fx.combos = [{ id: "c", name: "speech", kind: "tts", models: ["ollama-local/acme/newspeech-9"] }];

  expect((await speak("speech")).status).toBe(200);
  expect(modelAndVoice(lastRequest())).toEqual(["acme/newspeech-9", "default"]);
});
