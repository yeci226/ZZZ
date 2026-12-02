/**
 * Download every agent's record-card cutout into data/zzz-cutouts/ so the first
 * /deadly or /shiyu after a deploy does not wait on nanoka. Run once per deploy:
 *
 *   node_modules/.bin/tsx src/scripts/prewarmAgentCutouts.ts
 *
 * Agents that are already cached are skipped. Exits non-zero only if nothing
 * could be fetched at all; see docs/record-card-faces.md; agents nanoka lacks fall back to their square avatar.
 */
import { agentCutout, knownAgentIds } from "../utilities/zzz/agentCutout.js";
import { AGENT_FACES } from "../utilities/zzz/agentFaces.js";

const ids = process.argv.slice(2).length ? process.argv.slice(2) : knownAgentIds();
const missing: string[] = [];
const noFace: string[] = [];
let index = 0;
async function worker() {
  while (index < ids.length) {
    const id = ids[index++];
    const cutout = await agentCutout(id);
    if (!cutout) missing.push(id);
    else if (!AGENT_FACES[id]) noFace.push(id);
  }
}
await Promise.all(Array.from({ length: 4 }, worker));

console.log(`cutouts ready: ${ids.length - missing.length}/${ids.length}`);
if (missing.length) console.log(`no cutout (square avatar fallback): ${missing.sort().join(" ")}`);
if (noFace.length) console.log(`no face box (face-x fallback): ${noFace.sort().join(" ")}`);
process.exit(missing.length === ids.length ? 1 : 0);
