import { RESPONSES_ITEM } from "../schema/index.js";

function separatedPart(previous, text) {
  return previous && !previous.endsWith("\n\n") && !text.startsWith("\n") ? `\n\n${text}` : text;
}

export function formatReasoningSummaryDelta(data, state) {
  if (typeof data.delta !== "string" || !data.delta) return "";

  const tail = state.reasoningSummaryTail || "";
  const hasPartId = data.item_id != null || data.summary_index != null;
  const partChanged =
    hasPartId &&
    state.reasoningSummaryPart !== undefined &&
    (data.item_id !== state.reasoningSummaryPart.itemId ||
      data.summary_index !== state.reasoningSummaryPart.summaryIndex);

  const delta = partChanged ? separatedPart(tail, data.delta) : data.delta;

  if (hasPartId) {
    state.reasoningSummaryPart = { itemId: data.item_id, summaryIndex: data.summary_index };
  }
  state.reasoningSummaryTail = (tail + delta).slice(-2);
  return delta;
}

export function extractResponsesReasoningSummary(output) {
  if (!Array.isArray(output)) return "";
  let combined = "";
  for (const item of output) {
    if (item?.type !== RESPONSES_ITEM.REASONING || !Array.isArray(item.summary)) continue;
    for (const part of item.summary) {
      if (typeof part?.text !== "string" || part.text.length === 0) continue;
      combined += separatedPart(combined, part.text);
    }
  }
  return combined;
}
