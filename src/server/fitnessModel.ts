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

// VO2 max curve parameters — isolated-spike rejection + smooth zero-phase upper-envelope curve:
// - Keeps the athlete's learned (HR -> flat speed) regression slope to extrapolate every run.
// - Rejects isolated high-end glitch spikes (single outliers or optical HR pairs) relative to
//   their local neighborhood while keeping real peak clusters supported by peer runs.
// - Tracks the clean upper envelope smoothly both up and down with zero phase lag (calm
//   62nd-percentile anchor during sparse gaps, ramping up to ~94th percentile during dense blocks).
const VO2_REG_WINDOW_DAYS = 42;
const VO2_HALF_LIFE_DAYS = 18;
const VO2_KERNEL_SIGMA_DAYS = 17;
const VO2_SMOOTH_SIGMA_DAYS = 14;
const VO2_SPARSE_PERCENTILE = 0.62;
const VO2_DENSE_PERCENTILE = 0.94;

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
  startLat?: number | null;
  startLon?: number | null;
  startHour?: number | null;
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

function percentileLinear(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const pos = (sorted.length - 1) * Math.max(0, Math.min(1, p));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function weightedPercentile(items: Array<{ value: number; weight: number }>, p: number): number {
  if (items.length === 0) return 0;
  const sorted = items.slice().sort((a, b) => a.value - b.value);
  const totalW = sorted.reduce((sum, x) => sum + x.weight, 0);
  if (totalW <= 0) return sorted[sorted.length - 1].value;
  const target = totalW * Math.max(0, Math.min(1, p));
  let acc = 0;
  for (let i = 0; i < sorted.length; i++) {
    const prevAcc = acc;
    acc += sorted[i].weight;
    if (acc >= target) {
      if (i === 0) return sorted[0].value;
      const frac = (target - prevAcc) / Math.max(1e-6, sorted[i].weight);
      return sorted[i - 1].value + (sorted[i].value - sorted[i - 1].value) * Math.min(1, Math.max(0, frac));
    }
  }
  return sorted[sorted.length - 1].value;
}

/**
 * Computes a smooth, zero-phase outlier-trimmed upper-envelope curve from per-run VO2 dots:
 * 1. Drops isolated high spikes (lone glitches or small HR-dropout pairs) lacking peer support.
 * 2. Evaluates a Gaussian-weighted rolling upper percentile each day (calm during sparse gaps,
 *    tracking the clean upper edge during active training blocks both up and down).
 * 3. Applies a light symmetric Gaussian smoothing pass so the curve glides fluidly without lag.
 */
function computeVo2EnvelopeCurve(
  dots: Array<{ dayOffset: number; value: number }>,
  totalDays: number
): Array<number | null> {
  if (dots.length === 0 || totalDays <= 0) {
    return new Array<number | null>(Math.max(0, totalDays)).fill(null);
  }

  // Stage 1: isolated high-end spike rejection using local neighborhood peers
  const clean = dots.filter((p, idx) => {
    if (dots.length < 5) return true;
    const neighbors = dots
      .map((q, j) => ({ j, dist: Math.abs(q.dayOffset - p.dayOffset), v: q.value }))
      .filter((x) => x.j !== idx)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 11)
      .map((x) => x.v)
      .sort((a, b) => a - b);

    const med = percentileLinear(neighbors, 0.5);
    const q1 = percentileLinear(neighbors, 0.25);
    const q3 = percentileLinear(neighbors, 0.75);
    const iqr = Math.max(3.5, q3 - q1);
    const top2 = neighbors.length >= 2 ? neighbors[neighbors.length - 2] : neighbors[0];
    const top3 = neighbors.length >= 3 ? neighbors[neighbors.length - 3] : top2;

    if ((p.value > top2 + 4.5 && p.value > med + 6.5) || (p.value > top3 + 7.5 && p.value > q3 + 1.5 * iqr)) {
      return false;
    }
    if (p.value > med + 16) return false;
    return true;
  });

  const activeDots = clean.length > 0 ? clean : dots;

  // Stage 2: daily rolling adaptive upper-envelope target
  const raw = new Array<number>(totalDays);
  const inv2SigmaSq = 0.5 / (VO2_KERNEL_SIGMA_DAYS * VO2_KERNEL_SIGMA_DAYS);
  const maxKernelDist = VO2_KERNEL_SIGMA_DAYS * 3.1;

  for (let t = 0; t < totalDays; t++) {
    const items: Array<{ value: number; weight: number }> = [];
    let density = 0;
    for (let i = 0; i < activeDots.length; i++) {
      const dt = t - activeDots[i].dayOffset;
      if (Math.abs(dt) > maxKernelDist) continue;
      const w = Math.exp(-(dt * dt) * inv2SigmaSq);
      if (w > 0.01) {
        items.push({ value: activeDots[i].value, weight: w });
        density += w;
      }
    }

    const near = activeDots
      .slice()
      .sort((a, b) => Math.abs(a.dayOffset - t) - Math.abs(b.dayOffset - t))
      .slice(0, Math.min(6, activeDots.length))
      .map((x) => x.value);
    const sparseAnchor = percentileLinear(near, VO2_SPARSE_PERCENTILE);

    if (items.length === 0 || density < 0.75) {
      raw[t] = sparseAnchor;
    } else {
      const p =
        VO2_SPARSE_PERCENTILE +
        Math.min(1, Math.max(0, (density - 1.2) / 3.0)) *
          (VO2_DENSE_PERCENTILE - VO2_SPARSE_PERCENTILE);
      const denseVal = weightedPercentile(items, p);
      const blend = Math.min(1, Math.max(0, (density - 0.75) / 1.5));
      raw[t] = sparseAnchor * (1 - blend) + denseVal * blend;
    }
  }

  // Stage 3: symmetric zero-phase Gaussian smoothing pass
  const smooth = new Array<number | null>(totalDays);
  const rad = Math.ceil(VO2_SMOOTH_SIGMA_DAYS * 3);
  const inv2SmoothSq = 0.5 / (VO2_SMOOTH_SIGMA_DAYS * VO2_SMOOTH_SIGMA_DAYS);
  for (let t = 0; t < totalDays; t++) {
    let num = 0;
    let den = 0;
    const lo = Math.max(0, t - rad);
    const hi = Math.min(totalDays - 1, t + rad);
    for (let u = lo; u <= hi; u++) {
      const d = t - u;
      const w = Math.exp(-(d * d) * inv2SmoothSq);
      num += raw[u] * w;
      den += w;
    }
    smooth[t] = den > 0 ? Math.max(24, Math.min(86, num / den)) : null;
  }

  return smooth;
}

