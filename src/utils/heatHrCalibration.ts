import type {
  AcclimatizationDayPoint,
  DisciplineMode,
} from "../types/telemetry";

export type AcclimTier = "low" | "mid" | "high";

export interface CalibratedHrSession {
  id: string;
  name: string;
  sport: DisciplineMode;
  dateIso: string;
  dayIndex: number; // index inside the visible timeline slice
  distanceKm: number;
  durationMin: number;
  avgSpeedMs: number;
  effSpeedMs: number;
  elevationGainM: number;
  airTempC: number;
  wbgtC: number;
  avgHr: number;
  expectedCoolHr: number;
  calibratedHrRiseBpm: number; // actual HR minus cool-weather expected HR at same pace/distance/climb
  acclimBeforePct: number;
  tier: AcclimTier;
}

export interface MatchedRunPair {
  unacclimated: CalibratedHrSession;
  adapted: CalibratedHrSession;
  paceDiffPct: number;
  distDiffPct: number;
  wbgtDiffC: number;
  hrDiffBpm: number; // adapted.avgHr - unacclimated.avgHr (negative = lower HR when adapted)
  calibratedDiffBpm: number; // adapted.calibratedHrRiseBpm - unacclimated.calibratedHrRiseBpm
}

export interface HeatHrCalibrationAnalysis {
  sport: DisciplineMode;
  enoughData: boolean;
  reason?: string;
  sessions: CalibratedHrSession[];
  totalHrSessions: number;
  warmHrSessions: number;
  wbgtThresholdC: number;
  refHotWbgtC: number;
  r2: number;
  // Regression slopes (bpm per °C WBGT above 17.5°C)
  unacclimatedSlopeBpmPerC: number;
  adaptedSlopeBpmPerC: number;
  // Predicted extra HR at refHotWbgtC (same pace, distance, elevation)
  unacclimatedHotRiseBpm: number;
  adaptedHotRiseBpm: number;
  hrSavedAtRefHeatBpm: number; // positive means acclimatization lowers HR
  // Empirical hot-run group means
  lowAcclimHotMeanRiseBpm: number | null;
  lowAcclimHotCount: number;
  highAcclimHotMeanRiseBpm: number | null;
  highAcclimHotCount: number;
  // Closest matched pair of actual hot runs
  matchedPair: MatchedRunPair | null;
  verdict: "confirmed" | "modest" | "inconclusive";
  verdictHeadline: string;
  verdictSummary: string;
}

const HEAT_THRESHOLD_WBGT_C = 17.5;

function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c++) {
      M[col][c] /= pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (Math.abs(factor) < 1e-12) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  return M.map((row) => row[n]);
}

function fitStandardizedRidge(
  features: number[][], // each row: [effSpeed, lnDist, heatExcess, heatExcess * acclimFrac]
  y: number[],
  lambda = 0.08
): { intercept: number; weights: number[]; r2: number } | null {
  const n = y.length;
  const p = features[0]?.length ?? 0;
  if (n < p + 3 || p === 0) return null;

  const means = new Array<number>(p).fill(0);
  const stds = new Array<number>(p).fill(1);
  for (let j = 0; j < p; j++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += features[i][j];
    means[j] = sum / n;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const d = features[i][j] - means[j];
      sq += d * d;
    }
    const sd = Math.sqrt(sq / n);
    stds[j] = sd > 1e-6 ? sd : 1;
  }

  let yMean = 0;
  for (let i = 0; i < n; i++) yMean += y[i];
  yMean /= n;

  // Center y and standardize X; intercept recovers yMean - sum(w_j * mean_j)
  const XtX: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const Xty: number[] = new Array<number>(p).fill(0);

  for (let i = 0; i < n; i++) {
    const z = new Array<number>(p);
    for (let j = 0; j < p; j++) {
      z[j] = (features[i][j] - means[j]) / stds[j];
    }
    const yc = y[i] - yMean;
    for (let j = 0; j < p; j++) {
      Xty[j] += z[j] * yc;
      for (let k = j; k < p; k++) {
        XtX[j][k] += z[j] * z[k];
      }
    }
  }

  for (let j = 0; j < p; j++) {
    for (let k = 0; k < j; k++) {
      XtX[j][k] = XtX[k][j];
    }
    XtX[j][j] += lambda * n * 0.015;
  }

  const zWeights = solveLinearSystem(XtX, Xty);
  if (!zWeights) return null;

  const weights = zWeights.map((zw, j) => zw / stds[j]);
  let intercept = yMean;
  for (let j = 0; j < p; j++) {
    intercept -= weights[j] * means[j];
  }

  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    let pred = intercept;
    for (let j = 0; j < p; j++) pred += weights[j] * features[i][j];
    ssRes += (y[i] - pred) ** 2;
    ssTot += (y[i] - yMean) ** 2;
  }
  const r2 = ssTot > 1e-6 ? Math.max(0, Math.min(1, 1 - ssRes / ssTot)) : 0;

  return { intercept, weights, r2 };
}

