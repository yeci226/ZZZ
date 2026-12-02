/**
 * Draw an agent's record-card cutout with a labelled 10% grid, to read off its
 * face box for agentFaces.ts (see docs/record-card-faces.md):
 *
 *   node_modules/.bin/tsx src/scripts/gridAgentCutout.ts 1671 [out.png]
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { loadCutoutImage } from "../utilities/zzz/agentCutout.js";

const id = process.argv[2];
if (!id) throw new Error("usage: gridAgentCutout.ts <agent id> [out.png]");
const out = process.argv[3] ?? path.resolve("previews", "record-cards", `grid-${id}.png`);
const image = await loadCutoutImage(id);
if (!image) throw new Error(`no cutout for ${id}`);
const canvas = createCanvas(image.width, image.height);
const ctx = canvas.getContext("2d");
ctx.fillStyle = "#444444";
ctx.fillRect(0, 0, canvas.width, canvas.height);
ctx.drawImage(image, 0, 0);
ctx.font = "16px sans-serif";
for (let k = 1; k < 20; k++) {
  const major = k % 2 === 0;
  ctx.fillStyle = major ? "#ffee00" : "rgba(255,238,0,0.35)";
  ctx.fillRect((k * image.width) / 20, 0, 1, image.height);
  ctx.fillRect(0, (k * image.height) / 20, image.width, 1);
  if (major) {
    ctx.fillText(`.${k / 2}`, (k * image.width) / 20 + 3, 16);
    ctx.fillText(`.${k / 2}`, 3, (k * image.height) / 20 - 3);
  }
}
writeFileSync(out, canvas.toBuffer("image/png"));
console.log(`${out} (${image.width}x${image.height})`);
