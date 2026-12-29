import type { DisciplineMode } from "../types/telemetry.ts";
import { SpatialTTLCache, spatialCache } from "./cache.ts";
import { runSegmentPhysics } from "./physics.ts";

export interface StravaLightweightActivity {
  id: string;
  name: string;
  sport: DisciplineMode;
  distanceKm: number;
  movingTimeS: number;
  avgSpeedMs: number;
  elevationGainM: number;
  startDateLocal: string; // e.g. "2026-06-14T07:32:10Z" (Strava local ISO string)
  startEpochSec: number;
  startLat: number | null;
  startLon: number | null;
  avgHr: number | null;
  maxHr: number | null;
  elapsedTimeS: number | null;
  avgCadence: number | null;
  workoutType: number | null;
}

export interface StravaModalActivityItem {
  id: number;
  name: string;
  type: string;
  distance_km: number;
  moving_time_s: number;
  start_date: string;
  has_gps: boolean;
  average_heartrate: number | null;
  summary_polyline?: string | null;
  total_elevation_gain_m?: number | null;
  average_speed_ms?: number | null;
}

export interface AthleteHistoryContext {
  sampleCount: number;
  weatherSampleCount: number;
  sport: DisciplineMode;
  avgDistanceKm: number;
  longestDistanceKm: number;
  avgSpeedMs: number;
  avgPaceOrSpeed: string;
  speedDeltaPct: number;
  avgHrBpm: number | null;
  hrDeltaBpm: number | null;
  avgAirTempC: number | null;
  avgPerceivedTempC: number | null;
  warmestPriorPerceivedTempC: number | null;
  coolestPriorPerceivedTempC: number | null;
  heatDeltaC: number | null;
  warmSessionsCount: number;
  isWarmestRecent: boolean;
  // Broader training-block ("grand scheme") context computed from the same prior sessions
  daysSinceLastSession: number | null;
  lastSessionDistanceKm: number | null;
  lastSessionPaceOrSpeed: string | null;
  lastSessionPerceivedTempC: number | null;
  weeklyVolumeKm: number | null;
  prior14DayCount: number;
  volumeTrend: "building" | "steady" | "easing" | "sparse";
  paceTrend: "sharpening" | "steady" | "dialing_back";
  avgElevationGainM: number;
  spanDays: number;
}

const MAX_PRIOR_ACTIVITIES = 15;
const MIN_PRIOR_ACTIVITIES = 3;
const MAX_SPATIAL_BUCKETS = 4;

// Session-scoped lightweight Strava activity list cache (private per HttpOnly session cookie)
const sessionActivitiesCache = new Map<
  string,
  { fetchedAt: number; items: StravaLightweightActivity[] }
>();

const MODAL_ACTIVITY_CACHE_TTL_MS = 15 * 60 * 1000;
const sessionModalActivitiesCache = new Map<
  string,
  { fetchedAt: number; items: StravaModalActivityItem[] }
>();

function classifySport(rawType: unknown): DisciplineMode | null {
  const t = String(rawType || "").toLowerCase();
  if (
    t.includes("ride") ||
    t.includes("cycl") ||
    t.includes("bike") ||
    t.includes("gravel")
  ) {
    if (t.includes("virtual")) return null;
    return "cycling";
  }
  if (t.includes("run") || t.includes("jog") || t.includes("trail")) {
    if (t.includes("virtual")) return null;
    return "running";
  }
  return null;
}

function formatPaceOrSpeed(speedMs: number, mode: DisciplineMode): string {
  const safe = Math.max(0.5, speedMs);
  if (mode === "cycling") {
    return `${(safe * 3.6).toFixed(1)} km/h`;
  }
  const secPerKm = Math.round(1000 / safe);
  const mins = Math.floor(secPerKm / 60);
  const secs = secPerKm % 60;
  return `${mins}:${String(secs).padStart(2, "0")}/km`;
}