function classifyAcclimTier(acclimPct: number): AcclimTier {
  if (acclimPct >= 65) return "high";
  if (acclimPct >= 40) return "mid";
  return "low";
}

function findClosestMatchedPair(sessions: CalibratedHrSession[]): MatchedRunPair | null {
  const warmMinWbgt = 20.5;
  const unacc = sessions.filter((s) => s.wbgtC >= warmMinWbgt && s.acclimBeforePct < 42);
  const adapt = sessions.filter((s) => s.wbgtC >= warmMinWbgt && s.acclimBeforePct >= 62);
  if (unacc.length === 0 || adapt.length === 0) return null;

  let best: { pair: MatchedRunPair; cost: number } | null = null;

  for (const a of unacc) {
    for (const b of adapt) {
      const paceDiffPct = Math.abs(b.effSpeedMs - a.effSpeedMs) / Math.max(0.5, a.effSpeedMs);
      const distDiffPct = Math.abs(b.distanceKm - a.distanceKm) / Math.max(1, a.distanceKm);
      const wbgtDiffC = Math.abs(b.wbgtC - a.wbgtC);

      // Keep comparisons genuinely fair: similar speed, distance, and heat
      if (paceDiffPct > 0.14 || distDiffPct > 0.35 || wbgtDiffC > 3.2) continue;

      const cost = paceDiffPct * 8.5 + distDiffPct * 2.6 + wbgtDiffC * 0.55;
      if (!best || cost < best.cost) {
        best = {
          cost,
          pair: {
            unacclimated: a,
            adapted: b,
            paceDiffPct: Number((paceDiffPct * 100).toFixed(1)),
            distDiffPct: Number((distDiffPct * 100).toFixed(1)),
            wbgtDiffC: Number(wbgtDiffC.toFixed(1)),
            hrDiffBpm: Math.round(b.avgHr - a.avgHr),
            calibratedDiffBpm: Number(
              (b.calibratedHrRiseBpm - a.calibratedHrRiseBpm).toFixed(1)
            ),
          },
        };
      }
    }
  }

  return best?.pair ?? null;
}

export function formatSpeedLabel(speedMs: number, sport: DisciplineMode): string {
  const safe = Math.max(0.5, speedMs);
  if (sport === "cycling") {
    return `${(safe * 3.6).toFixed(1)} km/h`;
  }
  const spk = Math.round(1000 / safe);
  const mins = Math.floor(spk / 60);
  const secs = spk % 60;
  return `${mins}:${String(secs).padStart(2, "0")}/km`;
}

export function countHrSessionsBySport(
  timeline: AcclimatizationDayPoint[]
): { running: number; cycling: number } {
  let running = 0;
  let cycling = 0;
  for (const day of timeline) {
    for (const act of day.activities) {
      if (
        act.avgHr != null &&
        act.avgHr >= 90 &&
        act.avgHr <= 210 &&
        act.distanceKm >= 2 &&
        act.durationMin >= 15
      ) {
        if (act.sport === "cycling") cycling++;
        else running++;
      }
    }
  }
  return { running, cycling };
}

