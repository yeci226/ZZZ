import path from "node:path";
import {
  CARD,
  cardFonts,
  copyLocale,
  dateLabel,
  drawHeader,
  drawResultRow,
  drawSectionLabel,
  drawTeamRow,
  loadArt,
  newCard,
  prefetchTeams,
  teamFromAvatars,
  text,
  THEME,
  timeLabel,
  type HeaderStat,
} from "../recordCard.js";

/** Shiyu Defense record card, on the same parts as the Deadly Assault card. */

const COPY = {
  tw: {
    title: "式輿防衛戰",
    period: (n: number) => `第 ${n} 期`,
    floors: ["第一防線", "第二防線", "第三防線", "第四防線", "第五防線"],
    node: (n: number) => `節點 ${n}`,
    top: "前",
  },
  cn: {
    title: "式舆防卫战",
    period: (n: number) => `第 ${n} 期`,
    floors: ["第一防线", "第二防线", "第三防线", "第四防线", "第五防线"],
    node: (n: number) => `节点 ${n}`,
    top: "前",
  },
  en: {
    title: "Shiyu Defense",
    period: (n: number) => `Period ${n}`,
    floors: ["First Frontier", "Second Frontier", "Third Frontier", "Fourth Frontier", "Fifth Frontier"],
    node: (n: number) => `Node ${n}`,
    top: "Top",
  },
};

const RATING_FILE: Record<string, string> = {
  "S+": "rating-s_plus",
  S: "rating-s",
  A: "rating-a",
  B: "rating-b",
};
const ICONS = path.resolve("src", "assets", "images", "icons", "shiyu");
/** Score cap of one scored node (per player guides); the total counts three. */
const NODE_CAP = 50000;
const BANGBOO_RECTANGLE =
  "https://act-webstatic.hoyoverse.com/game_record/zzz/bangboo_rectangle_avatar/bangboo_rectangle_avatar_";

const ratingImage = (rating: unknown) => {
  const file = RATING_FILE[String(rating ?? "")];
  return file ? loadArt(path.join(ICONS, `${file}.png`)) : Promise.resolve(null);
};
const buddyImage = (buddy: any) =>
  loadArt(buddy?.bangboo_rectangle_url || (buddy?.id ? `${BANGBOO_RECTANGLE}${buddy.id}.png` : null));

const LAYERS: Array<[level: number, keys: string[]]> = [
  [5, ["fitfh_layer_detail", "fifth_layer_detail"]],
  [4, ["fourth_layer_detail"]],
  [3, ["third_layer_detail"]],
  [2, ["second_layer_detail"]],
  [1, ["first_layer_detail"]],
];

type Floor = { level: number; layer: any; nodes: any[]; scored: boolean };

/** Floors present in the record, highest first. A floor whose nodes carry scores gets one row per node. */
export function shiyuFloors(info: any): Floor[] {
  const floors: Floor[] = [];
  for (const [level, keys] of LAYERS) {
    const layer = keys.map((k) => info?.[k]).find(Boolean);
    if (!layer) continue;
    const nodes = Array.isArray(layer.layer_challenge_info_list) ? layer.layer_challenge_info_list : [];
    const scored = nodes.some((n: any) => n?.score !== undefined && n?.score !== null);
    floors.push({ level, layer, nodes, scored });
  }
  return floors;
}

const floorHeight = (floor: Floor) => {
  const rows = floor.scored ? floor.nodes.length : Math.ceil(floor.nodes.length / 2);
  return CARD.label + Math.max(0, rows * (CARD.row + CARD.rowGap) - CARD.rowGap);
};

export async function drawShiyuCard(locale: string, hadalData: any): Promise<Buffer> {
  const copy = COPY[copyLocale(locale)];
  const f = cardFonts(locale);
  const info = hadalData?.hadal_info_v2 ?? {};
  const floors = shiyuFloors(info);
  prefetchTeams(floors.flatMap((floor) => floor.nodes.map((n: any) => n?.avatar_list)));

  const { header: HEADER, row: ROW, rowGap: GAP, sectionGap, pad: P, width: W } = CARD;
  const body = floors.reduce((sum, floor) => sum + floorHeight(floor), 0) + sectionGap * Math.max(0, floors.length - 1);
  const { canvas, ctx } = newCard(HEADER + body + P);

  // Header: no player name or picture in Shiyu records.
  const zone = Math.abs(Math.trunc(Number(info.zone_id)));
  const period = Number.isFinite(zone) && zone > 0 ? (zone >= 100 ? zone % 100 : zone) : null;
  const range = [dateLabel(info.hadal_begin_time), dateLabel(info.hadal_end_time)].filter(Boolean).join(" – ");
  const stats: HeaderStat[] = [];
  const rank = Number(info.brief?.rank_percent);
  if (Number.isFinite(rank) && rank > 0) stats.push({ kind: "rank", label: copy.top, percent: rank / 100 });
  const total = await ratingImage(info.brief?.rating);
  if (total) stats.push({ kind: "rating", image: total });
  drawHeader(ctx, f, {
    title: copy.title,
    subtitle: [period !== null ? copy.period(period) : "", range].filter(Boolean).join("　"),
    score: info.brief?.score,
    full: Number(info.brief?.score) >= NODE_CAP * 3,
    stats,
  });

  let y = HEADER;
  for (const [index, floor] of floors.entries()) {
    if (index) y += sectionGap;
    const name = copy.floors[floor.level - 1];
    if (floor.scored) {
      drawSectionLabel(ctx, f, y, name);
      y += CARD.label;
      for (const [i, node] of floor.nodes.entries()) {
        const [enemy, rating, buddy] = await Promise.all([
          loadArt(node?.monster_pic),
          ratingImage(node?.rating),
          buddyImage(node?.buddy),
        ]);
        await drawResultRow(ctx, f, locale, y, teamFromAvatars(node?.avatar_list), enemy, {
          score: node?.score,
          full: Number(node?.score) >= NODE_CAP,
          rating,
          buff: node?.buffer?.title ? { name: String(node.buffer.title), icon: null } : null,
          buddy,
          name: copy.node(i + 1),
          time: timeLabel(node?.challenge_time),
        });
        y += ROW + GAP;
      }
      y -= GAP;
      continue;
    }

    // Floors without scores: rating and buff beside the name, teams two to a row.
    let x = drawSectionLabel(ctx, f, y, name);
    const floorRating = await ratingImage(floor.layer?.rating);
    if (floorRating) {
      ctx.drawImage(floorRating, x, y + 8, 64, 32);
      x += 64 + 16;
    }
    const buffName = floor.layer?.buffer?.title;
    if (buffName) text(ctx, String(buffName), x, y + 32, 18, THEME.secondary, f.medium, "left", W - P - x);
    y += CARD.label;
    const half = (W - P * 2 - GAP) / 2;
    for (let i = 0; i < floor.nodes.length; i += 2) {
      const pair = floor.nodes.slice(i, i + 2);
      const buddies = await Promise.all(pair.map((node: any) => buddyImage(node?.buddy)));
      for (const [j, node] of pair.entries())
        await drawTeamRow(ctx, f, locale, P + j * (half + GAP), y, half, teamFromAvatars(node?.avatar_list), buddies[j]);
      y += ROW + GAP;
    }
    if (floor.nodes.length) y -= GAP;
  }
  return canvas.toBuffer("image/png");
}
