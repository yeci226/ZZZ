import { format } from "node:util";

/**
 * Caps how often one warn/error message *shape* is printed.
 *
 * A shape is the formatted message with long ids (6+ digit runs, 20+ char tokens, UUIDs)
 * replaced, so "user 123456789012345678 account #0 skipped" and the same line for another
 * user share a shape, while short codes such as HTTP=429 vs HTTP=500 stay distinct.
 * The first `limit` lines of a shape in each window print as before; the rest are counted
 * and one summary line with the count is printed when the window ends.
 *
 * LOG_REPEAT_LIMIT=0 turns limiting off.
 */

const MAX_SHAPE_SOURCE = 400;
const MAX_TRACKED_SHAPES = 5000;

export function messageShape(args: readonly unknown[]): string {
  const text = format(...args).slice(0, MAX_SHAPE_SOURCE);
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/[A-Za-z0-9_=+/-]{20,}/g, "<tok>")
    .replace(/\d{6,}/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

interface Bucket {
  key: string;
  shape: string;
  level: string;
  emitSummary: (text: string) => void;
  windowStart: number;
  printed: number;
  suppressed: number;
}

export interface RepeatLimiterOptions {
  limit?: number;
  windowMs?: number;
  now?: () => number;
}

export function summaryText(suppressed: number, windowMs: number, shape: string): string {
  const minutes = Math.round(windowMs / 60_000);
  return `[repeat] 過去 ${minutes} 分鐘內另有 ${suppressed} 則相同格式訊息未顯示: ${shape}`;
}

export class RepeatLimiter {
  readonly limit: number;
  readonly windowMs: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, Bucket>();

  constructor(options: RepeatLimiterOptions = {}) {
    this.limit = Math.max(0, Math.floor(options.limit ?? 20));
    this.windowMs = options.windowMs ?? 60 * 60_000;
    this.now = options.now ?? Date.now;
  }

  /** Returns true when the line should be printed. */
  allow(scope: string, level: string, args: readonly unknown[], emitSummary: (text: string) => void): boolean {
    if (this.limit === 0) return true;
    const now = this.now();
    const shape = messageShape(args);
    const key = `${scope}\u0000${level}\u0000${shape}`;
    let bucket = this.buckets.get(key);
    if (bucket && now - bucket.windowStart >= this.windowMs) {
      this.close(bucket);
      bucket = undefined;
    }
    if (!bucket) {
      if (this.buckets.size >= MAX_TRACKED_SHAPES) {
        this.sweep(now);
        if (this.buckets.size >= MAX_TRACKED_SHAPES) return true;
      }
      bucket = { key, shape, level, emitSummary, windowStart: now, printed: 0, suppressed: 0 };
      this.buckets.set(key, bucket);
    }
    if (bucket.printed < this.limit) {
      bucket.printed++;
      return true;
    }
    bucket.suppressed++;
    return false;
  }

  /** Closes every window that has ended, printing its summary. */
  sweep(now = this.now()): void {
    for (const bucket of [...this.buckets.values()]) {
      if (now - bucket.windowStart >= this.windowMs) this.close(bucket);
    }
  }

  /** Prints summaries for all open windows (e.g. before exit). */
  flush(): void {
    for (const bucket of [...this.buckets.values()]) this.close(bucket);
  }

  get size(): number {
    return this.buckets.size;
  }

  private close(bucket: Bucket): void {
    this.buckets.delete(bucket.key);
    if (bucket.suppressed > 0) bucket.emitSummary(summaryText(bucket.suppressed, this.windowMs, bucket.shape));
  }
}

function limitFromEnv(): number {
  const raw = process.env.LOG_REPEAT_LIMIT;
  if (raw === undefined || raw.trim() === "") return 20;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : 20;
}

let shared: RepeatLimiter | undefined;

/** Process-wide limiter shared by every Logger instance. */
export function getRepeatLimiter(): RepeatLimiter {
  if (!shared) {
    shared = new RepeatLimiter({ limit: limitFromEnv() });
    if (shared.limit > 0) {
      const timer = setInterval(() => shared?.sweep(), 60_000);
      timer.unref?.();
    }
  }
  return shared;
}
