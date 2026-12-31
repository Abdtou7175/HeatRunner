import type { DisciplineMode } from "../types/telemetry";
import { formatPaceOrSpeedValue } from "./heatInsights";
import type { DisplaySegment } from "./routeGeometry";

export interface TrackLapSplit {
  lapNumber: number;
  distM: number;
  durationSec: number;
  formattedLap: string;
  avgSpeedMs: number;
  paceLabel: string;
  avgHr: number | null;
  isFastest: boolean;
  isHardRep: boolean;
}

export interface TrackWorkoutSummary {
  totalLaps: number;
  fullLapsCount: number;
  laps: TrackLapSplit[];
  isIntervals: boolean;
  repCount: number;
  repDistanceLabel: string;
  fastestLapSec: number;
  fastestLapFormatted: string;
  fastestLapNumber: number;
  avgLapSec: number;
  avgLapFormatted: string;
  avgWorkPaceLabel: string;
  consistencySpreadSec: number;
  kickedFinalLap: boolean;
  headline: string;
}

export interface SteepestClimbInfo {
  startIdx: number;
  endIdx: number;
  midIdx: number;
  startKm: number;
  endKm: number;
  lengthM: number;
  gainM: number;
  avgGradePct: number;
  maxGradePct: number;
  mask: boolean[];
}

export interface ElevationProfilePoint {
  km: number;
  eleM: number;
  normEle: number;
  gradePct: number;
  inClimb: boolean;
}

export interface ElevationInsightsSummary {
  /** True when route climbs significant hills or mountains (matches ThermalMapViewport 3D terrain threshold) */
  isMountain: boolean;
  eleGainM: number;
  eleLossM: number;
  minEleM: number;
  maxEleM: number;
  eleSpanM: number;
  summitIdx: number;
  summitKm: number;
  summitEleM: number;
  steepestClimb: SteepestClimbInfo | null;
  profilePoints: ElevationProfilePoint[];
  verticalLandmark: string;
  climbTimePct: number;
  headline: string;
}

function formatLapTime(sec: number): string {
  const s = Math.max(1, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function smoothSeries(vals: number[], radius = 3, passes = 2): number[] {
  const n = vals.length;
  if (n < 3) return vals.slice();
  let cur = vals.slice();
  for (let p = 0; p < passes; p++) {
    const next = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let cnt = 0;
      const lo = Math.max(0, i - radius);
      const hi = Math.min(n - 1, i + radius);
      for (let k = lo; k <= hi; k++) {
        sum += cur[k];
        cnt++;
      }
      next[i] = sum / Math.max(1, cnt);
    }
    cur = next;
  }
  return cur;
}

function roundStandardTrackDistance(meters: number): string {
  const standards = [200, 300, 400, 500, 600, 800, 1000, 1200, 1600, 2000];
  let best = standards[0];
  let bestDiff = Math.abs(meters - best);
  for (const s of standards) {
    const diff = Math.abs(meters - s);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = s;
    }
  }
  return best >= 1000 && best % 1000 === 0 ? `${best / 1000}K` : `${best}m`;
}

/**
 * Analyzes 400m athletics track sessions: exact 400m splits, fastest lap,
 * interval/rep detection, consistency spread, and final-lap kick.
 */
