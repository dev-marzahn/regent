import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getExecutor } from "../../open-sse/executors/index.js";

export const fetchMock = proxyAwareFetch;
export const executor = getExecutor("google-ai-plan");
export const MODEL = "gemini-4-neon";
export const credentials = { accessToken: "plan-token" };
export const encoder = new TextEncoder();

export const sse = (events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
export const upstream = (events, status = 200) =>
  new Response(sse(events), { status, headers: { "content-type": "text/event-stream" } });
export const jsonUpstream = (body, status, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export const completed = (interaction = {}) => ({
  event_type: "interaction.completed",
  interaction: {
    status: "completed",
    usage: {
      total_input_tokens: 11,
      total_cached_tokens: 2,
      total_output_tokens: 7,
      total_thought_tokens: 3,
      total_tokens: 21,
    },
    ...interaction,
  },
});

export const textStep = (index, text) => ({
  event_type: "step.start",
  index,
  step: { type: "model_output", content: [{ text }] },
});

export const toolTurn = [
  { event_type: "step.start", index: 0, step: { type: "thought", summary: [{ text: "plan " }] } },
  {
    event_type: "step.delta",
    index: 0,
    delta: { type: "thought_summary", content: { text: "more" } },
  },
  {
    event_type: "step.delta",
    index: 0,
    delta: { type: "thought_signature", signature: "thoughtSig" },
  },
  { event_type: "step.stop", index: 0 },
  textStep(1, "Hel"),
  { event_type: "step.delta", index: 1, delta: { type: "text", text: "lo" } },
  { event_type: "step.stop", index: 1 },
  {
    event_type: "step.start",
    index: 2,
    step: { type: "function_call", id: "call-1", name: "lookup", signature: "ownSig" },
  },
  { event_type: "step.delta", index: 2, delta: { type: "arguments_delta", arguments: '{"city":' } },
  { event_type: "step.delta", index: 2, delta: { type: "arguments_delta", arguments: '"Paris"}' } },
  { event_type: "step.stop", index: 2 },
  completed(),
];

export const streamTurn = [
  { event_type: "step.start", index: 0, step: { type: "thought", summary: [{ text: "plan " }] } },
  {
    event_type: "step.delta",
    index: 0,
    delta: { type: "thought_summary", content: { text: "more" } },
  },
  textStep(1, "Hel"),
  { event_type: "step.delta", index: 1, delta: { type: "text", text: "lo" } },
  completed(),
];

export const lookupCall = {
  functionCall: { id: "call-1", name: "lookup", args: { city: "Paris" } },
  thoughtSignature: "gaip1:thoughtSig:ownSig",
};

export const userBody = (text = "hi") => ({ contents: [{ role: "user", parts: [{ text }] }] });

export const run = (overrides = {}) =>
  executor.execute({ model: MODEL, body: userBody(), stream: true, credentials, ...overrides });

export const parseChunks = (text) =>
  text
    .split("\n\n")
    .filter(Boolean)
    .map((frame) => JSON.parse(frame.replace(/^data: /, "")));

export const readChunks = async (response) => parseChunks(await response.text());
export const partsOf = (chunks) => chunks.flatMap((chunk) => chunk.candidates[0].content.parts);

export const sentRequest = () => {
  const [url, init] = fetchMock.mock.calls[0];
  return { url, headers: init.headers, body: JSON.parse(init.body) };
};
