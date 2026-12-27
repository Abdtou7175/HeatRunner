import type { DisciplineMode, RouteSegment, SimulateResponse, SimulatedSegment } from "../types/telemetry";

export interface TelemetryInsightCard {
  label: string;
  summary: string;
  figure: string;
}

export interface ActivityTelemetryAnalysis {
  hasRecordedPace: boolean;
  hasHr: boolean;
  hasCadence: boolean;
  paceLabel: string;
  cadenceUnit: "spm" | "rpm";
  meanSpeedMs: number;
  recordedMeanSpeedMs: number;
  fastestWindowSpeedMs: number;
  fastestWindowKm: number;
  slowestWindowSpeedMs: number;
  slowestWindowKm: number;
  paceFadePct: number;
  hrMean: number | null;
  hrMin: number | null;
  hrMax: number | null;
  peakHrKm: number | null;
  hrDriftBpm: number | null;
  aerobicDecouplingPct: number | null;
  cadenceMean: number | null;
  cadenceMin: number | null;
  cadenceMax: number | null;
  cadenceDrift: number | null;
  meanStrideM: number | null;
  strideFadePct: number | null;
  meanGapSpeedMs: number;
  insights: TelemetryInsightCard[];
}

export function formatSpeedMetric(speedMs: number, mode: DisciplineMode): string {
  if (!Number.isFinite(speedMs) || speedMs <= 0.2) return "--";
  if (mode === "cycling") {
    return `${(speedMs * 3.6).toFixed(1)} km/h`;
  }
  const secPerKm = Math.round(1000 / Math.max(0.5, speedMs));
  const m = Math.floor(secPerKm / 60);
  const s = secPerKm % 60;
  return `${m}:${String(s).padStart(2, "0")} /km`;
}

function minettiFactor(grade: number): number {
  const g = Math.min(0.45, Math.max(-0.45, grade));
  const g2 = g * g;
  const g3 = g2 * g;
  const g4 = g3 * g;
  const g5 = g4 * g;
  const cr = 155.4 * g5 - 30.4 * g4 - 43.3 * g3 + 46.3 * g2 + 19.5 * g + 3.6;
  return Math.max(0.5, cr / 3.6);
}

