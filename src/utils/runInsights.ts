import type {
  CalibrationResult,
  DisciplineMode,
  EnrichResponse,
  MatrixRow,
  RouteSegment,
  SimulateResponse,
  SimulatedSegment,
} from "../types/telemetry";
import { formatHourClock } from "./timezone";
import { analyzeRouteGeometry, type LegSummaryStats } from "./routeGeometry";

export interface StruggleWindow {
  startKm: number;
  endKm: number;
  startIdx: number;
  endIdx: number;
  meanWbgt: number;
  peakWbgt: number;
  meanSNet: number;
  meanVApp: number;
  dominantSurface: string;
  deadzoneSegments: number;
  meanGradePct: number;
  reason: string;
}

export interface QuarterSplit {
  label: string;
  kmRange: string;
  meanWbgt: number;
  meanSNet: number;
  meanVApp: number;
  meanTa: number;
  deadzones: number;
}

export interface TimingRecommendation {
  currentHour: number;
  currentWbgt: number;
  currentDrift: number;
  bestDaylightHour: number;
  bestDaylightWbgt: number;
  bestDaylightDrift: number;
  bestAnyHour: number;
  bestAnyWbgt: number;
  bestAnyDrift: number;
  alreadyOptimal: boolean;
  wbgtSavingsDaylight: number;
  driftSavingsDaylight: number;
  wbgtSavingsAny: number;
  saferPaceRow: MatrixRow | null;
  saferPaceWbgt: number | null;
  saferPaceDrift: number | null;
  verdictTitle: string;
  verdictDetail: string;
}

export interface RunOverviewAnalysis {
  severityTier: "COMPENSABLE" | "MODERATE DRIFT" | "HIGH HEAT STRAIN" | "UNCOMPENSABLE";
  headline: string;
  executiveNarrative: string;
  primaryDriverLabel: string;
  primaryDriverDetail: string;
  totalKm: number;
  totalCoreRiseC: number;
  radiantDeltaC: number;
  heatGainW: number;
  evapCeilingW: number;
  evapUtilizationPct: number;
  struggleZone: StruggleWindow;
  reliefZone: StruggleWindow;
  worstSegment: SimulatedSegment;
  quarters: QuarterSplit[];
  outAndBackSplit: {
    turnaroundKm: number;
    outbound: LegSummaryStats;
    returnLeg: LegSummaryStats;
  } | null;
  timing: TimingRecommendation;
  recommendations: Array<{
    title: string;
    detail: string;
  }>;
}

