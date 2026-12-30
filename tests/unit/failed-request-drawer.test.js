// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { RequestDrawer } from "@/app/(dashboard)/dashboard/usage/live/RequestDrawer";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root;

async function openDrawer(status, detail) {
  const host = document.body.appendChild(document.createElement("div"));
  vi.stubGlobal("fetch", async () => Response.json(detail));
  root = createRoot(host);
  const item = { id: "r1", model: "m", provider: "demo", status, logged: true };
  await act(async () =>
    root.render(
      createElement(RequestDrawer, {
        item: { ...item, timestamp: "2026-01-01T12:00:00.000Z", inTokens: 0, outTokens: 0 },
        surfaceRef: { current: null },
        findReturnTarget: () => null,
        onClose: () => {},
        onStep: () => {},
        position: "1 of 1",
      }),
    ),
  );
}

async function openDetails(status, response) {
  await openDrawer(status, { response });
  await vi.waitFor(() => expect(document.body.textContent).toContain("Client response"));
  const { textContent } = document.body;
  return [textContent.split("Client request")[0], textContent.split("Client response")[1]];
}

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it.each([
  [
    "in its stream",
    { error: "Overloaded", status: 503, content: "The gates", type: "streaming" },
    "The gates",
  ],
  ["before its stream", { error: "Overloaded", status: 503, thinking: null }, "Overloaded"],
])("a request that failed %s shows the provider's error", async (_when, response, inReply) => {
  const [summary, reply] = await openDetails("error", response);

  expect(summary).toContain("Failed");
  expect(summary).toMatch(/503\s*Overloaded/);
  expect(reply).toContain(inReply);
});

it.each([
  ["encrypted-endpoint", "ok", 200, "This request went to an encrypted endpoint"],
  ["encrypted-combo", "error", 503, "This request's route contains an encrypted endpoint"],
])(
  "the content of a request saved as %s is replaced by the reason",
  async (contentNotSaved, status, code, reason) => {
    await openDrawer(status, {
      request: { model: "m", stream: true },
      response: { status: code },
      contentNotSaved,
    });

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        `${reason}, so Regent didn't save the prompt, the reply or any error text.`,
      ),
    );
    expect(document.body.textContent).toContain("First token");
    expect(document.body.textContent).not.toMatch(/Client request|Regent headers/);
  },
);