export function computeTrackWorkoutSummary(
  segments: DisplaySegment[],
  isTrack: boolean,
  distanceM: number,
  mode: DisciplineMode
): TrackWorkoutSummary | null {
  if (!isTrack || segments.length < 6 || distanceM < 600) return null;

  const totalLaps = Number((distanceM / 400).toFixed(1));
  const fullLapsCount = Math.max(1, Math.floor(distanceM / 400));

  // Slice into 400m buckets
  const rawLaps: Array<{
    lapNumber: number;
    distM: number;
    timeSec: number;
    hrSum: number;
    hrCnt: number;
  }> = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const segDist = Math.max(1, seg.dist_m ?? 10);
    const segSpeed = Math.max(0.8, seg.v_seg_ms || 3.0);
    const segTime = segDist / segSpeed;
    const midDist = Math.max(0, seg.cumDistM - segDist * 0.5);
    const lapIdx = Math.floor(midDist / 400);
    while (rawLaps.length <= lapIdx) {
      rawLaps.push({
        lapNumber: rawLaps.length + 1,
        distM: 0,
        timeSec: 0,
        hrSum: 0,
        hrCnt: 0,
      });
    }
    const bucket = rawLaps[lapIdx];
    bucket.distM += segDist;
    bucket.timeSec += segTime;
    if (seg.hr != null && Number.isFinite(seg.hr) && seg.hr > 40) {
      bucket.hrSum += seg.hr;
      bucket.hrCnt += 1;
    }
  }

  // Keep complete/near-complete laps (>= 240m) so partial cooldown tails don't distort splits
  const validLaps = rawLaps.filter((b) => b.distM >= 240 && b.timeSec > 20);
  if (validLaps.length < 2) return null;

  const lapSpeeds = validLaps.map((b) => b.distM / b.timeSec);
  const sortedSpeeds = lapSpeeds.slice().sort((a, b) => a - b);
  const medianSpeed = sortedSpeeds[Math.floor(sortedSpeeds.length / 2)];
  const p85Speed = sortedSpeeds[Math.min(sortedSpeeds.length - 1, Math.floor(sortedSpeeds.length * 0.85))];
  const p25Speed = sortedSpeeds[Math.floor(sortedSpeeds.length * 0.25)];

  // Detect interval workouts by speed bimodality on segment level
  const segSpeeds = smoothSeries(
    segments.map((s) => Math.max(0.8, s.v_seg_ms || 3.0)),
    2,
    1
  );
  const fastThresh = Math.max(medianSpeed * 1.11, (p85Speed + p25Speed) * 0.54);
  const speedSpreadRatio = (p85Speed - p25Speed) / Math.max(0.5, medianSpeed);

  const repLengths: number[] = [];
  const repSpeeds: number[] = [];
  let inRep = false;
  let curRepDist = 0;
  let curRepTime = 0;
  for (let i = 0; i < segments.length; i++) {
    const segDist = Math.max(1, segments[i].dist_m ?? 10);
    const spd = segSpeeds[i];
    if (spd >= fastThresh) {
      inRep = true;
      curRepDist += segDist;
      curRepTime += segDist / spd;
    } else if (inRep) {
      if (curRepDist >= 180) {
        repLengths.push(curRepDist);
        repSpeeds.push(curRepDist / Math.max(1, curRepTime));
      }
      inRep = false;
      curRepDist = 0;
      curRepTime = 0;
    }
  }
  if (inRep && curRepDist >= 180) {
    repLengths.push(curRepDist);
    repSpeeds.push(curRepDist / Math.max(1, curRepTime));
  }

  const isIntervals = speedSpreadRatio >= 0.16 && repLengths.length >= 3;
  const avgRepDist =
    repLengths.length > 0
      ? repLengths.reduce((a, b) => a + b, 0) / repLengths.length
      : 400;
  const repDistanceLabel = roundStandardTrackDistance(avgRepDist);

  // Normalize each valid lap to exact 400m equivalent duration for fair comparison
  const normalizedSec = validLaps.map((b) => (400 / Math.max(1, b.distM)) * b.timeSec);
  let fastestIdx = 0;
  for (let i = 1; i < normalizedSec.length; i++) {
    if (normalizedSec[i] < normalizedSec[fastestIdx]) fastestIdx = i;
  }

  const laps: TrackLapSplit[] = validLaps.map((b, i) => {
    const avgSpd = b.distM / b.timeSec;
    const dur400 = normalizedSec[i];
    return {
      lapNumber: b.lapNumber,
      distM: Math.round(b.distM),
      durationSec: Math.round(dur400),
      formattedLap: formatLapTime(dur400),
      avgSpeedMs: avgSpd,
      paceLabel: formatPaceOrSpeedValue(avgSpd, mode),
      avgHr: b.hrCnt > 0 ? Math.round(b.hrSum / b.hrCnt) : null,
      isFastest: i === fastestIdx,
      isHardRep: isIntervals ? avgSpd >= fastThresh * 0.96 : true,
    };
  });

  const workLaps = laps.filter((l) => l.isHardRep);
  const refLaps = workLaps.length >= 2 ? workLaps : laps;
  const avgLapSec = Math.round(
    refLaps.reduce((s, l) => s + l.durationSec, 0) / Math.max(1, refLaps.length)
  );
  const avgWorkSpeed =
    isIntervals && repSpeeds.length > 0
      ? repSpeeds.reduce((a, b) => a + b, 0) / repSpeeds.length
      : refLaps.reduce((s, l) => s + l.avgSpeedMs, 0) / Math.max(1, refLaps.length);

  // Consistency: interquartile / half-range spread across work laps
  const sortedWorkDur = refLaps.map((l) => l.durationSec).sort((a, b) => a - b);
  const p20 = sortedWorkDur[Math.floor(sortedWorkDur.length * 0.2)];
  const p80 = sortedWorkDur[Math.min(sortedWorkDur.length - 1, Math.floor(sortedWorkDur.length * 0.8))];
  const consistencySpreadSec = Math.max(1, Math.round((p80 - p20) * 0.5));

  const kickedFinalLap = fastestIdx === laps.length - 1 && laps.length >= 3;
  const fastestLap = laps[fastestIdx];

  let headline: string;
  if (kickedFinalLap) {
    headline = "Fastest on the kick";
  } else if (isIntervals && consistencySpreadSec <= 3) {
    headline = "Locked-in reps";
  } else if (isIntervals) {
    headline = `${repLengths.length} sharp reps`;
  } else if (consistencySpreadSec <= 3) {
    headline = "Clockwork splits";
  } else {
    headline = `Lap ${fastestLap.lapNumber} flew`;
  }

  return {
    totalLaps,
    fullLapsCount,
    laps,
    isIntervals,
    repCount: repLengths.length,
    repDistanceLabel,
    fastestLapSec: fastestLap.durationSec,
    fastestLapFormatted: fastestLap.formattedLap,
    fastestLapNumber: fastestLap.lapNumber,
    avgLapSec,
    avgLapFormatted: formatLapTime(avgLapSec),
    avgWorkPaceLabel: formatPaceOrSpeedValue(avgWorkSpeed, mode),
    consistencySpreadSec,
    kickedFinalLap,
    headline,
  };
}

