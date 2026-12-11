import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Work around a native leak in @napi-rs/canvas (seen on 0.1.100, PC and Mac):
 * `loadImage(<file path>)` passes the path to the native side, which reads the
 * file and never frees those bytes, so every call leaks the file's size even
 * after the Image is collected (40 loads of a 1.26 MB PNG: +55 MB RSS by path,
 * +2 MB from a Buffer). The bot loads local art and icons by path on every
 * render. Reading the file here and handing over a Buffer decodes the same
 * bytes with the same decoder, and the Buffer is freed with the Image.
 *
 * Must be evaluated before any module imports "@napi-rs/canvas": index.ts
 * imports it first. It patches the CommonJS exports through require (an ESM
 * import here would freeze the original into the package's ESM facade); ESM
 * imports of the package made afterwards see the wrapped function.
 */
type LoadImage = ((source: unknown, options?: unknown) => Promise<unknown>) & { readsFilesFirst?: true };

// Resolved from the project root, which the bot already runs in (assets are cwd-relative).
// If it cannot be resolved from there, leave the package alone rather than fail startup.
const canvas = (() => {
  try {
    return createRequire(path.join(process.cwd(), "package.json"))("@napi-rs/canvas") as { loadImage: LoadImage };
  } catch {
    return null;
  }
})();
const original = canvas?.loadImage;

const isLocalPath = (source: string) => !/^\s*(https?:|data:)/i.test(source);

if (canvas && original && !original.readsFilesFirst) {
  const wrapped: LoadImage = async (source, options) => {
    if ((typeof source === "string" && isLocalPath(source)) || (source instanceof URL && source.protocol === "file:")) {
      // Not a readable file: let the original decide (it treats it as a URL or rejects), as before.
      const data = await readFile(source).catch(() => null);
      if (data) return original(data, options);
    }
    return original(source, options);
  };
  wrapped.readsFilesFirst = true;
  canvas.loadImage = wrapped;
}

/** Whether loadImage in this isolate reads files first (shown in the memory log line). */
export const loadImageFixActive = (): boolean => !!canvas?.loadImage.readsFilesFirst;
