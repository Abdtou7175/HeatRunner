import type {
  DisciplineMode,
  FitnessActivityPoint,
  FitnessDayPoint,
  HeatAcclimatizationReport,
  SimulateResponse,
} from "../types/telemetry";
import { computeHeatPaceAnalysis } from "./heatInsights";

export type RaceDistanceKey = "5k" | "10k" | "21k" | "42k";

export interface RacePredictionItem {
  key: RaceDistanceKey;
  label: string;
  shortLabel: string;
  distanceLabel: string;
  distanceM: number;
  predictedSec: number;
  beforeSec: number;
  /** Negative = faster after today's run; Positive = slower */
  deltaSec: number;
  formattedTime: string;
  formattedBeforeTime: string;
  pacePerKmLabel: string;
  deltaLabel: string;
}

export interface RacePredictionsReport {
  isDemo: boolean;
  source: "strava" | "sample" | "session";
  effectiveVdot: number;
  avgWeeklyKm: number;
  longestRunKm: number;
  runCount2y: number;
  items: RacePredictionItem[];
  /** Headline summarizing how today's run affected predicted race times */
  impactHeadline: string;
  /** Short plain-English detail for Wrapped */
  impactDetail: string;
  /** True when at least one race distance improved meaningfully (<= -2s) */
  improved: boolean;
  /** True when any distance shifted meaningfully (|delta| >= 2s) */
  hasNotableChange: boolean;
  /** Primary highlighted shift (e.g., 10K or Marathon delta) */
  headlineDeltaSec: number;
}

const RACE_DISTANCES: ReadonlyArray<{
  key: RaceDistanceKey;
  label: string;
  shortLabel: string;
  distanceLabel: string;
  distanceM: number;
}> = [
  { key: "5k", label: "5K", shortLabel: "5K", distanceLabel: "5.0 km", distanceM: 5000 },
  { key: "10k", label: "10K", shortLabel: "10K", distanceLabel: "10.0 km", distanceM: 10000 },
  { key: "21k", label: "Half Marathon", shortLabel: "21.1K", distanceLabel: "21.1 km", distanceM: 21097.5 },
  { key: "42k", label: "Marathon", shortLabel: "42.2K", distanceLabel: "42.2 km", distanceM: 42195 },
];

/**
 * Exact Daniels & Gilbert (1979) sustainable fraction of VO2 max for duration t (minutes).
 * Matches src/server/fitnessModel.ts.
 */
function danielsRaceFraction(durationMin: number): number {
  const t = Math.max(4, Math.min(360, durationMin));
  return 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t);
}

/**
 * Exact Daniels & Gilbert (1979) oxygen cost of running at velocity v (m/min).
 * Matches src/server/fitnessModel.ts.
 */
function danielsVo2Cost(vMPerMin: number): number {
  return -4.6 + 0.182258 * vMPerMin + 0.000104 * vMPerMin * vMPerMin;
}

/**
 * Solves Daniels & Gilbert (1979) for race finish time (seconds) given effective VDOT and distance (m).
 */
function solveDanielsTimeSec(vdot: number, distanceM: number): number {
  const clampedVdot = Math.max(24, Math.min(85, vdot));
  // Bisection bounds in minutes: faster than ~2:25/km (~414 m/min) to slower than ~14:00/km (~71 m/min)
  let lo = distanceM / 430;
  let hi = distanceM / 65;

  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) * 0.5;
    const v = distanceM / mid;
    const demand = danielsVo2Cost(v);
    const supply = clampedVdot * danielsRaceFraction(mid);
    if (demand > supply) {
      // Too fast (oxygen demand exceeds sustainable supply) -> need longer duration
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return Math.round(((lo + hi) * 0.5) * 60);
}

/**
 * Heat-adjusted cool flat running speed from WBGT + elevation gain.
 */
