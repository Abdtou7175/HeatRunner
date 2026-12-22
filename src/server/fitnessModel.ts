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
  elevationGainM: number;
  avgSpeedMs: number;
  avgHr: number | null;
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
): FitnessActivityPoint {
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

  return {
    id: act.id,
    name: act.name,
    sport: act.sport,
    dateIso: act.dateIso,
    distanceKm: Number(act.distanceKm.toFixed(1)),
    durationMin: Math.round(durationMin),
    elevationGainM: Math.round(elevGainM),
    avgHr: act.avgHr != null ? Math.round(act.avgHr) : null,
    wbgtC: Number(act.wbgtC.toFixed(1)),
    fitnessLoad,
    stimulusBand: classifyStimulusBand(fitnessLoad),
    loadSource,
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

  // Calibrate HR ceiling and baseline speeds strictly from the athlete's own log
  const hrValues = activities
    .map((a) => a.avgHr)
    .filter((v): v is number => v != null && Number.isFinite(v) && v >= 100 && v <= 220);
  const estHrMaxBpm =
    hrValues.length >= 5
      ? Math.round(Math.max(176, Math.min(204, percentile(hrValues, 0.96) * 1.1)))
      : 188;

  const runSpeeds = activities
    .filter((a) => a.sport === "running" && a.avgSpeedMs >= 1.5 && a.avgSpeedMs <= 7.0)
    .map((a) => a.avgSpeedMs);
  const rideSpeeds = activities
    .filter((a) => a.sport === "cycling" && a.avgSpeedMs >= 3.0 && a.avgSpeedMs <= 18.0)
    .map((a) => a.avgSpeedMs);
  const medianRunSpeedMs = runSpeeds.length >= 3 ? percentile(runSpeeds, 0.5) : 3.2;
  const medianRideSpeedMs = rideSpeeds.length >= 3 ? percentile(rideSpeeds, 0.5) : 7.5;

  const scoredActs = activities
    .filter((a) => a.dateIso >= warmupStartIso && a.dateIso <= endDateIso)
    .map((a) => scoreActivityFitnessLoad(a, estHrMaxBpm, medianRunSpeedMs, medianRideSpeedMs));

  const byDate = new Map<string, FitnessActivityPoint[]>();
  for (const act of scoredActs) {
    const list = byDate.get(act.dateIso);
    if (list) list.push(act);
    else byDate.set(act.dateIso, [act]);
  }

  // Seed initial CTL/ATL with the average daily load of the first 28 active-window days
  // so 2Y views don't artificially climb from zero when the athlete was already training
  let earlyLoadSum = 0;
  for (let i = 0; i < Math.min(28, windowDays + warmupDays); i++) {
    const dIso = addDaysIso(warmupStartIso, i);
    const dayActs = byDate.get(dIso) ?? [];
    for (const a of dayActs) earlyLoadSum += a.fitnessLoad;
  }
  const seedDailyLoad = earlyLoadSum / Math.max(1, Math.min(28, windowDays + warmupDays));

  const ctlAlpha = 1 - Math.exp(-1 / CTL_TAU_DAYS);
  const atlAlpha = 1 - Math.exp(-1 / ATL_TAU_DAYS);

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

    if (offset >= warmupDays) {
      timeline.push({
        dateIso,
        ctl: Number(ctl.toFixed(1)),
        atl: Number(atl.toFixed(1)),
        tsb: Number(tsb.toFixed(1)),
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

  for (const a of visibleActs) {
    bands[a.stimulusBand] += 1;
    totalDistanceKm += a.distanceKm;
    totalMin += a.durationMin;
    totalLoad += a.fitnessLoad;
    if (a.loadSource === "hr") hrCount += 1;
  }

  let peakCtl = 0;
  let peakCtlDateIso: string | null = null;
  for (const day of timeline) {
    if (day.ctl > peakCtl) {
      peakCtl = day.ctl;
      peakCtlDateIso = day.dateIso;
    }
  }

  const latest: FitnessDayPoint = timeline[timeline.length - 1] ?? {
    dateIso: endDateIso,
    ctl: 0,
    atl: 0,
    tsb: 0,
    dailyLoad: 0,
    restStreakDays: 0,
    activities: [],
  };
  const sevenDaysAgo = timeline[Math.max(0, timeline.length - 8)] ?? latest;
  const delta7dCtl = Number((latest.ctl - sevenDaysAgo.ctl).toFixed(1));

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
