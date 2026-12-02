import path from "node:path";
import {
  deadlyPendingText,
  deadlyRecordsPending,
  getDeadlyRankFromAbstract,
  percentFromRawRank,
} from "./deadlyCombined.js";
import { hasDeadlyExtremeMode } from "./deadlyMode.js";
import { deadlyPeriodNumber } from "./recordCache.js";
import {
  CARD,
  cardFonts,
  copyLocale,
  dateLabel,
  drawHeader,
  drawMessageRow,
  drawResultRow,
  drawSectionLabel,
  loadArt,
  newCard,
  prefetchTeams,
  teamFromAvatars,
  timeLabel,
  type HeaderStat,
} from "./recordCard.js";

/** Deadly Assault record card: the teams' art leads, score and stars at a glance. */

export type DeadlyPrevious = { period: number; score: number };

const COPY = {
  tw: {
    title: "危局強襲戰",
    period: (n: number) => `第 ${n} 期`,
    trial: "試煉模式",
    extreme: "絕境模式",
    noTrial: "尚無試煉模式紀錄",
    noExtreme: "尚無絕境模式紀錄",
    top: "前",
    vsPrev: (n: number) => `比第 ${n} 期`,
  },
  cn: {
    title: "危局强袭战",
    period: (n: number) => `第 ${n} 期`,
    trial: "试炼模式",
    extreme: "绝境模式",
    noTrial: "暂无试炼模式记录",
    noExtreme: "暂无绝境模式记录",
    top: "前",
    vsPrev: (n: number) => `比第 ${n} 期`,
  },
  en: {
    title: "Deadly Assault",
    period: (n: number) => `Period ${n}`,
    trial: "Trial Mode",
    extreme: "Extreme Mode",
    noTrial: "No Trial Mode record",
    noExtreme: "No Extreme Mode record",
    top: "Top",
    vsPrev: (n: number) => `vs period ${n}`,
  },
};

const ICONS = path.resolve("src", "assets", "images", "icons", "deadly");
/** Score cap of one Trial Mode room; the total counts three. Extreme Mode's cap is not known. */
const ROOM_CAP = 65000;

export async function drawDeadlyCard(
  locale: string,
  data: any,
  extras: { previous?: DeadlyPrevious | null } = {},
): Promise<Buffer> {
  const copy = COPY[copyLocale(locale)];
  const f = cardFonts(locale);
  const pending = deadlyRecordsPending(data) ? deadlyPendingText(locale) : null;
  const extreme = hasDeadlyExtremeMode(data) ? data.hard_list[0] : null;
  const showExtreme = Boolean(extreme || data?.has_hard);
  const trial: any[] = Array.isArray(data?.list) ? data.list.slice(0, 3) : [];
  prefetchTeams([extreme, ...trial].map((battle) => battle?.avatar_list));
  const [star, hardStar, dimStar, playerIcon] = await Promise.all([
    loadArt(path.join(ICONS, "star.png")),
    loadArt(path.join(ICONS, "star_hard.png")),
    loadArt(path.join(ICONS, "star_dark.png")),
    loadArt(data?.avatar_icon),
  ]);

  const { header: HEADER, label: LABEL, row: ROW, rowGap: GAP, sectionGap, empty: EMPTY, pad: P } = CARD;
  const extremeH = showExtreme ? LABEL + (extreme ? ROW : EMPTY) + sectionGap : 0;
  const trialH = LABEL + (trial.length ? trial.length * (ROW + GAP) - GAP : EMPTY);
  const { canvas, ctx } = newCard(HEADER + extremeH + trialH + P);

  // Header.
  const trialRank = percentFromRawRank(getDeadlyRankFromAbstract(data?.abstract_info, "normal") ?? data?.rank_percent);
  const hardRank = percentFromRawRank(getDeadlyRankFromAbstract(data?.abstract_info, "extreme") ?? data?.hard_rank_percent);
  const stats: HeaderStat[] = [];
  if (trialRank !== null) stats.push({ kind: "rank", label: copy.top, percent: trialRank });
  const totalStar = Number(data?.total_star);
  if (data?.total_star !== undefined && data?.total_star !== null && Number.isFinite(totalStar))
    stats.push({ kind: "stars", icon: star, count: totalStar });
  const previous = extras.previous;
  if (previous && Number.isFinite(previous.score))
    stats.push({ kind: "diff", label: copy.vsPrev(previous.period), diff: Number(data?.total_score ?? 0) - previous.score });
  const period = deadlyPeriodNumber(data?.zone_id ?? data?.schedule_id);
  const range = [dateLabel(data?.start_time ?? data?.begin_time), dateLabel(data?.end_time)].filter(Boolean).join(" – ");
  drawHeader(ctx, f, {
    player: { name: String(data?.nick_name ?? ""), icon: playerIcon },
    title: copy.title,
    subtitle: [period !== null ? copy.period(period) : "", range].filter(Boolean).join("　"),
    score: data?.total_score,
    full: Number(data?.total_score) >= ROOM_CAP * 3,
    stats,
  });

  const battleRow = async (battle: any, y: number, on: typeof star) => {
    const boss = Array.isArray(battle?.boss) ? battle.boss[0] : undefined;
    const buff = Array.isArray(battle?.buffer) ? battle.buffer[0] : undefined;
    const [enemy, buffIcon, buddy] = await Promise.all([
      loadArt(boss?.icon),
      loadArt(buff?.icon),
      loadArt(battle?.buddy?.bangboo_rectangle_url),
    ]);
    await drawResultRow(ctx, f, locale, y, teamFromAvatars(battle?.avatar_list), enemy, {
      score: battle?.score,
      full: on === star && Number(battle?.score) >= ROOM_CAP,
      stars: { count: Number(battle?.star ?? 0), on, off: dimStar },
      buff: buff?.name ? { name: String(buff.name), icon: buffIcon } : null,
      buddy,
      name: String(boss?.name ?? ""),
      time: timeLabel(battle?.challenge_time),
    });
  };

  let y = HEADER;
  if (showExtreme) {
    drawSectionLabel(ctx, f, y, copy.extreme, extreme && hardRank !== null ? { label: copy.top, percent: hardRank } : null);
    y += LABEL;
    if (extreme) {
      await battleRow(extreme, y, hardStar);
      y += ROW;
    } else {
      drawMessageRow(ctx, f, y, pending ?? copy.noExtreme);
      y += EMPTY;
    }
    y += sectionGap;
  }
  drawSectionLabel(ctx, f, y, copy.trial);
  y += LABEL;
  if (!trial.length) drawMessageRow(ctx, f, y, pending ?? copy.noTrial);
  for (const battle of trial) {
    await battleRow(battle, y, star);
    y += ROW + GAP;
  }
  return canvas.toBuffer("image/png");
}