/**
 * Firstbeat-inspired robust regression + clean upper-band extrapolation:
 * 1. Fits a Bayesian-ridge slope (m/min per bpm) across recent (HR, flat speed) pairs so
 *    easy aerobic runs anchor the curve instead of lowering VO2 max.
 * 2. Computes each run's efficiency intercept (a_i = v_i - slope * hr_i), applies IQR upper-outlier
 *    rejection to strip rare optical HR/GPS glitches (like 68-70 spikes), and picks the
 *    time-weighted 80th percentile of clean efficiency intercepts — so tired/hot/warmup runs
 *    below the band never pull VO2 max down toward the middle.
 * 3. Extrapolates straight to HRmax: vMax = a_clean + slope * HRmax -> Daniels oxygen cost.
 */
function fitFirstbeatRegression(
  obs: Array<{ hr: number; vMPerMin: number; weight: number; paceFloor: number }>,
  hrMax: number,
  hrRestPrior: number
): { intercept: number; slope: number; vo2Max: number; maxPaceFloor: number } {
  let wSum = 0;
  let hrSum = 0;
  let vSum = 0;
  for (let i = 0; i < obs.length; i++) {
    const w = obs[i].weight;
    wSum += w;
    hrSum += w * obs[i].hr;
    vSum += w * obs[i].vMPerMin;
  }
  const safeWSum = Math.max(1e-6, wSum);
  const hrMean = hrSum / safeWSum;
  const vMean = vSum / safeWSum;

  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < obs.length; i++) {
    const w = obs[i].weight;
    const dh = obs[i].hr - hrMean;
    sxx += w * dh * dh;
    sxy += w * dh * (obs[i].vMPerMin - vMean);
  }

  // Prior slope from centroid down to (hrRestPrior, 0 m/min) — keeps narrow-HR spans sane
  const priorSlope = Math.max(1.0, Math.min(2.6, vMean / Math.max(55, hrMean - hrRestPrior)));
  const avgW = safeWSum / Math.max(1, obs.length);
  const lambda = 900 * avgW;
  const rawSlope = (sxy + lambda * priorSlope) / (sxx + lambda);
  const slope = Math.max(
    priorSlope * 0.72,
    Math.min(priorSlope * 1.32, Math.max(0.9, Math.min(3.0, rawSlope)))
  );

  // Convert each run to its individual VO2max-extrapolated efficiency intercept (v - slope * hr)
  const interceptItems = obs.map((o) => ({
    value: o.vMPerMin - slope * o.hr,
    weight: o.weight,
    paceFloor: o.paceFloor,
  }));

  // Strip isolated high-end optical/GPS glitches when we have enough samples
  let cleanItems = interceptItems;
  if (interceptItems.length >= 4) {
    const vals = interceptItems.map((x) => x.value).sort((a, b) => a - b);
    const q1 = percentile(vals, 0.25);
    const q3 = percentile(vals, 0.75);
    const iqr = Math.max(8, q3 - q1);
    const upperFence = q3 + 1.25 * iqr;
    const filtered = interceptItems.filter((x) => x.value <= upperFence);
    if (filtered.length >= 3) cleanItems = filtered;
  }

  // Smooth upper-edge target: 88th percentile when well-sampled (>= 5 runs), median when sparse
  const targetP = cleanItems.length >= 5 ? 0.88 : cleanItems.length >= 4 ? 0.72 : 0.5;
  const intercept = weightedPercentile(
    cleanItems.map((x) => ({ value: x.value, weight: x.weight })),
    targetP
  );

  const vMax = Math.max(140, Math.min(430, intercept + slope * hrMax));
  const rawVo2 = danielsVo2Cost(vMax);
  const maxPaceFloor = obs.reduce((m, o) => Math.max(m, o.paceFloor), 0);
  const vo2Max = Math.max(24, Math.min(86, rawVo2));

  return { intercept, slope, vo2Max, maxPaceFloor };
}

