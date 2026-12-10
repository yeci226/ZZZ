import { redeemStore, REDEEM_POLICY } from "../core/redeemEngine.js";

/**
 * HoYoverse answers a code exchange with retcode -2016 ("redemption in cooldown")
 * when it arrives too soon after the account's previous counted reply.
 * Production auto_redeem_v2 (Dec 2026), time since the previous counted reply:
 * 3.0-4.0 s -> 44 of 55 got -2016, 4.0-5.0 s -> 2 of 2, 5-6 s -> 0 of 4,
 * 6-8 s -> 0 of 276, >= 8 s -> 0 of ~6,100. A -2016 or an auth failure does
 * not start a new window. 5.5 s leaves a margin over the ~5 s edge.
 */
export const REDEEM_COOLDOWN_MS = 5500;
export const COOLDOWN_RETCODE = -2016;
export const MAX_COOLDOWN_RETRIES = 2;
const NOT_COUNTED = new Set([COOLDOWN_RETCODE, -100, -1071]);

export interface PacerDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Earliest send time another process (auto-redeem engine, Mimo, other cluster) asked for. */
  sharedNextAt?: () => number;
  /** Publishes this account's next allowed send time to the other processes. */
  markShared?: (until: number) => void;
}

/** Spaces one game account's exchanges so none lands inside HoYoverse's cooldown. */
export class RedeemPacer {
  private nextAt = 0;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  constructor(private deps: PacerDeps = {}) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }
  /** Waits for the window, sends, and retries the same code on -2016 (at most MAX_COOLDOWN_RETRIES times). */
  async run<T extends { retcode?: number }>(send: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await this.waitTurn();
      let reply: T;
      try {
        reply = await send();
      } catch (error) {
        // Whether HoYoverse counted it is unknown: assume it did.
        this.counted();
        throw error;
      }
      if (!NOT_COUNTED.has(reply.retcode as number)) this.counted();
      if (reply.retcode !== COOLDOWN_RETCODE || attempt >= MAX_COOLDOWN_RETRIES) return reply;
      // The counted reply that blocked us may belong to another process: wait a full window.
      this.nextAt = Math.max(this.nextAt, this.now() + REDEEM_COOLDOWN_MS);
    }
  }
  private async waitTurn() {
    for (;;) {
      let shared = this.deps.sharedNextAt?.() ?? 0;
      // Farther ahead than one engine gap is a retry backoff, not a cooldown: ignore it.
      if (shared - this.now() > REDEEM_POLICY.accountGap) shared = 0;
      const delay = Math.max(this.nextAt, shared) - this.now();
      if (delay <= 0) return;
      await this.sleep(delay);
    }
  }
  private counted() {
    this.nextAt = this.now() + REDEEM_COOLDOWN_MS;
    this.deps.markShared?.(this.nextAt);
  }
}

/**
 * Pacer for one game UID that shares its window through auto_redeem_accounts.next_at,
 * which the auto-redeem engine (due() and reserveRedeemSlot) and Mimo already wait on.
 * Writes only raise next_at (RedeemStore.cooldown keeps the larger value).
 */
export function accountPacer(db: any, uid: string, deps: PacerDeps = {}): RedeemPacer {
  if (!uid) return new RedeemPacer(deps);
  let store: ReturnType<typeof redeemStore> | null = null;
  try { store = redeemStore(db); } catch {}
  return new RedeemPacer({
    sharedNextAt: () => {
      try {
        return Number(store?.sql.prepare("SELECT next_at FROM auto_redeem_accounts WHERE uid=?").get(uid)?.next_at ?? 0);
      } catch { return 0; }
    },
    markShared: until => { try { store?.cooldown(uid, until); } catch {} },
    ...deps,
  });
}