export function normalizeStravaList(
  rawList: Array<Record<string, unknown>>
): StravaLightweightActivity[] {
  const out: StravaLightweightActivity[] = [];
  for (const a of rawList) {
    const sport = classifySport(a.sport_type || a.type);
    if (!sport) continue;

    const distM = typeof a.distance === "number" ? a.distance : 0;
    const movingS = typeof a.moving_time === "number" ? a.moving_time : 0;
    if (distM < 500 || movingS < 120) continue;

    const rawAvgSpeed =
      typeof a.average_speed === "number" && a.average_speed > 0.5
        ? a.average_speed
        : distM / movingS;
    if (!Number.isFinite(rawAvgSpeed) || rawAvgSpeed < 0.7 || rawAvgSpeed > 20) continue;

    const startUtcStr = String(a.start_date || a.start_date_local || "");
    const startEpochMs = Date.parse(startUtcStr);
    if (!Number.isFinite(startEpochMs)) continue;

    const latlng = Array.isArray(a.start_latlng) ? a.start_latlng : [];
    const startLat =
      latlng.length === 2 && typeof latlng[0] === "number" && Number.isFinite(latlng[0])
        ? latlng[0]
        : null;
    const startLon =
      latlng.length === 2 && typeof latlng[1] === "number" && Number.isFinite(latlng[1])
        ? latlng[1]
        : null;

    out.push({
      id: String(a.id ?? ""),
      name: String(a.name || (sport === "cycling" ? "Outdoor Ride" : "Outdoor Run")).slice(0, 80),
      sport,
      distanceKm: Number((distM / 1000).toFixed(2)),
      movingTimeS: Math.round(movingS),
      avgSpeedMs: Number(rawAvgSpeed.toFixed(3)),
      elevationGainM:
        typeof a.total_elevation_gain === "number" && Number.isFinite(a.total_elevation_gain)
          ? Math.round(a.total_elevation_gain)
          : 0,
      startDateLocal: String(a.start_date_local || a.start_date || ""),
      startEpochSec: Math.floor(startEpochMs / 1000),
      startLat,
      startLon,
      avgHr:
        typeof a.average_heartrate === "number" &&
        Number.isFinite(a.average_heartrate) &&
        a.average_heartrate > 40
          ? Math.round(a.average_heartrate)
          : null,
      maxHr:
        typeof a.max_heartrate === "number" &&
        Number.isFinite(a.max_heartrate) &&
        a.max_heartrate >= 110 &&
        a.max_heartrate <= 230
          ? Math.round(a.max_heartrate)
          : null,
      elapsedTimeS:
        typeof a.elapsed_time === "number" &&
        Number.isFinite(a.elapsed_time) &&
        a.elapsed_time >= movingS
          ? Math.round(a.elapsed_time)
          : Math.round(movingS),
      avgCadence:
        typeof a.average_cadence === "number" &&
        Number.isFinite(a.average_cadence) &&
        a.average_cadence > 30
          ? Number(a.average_cadence.toFixed(1))
          : null,
      workoutType:
        typeof a.workout_type === "number" && Number.isFinite(a.workout_type)
          ? Math.round(a.workout_type)
          : null,
    });
  }
  return out;
}

export function rememberSessionActivities(
  sessionId: string | undefined,
  rawList: Array<Record<string, unknown>>
): void {
  if (!sessionId) return;
  const items = normalizeStravaList(rawList);
  sessionActivitiesCache.set(sessionId, { fetchedAt: Date.now(), items });
}

export function getCachedStravaActivitySummaries(
  sessionId: string | undefined
): StravaModalActivityItem[] | null {
  if (!sessionId) return null;
  const entry = sessionModalActivitiesCache.get(sessionId);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > MODAL_ACTIVITY_CACHE_TTL_MS) {
    sessionModalActivitiesCache.delete(sessionId);
    return null;
  }
  return entry.items;
}

export function cacheStravaActivitySummaries(
  sessionId: string | undefined,
  items: StravaModalActivityItem[]
): void {
  if (!sessionId) return;
  sessionModalActivitiesCache.set(sessionId, { fetchedAt: Date.now(), items });
}

export function clearSessionActivities(sessionId: string | undefined): void {
  if (!sessionId) return;
  sessionActivitiesCache.delete(sessionId);
  sessionModalActivitiesCache.delete(sessionId);
}

