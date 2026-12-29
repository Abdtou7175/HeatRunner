import type {
  DisciplineMode,
  FitnessActivityPoint,
  FitnessDayPoint,
  FitnessReport,
  FitnessStatus,
  FitnessStimulusBand,
} from "../types/telemetry.ts";

// Banister (1975) canonical impulse-response time constants for endurance running
const CTL_TAU_DAYS = 42; // slow aerobic fitness (mitochondria, capillarization, economy)
const ATL_TAU_DAYS = 7; // fast acute strain / rapid plasma-volume responsiveness
const CTL_HALF_LIFE_DAYS = Number((CTL_TAU_DAYS * Math.LN2).toFixed(1)); // ~29.1 days
const ATL_HALF_LIFE_DAYS = Number((ATL_TAU_DAYS * Math.LN2).toFixed(1)); // ~4.9 days

// VO2 max state kinetics (NOT averaging activities):
// - Verified higher aerobic proofs (races, strong steady efforts) raise the estimate steadily (~21d rise,
//   faster on verified races/VDOT breakthroughs).
// - Easy/slow/windy days NEVER pull VO2 max down; only sustained hard-run dropoffs (~55d tau) or
//   prolonged inactivity (> 10 days off) cause gentle detraining.
const VO2_TAU_UP_DAYS = 21;
const VO2_TAU_DOWN_DAYS = 55;
const VO2_DETRAIN_DELAY_DAYS = 10;
const VO2_DETRAIN_PER_DAY = 0.07; // mL/kg/min/day after delay (capped to realistic floor)

const VO2_REST_ML_KG_MIN = 3.5; // 1 MET resting oxygen consumption (Swain et al. 1994 %VO2R)

// Normalization divisor so steady aerobic running (HRR ~ 0.72) yields ~1.0 load pt/min
const BANISTER_REF_HRR = 0.72;
const BANISTER_REF_FACTOR = BANISTER_REF_HRR * 0.64 * Math.exp(1.92 * BANISTER_REF_HRR);

export interface FitnessInputActivity {
  id: string;
  name: string;
  sport: DisciplineMode;
  dateIso: string;
  distanceKm: number;
  durationMin: number;
  elapsedTimeS?: number;
  elevationGainM: number;
  avgSpeedMs: number;
  avgHr: number | null;
  maxHr?: number | null;
  avgCadence?: number | null;
  workoutType?: number | null;
  wbgtC: number;
}

