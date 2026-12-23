// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { initRuntimeI18n, reloadTranslations } from "../../src/i18n/runtime.js";

const ARABIC = {
  Active: "نشط",
  Retry: "أعد المحاولة",
  "Pick a model": "gpt-4o هو النموذج",
};
const ENGLISH_PAGE =
  '<p id="counted"><b>8</b> accounts counted.</p>' +
  '<p id="translated">Pick a model</p>' +
  '<p id="mixed">Nothing came back. <a>Retry</a></p>' +
  '<p id="pieces"><a>Active</a> · <b>8</b> of <i data-i18n-skip="">9</i> accounts<b>.</b></p>' +
  '<p id="lines"><a>Retry</a><br>First line.<br>Second line.</p>' +
  '<p id="value"><a>Active</a> <b>gpt-4o</b></p>' +
  '<p id="secret"><a>Active</a> · <i data-i18n-skip="">my secret key</i></p>' +
  '<p id="endsInValue"><a>Active</a> · <b>8</b> accounts use <i data-i18n-skip="">my key</i></p>' +
  '<p id="startsInValue"><a>Active</a> · <i data-i18n-skip="">my key</i> is used<b>.</b></p>' +
  '<div id="tagged">Demo voice <p>Active</p></div>' +
  '<p id="ownLanguage" lang="fr">Demo voice</p>' +
  '<p id="command">Run <code>npx regent start</code> first. <a>Retry</a></p>' +
  '<p id="menuPath">Open the menu → <b>Active</b> → <b>Reset the password</b>.</p>' +
  '<p id="untranslatedPath"><a>Retry</a> <b>User Settings</b> → <b>Applications</b></p>' +
  '<p id="tokens"><a>Active</a> · <b>1.2k</b> <i>→</i> <b>340</b></p>';

const paragraph = (id) => document.getElementById(id);
const text = (id) => paragraph(id).textContent;
const isMarked = (id) => paragraph(id).hasAttribute("data-left-to-right-text");

class ReferenceThatSurvivesGarbageCollection {
  #target;
  constructor(target) {
    this.#target = target;
  }
  deref() {
    return this.#target;
  }
}

beforeEach(async () => {
  vi.stubGlobal("WeakRef", ReferenceThatSurvivesGarbageCollection);
  vi.stubGlobal("fetch", async () => Response.json(ARABIC));
  document.head.innerHTML =
    "<style>[dir=rtl] * { direction: rtl } b, i, a, code { display: inline } p { display: block } code { unicode-bidi: isolate }</style>";
  document.body.innerHTML = ENGLISH_PAGE;
  document.cookie = "locale=ar";
  await initRuntimeI18n();
});

afterEach(() => {
  document.body.replaceChildren();
  document.cookie = "locale=; max-age=0";
  vi.unstubAllGlobals();
});

it("reads untranslated text from the left and leaves translated sentences alone", () => {
  expect(isMarked("counted")).toBe(true);
  expect(text("counted")).toBe("8 accounts counted.");
  expect(isMarked("translated")).toBe(false);
  expect(text("translated")).toBe("gpt-4o هو النموذج");
});

it("leaves a translated tag inside an untranslated label in the page's language", () => {
  expect(isMarked("tagged")).toBe(true);
  const tag = paragraph("tagged").querySelector("p");
  expect(tag.textContent).toBe("نشط");
  expect(tag.closest("[lang]")).toBe(document.documentElement);
  expect(document.documentElement.lang).toBe("ar");
});

it("keeps the language an untranslated text already names", () => {
  expect(isMarked("ownLanguage")).toBe(true);
  expect(paragraph("ownLanguage").lang).toBe("fr");
});

it("keeps an untranslated sentence together beside translated words", () => {
  expect(isMarked("mixed")).toBe(false);
  expect(text("mixed")).toBe("\u2066Nothing came back.\u2069 أعد المحاولة");
  expect(text("pieces")).toBe("نشط · \u20668 of 9 accounts.\u2069");
});

it("keeps each line of an untranslated text in order", () => {
  expect(text("lines")).toBe("أعد المحاولة\u2066First line.\u2069\u2066Second line.\u2069");
});

it("adds nothing to a value or command that would be copied with it", () => {
  expect(text("value")).toBe("نشط gpt-4o");
  expect(text("secret")).toBe("نشط · my secret key");
  expect(paragraph("command").querySelector("code").textContent).toBe("npx regent start");
  expect(text("command")).toBe("\u2066Run npx regent start first.\u2069 أعد المحاولة");
});

it("keeps the number and full stop of a sentence that starts or ends in a value", () => {
  expect(text("endsInValue")).toBe("نشط · \u200e8 accounts use my key");
  expect(text("startsInValue")).toBe("نشط · my key is used.\u200e");
});

it("turns every arrow of a menu path that has a translated word", () => {
  expect(text("menuPath")).toBe(
    "\u2066Open the menu\u2069 \u200f← نشط \u200f← \u2066Reset the password.\u2069",
  );
});

it("keeps the arrows of an untranslated path and between values beside translated words", () => {
  expect(text("untranslatedPath")).toBe("أعد المحاولة \u2066User Settings → Applications\u2069");
  expect(text("tokens")).toBe("نشط · \u20661.2k → 340\u2069");
});

it("follows a text that changes after the page has loaded", async () => {
  const count = paragraph("counted").querySelector("b").firstChild;
  count.nodeValue = "Retry";
  await vi.waitFor(() =>
    expect(text("counted")).toBe("أعد المحاولة \u2066accounts counted.\u2069"),
  );
  count.nodeValue = "9";
  await vi.waitFor(() => expect(text("counted")).toBe("9 accounts counted."));
  expect(isMarked("counted")).toBe(true);
});

it("arranges the whole sentence again when translated words come and go", async () => {
  const link = document.createElement("a");
  link.textContent = "Retry";
  paragraph("counted").append(link);
  await vi.waitFor(() =>
    expect(text("counted")).toBe("\u20668 accounts counted.\u2069أعد المحاولة"),
  );
  expect(isMarked("counted")).toBe(false);

  link.remove();
  await vi.waitFor(() => expect(text("counted")).toBe("8 accounts counted."));
  expect(isMarked("counted")).toBe(true);
});

it("leaves nothing behind in a left-to-right language", async () => {
  document.cookie = "locale=en";
  await reloadTranslations();
  expect(document.body.innerHTML).toBe(ENGLISH_PAGE);
});
