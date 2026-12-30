import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const hosts = vi.hoisted(() => new Map());
const downloads = vi.hoisted(() => []);
const answers = vi.hoisted(() => new Map());
const execute = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", async (importActual) => {
  const actual = await importActual();
  const lookup = async (host) => [{ address: hosts.get(host) ?? "93.184.216.34", family: 4 }];
  return { ...actual, default: { ...actual, lookup }, lookup };
});
vi.mock("undici", async (importActual) => ({
  ...(await importActual()),
  fetch: async (url) => {
    downloads.push(String(url));
    return answers.get(String(url))();
  },
}));
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => ({ noAuth: true, execute }),
}));

const realFetch = globalThis.fetch;
await import("../../open-sse/utils/proxyFetch.js");
const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { translateRequest } = await import("../../open-sse/translator/index.js");

afterAll(() => {
  globalThis.fetch = realFetch;
});

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";
const PDF = "JVBERi0xLjQKJcfsj6IKNSAwIG9iago8PC9MZW5ndGg=";
const ZIP = "UEsDBBQAAAAIAAAAIQD/////AAECAwQFBgcICQ==";
const LINK = "https://example.com/screen.png";
const NOTES = Buffer.from("Ship it on Friday").toString("base64");

const pngUri = `data:image/png;base64,${PNG}`;
const pdfUri = `data:application/pdf;base64,${PDF}`;
const zipUri = `data:application/zip;base64,${ZIP}`;
const textUri = `data:text/plain;base64,${NOTES}`;

const IMAGE_LEFT_OUT = "[Image left out: it can't be passed on to this provider.]";
const fileLeftOut = (name) => `[File "${name}" left out: it can't be passed on to this provider.]`;

const chat = {
  source: "openai",
  text: (text) => ({ type: "text", text }),
  image: { type: "image_url", image_url: { url: pngUri } },
  link: (url) => ({ type: "image_url", image_url: { url } }),
  pdf: { type: "file", file: { filename: "report.pdf", file_data: pdfUri } },
  ask: (...content) => ({ messages: [{ role: "user", content }] }),
  answerCall: (content) => ({
    messages: [
      { role: "user", content: "Look" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "call_1", type: "function", function: { name: "look", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content },
    ],
  }),
};
const claude = {
  source: "claude",
  text: chat.text,
  image: { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
  link: (url) => ({ type: "image", source: { type: "url", url } }),
  pdf: {
    type: "document",
    title: "report.pdf",
    source: { type: "base64", media_type: "application/pdf", data: PDF },
  },
  ask: chat.ask,
  answerCall: (content) => ({
    messages: [
      { role: "user", content: "Look" },
      { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "look", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content }] },
    ],
  }),
};
const responses = {
  source: "openai-responses",
  text: (text) => ({ type: "input_text", text }),
  image: { type: "input_image", image_url: pngUri },
  link: (url) => ({ type: "input_image", image_url: url }),
  pdf: { type: "input_file", filename: "report.pdf", file_data: pdfUri },
  ask: (...content) => ({ input: [{ type: "message", role: "user", content }] }),
  answerCall: (output) => ({
    input: [
      { type: "message", role: "user", content: "Look" },
      { type: "function_call", call_id: "call_1", name: "look", arguments: "{}" },
      { type: "function_call_output", call_id: "call_1", output },
    ],
  }),
};

const clients = [
  ["chat", chat],
  ["Claude", claude],
  ["Responses", responses],
];
const clientsAnd = (rows) =>
  clients.flatMap(([name, client]) => rows.map((row) => [name, row[0], client, ...row.slice(1)]));

const OLLAMA = { format: "ollama" };
const KIRO = { format: "kiro" };
const COMMANDCODE = { format: "commandcode" };
const CURSOR = { format: "cursor" };
const GEMINI = { format: "gemini", model: "gemini-2.5-pro" };
const OPENAI = { format: "openai" };
const CLAUDE = { format: "claude" };
const RESPONSES = { format: "openai-responses" };
const CLAUDE_ON_ANTIGRAVITY = { format: "antigravity", model: "claude-sonnet-4-5" };