function dominantSurfaceName(segs: SimulatedSegment[]): string {
  const counts: Record<string, number> = {};
  for (const s of segs) {
    const key = s.surface || "asphalt";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  let best = "asphalt";
  let bestCount = -1;
  for (const [k, v] of Object.entries(counts)) {
    if (v > bestCount) {
      best = k;
      bestCount = v;
    }
  }
  return best.replace(/_/g, " ");
}

function summarizeWindow(
  segs: SimulatedSegment[],
  rawSegs: RouteSegment[],
  startIdx: number,
  endIdx: number,
  isRelief: boolean
): StruggleWindow {
  const slice = segs.slice(startIdx, endIdx + 1);
  const n = Math.max(1, slice.length);
  let sumW = 0;
  let peakW = -Infinity;
  let sumS = 0;
  let sumVa = 0;
  let sumDeltaTg = 0;
  let sumGrade = 0;
  let dzCount = 0;
  let sumEleChange = 0;

  for (let i = 0; i < slice.length; i++) {
    const s = slice[i];
    const r = rawSegs[startIdx + i];
    sumW += s.wbgt_eff;
    if (s.wbgt_eff > peakW) peakW = s.wbgt_eff;
    sumS += s.s_net_w;
    sumVa += s.v_app_ms;
    sumDeltaTg += s.tg_c - s.ta_c;
    dzCount += s.deadzone ? 1 : 0;
    if (r) {
      sumGrade += r.grade * 100;
      if (i > 0 && rawSegs[startIdx + i - 1]) {
        sumEleChange += r.ele - rawSegs[startIdx + i - 1].ele;
      }
    }
  }

  const meanWbgt = Number((sumW / n).toFixed(1));
  const meanSNet = Math.round(sumS / n);
  const meanVApp = Number((sumVa / n).toFixed(2));
  const meanDeltaTg = Number((sumDeltaTg / n).toFixed(1));
  const meanGradePct = Number((sumGrade / n).toFixed(1));
  const domSurf = dominantSurfaceName(slice);

  let reason: string;
  if (isRelief) {
    const factors: string[] = [];
    if (meanVApp >= 3.2) factors.push(`strong ${meanVApp} m/s apparent airflow accelerated sweat evaporation`);
    if (meanGradePct <= -0.5) factors.push(`downhill gradient lowered metabolic heat output`);
    if (meanDeltaTg <= 2.5) factors.push(`low solar globe rise (+${meanDeltaTg}°C) kept dry radiant gain mild`);
    if (factors.length === 0) {
      factors.push(`lower radiant load on ${domSurf} with steady convective cooling`);
    }
    reason = factors.join(" and ").replace(/^./, (c) => c.toUpperCase()) + ".";
  } else {
    const factors: string[] = [];
    if (dzCount > 0) {
      factors.push(
        `tailwind matching reduced cooling wind to ${meanVApp} m/s across ${dzCount} dead-zone segment${dzCount > 1 ? "s" : ""}`
      );
    } else if (meanVApp < 1.6) {
      factors.push(`sheltered airflow (${meanVApp} m/s) slowed convective cooling`);
    }
    if (meanGradePct >= 1.2 || sumEleChange >= 6) {
      factors.push(`sustained +${meanGradePct}% climb spiked internal metabolic heat`);
    }
    if (meanDeltaTg >= 4.0) {
      factors.push(`direct sun on ${domSurf} drove globe heat +${meanDeltaTg}°C above air temp`);
    }
    if (factors.length === 0) {
      factors.push(`peak combined solar zenith, ambient temperature, and metabolic effort`);
    }
    reason = factors.join("; ").replace(/^./, (c) => c.toUpperCase()) + ".";
  }

  return {
    startKm: Number(((startIdx * 50) / 1000).toFixed(2)),
    endKm: Number((((endIdx + 1) * 50) / 1000).toFixed(2)),
    startIdx,
    endIdx,
    meanWbgt,
    peakWbgt: Number(peakW.toFixed(1)),
    meanSNet,
    meanVApp,
    dominantSurface: domSurf,
    deadzoneSegments: dzCount,
    meanGradePct,
    reason,
  };
}

export function analyzeRunOverview(params: {
  simData: SimulateResponse;
  enrichData: EnrichResponse | null;
  segments: RouteSegment[];
  calibration: CalibrationResult | null;
  mode: DisciplineMode;
  startHour: number;
  targetSpeedMs: number;
  dateIso: string;
  tzLabel: string;
}): RunOverviewAnalysis {
  const { simData, enrichData, segments, calibration, mode, startHour, targetSpeedMs, dateIso, tzLabel } =
    params;
  const s = simData.summary;
  const segs = simData.segments;
  const n = segs.length;
  const totalKm = Number(((n * 50) / 1000).toFixed(1));
  const totalCoreRiseC = Number(((s.mean_core_drift_c_hr * s.est_duration_min) / 60).toFixed(2));
  const radiantDeltaC = Number((s.mean_tg_c - s.ta_mean_c).toFixed(1));
  const heatGainW = s.mean_h_prod_w + s.mean_r_plus_c_w;
  const evapUtilizationPct = Math.min(
    100,
    Math.round((Math.max(0, heatGainW) / Math.max(1, s.mean_e_max_w)) * 100)
  );

  // 1. Severity Tier
  const personalThresh = calibration?.calibrated ? calibration.personal_wbgt_threshold_c ?? 28 : 28;
  let severityTier: RunOverviewAnalysis["severityTier"];
  if (s.mean_s_net_w > 75 || s.peak_wbgt_c >= Math.max(30.5, personalThresh + 2)) {
    severityTier = "UNCOMPENSABLE";
  } else if (s.mean_s_net_w > 20 || s.peak_wbgt_c >= personalThresh - 0.5 || s.mean_core_drift_c_hr >= 0.7) {
    severityTier = "HIGH HEAT STRAIN";
  } else if (s.mean_wbgt_c >= 21 || s.mean_core_drift_c_hr >= 0.35) {
    severityTier = "MODERATE DRIFT";
  } else {
    severityTier = "COMPENSABLE";
  }

  // 2. Primary Limiting Driver
  const radiantScore = Math.max(0, radiantDeltaC * 6 + (s.mean_ghi_wm2 - 250) * 0.04);
  const humidityScore = Math.max(0, (s.rh_mean_pct - 45) * 0.8 + (s.td_mean_c - 15) * 2.5 + (heatGainW > s.mean_e_max_w ? 30 : 0));
  const deadzoneRatio = s.deadzone_count / Math.max(1, n);
  const windScore = deadzoneRatio * 180 + Math.max(0, 2.2 - s.v_app_mean_ms) * 18;
  const ambientMetaScore = Math.max(0, (s.ta_mean_c - 26) * 3.5 + (s.ele_gain_m / Math.max(1, totalKm)) * 0.4);

  let primaryDriverLabel = "Balanced Thermal Load";
  let primaryDriverDetail = "";
  const maxDriver = Math.max(radiantScore, humidityScore, windScore, ambientMetaScore);

  if (severityTier === "COMPENSABLE" && maxDriver < 22) {
    primaryDriverLabel = "Sustainable Cooling Equilibrium";
    primaryDriverDetail = `Airflow (${s.v_app_mean_ms} m/s) and vapor pressure deficit (${s.vpd_mean_kpa} kPa) gave your body ${s.mean_e_max_w} W of evaporative capacity—more than enough to dump the ${heatGainW} W of metabolic and dry heat load.`;
  } else if (maxDriver === humidityScore) {
    primaryDriverLabel = "Evaporative Humidity Ceiling";
    primaryDriverDetail = `Elevated dew point (${s.td_mean_c}°C) and ${s.rh_mean_pct}% relative humidity narrowed the vapor gradient, capping sweat evaporation at ${s.mean_e_max_w} W against ${heatGainW} W of heat gain.`;
  } else if (maxDriver === windScore && (s.deadzone_count > 0 || s.v_app_mean_ms < 2.5)) {
    primaryDriverLabel = "Tailwind Airflow Collapse";
    primaryDriverDetail = `Moving at target pace matched the wind vector across ${s.deadzone_count} segment${s.deadzone_count === 1 ? "" : "s"}, collapsing relative airflow down to ${s.v_app_min_ms} m/s and stalling sweat evaporation.`;
  } else if (maxDriver === radiantScore && s.mean_ghi_wm2 > 150) {
    primaryDriverLabel = "Solar & Pavement Radiant Load";
    primaryDriverDetail = `Direct solar load (${s.mean_ghi_wm2} W/m² GHI, ${s.dni_mean_wm2} W/m² DNI) drove Black Globe temperature to ${s.mean_tg_c}°C (+${radiantDeltaC}°C hotter than the ${s.ta_mean_c}°C air temperature).`;
  } else {
    primaryDriverLabel = "Ambient Heat & Effort Load";
    primaryDriverDetail = `${s.ta_mean_c}°C ambient air paired with ${s.mean_h_prod_w} W of internal metabolic heat (plus +${s.ele_gain_m} m climbing) kept thermoregulatory demand elevated throughout the ${s.est_duration_min}-minute effort.`;
  }

  // 3. Headline + Executive Narrative
  const activityNoun = mode === "running" ? "run" : "ride";
  let headline: string;
  if (severityTier === "UNCOMPENSABLE") {
    headline = `Uncompensable Heat Stress — ${primaryDriverLabel} Forced Core Drift`;
  } else if (severityTier === "HIGH HEAT STRAIN") {
    headline = `High Thermal Strain — ${primaryDriverLabel} Pressed Cooling Limits`;
  } else if (severityTier === "MODERATE DRIFT") {
    headline = `Manageable Heat Load — ${primaryDriverLabel} Drove Steady Sweat Loss`;
  } else {
    headline = `Compensable Conditions — Efficient Heat Dissipation Across the ${activityNoun === "run" ? "Run" : "Ride"}`;
  }

  const biometricSuffix =
    s.hr_mean_bpm != null && s.cadence_mean != null
      ? ` Recorded heart rate averaged ${s.hr_mean_bpm} bpm (peak ${s.hr_max_bpm} bpm) at ${s.cadence_mean} ${mode === "cycling" ? "rpm" : "spm"} cadence.`
      : s.hr_mean_bpm != null
        ? ` Recorded heart rate averaged ${s.hr_mean_bpm} bpm (peak ${s.hr_max_bpm} bpm).`
        : s.cadence_mean != null
          ? ` Recorded cadence averaged ${s.cadence_mean} ${mode === "cycling" ? "rpm" : "spm"}.`
          : "";

  const executiveNarrative =
    `Across this ${totalKm} km ${activityNoun} on ${dateIso} starting at ${formatHourClock(startHour)} ${tzLabel}, ambient air averaged ${s.ta_mean_c}°C (${s.rh_mean_pct}% RH, ${s.td_mean_c}°C dew point), ` +
    (s.mean_ghi_wm2 > 120
      ? `but solar exposure raised effective radiant globe temperature to ${s.mean_tg_c}°C—producing a mean ${s.mean_wbgt_c}°C WBGT (peaking at ${s.peak_wbgt_c}°C). `
      : `yielding a mean ${s.mean_wbgt_c}°C WBGT (peaking at ${s.peak_wbgt_c}°C) with low solar radiation. `) +
    (s.mean_s_net_w > 12
      ? `Your metabolic heat (${s.mean_h_prod_w} W) plus dry environmental heat (${s.mean_r_plus_c_w > 0 ? "+" : ""}${s.mean_r_plus_c_w} W) left +${s.mean_s_net_w} W of net stored heat, predicting +${totalCoreRiseC}°C of core temperature rise and ${s.total_fluid_loss_l} L of total sweat loss over ${s.est_duration_min} minutes.`
      : `With ${s.mean_e_max_w} W of evaporative cooling capacity vs. ${heatGainW} W of total thermal load, your body stayed close to thermal equilibrium (+${totalCoreRiseC}°C estimated core rise) while losing ${s.total_fluid_loss_l} L of sweat over ${s.est_duration_min} minutes.`) +
    biometricSuffix;

  // 4. Spatial Struggle & Relief Windows
  const winLen = Math.max(1, Math.min(8, Math.floor(n / 6))); // ~400m rolling window on typical routes
  let bestStruggleStart = 0;
  let maxStruggleScore = -Infinity;
  let bestReliefStart = 0;
  let minReliefScore = Infinity;

  for (let i = 0; i <= n - winLen; i++) {
    let scoreSum = 0;
    for (let j = 0; j < winLen; j++) {
      const seg = segs[i + j];
      scoreSum += seg.wbgt_eff * 12 + seg.s_net_w * 0.45 + (seg.deadzone ? 25 : 0);
    }
    const avgScore = scoreSum / winLen;
    if (avgScore > maxStruggleScore) {
      maxStruggleScore = avgScore;
      bestStruggleStart = i;
    }
    if (avgScore < minReliefScore) {
      minReliefScore = avgScore;
      bestReliefStart = i;
    }
  }

  const struggleZone = summarizeWindow(segs, segments, bestStruggleStart, bestStruggleStart + winLen - 1, false);
  const reliefZone = summarizeWindow(segs, segments, bestReliefStart, bestReliefStart + winLen - 1, true);

  let worstSegment = segs[0];
  for (const seg of segs) {
    if (seg.wbgt_eff + seg.s_net_w * 0.03 > worstSegment.wbgt_eff + worstSegment.s_net_w * 0.03) {
      worstSegment = seg;
    }
  }

  const routeGeom = analyzeRouteGeometry(segs, false);
  const outAndBackSplit =
    routeGeom.isOutAndBack &&
    routeGeom.turnaroundKm !== null &&
    routeGeom.outboundStats &&
    routeGeom.returnStats
      ? {
          turnaroundKm: routeGeom.turnaroundKm,
          outbound: routeGeom.outboundStats,
          returnLeg: routeGeom.returnStats,
        }
      : null;

  // 5. Quarter Progression
  const quarters: QuarterSplit[] = [0, 1, 2, 3].map((q) => {
    const i0 = Math.floor((q * n) / 4);
    const i1 = Math.max(i0 + 1, Math.floor(((q + 1) * n) / 4));
    const slice = segs.slice(i0, i1);
    const len = Math.max(1, slice.length);
    const w = slice.reduce((acc, cur) => acc + cur.wbgt_eff, 0) / len;
    const sn = slice.reduce((acc, cur) => acc + cur.s_net_w, 0) / len;
    const va = slice.reduce((acc, cur) => acc + cur.v_app_ms, 0) / len;
    const ta = slice.reduce((acc, cur) => acc + cur.ta_c, 0) / len;
    const dz = slice.filter((cur) => cur.deadzone).length;
    return {
      label: `Q${q + 1}`,
      kmRange: `${((i0 * 50) / 1000).toFixed(1)}–${((i1 * 50) / 1000).toFixed(1)} km`,
      meanWbgt: Number(w.toFixed(1)),
      meanSNet: Math.round(sn),
      meanVApp: Number(va.toFixed(1)),
      meanTa: Number(ta.toFixed(1)),
      deadzones: dz,
    };
  });

  // 6. Start-Time & Pace Optimization from the 24x5 Feasibility Matrix
  const rows = simData.matrix.rows;
  let closestRow = rows[0];
  let bestSpeedDiff = Infinity;
  for (const r of rows) {
    const d = Math.abs(r.speed_ms - targetSpeedMs);
    if (d < bestSpeedDiff) {
      bestSpeedDiff = d;
      closestRow = r;
    }
  }

  const curIdx = Math.max(0, Math.min(23, Math.floor(startHour)));
  const currentWbgt = closestRow?.wbgt_by_hour[curIdx] ?? s.mean_wbgt_c;
  const currentDrift = closestRow?.drift_by_hour[curIdx] ?? s.mean_core_drift_c_hr;

  let bestAnyHour = curIdx;
  let bestAnyWbgt = currentWbgt;
  let bestAnyDrift = currentDrift;

  let bestDaylightHour = curIdx;
  let bestDaylightWbgt = Infinity;
  let bestDaylightDrift = currentDrift;

  if (closestRow) {
    const hourlyWeather = enrichData?.hourly_weather;
    for (let h = 0; h < 24; h++) {
      const w = closestRow.wbgt_by_hour[h];
      const dr = closestRow.drift_by_hour[h];
      if (w < bestAnyWbgt - 0.05 || (Math.abs(w - bestAnyWbgt) <= 0.05 && dr < bestAnyDrift)) {
        bestAnyWbgt = w;
        bestAnyDrift = dr;
        bestAnyHour = h;
      }
      // Prefer practical training hours: either daytime solar irradiance at the route or 05:00-20:00 user local time
      const hw = hourlyWeather?.[h];
      const hasRouteDaylight = hw ? hw.dni + hw.dhi > 15 : h >= 5 && h <= 19;
      if ((hasRouteDaylight || (h >= 5 && h <= 20)) && w < bestDaylightWbgt) {
        bestDaylightWbgt = w;
        bestDaylightDrift = dr;
        bestDaylightHour = h;
      }
    }
  }
  if (!Number.isFinite(bestDaylightWbgt)) {
    bestDaylightHour = bestAnyHour;
    bestDaylightWbgt = bestAnyWbgt;
    bestDaylightDrift = bestAnyDrift;
  }

  const wbgtSavingsDaylight = Number(Math.max(0, currentWbgt - bestDaylightWbgt).toFixed(1));
  const driftSavingsDaylight = Number(Math.max(0, currentDrift - bestDaylightDrift).toFixed(2));
  const wbgtSavingsAny = Number(Math.max(0, currentWbgt - bestAnyWbgt).toFixed(1));
  const alreadyOptimal = wbgtSavingsDaylight <= 0.6 && currentDrift <= 0.35;

  // Find a cooler slower pace row at current start hour
  let saferPaceRow: MatrixRow | null = null;
  for (const r of rows) {
    if (r.speed_ms < (closestRow?.speed_ms ?? targetSpeedMs) - 0.15) {
      if (!saferPaceRow || r.drift_by_hour[curIdx] < saferPaceRow.drift_by_hour[curIdx]) {
        saferPaceRow = r;
      }
    }
  }
  const saferPaceWbgt = saferPaceRow ? saferPaceRow.wbgt_by_hour[curIdx] : null;
  const saferPaceDrift = saferPaceRow ? saferPaceRow.drift_by_hour[curIdx] : null;

  let verdictTitle: string;
  let verdictDetail: string;
  if (alreadyOptimal) {
    verdictTitle = `Near-Optimal Window (${formatHourClock(startHour)} ${tzLabel})`;
    verdictDetail = `You started close to the coolest window of the day. Shifting to ${formatHourClock(bestDaylightHour)} ${tzLabel} only trims ${wbgtSavingsDaylight}°C WBGT.`;
  } else {
    verdictTitle = `Yes — ${formatHourClock(bestDaylightHour)} ${tzLabel} Drops WBGT by ${wbgtSavingsDaylight}°C`;
    verdictDetail =
      `Starting at ${formatHourClock(bestDaylightHour)} ${tzLabel} instead of ${formatHourClock(startHour)} ${tzLabel} lowers route WBGT from ${currentWbgt.toFixed(1)}°C to ${bestDaylightWbgt.toFixed(1)}°C and cuts core temperature drift by ${driftSavingsDaylight}°C/hr` +
      (bestAnyHour !== bestDaylightHour && wbgtSavingsAny - wbgtSavingsDaylight >= 1.0
        ? ` (or ${wbgtSavingsAny}°C cooler at ${formatHourClock(bestAnyHour)} ${tzLabel}).`
        : ".");
  }

  // 7. Adaptable Recommendations
  const mlPer15Min = Math.min(325, Math.max(120, Math.round((s.mean_sweat_l_hr * 1000) / 4)));
  const hydrationDetail =
    s.mean_sweat_l_hr >= 1.2
      ? `High sweat flux (${s.mean_sweat_l_hr} L/hr, ${s.total_fluid_loss_l} L total). Target ~${mlPer15Min} mL every 15 min with sodium (~700–900 mg/L) to prevent plasma-volume drop from accelerating cardiac drift.`
      : `Moderate fluid turnover (${s.mean_sweat_l_hr} L/hr, ${s.total_fluid_loss_l} L total). Sip ~${mlPer15Min} mL every 15–20 min to stay ahead of dehydration.`;

  const tacticDetail =
    s.deadzone_count > 0
      ? `You hit ${s.deadzone_count} tailwind dead-zone segment${s.deadzone_count > 1 ? "s" : ""} (notably near km ${struggleZone.startKm}). Ease effort ~5% when a tailwind drops relative airflow below 1 m/s so core heat doesn't spike.`
      : s.ele_gain_m >= 120
        ? `Climbing (+${s.ele_gain_m} m gain) drove metabolic spikes in low-wind stretches. Cap uphill effort early and use descending segments to shed stored heat.`
        : `Solar exposure (${s.mean_ghi_wm2} W/m² GHI) peaked strain around km ${struggleZone.startKm}–${struggleZone.endKm} on ${struggleZone.dominantSurface}. Pre-cool early and pour water over exposed skin where VPD (${s.vpd_mean_kpa} kPa) supports evaporation.`;

  let thresholdTitle = "Personal Threshold Calibration";
  let thresholdDetail =
    "Run GAP/HR Efficiency Factor calibration on your GPS+HR stream to replace generic ISO 7243 limits with your own personal uncompensable WBGT inflection point.";
  if (calibration?.calibrated) {
    const margin = Number(((calibration.personal_wbgt_threshold_c ?? 28) - s.peak_wbgt_c).toFixed(1));
    thresholdTitle =
      margin < 0
        ? `Exceeded Personal Threshold by ${Math.abs(margin)}°C`
        : `Within Personal Margin (+${margin}°C Buffer)`;
    thresholdDetail = `Your empirical GAP/HR regression puts your threshold at ${calibration.personal_wbgt_threshold_c}°C WBGT (observed ${calibration.ef_decay_total_pct}% efficiency decay, R²=${calibration.r2}). Peak route WBGT reached ${s.peak_wbgt_c}°C.`;
  }

  return {
    severityTier,
    headline,
    executiveNarrative,
    primaryDriverLabel,
    primaryDriverDetail,
    totalKm,
    totalCoreRiseC,
    radiantDeltaC,
    heatGainW,
    evapCeilingW: s.mean_e_max_w,
    evapUtilizationPct,
    struggleZone,
    reliefZone,
    worstSegment,
    quarters,
    outAndBackSplit,
    timing: {
      currentHour: startHour,
      currentWbgt,
      currentDrift,
      bestDaylightHour,
      bestDaylightWbgt,
      bestDaylightDrift,
      bestAnyHour,
      bestAnyWbgt,
      bestAnyDrift,
      alreadyOptimal,
      wbgtSavingsDaylight,
      driftSavingsDaylight,
      wbgtSavingsAny,
      saferPaceRow,
      saferPaceWbgt,
      saferPaceDrift,
      verdictTitle,
      verdictDetail,
    },
    recommendations: [
      { title: "Hydration & Cooling Rate", detail: hydrationDetail },
      { title: "Course & Airflow Tactics", detail: tacticDetail },
      { title: thresholdTitle, detail: thresholdDetail },
    ],
  };
}