function addDaysIso(baseIso: string, deltaDays: number): string {
  const baseMs = Date.parse(`${baseIso}T12:00:00Z`);
  const d = new Date(baseMs + deltaDays * 86400000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/**
 * Exact Daniels & Gilbert (1979) sustainable fraction of VO2 max for an all-out race of duration t (minutes).
 */
function danielsRaceFraction(durationMin: number): number {
  const t = Math.max(4, Math.min(300, durationMin));
  return 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t);
}

function classifyStimulusBand(load: number): FitnessStimulusBand {
  if (load >= 110) return "high";
  if (load >= 70) return "threshold";
  if (load >= 35) return "base";
  return "easy";
}

function classifyFitnessStatus(opts: {
  ctl: number;
  peakCtl: number;
  delta7dCtl: number;
  restStreakDays: number;
}): FitnessStatus {
  const { ctl, peakCtl, delta7dCtl, restStreakDays } = opts;
  if (peakCtl <= 0 || ctl < 12) return "Base Building";
  if (restStreakDays >= 5 || delta7dCtl <= -2.5) return "Detraining";
  if (delta7dCtl >= 1.5) return "Building";
  if (ctl >= peakCtl * 0.85) return "Peak Form";
  if (ctl < peakCtl * 0.45) return "Base Building";
  return "Maintaining";
}

interface RunVo2Result {
  vo2: number;
  paceFloor: number;
  rawHrr: number | null;
  weight: number;
  usedHr: boolean;
  heatAdjusted: boolean;
  isRace: boolean;
  isHardSteady: boolean;
}

/**
 * Estimates VO2 max (mL/kg/min) for a single running session using:
 * - Exact Daniels & Gilbert (1979) oxygen cost & race-equivalent VDOT floor
 *   (you physically CANNOT sustain a fast 10K without at least that VDOT, regardless of HR noise!)
 * - Raw measured heart-rate reserve via Swain et al. (1994) %HRR = %VO2R
 *   (NO heat subtraction — blind bpm subtraction wildly inflates slow/moderate summer runs!)
 * - Strict Firstbeat-style intensity gate: HR-based extrapolation ONLY runs when %HRR >= 0.65
 *   (~72%+ HRmax), eliminating noisy easy/recovery jogs that fake high VO2 scores.
 * - Filters stop-and-go pauses (elapsed/moving > 1.15) and steep hilly runs (> 25 m/km).
 */
function estimateRunVo2Max(
  act: FitnessInputActivity,
  estHrMaxBpm: number,
  estHrRestBpm: number
): { result: RunVo2Result | null; excluded: boolean } {
  if (act.sport !== "running") return { result: null, excluded: false };
  const isRace = act.workoutType === 1;
  const distanceKm = act.distanceKm;
  const durationMin = Math.max(0, act.durationMin);

  if (isRace) {
    if (distanceKm < 1.5 || durationMin < 5) return { result: null, excluded: true };
  } else {
    if (distanceKm < 3.0 || durationMin < 15) return { result: null, excluded: true };
  }

  // Filter stop-and-go paused runs using Strava elapsed_time vs moving_time
  const movingTimeS = durationMin * 60;
  if (
    !isRace &&
    act.elapsedTimeS != null &&
    Number.isFinite(act.elapsedTimeS) &&
    movingTimeS > 0 &&
    act.elapsedTimeS / movingTimeS > 1.15
  ) {
    return { result: null, excluded: true };
  }

  // Filter steep/hilly runs where whole-run average pace & HR diverge from flat economy
  const elevGainM = Math.max(0, act.elevationGainM);
  const elevPerKm = distanceKm > 0.5 ? elevGainM / distanceKm : 0;
  if (elevPerKm > 25) {
    return { result: null, excluded: true };
  }

  // Prefer actual Strava avgSpeedMs when clean; compute grade-equivalent flat speed conservatively
  const baseMeters = distanceKm * 1000;
  const flatEqMeters = baseMeters + Math.min(350, elevGainM * 3.5);
  const vMPerMin = flatEqMeters / Math.max(1, durationMin);

  // Exclude walking/cooldowns (< 140 m/min ~ 7:08/km) and GPS anomalies (> 365 m/min)
  if (vMPerMin < 140 || vMPerMin > 365) {
    return { result: null, excluded: true };
  }

  // Daniels & Gilbert (1979) submaximal oxygen cost of running (mL/kg/min)
  const vo2Cost = -4.6 + 0.182258 * vMPerMin + 0.000104 * vMPerMin * vMPerMin;
  if (!Number.isFinite(vo2Cost) || vo2Cost <= 16) {
    return { result: null, excluded: true };
  }

  // Unbreakable physics floor from raw pace & duration (even if HR sensor spikes or max HR is low!)
  const paceFloor = vo2Cost / danielsRaceFraction(durationMin);
  if (!Number.isFinite(paceFloor) || paceFloor < 22 || paceFloor > 88) {
    return { result: null, excluded: true };
  }

  const durWeight = Math.min(1.8, Math.max(0.7, durationMin / 35));
  const raceWeight = isRace ? 3.0 : 1.0;

  // For explicitly tagged Strava races, trust exact Daniels-Gilbert race VDOT directly
  if (isRace) {
    return {
      result: {
        vo2: Math.min(86, paceFloor),
        paceFloor,
        rawHrr:
          act.avgHr != null && Number.isFinite(act.avgHr)
            ? (act.avgHr - estHrRestBpm) / Math.max(95, estHrMaxBpm - estHrRestBpm)
            : null,
        weight: durWeight * raceWeight,
        usedHr: false,
        heatAdjusted: false,
        isRace: true,
        isHardSteady: true,
      },
      excluded: false,
    };
  }

  if (act.avgHr != null && Number.isFinite(act.avgHr) && act.avgHr >= 105 && act.avgHr <= 220) {
    const hrSpan = Math.max(95, estHrMaxBpm - estHrRestBpm);
    // Raw measured heart rate ONLY — no heat subtraction distortion
    const rawHrr = (act.avgHr - estHrRestBpm) / hrSpan;

    // Firstbeat intensity gate: ignore easy recovery jogs (< 65% HRR ~ < 72% HRmax)
    // unless the raw pace itself proves a high VDOT floor (>= 42).
    // Also reject optical HR dropouts (< 55% HRR on a fast run) by falling back to paceFloor only.
    if (rawHrr < 0.65 && paceFloor < 42) {
      return { result: null, excluded: true };
    }
    if (rawHrr < 0.55) {
      return {
        result: {
          vo2: paceFloor,
          paceFloor,
          rawHrr,
          weight: durWeight * 0.65,
          usedHr: false,
          heatAdjusted: false,
          isRace: false,
          isHardSteady: false,
        },
        excluded: false,
      };
    }

    const hrr = Math.max(0.65, Math.min(0.98, rawHrr));
    // Exact Swain et al. (1994) reserve equation: %HRR = %VO2R
    const hrVo2Est = VO2_REST_ML_KG_MIN + (vo2Cost - VO2_REST_ML_KG_MIN) / hrr;

    // Hard rule: HR noise can NEVER pull a fast sustained run below its true pace VDOT floor!
    const est = Math.max(paceFloor, Math.min(84, hrVo2Est));
    if (!Number.isFinite(est) || est < 26 || est > 84) {
      return { result: null, excluded: true };
    }

    // Cap unreliable submax inflation: on non-race moderate efforts (rawHrr < 0.72),
    // never let a single anomalous low-HR reading project more than 1.28x above paceFloor.
    const cappedEst =
      rawHrr < 0.72 ? Math.min(est, paceFloor * 1.28) : Math.min(est, paceFloor * 1.38);

    const workoutPenalty = act.workoutType === 3 ? 0.65 : 1.0;
    const isHardSteady = rawHrr >= 0.74 && act.workoutType !== 3;

    return {
      result: {
        vo2: cappedEst,
        paceFloor,
        rawHrr,
        weight: durWeight * workoutPenalty,
        usedHr: true,
        heatAdjusted: false,
        isRace: false,
        isHardSteady,
      },
      excluded: false,
    };
  }

  // Without HR: only count strong sustained efforts (paceFloor alone acts as a valid floor)
  if (distanceKm >= 4.5 && durationMin >= 18) {
    return {
      result: {
        vo2: paceFloor,
        paceFloor,
        rawHrr: null,
        weight: durWeight * 0.65,
        usedHr: false,
        heatAdjusted: false,
        isRace: false,
        isHardSteady: false,
      },
      excluded: false,
    };
  }

  return { result: null, excluded: true };
}

/**
 * Computes a TRIMP-inspired physiological training impulse per activity using:
 * - Exponential heart-rate reserve weighting (Banister 1975) when HR is present
 * - Athlete-relative pace/grade fallback when HR is unavailable
 */
function scoreActivityFitnessLoad(
  act: FitnessInputActivity,
  estHrMaxBpm: number,
  estHrRestBpm: number,
  medianRunSpeedMs: number,
  medianRideSpeedMs: number
): { point: FitnessActivityPoint; vo2Result: RunVo2Result | null; vo2Excluded: boolean } {
  const durationMin = Math.max(0, act.durationMin);
  const elevGainM = Math.max(0, act.elevationGainM);
  const elevPerKm = act.distanceKm > 0.5 ? elevGainM / act.distanceKm : 0;
  const hillFactor = 1 + Math.min(0.22, elevPerKm * 0.0045);

  let rawLoad = 0;
  let loadSource: "hr" | "pace" = "pace";

  if (act.avgHr != null && Number.isFinite(act.avgHr) && act.avgHr >= 90 && act.avgHr <= 220) {
    loadSource = "hr";
    const hrr = Math.max(
      0.28,
      Math.min(1.02, (act.avgHr - estHrRestBpm) / Math.max(85, estHrMaxBpm - estHrRestBpm))
    );
    const banisterFactor = (hrr * 0.64 * Math.exp(1.92 * hrr)) / BANISTER_REF_FACTOR;
    const sportScale = act.sport === "cycling" ? 0.78 : 1.0;
    rawLoad = durationMin * banisterFactor * hillFactor * sportScale;
  } else {
    loadSource = "pace";
    const refSpeed = act.sport === "cycling" ? medianRideSpeedMs : medianRunSpeedMs;
    const speedRatio = refSpeed > 0.5 ? act.avgSpeedMs / refSpeed : 1.0;
    const intensity = Math.max(0.58, Math.min(1.55, Math.pow(speedRatio, 1.35)));
    const heatFactor = act.wbgtC >= 23 ? 1 + Math.min(0.08, (act.wbgtC - 23) * 0.012) : 1.0;
    const sportScale = act.sport === "cycling" ? 0.72 : 0.92;
    rawLoad = durationMin * intensity * hillFactor * heatFactor * sportScale;
  }

  const fitnessLoad = Math.round(Math.max(0, Math.min(360, rawLoad)));
  const vo2Eval = estimateRunVo2Max(act, estHrMaxBpm, estHrRestBpm);

  return {
    point: {
      id: act.id,
      name: act.name,
      sport: act.sport,
      dateIso: act.dateIso,
      distanceKm: Number(act.distanceKm.toFixed(1)),
      durationMin: Math.round(durationMin),
      elapsedTimeS: act.elapsedTimeS,
      elevationGainM: Math.round(elevGainM),
      avgHr: act.avgHr != null ? Math.round(act.avgHr) : null,
      maxHr: act.maxHr != null ? Math.round(act.maxHr) : null,
      avgCadence: act.avgCadence != null ? Math.round(act.avgCadence) : null,
      workoutType: act.workoutType ?? null,
      wbgtC: Number(act.wbgtC.toFixed(1)),
      fitnessLoad,
      stimulusBand: classifyStimulusBand(fitnessLoad),
      loadSource,
      runVo2Est: vo2Eval.result ? Number(vo2Eval.result.vo2.toFixed(1)) : null,
      vo2HeatAdjusted: false,
      vo2IsRace: vo2Eval.result?.isRace ?? false,
    },
    vo2Result: vo2Eval.result,
    vo2Excluded: vo2Eval.excluded,
  };
}

export function computeFitnessReport(opts: {
  activities: FitnessInputActivity[];
  endDateIso: string;
  windowDays: number;
  warmupDays: number;
}): FitnessReport {
  const { activities, endDateIso, windowDays, warmupDays } = opts;

  const startDateIso = addDaysIso(endDateIso, -(windowDays - 1));
  const warmupStartIso = addDaysIso(startDateIso, -warmupDays);

  // Calibrate HR ceiling from real Strava max_heartrate, dropping isolated single-run glitches
  const maxHrValues = activities
    .map((a) => a.maxHr)
    .filter((v): v is number => v != null && Number.isFinite(v) && v >= 145 && v <= 220)
    .sort((a, b) => a - b);
  const hrValues = activities
    .map((a) => a.avgHr)
    .filter((v): v is number => v != null && Number.isFinite(v) && v >= 100 && v <= 215);

  const runSpeeds = activities
    .filter((a) => a.sport === "running" && a.avgSpeedMs >= 1.5 && a.avgSpeedMs <= 7.0)
    .map((a) => a.avgSpeedMs);
  const rideSpeeds = activities
    .filter((a) => a.sport === "cycling" && a.avgSpeedMs >= 3.0 && a.avgSpeedMs <= 18.0)
    .map((a) => a.avgSpeedMs);
  const medianRunSpeedMs = runSpeeds.length >= 3 ? percentile(runSpeeds, 0.5) : 3.2;
  const medianRideSpeedMs = rideSpeeds.length >= 3 ? percentile(rideSpeeds, 0.5) : 7.5;

  const avgHrFloorMax =
    hrValues.length >= 5
      ? Math.round(Math.max(176, Math.min(206, percentile(hrValues, 0.98) * 1.05)))
      : 188;

  let estHrMaxBpm = avgHrFloorMax;
  let hrMaxSource: "strava_max" | "estimated" = "estimated";
  if (maxHrValues.length >= 3) {
    // Reject a lone optical cadence-lock spike (> 12 bpm above 2nd-highest reading)
    let cleanMax = maxHrValues[maxHrValues.length - 1];
    if (maxHrValues.length >= 4 && cleanMax - maxHrValues[maxHrValues.length - 2] > 12) {
      cleanMax = maxHrValues[maxHrValues.length - 2];
    }
    const p98 = percentile(maxHrValues, 0.98);
    const chosen = Math.round(Math.max(168, Math.min(212, Math.max(p98, cleanMax * 0.98))));
    // Trust real Strava max_heartrate; only nudge up if an actual run's avgHr exceeded it
    const highestAvgHr = hrValues.length > 0 ? Math.max(...hrValues) : 0;
    estHrMaxBpm = highestAvgHr > chosen ? Math.round(Math.min(212, highestAvgHr + 2)) : chosen;
    hrMaxSource = "strava_max";
  }

  // Conservative runner-fitness resting HR heuristic since Strava does not expose HRrest
  const estHrRestBpm = medianRunSpeedMs >= 3.8 ? 48 : medianRunSpeedMs >= 3.35 ? 50 : 53;

  const scoredItems = activities
    .filter((a) => a.dateIso >= warmupStartIso && a.dateIso <= endDateIso)
    .map((a) =>
      scoreActivityFitnessLoad(a, estHrMaxBpm, estHrRestBpm, medianRunSpeedMs, medianRideSpeedMs)
    );

  const scoredActs = scoredItems.map((s) => s.point);
  const byDate = new Map<string, FitnessActivityPoint[]>();
  const vo2ObsByDate = new Map<string, RunVo2Result[]>();
  let visibleVo2Excluded = 0;

  for (const item of scoredItems) {
    const act = item.point;
    const list = byDate.get(act.dateIso);
    if (list) list.push(act);
    else byDate.set(act.dateIso, [act]);

    if (item.vo2Result) {
      const vList = vo2ObsByDate.get(act.dateIso);
      if (vList) vList.push(item.vo2Result);
      else vo2ObsByDate.set(act.dateIso, [item.vo2Result]);
    } else if (item.vo2Excluded && act.dateIso >= startDateIso && act.dateIso <= endDateIso) {
      visibleVo2Excluded += 1;
    }
  }

  // Seed initial CTL/ATL with the average daily load of the first 28 active-window days
  let earlyLoadSum = 0;
  for (let i = 0; i < Math.min(28, windowDays + warmupDays); i++) {
    const dIso = addDaysIso(warmupStartIso, i);
    const dayActs = byDate.get(dIso) ?? [];
    for (const a of dayActs) earlyLoadSum += a.fitnessLoad;
  }
  const seedDailyLoad = earlyLoadSum / Math.max(1, Math.min(28, windowDays + warmupDays));

  // Seed initial VO2 max conservatively from the earliest qualifying runs' median
  // (never inflated by a single outlier run 2 years ago)
  const allVo2Sorted = scoredItems
    .filter((s) => s.vo2Result !== null)
    .sort((a, b) => a.point.dateIso.localeCompare(b.point.dateIso));
  const seedVals = allVo2Sorted.slice(0, Math.min(12, allVo2Sorted.length)).map((s) => s.vo2Result!.vo2);
  let vo2State: number | null = seedVals.length > 0 ? percentile(seedVals, 0.5) : null;
  const vo2Floor = vo2State != null ? Math.max(28, vo2State * 0.82) : 28;

  const ctlAlpha = 1 - Math.exp(-1 / CTL_TAU_DAYS);
  const atlAlpha = 1 - Math.exp(-1 / ATL_TAU_DAYS);
  const vo2AlphaUp = 1 - Math.exp(-1 / VO2_TAU_UP_DAYS);
  const vo2AlphaDown = 1 - Math.exp(-1 / VO2_TAU_DOWN_DAYS);

  let ctl = seedDailyLoad;
  let atl = seedDailyLoad;
  let restStreakDays = 0;
  let lastActivityDateIso: string | null = null;

  const totalSimDays = windowDays + warmupDays;
  const timeline: FitnessDayPoint[] = [];

  for (let offset = 0; offset < totalSimDays; offset++) {
    const dateIso = addDaysIso(warmupStartIso, offset);
    const dayActs = byDate.get(dateIso) ?? [];
    const dailyLoad = dayActs.reduce((sum, a) => sum + a.fitnessLoad, 0);

    if (dayActs.length > 0) {
      restStreakDays = 0;
      lastActivityDateIso = dateIso;
    } else {
      restStreakDays += 1;
    }

    ctl = ctl + (dailyLoad - ctl) * ctlAlpha;
    atl = atl + (dailyLoad - atl) * atlAlpha;
    const tsb = ctl - atl;

    // Physiological VO2 max state update (NOT averaging runs!):
    // - Higher verified performances pull the ceiling UP steadily (races jump faster).
    // - Easy/slow/tired runs NEVER pull VO2 max down; only hard steady runs consistently below
    //   current state OR > 10 days off gently lower it.
    const dayVo2Obs = vo2ObsByDate.get(dateIso);
    if (dayVo2Obs && dayVo2Obs.length > 0) {
      const bestObs = dayVo2Obs.reduce((best, o) => (o.vo2 > best.vo2 ? o : best));
      if (vo2State === null) {
        vo2State = bestObs.vo2;
      } else if (bestObs.vo2 > vo2State) {
        // Hard proof above current VO2 max lifts it realistically; races prove ceiling immediately
        const gainStep = bestObs.isRace
          ? Math.max(0.45, vo2AlphaUp * 4.5)
          : Math.min(0.24, vo2AlphaUp * Math.max(1.0, bestObs.weight));
        // Guard single non-race outliers from jumping wildly (> +2.5 in a single run)
        const cappedTarget = bestObs.isRace
          ? bestObs.vo2
          : Math.min(vo2State + 2.5, bestObs.vo2);
        vo2State = vo2State + (cappedTarget - vo2State) * Math.min(0.65, gainStep);
      } else if (bestObs.isHardSteady) {
        // Only a genuinely hard steady effort below current state nudges slightly down
        const dropStep = Math.min(0.08, vo2AlphaDown * 1.4);
        vo2State = Math.max(vo2Floor, vo2State + (bestObs.vo2 - vo2State) * dropStep);
      }
      // Unbreakable physics floor: VO2 max can never stay below what today's sustained pace proved
      // (even on an untagged fast 10K!)
      if (bestObs.isRace && bestObs.paceFloor > vo2State) {
        vo2State = bestObs.paceFloor;
      } else if (bestObs.paceFloor * 0.99 > vo2State) {
        vo2State = bestObs.paceFloor * 0.99;
      }
    } else if (vo2State !== null && restStreakDays > VO2_DETRAIN_DELAY_DAYS) {
      vo2State = Math.max(vo2Floor, vo2State - VO2_DETRAIN_PER_DAY);
    }

    if (offset >= warmupDays) {
      timeline.push({
        dateIso,
        ctl: Number(ctl.toFixed(1)),
        atl: Number(atl.toFixed(1)),
        tsb: Number(tsb.toFixed(1)),
        vo2Max: vo2State !== null ? Number(vo2State.toFixed(1)) : null,
        dailyLoad: Math.round(dailyLoad),
        restStreakDays,
        activities: dayActs,
      });
    }
  }

  const visibleActs = scoredActs.filter(
    (a) => a.dateIso >= startDateIso && a.dateIso <= endDateIso
  );

  const bands = { easy: 0, base: 0, threshold: 0, high: 0 };
  let totalDistanceKm = 0;
  let totalMin = 0;
  let totalLoad = 0;
  let hrCount = 0;
  let vo2SampleCount = 0;
  let vo2HrSampleCount = 0;
  let vo2HeatAdjustedCount = 0;
  let vo2RaceCount = 0;

  for (const a of visibleActs) {
    bands[a.stimulusBand] += 1;
    totalDistanceKm += a.distanceKm;
    totalMin += a.durationMin;
    totalLoad += a.fitnessLoad;
    if (a.loadSource === "hr") hrCount += 1;
    if (a.runVo2Est != null) {
      vo2SampleCount += 1;
      if (a.loadSource === "hr") vo2HrSampleCount += 1;
      if (a.vo2HeatAdjusted) vo2HeatAdjustedCount += 1;
      if (a.vo2IsRace) vo2RaceCount += 1;
    }
  }

  let peakCtl = 0;
  let peakCtlDateIso: string | null = null;
  let peakVo2: number | null = null;
  let peakVo2DateIso: string | null = null;

  for (const day of timeline) {
    if (day.ctl > peakCtl) {
      peakCtl = day.ctl;
      peakCtlDateIso = day.dateIso;
    }
    if (day.vo2Max != null && (peakVo2 === null || day.vo2Max > peakVo2)) {
      peakVo2 = day.vo2Max;
      peakVo2DateIso = day.dateIso;
    }
  }

  const latest: FitnessDayPoint = timeline[timeline.length - 1] ?? {
    dateIso: endDateIso,
    ctl: 0,
    atl: 0,
    tsb: 0,
    vo2Max: null,
    dailyLoad: 0,
    restStreakDays: 0,
    activities: [],
  };
  const sevenDaysAgo = timeline[Math.max(0, timeline.length - 8)] ?? latest;
  const delta7dCtl = Number((latest.ctl - sevenDaysAgo.ctl).toFixed(1));
  const fortyTwoDaysAgo = timeline[Math.max(0, timeline.length - 43)] ?? null;
  const currentVo2 = latest.vo2Max ?? null;
  const delta42dVo2 =
    currentVo2 != null && fortyTwoDaysAgo?.vo2Max != null
      ? Number((currentVo2 - fortyTwoDaysAgo.vo2Max).toFixed(1))
      : null;

  const vo2Method: "hr_heat_adj" | "pace_est" | "none" =
    vo2SampleCount === 0
      ? currentVo2 != null
        ? "hr_heat_adj"
        : "none"
      : vo2HrSampleCount > 0
        ? "hr_heat_adj"
        : "pace_est";

  const topFitnessSessions = visibleActs
    .slice()
    .sort((a, b) => b.fitnessLoad - a.fitnessLoad || b.durationMin - a.durationMin)
    .slice(0, 4);

  return {
    model: {
      ctlTauDays: CTL_TAU_DAYS,
      atlTauDays: ATL_TAU_DAYS,
      ctlHalfLifeDays: CTL_HALF_LIFE_DAYS,
      atlHalfLifeDays: ATL_HALF_LIFE_DAYS,
      hrLoadSharePct: visibleActs.length > 0 ? Math.round((hrCount / visibleActs.length) * 100) : 0,
      estHrMaxBpm,
      hrMaxSource,
    },
    current: {
      ctl: latest.ctl,
      atl: latest.atl,
      tsb: latest.tsb,
      delta7dCtl,
      status: classifyFitnessStatus({
        ctl: latest.ctl,
        peakCtl,
        delta7dCtl,
        restStreakDays: latest.restStreakDays,
      }),
      restStreakDays: latest.restStreakDays,
      lastActivityDateIso,
    },
    vo2: {
      current: currentVo2,
      delta42d: delta42dVo2,
      peak: peakVo2,
      peakDateIso: peakVo2DateIso,
      sampleCount: vo2SampleCount,
      heatAdjustedCount: vo2HeatAdjustedCount,
      raceCount: vo2RaceCount,
      excludedCount: visibleVo2Excluded,
      method: vo2Method,
    },
    totals: {
      runsCount: visibleActs.length,
      totalDistanceKm: Number(totalDistanceKm.toFixed(0)),
      totalHours: Number((totalMin / 60).toFixed(1)),
      avgLoadPerRun: visibleActs.length > 0 ? Math.round(totalLoad / visibleActs.length) : 0,
      peakCtl: Number(peakCtl.toFixed(1)),
      peakCtlDateIso,
      bands,
    },
    topFitnessSessions,
    timeline,
  };
}
