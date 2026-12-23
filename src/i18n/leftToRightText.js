import { DEFAULT_LOCALE } from "./config";

const MARK = "data-left-to-right-text";
const RIGHT_TO_LEFT_LETTER = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
const LATIN_WORDS = /\p{Script=Latin}.*(\s|[.!?…:)]$)|\s.*\p{Script=Latin}/su;
const FIRST_WORD = /[^\s·•|,;:–—←\u200f]/u;
const TRAILING_SEPARATORS = /[\s·•|–—←\u200f]+$/u;
const LEFT_ARROW = "\u200f←";
const STARTS_WITH_ARROW = /^\s*[→←]/u;
const ENDS_WITH_ARROW = /[→←]\s*$/u;
const RIGHT_ARROW_AT_AN_END = /(?<=^\s*)→|→(?=\s*$)/gu;
const ISOLATE = { opening: "\u2066", closing: "\u2069" };
const LEFT_TO_RIGHT_MARKS = { opening: "\u200e", closing: "\u200e" };

const pageIsRightToLeft = () => document.documentElement.dir === "rtl";

function startsParagraph(element) {
  const { display, unicodeBidi } = getComputedStyle(element);
  return (
    !["inline", "contents"].includes(display) ||
    ["isolate", "isolate-override", "plaintext"].includes(unicodeBidi)
  );
}

function paragraphAround(node) {
  let element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  while (element && !startsParagraph(element)) element = element.parentElement;
  return element;
}

function textsAndBreaksIn(paragraph) {
  const walker = document.createTreeWalker(
    paragraph,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) => {
      if (node.nodeType === Node.TEXT_NODE || node.nodeName === "BR")
        return NodeFilter.FILTER_ACCEPT;
      return startsParagraph(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    },
  );
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  return nodes;
}

function textsJoinedByArrows(texts, wording) {
  const paths = [];
  let previous = "";
  for (const text of texts) {
    const words = wording.get(text);
    if (!words.trim()) continue;
    if (previous && (ENDS_WITH_ARROW.test(previous) || STARTS_WITH_ARROW.test(words)))
      paths.at(-1).push(text);
    else paths.push([text]);
    previous = words;
  }
  return paths;
}

function turnArrowsOfTranslatedPaths(texts, wording, staysUntranslated) {
  for (const path of textsJoinedByArrows(texts, wording)) {
    if (!path.some((text) => RIGHT_TO_LEFT_LETTER.test(wording.get(text)))) continue;
    for (const text of path)
      if (!staysUntranslated(text))
        wording.set(text, wording.get(text).replace(RIGHT_ARROW_AT_AN_END, LEFT_ARROW));
  }
}

function leftToRightRuns(nodes, wording) {
  const runs = [[]];
  for (const node of nodes) {
    const words = wording.get(node);
    if (words === undefined || RIGHT_TO_LEFT_LETTER.test(words)) {
      runs.push([]);
      continue;
    }
    if (words.trimStart().startsWith(LEFT_ARROW)) runs.push([]);
    runs.at(-1).push(node);
    if (words.trimEnd().endsWith(LEFT_ARROW)) runs.push([]);
  }
  return runs;
}

function characterAt(position, run, wording) {
  let index = position;
  for (const text of run) {
    const { length } = wording.get(text);
    if (index < length) return { text, index };
    index -= length;
  }
}

function insert(character, { text, index }, wording) {
  const words = wording.get(text);
  wording.set(text, words.slice(0, index) + character + words.slice(index));
}

function keepInOrder(run, wording, staysUntranslated) {
  const sentence = run.map((text) => wording.get(text)).join("");
  const start = sentence.search(FIRST_WORD);
  const end = sentence.replace(TRAILING_SEPARATORS, "").length;
  if (start < 0 || !LATIN_WORDS.test(sentence.slice(start, end))) return;

  const first = characterAt(start, run, wording);
  const last = characterAt(end - 1, run, wording);
  const firstCanChange = !staysUntranslated(first.text);
  const lastCanChange = !staysUntranslated(last.text);
  const { opening, closing } = firstCanChange && lastCanChange ? ISOLATE : LEFT_TO_RIGHT_MARKS;
  if (lastCanChange) insert(closing, { text: last.text, index: last.index + 1 }, wording);
  if (firstCanChange) insert(opening, first, wording);
}

function arrange(paragraph, { translationOf, staysUntranslated }) {
  const nodes = textsAndBreaksIn(paragraph);
  const texts = nodes.filter((node) => node.nodeType === Node.TEXT_NODE);
  const wording = new Map(texts.map((text) => [text, translationOf(text)]));
  const sentence = [...wording.values()].join("");
  const followsThePage = getComputedStyle(paragraph).direction === "rtl";
  const mixed = RIGHT_TO_LEFT_LETTER.test(sentence);
  if (followsThePage && mixed) {
    turnArrowsOfTranslatedPaths(texts, wording, staysUntranslated);
    for (const run of leftToRightRuns(nodes, wording)) keepInOrder(run, wording, staysUntranslated);
  }
  return { paragraph, wording, leftToRight: followsThePage && !mixed && sentence.trim() !== "" };
}

function reorderLaidOutTextByChangingLanguageBriefly(paragraphs) {
  const ownLanguages = paragraphs.map((paragraph) => paragraph.getAttribute("lang"));
  for (const paragraph of paragraphs) paragraph.setAttribute("lang", DEFAULT_LOCALE);
  for (const paragraph of paragraphs) void getComputedStyle(paragraph).unicodeBidi;
  paragraphs.forEach((paragraph, index) => {
    const ownLanguage = ownLanguages[index];
    if (ownLanguage === null) paragraph.removeAttribute("lang");
    else paragraph.setAttribute("lang", ownLanguage);
  });
}

function updateMarks(arranged) {
  const newlyMarked = arranged
    .filter(({ paragraph, leftToRight }) => leftToRight && !paragraph.hasAttribute(MARK))
    .map(({ paragraph }) => paragraph);
  for (const { paragraph, leftToRight } of arranged) paragraph.toggleAttribute(MARK, leftToRight);
  reorderLaidOutTextByChangingLanguageBriefly(newlyMarked);
}

export function wordingInReadingOrder(texts, changedNodes, translation) {
  if (!pageIsRightToLeft()) return texts.map((text) => [text, translation.translationOf(text)]);

  const paragraphs = new Set([...texts, ...changedNodes].map(paragraphAround));
  const arranged = [...paragraphs]
    .filter((paragraph) => paragraph && !paragraph.matches("script, style"))
    .map((paragraph) => arrange(paragraph, translation));
  updateMarks(arranged);
  return arranged.flatMap(({ wording }) => [...wording]);
}

export function unmarkLeftToRightText() {
  for (const paragraph of document.querySelectorAll(`[${MARK}]`)) paragraph.removeAttribute(MARK);
}
