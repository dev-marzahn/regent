export function formatReasoningSummaryDelta(data, state) {
  if (typeof data.delta !== "string" || !data.delta) return "";

  const tail = state.reasoningSummaryTail || "";
  const hasPartId = data.item_id != null || data.summary_index != null;
  const partChanged =
    hasPartId &&
    state.reasoningSummaryPart !== undefined &&
    (data.item_id !== state.reasoningSummaryPart.itemId ||
      data.summary_index !== state.reasoningSummaryPart.summaryIndex);

  const needsBreak = partChanged && tail !== "\n\n" && !data.delta.startsWith("\n");
  const delta = needsBreak ? `\n\n${data.delta}` : data.delta;

  if (hasPartId) {
    state.reasoningSummaryPart = { itemId: data.item_id, summaryIndex: data.summary_index };
  }
  state.reasoningSummaryTail = (tail + delta).slice(-2);
  return delta;
}