function computeCoolFlatSpeedMs(
  speedMs: number,
  wbgtC: number | null | undefined,
  eleGainM: number | null | undefined,
  distanceKm: number
): number {
  const baseSpeed = Math.max(1.2, speedMs);
  // Heat adjustment above 14C WBGT (~0.42% slower per degree C, capped at 18%)
  const heatFactor =
    wbgtC != null && Number.isFinite(wbgtC) && wbgtC > 14
      ? Math.min(0.18, (wbgtC - 14) * 0.0042)
      : 0;
  // Gentle grade-adjusted boost for hilly courses (avg positive grade * ~2.6, capped at 8%)
  const avgUpGrade =
    eleGainM != null && Number.isFinite(eleGainM) && distanceKm > 0.5
      ? Math.max(0, eleGainM / (distanceKm * 1000))
      : 0;
  const gradeFactor = Math.min(0.08, avgUpGrade * 2.6);
  return baseSpeed * (1 + heatFactor + gradeFactor);
}

export function formatRaceTime(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatRacePacePerKm(totalSec: number, distanceM: number): string {
  const secPerKm = Math.round(totalSec / Math.max(0.5, distanceM / 1000));
  const m = Math.floor(secPerKm / 60);
  const s = secPerKm % 60;
  return `${m}:${String(s).padStart(2, "0")} /km`;
}

export function formatRaceDelta(deltaSec: number): string {
  const abs = Math.abs(Math.round(deltaSec));
  if (abs < 2) return "Steady";
  const sign = deltaSec < 0 ? "-" : "+";
  if (abs >= 60) {
    const m = Math.floor(abs / 60);
    const s = abs % 60;
    return s === 0 ? `${sign}${m}m` : `${sign}${m}m ${s}s`;
  }
  return `${sign}${abs}s`;
}

interface PredictionSnapshot {
  effectiveVdot: number;
  avgWeeklyKm: number;
  longestRunKm: number;
  runCount2y: number;
  timesSec: Record<RaceDistanceKey, number>;
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86400000));
}

interface RunningEffortSample {
  dateIso: string;
  distanceKm: number;
  durationMin: number;
  elevationGainM: number;
  avgSpeedMs: number;
  wbgtC: number | null;
  avgHr: number | null;
  workoutType: number | null;
  runVo2Est: number | null;
  vo2IsRace: boolean;
}