async function fetchWithTimeout(url: string, timeoutMs = 4500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface HourlyLookupMap {
  // keyed by "YYYY-MM-DDTHH" (local wall clock hour from Open-Meteo timezone=auto)
  byDateHour: Map<
    string,
    {
      ta_c: number;
      td_c: number;
      wind_speed_10m: number;
      wind_dir_10m: number;
      dni: number;
      dhi: number;
      p_mb: number;
    }
  >;
}

function parseBatchedOpenMeteo(
  hourly: Record<string, Array<number | null> | string[]>
): HourlyLookupMap {
  const byDateHour: HourlyLookupMap["byDateHour"] = new Map();
  const times = Array.isArray(hourly.time) ? (hourly.time as string[]) : [];
  const temps = hourly.temperature_2m as Array<number | null> | undefined;
  const dews = hourly.dew_point_2m as Array<number | null> | undefined;
  const wspds = hourly.wind_speed_10m as Array<number | null> | undefined;
  const wdirs = hourly.wind_direction_10m as Array<number | null> | undefined;
  const dnis = hourly.direct_normal_irradiance as Array<number | null> | undefined;
  const dhis = hourly.diffuse_radiation as Array<number | null> | undefined;
  const pmb = hourly.surface_pressure as Array<number | null> | undefined;

  for (let i = 0; i < times.length; i++) {
    const tStr = times[i];
    const ta = temps?.[i];
    if (typeof tStr !== "string" || typeof ta !== "number" || !Number.isFinite(ta)) continue;
    const key = tStr.slice(0, 13); // "YYYY-MM-DDTHH"
    byDateHour.set(key, {
      ta_c: ta,
      td_c: typeof dews?.[i] === "number" ? (dews[i] as number) : ta - 6,
      wind_speed_10m: typeof wspds?.[i] === "number" ? (wspds[i] as number) : 2.5,
      wind_dir_10m: typeof wdirs?.[i] === "number" ? (wdirs[i] as number) : 180,
      dni: typeof dnis?.[i] === "number" ? (dnis[i] as number) : 0,
      dhi: typeof dhis?.[i] === "number" ? (dhis[i] as number) : 0,
      p_mb: typeof pmb?.[i] === "number" ? (pmb[i] as number) : 1012,
    });
  }
  return { byDateHour };
}

async function fetchJsonWithRetry<T>(
  url: string,
  timeoutMs: number,
  maxRetries = 2
): Promise<T | null> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const r = await fetchWithTimeout(url, timeoutMs);
      if (r.ok) {
        return (await r.json()) as T;
      }
      // Retry on 429 rate-limit or 5xx transient errors
      if (r.status !== 429 && r.status < 500) {
        return null;
      }
    } catch {
      // Timeout or transient network error — retry below
    }
    if (attempt < maxRetries) {
      await new Promise((resolve) => setTimeout(resolve, 450 * (attempt + 1)));
    }
  }
  return null;
}

