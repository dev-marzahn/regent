// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { MediaDetail } from "@/app/(dashboard)/dashboard/media-providers/workbench/MediaDetail";
import {
  buildMediaProviders,
  kindById,
} from "@/app/(dashboard)/dashboard/media-providers/workbench/model";
import { buildProviders } from "@/app/(dashboard)/dashboard/providers/model";
import { CustomEndpointForm } from "@/app/(dashboard)/dashboard/providers/workbench/CustomEndpointForm";
import { ProviderDetail } from "@/app/(dashboard)/dashboard/providers/workbench/ProviderDetail";
import AddCustomEmbeddingModal from "@/shared/components/AddCustomEmbeddingModal";
import { useNotificationStore } from "@/store/notificationStore";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }) }));
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));

const KEY = "mDsvsWRpQ0rSFbyGYLOEmTHkFFMnFeYkfQJ1tXq0gGk";
const OTHER_KEY = "hSDwCYkwp1R0i33ctD73Wg2_Og0mOBr066SpjqqbTmo";
const NOT_A_KEY = "sk-not-a-public-key";
const NODES = "/api/provider-nodes";
const CHECK = `${NODES}/validate`;

const INVALID = "This isn't a public key.";
const UNDECRYPTABLE = "The server couldn't decrypt a test request made with this key.";
const HINT = "Never paste the private key.";
const REMOVAL = "requests to this endpoint go out unencrypted";

let root;
let nodes;
let sent;
let answer;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sent = [];
  nodes = [];
  answer = (_url, body) => Response.json({ node: { id: "n", name: "Box", ...body } });
  vi.stubGlobal("fetch", async (url, { method = "GET", body } = {}) => {
    if (method === "GET") return Response.json({ nodes, connections: [] });
    if (!url.startsWith(NODES)) return Response.json({});
    sent.push({ url, method, body: JSON.parse(body) });
    return answer(url, JSON.parse(body));
  });
  useNotificationStore.getState().clearAll();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const render = (element) => act(async () => root.render(element));
const click = (element) => act(async () => element.click());
const button = (label) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith(label));
const field = (label) =>
  [...document.querySelectorAll("label")].find((l) => l.textContent.startsWith(label)).control;
const keyField = () => field("Public key");
const type = (input, value) =>
  act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const leave = (input) =>
  act(async () => {
    input.focus();
    input.blur();
  });
const shown = () => {
  const page = document.body.cloneNode(true);
  page
    .querySelectorAll("[inert], [aria-hidden=true]:not(input)")
    .forEach((hidden) => hidden.remove());
  return page.textContent;
};
const toasts = () => useNotificationStore.getState().notifications.map(({ message }) => message);

const BOX = { name: "Box", prefix: "box", baseUrl: "https://box.example/v1" };
const NODE_TYPES = {
  "OpenAI-compatible": { id: "openai-compatible-chat-1", type: "openai-compatible" },
  "Anthropic-compatible": { id: "anthropic-compatible-1", type: "anthropic-compatible" },
  "custom embedding": { id: "custom-embedding-1", type: "custom-embedding" },
};

const actions = { testing: null, onTest() {}, onSetActive() {} };
let liveVersion = 0;
async function openPage(kind, encryptionPublicKey) {
  nodes = [{ ...BOX, ...NODE_TYPES[kind], encryptionPublicKey }];
  liveVersion += 1;
  const page =
    kind === "custom embedding"
      ? h(MediaDetail, {
          ...actions,
          p: buildMediaProviders("embedding", [], nodes).find(({ custom }) => custom),
          kind: kindById("embedding"),
          liveVersion,
          onSwitchKind() {},
          onEdited() {},
          onDeleted() {},
        })
      : h(ProviderDetail, {
          ...actions,
          p: buildProviders([], nodes).find(({ id }) => id === nodes[0].id),
          liveVersion,
          onClearCooldown: async () => {},
        });
  await render(page);
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(document.body.textContent).toContain("Accounts");
  });
}
async function openEditDialog(kind, encryptionPublicKey) {
  await openPage(kind, encryptionPublicKey);
  await click(button("Edit"));
}
const fillIn = async () => {
  await type(field("Name"), BOX.name);
  await type(field("Base URL"), BOX.baseUrl);
};

