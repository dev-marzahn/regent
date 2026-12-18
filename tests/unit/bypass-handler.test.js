import { expect, it } from "vite-plus/test";
import { handleBypassRequest } from "../../open-sse/utils/bypassHandler.js";

const titlePrompt = "Please write a 5-10 word title for the following conversation:";
const quote = `Explain this log: ${titlePrompt}`;

function bypass(messages, filterNaming = false) {
  return handleBypassRequest({ messages, stream: false }, "demo", "claude-cli", filterNaming);
}

it.each([
  ["string", quote],
  ["text block", [{ type: "text", text: quote }]],
])("routes a quoted title prompt in a %s and subsequent turns upstream", (_, content) => {
  const messages = [{ role: "user", content }];
  expect(bypass(messages)).toBeNull();
  expect(
    bypass([
      ...messages,
      { role: "assistant", content: "A title request." },
      { role: "user", content: "Continue" },
    ]),
  ).toBeNull();
});

it("routes title generation upstream", () => {
  expect(bypass([{ role: "user", content: `${titlePrompt}\nFix the parser` }])).toBeNull();
});

it.each(["Warmup", "count"])("answers %s locally", async (content) => {
  const { response } = bypass([{ role: "user", content }]);
  expect((await response.json()).choices[0].message.content).toBe(
    "CLI Command Execution: Clear Terminal",
  );
});

it("answers topic naming locally only when enabled", async () => {
  const messages = [
    { role: "system", content: "Return isNewTopic and title" },
    { role: "user", content: "Fix the parser today" },
  ];
  expect(bypass(messages)).toBeNull();
  const { response } = bypass(messages, true);
  expect(JSON.parse((await response.json()).choices[0].message.content)).toEqual({
    isNewTopic: true,
    title: "Fix the parser",
  });
});
