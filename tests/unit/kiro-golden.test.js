import { afterEach, beforeEach, describe, it, vi } from "vite-plus/test";
import { describeKiroTools, orderKiroConversation } from "@regent/providers";
import { claudeToKiroRequest } from "../../open-sse/translator/request/claude-to-kiro.js";
import { openaiToKiroRequest } from "../../open-sse/translator/request/openai-to-kiro.js";
import { clearKiroSessionReplayStore } from "../../open-sse/utils/kiroSessionReplay.js";
import { clearSessionStore } from "../../open-sse/utils/sessionManager.js";
import { expectGoldenOutput, goldenFiles } from "./helpers/goldenFixtures.js";

function requestFrom(translate, { model, credentials, now, body }) {
  if (now) vi.setSystemTime(new Date(now));
  const { _toolNameMap: originalNames = new Map(), ...request } = translate(
    model,
    body,
    true,
    credentials,
  );
  return { request, originalNames: Object.fromEntries(originalNames) };
}

const PARTS = {
  "request-claude": (input) => requestFrom(claudeToKiroRequest, input),
  "request-chat": (input) => requestFrom(openaiToKiroRequest, input),
  conversation({ modelId, tools, turns }) {
    const ordered = orderKiroConversation(turns, modelId, describeKiroTools(tools));
    const { history, currentMessage, problems } = ordered;
    return { history, currentMessage, problems };
  },
  tools({ tools }) {
    const { specifications, originalNames } = describeKiroTools(tools);
    return { specifications, originalNames: Object.fromEntries(originalNames) };
  },
};

describe.each(Object.keys(PARTS))("Kiro golden fixtures: %s", (part) => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    clearKiroSessionReplayStore();
    clearSessionStore();
  });

  afterEach(() => vi.useRealTimers());

  it.each(goldenFiles(`kiro/${part}`))("%s", (file) =>
    expectGoldenOutput(`kiro/${part}`, file, PARTS[part]),
  );
});
