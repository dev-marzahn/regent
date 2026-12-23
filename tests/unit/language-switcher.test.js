// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import LanguageSwitcher from "../../src/shared/components/LanguageSwitcher.js";

let root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, options) => {
      if (url === "/api/locale") document.cookie = `locale=${JSON.parse(options.body).locale}`;
      return Response.json({});
    }),
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  document.cookie = "locale=; max-age=0";
  vi.unstubAllGlobals();
});

const showSwitcher = () => act(async () => root.render(h(LanguageSwitcher, { isOpen: true })));
const choose = (name) => act(async () => document.querySelector(`button[title="${name}"]`).click());

it("turns the page around as soon as another language is chosen, both ways", async () => {
  await showSwitcher();

  await choose("العربية");
  expect(document.documentElement).toMatchObject({ lang: "ar", dir: "rtl" });

  await choose("English");
  expect(document.documentElement).toMatchObject({ lang: "en", dir: "ltr" });
});

it("opens in English when the saved language can't be read", async () => {
  document.cookie = "locale=%ZZ";
  await showSwitcher();
  expect(document.querySelector('button[title="English"]').textContent).toContain("check");
});
