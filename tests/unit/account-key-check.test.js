// @vitest-environment happy-dom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { POST as testAccount } from "@/app/api/providers/[id]/test/route.js";
import {
  button,
  click,
  dialog,
  failure,
  host,
  open,
  refused,
  server,
  serveProviderPages,
  settle,
  type,
  unreachable,
} from "./helpers/providerPage.js";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("@/app/api/providers/[id]/test/testUtils.js", () => ({
  testSingleConnection: async () => ({
    valid: false,
    error: WRONG_ADDRESS,
    testedAt: "2026-01-01T10:00:00.000Z",
  }),
}));

const CUSTOM_ANTHROPIC = "anthropic-compatible-demo";
const WRONG_ADDRESS =
  "Key not checked: 404 from https://gateway.example/v1/messages. Check the base URL.";
const OLDER_ERROR = "Rate limit reached";
const NEWER_ERROR = "Quota used up";

let answerCheck;
let answerTest;
let checkedKeys;

serveProviderPages();

beforeEach(() => {
  answerCheck = () => Response.json({ valid: false, error: WRONG_ADDRESS });
  answerTest = answerCheck;
  checkedKeys = [];
  const servePage = globalThis.fetch;
  vi.stubGlobal("fetch", (url, init) => {
    if (url === "/api/providers/validate") {
      checkedKeys.push(JSON.parse(init.body).apiKey);
      return answerCheck();
    }
    return url === "/api/providers/demo/test" ? answerTest() : servePage(url, init);
  });
});

const openAccount = async (provider, account = {}) => {
  server.nodes = [{ id: CUSTOM_ANTHROPIC, type: "anthropic-compatible", name: "Gateway" }];
  server.connections = [
    { id: "demo", provider, authType: "apikey", name: "Demo", priority: 1, ...account },
  ];
  await open(provider);
  await settle(() => expect(editAccount()).toBeTruthy());
};
const editAccount = () => host.querySelector("button[aria-label='Edit account']");
const openDialog = {
  Add: () => click(button("Add key", host)),
  Edit: () => click(editAccount()),
};
const keyField = () => dialog().querySelector("input[type=password]");
const badge = () =>
  [...dialog().querySelectorAll("span")].find((span) =>
    ["Valid", "Invalid", "Failed"].includes(span.textContent),
  );
const check = async (key) => {
  await type(keyField(), key);
  await click(button("Check", dialog()));
};
const comesBefore = (a, b) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const heldAnswer = () => {
  const { promise, resolve } = Promise.withResolvers();
  return { reply: () => promise, release: (body) => resolve(Response.json(body)) };
};

describe.each(["Add", "Edit"])("the key check in the %s dialog", (name) => {
  it("says below the key why a custom Anthropic provider's check failed", async () => {
    await openAccount(CUSTOM_ANTHROPIC);
    await openDialog[name]();
    await check("sk-demo");

    expect(badge().textContent).toBe("Failed");
    expect(failure()).toBe(WRONG_ADDRESS);
    const note = dialog().querySelector("[role=alert]");
    const nextField = [...dialog().querySelectorAll("input, [role=switch]")].find((control) =>
      comesBefore(keyField(), control),
    );
    expect(comesBefore(keyField(), badge())).toBe(true);
    expect(comesBefore(badge(), note)).toBe(true);
    expect(comesBefore(note, nextField)).toBe(true);
  });

  it("shows only the badge when Regent doesn't answer", async () => {
    answerCheck = unreachable;
    await openAccount(CUSTOM_ANTHROPIC);
    await openDialog[name]();
    await check("sk-demo");

    expect(badge().textContent).toBe("Failed");
    expect(failure()).toBeUndefined();
  });

  it("keeps another provider's failure to its badge", async () => {
    await openAccount("openai");
    await openDialog[name]();
    await check("sk-demo");

    expect(badge().textContent).toBe("Invalid");
    expect(dialog().textContent).not.toContain(WRONG_ADDRESS);
  });

  it("drops the result when the key is edited", async () => {
    await openAccount(CUSTOM_ANTHROPIC);
    await openDialog[name]();
    await check("sk-demo");
    await type(keyField(), "sk-demo-2");

    expect(badge()).toBeUndefined();
    expect(failure()).toBeUndefined();
  });

  it("drops the result when the next check starts", async () => {
    await openAccount(CUSTOM_ANTHROPIC);
    await openDialog[name]();
    await check("sk-demo");
    const second = heldAnswer();
    answerCheck = second.reply;
    await click(button("Check", dialog()));

    expect(badge()).toBeUndefined();
    expect(failure()).toBeUndefined();
    second.release({ valid: true });
    await settle(() => expect(badge().textContent).toBe("Valid"));
  });

  const saveWhileAnEarlierKeyIsChecked = async () => {
    const earlier = heldAnswer();
    const saved = heldAnswer();
    server.failing = refused;
    answerCheck = earlier.reply;
    await openAccount("openai");
    await openDialog[name]();
    await type(dialog().querySelector("input:not([type=password])"), "Demo");
    await check("sk-old");
    await type(keyField(), "sk-new");
    answerCheck = saved.reply;
    await click(button("Save", dialog()));
    return { earlier, saved };
  };

  it("stays checking the saved key when an earlier key's answer comes first", async () => {
    const { earlier, saved } = await saveWhileAnEarlierKeyIsChecked();
    await act(async () => earlier.release({ valid: true }));

    expect(button("Checking", dialog())).toBeTruthy();
    saved.release({ valid: false });
    await settle(() => expect(badge()?.textContent).toBe("Invalid"));
  });

  it("keeps the saved key's failure when an earlier key's answer comes last", async () => {
    const { earlier, saved } = await saveWhileAnEarlierKeyIsChecked();
    saved.release({ valid: false });
    await settle(() => expect(badge()?.textContent).toBe("Invalid"));
    await act(async () => earlier.release({ valid: true }));

    expect(badge()?.textContent).toBe("Invalid");
  });
});

