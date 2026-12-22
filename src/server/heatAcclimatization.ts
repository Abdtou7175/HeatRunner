import type {
  AcclimatizationActivityPoint,
  AcclimatizationApiResponse,
  AcclimatizationDayPoint,
  AcclimatizationStatus,
  AcclimatizationSyncProgress,
  DisciplineMode,
  HeatAcclimatizationReport,
  HeatStressBand,
} from "../types/telemetry.ts";
import { computeFitnessReport, type FitnessInputActivity } from "./fitnessModel.ts";
import { runSegmentPhysics } from "./physics.ts";
import {
  fetchBatchedBucketWeather,
  normalizeStravaList,
  type StravaLightweightActivity,
} from "./stravaHistory.ts";

const WINDOW_DAYS = 730;
const WARMUP_DAYS = 21;
const MAX_STRAVA_PAGES = 6;
const MAX_SPATIAL_BUCKETS = 8;
const WEATHER_BUCKET_CONCURRENCY = 2;
const REPORT_CACHE_TTL_MS = 20 * 60 * 1000;

interface AcclimatizationJob {
  sessionId: string;
  endDateIso: string;
  status: "syncing" | "ready" | "error";
  progress: AcclimatizationSyncProgress;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  unauthorized: boolean;
  report: HeatAcclimatizationReport | null;
}

const sessionJobs = new Map<string, AcclimatizationJob>();

export function clearSessionAcclimatization(sessionId: string | undefined): void {
  if (!sessionId) return;
  sessionJobs.delete(sessionId);
}

