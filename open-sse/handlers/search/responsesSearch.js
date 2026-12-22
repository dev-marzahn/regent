const listOf = (value) => (Array.isArray(value) ? value : []);

const toCitation = (source) => (typeof source === "string" ? { url: source } : source);

const citedPages = (textPart) =>
  listOf(textPart.annotations).map((annotation) => annotation?.url_citation ?? annotation);

function firstPerUrl(citations) {
  const byUrl = new Map();
  for (const citation of citations) {
    if (citation?.url && !byUrl.has(citation.url)) byUrl.set(citation.url, citation);
  }
  return [...byUrl.values()];
}

function extractAnswer(data) {
  const items = listOf(data?.output).filter(Boolean);
  const textParts = items
    .flatMap((item) => listOf(item.content))
    .filter((part) => part?.type === "output_text");

  const outputSources = [
    ...items.flatMap((item) => [...listOf(item.results), ...listOf(item.action?.sources)]),
    ...textParts.flatMap(citedPages),
  ];
  const citations = firstPerUrl(outputSources);

  return {
    text: textParts.map((part) => part.text ?? "").join(""),
    citations: citations.length ? citations : firstPerUrl(listOf(data?.citations).map(toCitation)),
    tokens: data?.usage?.total_tokens || 0,
  };
}

export function responsesSearch(endpoint, requestOptions = {}) {
  return {
    endpoint: () => endpoint,
    buildBody: (query, model) => ({
      model,
      input: query,
      tools: [{ type: "web_search" }],
      ...requestOptions,
    }),
    buildHeaders: (token) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    }),
    extractAnswer,
  };
}