export function analyzeActivityTelemetry(params: {
  rawSegments: RouteSegment[];
  simData: SimulateResponse;
  mode: DisciplineMode;
}): ActivityTelemetryAnalysis {
  const { rawSegments, simData, mode } = params;
  const segs: SimulatedSegment[] = simData.segments;
  const n = segs.length;
  const half = Math.max(1, Math.floor(n / 2));

  const validRawVels = rawSegments
    .map((r) => r.velocity_ms)
    .filter((v): v is number => v != null && Number.isFinite(v) && v >= 0.8 && v <= 18.0);
  const hasRecordedPace = validRawVels.length >= Math.max(2, Math.floor(n * 0.5));
  const recordedMeanSpeedMs =
    validRawVels.length > 0
      ? validRawVels.reduce((a, b) => a + b, 0) / validRawVels.length
      : simData.summary.mean_speed_ms;

  const hrSegs = segs.filter((s) => s.hr != null && Number.isFinite(s.hr) && s.hr > 25);
  const hasHr = hrSegs.length >= Math.max(2, Math.floor(n * 0.2));

  const cadSegs = segs.filter((s) => s.cadence != null && Number.isFinite(s.cadence) && s.cadence > 20);
  const hasCadence = cadSegs.length >= Math.max(2, Math.floor(n * 0.2));
  const cadenceUnit: "spm" | "rpm" = mode === "cycling" ? "rpm" : "spm";

  // Rolling ~200m fastest/slowest windows on active segment speed
  const segStepM =
    segs.reduce((acc, s) => acc + (s.dist_m && s.dist_m > 0 ? s.dist_m : 50), 0) / Math.max(1, n);
  const win = Math.min(n, Math.max(2, Math.round(200 / Math.max(1, segStepM))));
  let fastestWindowSpeedMs = -Infinity;
  let fastestWindowKm = 0;
  let slowestWindowSpeedMs = Infinity;
  let slowestWindowKm = 0;

  for (let i = 0; i <= n - win; i++) {
    let sumV = 0;
    for (let j = 0; j < win; j++) {
      sumV += segs[i + j].v_seg_ms;
    }
    const avgV = sumV / win;
    const kmMark = Number(((i * segStepM) / 1000).toFixed(2));
    if (avgV > fastestWindowSpeedMs) {
      fastestWindowSpeedMs = avgV;
      fastestWindowKm = kmMark;
    }
    if (avgV < slowestWindowSpeedMs) {
      slowestWindowSpeedMs = avgV;
      slowestWindowKm = kmMark;
    }
  }

  let firstV = 0;
  let secondV = 0;
  let sumGap = 0;
  for (let i = 0; i < n; i++) {
    const v = segs[i].v_seg_ms;
    const g = rawSegments[i]?.grade ?? 0;
    const gap = v * (mode === "running" ? minettiFactor(g) : 1.0);
    sumGap += gap;
    if (i < half) firstV += v;
    else secondV += v;
  }
  const firstHalfV = firstV / half;
  const secondHalfV = secondV / Math.max(1, n - half);
  // Positive paceFadePct means athlete slowed down in the 2nd half
  const paceFadePct = Number((((firstHalfV - secondHalfV) / Math.max(0.1, firstHalfV)) * 100).toFixed(1));
  const meanSpeedMs = simData.summary.mean_speed_ms;
  const meanGapSpeedMs = Number((sumGap / Math.max(1, n)).toFixed(2));

  // Heart rate & aerobic decoupling
  let hrMean: number | null = null;
  let hrMin: number | null = null;
  let hrMax: number | null = null;
  let peakHrKm: number | null = null;
  let hrDriftBpm: number | null = null;
  let aerobicDecouplingPct: number | null = null;

  if (hasHr) {
    let sHr = 0;
    let mn = Infinity;
    let mx = -Infinity;
    let mxKm = 0;
    let hr1Sum = 0;
    let hr1Cnt = 0;
    let hr2Sum = 0;
    let hr2Cnt = 0;
    let ef1Sum = 0;
    let ef1Cnt = 0;
    let ef2Sum = 0;
    let ef2Cnt = 0;

    for (let i = 0; i < n; i++) {
      const seg = segs[i];
      if (seg.hr == null || seg.hr <= 25) continue;
      const hr = seg.hr;
      sHr += hr;
      if (hr < mn) mn = hr;
      if (hr > mx) {
        mx = hr;
        mxKm = Number(((seg.idx * segStepM) / 1000).toFixed(2));
      }
      const g = rawSegments[i]?.grade ?? 0;
      const gap = seg.v_seg_ms * (mode === "running" ? minettiFactor(g) : 1.0);
      const ef = (gap * 60) / hr; // meters per heartbeat
      if (i < half) {
        hr1Sum += hr;
        hr1Cnt++;
        ef1Sum += ef;
        ef1Cnt++;
      } else {
        hr2Sum += hr;
        hr2Cnt++;
        ef2Sum += ef;
        ef2Cnt++;
      }
    }

    hrMean = Math.round(sHr / hrSegs.length);
    hrMin = Math.round(mn);
    hrMax = Math.round(mx);
    peakHrKm = mxKm;
    if (hr1Cnt > 0 && hr2Cnt > 0) {
      hrDriftBpm = Number((hr2Sum / hr2Cnt - hr1Sum / hr1Cnt).toFixed(1));
    }
    if (ef1Cnt > 0 && ef2Cnt > 0) {
      const ef1 = ef1Sum / ef1Cnt;
      const ef2 = ef2Sum / ef2Cnt;
      aerobicDecouplingPct = Number((((ef1 - ef2) / Math.max(1e-6, ef1)) * 100).toFixed(1));
    }
  }

  // Cadence & Stride Length
  let cadenceMean: number | null = null;
  let cadenceMin: number | null = null;
  let cadenceMax: number | null = null;
  let cadenceDrift: number | null = null;
  let meanStrideM: number | null = null;
  let strideFadePct: number | null = null;

  if (hasCadence) {
    let sCad = 0;
    let mn = Infinity;
    let mx = -Infinity;
    let c1Sum = 0;
    let c1Cnt = 0;
    let c2Sum = 0;
    let c2Cnt = 0;
    let st1Sum = 0;
    let st2Sum = 0;

    for (let i = 0; i < n; i++) {
      const seg = segs[i];
      if (seg.cadence == null || seg.cadence <= 20) continue;
      const cad = seg.cadence;
      sCad += cad;
      if (cad < mn) mn = cad;
      if (cad > mx) mx = cad;
      const strideM = (seg.v_seg_ms * 60) / cad;
      if (i < half) {
        c1Sum += cad;
        c1Cnt++;
        st1Sum += strideM;
      } else {
        c2Sum += cad;
        c2Cnt++;
        st2Sum += strideM;
      }
    }

    cadenceMean = Math.round(sCad / cadSegs.length);
    cadenceMin = Math.round(mn);
    cadenceMax = Math.round(mx);
    if (c1Cnt > 0 && c2Cnt > 0) {
      cadenceDrift = Number((c2Sum / c2Cnt - c1Sum / c1Cnt).toFixed(1));
      if (mode === "running") {
        const st1 = st1Sum / c1Cnt;
        const st2 = st2Sum / c2Cnt;
        strideFadePct = Number((((st1 - st2) / Math.max(0.1, st1)) * 100).toFixed(1));
      }
    }
    if (mode === "running" && cadenceMean > 0) {
      meanStrideM = Number(((meanSpeedMs * 60) / cadenceMean).toFixed(2));
    }
  }

  // Build 3-4 short, compact, single-line insights, each backed by one clear figure
  const insights: TelemetryInsightCard[] = [];

  // 1. Pacing
  if (paceFadePct > 3.0) {
    insights.push({
      label: mode === "running" ? "Pacing" : "Speed",
      summary: mode === "running" ? "Pace slowed down in the second half." : "Speed faded in the second half.",
      figure: `+${paceFadePct}% slower`,
    });
  } else if (paceFadePct < -2.0) {
    insights.push({
      label: mode === "running" ? "Pacing" : "Speed",
      summary: "Closed with a faster second-half negative split.",
      figure: `${Math.abs(paceFadePct)}% faster`,
    });
  } else {
    insights.push({
      label: mode === "running" ? "Pacing" : "Speed",
      summary: "Held an even effort from start to finish.",
      figure: `${paceFadePct >= 0 ? "+" : ""}${paceFadePct}% split`,
    });
  }

  // 2. Heart rate effort (only when HR data exists)
  if (hasHr && hrMean !== null && hrMax !== null) {
    if (hrDriftBpm !== null && hrDriftBpm >= 6) {
      insights.push({
        label: "Heart rate",
        summary: "Heart rate rose noticeably during the second half of the effort.",
        figure: `+${hrDriftBpm} bpm`,
      });
    } else if (hrMax >= 180) {
      insights.push({
        label: "Heart rate",
        summary: "Effort peaked near maximum intensity on the hardest stretch.",
        figure: `${hrMax} bpm peak`,
      });
    } else {
      insights.push({
        label: "Heart rate",
        summary: "Heart rate held steady across the entire route.",
        figure: `${hrMean} bpm avg`,
      });
    }
  }

  // 3. Cadence & stride mechanics (only when cadence data exists)
  if (hasCadence && cadenceMean !== null) {
    if ((cadenceDrift ?? 0) <= -4) {
      insights.push({
        label: "Cadence",
        summary: "Turnover dropped in the second half under fatigue.",
        figure: `${cadenceDrift} ${cadenceUnit}`,
      });
    } else if (mode === "running" && (strideFadePct ?? 0) > 2.5 && Math.abs(cadenceDrift ?? 0) <= 3) {
      insights.push({
        label: "Stride",
        summary: "Stride shortened in the second half while cadence held steady.",
        figure: `-${strideFadePct}% stride`,
      });
    } else {
      insights.push({
        label: "Cadence",
        summary: "Turnover stayed consistent across the route.",
        figure: `${cadenceMean} ${cadenceUnit}`,
      });
    }
  }

  // 4. Wind cooling / airflow insight
  const dzCount = simData.summary.deadzone_count;
  if (dzCount > 0) {
    const dzPct = Math.max(1, Math.round((dzCount / Math.max(1, n)) * 100));
    insights.push({
      label: "Wind cooling",
      summary: "Tailwind dead-zones stalled convective cooling on the route.",
      figure: `${dzPct}% of route`,
    });
  } else if (simData.summary.v_app_min_ms < 2.2) {
    insights.push({
      label: "Wind cooling",
      summary: "Low relative airflow reduced cooling on slower stretches.",
      figure: `${simData.summary.v_app_min_ms} m/s min`,
    });
  } else {
    insights.push({
      label: "Wind cooling",
      summary: "Steady airflow supported sweat evaporation across the route.",
      figure: `${simData.summary.v_app_mean_ms} m/s avg`,
    });
  }

  // Ensure at least 3 real insights if HR or cadence streams were absent
  if (insights.length < 3) {
    insights.push({
      label: "Thermal peak",
      summary: "Highest perceived heat load occurred during the warmest stretch.",
      figure: `${simData.summary.peak_wbgt_c}°C peak`,
    });
  }

  return {
    hasRecordedPace,
    hasHr,
    hasCadence,
    paceLabel: mode === "running" ? "Pace (/km)" : "Speed (km/h)",
    cadenceUnit,
    meanSpeedMs,
    recordedMeanSpeedMs,
    fastestWindowSpeedMs,
    fastestWindowKm,
    slowestWindowSpeedMs,
    slowestWindowKm,
    paceFadePct,
    hrMean,
    hrMin,
    hrMax,
    peakHrKm,
    hrDriftBpm,
    aerobicDecouplingPct,
    cadenceMean,
    cadenceMin,
    cadenceMax,
    cadenceDrift,
    meanStrideM,
    strideFadePct,
    meanGapSpeedMs,
    insights,
  };
}
