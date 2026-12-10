/**
 * Synthetic, deterministic HoYoLAB responses for the /signal benchmark.
 *
 * Item ids, names and banner windows come from game-catalog data (no user
 * data). Pull histories are generated: S every 50-80 pulls, A every ~9,
 * 50/50 on limited channels, pulls in 10-pull sessions spread from the game's
 * launch to now. Statistics responses are derived from the same pulls so the
 * official statistics path (not the archive fallback) is used, as in
 * production.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FIXTURE_DIR = join(__dirname, "data");
type Item = { gacha_type: string; item_id: string; name: string; item_type: string; rarity: string; n: number };
const ITEMS: Item[] = JSON.parse(readFileSync(join(FIXTURE_DIR, "items.json"), "utf8"));
export const BANNERS: Array<{ banner_id: string; channel_category: string; name: string; version: string; start_at: string; end_at: string; up_items_json: string }> =
  JSON.parse(readFileSync(join(FIXTURE_DIR, "banners.json"), "utf8"));
export const PERIODS: any[] = JSON.parse(readFileSync(join(FIXTURE_DIR, "periods.json"), "utf8"));

export const TYPES = [
  "GACHA_TYPE_CHARACTER_UP", "GACHA_TYPE_WEAPON_UP", "GACHA_TYPE_PERMANENT",
  "GACHA_TYPE_BANGBOO", "GACHA_TYPE_CHARACTER_RETURN", "GACHA_TYPE_WEAPON_RETURN",
] as const;
export type GType = typeof TYPES[number];
const CATEGORY: Record<GType, string> = {
  GACHA_TYPE_CHARACTER_UP: "character_up", GACHA_TYPE_WEAPON_UP: "weapon_up", GACHA_TYPE_PERMANENT: "standard",
  GACHA_TYPE_BANGBOO: "bangboo", GACHA_TYPE_CHARACTER_RETURN: "character_return", GACHA_TYPE_WEAPON_RETURN: "weapon_return",
};
const STAT_TYPE_ID: Record<string, string> = {
  standard: "1", character_up: "2", weapon_up: "3", bangboo: "5", character_return: "102", weapon_return: "103",
};
const HARD: Record<string, number> = { character_up: 90, character_return: 90, standard: 90, weapon_up: 80, weapon_return: 80, bangboo: 80 };
const LIMITED = new Set(["character_up", "weapon_up", "character_return", "weapon_return"]);

// Production shares of the biggest archive (4540/734/131/271/427/74) and the
// whole archive (48/16/8/23/2/1 %).
export const SHAPES = {
  median: { total: 1650, share: [0.48, 0.16, 0.08, 0.23, 0.03, 0.02] },
  max: { total: 6177, share: [4540 / 6177, 734 / 6177, 131 / 6177, 271 / 6177, 427 / 6177, 74 / 6177] },
} as const;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

const LAUNCH = Date.parse("2024-07-04T02:00:00Z");
const V34 = Date.parse("2026-12-02T01:00:00Z");
export const VERSIONS = ["1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7", "2.0", "2.1", "2.2", "2.3", "2.4", "2.5", "2.6", "2.7", "2.8", "3.0", "3.1", "3.2", "3.3", "3.4"];
const VERSION_MS = (V34 - LAUNCH) / (VERSIONS.length - 1);
const versionStart = (index: number) => LAUNCH + index * VERSION_MS;
function versionOf(ms: number): number {
  return Math.max(0, Math.min(VERSIONS.length - 1, Math.floor((ms - LAUNCH) / VERSION_MS)));
}

export interface Pull {
  id: string; type: GType; category: string; itemId: string; name: string; itemType: string; rarity: string;
  ms: number; pity: number | null; isUp: boolean | null; sort: number;
}

function pickWeighted(list: Item[], r: () => number): Item {
  const total = list.reduce((sum, item) => sum + item.n, 0);
  let at = r() * total;
  for (const item of list) { at -= item.n; if (at <= 0) return item; }
  return list[list.length - 1]!;
}

/** Oldest first. `extraNewest` pulls are appended after `now - 1h` (new since the last sync). */
export function generatePulls(shape: keyof typeof SHAPES, seed: number, extraNewest = 0, now = Date.now()): Pull[] {
  // New pulls draw from their own generator so they never change the older pulls of any channel.
  const baseRng = rng(seed);
  const extraRng = rng(seed + 7_777_777);
  const pulls: Pull[] = [];
  const spec = SHAPES[shape];
  TYPES.forEach((type, typeIndex) => {
    const category = CATEGORY[type];
    const count = Math.round(spec.total * spec.share[typeIndex]!) + (type === "GACHA_TYPE_CHARACTER_UP" ? extraNewest : 0);
    const pool = ITEMS.filter((item) => item.gacha_type === type);
    const s = pool.filter((item) => item.rarity === "S");
    const a = pool.filter((item) => item.rarity === "A");
    const b = pool.filter((item) => item.rarity === "B");
    const baseCount = count - (type === "GACHA_TYPE_CHARACTER_UP" ? extraNewest : 0);
    const sessions = Math.max(1, Math.ceil(baseCount / 10));
    const span = (now - 86_400_000) - (LAUNCH + 86_400_000);
    let pity = 0, sinceA = 0, nextS = 50 + Math.floor(baseRng() * 31), nextA = 7 + Math.floor(baseRng() * 4);
    let guaranteed = false;
    const base = BigInt(1720000000000000000) + BigInt(typeIndex) * BigInt(10_000_000_000);
    for (let index = 0; index < count; index++) {
      const extra = index >= baseCount;
      const r = extra ? extraRng : baseRng;
      const session = Math.floor(index / 10);
      const ms = extra
        ? now - 3_600_000 + (index - baseCount) * 1000
        // The newest session lands in the current version, like an active player.
        : LAUNCH + 86_400_000 + Math.floor(span * (session / Math.max(1, sessions - 1))) + (index % 10) * 1000;
      pity++; sinceA++;
      let item: Item, rarity: string, pityAt: number | null = null, isUp: boolean | null = null;
      if (pity >= nextS && s.length) {
        rarity = "S"; pityAt = pity; pity = 0; nextS = 50 + Math.floor(r() * 31);
        const up: boolean | null = LIMITED.has(category) ? (guaranteed || r() < 0.5) : null;
        if (up !== null) { isUp = up; guaranteed = !up; }
        item = pickWeighted(s, r);
      } else if (sinceA >= nextA && a.length) {
        rarity = "A"; sinceA = 0; nextA = 7 + Math.floor(r() * 4); item = pickWeighted(a, r);
      } else {
        rarity = "B"; item = pickWeighted(b.length ? b : pool, r);
      }
      pulls.push({
        id: String(base + BigInt(index) * BigInt(100)), type, category, itemId: item.item_id, name: item.name,
        itemType: item.item_type, rarity, ms, pity: pityAt, isUp, sort: index + 1,
      });
    }
  });
  return pulls;
}