function addDaysIso(baseIso: string, deltaDays: number): string {
  const baseMs = Date.parse(`${baseIso}T12:00:00Z`);
  const d = new Date(baseMs + deltaDays * 86400000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function classifyHeatBand(wbgtC: number): HeatStressBand {
  if (wbgtC >= 27.0) return "extreme";
  if (wbgtC >= 23.0) return "hot";
  if (wbgtC >= 18.0) return "warm";
  return "cool";
}

function computeSessionThermalDose(opts: {
  wbgtC: number;
  airTempC: number;
  durationMin: number;
  sport: DisciplineMode;
  avgSpeedMs: number;
  avgHr: number | null;
}): number {
  const { wbgtC, airTempC, durationMin, sport, avgSpeedMs, avgHr } = opts;
  if (durationMin < 10) return 0;

  // Environmental heat trigger: WBGT > 17.5 C or air temperature > 21.5 C
  // Aligned with Firstbeat/Garmin (>22 C) and exercise-heat physiology (Periard 2015)
  const wbgtExcess = Math.max(0, wbgtC - 17.5);
  const airExcess = Math.max(0, airTempC - 21.5);
  const thermalDrive = Math.min(1.45, Math.max(wbgtExcess / 10.5, airExcess / 12.5));
  if (thermalDrive <= 0.015) return 0;

  // Duration scaling: 55-60 min is canonical full daily heat-acclimation exposure
  const durationFactor = Math.min(1.22, Math.pow(durationMin / 55, 0.72));

  // Metabolic intensity modifier (core temperature elevation scales with internal effort)
  let intensityFactor = 1.0;
  if (avgHr != null && Number.isFinite(avgHr) && avgHr > 60) {
    intensityFactor = Math.max(0.84, Math.min(1.18, 0.86 + ((avgHr - 125) / 55) * 0.28));
  } else if (sport === "cycling") {
    intensityFactor = Math.max(0.85, Math.min(1.15, 0.86 + ((avgSpeedMs - 5.5) / 5.5) * 0.24));
  } else {
    intensityFactor = Math.max(0.85, Math.min(1.15, 0.86 + ((avgSpeedMs - 2.3) / 2.2) * 0.24));
  }

  return Number((thermalDrive * durationFactor * intensityFactor).toFixed(3));
}

function classifyStatus(
  acclimPct: number,
  delta7dPct: number,
  coolStreakDays: number
): AcclimatizationStatus {
  if (acclimPct < 20) return "Unacclimated";
  if (coolStreakDays >= 4 && delta7dPct <= -4) return "Decaying";
  if (acclimPct >= 80) return "Heat Adapted";
  if (acclimPct >= 50) return "Moderately Acclimated";
  return "Building";
}

function computeAcclimatizationReport(opts: {
  source: "strava" | "sample";
  athleteName: string | null;
  endDateIso: string;
  windowDays: number;
  totalOutdoorSessions: number;
  weatherActivities: AcclimatizationActivityPoint[];
  fitnessActivities: FitnessInputActivity[];
}): HeatAcclimatizationReport {
  const {
    source,
    athleteName,
    endDateIso,
    windowDays,
    totalOutdoorSessions,
    weatherActivities,
    fitnessActivities,
  } = opts;

  const startDateIso = addDaysIso(endDateIso, -(windowDays - 1));
  const warmupStartIso = addDaysIso(startDateIso, -WARMUP_DAYS);

  // Group matched activities by local calendar date
  const byDate = new Map<string, AcclimatizationActivityPoint[]>();
  for (const act of weatherActivities) {
    const arr = byDate.get(act.dateIso);
    if (arr) arr.push(act);
    else byDate.set(act.dateIso, [act]);
  }

  // Two-compartment physiological state model:
  // 1) plasmaPct: rapid plasma volume expansion (peaks 3-6 days, +5% to +10% PV, faster decay ~1-2 wks)
  // 2) thermoPct: sudomotor & core-temp adaptation (peaks 10-14 days, decays ~2.3-2.6%/day per Daanen 2018)
  let plasmaPct = 0;
  let thermoPct = 0;
  let coolStreakDays = 0;
  let lastHeatDateIso: string | null = null;

  const totalSimDays = windowDays + WARMUP_DAYS;
  const visibleTimeline: AcclimatizationDayPoint[] = [];

  for (let offset = 0; offset < totalSimDays; offset++) {
    const dateIso = addDaysIso(warmupStartIso, offset);
    const dayActs = byDate.get(dateIso) ?? [];

    let sumDose = 0;
    let maxWbgt: number | null = null;
    const enrichedDayActs: AcclimatizationActivityPoint[] = [];
    for (const a of dayActs) {
      sumDose += a.thermalDose;
      if (maxWbgt === null || a.wbgtC > maxWbgt) maxWbgt = a.wbgtC;
      enrichedDayActs.push(a);
    }
    const dailyDose = Number(Math.min(1.6, sumDose).toFixed(3));

    if (dailyDose >= 0.08) {
      coolStreakDays = 0;
      lastHeatDateIso = dateIso;
      // Fast plasma volume expansion (Garrett 2009 / Periard 2015: ~75-85% in 4-6 days)
      plasmaPct = plasmaPct + (100 - plasmaPct) * (1 - Math.exp(-0.34 * dailyDose));
      // Slower sudomotor & core-temp adaptation (Pandolf 1998 / Periard 2021: ~85-95% in 10-14 days)
      thermoPct = thermoPct + (100 - thermoPct) * (1 - Math.exp(-0.19 * dailyDose));
    } else {
      coolStreakDays += 1;
      // Plasma volume regresses noticeably within 1-2 weeks of cool/rest days
      if (coolStreakDays === 1) {
        plasmaPct *= 0.985;
      } else {
        plasmaPct = Math.max(0, plasmaPct * 0.922 - 0.55);
      }
      // Sudomotor & HR adaptation holds ~2 days, then decays ~2.5%/day (Daanen et al. 2018)
      if (coolStreakDays <= 2) {
        thermoPct *= 0.994;
      } else {
        thermoPct = Math.max(0, thermoPct * 0.974 - 0.65);
      }
    }

    plasmaPct = Math.max(0, Math.min(100, plasmaPct));
    thermoPct = Math.max(0, Math.min(100, thermoPct));
    const acclimPct = Math.round(0.45 * plasmaPct + 0.55 * thermoPct);
    const plasmaExpansionPct = Number(((plasmaPct / 100) * 10.0).toFixed(1));

    if (offset >= WARMUP_DAYS) {
      visibleTimeline.push({
        dateIso,
        acclimPct,
        plasmaPct: Math.round(plasmaPct),
        plasmaExpansionPct,
        thermoPct: Math.round(thermoPct),
        dailyDose,
        coolStreakDays,
        maxWbgtC: maxWbgt !== null ? Number(maxWbgt.toFixed(1)) : null,
        activities: enrichedDayActs,
      });
    }
  }

  // Aggregate window totals
  const visibleActs = weatherActivities.filter(
    (a) => a.dateIso >= startDateIso && a.dateIso <= endDateIso
  );

  const bands = { cool: 0, warm: 0, hot: 0, extreme: 0 };
  let heatSessionsCount = 0;
  let totalHeatMin = 0;
  let hottestWbgtC: number | null = null;
  let hottestAirTempC: number | null = null;
  let hottestDateIso: string | null = null;

  for (const a of visibleActs) {
    bands[a.band] += 1;
    if ((a.wbgtC >= 19.5 || a.airTempC >= 23.0) && a.durationMin >= 15) {
      heatSessionsCount += 1;
      totalHeatMin += a.durationMin;
    }
    if (hottestWbgtC === null || a.wbgtC > hottestWbgtC) {
      hottestWbgtC = a.wbgtC;
      hottestAirTempC = a.airTempC;
      hottestDateIso = a.dateIso;
    }
  }

  let peakAcclimPct = 0;
  let peakAcclimDateIso: string | null = null;
  for (const day of visibleTimeline) {
    if (day.acclimPct > peakAcclimPct) {
      peakAcclimPct = day.acclimPct;
      peakAcclimDateIso = day.dateIso;
    }
  }

  const latest = visibleTimeline[visibleTimeline.length - 1] ?? {
    dateIso: endDateIso,
    acclimPct: 0,
    plasmaPct: 0,
    plasmaExpansionPct: 0,
    thermoPct: 0,
    dailyDose: 0,
    coolStreakDays: 0,
    maxWbgtC: null,
    activities: [],
  };
  const sevenDaysAgo =
    visibleTimeline[Math.max(0, visibleTimeline.length - 8)] ?? latest;
  const delta7dPct = latest.acclimPct - sevenDaysAgo.acclimPct;

  const notableHeatSessions = visibleActs
    .filter((a) => a.thermalDose > 0.05)
    .slice()
    .sort((a, b) => b.wbgtC - a.wbgtC || b.thermalDose - a.thermalDose)
    .slice(0, 4);

  const weatherMatchedSessions = visibleActs.length;
  const heatSessionSharePct =
    weatherMatchedSessions > 0
      ? Math.round((heatSessionsCount / weatherMatchedSessions) * 100)
      : 0;

  return {
    source,
    athleteName,
    windowDays,
    startDateIso,
    endDateIso,
    current: {
      acclimPct: latest.acclimPct,
      plasmaPct: latest.plasmaPct,
      plasmaExpansionPct: latest.plasmaExpansionPct,
      thermoPct: latest.thermoPct,
      estHrBenefitBpm: Math.round((latest.acclimPct / 100) * 14),
      delta7dPct,
      status: classifyStatus(latest.acclimPct, delta7dPct, latest.coolStreakDays),
      coolStreakDays: latest.coolStreakDays,
      lastHeatDateIso,
    },
    totals: {
      totalOutdoorSessions,
      weatherMatchedSessions,
      heatSessionsCount,
      heatSessionSharePct,
      totalHeatHours: Number((totalHeatMin / 60).toFixed(1)),
      peakAcclimPct,
      peakAcclimDateIso,
      hottestWbgtC: hottestWbgtC !== null ? Number(hottestWbgtC.toFixed(1)) : null,
      hottestAirTempC: hottestAirTempC !== null ? Number(hottestAirTempC.toFixed(1)) : null,
      hottestDateIso,
      bands,
    },
    notableHeatSessions,
    timeline: visibleTimeline,
    fitness: computeFitnessReport({
      activities: fitnessActivities,
      endDateIso,
      windowDays,
      warmupDays: WARMUP_DAYS,
    }),
  };
}

async function fetchStravaPageWithRetry(
  url: string,
  accessToken: string,
  maxRetries = 1
): Promise<{ status: number; data: Array<Record<string, unknown>> | null }> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const r = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (r.status === 401) {
        return { status: 401, data: null };
      }
      if (r.ok) {
        const raw = (await r.json()) as Array<Record<string, unknown>>;
        return { status: 200, data: Array.isArray(raw) ? raw : [] };
      }
      if (r.status !== 429 && r.status < 500) {
        return { status: r.status, data: null };
      }
    } catch {
      // Transient network error — retry
    }
    if (attempt < maxRetries) {
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }
  return { status: 503, data: null };
}

