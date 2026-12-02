import { existsSync } from "node:fs";
import path from "node:path";
import {
  createCanvas,
  GlobalFonts,
  type Canvas,
  type Image,
  type SKRSContext2D,
} from "@napi-rs/canvas";
import { loadImageCached } from "../canvas/remoteImage.js";
import { agentCutout, agentInfo, agentName, type Cutout } from "./agentCutout.js";
import type { FaceBox } from "./agentFaces.js";
import {
  ensureZzzCanvasFonts,
  getZzzCanvasFont,
  getZzzOfficialNumberFont,
  normalizeZzzLocale,
} from "./canvasFonts.js";
import { getElementIconPath } from "./elements.js";
import { safeAccent } from "./profileColors.js";

/**
 * Shared drawing for the record cards (/deadly, /shiyu): theme, fonts, the
 * header, section labels and the slanted row of team art. Change the look here.
 */
export const THEME = {
  bg: "#1c1c1e",
  panel: "#26262a",
  panelClear: "rgba(38,38,42,0)",
  slab: "#1a1a1d",
  text: "#eeece8",
  secondary: "#b0aeb4",
  muted: "#7d7b84",
  up: "#84c79b",
  down: "#e09090",
  slabText: "#ffffff",
  slabRank: "rgba(255,255,255,0.78)",
};

export const CARD = {
  width: 1280,
  pad: 40,
  header: 228,
  label: 50,
  rowGap: 12,
  sectionGap: 16,
  row: 208,
  radius: 18,
  /** Team block width, including the last slab's lean. */
  team: 610,
  slant: 44,
  slabGap: 6,
  /** Where every face is placed in its slab: centre height and face height, as fractions of the row. */
  faceY: 0.43,
  faceH: 0.44,
  empty: 96,
};

const ASSETS = path.resolve("src", "assets");

// ---------- fonts ----------
export type Fonts = { title: string; text: string; medium: string; num: string };
let reportFontsReady = false;
let reportFallback = false;
const SCRIPT_FALLBACKS = [
  "/System/Library/Fonts/AppleSDGothicNeo.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
  "C:/Windows/Fonts/malgun.ttf",
];
/**
 * Title in the game's face, numbers in its number face; everything else in
 * Noto Sans TC 400/500, which stays legible small (the game's CJK face blurs).
 */
export function cardFonts(locale: string): Fonts {
  ensureZzzCanvasFonts();
  if (!reportFontsReady) {
    reportFontsReady = true;
    for (const [weight, family] of [
      ["400", "ZZZ Report Regular"],
      ["500", "ZZZ Report Medium"],
    ])
      try {
        GlobalFonts.registerFromPath(path.join(ASSETS, "fonts", "noto", `NotoSansTC-${weight}.ttf`), family);
      } catch {
        // Falls back to the locale font below.
      }
    // Noto Sans TC has no Hangul; without this, Korean text would fall
    // through to the heavy display face. First regular system font found wins.
    for (const file of SCRIPT_FALLBACKS)
      try {
        if (existsSync(file) && GlobalFonts.registerFromPath(file, "ZZZ Report Fallback")) {
          reportFallback = true;
          break;
        }
      } catch {
        // Try the next one.
      }
  }
  const locale_ = getZzzCanvasFont(locale);
  const extra = reportFallback ? `"ZZZ Report Fallback", ` : "";
  return {
    title: locale_,
    text: `"ZZZ Report Regular", ${extra}${locale_}`,
    medium: `"ZZZ Report Medium", ${extra}${locale_}`,
    num: getZzzOfficialNumberFont(locale),
  };
}

/** Fixed strings come in Traditional and Simplified Chinese; every other locale reads English. */
export function copyLocale(locale: string): "tw" | "cn" | "en" {
  const l = normalizeZzzLocale(locale);
  return l === "tw" || l === "cn" ? l : "en";
}

// ---------- small helpers ----------
export const pad2 = (n: number) => String(n).padStart(2, "0");
export const fmt = (n: unknown) => Number(n ?? 0).toLocaleString("en-US");
export const dateLabel = (t: any) => (t?.month ? `${pad2(t.month)}.${pad2(t.day)}` : "");
export const timeLabel = (t: any) =>
  t?.year ? `${pad2(t.month)}.${pad2(t.day)} ${pad2(t.hour)}:${pad2(t.minute)}` : "";

