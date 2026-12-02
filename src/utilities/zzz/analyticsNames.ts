import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import axios from "axios";
import { normalizeZzzLocale } from "./canvasFonts.js";

/**
 * ZZZ Analytics names W-Engines and Drive Disc sets in English. Enka's public
 * store maps those English names to game ids and every client language.
 */
const STORE = "https://raw.githubusercontent.com/EnkaNetwork/API-docs/master/store/zzz";
const CACHE_FILE = resolve("data/zzz-reference-names.json");
const REFRESH_MS = 24 * 60 * 60_000;
const ENKA_LOCALE: Record<string, string> = {
  tw: "zh-tw",
  cn: "zh-cn",
  jp: "ja",
  kr: "ko",
  en: "en",
  fr: "fr",
  vi: "vi",
};
// Spellings the source uses that differ from the game's English text.
const ALIASES: Record<string, string> = { hailstromshrine: "hailstormshrine" };

type Named = { id: string; names: Record<string, string> };
type NameTables = {
  fetchedAt: number;
  weapons: Record<string, Named>;
  suits: Record<string, Named>;
};

export const normalizeSourceName = (value: string) => {
  const key = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return ALIASES[key] ?? key;
};

let tables: NameTables | undefined;
let refreshing: Promise<void> | undefined;

function readCache(): NameTables | undefined {
  try {
    return JSON.parse(readFileSync(CACHE_FILE, "utf8"));
  } catch {
    return undefined;
  }
}

async function fetchTables(): Promise<NameTables> {
  const get = async (file: string) =>
    (await axios.get(`${STORE}/${file}`, { timeout: 30_000 })).data;
  const [weapons, equipments, locs] = await Promise.all([
    get("weapons.json"),
    get("equipments.json"),
    get("locs.json"),
  ]);
  const named = (id: string, key: string): [string, Named] | undefined => {
    const english = locs.en?.[key];
    if (!english) return undefined;
    const names: Record<string, string> = {};
    for (const [ours, enka] of Object.entries(ENKA_LOCALE))
      if (locs[enka]?.[key]) names[ours] = locs[enka][key];
    return [normalizeSourceName(english), { id, names }];
  };
  const build = (entries: Array<[string, string]>) =>
    Object.fromEntries(
      entries
        .map(([id, key]) => named(id, key))
        .filter((entry): entry is [string, Named] => Boolean(entry)),
    );
  return {
    fetchedAt: Date.now(),
    weapons: build(
      Object.entries<any>(weapons).map(([id, w]) => [id, String(w?.ItemName)]),
    ),
    suits: build(
      Object.entries<any>(equipments?.Suits ?? {}).map(([id, s]) => [
        id,
        String(s?.Name),
      ]),
    ),
  };
}

/** Load cached tables, refreshing them in the background once a day. */
export async function referenceNameTables(): Promise<NameTables | undefined> {
  tables ??= readCache();
  const stale = !tables || Date.now() - tables.fetchedAt > REFRESH_MS;
  if (stale && !refreshing)
    refreshing = fetchTables()
      .then((fresh) => {
        tables = fresh;
        mkdirSync(dirname(CACHE_FILE), { recursive: true });
        writeFileSync(CACHE_FILE, JSON.stringify(fresh));
      })
      .catch((error) =>
        console.warn("[reference-names] refresh failed:", error?.message),
      )
      .finally(() => {
        refreshing = undefined;
      });
  // Without any cache, wait for the first download; otherwise use what we have.
  if (!tables && refreshing) await refreshing;
  return tables;
}

export type ResolvedName = { id?: string; name: string };

function resolveIn(
  table: Record<string, Named> | undefined,
  source: string | undefined,
  locale: string,
): ResolvedName {
  const raw = String(source ?? "").trim();
  const entry = raw ? table?.[normalizeSourceName(raw)] : undefined;
  const loc = normalizeZzzLocale(locale);
  return {
    id: entry?.id,
    name: entry?.names[loc] ?? entry?.names.en ?? raw,
  };
}

export const resolveWeapon = (
  t: NameTables | undefined,
  source: string | undefined,
  locale: string,
) => resolveIn(t?.weapons, source, locale);

export const resolveSuit = (
  t: NameTables | undefined,
  source: string | undefined,
  locale: string,
) => resolveIn(t?.suits, source, locale);
