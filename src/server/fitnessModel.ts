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

function weightedPercentile(
  items: Array<{ value: number; weight: number }>,
  q: number
): number {
  if (items.length === 0) return 0;
  const sorted = items.slice().sort((a, b) => a.value - b.value);
  const totalWeight = sorted.reduce((s, i) => s + i.weight, 0);
  if (totalWeight <= 0) return sorted[Math.floor(sorted.length * q)].value;
  let acc = 0;
  for (const item of sorted) {
    acc += item.weight;
    if (acc >= totalWeight * q) return item.value;
  }
  return sorted[sorted.length - 1].value;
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
  weight: number;
  usedHr: boolean;
  heatAdjusted: boolean;
  isRace: boolean;
}

/**
 * Estimates VO2 max (mL/kg/min) for a single running session using:
 * - Daniels & Gilbert (1979) oxygen cost of running & exact race VDOT equation for races
 * - Swain et al. (1994) %HRR = %VO2R (VO2max = 3.5 + (VO2cost - 3.5) / %HRR) when HR is present
 * - Strict Firstbeat-style steady-run quality filters: excludes stop-and-go pauses (elapsed/moving > 1.16),
 *   steep trail climbs (> 25 m/km gain), very short non-race jogs (< 3 km / 15 min), and ultra-easy recovery shuffles
 * - Thermal cardiac-drift correction using HeatRunner's real WBGT when >= 20°C
 * - 2.5x weighting for Strava races (workout_type === 1), using Daniels race VDOT blended with HR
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
    act.elapsedTimeS / movingTimeS > 1.16
  ) {
    return { result: null, excluded: true };
  }

  // Filter steep/hilly runs where whole-run average pace & HR diverge from flat economy
  const elevGainM = Math.max(0, act.elevationGainM);
  const elevPerKm = distanceKm > 0.5 ? elevGainM / distanceKm : 0;
  if (elevPerKm > 25) {
    return { result: null, excluded: true };
  }

  // Mild rolling-hill grade equivalent for road runs (<= 25 m/km)
  const flatEqMeters = distanceKm * 1000 + Math.min(450, elevGainM * 4.5);
  const vMPerMin = flatEqMeters / Math.max(1, durationMin);

  // Exclude walking/cooldowns (< 135 m/min ~ 7:24/km) and GPS anomalies (> 365 m/min)
  if (vMPerMin < 135 || vMPerMin > 365) {
    return { result: null, excluded: true };
  }

  // Daniels & Gilbert (1979) submaximal oxygen cost of running (mL/kg/min)
  const vo2Cost = -4.6 + 0.182258 * vMPerMin + 0.000104 * vMPerMin * vMPerMin;
  if (!Number.isFinite(vo2Cost) || vo2Cost <= 16) {
    return { result: null, excluded: true };
  }

  const durWeight = Math.min(1.9, Math.max(0.65, durationMin / 35));
  const raceWeight = isRace ? 2.5 : 1.0;

  // For Strava races (workout_type === 1), compute exact Daniels-Gilbert race VDOT directly
  const raceVdot = isRace ? vo2Cost / danielsRaceFraction(durationMin) : null;

  if (act.avgHr != null && Number.isFinite(act.avgHr) && act.avgHr >= 105 && act.avgHr <= 220) {
    const heatAdjusted = act.wbgtC >= 20;
    const hrDriftBpm = heatAdjusted ? Math.min(10, (act.wbgtC - 20) * 0.65) : 0;
    const adjHr = act.avgHr - hrDriftBpm;
    const hrSpan = Math.max(95, estHrMaxBpm - estHrRestBpm);
    const rawHrr = (adjHr - estHrRestBpm) / hrSpan;

    // Exclude ultra-easy recovery shuffles where sympathetic HR noise overwhelms the curve
    if (!isRace && rawHrr < 0.58) {
      return { result: null, excluded: true };
    }

    const hrr = Math.max(0.58, Math.min(0.98, rawHrr));
    // Correct Swain et al. (1994) reserve equation: %HRR = %VO2R = (VO2cost - 3.5) / (VO2max - 3.5)
    const hrVo2Est = VO2_REST_ML_KG_MIN + (vo2Cost - VO2_REST_ML_KG_MIN) / hrr;
    const combinedEst =
      raceVdot != null && Number.isFinite(raceVdot) && raceVdot >= 26 && raceVdot <= 86
        ? raceVdot * 0.65 + hrVo2Est * 0.35
        : hrVo2Est;

    if (!Number.isFinite(combinedEst) || combinedEst < 26 || combinedEst > 85) {
      return { result: null, excluded: true };
    }

    // Slightly downweight interval-flagged workouts (Strava workout_type === 3) because rest jogs
    // inside a single Strava file artificially depress average speed while HR stays elevated.
    const workoutPenalty = act.workoutType === 3 ? 0.72 : 1.0;
    const heatConfidence = heatAdjusted ? 0.9 : 1.0;

    return {
      result: {
        vo2: combinedEst,
        weight: durWeight * raceWeight * workoutPenalty * heatConfidence,
        usedHr: true,
        heatAdjusted,
        isRace,
      },
      excluded: false,
    };
  }

  // Fallback without HR: only use races (exact Daniels VDOT)
  if (raceVdot != null && Number.isFinite(raceVdot) && raceVdot >= 26 && raceVdot <= 85) {
    return {
      result: {
        vo2: raceVdot,
        weight: durWeight * raceWeight * 0.75,
        usedHr: false,
        heatAdjusted: false,
        isRace: true,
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
  // Modest hill metabolic bonus (up to +22% for steep vertical gain relative to distance)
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

  // Calibrate HR ceiling from real Strava max_heartrate, guarded against easy-only logs
  // where max_heartrate never reached true peak.
  const maxHrValues = activities
    .map((a) => a.maxHr)
    .filter((v): v is number => v != null && Number.isFinite(v) && v >= 140 && v <= 225);
  const hrValues = activities
    .map((a) => a.avgHr)
    .filter((v): v is number => v != null && Number.isFinite(v) && v >= 100 && v <= 220);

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
      ? Math.round(Math.max(176, Math.min(206, percentile(hrValues, 0.96) * 1.1)))
      : 188;

  let estHrMaxBpm = avgHrFloorMax;
  let hrMaxSource: "strava_max" | "estimated" = "estimated";
  if (maxHrValues.length >= 3) {
    const rawP98 = Math.round(Math.max(168, Math.min(214, percentile(maxHrValues, 0.98))));
    // Ensure recorded max HR isn't unrealistically low compared to the runner's sustained avg HRs
    estHrMaxBpm =
      hrValues.length >= 5 && rawP98 < percentile(hrValues, 0.98) + 8
        ? Math.max(rawP98, avgHrFloorMax)
        : rawP98;
    hrMaxSource = "strava_max";
  }

  // Since Strava does not expose resting HR, use a conservative runner-fitness heuristic (48–54 bpm)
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

  // Build initial steady-state VO2 max anchor from the athlete's earliest qualifying runs
  // using a trimmed 70th percentile (p70) so whole-run warmup/stop/fatigue drag doesn't bias low,
  // while the top 5% are excluded to guard against GPS glitches.
  const allVo2Sorted = scoredItems
    .filter((s) => s.vo2Result !== null)
    .sort((a, b) => a.point.dateIso.localeCompare(b.point.dateIso));
  const seedPool = allVo2Sorted
    .slice(0, Math.min(18, allVo2Sorted.length))
    .map((s) => ({ value: s.vo2Result!.vo2, weight: s.vo2Result!.weight }));
  let vo2State: number | null = seedPool.length > 0 ? weightedPercentile(seedPool, 0.7) : null;
  const vo2Floor = vo2State != null ? Math.max(30, vo2State * 0.82) : 30;

  const ctlAlpha = 1 - Math.exp(-1 / CTL_TAU_DAYS);
  const atlAlpha = 1 - Math.exp(-1 / ATL_TAU_DAYS);
  const vo2AlphaUp = 1 - Math.exp(-1 / VO2_TAU_UP_DAYS);
  const vo2AlphaDown = 1 - Math.exp(-1 / VO2_TAU_DOWN_DAYS);

  let ctl = seedDailyLoad;
  let atl = seedDailyLoad;
  let restStreakDays = 0;
  let lastActivityDateIso: string | null = null;

  // Rolling 45-day observation buffer for trimmed steady-efficiency tracking
  const recentVo2Buf: Array<{ offset: number; value: number; weight: number }> = [];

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

    // Push today's qualifying observations into rolling buffer & drop stale (> 45d) entries
    const dayVo2Obs = vo2ObsByDate.get(dateIso);
    if (dayVo2Obs && dayVo2Obs.length > 0) {
      for (const o of dayVo2Obs) {
        recentVo2Buf.push({ offset, value: o.vo2, weight: o.weight });
      }
    }
    while (recentVo2Buf.length > 0 && offset - recentVo2Buf[0].offset > 45) {
      recentVo2Buf.shift();
    }

    if (dayVo2Obs && dayVo2Obs.length > 0) {
      // Compute trimmed upper-efficiency target (p70 after rejecting top 5% spikes when n >= 6)
      let targetVal: number;
      if (recentVo2Buf.length >= 6) {
        const vals = recentVo2Buf.map((r) => r.value).sort((a, b) => a - b);
        const cap = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.95))];
        const trimmed = recentVo2Buf.filter((r) => r.value <= cap);
        targetVal = weightedPercentile(trimmed.length > 0 ? trimmed : recentVo2Buf, 0.7);
      } else {
        targetVal = weightedPercentile(recentVo2Buf, 0.65);
      }

      if (vo2State === null) {
        vo2State = targetVal;
      } else {
        const obsWeight = dayVo2Obs.reduce((s, o) => s + o.weight, 0);
        const effectiveAlpha =
          targetVal >= vo2State
            ? Math.min(0.22, vo2AlphaUp * Math.min(2.6, Math.max(0.9, obsWeight)))
            : Math.min(0.16, vo2AlphaDown * Math.min(2.0, Math.max(0.8, obsWeight)));
        vo2State = vo2State + (targetVal - vo2State) * effectiveAlpha;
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
