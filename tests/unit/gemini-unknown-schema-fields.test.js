import { describe, it, expect } from "vite-plus/test";
import { cleanJSONSchemaForAntigravity } from "../../open-sse/translator/formats/gemini.js";
import { openaiToGeminiCLIRequest } from "../../open-sse/translator/request/openai-to-gemini.js";

describe("cleanJSONSchemaForAntigravity strips non-standard annotation keywords", () => {
  it("strips optional, ~optional, errorMessage, errorMessages, markdownDescription, minProperties, and maxProperties from emitted schemas", () => {
    const schema = {
      type: "object",
      optional: true,
      "~optional": true,
      errorMessage: "invalid object",
      errorMessages: { required: "missing" },
      markdownDescription: "formatted docs",
      minProperties: 1,
      maxProperties: 5,
      properties: {
        name: {
          type: "string",
          optional: false,
          errorMessage: "must be string",
          markdownDescription: "user name",
        },
      },
      required: ["name"],
    };
    expect(cleanJSONSchemaForAntigravity(schema)).toEqual({
      type: "object",
      properties: {
        name: { type: "string" },
      },
      required: ["name"],
    });
  });
});

describe("cleanJSONSchemaForAntigravity strips errorMessage recursively (#4283)", () => {
  it("keeps schema keywords as parameter names without leaking unknown schema fields", () => {
    const schema = {
      type: "object",
      unknownKeyword: true,
      properties: {
        type: { type: "string" },
        required: { type: "string" },
        items: { type: "integer" },
        properties: { type: "boolean" },
        "x-option": { type: "string" },
      },
      required: ["type", "required", "items", "properties", "x-option", "missing", "items"],
    };
    expect(cleanJSONSchemaForAntigravity(structuredClone(schema))).toEqual({
      type: "object",
      properties: schema.properties,
      required: ["type", "required", "items", "properties", "x-option"],
    });
  });

  it("normalizes nested branches and drops malformed required values", () => {
    const schema = {
      type: "array",
      items: { anyOf: [
        { type: "null" },
        { allOf: [
          { properties: { first: { description: "Inferred scalar" } }, required: ["first", "missing"] },
          { properties: { second: { type: "string", required: ["invalid"] } } },
        ] },
      ] },
      required: "invalid",
    };
    expect(cleanJSONSchemaForAntigravity(schema)).toEqual({
      type: "array",
      items: {
        type: "object",
        properties: { first: { type: "string", description: "Inferred scalar" }, second: { type: "string" } },
        required: ["first"],
      },
    });
  });

  it("drops a non-array required value on an object", () => {
    const schema = { type: "object", properties: { value: { type: "number" } }, required: "value" };
    expect(cleanJSONSchemaForAntigravity(schema)).toEqual({ type: "object", properties: { value: { type: "number" } } });
  });

  it("emits valid Gemini declarations for nested MCP tool parameters", () => {
    const request = openaiToGeminiCLIRequest("gemini-4-hydrogen", {
      messages: [{ role: "user", content: "Choose a value" }],
      tools: [{
        type: "function",
        function: {
          name: "ask_user",
          parameters: {
            type: "object",
            properties: {
              requestedSchema: {
                type: "object",
                properties: { required: { type: "array", items: { type: "string", unknownKeyword: true } } },
                required: ["required", "missing"],
              },
            },
          },
        },
      }],
    }, true);
    const [tool] = request.tools[0].functionDeclarations;
    expect(tool.parameters.properties.requestedSchema).toEqual({
      type: "object",
      properties: { required: { type: "array", items: { type: "string" } } },
      required: ["required"],
    });
  });

  it("strips top-level errorMessage", () => {
    const schema = {
      type: "object",
      properties: {
        code: { type: "integer" }
      },
      errorMessage: "Invalid input"
    };
    const result = cleanJSONSchemaForAntigravity(structuredClone(schema));
    expect(result).not.toHaveProperty("errorMessage");
  });

  it("strips errorMessage nested inside array items", () => {
    const schema = {
      type: "object",
      properties: {
        tags: {
          type: "array",
          items: {
            type: "string",
            errorMessage: "Must be a non-empty string"
          }
        }
      }
    };
    const result = cleanJSONSchemaForAntigravity(structuredClone(schema));
    expect(result.properties.tags.items).not.toHaveProperty("errorMessage");
  });

  it("strips markdownDescription from nested property", () => {
    const schema = {
      type: "object",
      properties: {
        name: {
          type: "string",
          markdownDescription: "The **name** of the resource"
        }
      }
    };
    const result = cleanJSONSchemaForAntigravity(structuredClone(schema));
    expect(result.properties.name).not.toHaveProperty("markdownDescription");
  });

  it("strips minProperties / maxProperties", () => {
    const schema = {
      type: "object",
      minProperties: 1,
      maxProperties: 10,
      properties: { x: { type: "string" } }
    };
    const result = cleanJSONSchemaForAntigravity(structuredClone(schema));
    expect(result).not.toHaveProperty("minProperties");
    expect(result).not.toHaveProperty("maxProperties");
  });

  it("strips ~optional from root, nested properties, and nested array items", () => {
    const schema = {
      type: "object",
      "~optional": true,
      required: ["name"],
      properties: {
        name: {
          type: "string",
          description: "Entity name"
        },
        metadata: {
          type: "object",
          "~optional": true,
          properties: {
            tags: {
              type: "array",
              "~optional": true,
              items: {
                type: "object",
                "~optional": true,
                properties: {
                  key: { type: "string", "~optional": false },
                  value: { type: "string", "~optional": true }
                }
              }
            }
          }
        }
      }
    };
    const result = cleanJSONSchemaForAntigravity(structuredClone(schema));
    expect(result).not.toHaveProperty("~optional");
    expect(result.required).toEqual(["name"]);
    expect(result.properties.name.type).toBe("string");
    expect(result.properties.name.description).toBe("Entity name");
    expect(result.properties.metadata).not.toHaveProperty("~optional");
    expect(result.properties.metadata.properties.tags).not.toHaveProperty("~optional");
    expect(result.properties.metadata.properties.tags.items).not.toHaveProperty("~optional");
    expect(result.properties.metadata.properties.tags.items.properties.key).not.toHaveProperty("~optional");
    expect(result.properties.metadata.properties.tags.items.properties.key.type).toBe("string");
    expect(result.properties.metadata.properties.tags.items.properties.value).not.toHaveProperty("~optional");
    expect(result.properties.metadata.properties.tags.items.properties.value.type).toBe("string");
  });

  it("leaves other valid fields intact", () => {
    const schema = {
      type: "object",
      description: "A valid tool",
      properties: {
        n: { type: "number", description: "A number" }
      }
    };
    const result = cleanJSONSchemaForAntigravity(structuredClone(schema));
    expect(result.description).toBe("A valid tool");
    expect(result.properties.n.description).toBe("A number");
  });
});