const sentTo = ({ format, model = "demo" }, client, body) =>
  translateRequest(client.source, format, model, structuredClone(body), true, {});
const asText = (sent) => JSON.stringify(sent);
const timesIn = (sent, needle) => asText(sent).split(needle).length - 1;
const escaped = (text) => JSON.stringify(text).slice(1, -1);

const takeImages = [
  ["Ollama", OLLAMA],
  ["Kiro", KIRO],
  ["CommandCode", COMMANDCODE],
  ["Gemini", GEMINI],
  ["Claude on Antigravity", CLAUDE_ON_ANTIGRAVITY],
  ["an OpenAI provider", OPENAI],
];
const takeNoFiles = [
  ["Ollama", OLLAMA],
  ["Kiro", KIRO],
  ["CommandCode", COMMANDCODE],
  ["Cursor", CURSOR],
  ["Claude on Antigravity", CLAUDE_ON_ANTIGRAVITY],
];

describe("An inline image", () => {
  it.each(clientsAnd(takeImages))(
    "in a %s client's user message reaches %s once, without a note",
    (_client, _provider, client, target) => {
      const sent = sentTo(target, client, client.ask(client.text("Look"), client.image));

      expect(timesIn(sent, PNG)).toBe(1);
      expect(asText(sent)).not.toContain("left out");
    },
  );

  it.each(clientsAnd(takeImages))(
    "that is all a %s client's tool returned reaches %s once",
    (_client, _provider, client, target) => {
      const sent = sentTo(target, client, client.answerCall([client.image]));

      expect(timesIn(sent, PNG)).toBe(1);
      expect(asText(sent)).not.toContain("left out");
    },
  );

  it.each(clients)("from a %s client is an image for Claude on Antigravity", (_client, client) => {
    const { request } = sentTo(CLAUDE_ON_ANTIGRAVITY, client, client.ask(client.image));

    expect(request.contents).toEqual([
      { role: "user", parts: [{ inlineData: { mimeType: "image/png", data: PNG } }] },
    ]);
  });

  it.each(clients)(
    "from a %s client becomes a note for Cursor, which takes none",
    (_name, client) => {
      const { messages } = sentTo(CURSOR, client, client.ask(client.image));

      expect(messages).toEqual([{ role: "user", content: IMAGE_LEFT_OUT }]);
    },
  );
});

describe("A PDF", () => {
  it.each(
    clientsAnd([
      ["Gemini", GEMINI],
      ["an OpenAI provider", OPENAI],
    ]),
  )("from a %s client reaches %s as a PDF", (_client, _provider, client, target) => {
    for (const body of [client.ask(client.pdf), client.answerCall([client.pdf])]) {
      const sent = sentTo(target, client, body);

      expect(timesIn(sent, PDF)).toBe(1);
      expect(asText(sent)).toContain("application/pdf");
      expect(asText(sent)).not.toContain("left out");
    }
  });

  it.each([
    ["chat", chat],
    ["Responses", responses],
  ])("from a %s client reaches Claude as a document", (_client, client) => {
    const { messages } = sentTo({ format: "claude" }, client, client.ask(client.pdf));

    expect(messages[0].content[0]).toMatchObject({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: PDF },
    });
  });

  it.each(clientsAnd(takeNoFiles))(
    "alone in a %s client's message or tool result becomes a note for %s",
    (_client, _provider, client, target) => {
      for (const body of [client.ask(client.pdf), client.answerCall([client.pdf])]) {
        const sent = asText(sentTo(target, client, body));

        expect(sent).toContain("report.pdf");
        expect(sent).toContain("left out: it can't be passed on to this provider.");
        expect(sent).not.toContain(PDF);
      }
    },
  );
});

