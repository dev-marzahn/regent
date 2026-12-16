import { describe, expect, it } from "vite-plus/test";
import "../translator/registerAll.js";
import { openaiResponsesToOpenAIResponse } from "../../open-sse/translator/response/openai-responses.js";
import { initState, translateResponse } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import {
  CLAUDE_BLOCK,
  CLAUDE_DELTA,
  CLAUDE_EVENT,
  RESPONSES_EVENT,
} from "../../open-sse/translator/schema/index.js";

function summaryDelta(delta, fields = {}) {
  return {
    type: RESPONSES_EVENT.REASONING_SUMMARY_TEXT_DELTA,
    delta,
    ...fields,
  };
}

function collectChatReasoning(events) {
  const state = {};
  const chunks = [];
  for (const event of events) {
    const out = openaiResponsesToOpenAIResponse(event, state);
    if (out) chunks.push(out);
  }
  return chunks.map((chunk) => chunk.choices?.[0]?.delta?.reasoning_content || "").join("");
}

describe("openaiResponsesToOpenAIResponse reasoning summary parts", () => {
  it("separates two summary parts of one reasoning item with a blank line", () => {
    const reasoning = collectChatReasoning([
      summaryDelta("**A**", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("**B**", { item_id: "rs_1", summary_index: 1 }),
    ]);

    expect(reasoning).toBe("**A**\n\n**B**");
  });

  it("separates reasoning summary parts from different item_ids with a blank line", () => {
    const reasoning = collectChatReasoning([
      summaryDelta("**A**", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("**B**", { item_id: "rs_2", summary_index: 0 }),
    ]);

    expect(reasoning).toBe("**A**\n\n**B**");
  });

  it("keeps multiple deltas of one summary part joined without a leading break", () => {
    const reasoning = collectChatReasoning([
      summaryDelta("**Plan", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("ning**", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta(" details", { item_id: "rs_1", summary_index: 0 }),
    ]);

    expect(reasoning).toBe("**Planning** details");
  });

  it("adds no extra break when the previous part already ends with a blank line", () => {
    const singleDeltaEnding = collectChatReasoning([
      summaryDelta("**A**\n\n", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("**B**", { item_id: "rs_1", summary_index: 1 }),
    ]);
    expect(singleDeltaEnding).toBe("**A**\n\n**B**");

    const splitDeltaEnding = collectChatReasoning([
      summaryDelta("**A**\n", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("\n", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("**B**", { item_id: "rs_1", summary_index: 1 }),
    ]);
    expect(splitDeltaEnding).toBe("**A**\n\n**B**");
  });

  it("still adds a blank line when the previous part ends with a single newline or text after a newline", () => {
    const singleNewlineEnding = collectChatReasoning([
      summaryDelta("**A**", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("\n", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("**B**", { item_id: "rs_1", summary_index: 1 }),
    ]);
    expect(singleNewlineEnding).toBe("**A**\n\n\n**B**");

    const newlineFollowedByText = collectChatReasoning([
      summaryDelta("**A**\n", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("detail", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("**B**", { item_id: "rs_1", summary_index: 1 }),
    ]);
    expect(newlineFollowedByText).toBe("**A**\ndetail\n\n**B**");
  });

  it("adds no extra break when the new part delta already starts with a newline", () => {
    const reasoning = collectChatReasoning([
      summaryDelta("**A**", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("\n**B**", { item_id: "rs_1", summary_index: 1 }),
    ]);

    expect(reasoning).toBe("**A**\n**B**");
  });

  it("ignores empty deltas so an empty first part adds no leading break to the next part", () => {
    const reasoning = collectChatReasoning([
      summaryDelta("", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("**B**", { item_id: "rs_1", summary_index: 1 }),
    ]);

    expect(reasoning).toBe("**B**");
  });

  it("streams deltas missing item_id or summary_index without throwing", () => {
    expect(collectChatReasoning([summaryDelta("**A**"), summaryDelta("**B**")])).toBe("**A****B**");

    expect(
      collectChatReasoning([
        summaryDelta("**A**", { item_id: "rs_1", summary_index: 0 }),
        summaryDelta(" mid"),
        summaryDelta(" end", { item_id: "rs_1", summary_index: 0 }),
        summaryDelta("**B**", { item_id: "rs_1", summary_index: 1 }),
      ]),
    ).toBe("**A** mid end\n\n**B**");

    expect(
      collectChatReasoning([
        summaryDelta("**A**", { summary_index: 0 }),
        summaryDelta("**B**", { summary_index: 1 }),
      ]),
    ).toBe("**A**\n\n**B**");

    expect(
      collectChatReasoning([
        summaryDelta("**A**", { item_id: "rs_1" }),
        summaryDelta("**B**", { item_id: "rs_2" }),
      ]),
    ).toBe("**A**\n\n**B**");

    expect(
      collectChatReasoning([
        summaryDelta(null, { item_id: "rs_1", summary_index: 0 }),
        summaryDelta(42, { item_id: "rs_1", summary_index: 0 }),
        summaryDelta("**B**", { item_id: "rs_1", summary_index: 1 }),
      ]),
    ).toBe("**B**");
  });

  it("ignores unknown event types that carry a delta field", () => {
    const out = openaiResponsesToOpenAIResponse(
      { type: "response.unknown.delta", item_id: "rs_1", summary_index: 0, delta: "**A**" },
      {},
    );

    expect(out).toBeNull();
  });

  it("streams two summary parts as one Claude thinking block separated by a blank line", () => {
    const state = initState(FORMATS.CLAUDE);
    const events = [
      summaryDelta("**A**", { item_id: "rs_1", summary_index: 0 }),
      summaryDelta("**B**", { item_id: "rs_1", summary_index: 1 }),
    ];

    const out = [];
    for (const event of events) {
      for (const chunk of translateResponse(
        FORMATS.OPENAI_RESPONSES,
        FORMATS.CLAUDE,
        event,
        state,
      )) {
        out.push(chunk);
      }
    }
    for (const chunk of translateResponse(FORMATS.OPENAI_RESPONSES, FORMATS.CLAUDE, null, state)) {
      out.push(chunk);
    }

    const thinkingStarts = out.filter(
      (chunk) =>
        chunk?.type === CLAUDE_EVENT.CONTENT_BLOCK_START &&
        chunk?.content_block?.type === CLAUDE_BLOCK.THINKING,
    );
    expect(thinkingStarts).toHaveLength(1);

    const thinkingText = out
      .filter(
        (chunk) =>
          chunk?.type === CLAUDE_EVENT.CONTENT_BLOCK_DELTA &&
          chunk?.delta?.type === CLAUDE_DELTA.THINKING,
      )
      .map((chunk) => chunk.delta.thinking)
      .join("");
    expect(thinkingText).toBe("**A**\n\n**B**");
  });
});
