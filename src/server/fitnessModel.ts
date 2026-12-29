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

// VO2 max physiological kinetics: testable central gains accrue over ~6-8 weeks (tau_up ~38d);
// mild detraining begins ~10 days after inactivity as plasma volume & stroke volume decline.
const VO2_TAU_UP_DAYS = 38;
const VO2_TAU_DOWN_DAYS = 45;
const VO2_DETRAIN_DELAY_DAYS = 10;
const VO2_DETRAIN_PER_DAY = 0.085; // mL/kg/min/day after delay (capped to realistic floor)

const REST_HR_BPM = 55;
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

function weightedMedian(items: Array<{ value: number; weight: number }>): number {
  if (items.length === 0) return 0;
  const sorted = items.slice().sort((a, b) => a.value - b.value);
  const totalWeight = sorted.reduce((s, i) => s + i.weight, 0);
  if (totalWeight <= 0) return sorted[Math.floor(sorted.length / 2)].value;
  let acc = 0;
  for (const item of sorted) {
    acc += item.weight;
    if (acc >= totalWeight * 0.5) return item.value;
  }
  return sorted[sorted.length - 1].value;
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
  weight: number;
  usedHr: boolean;
  heatAdjusted: boolean;
  isRace: boolean;
}

/**
 * Estimates VO2 max (mL/kg/min) for a single running session using:
 * - Daniels & Gilbert (1979) submaximal oxygen cost of running
 * - Swain et al. (1994) %HRR -> %VO2max mapping anchored to real Strava max_heartrate
 * - Strict Firstbeat-style quality filters: excludes stop-and-go pauses (elapsed/moving > 1.25),
 *   steep trail slogs (> 35 m/km gain), very short non-race jogs, and overly easy recovery shuffles
 * - Thermal cardiac-drift adjustment using HeatRunner's real WBGT when >= 20°C
 * - 2.5x weighting for Strava races (workout_type === 1)
 */
