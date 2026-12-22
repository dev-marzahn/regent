import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { ProviderLogo } from "@/ui/ProviderLogo";
import { launchUiBrowser } from "./helpers/uiBrowser.js";

const h = React.createElement;
const ICONS = path.resolve(import.meta.dirname, "../../public/providers");
const CUSTOM = "https://example.test/ollama.png";
const LOADABLE_IMAGE =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const SIZES = ["row", "tile", 14, 22];
const READABLE = 3;

const bundledIds = fs
  .readdirSync(ICONS)
  .filter((file) => file.endsWith(".png"))
  .map((file) => path.basename(file, ".png"));

function luminance(rgb) {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [dark, light] = [luminance(a), luminance(b)].toSorted((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

async function measureIcon(id, ground) {
  const { data, info } = await sharp(path.join(ICONS, `${id}.png`))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let mark = 0;
  let faint = 0;
  for (let at = 0; at < data.length; at += 4) {
    const alpha = data[at + 3] / 255;
    if (alpha < 0.5) continue;
    mark += 1;
    const shown = ground.map((channel, i) => data[at + i] * alpha + channel * (1 - alpha));
    if (contrast(shown, ground) < READABLE) faint += 1;
  }
  const square = Math.max(info.width, info.height) ** 2;
  return { clearShare: 1 - mark / square, faintShare: faint / mark };
}

const rgbOf = (color) => color.match(/\d+/g).slice(0, 3).map(Number);

async function iconsLostOn(ground) {
  const lost = [];
  for (const id of bundledIds) {
    const { clearShare, faintShare } = await measureIcon(id, ground);
    if (clearShare >= 0.4 && faintShare >= 2 / 3) lost.push(id);
  }
  return lost;
}

let ui;
let lostInDark;

beforeAll(async () => {
  ui = await launchUiBrowser();
  const { surface } = await showLogos("dark", "row");
  lostInDark = await iconsLostOn(rgbOf(surface));
});

afterAll(async () => {
  await ui?.close();
});

async function showLogos(theme, size) {
  const logos = [CUSTOM, ...bundledIds.map((id) => `/providers/${id}.png`)].map((src) =>
    h(ProviderLogo, { key: src, src, name: src, size }),
  );
  const page = await ui.openPage(renderToStaticMarkup(h("main", null, ...logos)), {
    rootClass: theme,
  });
  const { looks, insets, surface, inverse } = await page.evaluate(async (loadableImage) => {
    const main = document.querySelector("main");
    await Promise.all(
      [...main.querySelectorAll("img")].map((image) => {
        image.loading = "eager";
        image.src = loadableImage;
        return image.decode();
      }),
    );
    const looks = [...main.children].map((logo) => {
      const { backgroundColor, padding, width, height } = getComputedStyle(logo);
      return { backgroundColor, padding, width, height };
    });
    const insets = [...main.children].map((logo) => {
      const box = logo.getBoundingClientRect();
      const image = logo.querySelector("img").getBoundingClientRect();
      return Math.min(
        image.left - box.left,
        image.top - box.top,
        box.right - image.right,
        box.bottom - image.bottom,
      );
    });
    const colorOf = (token) => {
      main.style.backgroundColor = `var(${token})`;
      return getComputedStyle(main).backgroundColor;
    };
    return { looks, insets, surface: colorOf("--surface"), inverse: colorOf("--inverse") };
  }, LOADABLE_IMAGE);
  await page.context().close();
  const [custom, ...bundled] = looks;
  const [, ...bundledInsets] = insets;
  return {
    custom,
    bundled: new Map(bundledIds.map((id, i) => [id, bundled[i]])),
    insets: new Map(bundledIds.map((id, i) => [id, bundledInsets[i]])),
    surface,
    inverse,
  };
}

describe("provider logos in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each(SIZES)(
    "backs in dark exactly the icons whose mark is lost on the dark surface (%s)",
    async (size) => {
      const { custom, bundled, inverse } = await showLogos("dark", size);
      const backed = bundledIds.filter((id) => bundled.get(id).backgroundColor === inverse);
      expect(lostInDark).toContain("ollama");
      expect(backed).toEqual(lostInDark);
      for (const id of bundledIds) {
        if (!backed.includes(id)) expect(bundled.get(id), id).toEqual(custom);
      }
    },
  );

  it.each(SIZES)("keeps backed icons clear of their backing's edge in dark (%s)", async (size) => {
    const { insets } = await showLogos("dark", size);
    for (const id of lostInDark) expect(insets.get(id), id).toBeGreaterThan(0);
  });

  it.each(SIZES)("draws every logo alike in light (%s)", async (size) => {
    const { custom, bundled } = await showLogos("light", size);
    for (const [id, look] of bundled) expect(look, id).toEqual(custom);
  });

  it.each(SIZES)(
    "keeps the whole Ollama and ElevenLabs mark readable on its backing in dark (%s)",
    async (size) => {
      const { bundled } = await showLogos("dark", size);
      for (const id of ["ollama", "elevenlabs"]) {
        const backing = rgbOf(bundled.get(id).backgroundColor);
        expect((await measureIcon(id, backing)).faintShare, id).toBeLessThan(0.01);
      }
    },
  );
});
