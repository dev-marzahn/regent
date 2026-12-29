import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { beginSession, proxyAccountRequest } from "../../src/lib/mimoLoginSession.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("mimo login proxy security", () => {
  it("strips app-origin credentials before forwarding upstream and never replays upstream Set-Cookie", async () => {
    let forwardedHeaders;
    globalThis.fetch = vi.fn(async (_url, init) => {
      forwardedHeaders = new Headers(init.headers);
      return new Response("<html>ok</html>", {
        status: 200,
        headers: {
          "content-type": "text/html",
          "set-cookie": "userId=123; Path=/",
        },
      });
    });

    const sess = beginSession("sgp");
    sess.jar.set("deviceId|account.xiaomi.com|/", {
      name: "deviceId",
      value: "dev-1",
      domain: "account.xiaomi.com",
      path: "/",
    });

    const req = new Request("http://localhost:20128/pass/serviceLogin", {
      method: "GET",
      headers: {
        authorization: "Bearer sk-local-secret",
        "proxy-authorization": "Basic c2VjcmV0",
        cookie: "auth_token=dashboard-session-cookie",
        host: "localhost:20128",
        "x-custom": "keep",
      },
    });

    const out = await proxyAccountRequest(sess, req, "http://localhost:20128");

    expect(forwardedHeaders.get("authorization")).toBeNull();
    expect(forwardedHeaders.get("proxy-authorization")).toBeNull();
    expect(forwardedHeaders.get("host")).toBeNull();
    expect(forwardedHeaders.get("cookie")).toBe("deviceId=dev-1");
    expect(forwardedHeaders.get("x-custom")).toBe("keep");

    expect(out.status).toBe(200);
    expect(out.headers.get("content-type")).toBe("text/html");
    expect(out.headers.getSetCookie()).toEqual([]);
    expect(sess.jar.get("userId|account.xiaomi.com|/")).toMatchObject({ value: "123" });
  });

  it("sends Xiaomi the cookies it set and none of the browser's, on every request", async () => {
    const origin = "http://localhost:20128";
    const cookiesReceived = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      cookiesReceived.push(new Headers(init.headers).get("cookie"));
      return new Response("{}", {
        headers: { "content-type": "application/json", "set-cookie": "deviceId=dev-1; Path=/pass" },
      });
    });

    const sess = beginSession("sgp");
    for (const path of ["/fe/service/login", "/pass/serviceLogin", "/fe/service/login"]) {
      const cookie = "auth_token=dashboard-session; 9r_mimo_login=v2.session; other_app=unrelated";
      await proxyAccountRequest(sess, new Request(origin + path, { headers: { cookie } }), origin);
    }

    expect(cookiesReceived).toEqual([null, "deviceId=dev-1", null]);
  });
});
