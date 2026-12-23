import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  ALL_ASSETS,
  FONT_ASSETS,
  PIN_FILE,
  TOKENS_ASSET,
  checkDesignAssets,
  readPin,
  updateDesignAssets,
} from "../../scripts/design-tokens.mjs";
import { sourceOf } from "./helpers/sourceFiles.js";

const REPO_ROOT = join(import.meta.dirname, "../..");
const REPO = "dev-marzahn/elizabeth-design";
const SAMPLE_CSS_V1 = `:root {
  --accent: #a44964;
  --bg: #fbf8f4;
}

.dark {
  --accent: #e596ad;
  --bg: #121110;
}
`;
const SAMPLE_CSS_V2 = `:root {
  --accent: #9f4460;
  --bg: #fbf8f4;
}

.dark {
  --accent: #e596ad;
  --bg: #121110;
}
`;

const tempDirs = [];

function createTempRoot() {
  const dir = mkdtempSync(join(tmpdir(), "regent-design-tokens-"));
  tempDirs.push(dir);
  return dir;
}

function buildFixtures(ref, css) {
  const map = new Map();
  map.set(`${REPO}/${ref}/${TOKENS_ASSET.source}`, Buffer.from(css, "utf8"));
  for (const asset of FONT_ASSETS) {
    map.set(`${REPO}/${ref}/${asset.source}`, Buffer.from(`${asset.source}@${ref}`, "utf8"));
  }
  return map;
}

