/**
 * Render the record cards from the sample data in previews/record-cards/:
 *
 *   node_modules/.bin/tsx src/scripts/previewRecordCards.ts [locale] [suffix]
 *
 * Writes deadly-<suffix>.png, deadly-empty-<suffix>.png and shiyu-<suffix>.png
 * (suffix defaults to "final").
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { drawDeadlyCard } from "../utilities/zzz/deadlyCard.js";
import { drawShiyuCard } from "../utilities/zzz/shiyu/card.js";

const DIR = path.resolve("previews", "record-cards");
const locale = process.argv[2] ?? "tw";
const suffix = process.argv[3] ?? "final";
const deadly = JSON.parse(readFileSync(path.join(DIR, "deadly-p49.json"), "utf8"));
const shiyu = JSON.parse(readFileSync(path.join(DIR, "shiyu-history.json"), "utf8")).entries[0].data;

const started = Date.now();
writeFileSync(path.join(DIR, `deadly-${suffix}.png`), await drawDeadlyCard(locale, deadly, { previous: { period: 48, score: 124823 } }));
writeFileSync(path.join(DIR, `deadly-empty-${suffix}.png`), await drawDeadlyCard(locale, { ...deadly, list: [], hard_list: [] }));
writeFileSync(path.join(DIR, `shiyu-${suffix}.png`), await drawShiyuCard(locale, shiyu));
console.log(`rendered in ${Date.now() - started} ms`);
