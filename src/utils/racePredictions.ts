import type {
  DisciplineMode,
  FitnessActivityPoint,
  FitnessDayPoint,
  HeatAcclimatizationReport,
  SimulateResponse,
} from "../types/telemetry";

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
  /** Date these predictions correspond to (today for dashboard, run date for wrapped) */
  asOfDateIso: string;
  /** True when evaluating a historical run older than 2 days before latest timeline day */
  isHistorical: boolean;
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
 * Conservative heat- and grade-adjusted cool flat speed.
 * Uses restrained caps so easy runs in warm or hilly weather are never inflated into phantom race paces.
 */
function computeCoolFlatSpeedMs(
  speedMs: number,
  wbgtC: number | null | undefined,
  eleGainM: number | null | undefined,
  distanceKm: number
): number {
  const baseSpeed = Math.max(1.2, speedMs);
  // Meaningful heat drag starts above ~16C WBGT (~0.28% per C, capped at 8.5%)
  const heatFactor =
    wbgtC != null && Number.isFinite(wbgtC) && wbgtC > 16
      ? Math.min(0.085, (wbgtC - 16) * 0.0028)
      : 0;
  // Conservative positive-grade adjustment (capped at 4.5%)
  const avgUpGrade =
    eleGainM != null && Number.isFinite(eleGainM) && distanceKm > 0.5
      ? Math.max(0, eleGainM / (distanceKm * 1000))
      : 0;
  const gradeFactor = Math.min(0.045, avgUpGrade * 1.8);
  return baseSpeed * (1 + heatFactor + gradeFactor);
}

/**
 * Maps a training run's relative intensity (%HRmax or workout tag) to a bounded
 * race-equivalent multiplier on top of raw pace-floor VDOT.
 * Never extrapolates wildly from low-HR easy jogs (capped at 1.13x per Daniels E-pace ratios).
 */