function addUtcDays(dateIso: string, deltaDays: number): string {
  const ms = Date.parse(`${dateIso}T12:00:00Z`) + deltaDays * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

export async function fetchBatchedBucketWeather(
  lat: number,
  lon: number,
  dates: string[],
  maxSpanDays = 760
): Promise<HourlyLookupMap> {
  const combined: HourlyLookupMap = { byDateHour: new Map() };
  if (dates.length === 0) return combined;

  const nowMs = Date.now();
  // Overlap archive & forecast around the 7-day ERA5 publication boundary
  const sixDaysAgoMs = nowMs - 6 * 86400000;
  const tenDaysAgoMs = nowMs - 10 * 86400000;
  const archiveDates: string[] = [];
  let hasRecent = false;

  for (const d of dates) {
    const ms = Date.parse(`${d}T12:00:00Z`);
    if (!Number.isFinite(ms)) continue;
    if (ms < sixDaysAgoMs) archiveDates.push(d);
    if (ms >= tenDaysAgoMs) hasRecent = true;
  }

  const hourlyVars =
    "temperature_2m,dew_point_2m,wind_speed_10m,wind_direction_10m,direct_normal_irradiance,diffuse_radiation,surface_pressure";

  // Split archive dates into <= 365-day chunks so Open-Meteo archive never times out on 2Y spans
  const chunkResults: Array<HourlyLookupMap | null> = [];

  if (archiveDates.length > 0) {
    archiveDates.sort();
    const maxDate = archiveDates[archiveDates.length - 1];
    const maxMs = Date.parse(`${maxDate}T12:00:00Z`);
    const minCutoffMs = maxMs - maxSpanDays * 86400000;
    const clampedMinDate =
      archiveDates.find((d) => Date.parse(`${d}T12:00:00Z`) >= minCutoffMs) ?? maxDate;

    const chunks: Array<{ start: string; end: string }> = [];
    let cursor = clampedMinDate;
    while (cursor <= maxDate) {
      const nextEnd = addUtcDays(cursor, 364);
      const chunkEnd = nextEnd < maxDate ? nextEnd : maxDate;
      chunks.push({ start: cursor, end: chunkEnd });
      if (chunkEnd >= maxDate) break;
      cursor = addUtcDays(chunkEnd, 1);
    }

    // Fetch archive chunks sequentially per bucket to avoid Open-Meteo concurrent throttling
    for (const chunk of chunks) {
      const archKey = SpatialTTLCache.makeSpatialKey(
        "hist_arch",
        lat,
        lon,
        `${chunk.start}_${chunk.end}`
      );
      const cachedArch = spatialCache.get<HourlyLookupMap>(archKey);
      if (cachedArch) {
        chunkResults.push(cachedArch);
        continue;
      }

      const params = new URLSearchParams({
        latitude: lat.toFixed(3),
        longitude: lon.toFixed(3),
        hourly: hourlyVars,
        start_date: chunk.start,
        end_date: chunk.end,
        wind_speed_unit: "ms",
        timezone: "auto",
      });
      const json = await fetchJsonWithRetry<{
        hourly?: Record<string, Array<number | null> | string[]>;
      }>(`https://archive-api.open-meteo.com/v1/archive?${params.toString()}`, 10000, 2);

      if (json?.hourly) {
        const parsed = parseBatchedOpenMeteo(json.hourly);
        if (parsed.byDateHour.size > 0) {
          spatialCache.set(archKey, parsed);
          chunkResults.push(parsed);
        }
      }
    }
  }

  if (hasRecent) {
    const todayKey = new Date().toISOString().slice(0, 10);
    const recKey = SpatialTTLCache.makeSpatialKey("hist_rec10", lat, lon, todayKey);
    const cachedRec = spatialCache.get<HourlyLookupMap>(recKey);
    if (cachedRec) {
      chunkResults.push(cachedRec);
    } else {
      const params = new URLSearchParams({
        latitude: lat.toFixed(3),
        longitude: lon.toFixed(3),
        hourly: hourlyVars,
        past_days: "10",
        forecast_days: "1",
        wind_speed_unit: "ms",
        timezone: "auto",
      });
      const json = await fetchJsonWithRetry<{
        hourly?: Record<string, Array<number | null> | string[]>;
      }>(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, 7000, 2);
      if (json?.hourly) {
        const parsed = parseBatchedOpenMeteo(json.hourly);
        if (parsed.byDateHour.size > 0) {
          spatialCache.set(recKey, parsed);
          chunkResults.push(parsed);
        }
      }
    }
  }

  for (const res of chunkResults) {
    if (!res) continue;
    for (const [k, v] of res.byDateHour.entries()) {
      combined.byDateHour.set(k, v);
    }
  }
  return combined;
}

async function fetchPriorStravaActivities(
  sessionId: string,
  accessToken: string,
  mode: DisciplineMode,
  currentActivityId: string,
  beforeEpochSec: number | null
): Promise<StravaLightweightActivity[]> {
  // 1. Try reusing the already-fetched session activity list first (0 Strava API calls!)
  const cached = sessionActivitiesCache.get(sessionId);
  const cachedCurrent = cached?.items.find((a) => a.id === currentActivityId);
  const cutoff = cachedCurrent?.startEpochSec ?? beforeEpochSec ?? Math.floor(Date.now() / 1000);
  if (cached && Date.now() - cached.fetchedAt < 30 * 60 * 1000) {
    const matchingPrior = cached.items
      .filter(
        (a) =>
          a.sport === mode &&
          a.id !== currentActivityId &&
          a.startEpochSec < cutoff - 60
      )
      .sort((a, b) => b.startEpochSec - a.startEpochSec)
      .slice(0, MAX_PRIOR_ACTIVITIES);

    if (matchingPrior.length >= 10) {
      return matchingPrior;
    }
  }

  // 2. For older activities (or fewer than 10 matching cached items), make at most 1 Strava call
  const beforeDay = Math.floor(cutoff / 86400);
  const stravaCacheKey = `strava_prior:${sessionId.slice(0, 12)}:${mode}:${beforeDay}`;
  const cachedPrior = spatialCache.get<StravaLightweightActivity[]>(stravaCacheKey);
  if (cachedPrior) {
    return cachedPrior
      .filter((a) => a.id !== currentActivityId && a.startEpochSec < cutoff - 60)
      .slice(0, MAX_PRIOR_ACTIVITIES);
  }

  try {
    const url = `https://www.strava.com/api/v3/athlete/activities?before=${cutoff}&per_page=30`;
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!r.ok) {
      // Fallback to whatever we had in session cache
      return (cached?.items ?? [])
        .filter(
          (a) =>
            a.sport === mode &&
            a.id !== currentActivityId &&
            a.startEpochSec < cutoff - 60
        )
        .sort((a, b) => b.startEpochSec - a.startEpochSec)
        .slice(0, MAX_PRIOR_ACTIVITIES);
    }
    const raw = (await r.json()) as Array<Record<string, unknown>>;
    const normalized = normalizeStravaList(Array.isArray(raw) ? raw : []);
    const prior = normalized
      .filter(
        (a) =>
          a.sport === mode &&
          a.id !== currentActivityId &&
          a.startEpochSec < cutoff - 60
      )
      .sort((a, b) => b.startEpochSec - a.startEpochSec)
      .slice(0, MAX_PRIOR_ACTIVITIES);

    spatialCache.set(stravaCacheKey, prior);
    return prior;
  } catch {
    return (cached?.items ?? [])
      .filter(
        (a) =>
          a.sport === mode &&
          a.id !== currentActivityId &&
          a.startEpochSec < cutoff - 60
      )
      .sort((a, b) => b.startEpochSec - a.startEpochSec)
      .slice(0, MAX_PRIOR_ACTIVITIES);
  }
}