function evaluateSnapshot(params: {
  refDateIso: string;
  ctl: number;
  vo2CurveVal: number | null;
  runs: RunningEffortSample[];
  estHrMaxBpm: number;
}): PredictionSnapshot | null {
  const { refDateIso, ctl, vo2CurveVal, runs, estHrMaxBpm } = params;
  if (vo2CurveVal == null && runs.length === 0) return null;

  let km90d = 0;
  let km365d = 0;
  let longest180dKm = 0;
  let longest2yKm = 0;
  let longRuns16Plus180d = 0;
  let longRuns24Plus180d = 0;
  let longRuns28Plus2y = 0;

  // Track recency-weighted performance VDOT candidates
  const perfCandidates: Array<{ vdot: number; weight: number; isRace: boolean }> = [];

  for (const r of runs) {
    if (r.distanceKm < 1.2 || r.durationMin < 5) continue;
    const ageDays = daysBetweenIso(r.dateIso, refDateIso);
    if (ageDays > 730) continue;

    if (r.distanceKm > longest2yKm) longest2yKm = r.distanceKm;
    if (r.distanceKm >= 28) longRuns28Plus2y += 1;

    if (ageDays <= 365) {
      km365d += r.distanceKm;
    }
    if (ageDays <= 180) {
      if (r.distanceKm > longest180dKm) longest180dKm = r.distanceKm;
      if (r.distanceKm >= 16) longRuns16Plus180d += 1;
      if (r.distanceKm >= 24) longRuns24Plus180d += 1;
    }
    if (ageDays <= 90) {
      km90d += r.distanceKm;
    }

    // Implied race-equivalent VDOT from speed + heat + hills
    if (r.distanceKm >= 2.5 && r.durationMin >= 10) {
      const coolFlatSpeed = computeCoolFlatSpeedMs(
        r.avgSpeedMs,
        r.wbgtC,
        r.elevationGainM,
        r.distanceKm
      );
      const vMPerMin = coolFlatSpeed * 60;
      const vo2Cost = danielsVo2Cost(vMPerMin);
      const frac = danielsRaceFraction(r.durationMin);
      const paceFloorVdot = vo2Cost / Math.max(0.55, frac);

      // Estimate effort intensity from HR if present so easy runs aren't treated as all-out races
      let hrBoostedVdot = paceFloorVdot;
      const isRace = r.vo2IsRace || r.workoutType === 1;
      if (!isRace && r.avgHr != null && r.avgHr >= 105 && estHrMaxBpm >= 155) {
        const pctHrr = Math.max(
          0.55,
          Math.min(0.99, (r.avgHr - 55) / Math.max(70, estHrMaxBpm - 55))
        );
        // Submax runs at e.g. 78% HRR imply higher max aerobic speed than raw pace floor
        if (pctHrr >= 0.65 && pctHrr <= 0.94) {
          const hrAdjusted = vo2Cost / Math.max(0.62, Math.min(0.98, pctHrr * 1.03));
          // Cap submax extrapolation conservatively so easy-run HR noise can't inflate VDOT
          hrBoostedVdot = Math.min(paceFloorVdot * 1.18, hrAdjusted);
        }
      }

      const candidateVdot =
        r.runVo2Est != null && Number.isFinite(r.runVo2Est)
          ? Math.max(paceFloorVdot, r.runVo2Est * 0.6 + hrBoostedVdot * 0.4)
          : Math.max(paceFloorVdot, hrBoostedVdot);

      if (Number.isFinite(candidateVdot) && candidateVdot >= 24 && candidateVdot <= 84) {
        // Exponential recency weight (90-day half-life) + race/workout boost
        const recencyW = Math.exp((-Math.LN2 * ageDays) / 95);
        const typeW = isRace ? 2.4 : r.workoutType === 3 ? 1.5 : r.distanceKm >= 8 ? 1.15 : 0.85;
        perfCandidates.push({
          vdot: candidateVdot,
          weight: recencyW * typeW,
          isRace,
        });
      }
    }
  }

  // Compute top-tier recency-weighted performance VDOT (top 25% of weighted efforts)
  let perfVdot: number | null = null;
  let bestRecentRaceVdot: number | null = null;
  if (perfCandidates.length > 0) {
    const sorted = perfCandidates.slice().sort((a, b) => b.vdot - a.vdot);
    const totalW = sorted.reduce((s, c) => s + c.weight, 0);
    const targetW = Math.max(0.5, totalW * 0.25);
    let accW = 0;
    let accV = 0;
    for (const c of sorted) {
      const take = Math.min(c.weight, Math.max(0, targetW - accW));
      if (take <= 0) break;
      accW += take;
      accV += c.vdot * take;
    }
    if (accW > 0) perfVdot = accV / accW;

    const recentRaces = sorted.filter((c) => c.isRace && c.weight >= 0.35);
    if (recentRaces.length > 0) {
      bestRecentRaceVdot = recentRaces[0].vdot;
    }
  }

  // Blend VO2 envelope curve with 2Y performance VDOT
  let baseVdot: number;
  if (vo2CurveVal != null && perfVdot != null) {
    const clampedPerf = Math.max(vo2CurveVal - 4.5, Math.min(vo2CurveVal + 4.0, perfVdot));
    baseVdot = vo2CurveVal * 0.72 + clampedPerf * 0.28;
  } else if (vo2CurveVal != null) {
    baseVdot = vo2CurveVal;
  } else if (perfVdot != null) {
    baseVdot = perfVdot;
  } else {
    return null;
  }

  if (bestRecentRaceVdot != null && bestRecentRaceVdot > baseVdot) {
    baseVdot = Math.max(baseVdot, bestRecentRaceVdot * 0.985);
  }

  // Continuous aerobic-base economy refinement from Banister CTL (42-day chronic load)
  const ctlRefinement = Math.max(-1.4, Math.min(1.6, (ctl - 38) * 0.036));
  const effectiveVdot = Math.max(25, Math.min(84, baseVdot + ctlRefinement));

  // Endurance & durability profile from 2-year volume and long-run depth
  const weekly90d = km90d / (90 / 7);
  const weekly365d = km365d / (365 / 7);
  const blendedWeeklyKm = weekly90d * 0.68 + weekly365d * 0.32;
  const effectiveLongestKm = Math.max(longest180dKm, longest2yKm * 0.85);

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

  // Readiness indices [0..1] for each endurance demand
  const base5kReady = clamp01(blendedWeeklyKm / 20) * 0.5 + clamp01(ctl / 22) * 0.5;
  const base10kReady =
    clamp01(blendedWeeklyKm / 30) * 0.45 +
    clamp01(effectiveLongestKm / 10) * 0.25 +
    clamp01(ctl / 30) * 0.3;
  const baseHalfReady =
    clamp01(blendedWeeklyKm / 48) * 0.42 +
    clamp01(effectiveLongestKm / 18) * 0.28 +
    clamp01(longRuns16Plus180d / 4) * 0.14 +
    clamp01(ctl / 42) * 0.16;
  const baseMaraReady =
    clamp01(blendedWeeklyKm / 72) * 0.4 +
    clamp01(effectiveLongestKm / 30) * 0.26 +
    clamp01((longRuns24Plus180d + longRuns28Plus2y * 0.5) / 4) * 0.18 +
    clamp01(ctl / 58) * 0.16;

  // Distance-specific fatigue multiplier applied on top of pure Daniels-Gilbert curve
  const fatigueMult: Record<RaceDistanceKey, number> = {
    "5k": 1.0 + (1 - base5kReady) * 0.016,
    "10k": 1.0 + (1 - base10kReady) * 0.032,
    "21k": 1.005 + (1 - baseHalfReady) * 0.072,
    "42k": 1.012 + (1 - baseMaraReady) * 0.135,
  };

  const timesSec: Record<RaceDistanceKey, number> = {
    "5k": Math.round(solveDanielsTimeSec(effectiveVdot, 5000) * fatigueMult["5k"]),
    "10k": Math.round(solveDanielsTimeSec(effectiveVdot, 10000) * fatigueMult["10k"]),
    "21k": Math.round(solveDanielsTimeSec(effectiveVdot, 21097.5) * fatigueMult["21k"]),
    "42k": Math.round(solveDanielsTimeSec(effectiveVdot, 42195) * fatigueMult["42k"]),
  };

  return {
    effectiveVdot: Number(effectiveVdot.toFixed(1)),
    avgWeeklyKm: Number(blendedWeeklyKm.toFixed(1)),
    longestRunKm: Number(Math.max(longest180dKm, longest2yKm).toFixed(1)),
    runCount2y: runs.length,
    timesSec,
  };
}

