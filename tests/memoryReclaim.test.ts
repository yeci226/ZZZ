jest.mock("../src/utilities/core/logger.js", () => ({
  __esModule: true,
  default: class {
    info() {}
    warn() {}
    error() {}
  },
}));

import { describeCaches, exposeGc, reclaimNativeMemory } from "../src/utilities/core/memoryReclaim";

describe("native memory reclaim", () => {
  it("gets a working gc() without --expose-gc", () => {
    const gc = exposeGc();
    expect(typeof gc).toBe("function");
    expect(() => gc!()).not.toThrow();
  });

  it("collects twice, an event-loop turn apart", async () => {
    const gc = jest.fn();
    await reclaimNativeMemory(gc);
    expect(gc).toHaveBeenCalledTimes(2);
  });

  it("describes the caches for the memory log", () => {
    const text = describeCaches({ guilds: { cache: { size: 3 } }, channels: { cache: { size: 40 } } });
    expect(text).toMatch(/^guilds 3 · channels 40 · decoded images \d+ MB · loadImage fix (on|OFF)$/);
  });
});