/** A remote or local image, or null. Remote images go through the shared cache (8s timeout). */
export async function loadArt(source: unknown): Promise<Image | null> {
  if (typeof source !== "string" || !source) return null;
  return loadImageCached(source).catch(() => null);
}

export function rounded(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Draw text; with `max`, shrink it until it fits. Returns the drawn width. */
export function text(
  ctx: SKRSContext2D,
  value: string,
  x: number,
  y: number,
  size: number,
  color: string,
  family: string,
  align: CanvasTextAlign = "left",
  max?: number,
) {
  let px = size;
  ctx.font = `${px}px ${family}`;
  while (max && px > 11 && ctx.measureText(value).width > max) ctx.font = `${--px}px ${family}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(value, x, y);
  return ctx.measureText(value).width;
}

/** A number's paint: one colour, or colour stops run across (`h`) or down (`v`) the glyphs. */
export type Paint = string | { dir: "h" | "v"; stops: string[] };

/** Pale gold: a score at its cap, and the top-2% rank. */
export const FULL_PAINT: Paint = { dir: "v", stops: ["#fff9e0", "#ffe08a", "#f2b955"] };

/**
 * Rank colours, taken from the game's five flame ribbons
 * (icons/deadly/rankbg-1…5): top 1% foil, 2% gold (the ribbon's orange, lightened), 5% pink, 20% blue, rest grey.
 */
const RANK_PAINT: Paint[] = [
  { dir: "h", stops: ["#95e4fe", "#a59cf6", "#f0fff4", "#ffdcae"] },
  FULL_PAINT,
  { dir: "v", stops: ["#ffd6f7", "#ff80e7", "#e24cc6"] },
  { dir: "v", stops: ["#d6f5ff", "#62d4ff", "#2a9fe6"] },
  { dir: "v", stops: ["#f1efec", "#b9b5b0", "#8a8681"] },
];
export function rankPaint(percent: number): Paint {
  return RANK_PAINT[percent > 20 ? 4 : percent > 5 ? 3 : percent > 2 ? 2 : percent > 1 ? 1 : 0];
}

/** `text` with a paint; gradients span the drawn glyphs. Returns the drawn width. */
export function paintText(
  ctx: SKRSContext2D,
  value: string,
  x: number,
  y: number,
  size: number,
  paint: Paint,
  family: string,
  align: "left" | "right" = "left",
) {
  if (typeof paint === "string") return text(ctx, value, x, y, size, paint, family, align);
  ctx.font = `${size}px ${family}`;
  const w = ctx.measureText(value).width;
  const left = align === "right" ? x - w : x;
  const g =
    paint.dir === "h"
      ? ctx.createLinearGradient(left, 0, left + w, 0)
      : ctx.createLinearGradient(0, y - size * 0.74, 0, y);
  paint.stops.forEach((stop, i) => g.addColorStop(i / (paint.stops.length - 1), stop));
  ctx.fillStyle = g;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(value, x, y);
  return w;
}

export function contain(image: { width: number; height: number }, w: number, h: number) {
  const s = Math.min(w / image.width, h / image.height);
  return { w: image.width * s, h: image.height * s };
}

const trimCache = new WeakMap<object, Canvas | Image>();
/** The picture without its transparent margins. */
export function trimmed(image: Image): Canvas | Image {
  const hit = trimCache.get(image);
  if (hit) return hit;
  const c = createCanvas(image.width, image.height);
  const g = c.getContext("2d");
  g.drawImage(image, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width,
    y0 = c.height,
    x1 = 0,
    y1 = 0;
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++)
      if (d[(y * c.width + x) * 4 + 3] > 16) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  let result: Canvas | Image = image;
  if (x1 > x0 && y1 > y0) {
    const o = createCanvas(x1 - x0 + 1, y1 - y0 + 1);
    o.getContext("2d").drawImage(c, -x0, -y0);
    result = o;
  }
  trimCache.set(image, result);
  return result;
}

// ---------- header and section labels ----------
export type HeaderStat =
  | { kind: "rank"; label: string; percent: number }
  | { kind: "stars"; icon: Image | null; count: number }
  | { kind: "rating"; image: Image | null }
  | { kind: "diff"; label: string; diff: number };

/**
 * Card header: optional player line, title, period line on the left; the total
 * score on the right with its stats below, read left to right.
 */
export function drawHeader(
  ctx: SKRSContext2D,
  f: Fonts,
  opts: {
    player?: { name: string; icon: Image | null } | null;
    title: string;
    subtitle: string;
    score: unknown;
    /** The total is at its cap. */
    full?: boolean;
    stats: HeaderStat[];
  },
) {
  const { width: W, pad: P } = CARD;
  if (opts.player && (opts.player.name || opts.player.icon)) {
    let nx = P;
    if (opts.player.icon) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(P + 18, 56, 18, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(opts.player.icon, P, 38, 36, 36);
      ctx.restore();
      nx = P + 48;
    }
    text(ctx, opts.player.name, nx, 63, 19, THEME.secondary, f.medium, "left", 420);
  }
  text(ctx, opts.title, P, 146, 60, THEME.text, f.title, "left", 640);
  text(ctx, opts.subtitle, P, 186, 18, THEME.muted, f.text);
  paintText(ctx, fmt(opts.score), W - P, 136, 112, opts.full ? FULL_PAINT : THEME.text, f.num, "right");

  // Right to left from the edge.
  let hx = W - P;
  const hy = 190;
  for (const stat of [...opts.stats].reverse()) {
    if (stat.kind === "diff") {
      const up = stat.diff >= 0;
      hx -= text(ctx, `${up ? "+" : "−"}${fmt(Math.abs(stat.diff))}`, hx, hy, 20, up ? THEME.up : THEME.down, f.medium, "right");
      hx -= text(ctx, `${stat.label} `, hx, hy, 18, THEME.muted, f.text, "right") + 32;
    } else if (stat.kind === "stars") {
      hx -= text(ctx, `× ${stat.count}`, hx, hy, 30, THEME.text, f.num, "right") + 8;
      if (stat.icon) ctx.drawImage(stat.icon, hx - 32, hy - 27, 32, 32);
      hx -= 32 + 32;
    } else if (stat.kind === "rating") {
      // The game's rating pictures share one 2:1 canvas; drawn whole so they line up.
      if (!stat.image) continue;
      ctx.drawImage(stat.image, hx - 88, hy - 36, 88, 44);
      hx -= 88 + 28;
    } else {
      hx -= paintText(ctx, `${stat.percent.toFixed(2)}%`, hx, hy, 34, rankPaint(stat.percent), f.num, "right") + 8;
      hx -= text(ctx, stat.label, hx, hy - 1, 22, THEME.secondary, f.medium, "right") + 32;
    }
  }
}

/** Section name on the left; optionally a rank on the right edge. Returns where trailing items may start. */
export function drawSectionLabel(
  ctx: SKRSContext2D,
  f: Fonts,
  y: number,
  label: string,
  rank?: { label: string; percent: number } | null,
) {
  const { width: W, pad: P } = CARD;
  const lw = text(ctx, label, P, y + 32, 22, THEME.text, f.medium);
  if (rank) {
    const w = paintText(ctx, `${rank.percent.toFixed(2)}%`, W - P, y + 34, 30, rankPaint(rank.percent), f.num, "right");
    text(ctx, rank.label, W - P - w - 8, y + 33, 20, THEME.secondary, f.medium, "right");
  }
  return P + lw + 16;
}

/** A row-wide panel holding one quiet line, for a section without battles. */
export function drawMessageRow(ctx: SKRSContext2D, f: Fonts, y: number, message: string) {
  const { width: W, pad: P } = CARD;
  rounded(ctx, P, y, W - P * 2, CARD.empty, CARD.radius);
  ctx.fillStyle = THEME.panel;
  ctx.fill();
  text(ctx, message, W / 2, y + CARD.empty / 2 + 6, 18, THEME.muted, f.text, "center", W - P * 4);
}

// ---------- art placement ----------
export type Slab = { x: number; y: number; w: number; h: number; slant: number; first: boolean };
export type Placement = { left: number; top: number; dw: number; dh: number };

/** Parallelogram leaning right; the first slab's left edge is straight. */
export function slabPath(ctx: SKRSContext2D, s: Slab) {
  ctx.beginPath();
  ctx.moveTo(s.first ? s.x : s.x + s.slant, s.y);
  ctx.lineTo(s.x + s.w + s.slant, s.y);
  ctx.lineTo(s.x + s.w, s.y + s.h);
  ctx.lineTo(s.x, s.y + s.h);
  ctx.closePath();
}

/**
 * Where to draw a cutout in a slab. Filling the slab comes first: the picture
 * always covers the slab's whole box (zoomed in or moved if it has to be; the
 * glow behind shows only through the art's own transparent parts). Within
 * that, the face goes as close as possible to the common spot (slab centre,
 * `faceY` down) at the common size (`faceH` of the row).
 */
export function placeArt(image: { width: number; height: number }, face: FaceBox | null, faceX: number, s: Slab): Placement {
  const sw = s.w + s.slant;
  const cx = s.x + sw / 2;
  const W = image.width;
  const H = image.height;
  const cover = Math.max(s.h / H, sw / W);
  // Without a measured face: fill the height and centre the known face x.
  const scale = face ? Math.max((s.h * CARD.faceH) / (face[2] * H), cover) : Math.max((s.h * 1.04) / H, cover);
  const dw = W * scale;
  const dh = H * scale;
  const left = Math.min(s.x, Math.max(s.x + sw - dw, cx - (face ? face[0] : faceX) * dw));
  const top = face ? Math.min(s.y, Math.max(s.y + s.h - dh, s.y + s.h * CARD.faceY - face[1] * dh)) : s.y;
  return { left, top, dw, dh };
}

// ---------- team art row ----------
export type TeamAgent = {
  id: string;
  element: number;
  subElement?: number | null;
  rank: number;
  squareUrl?: string;
};

export function teamFromAvatars(list: unknown): TeamAgent[] {
  return (Array.isArray(list) ? list : []).slice(0, 3).map((a: any) => ({
    id: String(a?.id ?? ""),
    element: Number(a?.element_type),
    subElement: a?.sub_element_type ?? null,
    rank: Number(a?.rank ?? 0),
    squareUrl: typeof a?.role_square_url === "string" ? a.role_square_url : undefined,
  }));
}

/** Start loading every team's art at once, so a cold cache is waited on once rather than row by row. */
export function prefetchTeams(avatarLists: unknown[]) {
  for (const list of avatarLists)
    for (const agent of teamFromAvatars(list)) void agentCutout(agent.id);
}

/** The slabs of a team block starting at `x`, `width` wide (including the lean). */
export function teamSlabs(x: number, y: number, width: number): Slab[] {
  const pw = (width - CARD.slant - CARD.slabGap * 2) / 3;
  return [0, 1, 2].map((i) => ({
    x: x + i * (pw + CARD.slabGap),
    y,
    w: pw,
    h: CARD.row,
    slant: CARD.slant,
    first: i === 0,
  }));
}

/**
 * Short name: the part before "·". For agents whose Chinese name is written
 * as given·family ("雨果·維拉德"), languages that use a space or " - " instead
 * are cut there too ("Hugo Vlad" → "Hugo", "Soldier 0 - Anby" → "Soldier 0").
 */
export function shortName(name: string, compound = false): string {
  const cut = name.split(/[·・]/)[0].trim();
  if (cut !== name.trim() || !compound) return cut;
  const dash = cut.indexOf(" - ");
  if (dash > 0) return cut.slice(0, dash).trim();
  const space = cut.indexOf(" ");
  return space > 0 ? cut.slice(0, space) : cut;
}

/** The agent's slab name in the reader's language. */
export function slabName(id: string, locale: string): string {
  const compound = /[·・]/.test(agentName(id, "tw") + agentName(id, "cn"));
  return shortName(agentName(id, locale), compound);
}

type SlabArt = { cutout: Cutout; square: Image | null; icon: Image | null };
async function slabArt(agent: TeamAgent): Promise<SlabArt> {
  const iconPath = getElementIconPath(agent.element, agent.subElement, agent.id);
  const [cutout, icon] = await Promise.all([agentCutout(agent.id), loadArt(iconPath)]);
  const square = cutout ? null : await loadArt(agent.squareUrl);
  return { cutout, square, icon };
}

/** One slab: dark ground, the agent's colour glowing behind the face, the art, a shaded foot with one line. */
export function drawSlab(
  ctx: SKRSContext2D,
  f: Fonts,
  locale: string,
  agent: TeamAgent,
  art: SlabArt,
  s: Slab,
  clip: () => void,
) {
  const sw = s.w + s.slant;
  const cx = s.x + sw / 2;
  const accent = safeAccent(agentInfo(agent.id)?.color, agent.element);
  ctx.save();
  clip();
  ctx.clip();
  slabPath(ctx, s);
  ctx.clip();
  ctx.fillStyle = THEME.slab;
  ctx.fillRect(s.x, s.y, sw, s.h);
  const glow = ctx.createRadialGradient(cx, s.y + s.h * 0.42, 10, cx, s.y + s.h * 0.42, s.w * 0.85);
  glow.addColorStop(0, `${accent}cc`);
  glow.addColorStop(1, `${accent}00`);
  ctx.fillStyle = glow;
  ctx.fillRect(s.x, s.y, sw, s.h);
  if (art.cutout) {
    const p = placeArt(art.cutout.image, art.cutout.face, art.cutout.faceX, s);
    ctx.drawImage(art.cutout.image, p.left, p.top, p.dw, p.dh);
  } else if (art.square) {
    const r = contain(art.square, sw, s.h);
    ctx.drawImage(art.square, cx - r.w / 2, s.y + s.h - r.h, r.w, r.h);
  }
  const shade = ctx.createLinearGradient(0, s.y + s.h * 0.62, 0, s.y + s.h);
  shade.addColorStop(0, "rgba(0,0,0,0)");
  shade.addColorStop(1, "rgba(0,0,0,0.8)");
  ctx.fillStyle = shade;
  ctx.fillRect(s.x, s.y, sw, s.h);
  ctx.restore();

  // One quiet line at the foot: element, short name, mindscape — all the same size.
  const fy = s.y + s.h - 15;
  let lx = s.x + 14;
  if (art.icon) {
    ctx.drawImage(art.icon, lx, fy - 17, 20, 20);
    lx += 26;
  }
  const rank = `M${Number.isFinite(agent.rank) ? agent.rank : 0}`;
  const rw = text(ctx, rank, s.x + s.w - 10, fy, 18, THEME.slabRank, f.medium, "right");
  const name = slabName(agent.id, locale);
  if (name) text(ctx, name, lx, fy, 18, THEME.slabText, f.medium, "left", s.x + s.w - 10 - rw - 8 - lx);
}

/**
 * The team block of a row: up to three slanted slabs from `x`, `width` wide,
 * clipped to the row's rounded panel (`clip` draws that path).
 */
export async function drawTeam(
  ctx: SKRSContext2D,
  f: Fonts,
  locale: string,
  team: TeamAgent[],
  x: number,
  y: number,
  width: number,
  clip: () => void,
) {
  const slabs = teamSlabs(x, y, width);
  const arts = await Promise.all(team.map(slabArt));
  team.forEach((agent, i) => drawSlab(ctx, f, locale, agent, arts[i], slabs[i], clip));
}

/** Row panel with an enemy picture standing at the right end, its left edge fading into the panel. */
export function drawRowPanel(ctx: SKRSContext2D, x: number, y: number, w: number, enemy: Image | null) {
  ctx.save();
  rounded(ctx, x, y, w, CARD.row, CARD.radius);
  ctx.clip();
  ctx.fillStyle = THEME.panel;
  ctx.fillRect(x, y, w, CARD.row);
  if (enemy) {
    const r = contain(enemy, 300, CARD.row + 40);
    ctx.globalAlpha = 0.85;
    ctx.drawImage(enemy, x + w - r.w + 20, y + CARD.row - r.h + 20, r.w, r.h);
    ctx.globalAlpha = 1;
    const bl = x + w - r.w + 20;
    const veil = ctx.createLinearGradient(bl - 2, 0, bl + 110, 0);
    veil.addColorStop(0, THEME.panel);
    veil.addColorStop(1, THEME.panelClear);
    ctx.fillStyle = veil;
    ctx.fillRect(bl - 2, y, 114, CARD.row);
  }
  ctx.restore();
}

export type RowResult = {
  score: unknown;
  /** The score is at this room's cap. */
  full?: boolean;
  /** Three stars (Deadly Assault) or a rating picture (Shiyu Defense node). */
  stars?: { count: number; on: Image | null; off: Image | null };
  rating?: Image | null;
  buff?: { name: string; icon: Image | null } | null;
  buddy?: Image | null;
  /** Boss name, or the node name. */
  name: string;
  time: string;
};

/** A full-width result row: team on the left, score, stars/rating + buff + Bangboo, name, time. */
export async function drawResultRow(
  ctx: SKRSContext2D,
  f: Fonts,
  locale: string,
  y: number,
  team: TeamAgent[],
  enemy: Image | null,
  result: RowResult,
) {
  const x0 = CARD.pad;
  const w0 = CARD.width - CARD.pad * 2;
  drawRowPanel(ctx, x0, y, w0, enemy);
  await drawTeam(ctx, f, locale, team, x0, y, CARD.team, () => rounded(ctx, x0, y, w0, CARD.row, CARD.radius));

  const tx = x0 + CARD.team + 8 + 16;
  paintText(ctx, fmt(result.score), tx, y + 94, 96, result.full ? FULL_PAINT : THEME.text, f.num);
  let bx = tx + 3 * 42 + 22;
  if (result.rating !== undefined) {
    bx = tx;
    if (result.rating) {
      const rt = trimmed(result.rating);
      const rr = contain(rt, 90, 40);
      ctx.drawImage(rt, tx, y + 106, rr.w, rr.h);
      bx = tx + rr.w + 20;
    }
  } else if (result.stars) {
    const count = Math.max(0, Math.min(3, result.stars.count));
    for (let i = 0; i < 3; i++) {
      const icon = i < count ? result.stars.on : result.stars.off;
      if (icon) ctx.drawImage(icon, tx + i * 42, y + 106, 38, 38);
    }
  }
  let ex = bx;
  if (result.buff?.name) {
    if (result.buff.icon) {
      ctx.drawImage(result.buff.icon, bx, y + 109, 32, 32);
      ex += 40;
    }
    ex += text(ctx, result.buff.name, ex, y + 132, 20, THEME.text, f.medium, "left", 260) + 26;
  }
  if (result.buddy) {
    const b = trimmed(result.buddy);
    const r = contain(b, 60, 50);
    ctx.drawImage(b, ex, y + 125 - r.h / 2, r.w, r.h);
  }
  text(ctx, result.name, tx, y + 172, 19, THEME.secondary, f.medium, "left", 300);
  text(ctx, result.time, tx, y + 195, 15, THEME.muted, f.text);
}

/** A half-width team row (no score): team on the left, the Bangboo standing in the space to its right. */
export async function drawTeamRow(
  ctx: SKRSContext2D,
  f: Fonts,
  locale: string,
  x: number,
  y: number,
  width: number,
  team: TeamAgent[],
  buddy: Image | null,
) {
  const teamWidth = width - 84;
  drawRowPanel(ctx, x, y, width, null);
  await drawTeam(ctx, f, locale, team, x, y, teamWidth, () => rounded(ctx, x, y, width, CARD.row, CARD.radius));
  if (buddy) {
    const b = trimmed(buddy);
    const r = contain(b, 88, 104);
    const bcx = (x + teamWidth + x + width) / 2 - 10;
    ctx.drawImage(b, bcx - r.w / 2, y + CARD.row - 16 - r.h, r.w, r.h);
  }
}

/** A new card canvas filled with the page colour. */
export function newCard(height: number) {
  const canvas = createCanvas(CARD.width, Math.ceil(height));
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = THEME.bg;
  ctx.fillRect(0, 0, CARD.width, Math.ceil(height));
  return { canvas, ctx };
}