function collectTimelineRunsUpTo(
  timeline: FitnessDayPoint[],
  endIdx: number
): RunningEffortSample[] {
  const out: RunningEffortSample[] = [];
  const limit = Math.min(timeline.length - 1, endIdx);
  for (let i = 0; i <= limit; i++) {
    const day = timeline[i];
    for (const a of day.activities) {
      if (a.sport !== "running") continue;
      const avgSpeedMs =
        a.avgSpeedMs && a.avgSpeedMs > 0.5
          ? a.avgSpeedMs
          : (a.distanceKm * 1000) / Math.max(60, a.durationMin * 60);
      out.push({
        dateIso: a.dateIso,
        distanceKm: a.distanceKm,
        durationMin: a.durationMin,
        elevationGainM: a.elevationGainM ?? 0,
        avgSpeedMs,
        wbgtC: a.wbgtC,
        avgHr: a.avgHr,
        workoutType: a.workoutType ?? null,
        runVo2Est: a.runVo2Est ?? null,
        vo2IsRace: Boolean(a.vo2IsRace),
      });
    }
  }
  return out;
}

function latestVo2AtOrBefore(timeline: FitnessDayPoint[], endIdx: number): number | null {
  const limit = Math.min(timeline.length - 1, endIdx);
  for (let i = limit; i >= 0; i--) {
    const v = timeline[i].vo2Max;
    if (v != null && Number.isFinite(v)) return v;
  }
  return null;
}

function findMatchedActivityIndex(
  timeline: FitnessDayPoint[],
  activeStravaActivityId?: string | null,
  dateIso?: string | null
): { matchIdx: number; matchedAct: FitnessActivityPoint | null } {
  if (activeStravaActivityId) {
    for (let i = timeline.length - 1; i >= 0; i--) {
      const hit = timeline[i].activities.find(
        (a) => String(a.id) === String(activeStravaActivityId)
      );
      if (hit) return { matchIdx: i, matchedAct: hit };
    }
  }
  if (dateIso) {
    for (let i = timeline.length - 1; i >= 0; i--) {
      if (timeline[i].dateIso === dateIso && timeline[i].activities.length > 0) {
        const runningAct =
          timeline[i].activities.find((a) => a.sport === "running") ?? timeline[i].activities[0];
        return { matchIdx: i, matchedAct: runningAct };
      }
    }
  }
  return { matchIdx: -1, matchedAct: null };
}