function createFakeFetch(fixturesByRef, { failSource = "" } = {}) {
  return async (url) => {
    const parsed = new URL(url);
    const key = parsed.pathname.replace(/^\//, "");
    if (failSource && key.endsWith(`/${failSource}`)) {
      return new Response("Not Found", { status: 404 });
    }
    const body = fixturesByRef.get(key);
    if (!body) {
      return new Response("Not Found", { status: 404 });
    }
    return new Response(body, { status: 200 });
  };
}

function seedLocalFiles(rootDir, ref, css) {
  writeFileSync(join(rootDir, PIN_FILE), `${JSON.stringify({ repo: REPO, ref }, null, 2)}\n`);
  const tokensPath = join(rootDir, TOKENS_ASSET.local);
  mkdirSync(dirname(tokensPath), { recursive: true });
  writeFileSync(tokensPath, css, "utf8");
  for (const asset of FONT_ASSETS) {
    const localPath = join(rootDir, asset.local);
    mkdirSync(dirname(localPath), { recursive: true });
    writeFileSync(localPath, `${asset.source}@${ref}`, "utf8");
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("design tokens sync and drift check", () => {
  it("passes when local tokens and bundled fonts match the pinned revision", async () => {
    const rootDir = createTempRoot();
    seedLocalFiles(rootDir, "2e489ba", SAMPLE_CSS_V1);
    const fetchImpl = createFakeFetch(buildFixtures("2e489ba", SAMPLE_CSS_V1));

    const result = await checkDesignAssets({ rootDir, fetchImpl });

    expect(result).toEqual({ ok: true, ref: "2e489ba" });
  });

  it("fails naming the first differing token and pin when a token value is hand-edited", async () => {
    const rootDir = createTempRoot();
    seedLocalFiles(rootDir, "2e489ba", SAMPLE_CSS_V1);
    writeFileSync(
      join(rootDir, TOKENS_ASSET.local),
      SAMPLE_CSS_V1.replace("--accent: #a44964;", "--accent: #123456;"),
      "utf8",
    );
    const fetchImpl = createFakeFetch(buildFixtures("2e489ba", SAMPLE_CSS_V1));

    const result = await checkDesignAssets({ rootDir, fetchImpl });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("2e489ba");
    expect(result.message).toContain("--accent");
    expect(result.message).toContain(":root");
  });

  it("fails naming a missing or unexpected token in elizabeth.css", async () => {
    const rootDir = createTempRoot();
    seedLocalFiles(rootDir, "2e489ba", SAMPLE_CSS_V1);
    const fetchImpl = createFakeFetch(buildFixtures("2e489ba", SAMPLE_CSS_V1));

    writeFileSync(
      join(rootDir, TOKENS_ASSET.local),
      SAMPLE_CSS_V1.replace("  --bg: #121110;\n", ""),
      "utf8",
    );
    const missing = await checkDesignAssets({ rootDir, fetchImpl });
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain("--bg");
    expect(missing.message).toContain(".dark");
    expect(missing.message).toContain("2e489ba");

    writeFileSync(
      join(rootDir, TOKENS_ASSET.local),
      SAMPLE_CSS_V1.replace("--bg: #121110;", "--bg: #121110;\n  --extra: #ffffff;"),
      "utf8",
    );
    const unexpected = await checkDesignAssets({ rootDir, fetchImpl });
    expect(unexpected.ok).toBe(false);
    expect(unexpected.message).toContain("--extra");
    expect(unexpected.message).toContain("2e489ba");
  });

  it("fails naming the token when a duplicate declaration is inserted before the original", async () => {
    const rootDir = createTempRoot();
    seedLocalFiles(rootDir, "2e489ba", SAMPLE_CSS_V1);
    const fetchImpl = createFakeFetch(buildFixtures("2e489ba", SAMPLE_CSS_V1));

    writeFileSync(
      join(rootDir, TOKENS_ASSET.local),
      SAMPLE_CSS_V1.replace("  --accent: #a44964;", "  --accent: #123456;\n  --accent: #a44964;"),
      "utf8",
    );
    const changedDuplicate = await checkDesignAssets({ rootDir, fetchImpl });
    expect(changedDuplicate.ok).toBe(false);
    expect(changedDuplicate.message).toContain("--accent");
    expect(changedDuplicate.message).toContain(":root");
    expect(changedDuplicate.message).toContain("2e489ba");

    writeFileSync(
      join(rootDir, TOKENS_ASSET.local),
      SAMPLE_CSS_V1.replace("  --accent: #a44964;", "  --accent: #a44964;\n  --accent: #a44964;"),
      "utf8",
    );
    const exactDuplicate = await checkDesignAssets({ rootDir, fetchImpl });
    expect(exactDuplicate.ok).toBe(false);
    expect(exactDuplicate.message).toContain("--bg");
    expect(exactDuplicate.message).toContain(":root");
    expect(exactDuplicate.message).toContain("2e489ba");
  });

  it("fails naming the file and pin when a bundled font or licence differs or is missing", async () => {
    const rootDir = createTempRoot();
    seedLocalFiles(rootDir, "2e489ba", SAMPLE_CSS_V1);
    const fetchImpl = createFakeFetch(buildFixtures("2e489ba", SAMPLE_CSS_V1));
    const fontAsset = FONT_ASSETS[1];

    writeFileSync(join(rootDir, fontAsset.local), Buffer.from("tampered-font"));
    const modified = await checkDesignAssets({ rootDir, fetchImpl });
    expect(modified.ok).toBe(false);
    expect(modified.message).toContain(fontAsset.local);
    expect(modified.message).toContain("2e489ba");

    rmSync(join(rootDir, fontAsset.local));
    const missing = await checkDesignAssets({ rootDir, fetchImpl });
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain(fontAsset.local);
    expect(missing.message).toContain("2e489ba");
  });

  it("updates tokens, fonts, licences, and pin together on success", async () => {
    const rootDir = createTempRoot();
    seedLocalFiles(rootDir, "2e489ba", SAMPLE_CSS_V1);
    const fetchImpl = createFakeFetch(buildFixtures("v100.0.0", SAMPLE_CSS_V2));

    const pin = await updateDesignAssets("v100.0.0", { rootDir, fetchImpl });

    expect(pin).toEqual({ repo: REPO, ref: "v100.0.0" });
    expect(readPin(rootDir)).toEqual({ repo: REPO, ref: "v100.0.0" });
    expect(readFileSync(join(rootDir, TOKENS_ASSET.local), "utf8")).toBe(SAMPLE_CSS_V2);
    for (const asset of FONT_ASSETS) {
      expect(readFileSync(join(rootDir, asset.local), "utf8")).toBe(`${asset.source}@v100.0.0`);
    }
  });

  it("leaves tokens, fonts, licences, and pin unchanged when a fetch fails", async () => {
    const rootDir = createTempRoot();
    seedLocalFiles(rootDir, "2e489ba", SAMPLE_CSS_V1);
    const fetchImpl = createFakeFetch(buildFixtures("v100.0.0", SAMPLE_CSS_V2), {
      failSource: "fonts/literata/web/Literata-Bold.woff2",
    });

    await expect(updateDesignAssets("v100.0.0", { rootDir, fetchImpl })).rejects.toThrow(
      /Literata-Bold\.woff2/,
    );

    expect(readPin(rootDir)).toEqual({ repo: REPO, ref: "2e489ba" });
    expect(readFileSync(join(rootDir, TOKENS_ASSET.local), "utf8")).toBe(SAMPLE_CSS_V1);
    for (const asset of FONT_ASSETS) {
      expect(readFileSync(join(rootDir, asset.local), "utf8")).toBe(`${asset.source}@2e489ba`);
    }
  });

  it("restores tokens, fonts, and pin when a rename fails mid-commit", async () => {
    const rootDir = createTempRoot();
    seedLocalFiles(rootDir, "2e489ba", SAMPLE_CSS_V1);
    const fetchImpl = createFakeFetch(buildFixtures("v100.0.0", SAMPLE_CSS_V2));
    let renameCalls = 0;
    const renameImpl = (from, to) => {
      renameCalls += 1;
      if (renameCalls === 5) {
        throw new Error("EACCES: simulated rename failure");
      }
      renameSync(from, to);
    };

    await expect(
      updateDesignAssets("v100.0.0", { rootDir, fetchImpl, renameImpl }),
    ).rejects.toThrow(/simulated rename failure/);

    expect(readPin(rootDir)).toEqual({ repo: REPO, ref: "2e489ba" });
    expect(readFileSync(join(rootDir, TOKENS_ASSET.local), "utf8")).toBe(SAMPLE_CSS_V1);
    for (const asset of FONT_ASSETS) {
      expect(readFileSync(join(rootDir, asset.local), "utf8")).toBe(`${asset.source}@2e489ba`);
    }
  });

  it("rejects invalid refs before fetching", async () => {
    const rootDir = createTempRoot();
    seedLocalFiles(rootDir, "2e489ba", SAMPLE_CSS_V1);
    let called = false;
    const fetchImpl = async () => {
      called = true;
      return new Response("", { status: 200 });
    };

    await expect(updateDesignAssets("../bad-ref", { rootDir, fetchImpl })).rejects.toThrow(
      /Invalid design-system ref/,
    );
    await expect(updateDesignAssets("bad\nref", { rootDir, fetchImpl })).rejects.toThrow(
      /Invalid design-system ref/,
    );
    expect(called).toBe(false);
  });

  it("ships every bundled font with its OFL licence and drops next/font/google", () => {
    const fontsCss = sourceOf(import.meta.glob("../../src/app/fonts.css", { query: "?raw" }));
    const fontUrls = [...fontsCss.matchAll(/url\("([^"]+)"\)/g)].map((match) => match[1]);
    expect(fontUrls.length).toBeGreaterThanOrEqual(8);

    for (const url of fontUrls) {
      const relativePath = join("public", url.replace(/^\//, ""));
      expect(existsSync(join(REPO_ROOT, relativePath))).toBe(true);
      expect(existsSync(join(REPO_ROOT, dirname(relativePath), "OFL.txt"))).toBe(true);
    }

    for (const asset of ALL_ASSETS) {
      expect(existsSync(join(REPO_ROOT, asset.local))).toBe(true);
    }

    const layout = sourceOf(import.meta.glob("../../src/app/layout.js", { query: "?raw" }));
    expect(layout).not.toContain("next/font/google");
  });
});