const CREATE_FORMS = {
  "OpenAI-compatible": async () => {
    await render(h(CustomEndpointForm, { flavor: "openai", onCreated() {} }));
    await fillIn();
    return { submit: "Create endpoint", check: "Test first" };
  },
  "Anthropic-compatible": async () => {
    await render(h(CustomEndpointForm, { flavor: "anthropic", onCreated() {} }));
    await fillIn();
    return { submit: "Create endpoint", check: "Test first" };
  },
  "custom embedding": async () => {
    await render(h(AddCustomEmbeddingModal, { isOpen: true, onClose() {} }));
    await fillIn();
    await type(field("Prefix"), BOX.prefix);
    await type(field("API Key (for Check)"), "invented");
    await type(field("Model ID (for Check)"), "m");
    return { submit: "Create", check: "Check" };
  },
};

describe.each(Object.keys(CREATE_FORMS))("creating an endpoint (%s)", (kind) => {
  it("saves the key without the spaces around it", async () => {
    const { submit } = await CREATE_FORMS[kind]();
    await type(keyField(), `  ${KEY} `);
    await click(button(submit));

    expect(sent[0]).toMatchObject({
      url: NODES,
      method: "POST",
      body: { type: NODE_TYPES[kind].type, encryptionPublicKey: KEY },
    });
  });

  it("sends nothing while the key is invalid and points to the field", async () => {
    const { submit, check } = await CREATE_FORMS[kind]();
    await type(keyField(), NOT_A_KEY);
    expect(shown()).not.toContain(INVALID);

    for (const label of [submit, check]) {
      await click(button(label));
      expect(document.activeElement).toBe(keyField());
      expect(shown()).toContain(INVALID);
      await type(keyField(), `${NOT_A_KEY} ${label}`);
      expect(shown()).not.toContain(INVALID);
      expect(shown()).toContain(HINT);
    }
    await leave(keyField());
    expect(shown()).toContain(INVALID);
    expect(sent).toEqual([]);
  });

  it("checks with the key and shows a failure about it at the field alone", async () => {
    const { check } = await CREATE_FORMS[kind]();
    await type(keyField(), KEY);
    answer = () =>
      Response.json({ valid: false, error: "server text", keyProblem: "undecryptable" });
    await click(button(check));

    expect(sent[0]).toMatchObject({ url: CHECK, body: { encryptionPublicKey: KEY } });
    expect(shown()).toContain(UNDECRYPTABLE);
    expect(shown()).not.toContain("server text");

    answer = () => Response.json({ valid: false, error: "API key unauthorized" });
    await click(button(check));
    expect(shown()).toContain("API key unauthorized");
    expect(shown()).toContain(HINT);
  });
});

const CHECK_FORMS = {
  ...CREATE_FORMS,
  "edit dialog": async () => {
    await openEditDialog("OpenAI-compatible");
    await type(field("API Key (for Check)"), "invented");
    return { submit: "Save", check: "Check" };
  },
};
const PASSED = /Valid|looks good/;

