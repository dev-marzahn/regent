import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import { stripModelContextMarker } from "../../open-sse/utils/modelMarkers.js";

const baseModelArb = fc
  .tuple(
    fc.option(fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/), { nil: null }),
    fc.stringMatching(/^[a-z][a-z0-9._-]{1,20}$/),
  )
  .map(([prefix, name]) => (prefix ? `${prefix}/${name}` : name));

describe("stripModelContextMarker", () => {
  it("strips any trailing [1m] marker case-insensitively and preserves the base model", () =>
    fc.assert(
      fc.property(baseModelArb, fc.constantFrom("[1m]", "[1M]"), (base, marker) => {
        expect(stripModelContextMarker(`${base}${marker}`)).toEqual({
          model: base,
          contextMarker: "1m",
        });
      }),
    ));

  it("leaves models without a trailing marker untouched, including mid-name markers", () =>
    fc.assert(
      fc.property(
        fc.oneof(
          baseModelArb,
          fc
            .tuple(baseModelArb, fc.stringMatching(/^[a-z0-9]{1,8}$/))
            .map(([head, tail]) => `${head}[1m]${tail}`),
        ),
        (model) => {
          expect(stripModelContextMarker(model)).toEqual({
            model,
            contextMarker: null,
          });
        },
      ),
    ));

  it("tolerates non-string inputs", () => {
    for (const value of [undefined, null, 42, false, {}, []]) {
      expect(stripModelContextMarker(value)).toEqual({ model: value, contextMarker: null });
    }
  });
});