async function fetchHistoricalStravaActivities(
  accessToken: string,
  afterEpochSec: number,
  onPageProgress: (pagesLoaded: number, activitiesFound: number) => void
): Promise<StravaLightweightActivity[]> {
  const byId = new Map<string, StravaLightweightActivity>();

  for (let page = 1; page <= MAX_STRAVA_PAGES; page++) {
    const url = `https://www.strava.com/api/v3/athlete/activities?after=${afterEpochSec}&per_page=200&page=${page}`;
    const res = await fetchStravaPageWithRetry(url, accessToken, 1);
    if (res.status === 401) {
      throw new Error("STRAVA_UNAUTHORIZED");
    }
    if (res.status !== 200 || !res.data) {
      throw new Error(`Strava activity sync interrupted (HTTP ${res.status}). Please try again.`);
    }
    if (res.data.length === 0) break;

    const normalized = normalizeStravaList(res.data);
    for (const item of normalized) {
      if (item.id) byId.set(item.id, item);
    }

    onPageProgress(page, byId.size);
    if (res.data.length < 200) break;
  }

  return Array.from(byId.values()).sort((a, b) => a.startEpochSec - b.startEpochSec);
}

async function runAcclimatizationJob(
  job: AcclimatizationJob,
  accessToken: string,
  athleteName: string | null
): Promise<void> {
  try {
    const { endDateIso } = job;
    const startDateIso = addDaysIso(endDateIso, -(WINDOW_DAYS - 1));
    const warmupStartIso = addDaysIso(startDateIso, -WARMUP_DAYS);
    const afterEpochSec = Math.floor(Date.parse(`${warmupStartIso}T00:00:00Z`) / 1000) - 86400;

    job.progress.phase = "fetching_strava";
    const allActivities = await fetchHistoricalStravaActivities(
      accessToken,
      afterEpochSec,
      (pagesLoaded, activitiesFound) => {
        job.progress.stravaPagesLoaded = pagesLoaded;
        job.progress.activitiesFound = activitiesFound;
      }
    );
    job.progress.activitiesFound = allActivities.length;

    const visibleOutdoorCount = allActivities.filter((a) => {
      const d = a.startDateLocal.slice(0, 10);
      return d >= startDateIso && d <= endDateIso;
    }).length;

    // Group GPS activities into ~28 km spatial buckets to batch Open-Meteo archive lookups
    interface SpatialBucket {
      key: string;
      lat: number;
      lon: number;
      dates: Set<string>;
      items: Array<{ act: StravaLightweightActivity; dateIso: string; dateHourKey: string }>;
    }

    const bucketMap = new Map<string, SpatialBucket>();
    for (const act of allActivities) {
      if (act.startLat == null || act.startLon == null || act.startDateLocal.length < 13) continue;
      const dateIso = act.startDateLocal.slice(0, 10);
      if (dateIso < warmupStartIso || dateIso > endDateIso) continue;
      const dateHourKey = act.startDateLocal.slice(0, 13);
      const bLat = Math.round(act.startLat / 0.25) * 0.25;
      const bLon = Math.round(act.startLon / 0.25) * 0.25;
      const key = `${bLat.toFixed(2)},${bLon.toFixed(2)}`;
      let bucket = bucketMap.get(key);
      if (!bucket) {
        bucket = {
          key,
          lat: act.startLat,
          lon: act.startLon,
          dates: new Set<string>(),
          items: [],
        };
        bucketMap.set(key, bucket);
      }
      bucket.dates.add(dateIso);
      bucket.items.push({ act, dateIso, dateHourKey });
    }

    const buckets = Array.from(bucketMap.values())
      .sort((a, b) => b.items.length - a.items.length)
      .slice(0, MAX_SPATIAL_BUCKETS);

    job.progress.phase = "fetching_weather";
    job.progress.weatherBucketsTotal = buckets.length;
    job.progress.weatherBucketsDone = 0;

    interface MatchedAct {
      act: StravaLightweightActivity;
      dateIso: string;
      wx: {
        ta_c: number;
        td_c: number;
        wind_speed_10m: number;
        wind_dir_10m: number;
        dni: number;
        dhi: number;
        p_mb: number;
      };
    }

    const bySport: Record<DisciplineMode, MatchedAct[]> = {
      running: [],
      cycling: [],
    };

    // Process buckets with bounded concurrency (2 at a time) so Open-Meteo archive never throttles
    let nextBucketIdx = 0;
    const workerCount = Math.min(WEATHER_BUCKET_CONCURRENCY, buckets.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (nextBucketIdx < buckets.length) {
        const idx = nextBucketIdx++;
        const b = buckets[idx];
        const lookup = await fetchBatchedBucketWeather(b.lat, b.lon, Array.from(b.dates), 760);
        for (const item of b.items) {
          const wx = lookup.byDateHour.get(item.dateHourKey);
          if (wx) {
            bySport[item.act.sport].push({ act: item.act, dateIso: item.dateIso, wx });
          }
        }
        job.progress.weatherBucketsDone += 1;
        job.progress.weatherMatchedActivities = bySport.running.length + bySport.cycling.length;
      }
    });
    await Promise.all(workers);

    // Integrity check: if user has many GPS activities but almost none got historical weather,
    // treat as a transient weather-archive outage instead of caching broken 5-run data.
    const totalBucketedActivities = buckets.reduce((sum, b) => sum + b.items.length, 0);
    const totalMatched = bySport.running.length + bySport.cycling.length;
    if (totalBucketedActivities >= 15 && totalMatched < Math.floor(totalBucketedActivities * 0.45)) {
      throw new Error(
        `Historical weather archive only returned ${totalMatched} of ${totalBucketedActivities} sessions. Please retry to load your complete history.`
      );
    }

    job.progress.phase = "computing_physics";
    const weatherActivities: AcclimatizationActivityPoint[] = [];
    const fitnessActivities: FitnessInputActivity[] = [];

    for (const sport of ["running", "cycling"] as const) {
      const group = bySport[sport];
      if (group.length === 0) continue;

      const m = group.length;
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
        const { act, wx } = group[i];
        latArr[i] = act.startLat ?? 0;
        lonArr[i] = act.startLon ?? 0;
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
        sport,
        65.0
      );

      for (let i = 0; i < m; i++) {
        const { act, dateIso, wx } = group[i];
        const wbgtC = Number(phys.wbgtEff[i].toFixed(1));
        const airTempC = Number(wx.ta_c.toFixed(1));
        const durationMin = Math.round(act.movingTimeS / 60);
        const thermalDose = computeSessionThermalDose({
          wbgtC,
          airTempC,
          durationMin,
          sport,
          avgSpeedMs: act.avgSpeedMs,
          avgHr: act.avgHr,
        });

        weatherActivities.push({
          id: act.id,
          name: act.name,
          sport,
          dateIso,
          distanceKm: act.distanceKm,
          durationMin,
          airTempC,
          wbgtC,
          thermalDose,
          band: classifyHeatBand(wbgtC),
          avgHr: act.avgHr,
        });

        fitnessActivities.push({
          id: act.id,
          name: act.name,
          sport,
          dateIso,
          distanceKm: act.distanceKm,
          durationMin,
          elevationGainM: act.elevationGainM,
          avgSpeedMs: act.avgSpeedMs,
          avgHr: act.avgHr,
          wbgtC,
        });
      }
    }

    const report = computeAcclimatizationReport({
      source: "strava",
      athleteName,
      endDateIso,
      windowDays: WINDOW_DAYS,
      totalOutdoorSessions: visibleOutdoorCount,
      weatherActivities,
      fitnessActivities,
    });

    job.report = report;
    job.progress.phase = "complete";
    job.progress.weatherMatchedActivities = report.totals.weatherMatchedSessions;
    job.status = "ready";
    job.finishedAt = Date.now();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unable to calculate heat acclimatization.";
    job.status = "error";
    job.finishedAt = Date.now();
    if (msg === "STRAVA_UNAUTHORIZED") {
      job.unauthorized = true;
      job.error = "Strava session expired. Please reconnect.";
    } else {
      job.error = msg;
    }
  }
}

