import "../src/utilities/canvas/loadImageFix";
import { loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";

const FILE = "./src/assets/images/None.png";

describe("loadImage file workaround", () => {
  it("is what later imports of @napi-rs/canvas get", () => {
    expect((loadImage as any).readsFilesFirst).toBe(true);
    expect((require("@napi-rs/canvas").loadImage as any).readsFilesFirst).toBe(true);
  });

  it("decodes a local file from a Buffer, with the same result as the bytes themselves", async () => {
    const fromPath: any = await loadImage(FILE);
    const fromBytes: any = await loadImage(readFileSync(FILE));
    expect(Buffer.isBuffer(fromPath.src)).toBe(true);
    expect([fromPath.width, fromPath.height]).toEqual([fromBytes.width, fromBytes.height]);
    expect(fromPath.width).toBeGreaterThan(0);
  });

  it("still rejects a path that is not a file", async () => {
    await expect(loadImage("./src/assets/images/does-not-exist.png")).rejects.toBeTruthy();
  });
});
