import { describe, it, expect } from "vite-plus/test";
import { sourceFiles, sourceOf } from "./helpers/sourceFiles.js";

const oldGuidance = "This is the only time you will see this key. Store it securely.";
const guidance = "Store this key securely. You can view or copy it later from the API Keys list.";
const gatehouse = sourceOf(
  import.meta.glob("../../src/app/*/dashboard/endpoint/gatehouse/Gatehouse.tsx", { query: "?raw" }),
);
const literals = sourceFiles(
  import.meta.glob("../../public/i18n/literals/*.json", { query: "?raw" }),
);

describe("API key visibility guidance", () => {
  it("tells the creator the key stays available in the list", () => {
    const dialog = gatehouse.match(/function CreateKey[\s\S]*?<\/Dialog>/)?.[0];
    expect(dialog).toBeDefined();
    expect(dialog).toContain("view or copy it later from the key list");
    expect(gatehouse).not.toContain(oldGuidance);
  });

  it.each(["fa", "id", "km", "pt-BR", "th", "zh-CN"])(
    "updates the existing %s translation without retaining the one-time claim",
    (locale) => {
      const { source } = literals.find(({ file }) => file.endsWith(`/${locale}.json`));
      const translations = JSON.parse(source);
      expect(translations).not.toHaveProperty(oldGuidance);
      expect(translations[guidance]).toEqual(expect.any(String));
      expect(translations[guidance].trim()).not.toBe("");
      expect(translations[guidance]).not.toBe(guidance);
    },
  );
});
