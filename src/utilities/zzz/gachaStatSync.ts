import { GachaArchiveStore, getGachaArchiveStore } from "./gachaArchive.js";
import { GACHA_CATEGORY_ORDER } from "./gachaAnalysis.js";
import type { GachaStatClient, GachaStatIndex, GachaStatPool, GachaStatRecord, GachaStatType } from "./gachaStatApi.js";

const recordKey = (record: GachaStatRecord): string => `${record.itemId}|${record.recordTime}|${record.sort}`;

/** Stored pools of an unchanged channel are reused for at most this long. */
export const STAT_POOL_REUSE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/**
 * Everything the index says about one channel. Pool statistics are derived
 * from the channel's pulls, so while this is unchanged no pull was added.
 */
export function statTypeFingerprint(currentVersion: string, type: GachaStatType, lang = ""): string {
  return JSON.stringify([
    lang, currentVersion, type.totalCount, type.sCount, type.upCount, type.averageUp,
    type.currentPity, type.toHardPity, type.versions,
  ]);
}

type StoredPoolRow = ReturnType<GachaArchiveStore["listOfficialStatPools"]>[number];

/**
 * Whether a channel's stored pools still equal what the pool endpoints would
 * return: the channel's index entry is unchanged since they were fetched, every
 * listed version is stored (older ones final), no pool or banner period of the
 * channel has started or ended since, and they are recent.
 */
export function canReuseStoredPools(input: {
  index: GachaStatIndex;
  type: GachaStatType;
  rows: StoredPoolRow[];
  periodBoundaries: string[];
  now?: number;
  lang?: string;
}): boolean {
  const { index, type, rows } = input;
  const now = input.now ?? Date.now();
  const current = rows.find((row) => row.version === index.currentVersion && !row.final);
  if (!current || current.typeFingerprint !== statTypeFingerprint(index.currentVersion, type, input.lang)) return false;
  const fetchedAt = Date.parse(current.fetchedAt);
  if (!Number.isFinite(fetchedAt) || fetchedAt > now || now - fetchedAt > STAT_POOL_REUSE_MAX_AGE_MS) return false;
  const complete = type.versions.every((version) => version === index.currentVersion
    || rows.some((row) => row.version === version && row.final));
  if (!complete) return false;
  const crossed = (at: number) => Number.isFinite(at) && at > fetchedAt && at <= now;
  const poolCrossed = current.pools.some((pool) => crossed(pool.startTs * 1000) || crossed(pool.endTs * 1000));
  const periodCrossed = input.periodBoundaries.some((value) => crossed(Date.parse(value)));
  return !poolCrossed && !periodCrossed;
}

export async function syncOfficialGachaStats(options: {
  client: GachaStatClient;
  ownerId: string;
  uid: string;
  archive?: GachaArchiveStore;
  delayMs?: number;
}): Promise<{ requests: number; reused: number }> {
  const { client, ownerId, uid } = options;
  const archive = options.archive ?? getGachaArchiveStore();
  const delayMs = options.delayMs ?? 250;
  let requests = 0;
  let reused = 0;

  // Count a client call and pause before every call except the first.
  const call = async <T>(run: () => Promise<T>): Promise<T> => {
    if (requests > 0 && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    requests += 1;
    return run();
  };

  const index = await call(() => client.index());
  archive.saveOfficialStatIndex(ownerId, uid, index);

  const stored = archive.listOfficialStatPools(ownerId, uid);
  const region = archive.getAccount(ownerId, uid)?.region ?? "";
  for (const category of GACHA_CATEGORY_ORDER) {
    const type = index.types.find((item) => item.category === category);
    if (!type || !type.versions.length || category === "unknown") continue;

    const rows = stored.filter((row) => row.category === category);
    const periodBoundaries = region
      ? archive.listUpPeriods(region, category).flatMap((period) => [period.startAt, period.endAt])
        .filter((value): value is string => !!value)
      : [];
    if (canReuseStoredPools({ index, type, rows, periodBoundaries, lang: client.lang })) {
      reused += 1;
      continue;
    }

    const current = await call(() => client.currentPools(category));
    const finalVersions = new Set(rows.filter((row) => row.final).map((row) => row.version));
    const wanted = type.versions.filter((version) => !finalVersions.has(version));
    const history = wanted.length ? await call(() => client.historyPools(category, wanted)) : [];

    const currentRecordKeys = new Set(current.flatMap((pool) => pool.records.map(recordKey)));
    const currentPoolsToSave: GachaStatPool[] = [...current];
    for (const pool of history.filter((item) => item.version === index.currentVersion)) {
      const records = pool.records.filter((item) => !currentRecordKeys.has(recordKey(item)));
      if (records.length || !pool.records.length) currentPoolsToSave.push({ ...pool, records });
    }
    for (const version of wanted) {
      if (version === index.currentVersion) continue;
      archive.saveOfficialStatPools(ownerId, uid, category, version, history.filter((pool) => pool.version === version), true);
    }
    // Written last: the fingerprint marks this channel's pools as complete.
    archive.saveOfficialStatPools(
      ownerId, uid, category, index.currentVersion, currentPoolsToSave, false,
      statTypeFingerprint(index.currentVersion, type, client.lang),
    );
  }
  return { requests, reused };
}
