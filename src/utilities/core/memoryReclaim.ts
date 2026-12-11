import v8 from "node:v8";
import vm from "node:vm";
import Logger from "./logger.js";
import { decodedCacheBytes } from "../canvas/decodedCache.js";
import { remoteImageCacheBytes } from "../canvas/remoteImage.js";
import { loadImageFixActive } from "../canvas/loadImageFix.js";

/**
 * Decoded images and canvases live in native memory that V8 does not count.
 * When a render ends or a cache drops an image, its pixels only go back once a
 * full GC happens to collect the small JS wrapper, and on a quiet bot V8 has no
 * reason to run one for hours. So: every few minutes, if the process grew by
 * `growthBytes` since its lowest point, run two full collections an event-loop
 * turn apart (the napi finalizers run in between; the pixels are freed after the
 * second). Also logs one memory line every `logEveryMs`.
 */
type Gc = () => void;
let gcFn: Gc | null | undefined;

/** `gc()` for this isolate without starting node with --expose-gc; null if the runtime refuses. */
export function exposeGc(): Gc | null {
  if (gcFn !== undefined) return gcFn;
  try {
    v8.setFlagsFromString("--expose-gc");
    const fn = vm.runInNewContext("gc");
    gcFn = typeof fn === "function" ? (fn as Gc) : null;
  } catch {
    gcFn = null;
  }
  return gcFn;
}

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

/** Two full collections an event-loop turn apart, so native memory held by dead wrappers is freed. */
export async function reclaimNativeMemory(gc: Gc): Promise<void> {
  gc();
  await turn();
  gc();
  await turn();
}

const mb = (bytes: number) => Math.round(bytes / 1048576);

export interface MemoryReclaimOptions {
  everyMs?: number;
  growthBytes?: number;
  logEveryMs?: number;
  /** Extra text for the periodic memory line. */
  describe?: () => string;
}

interface CacheCounts {
  guilds: { cache: { size: number } };
  channels: { cache: { size: number } };
}

/** Cache sizes worth seeing next to the memory figures. */
export function describeCaches(client?: CacheCounts): string {
  const counts = client ? `guilds ${client.guilds.cache.size} · channels ${client.channels.cache.size} · ` : "";
  return `${counts}decoded images ${mb(decodedCacheBytes() + remoteImageCacheBytes())} MB · loadImage fix ${loadImageFixActive() ? "on" : "OFF"}`;
}

export function startMemoryReclaim(client?: CacheCounts, options: MemoryReclaimOptions = {}) {
  const logger = new Logger("記憶體");
  const everyMs = options.everyMs ?? 5 * 60_000;
  const growthBytes = options.growthBytes ?? 48 * 1024 * 1024;
  const logEveryMs = options.logEveryMs ?? 30 * 60_000;
  const gc = exposeGc();
  if (!gc) logger.warn("gc() unavailable; native memory is left to V8's own GC schedule");

  const line = () => {
    const m = process.memoryUsage();
    let extra = "";
    try {
      extra = ` · ${(options.describe ?? (() => describeCaches(client)))()}`;
    } catch {}
    return `RSS ${mb(m.rss)} MB · heap ${mb(m.heapUsed)}/${mb(m.heapTotal)} MB · external ${mb(m.external)} MB${extra}`;
  };

  let floor = process.memoryUsage.rss();
  let busy = false;
  const reclaimTimer = setInterval(async () => {
    const before = process.memoryUsage.rss();
    floor = Math.min(floor, before);
    if (!gc || busy || before - floor < growthBytes) return;
    busy = true;
    try {
      const started = performance.now();
      await reclaimNativeMemory(gc);
      floor = process.memoryUsage.rss();
      logger.info(`reclaim ${mb(before)} → ${mb(floor)} MB in ${Math.round(performance.now() - started)} ms`);
    } catch {
      // Never let housekeeping take the bot down.
    } finally {
      busy = false;
    }
  }, everyMs);
  reclaimTimer.unref?.();

  const logTimer = setInterval(() => logger.info(line()), logEveryMs);
  logTimer.unref?.();
}
