import { expect, it, vi } from "vite-plus/test";
import { toProviderConnectionResponse } from "@/lib/providerConnectionResponse.js";
import { getExecutor } from "../../open-sse/executors/index.js";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchMock }));

it("does not return Google AI plan private key material in provider responses", () => {
  const response = toProviderConnectionResponse({
    provider: "google-ai-plan",
    providerSpecificData: { dpopJwk: { d: "private-material", kty: "EC" }, plan: "ultra" },
  });
  expect(response.providerSpecificData.plan).toBe("ultra");
  expect(JSON.stringify(response)).not.toContain("private-material");
});

it.each([
  ["opencode-go", "muse-ember-1.1-free", true],
  ["opencode-go", "muse-ember-1.1-free(high)", true],
  ["opencode-go", "glm-5.2", false],
  ["openai", "muse-ember-1.1-free", false],
])("handles stop for %s/%s", async (provider, model, rejectsStop) => {
  const stop = ["</s>", "<|user|>"];
  const messages = [{ role: "user", content: "say hello" }];
  fetchMock
    .mockReset()
    .mockResolvedValue(
      Response.json({ choices: [{ message: { role: "assistant", content: "hello" } }] }),
    );
  const result = await getExecutor(provider).execute({
    model,
    body: { model, messages, stop },
    stream: false,
    credentials: { apiKey: "test-key", connectionId: "demo", rawHeaders: {} },
  });
  expect(result.response.status).toBe(200);
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, request] = fetchMock.mock.calls[0];
  if (provider === "opencode-go")
    expect(url).toBe("https://opencode.ai/inference/go/openai/v1/chat/completions");
  const sent = JSON.parse(request.body);
  expect(sent.messages).toEqual(messages);
  if (rejectsStop) expect(sent).not.toHaveProperty("stop");
  else expect(sent.stop).toEqual(stop);
});