export function getOrStartStravaHeatAcclimatization(opts: {
  sessionId: string;
  accessToken: string;
  athleteName: string | null;
  endDateIso: string;
  forceRefresh?: boolean;
}): { response?: AcclimatizationApiResponse; error?: string; unauthorized?: boolean } {
  const { sessionId, accessToken, athleteName, endDateIso, forceRefresh } = opts;

  const existing = sessionJobs.get(sessionId);
  const isSameDay = existing?.endDateIso === endDateIso;

  // Return cached complete report if fresh and not force-refreshed
  if (
    !forceRefresh &&
    existing &&
    isSameDay &&
    existing.status === "ready" &&
    existing.report &&
    existing.finishedAt != null &&
    Date.now() - existing.finishedAt < REPORT_CACHE_TTL_MS
  ) {
    return {
      response: {
        status: "ready",
        progress: { ...existing.progress },
        report: existing.report,
      },
    };
  }

  // If already syncing for this session & date, return current live progress (deduplicated)
  if (!forceRefresh && existing && isSameDay && existing.status === "syncing") {
    return {
      response: {
        status: "syncing",
        progress: { ...existing.progress },
      },
    };
  }

  // If an error occurred on a previous poll without forceRefresh, report it once and clear so retry works cleanly
  if (!forceRefresh && existing && isSameDay && existing.status === "error") {
    const err = existing.error || "Unable to calculate heat acclimatization.";
    const unauth = existing.unauthorized;
    sessionJobs.delete(sessionId);
    return { error: err, unauthorized: unauth };
  }

  // Start a new background sync job
  const job: AcclimatizationJob = {
    sessionId,
    endDateIso,
    status: "syncing",
    progress: {
      phase: "fetching_strava",
      stravaPagesLoaded: 0,
      activitiesFound: 0,
      weatherBucketsDone: 0,
      weatherBucketsTotal: 0,
      weatherMatchedActivities: 0,
    },
    startedAt: Date.now(),
    finishedAt: null,
    error: null,
    unauthorized: false,
    report: null,
  };

  sessionJobs.set(sessionId, job);
  void runAcclimatizationJob(job, accessToken, athleteName);

  return {
    response: {
      status: "syncing",
      progress: { ...job.progress },
    },
  };
}

