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

        const parsedHour =
          act.startDateLocal && act.startDateLocal.length >= 13
            ? Number(act.startDateLocal.slice(11, 13))
            : NaN;
        fitnessActivities.push({
          id: act.id,
          name: act.name,
          sport,
          dateIso,
          distanceKm: act.distanceKm,
          durationMin: act.movingTimeS / 60,
          elapsedTimeS: act.elapsedTimeS ?? undefined,
          elevationGainM: act.elevationGainM,
          avgSpeedMs: act.avgSpeedMs,
          avgHr: act.avgHr,
          maxHr: act.maxHr,
          avgCadence: act.avgCadence,
          workoutType: act.workoutType,
          startLat: act.startLat ?? null,
          startLon: act.startLon ?? null,
          startHour: Number.isFinite(parsedHour) ? parsedHour : null,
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

  const acts: AcclimatizationActivityPoint[] = [];
  const fitnessActs: FitnessInputActivity[] = [];

  for (let offset = 0; offset < totalDays; offset++) {
    const dateIso = addDaysIso(warmupStartIso, offset);
    const daysFromEnd = totalDays - 1 - offset;
    const dayOfWeek = offset % 7; // 0=Mon, 1=Tue, 2=Wed, 3=Thu, 4=Fri, 5=Sat, 6=Sun

    // Macro-periodized 2-year training blocks so fitness & VO2 max show realistic
    // builds, tapers, races, recovery weeks, detraining dips, and a grounded current phase
    // (NOT permanently glued flat at 100% peak).
    let volumeScale = 1.0;
    let aerobicGain = 0; // progressive running efficiency shift (m/s at equal HR)
    let isExtraEasyDay = false; // Tue/Thu bonus days during peak build weeks
    let forcedWorkout:
      | null
      | {
          name: string;
          distanceKm: number;
          speedMs: number;
          avgHr: number;
          maxHr: number;
          elevM: number;
          cadence: number;
          workoutType: number;
          pauseFactor?: number;
        } = null;

    if (daysFromEnd >= 640) {
      // Year 1 base building
      volumeScale = 0.72 + ((totalDays - daysFromEnd) / 220) * 0.14;
      aerobicGain = -0.14 + ((totalDays - daysFromEnd) / 220) * 0.06;
    } else if (daysFromEnd >= 530) {
      // Year 1 Spring Half-Marathon build
      const prog = (640 - daysFromEnd) / 110;
      volumeScale = 0.88 + prog * 0.24;
      aerobicGain = -0.06 + prog * 0.14;
      isExtraEasyDay = dayOfWeek === 3 && prog > 0.35;
    } else if (daysFromEnd >= 518) {
      // Year 1 taper -> Spring Half Marathon
      volumeScale = 0.62;
      aerobicGain = 0.08;
      if (daysFromEnd === 518) {
        forcedWorkout = {
          name: "Spring Half Marathon",
          distanceKm: 21.1,
          speedMs: 3.74,
          avgHr: 171,
          maxHr: 188,
          elevM: 120,
          cadence: 182,
          workoutType: 1,
          pauseFactor: 1.01,
        };
      }
    } else if (daysFromEnd >= 506) {
      // Post-race recovery week
      volumeScale = 0.55;
      aerobicGain = 0.04;
    } else if (daysFromEnd >= 390) {
      // Year 1 Summer heat training block
      volumeScale = 0.86 + Math.sin(offset / 28) * 0.1;
      aerobicGain = 0.04 + ((506 - daysFromEnd) / 120) * 0.06;
      isExtraEasyDay = dayOfWeek === 3 && offset % 14 < 7;
    } else if (daysFromEnd >= 377) {
      // Year 1 autumn ankle rest / off-season break (13 days off -> visible detraining dip)
      continue;
    } else if (daysFromEnd >= 352) {
      // Careful return to running
      const prog = (377 - daysFromEnd) / 25;
      volumeScale = 0.5 + prog * 0.28;
      aerobicGain = -0.08 + prog * 0.06;
    } else if (daysFromEnd >= 255) {
      // Year 2 winter base rebuild
      const prog = (352 - daysFromEnd) / 97;
      volumeScale = 0.78 + prog * 0.2;
      aerobicGain = -0.02 + prog * 0.12;
      isExtraEasyDay = dayOfWeek === 3 && prog > 0.5;
    } else if (daysFromEnd >= 165) {
      // Year 2 spring peak build (10K PR cycle)
      const prog = (255 - daysFromEnd) / 90;
      volumeScale = 0.98 + prog * 0.22;
      aerobicGain = 0.1 + prog * 0.1;
      isExtraEasyDay = dayOfWeek === 3;
      if (daysFromEnd === 170) {
        forcedWorkout = {
          name: "Spring 10K Race",
          distanceKm: 10.0,
          speedMs: 4.18,
          avgHr: 176,
          maxHr: 192,
          elevM: 42,
          cadence: 186,
          workoutType: 1,
          pauseFactor: 1.0,
        };
      }
    } else if (daysFromEnd >= 130) {
      // Solid summer endurance phase
      volumeScale = 0.94 + Math.sin(offset / 21) * 0.08;
      aerobicGain = 0.16;
    } else if (daysFromEnd >= 117) {
      // Mid-summer 12-day cool mountain trip (rapid plasma decay + VO2 dip)
      if (daysFromEnd !== 123) continue;
      forcedWorkout = {
        name: "Mountain Shakeout 6K",
        distanceKm: 6.2,
        speedMs: 3.15,
        avgHr: 141,
        maxHr: 158,
        elevM: 180,
        cadence: 168,
        workoutType: 0,
        pauseFactor: 1.08,
      };
    } else if (daysFromEnd >= 56) {
      // Year 2 autumn peak marathon/HM block (hits true all-time peak!)
      const prog = (117 - daysFromEnd) / 61;
      volumeScale = 0.88 + prog * 0.36;
      aerobicGain = 0.08 + prog * 0.18;
      isExtraEasyDay = dayOfWeek === 1 || (dayOfWeek === 3 && prog > 0.35);
    } else if (daysFromEnd >= 45) {
      // Autumn race taper
      volumeScale = 0.65;
      aerobicGain = 0.25;
      if (daysFromEnd === 45) {
        forcedWorkout = {
          name: "Autumn Half Marathon",
          distanceKm: 21.1,
          speedMs: 3.96,
          avgHr: 173,
          maxHr: 191,
          elevM: 95,
          cadence: 184,
          workoutType: 1,
          pauseFactor: 1.01,
        };
      }
    } else if (daysFromEnd >= 32) {
      // Post-race recovery fortnight (clear drop off peak!)
      volumeScale = 0.56;
      aerobicGain = 0.18;
    } else if (daysFromEnd >= 12) {
      // Current grounded winter rebuild (~76-84% of peak CTL, NOT stuck flat at peak)
      const prog = (32 - daysFromEnd) / 20;
      volumeScale = 0.78 + prog * 0.12;
      aerobicGain = 0.14 + prog * 0.04;
      isExtraEasyDay = dayOfWeek === 3 && daysFromEnd <= 16;
    } else {
      // Steady easy taper week right before today's big 10K so today's fitness breakout climbs above the past week
      volumeScale = 0.64;
      aerobicGain = 0.18;
      isExtraEasyDay = false;
    }

    // Periodic recovery down-week every 4th week
    const weekIdx = Math.floor(offset / 7);
    if (!forcedWorkout && weekIdx % 4 === 3 && daysFromEnd > 32) {
      volumeScale *= 0.78;
    }

    // Seed 6 realistic repeat runs on the demo Muscat loop (23.6184, 58.2590, ~10.0 km)
    const sampleMuscatRepeats: Record<
      number,
      { name: string; distanceKm: number; speedMs: number; avgHr: number; maxHr: number; startHour: number; wbgtC: number; airTempC: number }
    > = {
      155: { name: "Airport Loop 10K", distanceKm: 10.0, speedMs: 2.90, avgHr: 171, maxHr: 190, startHour: 17, wbgtC: 30.8, airTempC: 36.2 },
      121: { name: "Airport Loop 10K", distanceKm: 9.9, speedMs: 2.98, avgHr: 168, maxHr: 187, startHour: 6, wbgtC: 25.4, airTempC: 29.8 },
      94:  { name: "Airport Loop 10K", distanceKm: 10.1, speedMs: 2.94, avgHr: 173, maxHr: 192, startHour: 17, wbgtC: 31.4, airTempC: 35.9 },
      67:  { name: "Airport Loop 10K", distanceKm: 10.0, speedMs: 3.06, avgHr: 166, maxHr: 185, startHour: 5, wbgtC: 23.1, airTempC: 27.4 },
      39:  { name: "Airport Loop 10K", distanceKm: 10.0, speedMs: 3.09, avgHr: 165, maxHr: 184, startHour: 18, wbgtC: 26.8, airTempC: 31.2 },
      12:  { name: "Airport Loop 10K", distanceKm: 10.0, speedMs: 3.12, avgHr: 162, maxHr: 182, startHour: 6, wbgtC: 22.4, airTempC: 26.5 },
    };
    const muscatRepeat = sampleMuscatRepeats[daysFromEnd];

    const isCoreRunDay = dayOfWeek === 0 || dayOfWeek === 2 || dayOfWeek === 4 || dayOfWeek === 6;
    if (!forcedWorkout && !muscatRepeat && !isCoreRunDay && !isExtraEasyDay) continue;

    // Derive true calendar day-of-year so northern-hemisphere summer peaks occur in Jun-Sep
    const month = Number(dateIso.slice(5, 7));
    const day = Number(dateIso.slice(8, 10));
    const dayOfYear = (month - 1) * 30.4375 + day;
    const seasonCos = Math.cos(((dayOfYear - 208) / 365.25) * 2 * Math.PI);
    const jitter = Math.sin(offset * 1.37) * 1.8 + Math.cos(offset * 0.43) * 1.1;

    let wbgtC = 18.4 + seasonCos * 9.2 + jitter;
    if (daysFromEnd >= 115 && daysFromEnd <= 130) {
      wbgtC -= 9.2;
    } else if (daysFromEnd >= 60 && daysFromEnd <= 84) {
      wbgtC += 3.1;
    } else if (daysFromEnd >= 475 && daysFromEnd <= 502) {
      wbgtC += 2.6;
    } else if (daysFromEnd >= 8 && daysFromEnd <= 22 && (offset % 14 === 0 || offset % 14 === 6)) {
      wbgtC = Math.max(wbgtC, 22.8);
    }

    wbgtC = Number(Math.max(6.5, Math.min(31.8, wbgtC)).toFixed(1));
    const airTempC = Number(
      Math.max(7.5, Math.min(37.5, wbgtC + 2.8 + Math.max(0, seasonCos) * 2.2)).toFixed(1)
    );
    // Thermal cardiac drift applied to simulated HR so our heat-adjustment engine proves realistic
    const heatHrPenalty = wbgtC >= 20 ? Math.min(8.5, (wbgtC - 20) * 0.6) : 0;

    let name: string;
    let distanceKm: number;
    let speedMs: number;
    let avgHr: number;
    let maxHr: number;
    let elevationGainM: number;
    let avgCadence: number;
    let workoutType: number;
    let pauseFactor = 1.03;

    let startLat = 23.588 + ((offset % 5) - 2) * 0.015;
    let startLon = 58.382 + ((offset % 7) - 3) * 0.014;
    let startHour = dayOfWeek === 6 ? 6 : dayOfWeek === 2 ? 17 : offset % 3 === 0 ? 6 : 18;
    let effectiveAirTempC = airTempC;

    if (muscatRepeat) {
      name = muscatRepeat.name;
      distanceKm = muscatRepeat.distanceKm;
      speedMs = muscatRepeat.speedMs;
      avgHr = muscatRepeat.avgHr;
      maxHr = muscatRepeat.maxHr;
      elevationGainM = 17;
      avgCadence = 164;
      workoutType = 0;
      pauseFactor = 1.02;
      startLat = 23.6184;
      startLon = 58.2590;
      startHour = muscatRepeat.startHour;
      wbgtC = muscatRepeat.wbgtC;
      effectiveAirTempC = muscatRepeat.airTempC;
    } else if (forcedWorkout) {
      name = forcedWorkout.name;
      distanceKm = forcedWorkout.distanceKm;
      speedMs = forcedWorkout.speedMs;
      avgHr = Math.round(forcedWorkout.avgHr + heatHrPenalty * 0.5);
      maxHr = forcedWorkout.maxHr;
      elevationGainM = forcedWorkout.elevM;
      avgCadence = forcedWorkout.cadence;
      workoutType = forcedWorkout.workoutType;
      pauseFactor = forcedWorkout.pauseFactor ?? 1.02;
    } else if (dayOfWeek === 6) {
      // Weekend Long Run — label strictly matches rounded km distance
      const rawLongKm = (14.5 + (weekIdx % 3) * 2.2) * Math.min(1.18, Math.max(0.62, volumeScale));
      distanceKm = Number(Math.max(10.0, Math.min(22.4, rawLongKm)).toFixed(1));
      const labelKm = Math.round(distanceKm);
      const isTrail = weekIdx % 5 === 2;
      name = isTrail ? `River Trail ${labelKm}K` : `Long Aerobic ${labelKm}K`;
      speedMs = (isTrail ? 3.18 : 3.38) + aerobicGain + Math.sin(offset * 0.7) * 0.05;
      avgHr = Math.round(153 + (isTrail ? 4 : 0) + (offset % 4) + heatHrPenalty);
      maxHr = Math.min(193, avgHr + 15 + (offset % 4));
      elevationGainM = isTrail ? Math.round(distanceKm * 21) : Math.round(distanceKm * 6.5);
      avgCadence = isTrail ? 170 : 174;
      workoutType = 2; // Strava long run
      pauseFactor = isTrail ? 1.07 : 1.04;
    } else if (dayOfWeek === 2) {
      // Mid-week Quality Session (Tempo / Threshold)
      const isThreshold = weekIdx % 2 === 0;
      distanceKm = isThreshold
        ? Number((9.6 + (weekIdx % 3) * 0.9).toFixed(1))
        : Number((10.8 + (weekIdx % 2) * 1.1).toFixed(1));
      const labelKm = Math.round(distanceKm);
      name = isThreshold ? `Steady Tempo ${labelKm}K` : `Threshold ${labelKm}K`;
      speedMs = (isThreshold ? 3.94 : 4.06) + aerobicGain + Math.cos(offset * 0.9) * 0.05;
      avgHr = Math.round((isThreshold ? 168 : 172) + (offset % 3) + heatHrPenalty);
      maxHr = Math.min(194, avgHr + 13 + (offset % 3));
      elevationGainM = Math.round(distanceKm * 5.2);
      avgCadence = isThreshold ? 180 : 183;
      workoutType = 3; // Strava workout
      pauseFactor = 1.03;
    } else if (dayOfWeek === 0) {
      // Monday Aerobic Base Run
      distanceKm = Number(
        Math.max(7.2, Math.min(12.2, 9.6 * Math.min(1.18, Math.max(0.75, volumeScale)))).toFixed(1)
      );
      const labelKm = Math.round(distanceKm);
      name = `Morning Base ${labelKm}K`;
      speedMs = 3.42 + aerobicGain * 0.8 + Math.sin(offset * 1.1) * 0.05;
      avgHr = Math.round(151 + (offset % 4) + heatHrPenalty);
      maxHr = Math.min(190, avgHr + 13 + (offset % 3));
      elevationGainM = Math.round(distanceKm * 6.0);
      avgCadence = 175;
      workoutType = 0;
      pauseFactor = 1.05;
    } else {
      // Easy Recovery (Fri / Tue / Thu bonus days)
      distanceKm = Number(
        Math.max(5.2, Math.min(8.6, 6.8 * Math.min(1.15, Math.max(0.75, volumeScale)))).toFixed(1)
      );
      const labelKm = Math.round(distanceKm);
      name = dayOfWeek === 4 ? `Easy Recovery ${labelKm}K` : `Shakeout Jog ${labelKm}K`;
      speedMs = 3.24 + aerobicGain * 0.65 + Math.cos(offset * 0.6) * 0.04;
      avgHr = Math.round(144 + (offset % 4) + heatHrPenalty);
      maxHr = Math.min(184, avgHr + 12 + (offset % 3));
      elevationGainM = Math.round(distanceKm * 4.5);
      avgCadence = 170;
      workoutType = 0;
      pauseFactor = 1.06;
    }

    const durationMin = Math.max(18, (distanceKm * 1000) / speedMs / 60);
    const elapsedTimeS = Math.round(durationMin * 60 * pauseFactor);

    const thermalDose = computeSessionThermalDose({
      wbgtC,
      airTempC: effectiveAirTempC,
      durationMin,
      sport: "running",
      avgSpeedMs: speedMs,
      avgHr,
    });

    acts.push({
      id: `sample-${offset}`,
      name,
      sport: "running",
      dateIso,
      distanceKm,
      durationMin,
      airTempC: effectiveAirTempC,
      wbgtC,
      thermalDose,
      band: classifyHeatBand(wbgtC),
      avgHr,
    });

    fitnessActs.push({
      id: `sample-${offset}`,
      name,
      sport: "running",
      dateIso,
      distanceKm,
      durationMin,
      elapsedTimeS,
      elevationGainM,
      avgSpeedMs: speedMs,
      avgHr,
      maxHr,
      avgCadence,
      workoutType,
      startLat,
      startLon,
      startHour,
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