function estimateRunVo2Max(
  act: FitnessInputActivity,
  estHrMaxBpm: number
): { result: RunVo2Result | null; excluded: boolean } {
  if (act.sport !== "running") return { result: null, excluded: false };
  const isRace = act.workoutType === 1;
  const distanceKm = act.distanceKm;
  const durationMin = Math.max(0, act.durationMin);

  if (isRace) {
    if (distanceKm < 1.5 || durationMin < 5) return { result: null, excluded: true };
  } else {
    if (distanceKm < 2.5 || durationMin < 12) return { result: null, excluded: true };
  }

  // Filter stop-and-go paused sessions using Strava elapsed_time vs moving_time
  const movingTimeS = durationMin * 60;
  if (
    !isRace &&
    act.elapsedTimeS != null &&
    Number.isFinite(act.elapsedTimeS) &&
    movingTimeS > 0 &&
    act.elapsedTimeS / movingTimeS > 1.25
  ) {
    return { result: null, excluded: true };
  }

  // Filter steep trail runs where flat-ground VO2 cost equations break down
  const elevGainM = Math.max(0, act.elevationGainM);
  const elevPerKm = distanceKm > 0.5 ? elevGainM / distanceKm : 0;
  if (elevPerKm > 35) {
    return { result: null, excluded: true };
  }

  // Mild rolling-hill grade equivalent for road/gentle trail runs (<= 35 m/km)
  const flatEqMeters = distanceKm * 1000 + Math.min(600, elevGainM * 4.5);
  const vMPerMin = flatEqMeters / Math.max(1, durationMin);

  // Exclude walking/cooldowns (< 130 m/min ~ 7:41/km) and GPS anomalies (> 365 m/min)
  if (vMPerMin < 130 || vMPerMin > 365) {
    return { result: null, excluded: true };
  }

  // Daniels & Gilbert (1979) submaximal oxygen cost of running (mL/kg/min)
  const vo2Cost = -4.6 + 0.182258 * vMPerMin + 0.000104 * vMPerMin * vMPerMin;
  if (!Number.isFinite(vo2Cost) || vo2Cost <= 16) {
    return { result: null, excluded: true };
  }

  const durWeight = Math.min(1.9, Math.max(0.65, durationMin / 35));
  const raceWeight = isRace ? 2.5 : 1.0;

  if (act.avgHr != null && Number.isFinite(act.avgHr) && act.avgHr >= 105 && act.avgHr <= 220) {
    const heatAdjusted = act.wbgtC >= 20;
    const hrDriftBpm = heatAdjusted ? Math.min(9.5, (act.wbgtC - 20) * 0.65) : 0;
    const adjHr = act.avgHr - hrDriftBpm;
    const hrSpan = Math.max(90, estHrMaxBpm - REST_HR_BPM);
    const rawHrr = (adjHr - REST_HR_BPM) / hrSpan;

    // Exclude ultra-easy recovery shuffles where sympathetic noise overwhelms the HR/VO2 slope
    if (!isRace && rawHrr < 0.56) {
      return { result: null, excluded: true };
    }

    const hrr = Math.max(0.56, Math.min(0.98, rawHrr));
    const est = vo2Cost / hrr;
    if (!Number.isFinite(est) || est < 26 || est > 84) {
      return { result: null, excluded: true };
    }
    const heatConfidence = heatAdjusted ? 0.9 : 1.0;
    return {
      result: {
        vo2: est,
        weight: durWeight * raceWeight * heatConfidence,
        usedHr: true,
        heatAdjusted,
        isRace,
      },
      excluded: false,
    };
  }

  // Fallback without HR: only use races or sustained steady efforts (>= 4 km)
  if (isRace || (distanceKm >= 4 && vMPerMin >= 165)) {
    let fracVo2 = 0.79;
    if (isRace) {
      if (distanceKm <= 6.5) fracVo2 = 0.94;
      else if (distanceKm <= 12.5) fracVo2 = 0.89;
      else if (distanceKm <= 23) fracVo2 = 0.84;
      else fracVo2 = 0.79;
    }
    const est = vo2Cost / fracVo2;
    if (!Number.isFinite(est) || est < 26 || est > 82) {
      return { result: null, excluded: true };
    }
    return {
      result: {
        vo2: est,
        weight: durWeight * raceWeight * 0.55,
        usedHr: false,
        heatAdjusted: false,
        isRace,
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
  medianRunSpeedMs: number,
  medianRideSpeedMs: number
): { point: FitnessActivityPoint; vo2Result: RunVo2Result | null; vo2Excluded: boolean } {
  const durationMin = Math.max(0, act.durationMin);
  const elevGainM = Math.max(0, act.elevationGainM);
  // Modest hill metabolic bonus (up to +22% for steep vertical gain relative to distance)
  const elevPerKm = act.distanceKm > 0.5 ? elevGainM / act.distanceKm : 0;
  const hillFactor = 1 + Math.min(0.22, elevPerKm * 0.0045);

  let rawLoad = 0;
  let loadSource: "hr" | "pace" = "pace";

  if (act.avgHr != null && Number.isFinite(act.avgHr) && act.avgHr >= 90 && act.avgHr <= 220) {
    loadSource = "hr";
    const hrr = Math.max(
      0.28,
      Math.min(1.02, (act.avgHr - REST_HR_BPM) / Math.max(85, estHrMaxBpm - REST_HR_BPM))
    );
    const banisterFactor = (hrr * 0.64 * Math.exp(1.92 * hrr)) / BANISTER_REF_FACTOR;
    // Cycling typically accrues slightly less eccentric muscular load per minute than running
    const sportScale = act.sport === "cycling" ? 0.78 : 1.0;
    rawLoad = durationMin * banisterFactor * hillFactor * sportScale;
  } else {
    loadSource = "pace";
    const refSpeed = act.sport === "cycling" ? medianRideSpeedMs : medianRunSpeedMs;
    const speedRatio = refSpeed > 0.5 ? act.avgSpeedMs / refSpeed : 1.0;
    const intensity = Math.max(0.58, Math.min(1.55, Math.pow(speedRatio, 1.35)));
    // Without HR, add a modest thermal cardiovascular strain factor on hot days
    const heatFactor = act.wbgtC >= 23 ? 1 + Math.min(0.08, (act.wbgtC - 23) * 0.012) : 1.0;
    const sportScale = act.sport === "cycling" ? 0.72 : 0.92;
    rawLoad = durationMin * intensity * hillFactor * heatFactor * sportScale;
  }

  const fitnessLoad = Math.round(Math.max(0, Math.min(360, rawLoad)));
  const vo2Eval = estimateRunVo2Max(act, estHrMaxBpm);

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
      vo2HeatAdjusted: vo2Eval.result?.heatAdjusted ?? false,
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

  // Calibrate HR ceiling strictly from real Strava max_heartrate whenever >= 3 sessions report it
  const maxHrValues = activities
    .map((a) => a.maxHr)
    .filter((v): v is number => v != null && Number.isFinite(v) && v >= 140 && v <= 225);
  const hrValues = activities
    .map((a) => a.avgHr)
    .filter((v): v is number => v != null && Number.isFinite(v) && v >= 100 && v <= 220);

  let estHrMaxBpm = 188;
  let hrMaxSource: "strava_max" | "estimated" = "estimated";
  if (maxHrValues.length >= 3) {
    estHrMaxBpm = Math.round(Math.max(168, Math.min(215, percentile(maxHrValues, 0.98))));
    hrMaxSource = "strava_max";
  } else if (hrValues.length >= 5) {
    estHrMaxBpm = Math.round(Math.max(176, Math.min(204, percentile(hrValues, 0.96) * 1.1)));
    hrMaxSource = "estimated";
  }

  const runSpeeds = activities
    .filter((a) => a.sport === "running" && a.avgSpeedMs >= 1.5 && a.avgSpeedMs <= 7.0)
    .map((a) => a.avgSpeedMs);
  const rideSpeeds = activities
    .filter((a) => a.sport === "cycling" && a.avgSpeedMs >= 3.0 && a.avgSpeedMs <= 18.0)
    .map((a) => a.avgSpeedMs);
  const medianRunSpeedMs = runSpeeds.length >= 3 ? percentile(runSpeeds, 0.5) : 3.2;
  const medianRideSpeedMs = rideSpeeds.length >= 3 ? percentile(rideSpeeds, 0.5) : 7.5;

  const scoredItems = activities
    .filter((a) => a.dateIso >= warmupStartIso && a.dateIso <= endDateIso)
    .map((a) => scoreActivityFitnessLoad(a, estHrMaxBpm, medianRunSpeedMs, medianRideSpeedMs));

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

  // Seed initial smoothed VO2 max from the athlete's earliest qualifying observations
  const allVo2Sorted = scoredItems
    .filter((s) => s.vo2Result !== null)
    .sort((a, b) => a.point.dateIso.localeCompare(b.point.dateIso));
  const seedPool = allVo2Sorted
    .slice(0, Math.min(12, allVo2Sorted.length))
    .map((s) => ({ value: s.vo2Result!.vo2, weight: s.vo2Result!.weight }));
  let vo2State: number | null = seedPool.length > 0 ? weightedMedian(seedPool) : null;
  const vo2Floor = vo2State != null ? Math.max(30, vo2State * 0.82) : 30;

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

    // Update smooth physiological VO2 max state
    const dayVo2Obs = vo2ObsByDate.get(dateIso);
    if (dayVo2Obs && dayVo2Obs.length > 0) {
      const obsWeight = dayVo2Obs.reduce((s, o) => s + o.weight, 0);
      const obsValue =
        dayVo2Obs.reduce((s, o) => s + o.vo2 * o.weight, 0) / Math.max(0.01, obsWeight);
      if (vo2State === null) {
        vo2State = obsValue;
      } else {
        // Weight stronger observations (races, long tempos) up to 2.2x more strongly
        const effectiveAlpha =
          obsValue >= vo2State
            ? Math.min(0.28, vo2AlphaUp * Math.min(2.6, Math.max(0.85, obsWeight)))
            : Math.min(0.2, vo2AlphaDown * Math.min(2.2, Math.max(0.75, obsWeight)));
        vo2State = vo2State + (obsValue - vo2State) * effectiveAlpha;
      }
    } else if (vo2State !== null && restStreakDays > VO2_DETRAIN_DELAY_DAYS) {
      // Prolonged inactivity leads to central stroke-volume detraining after ~10 days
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