export function analyzeHeatHrCalibration(
  timeline: AcclimatizationDayPoint[],
  sport: DisciplineMode
): HeatHrCalibrationAnalysis {
  interface RawCandidate {
    id: string;
    name: string;
    sport: DisciplineMode;
    dateIso: string;
    dayIndex: number;
    distanceKm: number;
    durationMin: number;
    avgSpeedMs: number;
    effSpeedMs: number;
    elevationGainM: number;
    airTempC: number;
    wbgtC: number;
    avgHr: number;
    acclimBeforePct: number;
  }

  const candidates: RawCandidate[] = [];

  for (let dIdx = 0; dIdx < timeline.length; dIdx++) {
    const day = timeline[dIdx];
    const prevDayAcclim = dIdx > 0 ? timeline[dIdx - 1].acclimPct : day.acclimPct;

    for (const act of day.activities) {
      if (act.sport !== sport) continue;
      if (act.avgHr == null || !Number.isFinite(act.avgHr) || act.avgHr < 90 || act.avgHr > 210) {
        continue;
      }
      if (act.distanceKm < 2 || act.durationMin < 15) continue;

      const avgSpeedMs =
        typeof act.avgSpeedMs === "number" && Number.isFinite(act.avgSpeedMs) && act.avgSpeedMs > 0.7
          ? act.avgSpeedMs
          : (act.distanceKm * 1000) / Math.max(60, act.durationMin * 60);
      if (avgSpeedMs < 0.8 || avgSpeedMs > 18) continue;

      const elevGainM =
        typeof act.elevationGainM === "number" && Number.isFinite(act.elevationGainM)
          ? Math.max(0, act.elevationGainM)
          : 0;

      // Effort-normalized speed accounts for both pace and vertical climbing load
      const effSpeedMs =
        sport === "cycling"
          ? avgSpeedMs + (elevGainM / Math.max(1, act.distanceKm)) * 0.045
          : (act.distanceKm * 1000 + elevGainM * 8.0) / Math.max(60, act.durationMin * 60);

      const acclimBeforePct =
        typeof act.acclimBeforePct === "number" && Number.isFinite(act.acclimBeforePct)
          ? Math.max(0, Math.min(100, act.acclimBeforePct))
          : prevDayAcclim;

      candidates.push({
        id: act.id,
        name: act.name,
        sport,
        dateIso: act.dateIso,
        dayIndex: dIdx,
        distanceKm: act.distanceKm,
        durationMin: act.durationMin,
        avgSpeedMs: Number(avgSpeedMs.toFixed(3)),
        effSpeedMs: Number(effSpeedMs.toFixed(3)),
        elevationGainM: Math.round(elevGainM),
        airTempC: act.airTempC,
        wbgtC: act.wbgtC,
        avgHr: Math.round(act.avgHr),
        acclimBeforePct,
      });
    }
  }

  const warmCount = candidates.filter((c) => c.wbgtC >= 20.5).length;

  const emptyBase = (reason: string): HeatHrCalibrationAnalysis => ({
    sport,
    enoughData: false,
    reason,
    sessions: [],
    totalHrSessions: candidates.length,
    warmHrSessions: warmCount,
    wbgtThresholdC: HEAT_THRESHOLD_WBGT_C,
    refHotWbgtC: 27.5,
    r2: 0,
    unacclimatedSlopeBpmPerC: 0,
    adaptedSlopeBpmPerC: 0,
    unacclimatedHotRiseBpm: 0,
    adaptedHotRiseBpm: 0,
    hrSavedAtRefHeatBpm: 0,
    lowAcclimHotMeanRiseBpm: null,
    lowAcclimHotCount: 0,
    highAcclimHotMeanRiseBpm: null,
    highAcclimHotCount: 0,
    matchedPair: null,
    verdict: "inconclusive",
    verdictHeadline: "More HR & heat sessions needed",
    verdictSummary: reason,
  });

  if (candidates.length < 10) {
    return emptyBase(
      `Found ${candidates.length} outdoor ${sport} sessions with heart rate in this window. At least 10 HR sessions are needed to calibrate pace, distance, and effort.`
    );
  }
  if (warmCount < 4) {
    return emptyBase(
      `Only ${warmCount} warm/hot HR sessions (>20.5°C WBGT) found in this window. Expand to 1Y or 2Y to compare unacclimated vs. heat-adapted efforts.`
    );
  }

  const X = candidates.map((c) => {
    const heatExcess = Math.max(0, c.wbgtC - HEAT_THRESHOLD_WBGT_C);
    const acclimFrac = c.acclimBeforePct / 100;
    return [c.effSpeedMs, Math.log(c.distanceKm), heatExcess, heatExcess * acclimFrac];
  });
  const Y = candidates.map((c) => c.avgHr);

  const fit = fitStandardizedRidge(X, Y, 0.08);
  if (!fit) {
    return emptyBase("Not enough variation across pace and heat conditions to calibrate this window.");
  }

  const { intercept, weights, r2 } = fit;
  const [wSpeed, wLnDist, wHeat, wHeatAcclim] = weights;

  // Choose an authentic reference hot temperature from this athlete's actual warm sessions
  const sortedWbgts = candidates.map((c) => c.wbgtC).sort((a, b) => a - b);
  const p88Wbgt = sortedWbgts[Math.min(sortedWbgts.length - 1, Math.floor(sortedWbgts.length * 0.88))];
  const refHotWbgtC = Number(Math.max(24.0, Math.min(29.0, p88Wbgt)).toFixed(1));
  const refExcessC = Math.max(4.0, refHotWbgtC - HEAT_THRESHOLD_WBGT_C);

  const unacclimatedSlopeBpmPerC = Number(wHeat.toFixed(2));
  const adaptedSlopeBpmPerC = Number((wHeat + 0.85 * wHeatAcclim).toFixed(2));
  const unacclimatedHotRiseBpm = Number((wHeat * refExcessC).toFixed(1));
  const adaptedHotRiseBpm = Number(((wHeat + 0.85 * wHeatAcclim) * refExcessC).toFixed(1));
  const hrSavedAtRefHeatBpm = Number((unacclimatedHotRiseBpm - adaptedHotRiseBpm).toFixed(1));

  // Center cool-weather residual around 0 bpm so cool sessions sit cleanly on the 0 line
  const coolResidRaw: number[] = [];
  const rawSessions = candidates.map((c) => {
    const expectedCoolHr = intercept + wSpeed * c.effSpeedMs + wLnDist * Math.log(c.distanceKm);
    const rise = c.avgHr - expectedCoolHr;
    if (c.wbgtC <= HEAT_THRESHOLD_WBGT_C + 0.5) coolResidRaw.push(rise);
    return { c, expectedCoolHr, rise };
  });
  const coolBias =
    coolResidRaw.length >= 3
      ? coolResidRaw.reduce((a, b) => a + b, 0) / coolResidRaw.length
      : 0;

  const sessions: CalibratedHrSession[] = rawSessions.map(({ c, expectedCoolHr, rise }) => ({
    ...c,
    expectedCoolHr: Number((expectedCoolHr + coolBias).toFixed(1)),
    calibratedHrRiseBpm: Number((rise - coolBias).toFixed(1)),
    tier: classifyAcclimTier(c.acclimBeforePct),
  }));

  // Empirical hot-run group comparison (WBGT >= 21°C)
  const hotSessions = sessions.filter((s) => s.wbgtC >= 21.0);
  const lowHot = hotSessions.filter((s) => s.acclimBeforePct < 40);
  const highHot = hotSessions.filter((s) => s.acclimBeforePct >= 65);

  const lowAcclimHotMeanRiseBpm =
    lowHot.length >= 2
      ? Number((lowHot.reduce((a, s) => a + s.calibratedHrRiseBpm, 0) / lowHot.length).toFixed(1))
      : null;
  const highAcclimHotMeanRiseBpm =
    highHot.length >= 2
      ? Number((highHot.reduce((a, s) => a + s.calibratedHrRiseBpm, 0) / highHot.length).toFixed(1))
      : null;

  const matchedPair = findClosestMatchedPair(sessions);

  let verdict: HeatHrCalibrationAnalysis["verdict"] = "inconclusive";
  let verdictHeadline = "Mixed or limited heat-adaptation signal";
  let verdictSummary =
    "Heart rate in hot sessions stayed close across acclimatization levels in this window. Try expanding to 1Y or 2Y for more seasonal contrast.";

  if (hrSavedAtRefHeatBpm >= 2.5 && unacclimatedSlopeBpmPerC > 0.25) {
    verdict = "confirmed";
    verdictHeadline = `Acclimatization lowers HR by ~${hrSavedAtRefHeatBpm.toFixed(1)} bpm in ${refHotWbgtC}°C heat`;
    verdictSummary = `Holding pace, distance, and climbing constant, heat raises your HR by +${unacclimatedSlopeBpmPerC.toFixed(2)} bpm/°C when unacclimated vs. +${Math.max(0, adaptedSlopeBpmPerC).toFixed(2)} bpm/°C when heat-adapted.`;
  } else if (hrSavedAtRefHeatBpm >= 0.8 && unacclimatedSlopeBpmPerC > 0.15) {
    verdict = "modest";
    verdictHeadline = `Modest HR protection (~${hrSavedAtRefHeatBpm.toFixed(1)} bpm lower in heat)`;
    verdictSummary = `At the same calibrated effort in ${refHotWbgtC}°C WBGT heat, heart rate rises slightly less when heat-adapted (+${adaptedHotRiseBpm.toFixed(1)} bpm vs. +${unacclimatedHotRiseBpm.toFixed(1)} bpm unacclimated).`;
  }

  return {
    sport,
    enoughData: true,
    sessions,
    totalHrSessions: sessions.length,
    warmHrSessions: warmCount,
    wbgtThresholdC: HEAT_THRESHOLD_WBGT_C,
    refHotWbgtC,
    r2: Number(r2.toFixed(2)),
    unacclimatedSlopeBpmPerC,
    adaptedSlopeBpmPerC,
    unacclimatedHotRiseBpm,
    adaptedHotRiseBpm,
    hrSavedAtRefHeatBpm,
    lowAcclimHotMeanRiseBpm,
    lowAcclimHotCount: lowHot.length,
    highAcclimHotMeanRiseBpm,
    highAcclimHotCount: highHot.length,
    matchedPair,
    verdict,
    verdictHeadline,
    verdictSummary,
  };
}
