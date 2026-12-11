import path from "node:path";
import fs from "node:fs";
import axios from "axios";
import { createCanvas, loadImage, type Image } from "@napi-rs/canvas";
import { loadAgentCardArt } from "./profileCharacterFormal.js";
import { normalizeZzzLocale } from "./canvasFonts.js";
import { AGENT_FACES, type FaceBox } from "./agentFaces.js";
import { createDecodedCache, imageBytes } from "../canvas/decodedCache.js";

/**
 * Agent art for record cards: nanoka's transparent M6 mindscape, trimmed to
 * the figures and cached under data/zzz-cutouts. `face` is the measured face
 * box (see agentFaces.ts); agents without one get the face x mapped from the
 * annotated profile art instead.
 */
export const CUTOUT_DIR = path.resolve("data", "zzz-cutouts");
const NANOKA = "https://static.nanoka.cc/assets/zzz";
const ASSETS = path.resolve("src", "assets");
/**
 * Agents nanoka has no mindscape cutout for. 1551 follows the protagonist, so
 * its full mindscape exists per protagonist; the Fandom wiki has both as
 * transparent art (the other is Mindscape_Pyrois_Full_Belle.png).
 */
const OTHER_SOURCE: Record<string, string> = {
  "1551":
    "https://static.wikia.nocookie.net/zenless-zone-zero/images/7/75/Mindscape_Pyrois_Full_Wise.png/revision/latest?format=original",
};

type AgentNames = Record<string, Record<string, { name: string; color?: string }>>;
let agentNames: AgentNames | undefined;
function names(): AgentNames {
  if (!agentNames) {
    try {
      agentNames = JSON.parse(
        fs.readFileSync(path.join(ASSETS, "disc-leaderboard-names.json"), "utf8"),
      ) as AgentNames;
    } catch {
      agentNames = {};
    }
  }
  return agentNames;
}

/** Traditional Chinese entry (name + colour); the profile art lookup is keyed on it. */
export function agentInfo(id: string) {
  return names().tw?.[id];
}

/** The agent's name in the reader's language, falling back to English, then Traditional Chinese. */
export function agentName(id: string, locale: string): string {
  const all = names();
  return all[normalizeZzzLocale(locale)]?.[id]?.name ?? all.en?.[id]?.name ?? all.tw?.[id]?.name ?? "";
}

/** Every agent id the bot knows. */
export function knownAgentIds(): string[] {
  return Object.keys(names().tw ?? {});
}

export type Cutout = { image: Image; faceX: number; face: FaceBox | null } | null;