export async function buildStravaHistoryContext(opts: {
  sessionId: string;
  accessToken: string;
  mode: DisciplineMode;
  currentActivityId: string;
  currentStartEpochSec: number | null;
  currentSpeedMs: number;
  currentHrMean: number | null;
  currentPerceivedTempC: number;
}): Promise<AthleteHistoryContext | null> {
  const prior = await fetchPriorStravaActivities(
    opts.sessionId,
    opts.accessToken,
    opts.mode,
    opts.currentActivityId,
    opts.currentStartEpochSec
  );

  if (prior.length < MIN_PRIOR_ACTIVITIES) {
    return null;
  }

  // Group prior GPS activities into ~20 km spatial buckets so Open-Meteo fetches in 1-2 batched calls
  interface Bucket {
    key: string;
    lat: number;
    lon: number;
    dates: Set<string>;
    items: Array<{ act: StravaLightweightActivity; dateHourKey: string }>;
  }

  const buckets = new Map<string, Bucket>();
  for (const act of prior) {
    if (act.startLat == null || act.startLon == null || act.startDateLocal.length < 13) continue;
    const dateIso = act.startDateLocal.slice(0, 10);
    const dateHourKey = act.startDateLocal.slice(0, 13); // YYYY-MM-DDTHH
    const bLat = Math.round(act.startLat / 0.18) * 0.18;
    const bLon = Math.round(act.startLon / 0.18) * 0.18;
    const key = `${bLat.toFixed(2)},${bLon.toFixed(2)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      if (buckets.size >= MAX_SPATIAL_BUCKETS) continue;
      bucket = {
        key,
        lat: act.startLat,
        lon: act.startLon,
        dates: new Set<string>(),
        items: [],
      };
      buckets.set(key, bucket);
    }
    bucket.dates.add(dateIso);
    bucket.items.push({ act, dateHourKey });
  }

  const bucketList = Array.from(buckets.values());
  const weatherLookups = await Promise.all(
    bucketList.map((b) => fetchBatchedBucketWeather(b.lat, b.lon, Array.from(b.dates)))
  );

  // Gather matched weather points and run vectorized Liljegren WBGT physics in one shot
  const matched: Array<{
    act: StravaLightweightActivity;
    wx: {
      ta_c: number;
      td_c: number;
      wind_speed_10m: number;
      wind_dir_10m: number;
      dni: number;
      dhi: number;
      p_mb: number;
    };
  }> = [];

  bucketList.forEach((b, idx) => {
    const lookup = weatherLookups[idx];
    if (!lookup) return;
    for (const item of b.items) {
      const wx = lookup.byDateHour.get(item.dateHourKey);
      if (wx) {
        matched.push({ act: item.act, wx });
      }
    }
  });

  let avgAirTempC: number | null = null;
  let avgPerceivedTempC: number | null = null;
  let warmestPriorPerceivedTempC: number | null = null;
  let coolestPriorPerceivedTempC: number | null = null;
  let heatDeltaC: number | null = null;
  let warmSessionsCount = 0;
  let isWarmestRecent = false;
  const perceivedTempById = new Map<string, number>();

  if (matched.length >= 2) {
    const m = matched.length;
    const latArr = new Float64Array(m);
    const lonArr = new Float64Array(m);
    const bearingArr = new Float64Array(m);
    const gradeArr = new Float64Array(m);
    const tsArr = new Float64Array(m);
    const taArr = new Float64Array(m);
    const tdArr = new Float64Array(m);
    const pArr = new Float64Array(m);
    const wspdArr = new Float64Array(m);
    const wdirArr = new Float64Array(m);
    const dniArr = new Float64Array(m);
    const dhiArr = new Float64Array(m);
    const albArr = new Float64Array(m);
    const vMoveArr = new Float64Array(m);

    for (let i = 0; i < m; i++) {
      const { act, wx } = matched[i];
      latArr[i] = act.startLat ?? 0;
      lonArr[i] = act.startLon ?? 0;
      // Neutral crosswind bearing (90 deg to ambient wind) for representative loop airflow
      bearingArr[i] = (wx.wind_dir_10m + 90) % 360;
      gradeArr[i] = 0;
      tsArr[i] = act.startEpochSec;
      taArr[i] = wx.ta_c;
      tdArr[i] = wx.td_c;
      pArr[i] = wx.p_mb;
      wspdArr[i] = wx.wind_speed_10m;
      wdirArr[i] = wx.wind_dir_10m;
      dniArr[i] = wx.dni;
      dhiArr[i] = wx.dhi;
      albArr[i] = 0.16;
      vMoveArr[i] = act.avgSpeedMs;
    }

    const phys = runSegmentPhysics(
      {
        lat: latArr,
        lon: lonArr,
        bearingDeg: bearingArr,
        grade: gradeArr,
        unixTs: tsArr,
        taC: taArr,
        tdC: tdArr,
        pMb: pArr,
        windSpeed10m: wspdArr,
        windFromDeg: wdirArr,
        dniWm2: dniArr,
        diffuseWm2: dhiArr,
        albedo: albArr,
        vMove: vMoveArr,
      },
      opts.mode,
      65.0
    );

    let sumAir = 0;
    let sumWbgt = 0;
    let maxW = -Infinity;
    let minW = Infinity;
    for (let i = 0; i < m; i++) {
      sumAir += matched[i].wx.ta_c;
      const w = phys.wbgtEff[i];
      perceivedTempById.set(matched[i].act.id, Number(w.toFixed(1)));
      sumWbgt += w;
      if (w > maxW) maxW = w;
      if (w < minW) minW = w;
      if (w >= 23.0) warmSessionsCount++;
    }

    avgAirTempC = Number((sumAir / m).toFixed(1));
    avgPerceivedTempC = Number((sumWbgt / m).toFixed(1));
    warmestPriorPerceivedTempC = Number(maxW.toFixed(1));
    coolestPriorPerceivedTempC = Number(minW.toFixed(1));
    heatDeltaC = Number((opts.currentPerceivedTempC - avgPerceivedTempC).toFixed(1));
    isWarmestRecent = opts.currentPerceivedTempC >= maxW - 0.2;
  }

  // Aggregate pacing, distance, elevation, and heart rate baseline across all prior matching activities
  const n = prior.length;
  const avgDistanceKm = Number(
    (prior.reduce((acc, a) => acc + a.distanceKm, 0) / n).toFixed(1)
  );
  const longestDistanceKm = Number(
    Math.max(...prior.map((a) => a.distanceKm)).toFixed(1)
  );
  const avgSpeedMs = Number(
    (prior.reduce((acc, a) => acc + a.avgSpeedMs, 0) / n).toFixed(3)
  );
  const speedDeltaPct = Number(
    (((opts.currentSpeedMs - avgSpeedMs) / Math.max(0.5, avgSpeedMs)) * 100).toFixed(1)
  );
  const avgElevationGainM = Math.round(
    prior.reduce((acc, a) => acc + a.elevationGainM, 0) / n
  );

  const hrs = prior.map((a) => a.avgHr).filter((v): v is number => v != null);
  const avgHrBpm =
    hrs.length >= 2 ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null;
  const hrDeltaBpm =
    avgHrBpm != null && opts.currentHrMean != null
      ? Math.round(opts.currentHrMean - avgHrBpm)
      : null;

  // Broader training-block ("grand scheme") metrics using prior sorted newest -> oldest
  const sortedPrior = prior.slice().sort((a, b) => b.startEpochSec - a.startEpochSec);
  const refEpochSec =
    opts.currentStartEpochSec ??
    (sortedPrior[0] ? sortedPrior[0].startEpochSec + 86400 : Math.floor(Date.now() / 1000));

  const latestPrior = sortedPrior[0] ?? null;
  const oldestPrior = sortedPrior[sortedPrior.length - 1] ?? null;
  const daysSinceLastSession =
    latestPrior != null && opts.currentStartEpochSec != null
      ? Math.max(0, Number(((opts.currentStartEpochSec - latestPrior.startEpochSec) / 86400).toFixed(1)))
      : null;
  const lastSessionDistanceKm = latestPrior ? Number(latestPrior.distanceKm.toFixed(1)) : null;
  const lastSessionPaceOrSpeed = latestPrior
    ? formatPaceOrSpeed(latestPrior.avgSpeedMs, opts.mode)
    : null;
  const lastSessionPerceivedTempC = latestPrior
    ? (perceivedTempById.get(latestPrior.id) ?? null)
    : null;

  const spanDays =
    latestPrior && oldestPrior
      ? Math.max(1, Math.round((refEpochSec - oldestPrior.startEpochSec) / 86400))
      : 1;

  let vol7d = 0;
  let volPrev7d = 0;
  let prior14DayCount = 0;
  for (const act of sortedPrior) {
    const ageDays = (refEpochSec - act.startEpochSec) / 86400;
    if (ageDays >= 0 && ageDays <= 7) {
      vol7d += act.distanceKm;
      prior14DayCount++;
    } else if (ageDays > 7 && ageDays <= 14) {
      volPrev7d += act.distanceKm;
      prior14DayCount++;
    }
  }
  const weeklyVolumeKm = opts.currentStartEpochSec != null ? Number(vol7d.toFixed(1)) : null;

  let volumeTrend: AthleteHistoryContext["volumeTrend"] = "steady";
  if (prior14DayCount <= 2) {
    volumeTrend = "sparse";
  } else if (volPrev7d >= 5 && vol7d >= volPrev7d * 1.18) {
    volumeTrend = "building";
  } else if (volPrev7d >= 5 && vol7d <= volPrev7d * 0.8) {
    volumeTrend = "easing";
  }

  // Pace trajectory: compare most recent 4 sessions vs earlier sessions in the stretch
  let paceTrend: AthleteHistoryContext["paceTrend"] = "steady";
  if (sortedPrior.length >= 6) {
    const recentSlice = sortedPrior.slice(0, 4);
    const earlierSlice = sortedPrior.slice(4);
    const recentMean = recentSlice.reduce((s, a) => s + a.avgSpeedMs, 0) / recentSlice.length;
    const earlierMean = earlierSlice.reduce((s, a) => s + a.avgSpeedMs, 0) / earlierSlice.length;
    const pctDiff = ((recentMean - earlierMean) / Math.max(0.5, earlierMean)) * 100;
    if (pctDiff >= 3) paceTrend = "sharpening";
    else if (pctDiff <= -3) paceTrend = "dialing_back";
  }

  return {
    sampleCount: n,
    weatherSampleCount: matched.length,
    sport: opts.mode,
    avgDistanceKm,
    longestDistanceKm,
    avgSpeedMs,
    avgPaceOrSpeed: formatPaceOrSpeed(avgSpeedMs, opts.mode),
    speedDeltaPct,
    avgHrBpm,
    hrDeltaBpm,
    avgAirTempC,
    avgPerceivedTempC,
    warmestPriorPerceivedTempC,
    coolestPriorPerceivedTempC,
    heatDeltaC,
    warmSessionsCount,
    isWarmestRecent,
    daysSinceLastSession,
    lastSessionDistanceKm,
    lastSessionPaceOrSpeed,
    lastSessionPerceivedTempC,
    weeklyVolumeKm,
    prior14DayCount,
    volumeTrend,
    paceTrend,
    avgElevationGainM,
    spanDays,
  };
}
