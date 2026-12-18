import { describe, it, expect } from "vite-plus/test";
import { cleanJSONSchemaForAntigravity } from "../../open-sse/translator/formats/gemini.js";

const UNSUPPORTED_KEYS = [
  "optional",
  "~optional",
  "errorMessage",
  "errorMessages",
  "markdownDescription",
  "minProperties",
  "maxProperties",
];

function walkSchemas(node, visitor) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return;
  visitor(node);
  if (node.properties && typeof node.properties === "object") {
    for (const child of Object.values(node.properties)) walkSchemas(child, visitor);
  }
  if (node.items && typeof node.items === "object") walkSchemas(node.items, visitor);
}

describe("cleanJSONSchemaForAntigravity", () => {
  it.each(UNSUPPORTED_KEYS)(
    "strips unsupported annotation keyword %s at any depth while keeping valid descriptions",
    (badKey) => {
      const schema = {
        type: "object",
        description: "A valid tool",
        [badKey]: "root-bad",
        required: ["name"],
        properties: {
          name: { type: "string", description: "Entity name", [badKey]: "prop-bad" },
          tags: {
            type: "array",
            [badKey]: "arr-bad",
            items: {
              type: "object",
              [badKey]: "item-bad",
              properties: {
                key: { type: "string", [badKey]: "leaf-bad" },
              },
            },
          },
        },
      };
      const cleaned = cleanJSONSchemaForAntigravity(structuredClone(schema));
      walkSchemas(cleaned, (node) => {
        expect(node).not.toHaveProperty(badKey);
      });
      expect(cleaned.description).toBe("A valid tool");
      expect(cleaned.required).toEqual(["name"]);
      expect(cleaned.properties.name.description).toBe("Entity name");
    },
  );

  it.each(["string", "boolean", "number", "integer"])(
    "strips items from %s scalars, strips properties/required from arrays, and defaults empty items to string",
    (scalarType) => {
      const schema = {
        type: "object",
        properties: {
          scalar: { type: scalarType, items: { type: "string" } },
          list: {
            type: "array",
            items: { type: ["null", "boolean", "object", "array", "number", "string"], items: {} },
            properties: { foo: { type: "string" } },
            required: ["foo"],
          },
          emptyItems: { type: "array", items: {} },
        },
      };
      const cleaned = cleanJSONSchemaForAntigravity(structuredClone(schema));
      expect(cleaned.properties.scalar).not.toHaveProperty("items");
      expect(cleaned.properties.list).not.toHaveProperty("properties");
      expect(cleaned.properties.list).not.toHaveProperty("required");
      expect(cleaned.properties.list.items.type).toBe("string");
      expect(cleaned.properties.list.items).not.toHaveProperty("items");
      expect(cleaned.properties.emptyItems.items.type).toBe("string");
      expect(cleaned.properties.emptyItems.items).not.toHaveProperty("properties");
    },
  );

  it("unwraps nullable anyOf into the non-null type", () => {
    const nullable = cleanJSONSchemaForAntigravity({
      type: "object",
      properties: {
        opt: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
    });
    expect(nullable.properties.opt.type).toBe("string");
    expect(nullable.properties.opt).not.toHaveProperty("anyOf");
  });
});
