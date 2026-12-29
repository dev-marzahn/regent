import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { beginSession, proxyAccountRequest, runTakeover } from "../../src/lib/mimoLoginSession.js";

const ORIGIN = "http://localhost:20128";
const PASS_TOKEN = "V1:invented/pass+token==";
const PASSWORD_HASH = "INVENTEDHASH0123";
const SIGNATURE = "invented/sign+ature=";
const STS = "https://mimo-server-sgp.xiaomimimo.com/api/sts";

const xiaomiAnswers = vi.fn();
let logged;

beforeEach(() => {
  logged = [];
  xiaomiAnswers.mockReset();
  vi.stubGlobal("fetch", async (url, init) => xiaomiAnswers(String(url), init));
  vi.spyOn(console, "log").mockImplementation((...entries) => logged.push(entries.join(" ")));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function sessionWith(cookies = { passToken: PASS_TOKEN }) {
  const session = beginSession("sgp");
  for (const [name, value] of Object.entries(cookies)) {
    const cookie = { name, value, domain: "account.xiaomi.com", path: "/" };
    session.jar.set(`${name}|${cookie.domain}|/`, cookie);
  }
  return session;
}

const send = (path, { form, type = "application/x-www-form-urlencoded", headers, session } = {}) =>
  proxyAccountRequest(
    session ?? sessionWith(),
    new Request(`${ORIGIN}${path}`, {
      method: form === undefined ? "GET" : "POST",
      body: form,
      headers: { ...headers, ...(form === undefined ? {} : { "content-type": type }) },
    }),
    ORIGIN,
  );
const refusal = (desc, init = {}) => Response.json({ code: 70016, desc }, { status: 401, ...init });
const refuseWith = (desc) => xiaomiAnswers.mockImplementation(() => refusal(desc));
const log = () => logged.join("\n");
const MULTIPART = 'multipart/form-data; boundary="invented"';
const multipart = (...parts) =>
  [...parts.map((part) => `--invented\r\n${part}\r\n`), "--invented--\r\n"].join("");
const hashInJson = JSON.stringify({ hash: PASSWORD_HASH });

describe("a refused step of the MiMo login", () => {
  it("logs no session cookie, and gives the browser Xiaomi's answer unchanged", async () => {
    refuseWith(`blocked for ${PASS_TOKEN}, try later`);
    const answer = await send("/pass/serviceLoginAuth2");
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({
      code: 70016,
      desc: `blocked for ${PASS_TOKEN}, try later`,
    });
    expect(log()).toContain("upstream /pass/serviceLoginAuth2 http=401 code=70016");
    expect(log()).toContain("blocked for [REDACTED], try later");
  });

  it.each([
    ["with escaped slashes", PASS_TOKEN.replaceAll("/", "\\/")],
    ["with escaped equals signs", PASS_TOKEN.replaceAll("=", "\\u003d")],
    ["encoded for an address", encodeURIComponent(PASS_TOKEN)],
    ["encoded in lower case", encodeURIComponent(PASS_TOKEN).toLowerCase().replace("v1", "V1")],
    ["encoded twice", encodeURIComponent(encodeURIComponent(PASS_TOKEN))],
    ["with HTML entities", PASS_TOKEN.replaceAll("=", "&#x3D;").replaceAll("+", "&#43;")],
  ])("logs no session cookie repeated %s", async (_form, repeated) => {
    xiaomiAnswers.mockImplementation(
      () =>
        new Response(`&&&START&&&{"code":70016,"desc":"blocked for ${repeated}"}`, {
          headers: { "content-type": "text/html" },
        }),
    );
    await send("/pass/serviceLoginAuth2");
    expect(log()).toContain("http=200 code=70016");
    expect(log()).toContain('"desc":"blocked for [REDACTED]"');
  });

  it("logs no session cookie that the same answer expires", async () => {
    xiaomiAnswers.mockImplementation(() =>
      refusal(`expired ${PASS_TOKEN}`, { headers: { "set-cookie": "passToken=EXPIRED; Path=/" } }),
    );
    const session = sessionWith();
    await send("/pass/serviceLoginAuth2", { session });
    expect(session.jar.size).toBe(0);
    expect(log()).toContain("expired [REDACTED]");
  });

  it("logs no cookie or address value that Xiaomi set on the way", async () => {
    xiaomiAnswers
      .mockImplementationOnce(
        () =>
          new Response(null, {
            status: 302,
            headers: {
              location: "/pass/next?ticket=invented-ticket",
              "set-cookie": "step=invented-step; Path=/",
            },
          }),
      )
      .mockImplementationOnce(() => refusal("blocked for invented-ticket and invented-step"));
    await send("/pass/serviceLogin");
    expect(log()).toContain("url=https://account.xiaomi.com/pass/next?ticket |");
    expect(log()).toContain("blocked for [REDACTED] and [REDACTED]");
  });

  it.each([
    ["a form", `user=a&hash=${PASSWORD_HASH}`, undefined],
    ["a JSON form", JSON.stringify({ user: { hash: PASSWORD_HASH } }), "application/json"],
  ])("sends Xiaomi the password hash of %s but logs none", async (_kind, form, type) => {
    refuseWith(`wrong hash ${PASSWORD_HASH}`);
    await send("/pass/serviceLoginAuth2", { form, type });
    expect(String(xiaomiAnswers.mock.calls[0][1].body)).toBe(form);
    expect(log()).toContain("wrong hash [REDACTED]");
  });

  it.each([
    [
      "a multipart form",
      multipart(
        'Content-Disposition: form-data; name="user"\r\n\r\na',
        `Content-Disposition: form-data; name="hash"\r\n\r\n${PASSWORD_HASH}`,
      ),
      MULTIPART,
    ],
    [
      "JSON in a multipart form",
      multipart(`Content-Disposition: form-data; name="data"\r\n\r\n${hashInJson}`),
      MULTIPART,
    ],
    ["JSON in a form field", `user=a&data=${encodeURIComponent(hashInJson)}`, undefined],
    ["JSON in a string of a JSON form", JSON.stringify({ data: hashInJson }), "application/json"],
    ["fields in a string of a JSON form", `{"data":"hash=${PASSWORD_HASH}"}`, "application/json"],
    ["a form field without a name", `user=a&${PASSWORD_HASH}`, undefined],
  ])("logs no password hash from %s", async (_kind, form, type) => {
    refuseWith(`wrong hash ${PASSWORD_HASH}, try later`);
    await send("/pass/serviceLoginAuth2", { form, type });
    expect(String(xiaomiAnswers.mock.calls[0][1].body)).toBe(form);
    expect(log()).toContain("wrong hash [REDACTED], try later");
  });

  it.each([
    ["plain text", `hash ${PASSWORD_HASH}`, "text/plain"],
    ["multipart without its boundary", `hash ${PASSWORD_HASH}`, MULTIPART],
    ["multipart cut off", `--invented\r\n\r\na\r\n--invented\r\n\r\n${PASSWORD_HASH}`, MULTIPART],
    ["bytes", new Uint8Array([0x68, 0x3d, 0xff, 0x00]), undefined],
  ])("logs only path, status and code when the form is %s", async (_kind, form, type) => {
    refuseWith(`wrong hash ${PASSWORD_HASH}`);
    await send("/pass/serviceLoginAuth2", { form, type });
    expect(log()).toMatch(
      /upstream \/pass\/serviceLoginAuth2 http=401 code=70016 \| url=\S+ \| \[REDACTED\]$/,
    );
  });

  it("logs every digit of a long number in a JSON form as redacted", async () => {
    refuseWith("wrong ticket 12345678901234567890");
    await send("/pass/verifyPhone", {
      form: '{"ticket":12345678901234567890}',
      type: "application/json",
    });
    expect(log()).toContain("wrong ticket [REDACTED]");
  });

  it.each(["x7Kp2", "hunter2", "a+b(1$"])("logs no short secret %s", async (secret) => {
    refuseWith(`wrong captcha ${secret}, try later`);
    await send("/pass/serviceLoginAuth2", { form: `captCode=${encodeURIComponent(secret)}` });
    expect(log()).toContain("wrong captcha [REDACTED], try later");
  });

  it("logs no quoted session cookie repeated without its quotes", async () => {
    refuseWith("blocked for V1:abcdefghijk, try later");
    await send("/pass/serviceLoginAuth2", {
      session: sessionWith({ passToken: '"V1:abcdefghijk"' }),
    });
    expect(log()).toContain("blocked for [REDACTED], try later");
  });

  it("logs no cookie of the browser when the session holds none", async () => {
    refuseWith("blocked for invented-browser-cookie");
    await send("/pass/serviceLoginAuth2", {
      session: sessionWith({}),
      headers: { cookie: "a=b; device=invented-browser-cookie" },
    });
    expect(log()).toContain("blocked for [REDACTED]");
  });

  it("logs no control character that Xiaomi's answer encodes", async () => {
    refuseWith("blocked%0a%1b[2Jtry later");
    await send("/pass/serviceLoginAuth2");
    expect(log()).toContain("blocked [2Jtry later");
  });

  it("logs no texted code, but keeps the number it is part of", async () => {
    refuseWith("wrong ticket 482913, request 14829137");
    await send("/pass/verifyPhone", { form: "ticket=482913" });
    expect(log()).toContain("wrong ticket [REDACTED], request 14829137");
  });

  it("logs no value from the address, nor one inside the callback address", async () => {
    refuseWith(`bad ${SIGNATURE} in ${STS}?sign=${encodeURIComponent(SIGNATURE)} for invented-id`);
    const callback = `${ORIGIN}/__mimo_login/mimo/api/sts?sign=${encodeURIComponent(SIGNATURE)}`;
    await send(`/pass/serviceLogin?callback=${encodeURIComponent(callback)}&id=invented-id`);
    expect(log()).toContain("url=https://account.xiaomi.com/pass/serviceLogin?callback&id |");
    expect(log()).toContain("bad [REDACTED] in ");
    expect(log()).not.toMatch(/invented/i);
  });

  it.each([
    ["encoded in a form", { form: `callback=${encodeURIComponent(`${STS}?sign=${SIGNATURE}`)}` }],
    ["written plainly in a form", { form: `callback=${STS}?sign=${SIGNATURE}` }],
    ["in a JSON form", { form: `{"to":"${STS}?sign=${SIGNATURE}"}`, type: "application/json" }],
  ])("logs the callback address without the query it had %s", async (_place, step) => {
    refuseWith(`callback ${STS} is not allowed for ${SIGNATURE}`);
    await send("/pass/serviceLoginAuth2", step);
    expect(log()).toContain(`callback ${STS} is not allowed for [REDACTED]`);
  });

  it("logs no value from the address of the page that sent the step", async () => {
    refuseWith("blocked for invented-context");
    await send("/pass/config", {
      headers: { referer: `${ORIGIN}/fe/service/login?context=invented-context` },
    });
    expect(log()).toContain("blocked for [REDACTED]");
  });

  it.each([PASS_TOKEN, PASSWORD_HASH])("logs no half of %s at the limit", async (secret) => {
    for (let before = 120; before <= 200; before += 4) {
      refuseWith(`${"x".repeat(before)}${secret}`);
      await send("/pass/serviceLoginAuth2", { form: `hash=${PASSWORD_HASH}` });
    }
    expect(log()).toContain("x[REDACTED]");
    expect(log()).not.toMatch(/xV|xI/);
  });
});

describe("a refused step on Node 20", () => {
  beforeEach(() => {
    const parse = JSON.parse;
    vi.spyOn(JSON, "parse").mockImplementation((text, reviver) =>
      parse(text, reviver && ((name, value) => reviver(name, value))),
    );
    if ("escape" in RegExp) {
      vi.spyOn(RegExp, "escape").mockImplementation(() => {
        throw new TypeError("RegExp.escape is not a function");
      });
    }
  });

  it.each([
    ["password hash of a JSON form", PASSWORD_HASH, hashInJson, "application/json"],
    ["number of a JSON form", "4829130", '{"ticket":4829130}', "application/json"],
    [
      "password hash of JSON in a form field",
      PASSWORD_HASH,
      `user=a&data=${encodeURIComponent(hashInJson)}`,
      undefined,
    ],
    [
      "password hash of JSON in a multipart form",
      PASSWORD_HASH,
      multipart(`Content-Disposition: form-data; name="data"\r\n\r\n${hashInJson}`),
      MULTIPART,
    ],
    ["short secret", "x7Kp2", "captCode=x7Kp2", undefined],
  ])("logs Xiaomi's message without the %s", async (_kind, secret, form, type) => {
    refuseWith(`wrong ${secret}, try later`);
    await send("/pass/serviceLoginAuth2", { form, type });
    expect(log()).toContain("wrong [REDACTED], try later");
  });
});

describe("a form that can't be rewritten for Xiaomi", () => {
  it("is logged without its values and sent as it came", async () => {
    const form = `hash=${PASSWORD_HASH}&callback=localhost`;
    xiaomiAnswers.mockImplementation(() => Response.json({ code: 0 }));
    await send("/pass/serviceLoginAuth2", { form });
    expect(log()).toContain("body STILL local, not matchable: /pass/serviceLoginAuth2");
    expect(log()).not.toContain(PASSWORD_HASH);
    expect(String(xiaomiAnswers.mock.calls[0][1].body)).toBe(form);
  });
});

describe("the hand-over to MiMo's server", () => {
  it("logs the names of the address's fields without their values", async () => {
    const page = await runTakeover(
      sessionWith(),
      `${STS}?sign=${SIGNATURE}&nonce=invented-nonce&${SIGNATURE}`,
      ORIGIN,
    );
    expect(page.status).toBe(200);
    expect(log()).toContain(`sts-nav url=${STS}?sign&nonce origin=${ORIGIN} | passToken=Y`);
    expect(log()).not.toContain("invented");
  });
});