export interface AcclimatizationSummaryContext {
  acclimPct: number;
  status: AcclimatizationStatus;
  isHistoricalDate: boolean;
}

/**
 * Returns the athlete's cached Strava heat acclimatization state entering the given
 * activity date (YYYY-MM-DD), or null if no ready Strava report exists or the date
 * falls outside the 2-year window. Zero extra API calls.
 */
export function getAcclimatizationContextForSession(
  sessionId: string | undefined,
  activityDateIso: string | null
): AcclimatizationSummaryContext | null {
  if (!sessionId) return null;
  const job = sessionJobs.get(sessionId);
  if (!job || job.status !== "ready" || !job.report || job.report.source !== "strava") {
    return null;
  }

  const { timeline, current, endDateIso } = job.report;
  if (timeline.length === 0) return null;

  // No date or today/future planned route: use current acclimatization
  if (!activityDateIso || activityDateIso >= endDateIso) {
    return {
      acclimPct: current.acclimPct,
      status: current.status,
      isHistoricalDate: false,
    };
  }

  // Older than the 2-year timeline: do not extrapolate stale state
  if (activityDateIso < timeline[0].dateIso) {
    return null;
  }

  const idx = timeline.findIndex((d) => d.dateIso === activityDateIso);
  if (idx === -1) return null;

  // Use the prior day's state when available so the session's own dose isn't counted
  const refDay = idx > 0 ? timeline[idx - 1] : timeline[idx];
  const prevIdx = Math.max(0, (idx > 0 ? idx - 1 : idx) - 7);
  const delta7dPct = refDay.acclimPct - timeline[prevIdx].acclimPct;

  return {
    acclimPct: refDay.acclimPct,
    status: classifyStatus(refDay.acclimPct, delta7dPct, refDay.coolStreakDays),
    isHistoricalDate: true,
  };
}