describe("A file in a Responses client's user message", () => {
  const file = (fields) => ({ type: "input_file", ...fields });

  it.each([
    ["Ollama", OLLAMA],
    ["Kiro", KIRO],
    ["Claude", { format: "claude" }],
    ["CommandCode", COMMANDCODE],
    ["Cursor", CURSOR],
    ["Claude on Antigravity", CLAUDE_ON_ANTIGRAVITY],
  ])("reaches %s as its text if it is a text file", (_provider, target) => {
    const notes = file({ filename: "notes.txt", file_data: textUri });
    const sent = asText(sentTo(target, responses, responses.ask(notes)));

    expect(sent).toContain("Ship it on Friday");
    expect(sent).not.toContain("left out");
    expect(sent).not.toContain(NOTES);
  });

  it("keeps the id a chat provider gave it", () => {
    const { messages } = sentTo(OPENAI, responses, responses.ask(file({ file_id: "file-1" })));

    expect(messages[0].content).toEqual([{ type: "file", file: { file_id: "file-1" } }]);
  });

  it.each([
    ["only an id", { filename: "a.pdf", file_id: "file-1" }, GEMINI, "[File left out:"],
    ["only an address", { filename: "a.pdf", file_url: LINK }, OPENAI, '[File "a.pdf" left out:'],
    ["nothing in it", {}, OPENAI, "[File left out:"],
    ["a zip", { filename: "a.zip", file_data: zipUri }, OLLAMA, '[File "a.zip" left out:'],
    ["a zip", { filename: "a.zip", file_data: zipUri }, KIRO, '[File "a.zip" left out:'],
    [
      "a zip",
      { filename: "a.zip", file_data: zipUri },
      { format: "claude" },
      '[File "a.zip" left out:',
    ],
  ])("with %s becomes a note", (_label, fields, target, note) => {
    const sent = asText(sentTo(target, responses, responses.ask(file(fields))));

    expect(sent).toContain(escaped(note));
    expect(sent).not.toContain(ZIP);
  });
});

describe("A tool result's attachment that can't be passed on", () => {
  const storedFile = { type: "input_file", filename: "a.pdf", file_id: "file-1" };
  const linkedFile = { type: "input_file", filename: "a.pdf", file_url: LINK };
  const storedImage = { type: "input_image", file_id: "file-1" };
  const zip = { type: "file", file: { filename: "a.zip", file_data: zipUri } };

  it.each([
    ["a file with only an id", responses, storedFile, "Ollama", OLLAMA, "[File left out:"],
    ["a linked file", responses, linkedFile, "Ollama", OLLAMA, '[File "a.pdf" left out:'],
    ["a linked file", responses, linkedFile, "OpenAI", OPENAI, '[File "a.pdf" left out:'],
    ["a linked file", responses, linkedFile, "Claude", CLAUDE, '[File "a.pdf" left out:'],
    ["an image with only an id", responses, storedImage, "Ollama", OLLAMA, IMAGE_LEFT_OUT],
    ["an image with only an id", responses, storedImage, "OpenAI", OPENAI, IMAGE_LEFT_OUT],
    ["a zip", chat, zip, "Claude", CLAUDE, '[File "a.zip" left out:'],
    ["an image with only an id", chat, storedImage, "Claude", CLAUDE, IMAGE_LEFT_OUT],
  ])("is a note: %s", (_label, client, part, _provider, target, note) => {
    const body = client.answerCall([client.text("Done"), part]);
    const sent = asText(sentTo(target, client, body));

    expect(sent).toContain("Done");
    expect(sent).toContain(escaped(note));
    for (const detail of ["input_file", "input_image", "file-1", LINK, ZIP]) {
      expect(sent).not.toContain(detail);
    }
  });

  it("is not a file with an id for a chat provider, which gets the id", () => {
    const { messages } = sentTo(OPENAI, responses, responses.answerCall([storedFile]));

    expect(messages.at(-1).content.at(-1)).toEqual({ type: "file", file: { file_id: "file-1" } });
  });
});

