import { describe, expect, it } from "vite-plus/test";
import { VertexExecutor } from "../../open-sse/executors/vertex.js";

describe("VertexExecutor URL and header routing", () => {
  it.each([false, true])(
    "uses the configured global location for API-key connections (stream=%s)",
    (stream) => {
      const url = new URL(
        new VertexExecutor().buildUrl("gemini-4-argon", stream, 0, {
          apiKey: "test-key",
          providerSpecificData: { projectId: "test-project", location: "global" },
        }),
      );
      expect(url.hostname).toBe("aiplatform.googleapis.com");
      expect(url.pathname).toBe(
        `/v1/projects/test-project/locations/global/publishers/google/models/gemini-4-argon:${stream ? "streamGenerateContent" : "generateContent"}`,
      );
      expect(url.searchParams.get("key")).toBe("test-key");
      expect(url.searchParams.get("alt")).toBe(stream ? "sse" : null);
    },
  );

  it("defaults scoped API-key connections to global, honors explicit regions, and preserves projectless endpoints", () => {
    const executor = new VertexExecutor();

    expect(
      new URL(
        executor.buildUrl("gemini-4-argon", false, 0, {
          apiKey: "test-key",
          providerSpecificData: { projectId: "test-project" },
        }),
      ).pathname,
    ).toContain("/projects/test-project/locations/global/");

    expect(
      new URL(
        executor.buildUrl("gemini-2.5-flash", false, 0, {
          apiKey: "test-key",
          providerSpecificData: { projectId: "test-project", location: "eu" },
        }),
      ).pathname,
    ).toContain("/locations/eu/");

    expect(executor.buildUrl("gemini-2.5-flash", false, 0, { apiKey: "test-key" })).toBe(
      "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent?key=test-key",
    );
  });

  it("preserves OAuth regional routing, bearer auth, global-only defaults, and partner endpoints", () => {
    const executor = new VertexExecutor();
    const credentials = {
      accessToken: "test-token",
      providerSpecificData: { projectId: "test-project", location: "us-central1" },
    };
    const url = new URL(executor.buildUrl("gemini-2.5-flash", false, 0, credentials));
    expect(url.pathname).toContain("/locations/us-central1/");
    expect(url.searchParams.has("key")).toBe(false);
    expect(executor.buildHeaders(credentials, false).Authorization).toBe("Bearer test-token");

    expect(
      new URL(
        executor.buildUrl("gemini-4-argon", false, 0, {
          accessToken: "test-token",
          providerSpecificData: { projectId: "test-project" },
        }),
      ).pathname,
    ).toContain("/locations/global/");

    expect(
      new VertexExecutor("vertex-partner").buildUrl("partner-model", false, 0, {
        apiKey: "test-key",
        providerSpecificData: { projectId: "test-project", location: "eu" },
      }),
    ).toBe(
      "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/endpoints/openapi/chat/completions?key=test-key",
    );
  });
});