function computeEffortFactor(
  avgHr: number | null,
  estHrMaxBpm: number,
  workoutType: number | null,
  isRace: boolean
): { factor: number; weight: number } {
  if (isRace) {
    return { factor: 1.0, weight: 2.2 };
  }
  if (avgHr != null && Number.isFinite(avgHr) && avgHr >= 105 && estHrMaxBpm >= 155) {
    const pctMax = avgHr / estHrMaxBpm;
    if (pctMax >= 0.91) {
      return { factor: 1.015, weight: 1.6 };
    }
    if (pctMax >= 0.86) {
      // Threshold / tempo zone: 1.015 at 91% down to 1.055 at 86%
      const t = (0.91 - pctMax) / 0.05;
      return { factor: 1.015 + t * 0.04, weight: 1.4 };
    }
    if (pctMax >= 0.8) {
      // Steady aerobic / marathon pace zone: 1.055 at 86% down to 1.095 at 80%
      const t = (0.86 - pctMax) / 0.06;
      return { factor: 1.055 + t * 0.04, weight: 1.05 };
    }
    if (pctMax >= 0.73) {
      // Easy aerobic zone: 1.095 at 80% down to 1.13 at 73%
      const t = (0.8 - pctMax) / 0.07;
      return { factor: 1.095 + t * 0.035, weight: 0.72 };
    }
    // Very low HR (< 73% HRmax) can reflect recovery jogs or optical dropouts: keep low weight
    return { factor: 1.1, weight: 0.35 };
  }
  if (workoutType === 3) {
    return { factor: 1.04, weight: 0.9 };
  }
  return { factor: 1.065, weight: 0.75 };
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

/**
 * Computes a trimmed upper-band weighted mean (skips the extreme top fraction to reject
 * isolated GPS spikes, then averages the next band of weighted performances).
 */
function trimmedUpperWeightedMean(
  entries: Array<{ value: number; weight: number }>,
  skipTopFrac: number,
  takeBandFrac: number
): number | null {
  if (entries.length === 0) return null;
  const sorted = entries.slice().sort((a, b) => b.value - a.value);
  const totalW = sorted.reduce((s, e) => s + e.weight, 0);
  if (totalW <= 0) return null;

  // Only trim top extreme when we have enough samples to distinguish a GPS glitch from real fitness
  const skipW = entries.length >= 6 ? totalW * skipTopFrac : 0;
  const takeW = Math.max(0.4, totalW * takeBandFrac);

  let seenW = 0;
  let accW = 0;
  let accV = 0;

  for (const e of sorted) {
    const startW = seenW;
    const endW = seenW + e.weight;
    seenW = endW;

    const overlapStart = Math.max(startW, skipW);
    const overlapEnd = Math.min(endW, skipW + takeW);
    const take = Math.max(0, overlapEnd - overlapStart);
    if (take > 0) {
      accW += take;
      accV += e.value * take;
    }
    if (seenW >= skipW + takeW) break;
  }

  return accW > 0 ? accV / accW : sorted[0].value;
}

interface BackfillVolumeBaseline {
  weeklyKm: number;
  longestKm: number;
  longRuns16Count: number;
  longRuns24Count: number;
}

function evaluateSnapshot(params: {
  refDateIso: string;
  ctl: number;
  vo2CurveVal: number | null;
  runs: RunningEffortSample[];
  estHrMaxBpm: number;
  /** Number of days of history observed up to refDateIso (for accurate early-timeline scaling) */
  observedSpanDays?: number;
  /** Backwards-extrapolated baseline volume from earliest available window when observedSpanDays < 90 */
  backfillBaseline?: BackfillVolumeBaseline | null;
}): PredictionSnapshot | null {
  const {
    refDateIso,
    ctl,
    vo2CurveVal,
    runs,
    estHrMaxBpm,
    observedSpanDays = 365,
    backfillBaseline = null,
  } = params;
  if (vo2CurveVal == null && runs.length === 0) return null;

  let km90d = 0;
  let km365d = 0;
  let longest180dKm = 0;
  let longest2yKm = 0;
  let longRuns16Plus180d = 0;
  let longRuns24Plus180d = 0;
  let longRuns28Plus2y = 0;

  // Distance-weighted mean cool-flat training pace over last 90 days for Tanda (2011) marathon cross-check
  let tandaDistKm90d = 0;
  let tandaTimeSec90d = 0;
  let tandaRuns90d = 0;

  const paceImpliedCandidates: Array<{ value: number; weight: number }> = [];
  const paceFloorCandidates: Array<{ value: number; weight: number }> = [];
  let bestRecentRaceVdot: number | null = null;
  let bestRecentRaceDecay = 1.0;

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

    // Proven speed evidence from runs in the last 365 days (excluding walks & GPS anomalies)
    if (
      ageDays <= 365 &&
      r.distanceKm >= 2.5 &&
      r.durationMin >= 10 &&
      r.avgSpeedMs >= 1.65 &&
      r.avgSpeedMs <= 6.2
    ) {
      const coolFlatSpeed = computeCoolFlatSpeedMs(
        r.avgSpeedMs,
        r.wbgtC,
        r.elevationGainM,
        r.distanceKm
      );

      if (ageDays <= 90 && coolFlatSpeed >= 1.85) {
        tandaDistKm90d += r.distanceKm;
        tandaTimeSec90d += (r.distanceKm * 1000) / coolFlatSpeed;
        tandaRuns90d += 1;
      }

      const vMPerMin = coolFlatSpeed * 60;
      const vo2Cost = danielsVo2Cost(vMPerMin);
      const frac = danielsRaceFraction(r.durationMin);
      const paceFloorVdot = vo2Cost / Math.max(0.55, frac);

      if (Number.isFinite(paceFloorVdot) && paceFloorVdot >= 22 && paceFloorVdot <= 82) {
        const isRace = r.vo2IsRace || r.workoutType === 1;
        const effort = computeEffortFactor(r.avgHr, estHrMaxBpm, r.workoutType, isRace);
        const paceImpliedVdot = Math.min(82, paceFloorVdot * effort.factor);

        // 95-day recency half-life + duration reliability weight
        const recencyW = Math.exp((-Math.LN2 * ageDays) / 95);
        const durW = Math.min(1.4, Math.max(0.65, r.durationMin / 32));
        const totalW = recencyW * effort.weight * durW;

        paceImpliedCandidates.push({ value: paceImpliedVdot, weight: totalW });
        paceFloorCandidates.push({ value: paceFloorVdot, weight: recencyW * durW });

        if (isRace && ageDays <= 150) {
          const raceDecay = ageDays <= 45 ? 0.99 : Math.max(0.955, 0.99 - ((ageDays - 45) / 105) * 0.035);
          if (bestRecentRaceVdot == null || paceFloorVdot * raceDecay > bestRecentRaceVdot * bestRecentRaceDecay) {
            bestRecentRaceVdot = paceFloorVdot;
            bestRecentRaceDecay = raceDecay;
          }
        }
      }
    }
  }

  // Training volume & long-run durability metrics (normalized to actual observed window + backwards extrapolation when early in 2Y history)
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const effSpan90 = Math.max(14, Math.min(90, observedSpanDays));
  const effSpan365 = Math.max(21, Math.min(365, observedSpanDays));
  const weekly90d = km90d / (effSpan90 / 7);
  const weekly365d = km365d / (effSpan365 / 7);
  const rawBlendedWeeklyKm = weekly90d * 0.68 + weekly365d * 0.32;
  const rawLongestKm = Math.max(longest180dKm, longest2yKm * 0.82);

  // If the historical run sits near or before the start of the 2Y log, smoothly backfill
  // unobserved prior weeks using the earliest available training block so volume does not collapse.
  const historyCoverage = clamp01(observedSpanDays / 90);
  const blendedWeeklyKm =
    backfillBaseline && historyCoverage < 1
      ? rawBlendedWeeklyKm * historyCoverage + backfillBaseline.weeklyKm * (1 - historyCoverage)
      : rawBlendedWeeklyKm;
  const effectiveLongestKm =
    backfillBaseline && historyCoverage < 1
      ? Math.max(rawLongestKm, backfillBaseline.longestKm * (1 - historyCoverage * 0.35))
      : rawLongestKm;
  const effectiveLong16 =
    backfillBaseline && historyCoverage < 1
      ? Math.max(longRuns16Plus180d, backfillBaseline.longRuns16Count * (1 - historyCoverage * 0.5))
      : longRuns16Plus180d;
  const effectiveLong24 =
    backfillBaseline && historyCoverage < 1
      ? Math.max(
          longRuns24Plus180d + longRuns28Plus2y * 0.45,
          backfillBaseline.longRuns24Count * (1 - historyCoverage * 0.5)
        )
      : longRuns24Plus180d + longRuns28Plus2y * 0.45;

  // Proven pace VDOT from actual sustained running speeds (trimmed upper 76th-96th percentile band)
  const provenPaceVdot = trimmedUpperWeightedMean(paceImpliedCandidates, 0.04, 0.2);
  // Pure speed floor (zero HR adjustment) used as an anti-hallucination guardrail
  const provenPaceFloorRef = trimmedUpperWeightedMean(paceFloorCandidates, 0.04, 0.14);

  // Calibrate HR-extrapolated VO2max envelope to Effective Race VDOT (Runalyze / Daniels economy gap):
  // Upper-envelope HR VO2max typically overstates recreational racing VDOT by 9%-18% depending on volume.
  const vo2EconomyRatio = 0.82 + 0.09 * clamp01(blendedWeeklyKm / 85);
  const calibratedVo2Vdot =
    vo2CurveVal != null && Number.isFinite(vo2CurveVal)
      ? vo2CurveVal * vo2EconomyRatio
      : null;

  let baseVdot: number;
  if (provenPaceVdot != null && calibratedVo2Vdot != null) {
    // Anchor primarily to actual running speeds; calibrated VO2max refines economy & daily sensitivity
    const clampedVo2 = Math.max(
      provenPaceVdot - 5.0,
      Math.min(provenPaceVdot + 4.5, calibratedVo2Vdot)
    );
    const paceWeight = paceImpliedCandidates.length >= 4 ? 0.68 : 0.45;
    baseVdot = provenPaceVdot * paceWeight + clampedVo2 * (1 - paceWeight);
  } else if (provenPaceVdot != null) {
    baseVdot = provenPaceVdot;
  } else if (calibratedVo2Vdot != null) {
    baseVdot = calibratedVo2Vdot;
  } else {
    return null;
  }

  // Respect an actual verified recent race result if faster than training estimates
  if (bestRecentRaceVdot != null) {
    baseVdot = Math.max(baseVdot, bestRecentRaceVdot * bestRecentRaceDecay);
  }

  // Hard reality guardrail: without a verified faster race, never predict wildly faster than
  // the runner's actual sustained speeds in training (1.135x covers full easy-to-race gap)
  if (
    paceFloorCandidates.length >= 5 &&
    provenPaceFloorRef != null &&
    bestRecentRaceVdot == null
  ) {
    baseVdot = Math.min(baseVdot, provenPaceFloorRef * 1.135);
  }

  // Subtle chronic training load refinement so daily progression moves smoothly without inflating race pace
  const ctlRefinement = Math.max(-0.6, Math.min(0.6, (ctl - 40) * 0.02));
  const effectiveVdot = Math.max(24, Math.min(82, baseVdot + ctlRefinement));

  // 1) Calibrated 5K anchor time
  const ready5k = clamp01(blendedWeeklyKm / 25) * 0.55 + clamp01(ctl / 28) * 0.45;
  const t5k = Math.round(
    solveDanielsTimeSec(effectiveVdot, 5000) * (1.0 + (1 - ready5k) * 0.015)
  );

  // 2) Mileage- & long-run-dependent Riegel fatigue exponents (Vickers & Vertosick 2016 + Runalyze Marathon Shape)
  const ready10k =
    clamp01(blendedWeeklyKm / 45) * 0.6 +
    clamp01(effectiveLongestKm / 14) * 0.25 +
    clamp01(ctl / 40) * 0.15;
  const k10k = 1.095 - ready10k * 0.035; // [1.060 .. 1.095]

  const readyHalf =
    clamp01(blendedWeeklyKm / 65) * 0.48 +
    clamp01(effectiveLongestKm / 21) * 0.28 +
    clamp01(effectiveLong16 / 5) * 0.12 +
    clamp01(ctl / 52) * 0.12;
  const k21k = 1.132 - readyHalf * 0.066; // [1.066 .. 1.132]

  const readyMara =
    clamp01(blendedWeeklyKm / 95) * 0.46 +
    clamp01(effectiveLongestKm / 33) * 0.26 +
    clamp01(effectiveLong24 / 5) * 0.18 +
    clamp01(ctl / 70) * 0.1;
  const k42k = 1.168 - readyMara * 0.096; // [1.072 .. 1.168]

  let t10k = Math.round(t5k * Math.pow(10000 / 5000, k10k));
  let t21k = Math.round(t5k * Math.pow(21097.5 / 5000, k21k));
  let t42k = Math.round(t5k * Math.pow(42195 / 5000, k42k));

  // 3) Tanda (2011) empirical marathon training-log cross-check when 90d volume & pace history are solid
  if (tandaRuns90d >= 6 && tandaDistKm90d > 20 && blendedWeeklyKm >= 20) {
    const meanTrainPaceSecKm = tandaTimeSec90d / tandaDistKm90d;
    const tandaBaseSecKm =
      17.1 + 140.0 * Math.exp(-0.0053 * blendedWeeklyKm) + 0.55 * meanTrainPaceSecKm;
    // Tanda's cohort completed marathon long runs (~28-32 km); add durability fade if longest run is shorter
    const missingLongRunPenalty =
      effectiveLongestKm < 28
        ? 1.0 + clamp01((28 - effectiveLongestKm) / 20) * 0.075
        : 1.0;
    const t42kTanda = Math.round(tandaBaseSecKm * 42.195 * missingLongRunPenalty);
    const boundedTanda = Math.max(
      Math.round(t42k * 0.92),
      Math.min(Math.round(t42k * 1.12), t42kTanda)
    );
    t42k = Math.round(t42k * 0.75 + boundedTanda * 0.25);
  }

  // Enforce realistic physiological pace slowdown with distance
  t10k = Math.max(t10k, Math.round(t5k * 2.045));
  t21k = Math.max(t21k, Math.round(t10k * 2.165));
  t42k = Math.max(t42k, Math.round(t21k * 2.085));

  const timesSec: Record<RaceDistanceKey, number> = {
    "5k": t5k,
    "10k": t10k,
    "21k": t21k,
    "42k": t42k,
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

function computeEarliestVolumeBaseline(timeline: FitnessDayPoint[]): BackfillVolumeBaseline | null {
  if (timeline.length < 7) return null;
  const windowEnd = Math.min(timeline.length - 1, 89);
  const spanDays = Math.max(7, windowEnd + 1);
  let totalKm = 0;
  let longestKm = 0;
  let long16 = 0;
  let long24 = 0;
  for (let i = 0; i <= windowEnd; i++) {
    for (const a of timeline[i].activities) {
      if (a.sport !== "running" || a.distanceKm < 1.2) continue;
      totalKm += a.distanceKm;
      if (a.distanceKm > longestKm) longestKm = a.distanceKm;
      if (a.distanceKm >= 16) long16 += 1;
      if (a.distanceKm >= 24) long24 += 1;
    }
  }
  const scale180 = 180 / spanDays;
  return {
    weeklyKm: totalKm / (spanDays / 7),
    longestKm,
    longRuns16Count: Math.min(8, long16 * scale180),
    longRuns24Count: Math.min(6, long24 * scale180),
  };
}

function findDateSlotIndex(timeline: FitnessDayPoint[], dateIso: string): number {
  if (!dateIso || timeline.length === 0) return -1;
  if (dateIso < timeline[0].dateIso) return -1;
  if (dateIso > timeline[timeline.length - 1].dateIso) return -1;
  for (let i = timeline.length - 1; i >= 0; i--) {
    if (timeline[i].dateIso <= dateIso) return i;
  }
  return -1;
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
    const durMin = activeRun.durationSec / 60;
    const distKm = activeRun.distanceM / 1000;

    // Estimate session VO2 consistently with historical timeline samples (conservative heat + effort factor)
    const coolFlatSpeed = computeCoolFlatSpeedMs(
      effectiveSpeed,
      sum.mean_wbgt_c,
      Math.max(0, sum.ele_gain_m || 0),
      distKm
    );
    const vo2Cost = danielsVo2Cost(coolFlatSpeed * 60);
    const paceFloor = vo2Cost / danielsRaceFraction(durMin);
    const effort = computeEffortFactor(activeRun.avgHr, estHrMaxBpm, null, false);
    const estVo2 = Math.min(82, paceFloor * effort.factor);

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
  let asOfDateIso = activeRun?.dateIso ?? tl[tl.length - 1]?.dateIso ?? "";
  let isHistorical = false;

  if (tl.length >= 2) {
    const lastIdx = tl.length - 1;
    const latestDay = tl[lastIdx];
    const earliestDay = tl[0];
    const earliestBaseline = computeEarliestVolumeBaseline(tl);
    const { matchIdx } = findMatchedActivityIndex(
      tl,
      activeRun?.activeStravaActivityId ?? null,
      activeRun?.dateIso ?? null
    );

    if (scope === "dashboard") {
      // Dashboard always reflects up-to-date predictions using full 2Y timeline up to today
      asOfDateIso = latestDay.dateIso;
      isHistorical = false;
      const runsAll = collectTimelineRunsUpTo(tl, lastIdx);
      const totalSpanDays = Math.max(30, daysBetweenIso(earliestDay.dateIso, latestDay.dateIso) + 1);

      if (matchIdx === -1 && activeRunSample && !activeRun?.activeStravaActivityId && isDemo) {
        const prevIdx = Math.max(0, lastIdx - 1);
        beforeSnap = evaluateSnapshot({
          refDateIso: latestDay.dateIso,
          ctl: latestDay.ctl,
          vo2CurveVal: latestVo2AtOrBefore(tl, lastIdx),
          runs: runsAll,
          estHrMaxBpm,
          observedSpanDays: totalSpanDays,
          backfillBaseline: earliestBaseline,
        });
        const kCtl = 1 / Math.max(1, fit?.model?.ctlTauDays || 42);
        const projectedCtl = latestDay.ctl + (activeRunSessionLoad - latestDay.ctl) * kCtl;
        const baseVo2 = latestVo2AtOrBefore(tl, lastIdx);
        const projectedVo2 =
          baseVo2 != null && activeRunSample.runVo2Est != null
            ? baseVo2 + Math.max(-0.4, Math.min(0.6, (activeRunSample.runVo2Est - baseVo2) * 0.14))
            : baseVo2;
        afterSnap = evaluateSnapshot({
          refDateIso:
            activeRunSample.dateIso >= latestDay.dateIso ? activeRunSample.dateIso : latestDay.dateIso,
          ctl: projectedCtl,
          vo2CurveVal: projectedVo2,
          runs: [...runsAll, activeRunSample],
          estHrMaxBpm,
          observedSpanDays: totalSpanDays,
          backfillBaseline: earliestBaseline,
        });
        if (!beforeSnap) {
          beforeSnap = evaluateSnapshot({
            refDateIso: tl[prevIdx].dateIso,
            ctl: tl[prevIdx].ctl,
            vo2CurveVal: latestVo2AtOrBefore(tl, prevIdx),
            runs: collectTimelineRunsUpTo(tl, prevIdx),
            estHrMaxBpm,
            observedSpanDays: Math.max(14, totalSpanDays - 1),
            backfillBaseline: earliestBaseline,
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
          observedSpanDays: totalSpanDays,
          backfillBaseline: earliestBaseline,
        });
        beforeSnap = evaluateSnapshot({
          refDateIso: tl[prevIdx].dateIso,
          ctl: tl[prevIdx].ctl,
          vo2CurveVal: latestVo2AtOrBefore(tl, prevIdx),
          runs: collectTimelineRunsUpTo(tl, prevIdx),
          estHrMaxBpm,
          observedSpanDays: Math.max(14, totalSpanDays - 1),
          backfillBaseline: earliestBaseline,
        });
      }
    } else {
      // Wrapped scope: measure exact point-in-time before vs. after at the date of the active run
      const runDateIso = activeRun?.dateIso ?? latestDay.dateIso;
      const inRangeSlot = matchIdx >= 0 ? matchIdx : findDateSlotIndex(tl, runDateIso);
      const isBeforeTimeline = Boolean(runDateIso && runDateIso < earliestDay.dateIso);

      if (matchIdx >= 0) {
        const curDay = tl[matchIdx];
        const prevIdx = Math.max(0, matchIdx - 1);
        const prevDay = tl[prevIdx];
        asOfDateIso = curDay.dateIso;
        isHistorical = daysBetweenIso(curDay.dateIso, latestDay.dateIso) > 2;

        const observedSpanDays = Math.max(1, daysBetweenIso(earliestDay.dateIso, curDay.dateIso) + 1);
        const runsAfter = collectTimelineRunsUpTo(tl, matchIdx);
        const runsBefore = matchIdx >= 1 ? collectTimelineRunsUpTo(tl, prevIdx) : [];

        // If the matched run is on day 0 of the timeline, backwards-extrapolate the pre-run day cleanly
        const kCtl = 1 / Math.max(1, fit?.model?.ctlTauDays || 42);
        const beforeCtl =
          matchIdx >= 1
            ? prevDay.ctl
            : Math.max(5, curDay.ctl - (curDay.dailyLoad - curDay.ctl) * kCtl);
        const afterVo2 = latestVo2AtOrBefore(tl, matchIdx);
        const beforeVo2 =
          matchIdx >= 1
            ? latestVo2AtOrBefore(tl, prevIdx)
            : afterVo2 != null
              ? Number((afterVo2 - 0.1).toFixed(1))
              : null;

        afterSnap = evaluateSnapshot({
          refDateIso: curDay.dateIso,
          ctl: curDay.ctl,
          vo2CurveVal: afterVo2,
          runs: runsAfter,
          estHrMaxBpm,
          observedSpanDays,
          backfillBaseline: earliestBaseline,
        });
        beforeSnap = evaluateSnapshot({
          refDateIso: prevDay.dateIso,
          ctl: beforeCtl,
          vo2CurveVal: beforeVo2,
          runs: runsBefore.length > 0 ? runsBefore : runsAfter.slice(0, Math.max(0, runsAfter.length - 1)),
          estHrMaxBpm,
          observedSpanDays: Math.max(1, observedSpanDays - 1),
          backfillBaseline: earliestBaseline,
        });
      } else if (inRangeSlot >= 0) {
        // Historical run date inside timeline range (e.g., uploaded GPX from months ago):
        // anchor strictly to that historical date instead of jumping forward to today.
        const anchorDay = tl[inRangeSlot];
        asOfDateIso = runDateIso;
        isHistorical = daysBetweenIso(runDateIso, latestDay.dateIso) > 2;
        const observedSpanDays = Math.max(1, daysBetweenIso(earliestDay.dateIso, runDateIso) + 1);
        const runsBefore = collectTimelineRunsUpTo(tl, inRangeSlot);
        const baseVo2 = latestVo2AtOrBefore(tl, inRangeSlot);

        beforeSnap = evaluateSnapshot({
          refDateIso: runDateIso,
          ctl: anchorDay.ctl,
          vo2CurveVal: baseVo2,
          runs: runsBefore,
          estHrMaxBpm,
          observedSpanDays,
          backfillBaseline: earliestBaseline,
        });

        if (activeRunSample) {
          const kCtl = 1 / Math.max(1, fit?.model?.ctlTauDays || 42);
          const projectedCtl = anchorDay.ctl + (activeRunSessionLoad - anchorDay.ctl) * kCtl;
          const projectedVo2 =
            baseVo2 != null && activeRunSample.runVo2Est != null
              ? baseVo2 + Math.max(-0.4, Math.min(0.6, (activeRunSample.runVo2Est - baseVo2) * 0.14))
              : baseVo2;
          afterSnap = evaluateSnapshot({
            refDateIso: runDateIso,
            ctl: projectedCtl,
            vo2CurveVal: projectedVo2,
            runs: [...runsBefore, activeRunSample],
            estHrMaxBpm,
            observedSpanDays,
            backfillBaseline: earliestBaseline,
          });
        } else {
          afterSnap = beforeSnap;
        }
      } else if (isBeforeTimeline && activeRunSample) {
        // Run predates the 2-year Strava window: backwards-extrapolate baseline from the earliest timeline block
        asOfDateIso = runDateIso;
        isHistorical = true;
        const earliestVo2 = latestVo2AtOrBefore(tl, Math.min(lastIdx, 30));
        const earliestCtl = earliestDay.ctl || 32;
        const kCtl = 1 / Math.max(1, fit?.model?.ctlTauDays || 42);
        const preCtl = Math.max(8, earliestCtl * 0.94);
        const postCtl = preCtl + (activeRunSessionLoad - preCtl) * kCtl;
        const preVo2 = earliestVo2 != null ? earliestVo2 * 0.985 : null;
        const postVo2 =
          preVo2 != null && activeRunSample.runVo2Est != null
            ? preVo2 + Math.max(-0.4, Math.min(0.6, (activeRunSample.runVo2Est - preVo2) * 0.14))
            : preVo2;

        beforeSnap = evaluateSnapshot({
          refDateIso: runDateIso,
          ctl: preCtl,
          vo2CurveVal: preVo2,
          runs: [],
          estHrMaxBpm,
          observedSpanDays: 14,
          backfillBaseline: earliestBaseline,
        });
        afterSnap = evaluateSnapshot({
          refDateIso: runDateIso,
          ctl: postCtl,
          vo2CurveVal: postVo2,
          runs: [activeRunSample],
          estHrMaxBpm,
          observedSpanDays: 14,
          backfillBaseline: earliestBaseline,
        });
      } else {
        // Brand-new run newer than timeline (uploaded GPX today or demo route)
        asOfDateIso =
          activeRunSample && activeRunSample.dateIso >= latestDay.dateIso
            ? activeRunSample.dateIso
            : latestDay.dateIso;
        isHistorical = false;
        const totalSpanDays = Math.max(30, daysBetweenIso(earliestDay.dateIso, latestDay.dateIso) + 1);
        const runsBefore = collectTimelineRunsUpTo(tl, lastIdx);
        beforeSnap = evaluateSnapshot({
          refDateIso: latestDay.dateIso,
          ctl: latestDay.ctl,
          vo2CurveVal: latestVo2AtOrBefore(tl, lastIdx),
          runs: runsBefore,
          estHrMaxBpm,
          observedSpanDays: totalSpanDays,
          backfillBaseline: earliestBaseline,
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
            refDateIso: asOfDateIso,
            ctl: projectedCtl,
            vo2CurveVal: projectedVo2,
            runs: [...runsBefore, activeRunSample],
            estHrMaxBpm,
            observedSpanDays: totalSpanDays,
            backfillBaseline: earliestBaseline,
          });
        } else {
          afterSnap = beforeSnap;
        }
      }
    }
  } else if (activeRunSample) {
    // Fallback if no 2Y timeline has loaded yet: single-session pace-anchored estimate
    asOfDateIso = activeRunSample.dateIso;
    afterSnap = evaluateSnapshot({
      refDateIso: activeRunSample.dateIso,
      ctl: 32,
      vo2CurveVal: null,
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
    impactDetail = "This effort nudged your race predictions in the right direction.";
  } else if (biggestShift.deltaSec >= 4) {
    impactHeadline = "Holding your range";
    impactDetail = "Lighter load on this one. Your race projections stayed close to baseline.";
  } else {
    impactHeadline = "Locked in";
    impactDetail = "This run reinforced your race projections across all four distances.";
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
    asOfDateIso,
    isHistorical,
  };
}