function dateParts(ms: number) {
  const d = new Date(ms + 8 * 3_600_000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
}

/** Builds the record API (`game_record_zzz`) responses for one account. */
export function recordApi(pulls: Pull[]) {
  const byType = new Map<string, Pull[]>();
  for (const type of TYPES) byType.set(type, pulls.filter((pull) => pull.type === type).sort((l, r) => (BigInt(r.id) > BigInt(l.id) ? 1 : -1)));
  const now = Date.now();
  const current = BANNERS.filter((banner) => banner.end_at.endsWith("06:59:59.000Z") && Date.parse(banner.start_at) <= now + 40 * 86_400_000 && Date.parse(banner.end_at) > now)
    .filter((banner) => banner.channel_category === "character_up" || banner.channel_category === "weapon_up");
  const schedule = (banner: typeof BANNERS[number], weapon: boolean) => ({
    gacha_type: weapon ? "GACHA_TYPE_WEAPON_UP" : "GACHA_TYPE_CHARACTER_UP", version: banner.version.split("~")[0],
    start_ts: String(Math.floor(Date.parse(banner.start_at) / 1000)), end_ts: String(Math.floor(Date.parse(banner.end_at) / 1000)),
    gacha_state: Date.parse(banner.start_at) <= now ? "GACHA_STATE_IN_PROGRESS" : "GACHA_STATE_NOT_START",
    [weapon ? "weapon_list" : "avatar_list"]: JSON.parse(banner.up_items_json).map((item: any) => weapon
      ? { id: item.id, weapon_name: item.name, icon: item.icon, rarity: item.rarity }
      : { id: item.id, avatar_name: item.name, icon: item.icon, rarity: item.rarity, avatar_element_type: item.elementType, avatar_sub_element_type: item.subElementType, avatar_profession: item.profession }),
  });
  const calendar = {
    avatar_gacha_schedule_list: current.filter((b) => b.channel_category === "character_up").map((b) => schedule(b, false)),
    weapon_gacha_schedule_list: current.filter((b) => b.channel_category === "weapon_up").map((b) => schedule(b, true)),
    standard_gacha_schedule_list: [], bangboo_gacha_schedule_list: [],
  };
  const detail = {
    record_show_gachas: TYPES.map((type) => ({ gacha_type: type })),
    gacha_info_list: TYPES.map((type) => {
      const list = byType.get(type)!;
      const since = list.findIndex((pull) => pull.rarity === "S");
      return { gacha_type: type, current_s_count: since < 0 ? list.length : since };
    }),
    tickets: [
      { ticket_type: "GACHA_TICKET_TYPE_POLYCHROME", ticket_cnt: "12800" },
      { ticket_type: "GACHA_TICKET_TYPE_ENCRYPTED_MASTER_TAPE", ticket_cnt: "12" },
      { ticket_type: "GACHA_TICKET_TYPE_MASTER_TAPE", ticket_cnt: "3" },
      { ticket_type: "GACHA_TICKET_TYPE_BOOPON", ticket_cnt: "20" },
    ],
  };
  return {
    handle(endpoint: string, params: Record<string, any>): any {
      if (endpoint === "cur_gacha_detail") return detail;
      if (endpoint === "gacha_calendar") return calendar;
      if (endpoint === "gacha_record") {
        const list = byType.get(String(params.gacha_type)) ?? [];
        const end = params.end_id ? BigInt(String(params.end_id)) : null;
        const start = end === null ? 0 : list.findIndex((pull) => BigInt(pull.id) < end);
        const page = start < 0 ? [] : list.slice(start, start + 20);
        return {
          has_more: start >= 0 && start + 20 < list.length,
          gacha_item_list: page.map((pull) => ({
            id: pull.id, gacha_type: pull.type, item_id: pull.itemId, item_name: pull.name,
            item_type: pull.itemType, rarity: pull.rarity, date: dateParts(pull.ms),
          })),
        };
      }
      throw new Error(`unknown endpoint ${endpoint}`);
    },
  };
}

/** Builds the statistics API (`nap_gacha_record`) responses for one account. */
export function statApi(pulls: Pull[]) {
  const categories = [...new Set(pulls.map((pull) => pull.category))];
  const current = VERSIONS.length - 1;
  const record = (pull: Pull) => ({
    item_id: pull.itemId, name: pull.name, icon: "", item_type: pull.itemType, rarity: "S",
    count: String(pull.pity ?? 0), sort: String(pull.sort), is_up: pull.isUp === true, up_tag: "UP_TAG_NONE",
    record_time: String(Math.floor(pull.ms / 1000)),
  });
  const pools = (category: string, versionIndex: number) => {
    const start = versionStart(versionIndex);
    const mid = start + VERSION_MS / 2;
    const end = versionIndex === current ? Date.parse("2027-01-12T06:59:59Z") : versionStart(versionIndex + 1) - 1000;
    const list = pulls.filter((pull) => pull.category === category && pull.rarity === "S" && versionOf(pull.ms) === versionIndex);
    const phases = versionIndex === current ? [[start, end]] : [[start, mid], [mid, end]];
    return phases.map(([from, to]) => ({
      gacha_type: TYPES.find((type) => CATEGORY[type] === category), version: VERSIONS[versionIndex],
      gacha_state: to > Date.now() ? "GACHA_STATE_IN_PROGRESS" : "GACHA_STATE_ENDED",
      start_ts: Math.floor(from! / 1000), end_ts: Math.floor(to! / 1000), cur_item_list: [],
      cur_records: list.filter((pull) => pull.ms >= from! && pull.ms < to!).sort((l, r) => r.sort - l.sort).map(record),
    }));
  };
  const typeStats = categories.map((category) => {
    const list = pulls.filter((pull) => pull.category === category).sort((l, r) => l.sort - r.sort);
    const s = list.filter((pull) => pull.rarity === "S");
    const lastS = list.map((pull) => pull.rarity).lastIndexOf("S");
    const curPity = list.length - 1 - lastS;
    const ups = s.filter((pull) => pull.isUp === true).length;
    const versions = [...new Set(list.map((pull) => versionOf(pull.ms)))].sort((l, r) => r - l).map((v) => VERSIONS[v]);
    return {
      gacha_type: TYPES.find((type) => CATEGORY[type] === category), total_count: String(list.length), s_count: String(s.length),
      up_count: String(ups), avr_up_count: ups ? (list.length / ups).toFixed(1) : "0",
      next_s_cur_times: curPity, new_s_max_times: HARD[category]! - curPity, has_data_vers: versions,
    };
  });
  const index = {
    cur_ver: VERSIONS[current], total_gacha_count: String(pulls.length), total_s_count: String(pulls.filter((pull) => pull.rarity === "S").length),
    cur_tickets: [
      { ticket_type: "GACHA_TICKET_TYPE_RECHARGE_MONOCHROME", ticket_cnt: "3280" },
      { ticket_type: "GACHA_TICKET_TYPE_POLYCHROME", ticket_cnt: "12800" },
      { ticket_type: "GACHA_TICKET_TYPE_ENCRYPTED_MASTER_TAPE", ticket_cnt: "12" },
      { ticket_type: "GACHA_TICKET_TYPE_MASTER_TAPE", ticket_cnt: "3" },
      { ticket_type: "GACHA_TICKET_TYPE_BOOPON", ticket_cnt: "20" },
    ],
    type_stats: typeStats,
  };
  const categoryOfType = (id: string) => Object.keys(STAT_TYPE_ID).find((key) => STAT_TYPE_ID[key] === id)!;
  return {
    handle(path: string, query: URLSearchParams): any {
      if (path === "index") return index;
      const category = categoryOfType(String(query.get("gacha_type")));
      if (path === "cur_pool_stat") return { cur_ver: VERSIONS[current], list: pools(category, current) };
      if (path === "hist_pool_stat") {
        const wanted = String(query.get("vers") ?? "").split(",").map((v) => VERSIONS.indexOf(v)).filter((v) => v >= 0);
        return { list: wanted.flatMap((v) => pools(category, v)) };
      }
      throw new Error(`unknown stat path ${path}`);
    },
  };
}