describe.each(Object.keys(CHECK_FORMS))("the result of a check (%s)", (form) => {
  it("goes away when the next check refuses an invalid key", async () => {
    const { check } = await CHECK_FORMS[form]();
    await type(keyField(), KEY);
    answer = () => Response.json({ valid: true });
    await click(button(check));
    expect(shown()).toMatch(PASSED);

    await type(keyField(), NOT_A_KEY);
    await click(button(check));
    expect(shown()).toContain(INVALID);
    expect(shown()).not.toMatch(PASSED);
  });

  it("isn't shown for a key that wasn't checked", async () => {
    const { check } = await CHECK_FORMS[form]();
    await type(keyField(), KEY);
    answer = () => Response.json({ valid: true });
    await click(button(check));
    await type(keyField(), OTHER_KEY);
    expect(shown()).not.toMatch(PASSED);

    const { promise, resolve } = Promise.withResolvers();
    answer = () => promise;
    await click(button(check));
    await type(keyField(), NOT_A_KEY);
    await leave(keyField());
    await act(async () =>
      resolve(Response.json({ valid: false, error: "server text", keyProblem: "undecryptable" })),
    );
    expect(button(check).disabled).toBe(false);
    expect(shown()).toContain(INVALID);
    expect(shown()).not.toMatch(/Invalid|server text|check failed/);
  });

  it("goes away with the explanation of a problem with the key", async () => {
    const { check, submit } = await CHECK_FORMS[form]();
    const failCheck = async () => {
      answer = () => Response.json({ valid: false, keyProblem: "undecryptable" });
      await click(button(check));
      expect(shown()).toContain(UNDECRYPTABLE);
    };
    await type(keyField(), KEY);
    await failCheck();
    await type(keyField(), OTHER_KEY);
    await type(keyField(), KEY);
    expect(shown()).not.toContain(UNDECRYPTABLE);
    expect(shown()).not.toContain("Invalid");

    await failCheck();
    answer = () => Response.json({ error: "Name is required" }, { status: 400 });
    await click(button(submit));
    expect(shown()).not.toContain(UNDECRYPTABLE);
    expect(shown()).not.toContain("Invalid");
  });
});

describe.each(Object.keys(NODE_TYPES))("an endpoint's page (%s)", (kind) => {
  it("shows the encryption, the key and what the host still sees", async () => {
    await openPage(kind, KEY);
    expect(shown()).toContain("Encrypted");
    expect(shown()).toContain("The host still sees the web address, the headers with the API key");
    expect(shown()).toContain(KEY);
  });

  it("shows nothing about encryption without a key", async () => {
    await openPage(kind);
    expect(shown()).not.toMatch(/encrypt/i);
  });

  it("says that requests fail with a saved key that isn't valid", async () => {
    await openEditDialog(kind, NOT_A_KEY);
    expect(shown()).toContain("The saved public key isn't valid");
    expect(shown()).not.toContain("Encrypted");
    expect(shown()).toContain(INVALID);
  });

  it("removes a saved key only after a warning, which Undo takes back", async () => {
    await openEditDialog(kind, KEY);
    expect(shown()).not.toContain(REMOVAL);

    await click(button("Remove"));
    expect(shown()).toContain(REMOVAL);
    await click(button("Undo"));
    expect(keyField().value).toBe(KEY);
    expect(shown()).not.toContain(REMOVAL);

    await type(keyField(), "");
    await click(button("Save without encryption"));
    expect(sent[0]).toMatchObject({
      url: `${NODES}/${NODE_TYPES[kind].id}`,
      method: "PUT",
      body: { encryptionPublicKey: "" },
    });
  });

  it("replaces a saved key without a warning", async () => {
    await openEditDialog(kind, KEY);
    await type(keyField(), OTHER_KEY);
    expect(shown()).not.toContain(REMOVAL);
    await click(button("Save"));
    expect(sent[0].body.encryptionPublicKey).toBe(OTHER_KEY);
  });

  it("keeps a typed key when the page refreshes behind the dialog", async () => {
    await openEditDialog(kind);
    await type(keyField(), KEY);
    await openPage(kind);
    expect(keyField().value).toBe(KEY);
  });

  it("keeps the dialog open with its values when a save fails", async () => {
    await openEditDialog(kind);
    await type(keyField(), KEY);

    answer = () => Response.json({ error: "Name is required" }, { status: 400 });
    await click(button("Save"));
    answer = () => Promise.reject(new TypeError("Failed to fetch"));
    await click(button("Save"));
    expect(toasts()).toEqual([
      "Name is required",
      "Regent didn't answer, so the change may not be saved. Reload the page to check.",
    ]);

    answer = () => Response.json({ error: "server text", keyProblem: "invalid" }, { status: 400 });
    await click(button("Save"));
    expect(toasts()).toHaveLength(2);
    expect(shown()).toContain(INVALID);
    expect(keyField().value).toBe(KEY);
  });
});