/** Download (or read from the cache) the trimmed cutout. Throws when nanoka has none. */
export async function loadCutoutImage(id: string): Promise<Image | null> {
  if (!/^\d{4}$/.test(id)) return null;
  const file = path.join(CUTOUT_DIR, `${id}.png`);
  if (fs.existsSync(file)) return loadImage(file);
  const response = await axios.get(OTHER_SOURCE[id] ?? `${NANOKA}/Mindscape_${id}_3.webp`, {
    responseType: "arraybuffer",
    timeout: 20_000,
  });
  const source = await loadImage(Buffer.from(response.data));
  const scan = createCanvas(source.width, source.height).getContext("2d");
  scan.drawImage(source, 0, 0);
  const { data } = scan.getImageData(0, 0, source.width, source.height);
  let left = source.width,
    top = source.height,
    right = -1,
    bottom = -1;
  for (let y = 0; y < source.height; y += 2)
    for (let x = 0; x < source.width; x += 2)
      if (data[(y * source.width + x) * 4 + 3] > 8) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
  if (right < left) return null;
  // Trim to the figures and keep at most 900px tall.
  const cw = right - left + 1,
    ch = bottom - top + 1;
  const scale = Math.min(1, 900 / ch);
  const out = createCanvas(Math.round(cw * scale), Math.round(ch * scale));
  out.getContext("2d").drawImage(source, left, top, cw, ch, 0, 0, out.width, out.height);
  fs.mkdirSync(CUTOUT_DIR, { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, out.toBuffer("image/png"));
  fs.renameSync(temporary, file);
  return loadImage(file);
}

function grayPixels(image: any, w: number, h: number, background = "#ffffff") {
  const ctx = createCanvas(w, h).getContext("2d");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(image, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++)
    gray[i] = rgba[i * 4] * 0.3 + rgba[i * 4 + 1] * 0.59 + rgba[i * 4 + 2] * 0.11;
  return gray;
}
function alphaPixels(image: any, w: number, h: number) {
  const ctx = createCanvas(w, h).getContext("2d");
  ctx.drawImage(image, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const alpha = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) alpha[i] = rgba[i * 4 + 3] > 128 ? 1 : 0;
  return alpha;
}

/**
 * Face positions are annotated on the white-background art the profile uses,
 * which frames the same picture differently. Find where the cutout sits inside
 * that art (scale + offset, best grey-level match) and carry the face across.
 */
export function mapFaceX(local: any, faceX: number, cutout: any): number {
  const LW = 160,
    LH = Math.max(1, Math.round((LW * local.height) / local.width));
  const target = grayPixels(local, LW, LH);
  let best = { cost: Infinity, x: 0, w: LW };
  for (let k = 0.6; k <= 1.45; k += 0.025) {
    const ch = Math.round(LH * k),
      cw = Math.max(1, Math.round((ch * cutout.width) / cutout.height));
    const gray = grayPixels(cutout, cw, ch);
    const alpha = alphaPixels(cutout, cw, ch);
    for (let oy = -Math.round(LH * 0.15); oy <= Math.round(LH * 0.15); oy += 2)
      for (let ox = -cw + Math.round(LW * 0.4); ox <= LW - Math.round(LW * 0.4); ox += 2) {
        let sum = 0,
          count = 0;
        for (let y = 0; y < ch; y += 2) {
          const ty = y + oy;
          if (ty < 0 || ty >= LH) continue;
          for (let x = 0; x < cw; x += 2) {
            const tx = x + ox;
            if (tx < 0 || tx >= LW || !alpha[y * cw + x]) continue;
            sum += Math.abs(gray[y * cw + x] - target[ty * LW + tx]);
            count++;
          }
        }
        // Require real overlap so a tiny corner can't win.
        if (count < (LW * LH) / 4 / 5) continue;
        const cost = sum / count;
        if (cost < best.cost) best = { cost, x: ox, w: cw };
      }
  }
  if (!Number.isFinite(best.cost)) return 0.5;
  return Math.min(1, Math.max(0, (faceX * LW - best.x) / best.w));
}

function cachedFaceX(id: string, local: any, faceX: number, cutout: Image): number {
  const file = path.join(CUTOUT_DIR, `${id}.json`);
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved.source === faceX && Number.isFinite(saved.faceX)) return saved.faceX;
  } catch {
    // Not mapped yet.
  }
  const mapped = mapFaceX(local, faceX, cutout);
  try {
    fs.writeFileSync(file, JSON.stringify({ source: faceX, faceX: mapped }));
  } catch {
    // Mapping again next time is fine.
  }
  return mapped;
}

/** Face x for an agent without a measured box: carried over from the profile art's annotation. */
async function fallbackFaceX(id: string, image: Image): Promise<number> {
  const local = await loadAgentCardArt(id, agentInfo(id)?.name).catch(() => null);
  return local ? cachedFaceX(id, local.image, local.faceX, image) : 0.5;
}

// A miss is retried after a while instead of for every slab of every card.
const MISS_TTL_MS = 10 * 60_000;
// A decoded cutout is ~6 MB (all 64 agents: ~400 MB). Keep about one card's
// worth (a deadly card shows 9) for the follow-up buttons, then let it go.
const cutoutCache = createDecodedCache<Cutout>({
  maxBytes: 64 * 1024 * 1024,
  idleMs: 10 * 60_000,
  sizeOf: (cutout) => imageBytes(cutout?.image),
});
/**
 * The agent's cutout, or null when nanoka has none (the card then falls back
 * to the square avatar). Never rejects.
 */
export function agentCutout(id: string): Promise<Cutout> {
  const fresh = !cutoutCache.peek(id);
  const promise = cutoutCache.get(id, () => loadCutout(id));
  // A miss is retried MISS_TTL_MS after it was found, even while cards keep asking for it.
  if (fresh)
    void promise.then((cutout) => {
      if (!cutout) setTimeout(() => cutoutCache.peek(id) === promise && cutoutCache.delete(id), MISS_TTL_MS).unref?.();
    });
  return promise;
}

async function loadCutout(id: string): Promise<Cutout> {
  try {
    const image = await loadCutoutImage(id).catch((error) => {
      console.warn(`[record-card] cutout ${id}: ${error?.message ?? error}`);
      return null;
    });
    if (!image) return null;
    const face = AGENT_FACES[id] ?? null;
    return { image, face, faceX: face ? face[0] : await fallbackFaceX(id, image) };
  } catch {
    return null;
  }
}

/** Test hook. */
export function clearAgentCutoutCache() {
  cutoutCache.clear();
}