/**
 * Exact Daniels & Gilbert (1979) sustainable fraction of VO2 max for an all-out race of duration t (minutes).
 */
function danielsRaceFraction(durationMin: number): number {
  const t = Math.max(4, Math.min(300, durationMin));
  return 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t);
}

/**
 * Exact Daniels & Gilbert (1979) oxygen cost of running at velocity v (m/min).
 */
function danielsVo2Cost(vMPerMin: number): number {
  return -4.6 + 0.182258 * vMPerMin + 0.000104 * vMPerMin * vMPerMin;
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
  vMPerMin: number;
  avgHr: number | null;
  pctHrMax: number | null;
  weight: number;
  usedHr: boolean;
  heatAdjusted: boolean;
  isRace: boolean;
}

/**
 * Extracts and validates clean (HR, flat-equivalent speed, Daniels paceFloor) telemetry
 * for a single running session so the rolling Firstbeat linear regression can extrapolate
 * it to HRmax (rather than scoring easy runs as "low VO2 max").
 *
 * Initial per-run VO2 estimate uses a resting-anchor extrapolation fallback and is refined
 * during the timeline pass using the athlete's own learned (HR -> speed) regression slope.
 */
function extractRunVo2Sample(
  act: FitnessInputActivity,
  estHrMaxBpm: number,
  hrRestPrior: number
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

  // Conservative grade-equivalent flat velocity from exact distance, elevation & moving duration
  const baseMeters = distanceKm * 1000;
  const flatEqMeters = baseMeters + Math.min(400, elevGainM * 3.5);
  const vMPerMin = flatEqMeters / Math.max(1, durationMin);

  // Exclude walking/cooldowns (< 140 m/min ~ 7:08/km) and GPS anomalies (> 365 m/min)
  if (vMPerMin < 140 || vMPerMin > 365) {
    return { result: null, excluded: true };
  }

  // Daniels & Gilbert (1979) submaximal oxygen cost of running (mL/kg/min)
  const vo2Cost = danielsVo2Cost(vMPerMin);
  if (!Number.isFinite(vo2Cost) || vo2Cost <= 16) {
    return { result: null, excluded: true };
  }

  // Unbreakable physics floor from raw pace & duration (even if HR sensor spikes or max HR is low!)
  const paceFloor = vo2Cost / danielsRaceFraction(durationMin);
  if (!Number.isFinite(paceFloor) || paceFloor < 22 || paceFloor > 88) {
    return { result: null, excluded: true };
  }

  const durWeight = Math.min(1.8, Math.max(0.7, durationMin / 35));
  const hasValidHr =
    act.avgHr != null && Number.isFinite(act.avgHr) && act.avgHr >= 105 && act.avgHr <= 220;
  const avgHr = hasValidHr ? (act.avgHr as number) : null;
  const pctHrMax = avgHr != null ? avgHr / estHrMaxBpm : null;

  // Reject optical HR dropouts (< 68% HRmax) unless raw pace itself proves a high VDOT
  if (pctHrMax != null && pctHrMax < 0.68) {
    if (isRace || (paceFloor >= 44 && durationMin >= 18)) {
      return {
        result: {
          vo2: paceFloor,
          paceFloor,
          vMPerMin,
          avgHr: null,
          pctHrMax,
          weight: durWeight * (isRace ? 2.0 : 0.65),
          usedHr: false,
          heatAdjusted: false,
          isRace,
        },
        excluded: false,
      };
    }
    return { result: null, excluded: true };
  }

  // Initial resting-anchor extrapolation estimate (replaced with athlete's learned regression slope in pass 2)
  let initEst = paceFloor;
  if (avgHr != null && pctHrMax != null) {
    const clampedHr = Math.min(estHrMaxBpm * 0.99, avgHr);
    const slope0 = Math.max(0.85, Math.min(3.2, vMPerMin / Math.max(55, clampedHr - hrRestPrior)));
    const vMax0 = Math.max(140, Math.min(430, vMPerMin + slope0 * (estHrMaxBpm - clampedHr)));
    initEst = Math.max(paceFloor, Math.min(86, danielsVo2Cost(vMax0)));
  }

  if (isRace) {
    return {
      result: {
        vo2: Math.min(86, initEst),
        paceFloor,
        vMPerMin,
        avgHr: pctHrMax != null && pctHrMax >= 0.7 ? avgHr : null,
        pctHrMax,
        weight: durWeight * 2.0,
        usedHr: avgHr != null && pctHrMax != null && pctHrMax >= 0.7,
        heatAdjusted: false,
        isRace: true,
      },
      excluded: false,
    };
  }

  if (avgHr != null && pctHrMax != null) {
    // Down-weight interval sessions (workout_type === 3) since rest jogs dilute avg pace/HR
    const workoutPenalty = act.workoutType === 3 ? 0.45 : 1.0;
    // Steady aerobic-to-threshold efforts (72%–94% HRmax) are cleanest for regression anchoring
    const zoneBonus = pctHrMax >= 0.72 && pctHrMax <= 0.94 ? 1.15 : 0.85;

    return {
      result: {
        vo2: initEst,
        paceFloor,
        vMPerMin,
        avgHr,
        pctHrMax,
        weight: durWeight * workoutPenalty * zoneBonus,
        usedHr: true,
        heatAdjusted: false,
        isRace: false,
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
        vMPerMin,
        avgHr: null,
        pctHrMax: null,
        weight: durWeight * 0.65,
        usedHr: false,
        heatAdjusted: false,
        isRace: false,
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
  const vo2Eval = extractRunVo2Sample(act, estHrMaxBpm, estHrRestBpm);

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
      startLat: act.startLat ?? null,
      startLon: act.startLon ?? null,
      startHour: act.startHour ?? null,
      avgSpeedMs: act.avgSpeedMs > 0 ? Number(act.avgSpeedMs.toFixed(3)) : null,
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
    // Reject isolated optical cadence-lock spikes:
    // With >= 10 runs, require at least 3 readings within 10 bpm of the top (stops 2 spikes from hijacking HRmax).
    const top1 = maxHrValues[maxHrValues.length - 1];
    const top2 = maxHrValues[maxHrValues.length - 2];
    let cleanMax = top1 - top2 > 12 ? top2 : top1;
    if (maxHrValues.length >= 10) {
      const top3 = maxHrValues[maxHrValues.length - 3];
      if (top1 - top3 >= 8) {
        cleanMax = top2 - top3 >= 8 ? top3 : top2;
      }
    }
    // Trust clean Strava max_heartrate; only nudge up if an actual run's avgHr exceeded it.
    const highestAvgHr = hrValues.length > 0 ? Math.max(...hrValues) : 0;
    const chosen = Math.round(Math.max(168, Math.min(215, cleanMax)));
    estHrMaxBpm = highestAvgHr > chosen ? Math.round(Math.min(215, highestAvgHr + 2)) : chosen;
    hrMaxSource = "strava_max";
  }

  // Gentle resting-HR baseline heuristic (only used as Bayesian slope prior when HR spread is narrow)
  const estHrRestBpm =
    medianRunSpeedMs >= 3.9 ? 46 : medianRunSpeedMs >= 3.45 ? 49 : medianRunSpeedMs >= 3.0 ? 52 : 55;

  const scoredItems = activities
    .filter((a) => a.dateIso >= warmupStartIso && a.dateIso <= endDateIso)
    .map((a) =>
      scoreActivityFitnessLoad(a, estHrMaxBpm, estHrRestBpm, medianRunSpeedMs, medianRideSpeedMs)
    );

  const scoredActs = scoredItems.map((s) => s.point);
  const byDate = new Map<string, FitnessActivityPoint[]>();
  const vo2ObsByDate = new Map<string, Array<{ obs: RunVo2Result; point: FitnessActivityPoint }>>();
  let visibleVo2Excluded = 0;

  for (const item of scoredItems) {
    const act = item.point;
    const list = byDate.get(act.dateIso);
    if (list) list.push(act);
    else byDate.set(act.dateIso, [act]);

    if (item.vo2Result) {
      const vList = vo2ObsByDate.get(act.dateIso);
      const pair = { obs: item.vo2Result, point: act };
      if (vList) vList.push(pair);
      else vo2ObsByDate.set(act.dateIso, [pair]);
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

  // Baseline VO2 anchor (median of earliest IQR-trimmed runs) solely to stop extreme
  // initial optical HR glitches (e.g., 68-70) from skewing the learned (HR -> speed) slope.
  const allVo2Sorted = scoredItems
    .filter((s) => s.vo2Result !== null)
    .sort((a, b) => a.point.dateIso.localeCompare(b.point.dateIso));
  const rawEarlyVals = allVo2Sorted
    .slice(0, Math.min(10, allVo2Sorted.length))
    .map((s) => s.vo2Result!.vo2)
    .sort((a, b) => a - b);
  let earlyTrimmed = rawEarlyVals;
  if (rawEarlyVals.length >= 4) {
    const q1 = percentile(rawEarlyVals, 0.25);
    const q3 = percentile(rawEarlyVals, 0.75);
    const iqr = Math.max(4, q3 - q1);
    const filt = rawEarlyVals.filter((v) => v <= q3 + 1.2 * iqr);
    if (filt.length >= 2) earlyTrimmed = filt;
  }
  const slopeRefVo2: number | null = earlyTrimmed.length > 0 ? percentile(earlyTrimmed, 0.5) : null;

  const ctlAlpha = 1 - Math.exp(-1 / CTL_TAU_DAYS);
  const atlAlpha = 1 - Math.exp(-1 / ATL_TAU_DAYS);
  const vo2DecayRate = Math.LN2 / VO2_HALF_LIFE_DAYS;

  let ctl = seedDailyLoad;
  let atl = seedDailyLoad;
  let restStreakDays = 0;
  let lastActivityDateIso: string | null = null;
  const regBuf: Array<{
    offset: number;
    hr: number;
    vMPerMin: number;
    weight: number;
    paceFloor: number;
  }> = [];
  const extractedVo2Dots: Array<{ dayOffset: number; value: number }> = [];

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

    // Keep rolling slope window (retain last 4 clean runs across sparse gaps)
    while (regBuf.length > 4 && offset - regBuf[0].offset > VO2_REG_WINDOW_DAYS) {
      regBuf.shift();
    }

    // Pass 1: estimate each run's extrapolated VO2 dot using the athlete's learned (HR -> speed) slope.
    // All valid run dots are kept for chart display; isolated glitches are excluded from the slope fit.
    const dayPairs = vo2ObsByDate.get(dateIso);
    if (dayPairs && dayPairs.length > 0) {
      for (const { obs } of dayPairs) {
        if (obs.avgHr != null) {
          if (slopeRefVo2 != null && obs.vo2 > slopeRefVo2 + 14) {
            continue;
          }
          regBuf.push({
            offset,
            hr: Math.min(estHrMaxBpm * 0.99, obs.avgHr),
            vMPerMin: obs.vMPerMin,
            weight: obs.weight,
            paceFloor: obs.paceFloor,
          });
        }
      }

      let learnedSlope: number | null = null;
      if (regBuf.length > 0) {
        const slopeObs = regBuf.filter((e) => offset - e.offset <= 90);
        const fitObs = (slopeObs.length >= 2 ? slopeObs : regBuf).map((e) => ({
          hr: e.hr,
          vMPerMin: e.vMPerMin,
          weight: e.weight * Math.exp(-(offset - e.offset) * vo2DecayRate),
          paceFloor: e.paceFloor,
        }));
        learnedSlope = fitFirstbeatRegression(fitObs, estHrMaxBpm, estHrRestBpm).slope;
      }

      for (const { obs, point } of dayPairs) {
        let estVal: number;
        if (obs.avgHr != null && learnedSlope != null) {
          const clampedHr = Math.min(estHrMaxBpm * 0.99, obs.avgHr);
          const vMaxI = Math.max(140, Math.min(430, obs.vMPerMin + learnedSlope * (estHrMaxBpm - clampedHr)));
          estVal = Math.max(obs.paceFloor, Math.min(86, danielsVo2Cost(vMaxI)));
        } else if (obs.avgHr != null) {
          estVal = obs.vo2;
        } else {
          estVal = obs.paceFloor;
        }
        const rounded = Number(estVal.toFixed(1));
        point.runVo2Est = rounded;
        extractedVo2Dots.push({ dayOffset: offset, value: estVal });
      }
    }

    if (offset >= warmupDays) {
      timeline.push({
        dateIso,
        ctl: Number(ctl.toFixed(1)),
        atl: Number(atl.toFixed(1)),
        tsb: Number(tsb.toFixed(1)),
        vo2Max: null,
        dailyLoad: Math.round(dailyLoad),
        restStreakDays,
        activities: dayActs,
      });
    }
  }

  // Pass 2: compute the smooth, zero-phase outlier-trimmed upper-envelope curve over all run dots
  const vo2Curve = computeVo2EnvelopeCurve(extractedVo2Dots, totalSimDays);
  for (let i = 0; i < timeline.length; i++) {
    const val = vo2Curve[warmupDays + i];
    timeline[i].vo2Max = val !== null ? Number(val.toFixed(1)) : null;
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
