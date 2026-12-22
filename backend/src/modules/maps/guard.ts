// In-memory protection for the VietMap quota. One Render instance serves the API,
// so process memory is enough; a restart only resets the counters early.

/** A small map with per-entry expiry; the oldest entry goes first when full. */
export class TtlCache<V> {
  private readonly entries = new Map<string, { value: V; expires: number }>();
  constructor(private readonly ttlMs: number, private readonly maxEntries: number, private readonly now: () => number = Date.now) {}

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= this.now()) { this.entries.delete(key); return undefined; }
    return entry.value;
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    if (this.entries.size >= this.maxEntries) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(key, { value, expires: this.now() + this.ttlMs });
  }
}

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * Counts provider calls per operation, per minute and per day.
 * Days follow Vietnam time (UTC+7), the zone VietMap's daily limits most likely reset in.
 */
export class Quota {
  private minute = ''; private day = '';
  private readonly perMinute = new Map<string, number>();
  private readonly perDay = new Map<string, number>();
  constructor(private readonly dailyLimit: number, private readonly minuteLimit: number, private readonly now: () => number = Date.now) {}

  /** Records one call. Returns false, without recording, when a limit is already reached. */
  take(operation: string): boolean {
    const now = this.now();
    const minute = String(Math.floor(now / 60000));
    const day = new Date(now + VIETNAM_OFFSET_MS).toISOString().slice(0, 10);
    if (minute !== this.minute) { this.minute = minute; this.perMinute.clear(); }
    if (day !== this.day) { this.day = day; this.perDay.clear(); }
    const usedMinute = this.perMinute.get(operation) ?? 0, usedDay = this.perDay.get(operation) ?? 0;
    if (usedMinute >= this.minuteLimit || usedDay >= this.dailyLimit) return false;
    this.perMinute.set(operation, usedMinute + 1);
    this.perDay.set(operation, usedDay + 1);
    return true;
  }
}