/**
 * Deterministic 2-year seasonal demo preview shown before Strava is connected so users
 * can inspect multi-season heat build, plasma volume kinetics, and cool-weather decay.
 */
export function buildSampleHeatAcclimatization(endDateIso: string): HeatAcclimatizationReport {
  const startDateIso = addDaysIso(endDateIso, -(WINDOW_DAYS - 1));
  const warmupStartIso = addDaysIso(startDateIso, -WARMUP_DAYS);
  const totalDays = WINDOW_DAYS + WARMUP_DAYS;

  const sampleNames = [
    "Morning Base 10K",
    "Steady Tempo Loop",
    "Afternoon Waterfront Run",
    "Long Aerobic Progression",
    "Threshold 12K",
    "Midday Park Repeats",
    "Easy Recovery 8K",
    "River Trail 15K",
  ];

  const acts: AcclimatizationActivityPoint[] = [];
  const fitnessActs: FitnessInputActivity[] = [];

  for (let offset = 0; offset < totalDays; offset++) {
    const dateIso = addDaysIso(warmupStartIso, offset);
    const dayOfWeek = offset % 7;
    const isRunDay = dayOfWeek === 0 || dayOfWeek === 2 || dayOfWeek === 4 || dayOfWeek === 6;
    if (!isRunDay) continue;

    // Derive true calendar day-of-year so northern-hemisphere summer peaks occur in Jun-Sep
    // across both years, with realistic cool spells and heatwaves.
    const month = Number(dateIso.slice(5, 7));
    const day = Number(dateIso.slice(8, 10));
    const dayOfYear = (month - 1) * 30.4375 + day;
    // Peak seasonal warmth centered around late July (day ~208)
    const seasonCos = Math.cos(((dayOfYear - 208) / 365.25) * 2 * Math.PI);
    const jitter = Math.sin(offset * 1.37) * 1.8 + Math.cos(offset * 0.43) * 1.1;

    // Base WBGT ranges from ~9.5 C in mid-winter to ~27.8 C in peak summer
    let wbgtC = 18.4 + seasonCos * 9.2 + jitter;

    // Year-2 slightly warmer August heatwave + a 12-day cool mountain trip in mid-summer
    const daysFromEnd = totalDays - 1 - offset;
    if (daysFromEnd >= 115 && daysFromEnd <= 129) {
      // Mid-summer cool travel dip to clearly show rapid plasma decay vs slower thermo decay
      wbgtC -= 9.5;
    } else if (daysFromEnd >= 60 && daysFromEnd <= 82) {
      // Late-summer heatwave
      wbgtC += 3.2;
    } else if (daysFromEnd >= 480 && daysFromEnd <= 505) {
      // Prior-year summer peak
      wbgtC += 2.6;
    } else if (daysFromEnd >= 10 && daysFromEnd <= 24) {
      // Occasional warm midday run in recent weeks so demo sits in an informative mid-range
      if (offset % 14 === 0 || offset % 14 === 6) {
        wbgtC = Math.max(wbgtC, 23.6);
      }
    }

    wbgtC = Number(Math.max(6.5, Math.min(31.8, wbgtC)).toFixed(1));
    const airTempC = Number(Math.max(7.5, Math.min(37.5, wbgtC + 2.8 + Math.max(0, seasonCos) * 2.2)).toFixed(1));

    const isLongRun = dayOfWeek === 6;
    const isTempoDay = dayOfWeek === 2 && offset % 14 === 2;
    const distanceKm = isLongRun
      ? Number((14.0 + (offset % 5) * 1.4).toFixed(1))
      : isTempoDay
        ? Number((11.5 + (offset % 3)).toFixed(1))
        : Number((7.2 + (offset % 4) * 1.3).toFixed(1));
    const speedMs = isLongRun
      ? 3.32 + (offset % 2) * 0.1
      : isTempoDay
        ? 3.92 + (offset % 3) * 0.1
        : 3.45 + (offset % 3) * 0.12;
    const durationMin = Math.round((distanceKm * 1000) / speedMs / 60);
    const avgHr = isLongRun
      ? 150 + (offset % 5)
      : isTempoDay
        ? 166 + (offset % 6)
        : 140 + (offset % 5);
    const elevationGainM = isLongRun ? 140 + (offset % 6) * 25 : isTempoDay ? 65 : 40 + (offset % 4) * 15;

    // Realistic training-block dip during the mid-summer travel gap to illustrate detraining
    if (daysFromEnd >= 115 && daysFromEnd <= 125 && !isLongRun) {
      continue;
    }

    const thermalDose = computeSessionThermalDose({
      wbgtC,
      airTempC,
      durationMin,
      sport: "running",
      avgSpeedMs: speedMs,
      avgHr,
    });

    acts.push({
      id: `sample-${offset}`,
      name: sampleNames[offset % sampleNames.length],
      sport: "running",
      dateIso,
      distanceKm,
      durationMin,
      airTempC,
      wbgtC,
      thermalDose,
      band: classifyHeatBand(wbgtC),
      avgHr,
    });

    fitnessActs.push({
      id: `sample-${offset}`,
      name: sampleNames[offset % sampleNames.length],
      sport: "running",
      dateIso,
      distanceKm,
      durationMin,
      elevationGainM,
      avgSpeedMs: speedMs,
      avgHr,
      wbgtC,
    });
  }

  const visibleCount = acts.filter(
    (a) => a.dateIso >= startDateIso && a.dateIso <= endDateIso
  ).length;

  return computeAcclimatizationReport({
    source: "sample",
    athleteName: null,
    endDateIso,
    windowDays: WINDOW_DAYS,
    totalOutdoorSessions: visibleCount,
    weatherActivities: acts,
    fitnessActivities: fitnessActs,
  });
}