describe("A chat client's attachment in Claude's shape", () => {
  const inMessageAndResult = (part) => [chat.ask(part), chat.answerCall([part])];

  it.each([...takeImages.slice(0, -1), ["Claude", CLAUDE], ["a Responses provider", RESPONSES]])(
    "reaches %s as an image if it is one",
    (_provider, target) => {
      for (const body of inMessageAndResult(claude.image)) {
        const sent = sentTo(target, chat, body);

        expect(timesIn(sent, PNG)).toBe(1);
        expect(asText(sent)).not.toContain("left out");
      }
    },
  );

  it.each([
    ["Gemini", GEMINI],
    ["Claude", CLAUDE],
    ["a Responses provider", RESPONSES],
  ])("reaches %s as a PDF if it is one", (_provider, target) => {
    for (const body of inMessageAndResult(claude.pdf)) {
      const sent = sentTo(target, chat, body);

      expect(timesIn(sent, PDF)).toBe(1);
      expect(asText(sent)).not.toContain("left out");
    }
  });

  it("is an input_image and an input_file in a Responses request", () => {
    const { input } = sentTo(RESPONSES, chat, chat.ask(claude.image, claude.pdf));

    expect(input[0].content).toEqual([{ ...responses.image, detail: "auto" }, responses.pdf]);
  });

  it("stays a link to a PDF for Claude, which loads it", () => {
    const linked = { type: "document", source: { type: "url", url: "https://example.com/a.pdf" } };
    const { messages } = sentTo(CLAUDE, chat, chat.ask(linked));

    expect(messages[0].content[0]).toMatchObject(linked);
  });

  it.each([...takeNoFiles, ["Gemini", GEMINI], ["a Responses provider", RESPONSES]])(
    "reaches %s as its text if it is a text document",
    (_provider, target) => {
      const notes = { type: "document", source: { type: "text", data: "Ship it on Friday" } };
      for (const body of inMessageAndResult(notes)) {
        const sent = asText(sentTo(target, chat, body));

        expect(sent).toContain("Ship it on Friday");
        expect(sent).not.toContain("left out");
      }
    },
  );
});

describe("A Claude client's document that isn't a PDF", () => {
  const document = (source) => claude.ask({ type: "document", title: "notes.txt", source });
  const contentFor = (source) => sentTo(OPENAI, claude, document(source)).messages[0].content;

  it("goes out as its text", () => {
    const source = { type: "text", media_type: "text/plain", data: "Ship it" };

    expect(contentFor(source)).toBe('<file name="notes.txt">\nShip it\n</file>');
  });

  it("goes out as the blocks it is made of", () => {
    const source = { type: "content", content: [chat.text("Page 1"), claude.image] };

    expect(contentFor(source)).toEqual([chat.text("Page 1"), chat.image]);
    expect(contentFor({ type: "content", content: "Page 1" })).toBe("Page 1");
  });

  it.each([
    ["without content", { type: "content" }],
    ["empty", { type: "content", content: [] }],
    ["blank", { type: "content", content: "" }],
    ["an address", { type: "url", url: "https://example.com/a.pdf" }],
    ["an id only Anthropic can open", { type: "file", file_id: "file_1" }],
  ])("becomes a note if it is %s", (_label, source) => {
    expect(contentFor(source)).toBe(fileLeftOut("notes.txt"));
  });
});

describe("A tool result for Ollama", () => {
  const rolesAndResult = (client, content) => {
    const { messages } = sentTo(OLLAMA, client, client.answerCall(content));
    return {
      roles: messages.map(({ role }) => role),
      result: messages.find(({ role }) => role === "tool"),
      last: messages.at(-1),
    };
  };

  it.each(clients)("from a %s client stays behind its call if it is empty", (_name, client) => {
    const { roles, result } = rolesAndResult(client, "");

    expect(roles).toEqual(["user", "assistant", "tool"]);
    expect(result).toEqual({ role: "tool", tool_name: "look", content: "" });
  });

  it.each(clients)("from a %s client may hold only an image", (_name, client) => {
    const { roles, result, last } = rolesAndResult(client, [client.image]);

    expect(roles).toEqual(["user", "assistant", "tool", "user"]);
    expect(result.content).toBe("(attached below)");
    expect(last).toEqual({
      role: "user",
      content: "[Image from tool result call_1]",
      images: [PNG],
    });
  });
});

describe("An image in a chat client's tool message for a Responses provider", () => {
  it("stays in the output, as an image", () => {
    const body = chat.answerCall([chat.text("Home page"), chat.image]);
    const { input } = sentTo({ format: "openai-responses" }, chat, body);

    expect(input.at(-1).output).toEqual([
      responses.text("Home page"),
      { ...responses.image, detail: "auto" },
    ]);
  });
});

