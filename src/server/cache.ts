import crypto from "node:crypto";

interface CacheEntry<T> {
  expiresAt: number;
  payload: T;
}

export class SpatialTTLCache {
  private readonly ttlMs: number;
  private readonly maxItems: number;
  private readonly mem = new Map<string, CacheEntry<unknown>>();

  constructor(ttlSeconds = 900, maxItems = 512) {
    this.ttlMs = ttlSeconds * 1000;
    this.maxItems = maxItems;
  }

  static makeSpatialKey(prefix: string, lat: number, lon: number, extra = ""): string {
    const cellLat = lat.toFixed(2);
    const cellLon = lon.toFixed(2);
    const raw = `${prefix}:${cellLat}:${cellLon}:${extra}`;
    const digest = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 20);
    return `therm:${prefix}:${digest}`;
  }

  get<T>(key: string): T | null {
    const entry = this.mem.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.mem.delete(key);
      return null;
    }
    return entry.payload as T;
  }

  set<T>(key: string, payload: T): void {
    if (this.mem.size >= this.maxItems) {
      let oldestKey: string | null = null;
      let oldestExpiry = Infinity;
      for (const [k, v] of this.mem.entries()) {
        if (v.expiresAt < oldestExpiry) {
          oldestExpiry = v.expiresAt;
          oldestKey = k;
        }
      }
      if (oldestKey) this.mem.delete(oldestKey);
    }
    this.mem.set(key, { expiresAt: Date.now() + this.ttlMs, payload });
  }
}

export const spatialCache = new SpatialTTLCache(900, 512);