it.each([
  ["OpenAI-compatible", "Invalid"],
  ["Anthropic-compatible", "Failed"],
])(
  "Check in the edit dialog of %s uses the key and the API format, and shows %s",
  async (kind, badge) => {
    await openEditDialog(kind, KEY);
    await type(field("API Key (for Check)"), "invented");
    answer = () => Response.json({ valid: false, error: "server text", keyProblem: "unencrypted" });
    await click(button("Check"));

    const apiType = kind === "OpenAI-compatible" ? "chat" : undefined;
    expect(sent[0].url).toBe(CHECK);
    expect(sent[0].body).toMatchObject({ encryptionPublicKey: KEY });
    expect(sent[0].body.apiType).toBe(apiType);
    expect(shown()).toContain("The server's answer wasn't encrypted.");
    expect(shown()).toContain(badge);
    expect(shown()).not.toContain("server text");
  },
);

describe.each([
  ["the create form", CREATE_FORMS["Anthropic-compatible"], "Test first", "API key"],
  [
    "the edit dialog",
    async () => {
      await openEditDialog("Anthropic-compatible");
      await type(field("API Key (for Check)"), "invented");
    },
    "Check",
    "API Key (for Check)",
  ],
])("the check of an Anthropic endpoint in %s", (_, open, check, apiKeyLabel) => {
  const error = "Key not checked: 404 from https://box.example/v1/messages. Check the base URL.";
  const failed = () => Response.json({ valid: false, error });

  it("says why the key wasn't passed until the next check", async () => {
    await open();
    answer = failed;
    await click(button(check));
    expect(shown()).toContain(error);

    answer = () => Response.json({ valid: true });
    await click(button(check));
    expect(shown()).toMatch(PASSED);
    expect(shown()).not.toContain(error);
  });

  it.each([
    [apiKeyLabel, "invented-other"],
    ["Base URL", "https://other.example/v1"],
    ["Public key", KEY],
  ])("forgets its result when %s is edited", async (label, edited) => {
    await open();
    const before = field(label).value;
    answer = failed;
    await click(button(check));
    await type(field("Name"), "Renamed");
    expect(shown()).toContain(error);

    await type(field(label), edited);
    await type(field(label), before);
    expect(shown()).not.toMatch(/Failed|Key not checked/);
  });

  it.each([
    [apiKeyLabel, "invented-other"],
    ["Base URL", "https://other.example/v1"],
    ["Public key", OTHER_KEY],
  ])("ignores an answer that comes after %s was edited", async (label, edited) => {
    await open();
    await type(keyField(), KEY);
    const { promise, resolve } = Promise.withResolvers();
    answer = () => promise;
    await click(button(check));
    await type(field(label), edited);
    expect(button(check).disabled).toBe(false);

    await act(async () =>
      resolve(Response.json({ valid: false, error, keyProblem: "undecryptable" })),
    );
    expect(shown()).not.toMatch(/Failed|Key not checked/);
    expect(shown()).not.toContain(UNDECRYPTABLE);
  });
});

it("the check of an OpenAI endpoint keeps its result when the API key is edited", async () => {
  const { check } = await CREATE_FORMS["OpenAI-compatible"]();
  answer = () => Response.json({ valid: false, error: "API key unauthorized" });
  await click(button(check));
  await type(field("API key"), "invented-other");
  expect(shown()).toContain("API key unauthorized");
});