describe("A chat client's image", () => {
  it("without an address is a note for a Responses provider", () => {
    const { input } = sentTo(RESPONSES, chat, chat.ask({ type: "image_url", image_url: {} }));

    expect(input[0].content).toEqual([responses.text(IMAGE_LEFT_OUT)]);
  });

  it.each([
    ["an object", { url: LINK }],
    ["a string", LINK],
  ])("in a tool result stays a link for Claude if its address is in %s", (_label, image_url) => {
    const { messages } = sentTo(CLAUDE, chat, chat.answerCall([{ type: "image_url", image_url }]));

    expect(messages.at(-1).content).toContainEqual(expect.objectContaining(claude.link(LINK)));
  });
});

describe("Parts no client should send", () => {
  const odd = [
    {},
    { type: "image_url" },
    { type: "image_url", image_url: 7 },
    { type: "image_url", image_url: { url: "data:image/svg+xml,%3Csvg%3E" } },
    { type: "image" },
    { type: "image", source: { type: "base64" } },
    { type: "input_image", image_url: { url: null } },
    { type: "file" },
    { type: "file", file: { file_data: 7, filename: {} } },
    { type: "input_file", file_data: {} },
    { type: "document" },
    { type: "document", source: { type: "content" } },
  ];
  const targets = [...takeNoFiles, ["Gemini", GEMINI]];

  it.each(clientsAnd(targets))(
    "never stop a %s client's request to %s",
    (_client, _provider, client, target) => {
      for (const part of odd) {
        const parts = [client.text("Look"), part];
        expect(asText(sentTo(target, client, client.ask(...parts)))).toContain("Look");
        expect(asText(sentTo(target, client, client.answerCall(parts)))).toContain("Look");
      }
    },
  );
});