function describeVerticalLandmark(gainM: number): string {
  if (gainM >= 800) return "Nearly the height of the Burj Khalifa";
  if (gainM >= 420) return "Taller than the Empire State Building";
  if (gainM >= 280) return "Higher than the Eiffel Tower";
  if (gainM >= 180) return `Like climbing ${Math.round(gainM / 3.2)} flights of stairs`;
  if (gainM >= 95) return `Tall as a ${Math.round(gainM / 3.5)}-story tower`;
  return `Over ${Math.round(gainM / 3.2)} flights of vertical climb`;
}

/**
 * Computes elevation profile, summit point, steepest sustained climb,
 * and triggers 3D terrain + mountain slides when elevation is significant.
 */
export function computeElevationInsights(
  segments: DisplaySegment[],
  reportedEleGainM: number,
  distanceM: number,
  _durationSec: number,
  _mode: DisciplineMode
): ElevationInsightsSummary {
  const n = segments.length;
  if (n < 4) {
    return {
      isMountain: false,
      eleGainM: Math.round(reportedEleGainM || 0),
      eleLossM: 0,
      minEleM: 0,
      maxEleM: 0,
      eleSpanM: 0,
      summitIdx: 0,
      summitKm: 0,
      summitEleM: 0,
      steepestClimb: null,
      profilePoints: [],
      verticalLandmark: "",
      climbTimePct: 0,
      headline: "Flat and fast",
    };
  }

  const smoothEle = smoothSeries(
    segments.map((s) => s.ele),
    3,
    2
  );

  let minEle = Infinity;
  let maxEle = -Infinity;
  let summitIdx = 0;
  let cumGain = 0;
  let cumLoss = 0;
  let climbDistM = 0;

  for (let i = 0; i < n; i++) {
    const e = smoothEle[i];
    if (e < minEle) minEle = e;
    if (e > maxEle) {
      maxEle = e;
      summitIdx = i;
    }
    if (i > 0) {
      const dE = e - smoothEle[i - 1];
      const segLen = Math.max(1, segments[i].dist_m ?? 10);
      if (dE > 0) {
        cumGain += dE;
        if (dE / segLen >= 0.015) climbDistM += segLen;
      } else {
        cumLoss += Math.abs(dE);
      }
    }
  }

  const eleGainM = Math.round(Math.max(reportedEleGainM || 0, cumGain));
  const eleLossM = Math.round(cumLoss);
  const eleSpanM = Math.round(maxEle - minEle);
  const isMountain = eleSpanM >= 45 || eleGainM >= 85;

  // Detect the single biggest sustained ascent (merging minor flats <= 2 segments)
  type BestClimbCandidate = {
    startIdx: number;
    endIdx: number;
    gainM: number;
    lengthM: number;
    maxGradePct: number;
  };
  let bestClimb: BestClimbCandidate | null = null;

  let curStart = -1;
  let curGain = 0;
  let curLen = 0;
  let curMaxGrade = 0;
  let flatCount = 0;

  const commitClimb = (endIdx: number) => {
    if (curStart >= 0 && curGain >= 18 && curLen >= 120) {
      if (!bestClimb || curGain > bestClimb.gainM) {
        bestClimb = {
          startIdx: curStart,
          endIdx,
          gainM: curGain,
          lengthM: curLen,
          maxGradePct: curMaxGrade,
        };
      }
    }
    curStart = -1;
    curGain = 0;
    curLen = 0;
    curMaxGrade = 0;
    flatCount = 0;
  };

  for (let i = 1; i < n; i++) {
    const dE = smoothEle[i] - smoothEle[i - 1];
    const segLen = Math.max(5, segments[i].dist_m ?? 15);
    const gradePct = (dE / segLen) * 100;

    if (gradePct >= 1.2) {
      if (curStart < 0) curStart = i - 1;
      curGain += Math.max(0, dE);
      curLen += segLen;
      if (gradePct > curMaxGrade) curMaxGrade = gradePct;
      flatCount = 0;
    } else if (curStart >= 0 && gradePct >= -1.0 && flatCount < 3) {
      curLen += segLen;
      flatCount += 1;
    } else if (curStart >= 0) {
      commitClimb(Math.max(curStart + 1, i - 1 - flatCount));
    }
  }
  if (curStart >= 0) {
    commitClimb(Math.max(curStart + 1, n - 1 - flatCount));
  }

  let steepestClimb: SteepestClimbInfo | null = null;
  const topClimb = bestClimb as BestClimbCandidate | null;
  if (topClimb) {
    const mask = new Array<boolean>(n).fill(false);
    for (let i = topClimb.startIdx; i <= topClimb.endIdx; i++) {
      mask[i] = true;
    }
    const avgGradePct = Number(
      ((topClimb.gainM / Math.max(1, topClimb.lengthM)) * 100).toFixed(1)
    );
    const maxGradePct = Number(
      Math.min(28, Math.max(avgGradePct, topClimb.maxGradePct)).toFixed(1)
    );
    steepestClimb = {
      startIdx: topClimb.startIdx,
      endIdx: topClimb.endIdx,
      midIdx: Math.floor((topClimb.startIdx + topClimb.endIdx) / 2),
      startKm: Number(((segments[topClimb.startIdx]?.cumDistM ?? 0) / 1000).toFixed(1)),
      endKm: Number(((segments[topClimb.endIdx]?.cumDistM ?? 0) / 1000).toFixed(1)),
      lengthM: Math.round(topClimb.lengthM),
      gainM: Math.round(topClimb.gainM),
      avgGradePct,
      maxGradePct,
      mask,
    };
  }

  // Downsample elevation profile to ~64 crisp points
  const targetPts = 64;
  const step = Math.max(1, Math.floor(n / targetPts));
  const spanSafe = Math.max(5, maxEle - minEle);
  const profilePoints: ElevationProfilePoint[] = [];
  for (let i = 0; i < n; i += step) {
    const prevE = smoothEle[Math.max(0, i - 1)];
    const segLen = Math.max(5, segments[i].dist_m ?? 15);
    const gradePct = ((smoothEle[i] - prevE) / segLen) * 100;
    profilePoints.push({
      km: Number(((segments[i].cumDistM ?? 0) / 1000).toFixed(2)),
      eleM: Math.round(smoothEle[i]),
      normEle: Math.max(0.04, Math.min(0.98, (smoothEle[i] - minEle) / spanSafe)),
      gradePct: Number(gradePct.toFixed(1)),
      inClimb: Boolean(steepestClimb?.mask[i]),
    });
  }
  if (profilePoints.length > 0 && profilePoints[profilePoints.length - 1].km < distanceM / 1000 - 0.05) {
    profilePoints.push({
      km: Number((distanceM / 1000).toFixed(2)),
      eleM: Math.round(smoothEle[n - 1]),
      normEle: Math.max(0.04, Math.min(0.98, (smoothEle[n - 1] - minEle) / spanSafe)),
      gradePct: 0,
      inClimb: Boolean(steepestClimb?.mask[n - 1]),
    });
  }

  const summitKm = Number(((segments[summitIdx]?.cumDistM ?? 0) / 1000).toFixed(1));
  const climbTimePct = Math.min(95, Math.round((climbDistM / Math.max(1, distanceM)) * 100));

  let headline: string;
  if (eleGainM >= 450) {
    headline = "Mountain day";
  } else if (eleGainM >= 220) {
    headline = "Serious vertical";
  } else if (eleSpanM >= 90) {
    headline = "Summit reached";
  } else {
    headline = "Earned the climb";
  }

  return {
    isMountain,
    eleGainM,
    eleLossM,
    minEleM: Math.round(minEle),
    maxEleM: Math.round(maxEle),
    eleSpanM,
    summitIdx,
    summitKm,
    summitEleM: Math.round(maxEle),
    steepestClimb,
    profilePoints,
    verticalLandmark: describeVerticalLandmark(eleGainM),
    climbTimePct,
    headline,
  };
}
