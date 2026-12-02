/**
 * Overview of every agent's art in a record-card slab, to check the face boxes
 * in agentFaces.ts:
 *
 *   node_modules/.bin/tsx src/scripts/previewAgentFaces.ts [out.png]
 *
 * Each agent is drawn as on the card, at the slab size of the full-width rows
 * (top) and of the half-width Shiyu rows (bottom). GUIDES=1 adds a thin box
 * where the face should sit; IDS="1091 1431" limits the sheet. The console
 * lists how much of each slab the art leaves transparent (the glow shows there).
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { agentCutout, agentName, knownAgentIds } from "../utilities/zzz/agentCutout.js";
import { AGENT_FACES } from "../utilities/zzz/agentFaces.js";
import {
  CARD,
  cardFonts,
  drawSlab,
  placeArt,
  slabPath,
  teamSlabs,
  text,
  type Slab,
} from "../utilities/zzz/recordCard.js";

const out = process.argv[2] ?? path.resolve("previews", "record-cards", "faces-overview.png");
const ids = (process.env.IDS?.split(/[ ,]+/).filter(Boolean) ?? knownAgentIds()).sort();
const guides = process.env.GUIDES === "1";
const f = cardFonts("tw");
const wide = teamSlabs(0, 0, CARD.team)[1];
const narrow = teamSlabs(0, 0, (CARD.width - CARD.pad * 2 - CARD.rowGap) / 2 - 84)[1];
const cellW = Math.ceil(wide.w + wide.slant) + 14;
const cellH = CARD.row * 2 + 8 + 30;
const cols = Number(process.env.COLS ?? 8);
const rows = Math.ceil(ids.length / cols);
const canvas = createCanvas(cols * cellW + 14, rows * cellH + 10);
const ctx = canvas.getContext("2d");
ctx.fillStyle = "#1c1c1e";
ctx.fillRect(0, 0, canvas.width, canvas.height);

/** Share of the slab where the art is (nearly) transparent. */
function gapShare(image: any, face: any, faceX: number, s: Slab) {
  const sw = Math.ceil(s.w + s.slant);
  const c = createCanvas(sw, s.h);
  const g = c.getContext("2d");
  const local = { ...s, x: 0, y: 0 };
  slabPath(g, local);
  g.clip();
  g.fillStyle = "#000";
  g.fillRect(0, 0, sw, s.h);
  g.globalCompositeOperation = "destination-out";
  const p = placeArt(image, face, faceX, local);
  g.drawImage(image, p.left, p.top, p.dw, p.dh);
  const d = g.getImageData(0, 0, sw, s.h).data;
  let open = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 96) open++;
  return open / ((s.w + s.slant / 2) * s.h);
}

const notes: string[] = [];
for (const [index, id] of ids.entries()) {
  const x = 8 + (index % cols) * cellW;
  const y = 6 + Math.floor(index / cols) * cellH;
  const cutout = await agentCutout(id);
  const boxed = Boolean(AGENT_FACES[id]);
  text(ctx, `${id} ${agentName(id, "tw")}`, x, y + 20, 15, boxed ? "#b0aeb4" : "#e09090", f.medium, "left", cellW - 12);
  for (const [k, base] of [wide, narrow].entries()) {
    const s: Slab = { ...base, x: x + (k ? (wide.w - narrow.w) / 2 : 0), y: y + 28 + k * (CARD.row + 6), first: false };
    // The element isn't in the name list; the slab's colour comes from the agent's own colour anyway.
    drawSlab(ctx, f, "tw", { id, element: 0, rank: 0 }, { cutout, square: null, icon: null }, s, () => slabPath(ctx, s));
    if (guides) {
      const cx = s.x + (s.w + s.slant) / 2;
      const cy = s.y + s.h * CARD.faceY;
      const fh = s.h * CARD.faceH;
      ctx.strokeStyle = "rgba(0,255,160,0.6)";
      ctx.lineWidth = 1;
      ctx.strokeRect(cx - fh * 0.4, cy - fh / 2, fh * 0.8, fh);
    }
    if (!cutout) text(ctx, "no cutout", s.x + 40, s.y + 100, 18, "#e09090", f.medium);
    else {
      const share = gapShare(cutout.image, cutout.face, cutout.faceX, s);
      if (share > 0.05) notes.push(`${id} ${k ? "narrow" : "wide"}: ${(share * 100).toFixed(0)}% transparent`);
    }
  }
}
writeFileSync(out, canvas.toBuffer("image/png"));
console.log(`${ids.length} agents, ${ids.filter((id) => !AGENT_FACES[id]).length} without a face box`);
if (notes.length) console.log(notes.join("\n"));