describe("A linked image", () => {
  const providers = {
    ollama: { provider: "ollama", model: "qwen3-vl:235b" },
    gemini: { provider: "gemini", model: "gemini-2.5-pro" },
  };
  const image = () => new Response(Buffer.from(PNG, "base64"));

  async function bodySentTo(target, client, body) {
    await handleChatCore({
      body: { ...structuredClone(body), model: target.model, stream: false },
      modelInfo: target,
      credentials: { apiKey: "invented-key" },
      sourceFormatOverride: client.source,
      connectionId: "test-connection",
    });
    return execute.mock.lastCall[0].body;
  }

  beforeEach(() => {
    hosts.clear();
    answers.clear();
    downloads.length = 0;
    answers.set(LINK, image);
    execute.mockReset().mockImplementation(async () => ({
      response: Response.json({ error: { message: "Refused" } }, { status: 400 }),
      url: "https://provider.example",
      headers: {},
    }));
  });
  afterEach(settleRequestBackgroundWork);

  it.each(clientsAnd(Object.entries(providers)))(
    "from a %s client is fetched once for %s, from a message and a tool result",
    async (_client, _provider, client, target) => {
      const link = client.link(LINK);
      const body = client.answerCall([client.text("Home page"), link]);
      const [field] = Object.keys(body);
      body[field].push(client.ask(link)[field][0]);
      const sent = await bodySentTo(target, client, body);

      expect(downloads).toEqual([LINK]);
      expect(timesIn(sent, PNG)).toBe(2);
      expect(asText(sent)).not.toContain(LINK);
    },
  );

  const refused = [
    ["to a private address", () => hosts.set("example.com", "10.0.0.5"), []],
    [
      "that redirects",
      () =>
        answers.set(
          LINK,
          () => new Response(null, { status: 302, headers: { location: "http://10.0.0.5/" } }),
        ),
      [LINK],
    ],
    [
      "to something that isn't an image",
      () => answers.set(LINK, () => new Response("<html>")),
      [LINK],
    ],
  ];

  it.each(clientsAnd(refused))(
    "from a %s client %s becomes a note and the request still goes out",
    async (_client, _case, client, arrange, expectedDownloads) => {
      arrange();
      for (const target of Object.values(providers)) {
        for (const body of [
          client.ask(client.link(LINK)),
          client.answerCall([client.link(LINK)]),
        ]) {
          downloads.length = 0;
          const sent = asText(await bodySentTo(target, client, body));

          expect(downloads).toEqual(expectedDownloads);
          expect(sent).toContain(IMAGE_LEFT_OUT);
          expect(sent).not.toContain("example.com");
        }
      }
    },
  );

  const gemini = {
    source: "gemini",
    link: (fileUri) => ({ fileData: { fileUri, mimeType: "image/png" } }),
    ask: (...parts) => ({ contents: [{ role: "user", parts }] }),
  };
  const antigravity = {
    ...gemini,
    source: "antigravity",
    ask: (...parts) => ({ request: gemini.ask(...parts) }),
  };

  it.each(
    [
      ["was fetched", "93.184.216.34", 1],
      ["couldn't be fetched", "10.0.0.5", 0],
    ].flatMap(([outcome, address, downloaded]) =>
      [...clients, ["Gemini", gemini], ["Antigravity", antigravity]].map(([name, client]) => [
        outcome,
        name,
        client,
        address,
        downloaded,
      ]),
    ),
  )(
    "that %s is still a link in the %s client's request for the next model",
    async (_outcome, _name, client, address, downloaded) => {
      hosts.set("example.com", address);
      const body = client.ask(client.link(LINK));
      const original = structuredClone(body);
      await handleChatCore({
        body: { ...body, model: "gemini-2.5-pro", stream: false },
        modelInfo: providers.gemini,
        credentials: { apiKey: "invented-key" },
        sourceFormatOverride: client.source,
        connectionId: "test-connection",
      });

      expect(downloads).toHaveLength(downloaded);
      expect(body).toEqual(original);
    },
  );

  it.each(clients)(
    "from a %s client doesn't wait for the download of another one",
    async (_name, client) => {
      const links = ["message", "same-message", "result"].map(
        (name) => `https://example.com/${name}.png`,
      );
      const allAsked = Promise.withResolvers();
      for (const link of links) {
        answers.set(link, async () => {
          if (downloads.length === links.length) allAsked.resolve();
          await allAsked.promise;
          return image();
        });
      }
      const [inMessage, inSameMessage, inResult] = links.map(client.link);
      const body = client.answerCall([inResult]);
      const [field] = Object.keys(body);
      body[field].push(client.ask(inMessage, inSameMessage)[field][0]);

      expect(timesIn(await bodySentTo(providers.ollama, client, body), PNG)).toBe(3);
    },
  );

  it("waits while six others of the request are downloading", async () => {
    const sixAsked = Promise.withResolvers();
    let running = 0;
    let mostAtOnce = 0;
    const links = Array.from({ length: 14 }, (_, i) => `https://example.com/${i}.png`);
    for (const link of links) {
      answers.set(link, async () => {
        running++;
        mostAtOnce = Math.max(mostAtOnce, running);
        if (downloads.length === 6) sixAsked.resolve();
        await sixAsked.promise;
        await new Promise(setImmediate);
        running--;
        return image();
      });
    }
    const body = chat.answerCall(links.slice(0, 7).map(chat.link));
    body.messages.push(chat.ask(...links.slice(7).map(chat.link)).messages[0]);

    expect(timesIn(await bodySentTo(providers.ollama, chat, body), PNG)).toBe(links.length);
    expect(mostAtOnce).toBe(6);
  });

  it("goes out as a link to a provider that loads links itself", async () => {
    const target = { provider: "openai", model: "gpt-5" };
    const { messages } = await bodySentTo(target, claude, claude.ask(claude.link(LINK)));

    expect(downloads).toEqual([]);
    expect(messages[0].content).toEqual([{ type: "image_url", image_url: { url: LINK } }]);
  });

  it("in a Claude client's tool result is not fetched for a model without vision", async () => {
    const target = { provider: "ollama", model: "gpt-oss:120b" };
    const body = claude.answerCall([claude.link(LINK), claude.pdf]);
    const sent = asText(await bodySentTo(target, claude, body));

    expect(downloads).toEqual([]);
    expect(sent).toContain("[image omitted: model has no vision support]");
    expect(sent).toContain("[file omitted: model has no document support]");
  });
});
