// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Sso } from "@/app/(dashboard)/dashboard/profile/settings/Sso";
import { Note, ResultNote } from "@/ui/SettingRow";

const NOTE_HEIGHT = 60;
const GAP = 8;
const REST_OF_PAGE = 100;
const PANE_HEIGHT = 80;

let host;
let root;
let motions;
let paneHidden;

const noteIn = (el) => el.querySelector(".cf-note");
const takesSpace = (note) => note !== null && note.style.position !== "fixed";

beforeEach(() => {
  motions = [];
  paneHidden = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.animate = function (keyframes, { fill }) {
    const motion = {
      keyframes,
      progress: 0,
      effect: { getComputedTiming: () => ({ progress: motion.progress }) },
      cancel: vi.fn(),
      finish() {
        motion.progress = fill === "forwards" ? 1 : null;
        motion.onfinish?.();
      },
    };
    motions.push(motion);
    return motion;
  };
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(NOTE_HEIGHT);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
    if (paneHidden) return new DOMRect();
    const height = REST_OF_PAGE + (takesSpace(noteIn(this)) ? NOTE_HEIGHT + GAP : 0);
    host.scrollTop = Math.min(host.scrollTop, height - PANE_HEIGHT);
    return new DOMRect(0, 0, 300, height);
  });
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el) =>
    el.matches(".cf-note") ? { marginBlockEnd: "0px" } : computed(el),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete Element.prototype.animate;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = (el) => act(async () => root.render(el));
const showNote = (open) => render(h("div", null, h(Note, { tone: "danger", open }, "Failed")));
const showResult = (text, onGone) =>
  render(h("div", null, h(ResultNote, { result: text && { tone: "danger", text }, onGone })));
const endMotions = () => act(async () => motions.forEach((motion) => motion.finish()));
const spacesOf = ({ keyframes }) =>
  keyframes.map(({ marginBlockEnd }) => NOTE_HEIGHT + GAP + Number.parseFloat(marginBlockEnd));

describe("a note that comes and goes", () => {
  it("closes its height and its gap together, cutting itself off at the lower edge", async () => {
    await showNote(true);
    expect(motions).toHaveLength(0);
    await showNote(false);
    expect(spacesOf(motions[0])).toEqual([NOTE_HEIGHT + GAP, 0]);
    expect(motions[0].keyframes[1].clipPath).toBe(`inset(0 0 ${NOTE_HEIGHT}px)`);
    expect(noteIn(host).inert).toBe(true);
    expect(noteIn(host).style.position).toBe("");
  });

  it("turns round from the space it has", async () => {
    await showNote(true);
    await showNote(false);
    motions[0].progress = 0.25;
    await showNote(true);
    const spaceLeft = 0.75 * (NOTE_HEIGHT + GAP);
    expect(motions[0].cancel).toHaveBeenCalled();
    expect(spacesOf(motions[1])).toEqual([spaceLeft, NOTE_HEIGHT + GAP]);
    expect(noteIn(host).inert).toBe(false);
  });

  it("opens the space for a first result, but not for one that replaces it", async () => {
    await showResult(null);
    await showResult("Wrong password");
    expect(spacesOf(motions[0])).toEqual([0, NOTE_HEIGHT + GAP]);
    await showResult("Too short");
    expect(motions).toHaveLength(1);
    expect(host.textContent).toContain("Too short");
  });

  it("gives a result that was there from the start its whole space", async () => {
    await showResult("Wrong password");
    expect(motions).toHaveLength(0);
  });

  it("closes its whole space after it opened while its pane was hidden", async () => {
    paneHidden = true;
    await showNote(false);
    await showNote(true);
    await endMotions();
    paneHidden = false;
    await showNote(false);
    expect(spacesOf(motions.at(-1))).toEqual([NOTE_HEIGHT + GAP, 0]);
  });

  it("leaves a pane scrolled to its end where it is when it starts to close", async () => {
    await showNote(true);
    const end = REST_OF_PAGE + NOTE_HEIGHT + GAP - PANE_HEIGHT;
    host.scrollTop = end;
    await showNote(false);
    expect(host.scrollTop).toBe(end);
  });

  it("goes at once under reduced motion and says so", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const onGone = vi.fn();
    await showResult("Wrong password", onGone);
    await showResult(null, onGone);
    expect(motions).toHaveLength(0);
    expect(onGone).toHaveBeenCalledOnce();
  });
});

describe("the result of a sign-in test", () => {
  it("leaves before “Unsaved changes” takes its place", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "No answer" }, { status: 400 }));
    const settings = { ssoType: "oidc", oidcConfigured: true };
    const filled = { ...settings, oidcIssuerUrl: "https://id.example.com", oidcClientId: "demo" };
    await render(h(Sso, { api: { settings: filled } }));
    const buttonNamed = (name) =>
      [...host.querySelectorAll("button")].find((button) => button.textContent.includes(name));
    const unsaved = () => host.textContent.includes("Unsaved changes");
    expect(unsaved()).toBe(true);

    await act(async () => buttonNamed("Test").click());
    await vi.waitFor(() => expect(host.textContent).toContain("No answer"));
    expect(unsaved()).toBe(false);

    await act(async () => buttonNamed("SAML").click());
    expect(noteIn(host).dataset.open).toBe("false");
    expect(unsaved()).toBe(false);
    await endMotions();
    expect(unsaved()).toBe(true);
  });
});
