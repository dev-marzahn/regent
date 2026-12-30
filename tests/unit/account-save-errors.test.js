// @vitest-environment happy-dom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  button,
  click,
  dialog,
  failure,
  host,
  open,
  pick,
  serveProviderPages,
  server,
  settle,
  type,
  unreachable,
} from "./helpers/providerPage.js";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }) }));
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));

const REFUSED = "Couldn't save the account. Try again.";
const UNANSWERED = "Regent didn't answer, so the change may not be saved. Try again.";
const REASON = "Not a provider slug: x";

const account = (id, name, priority) => ({
  id,
  name,
  priority,
  provider: "openrouter",
  authType: "apikey",
  isActive: true,
  providerSpecificData: { tlsImpersonation: { browser: "chrome", os: "macos" } },
});
const refusedWith = (body, status = 400) => new Response(body, { status });
const refusedFor = (error) => refusedWith(JSON.stringify({ error }));

serveProviderPages();

beforeEach(async () => {
  server.connections = [account("first", "First account", 1), account("second", "Second", 2)];
  await open("openrouter");
});

const edit = (index) =>
  click(host.querySelectorAll('button[aria-label="Edit account"]').item(index));
const field = (label) =>
  [...dialog().querySelectorAll("label")].find((l) => l.textContent.startsWith(label)).control;
const flip = (label) => click(dialog().querySelector(`[role=switch][aria-label="${label}"]`));
const save = () => click(button("Save", dialog()));

function holdAnswer() {
  const held = Promise.withResolvers();
  server.failing = () => held.promise;
  return (answer) => act(async () => held.resolve(answer));
}

async function failToSave() {
  server.failing = () => refusedFor(REASON);
  await edit(0);
  await save();
  expect(failure()).toBe(REASON);
}

describe("Saving an account in the Edit dialog", () => {
  it.each([
    ["the server's reason", () => refusedFor(REASON), REASON],
    ["a refusal without a reason", () => refusedWith("{}"), REFUSED],
    ["a refusal that isn't JSON", () => refusedWith("<html>", 502), REFUSED],
    ["a refusal whose body is null", () => refusedWith("null", 500), REFUSED],
    ["no answer", unreachable, UNANSWERED],
  ])("shows %s and keeps what was entered", async (_case, answer, message) => {
    server.failing = answer;
    await edit(0);
    await type(field("Name"), "Renamed");
    await save();

    expect(failure()).toBe(message);
    expect(field("Name").value).toBe("Renamed");
    expect(button("Save", dialog()).disabled).toBe(false);
  });

  it.each([
    ["a field", () => type(field("Priority"), "7")],
    ["a choice", () => pick("Browser", "firefox")],
    ["the fingerprint switch", () => flip("Browser TLS fingerprint")],
    ["the routing switch", () => flip("Fall back to other providers")],
  ])("drops the error when %s is edited", async (_case, change) => {
    await failToSave();
    await change();
    expect(failure()).toBeUndefined();
  });

  it("drops the error when Save is pressed again, before the new key is checked", async () => {
    await edit(0);
    await type(field("API Key"), "invented");
    server.failing = (sent) => (sent.name ? refusedFor(REASON) : null);
    await save();
    expect(failure()).toBe(REASON);

    const answerKeyCheck = holdAnswer();
    await save();
    expect(failure()).toBeUndefined();
    server.failing = unreachable;
    await answerKeyCheck(refusedFor(REASON));
    expect(failure()).toBe(UNANSWERED);
  });

  it("opens without the error after it was closed", async () => {
    await failToSave();
    await click(button("Cancel", dialog()));
    await edit(0);
    expect(failure()).toBeUndefined();
  });

  it.each([
    ["the same account", 0],
    ["another account", 1],
  ])("keeps a late answer out of a dialog opened since for %s", async (_case, reopened) => {
    for (const answer of [refusedFor(REASON), Response.json({})]) {
      const answerSave = holdAnswer();
      await edit(0);
      await save();
      await click(button("Cancel", dialog()));
      await edit(reopened);
      await type(field("Name"), "Typed since");
      await answerSave(answer);
      await settle(() => {});

      expect(failure()).toBeUndefined();
      expect(field("Name").value).toBe("Typed since");
      expect(button("Save", dialog()).disabled).toBe(false);
      await click(button("Cancel", dialog()));
    }
  });

  it("closes once saved, also when the accounts can't be reloaded", async () => {
    await edit(0);
    const serve = fetch;
    vi.stubGlobal("fetch", (url, init) =>
      init?.method === "PUT" ? serve(url, init) : unreachable(),
    );
    await save();
    await settle(() => expect(dialog()).toBeNull());
  });
});
