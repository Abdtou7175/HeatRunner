import type { DisciplineMode, RouteSegment } from "../types/telemetry";

export interface SavedRouteSlot {
  id: string;
  name: string;
  distanceKm: number;
  segCount: number;
  sport: DisciplineMode;
  savedAtIso: string;
  dateIso: string;
  originalDateIso?: string | null;
  startHour: number;
  meanSpeedMs: number;
  hasHr: boolean;
  hasCadence: boolean;
  segments: RouteSegment[];
}

const DB_NAME = "thermgrid_route_library";
const DB_VERSION = 1;
const STORE_NAME = "routes";
const MAX_SAVED_ROUTES = 3;

function openLibraryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function makeRouteSlotId(name: string, segments: RouteSegment[]): string {
  const first = segments[0];
  const last = segments[segments.length - 1];
  const geoSig =
    first && last
      ? `${first.lat.toFixed(4)}_${first.lon.toFixed(4)}_${last.lat.toFixed(4)}_${segments.length}`
      : `${segments.length}`;
  const cleanName = name
    .replace(/\s*\([^)]*km\)\s*$/i, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40);
  return `${cleanName || "route"}-${geoSig}`;
}

export async function listSavedRoutes(): Promise<SavedRouteSlot[]> {
  const db = await openLibraryDb();
  if (!db) return [];
  const items = await new Promise<SavedRouteSlot[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as SavedRouteSlot[]) : [];
        rows.sort((a, b) => b.savedAtIso.localeCompare(a.savedAtIso));
        resolve(rows);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });

  if (items.length > MAX_SAVED_ROUTES) {
    const excess = items.slice(MAX_SAVED_ROUTES);
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      for (const item of excess) {
        store.delete(item.id);
      }
    } catch {
      // Ignore prune failures
    }
    return items.slice(0, MAX_SAVED_ROUTES);
  }

  return items;
}

export async function saveRouteSlot(slot: SavedRouteSlot): Promise<SavedRouteSlot[]> {
  const db = await openLibraryDb();
  if (!db) return [];

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(slot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });

  const all = await listSavedRoutes();
  if (all.length > MAX_SAVED_ROUTES) {
    const excess = all.slice(MAX_SAVED_ROUTES);
    await Promise.all(excess.map((item) => deleteSavedRoute(item.id)));
    return all.slice(0, MAX_SAVED_ROUTES);
  }
  return all;
}

export async function deleteSavedRoute(id: string): Promise<SavedRouteSlot[]> {
  const db = await openLibraryDb();
  if (!db) return [];

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });

  return listSavedRoutes();
}