export interface ComputeRacePredictionsParams {
  acclimReport: HeatAcclimatizationReport | null;
  mode?: DisciplineMode;
  /** Optional active run context to compute before-vs-after impact for Wrapped or newly loaded GPX */
  activeRun?: {
    simData: SimulateResponse | null;
    distanceM: number;
    durationSec: number;
    avgHr: number | null;
    dateIso: string;
    targetSpeedMs: number;
    activeStravaActivityId?: string | null;
  } | null;
  /**
   * "dashboard" evaluates current predictions using the full 2Y timeline up to today.
   * "wrapped" evaluates before vs. after specifically around the active run being replayed.
   */
  scope?: "dashboard" | "wrapped";
}

/**
 * Single source of truth for 5K, 10K, Half Marathon, and Marathon predictions
 * shared by both the Dashboard section and the Run Wrapped slide.
 */
export function computeRacePredictions(
  params: ComputeRacePredictionsParams
): RacePredictionsReport | null {
  const { acclimReport, mode = "running", activeRun = null, scope = "dashboard" } = params;
  if (mode !== "running") return null;

  const fit = acclimReport?.fitness;
  const tl = fit?.timeline ?? [];
  const estHrMaxBpm = fit?.model?.estHrMaxBpm || 190;
  const isDemo = acclimReport?.source !== "strava";

  // Build synthetic sample for the active run if provided
  let activeRunSample: RunningEffortSample | null = null;
  let activeRunSessionLoad = 0;
  if (activeRun?.simData && activeRun.distanceM >= 1200 && activeRun.durationSec >= 300) {
    const sum = activeRun.simData.summary;
    const effectiveSpeed = sum.mean_speed_ms || activeRun.targetSpeedMs;
    const paceAnalysis = computeHeatPaceAnalysis(sum, effectiveSpeed, "running");
    const durMin = activeRun.durationSec / 60;
    const distKm = activeRun.distanceM / 1000;

    // Estimate session VO2 from cool-equivalent pace + HR
    const vCoolMPerMin = paceAnalysis.coolEquivalentSpeedMs * 60;
    const vo2Cost = danielsVo2Cost(vCoolMPerMin);
    const paceFloor = vo2Cost / danielsRaceFraction(durMin);
    let estVo2 = paceFloor;
    if (activeRun.avgHr != null && activeRun.avgHr >= 105) {
      const hrr = Math.max(0.58, Math.min(0.98, (activeRun.avgHr - 55) / Math.max(70, estHrMaxBpm - 55)));
      estVo2 = Math.min(paceFloor * 1.16, Math.max(paceFloor, vo2Cost / Math.max(0.62, hrr * 1.03)));
    }

    const intensity =
      activeRun.avgHr != null && activeRun.avgHr > 90
        ? Math.max(0.45, Math.min(1.05, (activeRun.avgHr - 55) / Math.max(60, estHrMaxBpm - 55)))
        : 0.72;
    activeRunSessionLoad = Math.max(
      12,
      Math.min(240, durMin * intensity * (0.9 + Math.min(0.6, intensity * 0.65)))
    );

    activeRunSample = {
      dateIso: activeRun.dateIso,
      distanceKm: distKm,
      durationMin: durMin,
      elevationGainM: Math.max(0, sum.ele_gain_m || 0),
      avgSpeedMs: effectiveSpeed,
      wbgtC: sum.mean_wbgt_c,
      avgHr: activeRun.avgHr,
      workoutType: null,
      runVo2Est: Number.isFinite(estVo2) ? Number(estVo2.toFixed(1)) : null,
      vo2IsRace: false,
    };
  }

  let afterSnap: PredictionSnapshot | null = null;
  let beforeSnap: PredictionSnapshot | null = null;

  if (tl.length >= 2) {
    const { matchIdx } = findMatchedActivityIndex(
      tl,
      activeRun?.activeStravaActivityId ?? null,
      activeRun?.dateIso ?? null
    );

    if (scope === "dashboard") {
      // Dashboard always reflects current 2Y timeline state up to the latest day
      const lastIdx = tl.length - 1;
      const latestDay = tl[lastIdx];
      const runsAll = collectTimelineRunsUpTo(tl, lastIdx);

      // If user loaded a brand-new GPX/demo route not present in timeline, project it on top so Dashboard & Wrapped never drift
      if (matchIdx === -1 && activeRunSample && !activeRun?.activeStravaActivityId && isDemo) {
        const prevIdx = Math.max(0, lastIdx - 1);
        beforeSnap = evaluateSnapshot({
          refDateIso: latestDay.dateIso,
          ctl: latestDay.ctl,
          vo2CurveVal: latestVo2AtOrBefore(tl, lastIdx),
          runs: runsAll,
          estHrMaxBpm,
        });
        const kCtl = 1 / Math.max(1, fit?.model?.ctlTauDays || 42);
        const projectedCtl = latestDay.ctl + (activeRunSessionLoad - latestDay.ctl) * kCtl;
        const baseVo2 = latestVo2AtOrBefore(tl, lastIdx);
        const projectedVo2 =
          baseVo2 != null && activeRunSample.runVo2Est != null
            ? baseVo2 + Math.max(-0.4, Math.min(0.6, (activeRunSample.runVo2Est - baseVo2) * 0.14))
            : baseVo2;
        afterSnap = evaluateSnapshot({
          refDateIso: activeRunSample.dateIso >= latestDay.dateIso ? activeRunSample.dateIso : latestDay.dateIso,
          ctl: projectedCtl,
          vo2CurveVal: projectedVo2,
          runs: [...runsAll, activeRunSample],
          estHrMaxBpm,
        });
        // Keep previous snapshot for consistency
        if (!beforeSnap) {
          beforeSnap = evaluateSnapshot({
            refDateIso: tl[prevIdx].dateIso,
            ctl: tl[prevIdx].ctl,
            vo2CurveVal: latestVo2AtOrBefore(tl, prevIdx),
            runs: collectTimelineRunsUpTo(tl, prevIdx),
            estHrMaxBpm,
          });
        }
      } else {
        const prevIdx = Math.max(0, lastIdx - 1);
        afterSnap = evaluateSnapshot({
          refDateIso: latestDay.dateIso,
          ctl: latestDay.ctl,
          vo2CurveVal: latestVo2AtOrBefore(tl, lastIdx),
          runs: runsAll,
          estHrMaxBpm,
        });
        beforeSnap = evaluateSnapshot({
          refDateIso: tl[prevIdx].dateIso,
          ctl: tl[prevIdx].ctl,
          vo2CurveVal: latestVo2AtOrBefore(tl, prevIdx),
          runs: collectTimelineRunsUpTo(tl, prevIdx),
          estHrMaxBpm,
        });
      }
    } else {
      // Wrapped scope: measure exact before vs. after of the active run
      if (matchIdx >= 1) {
        const curDay = tl[matchIdx];
        const prevDay = tl[matchIdx - 1];
        afterSnap = evaluateSnapshot({
          refDateIso: curDay.dateIso,
          ctl: curDay.ctl,
          vo2CurveVal: latestVo2AtOrBefore(tl, matchIdx),
          runs: collectTimelineRunsUpTo(tl, matchIdx),
          estHrMaxBpm,
        });
        beforeSnap = evaluateSnapshot({
          refDateIso: prevDay.dateIso,
          ctl: prevDay.ctl,
          vo2CurveVal: latestVo2AtOrBefore(tl, matchIdx - 1),
          runs: collectTimelineRunsUpTo(tl, matchIdx - 1),
          estHrMaxBpm,
        });
      } else {
        // Active run is not yet in timeline (uploaded GPX or demo route) -> project onto latest timeline
        const lastIdx = tl.length - 1;
        const latestDay = tl[lastIdx];
        const runsBefore = collectTimelineRunsUpTo(tl, lastIdx);
        beforeSnap = evaluateSnapshot({
          refDateIso: latestDay.dateIso,
          ctl: latestDay.ctl,
          vo2CurveVal: latestVo2AtOrBefore(tl, lastIdx),
          runs: runsBefore,
          estHrMaxBpm,
        });
        if (activeRunSample) {
          const kCtl = 1 / Math.max(1, fit?.model?.ctlTauDays || 42);
          const projectedCtl = latestDay.ctl + (activeRunSessionLoad - latestDay.ctl) * kCtl;
          const baseVo2 = latestVo2AtOrBefore(tl, lastIdx);
          const projectedVo2 =
            baseVo2 != null && activeRunSample.runVo2Est != null
              ? baseVo2 + Math.max(-0.4, Math.min(0.6, (activeRunSample.runVo2Est - baseVo2) * 0.14))
              : baseVo2;
          afterSnap = evaluateSnapshot({
            refDateIso:
              activeRunSample.dateIso >= latestDay.dateIso
                ? activeRunSample.dateIso
                : latestDay.dateIso,
            ctl: projectedCtl,
            vo2CurveVal: projectedVo2,
            runs: [...runsBefore, activeRunSample],
            estHrMaxBpm,
          });
        } else {
          afterSnap = beforeSnap;
        }
      }
    }
  } else if (activeRunSample) {
    // Fallback if no 2Y timeline has loaded yet: single-session estimate
    afterSnap = evaluateSnapshot({
      refDateIso: activeRunSample.dateIso,
      ctl: 32,
      vo2CurveVal: activeRunSample.runVo2Est,
      runs: [activeRunSample],
      estHrMaxBpm,
    });
    beforeSnap = afterSnap;
  }

  if (!afterSnap) return null;
  const resolvedBefore = beforeSnap ?? afterSnap;

  const items: RacePredictionItem[] = RACE_DISTANCES.map((d) => {
    const predictedSec = afterSnap!.timesSec[d.key];
    const beforeSec = resolvedBefore.timesSec[d.key];
    const deltaSec = predictedSec - beforeSec;
    return {
      key: d.key,
      label: d.label,
      shortLabel: d.shortLabel,
      distanceLabel: d.distanceLabel,
      distanceM: d.distanceM,
      predictedSec,
      beforeSec,
      deltaSec,
      formattedTime: formatRaceTime(predictedSec),
      formattedBeforeTime: formatRaceTime(beforeSec),
      pacePerKmLabel: formatRacePacePerKm(predictedSec, d.distanceM),
      deltaLabel: formatRaceDelta(deltaSec),
    };
  });

  const item10k = items.find((i) => i.key === "10k")!;
  const itemMara = items.find((i) => i.key === "42k")!;
  const bestImprovement = items.reduce((best, cur) =>
    cur.deltaSec < best.deltaSec ? cur : best
  );
  const biggestShift = items.reduce((best, cur) =>
    Math.abs(cur.deltaSec) > Math.abs(best.deltaSec) ? cur : best
  );

  const improved = bestImprovement.deltaSec <= -2;
  const hasNotableChange = Math.abs(biggestShift.deltaSec) >= 2;

  let impactHeadline: string;
  let impactDetail: string;

  if (itemMara.deltaSec <= -15 && item10k.deltaSec <= -3) {
    impactHeadline = `${formatRaceDelta(itemMara.deltaSec)} off your marathon`;
    impactDetail = "This run pushed your predicted race times faster across every distance.";
  } else if (bestImprovement.deltaSec <= -2) {
    impactHeadline = `${formatRaceDelta(bestImprovement.deltaSec)} off your ${bestImprovement.label}`;
    impactDetail = "Today's effort nudged your race predictions in the right direction.";
  } else if (biggestShift.deltaSec >= 4) {
    impactHeadline = "Holding your range";
    impactDetail = "Lighter load today. Your race projections stayed close to baseline.";
  } else {
    impactHeadline = "Locked in";
    impactDetail = "Today's run reinforced your current race projections across all four distances.";
  }

  return {
    isDemo,
    source: acclimReport?.source ?? "session",
    effectiveVdot: afterSnap.effectiveVdot,
    avgWeeklyKm: afterSnap.avgWeeklyKm,
    longestRunKm: afterSnap.longestRunKm,
    runCount2y: afterSnap.runCount2y,
    items,
    impactHeadline,
    impactDetail,
    improved,
    hasNotableChange,
    headlineDeltaSec: bestImprovement.deltaSec <= -2 ? bestImprovement.deltaSec : item10k.deltaSec,
  };
}
