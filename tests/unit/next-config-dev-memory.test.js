import { describe, expect, it } from "vite-plus/test";
import nextConfig from "../../next.config.mjs";

const COMPILERS = [
  { name: "server", isServer: true, nextRuntime: "nodejs" },
  { name: "edge", isServer: true, nextRuntime: "edge" },
  { name: "browser", isServer: false, nextRuntime: undefined },
];

const experimentsAfterHook = ({ dev, isServer, nextRuntime }) =>
  nextConfig.webpack(
    { resolve: {}, experiments: { layers: true, cacheUnaffected: true, buildHttp: undefined } },
    { dev, isServer, nextRuntime },
  ).experiments;

describe.each(COMPILERS)("webpack experiments of the $name compiler", (compiler) => {
  it("next dev drops the cache that keeps every old compilation alive", () => {
    expect(experimentsAfterHook({ ...compiler, dev: true })).toStrictEqual({
      layers: true,
      cacheUnaffected: false,
      buildHttp: undefined,
    });
  });

  it("a production build keeps them as Next sets them", () => {
    expect(experimentsAfterHook({ ...compiler, dev: false })).toStrictEqual({
      layers: true,
      cacheUnaffected: true,
      buildHttp: undefined,
    });
  });
});
