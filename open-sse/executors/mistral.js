import { DefaultExecutor } from "./default.js";

export class MistralExecutor extends DefaultExecutor {
  constructor() {
    super("mistral");
  }

  transformRequest(model, body, stream, credentials) {
    const transformed = super.transformRequest(model, body, stream, credentials);
    if (!transformed || typeof transformed !== "object" || Array.isArray(transformed)) return transformed;
    const { metadata } = transformed;
    const meta = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
    if (meta.call_source != null && meta.call_source !== "") return transformed;
    return { ...transformed, metadata: { ...meta, call_source: "vibe_code" } };
  }
}
