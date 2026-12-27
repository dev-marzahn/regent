// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import KiroSocialOAuthModal from "@/shared/components/KiroSocialOAuthModal";
import OAuthModal from "@/shared/components/OAuthModal";
import ZedAuthModal from "@/shared/components/ZedAuthModal";

const LOGIN_URL = "https://login.example.test/authorize?state=demo";

const SIGN_IN_STARTED = {
  success: true,
  found: false,
  callbackUrl: "http://localhost:20137/callback",
  authUrl: LOGIN_URL,
  state: "demo",
  codeVerifier: "demo-verifier",
};

let root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(SIGN_IN_STARTED)),
  );
  vi.spyOn(window, "open").mockReturnValue(null);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const loginUrlField = () =>
  [...document.querySelectorAll("input[readonly]")].find((input) => input.value === LOGIN_URL);

const nameOf = (field) =>
  document.getElementById(field.getAttribute("aria-labelledby"))?.textContent.trim();

it.each([
  ["Kiro social", KiroSocialOAuthModal, { provider: "google" }],
  ["Claude", OAuthModal, { provider: "claude", providerInfo: { name: "Claude" } }],
  ["Zed", ZedAuthModal, { providerInfo: { name: "Zed" } }],
])("the %s sign-in names its login URL field", async (_dialog, Modal, props) => {
  await act(async () =>
    root.render(createElement(Modal, { isOpen: true, onClose: () => {}, ...props })),
  );
  await vi.waitFor(() => expect(loginUrlField()).toBeDefined());

  expect(nameOf(loginUrlField())).toBe("Step 1: Open this URL in your browser");
});
