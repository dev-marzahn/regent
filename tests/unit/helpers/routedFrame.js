import path from "node:path";
import { build } from "vite-plus";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const ENTRY = path.join(ROOT, "routed-frame.jsx");
const NEXT = "next/dist";
const HARNESS = `
  import { useRef, useState } from "react";
  import { flushSync } from "react-dom";
  import { createRoot } from "react-dom/client";
  import LayoutRouter from "${NEXT}/client/components/layout-router";
  import RenderFromTemplateContext from "${NEXT}/client/components/render-from-template-context";
  import {
    AppRouterContext,
    GlobalLayoutRouterContext,
    LayoutRouterContext,
  } from "${NEXT}/shared/lib/app-router-context.shared-runtime";
  import { PathnameContext } from "${NEXT}/shared/lib/hooks-client-context.shared-runtime";
  import { AppFrame } from "@/ui/frame/AppFrame";
  import { SettingsSection } from "@/ui/SettingRow";
  import { useLinkedSection } from "@/app/(dashboard)/dashboard/profile/settings/useLinkedSection";

  Object.defineProperty(document, "cookie", { value: "" });
  window.fetch = async () => Response.json({});
  const ROUTER = { prefetch() {}, push() {}, replace() {} };

  function LoadingSettings({ pathname }) {
    const [loaded, setLoaded] = useState(false);
    const sectionsRef = useRef(null);
    useLinkedSection(sectionsRef);
    window.finishLoading = () => flushSync(() => setLoaded(true));
    const loading = <div style={{ height: loaded ? 1500 : 500 }} />;
    return (
      <div ref={sectionsRef}>
        <p>{pathname}</p>
        <SettingsSection id="first" title="First">{loading}</SettingsSection>
        <SettingsSection id="middle" title="Middle">{loading}</SettingsSection>
        <SettingsSection id="last" title="Last">Short</SettingsSection>
      </div>
    );
  }

  function visit(pathname, { scrolls = false, section = null, loads = false } = {}) {
    const page = loads ? (
      <LoadingSettings pathname={pathname} />
    ) : (
      <div>
        <p style={{ height: 1500 }}>{pathname}</p>
        <section id="section" style={{ height: 1500 }} />
      </div>
    );
    const scrollRef = scrolls ? { current: true } : null;
    return {
      pathname,
      global: {
        scrollRef: { forceScroll: false, scrollRef: null, hashFragment: section, onlyHashChange: false },
      },
      layout: {
        parentTree: ["", { children: [pathname, {}] }],
        parentRenderTree: {
          data: {},
          slots: new Map([["children", { data: { rsc: page, prefetchRsc: null, scrollRef }, slots: null }]]),
        },
        parentSegmentPath: null,
        parentParams: {},
        parentLoadingData: null,
        debugNameContext: "/",
        url: pathname,
        isActive: true,
      },
    };
  }

  function App() {
    const [{ pathname, global, layout }, setVisit] = useState(() => visit("/dashboard/usage"));
    window.go = (to, how) => setVisit(visit(to, how));
    return (
      <AppRouterContext.Provider value={ROUTER}>
        <PathnameContext.Provider value={pathname}>
          <GlobalLayoutRouterContext.Provider value={global}>
            <LayoutRouterContext.Provider value={layout}>
              <AppFrame>
                <LayoutRouter parallelRouterKey="children" template={<RenderFromTemplateContext />} />
              </AppFrame>
            </LayoutRouterContext.Provider>
          </GlobalLayoutRouterContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>
    );
  }
  createRoot(document.getElementById("root")).render(<App />);
`;

const MODULES = {
  [ENTRY]: HARNESS,
  os: `export const platform = () => "browser", arch = platform, hostname = platform;`,
};

const nextsOwn = (name) => path.join(ROOT, "node_modules/next/dist/compiled", name);

export async function bundleFrameWithNextScrolling() {
  const { output } = await build({
    root: ROOT,
    configFile: false,
    logLevel: "error",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    oxc: { jsx: { runtime: "automatic", development: false } },
    resolve: {
      extensions: [".browser.js", ".js", ".jsx", ".ts", ".tsx", ".json"],
      alias: {
        "@": path.join(ROOT, "src"),
        "open-sse": path.join(ROOT, "open-sse"),
        react: nextsOwn("react"),
        "react-dom": nextsOwn("react-dom"),
        "react-server-dom-webpack": nextsOwn("react-server-dom-webpack"),
      },
    },
    plugins: [
      {
        name: "routed-frame-modules",
        enforce: "pre",
        resolveId: (id) => (id in MODULES ? id : null),
        load: (id) => MODULES[id],
      },
    ],
    build: {
      write: false,
      rolldownOptions: {
        input: ENTRY,
        moduleTypes: { ".js": "jsx" },
        output: { format: "iife", banner: "var __webpack_require__ = {};" },
      },
    },
  });
  return output[0].code;
}