describe("saving an edited key", () => {
  it("checks the key again after an earlier one passed", async () => {
    answerCheck = () => Response.json({ valid: true });
    await openAccount("openai");
    await openDialog.Edit();
    await check("sk-old");
    expect(badge().textContent).toBe("Valid");
    await type(keyField(), "sk-new");
    expect(badge()).toBeUndefined();
    await click(button("Save", dialog()));

    expect(checkedKeys).toEqual(["sk-old", "sk-new"]);
  });

  it("checks the key again when an earlier key passes only after the edit", async () => {
    const first = heldAnswer();
    answerCheck = first.reply;
    await openAccount("openai");
    await openDialog.Edit();
    await check("sk-old");
    await type(keyField(), "sk-new");
    first.release({ valid: true });
    await settle(() => expect(button("Check", dialog()).textContent).not.toContain("Checking"));
    expect(badge()).toBeUndefined();
    answerCheck = () => Response.json({ valid: false });
    await click(button("Save", dialog()));

    expect(checkedKeys).toEqual(["sk-old", "sk-new"]);
  });
});

describe("an account's row after Test one by one", () => {
  const testOneByOne = async () => {
    await click(button("Test one by one", host));
    await settle(() => expect(button("Test one by one", host)).toBeTruthy());
  };
  const tag = () => host.querySelector(".cf-tag");
  const occurrences = (text) => host.textContent.split(text).length - 1;

  it.each([true, false])("shows the message once, with isActive %s", async (isActive) => {
    await openAccount("openai", { isActive, lastError: OLDER_ERROR });
    await testOneByOne();

    expect(tag().textContent).toBe("failed");
    expect(occurrences(WRONG_ADDRESS)).toBe(1);
    expect(host.querySelector(`[title="${WRONG_ADDRESS}"]`)).toBeTruthy();
    expect(occurrences(OLDER_ERROR)).toBe(0);
  });

  it("shows only the tag when Regent doesn't answer", async () => {
    answerTest = unreachable;
    await openAccount("openai", { lastError: OLDER_ERROR });
    expect(occurrences(OLDER_ERROR)).toBe(1);
    await testOneByOne();

    expect(tag().textContent).toBe("failed");
    expect(host.textContent).not.toContain("Failed to fetch");
    expect(occurrences(OLDER_ERROR)).toBe(0);
  });

  const answered = () => testAccount(new Request("http://localhost"), { params: { id: "demo" } });
  const refetchWith = async (account) => {
    Object.assign(server.connections[0], account);
    await click(editAccount());
    await click(button("Save", dialog()));
    await settle(() => expect(dialog()).toBeNull());
  };

  it.each([
    ["answered", answered],
    ["didn't answer", unreachable],
  ])("shows an error saved later when Regent %s the test", async (_, answer) => {
    answerTest = answer;
    await openAccount("openai", {
      lastError: OLDER_ERROR,
      lastErrorAt: "2026-01-01T09:00:00.000Z",
    });
    await testOneByOne();
    await refetchWith({ lastError: NEWER_ERROR, lastErrorAt: "2026-01-01T10:00:01.000Z" });

    expect(occurrences(NEWER_ERROR)).toBe(1);
    expect(occurrences(WRONG_ADDRESS)).toBe(0);
  });

  it("keeps the message over the text the test itself saved", async () => {
    answerTest = answered;
    await openAccount("openai");
    await testOneByOne();
    await refetchWith({ lastError: OLDER_ERROR, lastErrorAt: "2026-01-01T09:59:59.000Z" });

    expect(occurrences(WRONG_ADDRESS)).toBe(1);
    expect(occurrences(OLDER_ERROR)).toBe(0);
  });
});
