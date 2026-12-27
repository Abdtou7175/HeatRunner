import type { SimulatedSegment } from "../types/telemetry";

export type WindRelation = "TAILWIND" | "HEADWIND" | "CROSSWIND";
export type LegDirection = "outbound" | "return" | "loop";

export interface DisplaySegment extends SimulatedSegment {
  /** Visually separated latitude (same as lat if no split applied) */
  visLat: number;
  /** Visually separated longitude (same as lon if no split applied) */
  visLon: number;
  /** 0..1 weight indicating how strongly this segment overlaps another pass */
  overlapWeight: number;
  /** Outbound vs return leg classification */
  leg: LegDirection;
  /** 0-based chronological pass index among same-direction passes over this corridor */
  passIndex: number;
  /** Total same-direction passes sharing this corridor */
  passCount: number;
  /** Relative wind classification against travel heading */
  windRelation: WindRelation;
  /** Cosine alignment between travel heading and wind-toward vector (+1 = pure tailwind, -1 = pure headwind) */
  windAlign: number;
  /** Cumulative distance along route in meters */
  cumDistM: number;
}

export interface LegSummaryStats {
  label: string;
  kmRange: string;
  segCount: number;
  dominantWind: WindRelation;
  meanVAppMs: number;
  meanWbgtC: number;
  meanSNetW: number;
  deadzoneCount: number;
}

export interface RouteGeometryAnalysis {
  segments: DisplaySegment[];
  hasOverlap: boolean;
  isOutAndBack: boolean;
  isTrack?: boolean;
  maxPassCount: number;
  isUnrolled?: boolean;
  unrollSpanRatio?: number;
  turnaroundIdx: number | null;
  turnaroundKm: number | null;
  laneOffsetM: number;
  totalDistM: number;
  outboundStats: LegSummaryStats | null;
  returnStats: LegSummaryStats | null;
}

const DEG2RAD = Math.PI / 180;

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const meanLat = ((lat1 + lat2) * 0.5) * DEG2RAD;
  const dx = dLon * 6371000 * Math.cos(meanLat);
  const dy = dLat * 6371000;
  return Math.hypot(dx, dy);
}

export function classifyRelativeWind(
  bearingDeg: number,
  windFromDeg: number
): { relation: WindRelation; align: number } {
  const windTowardRad = ((windFromDeg + 180) % 360) * DEG2RAD;
  const travelRad = bearingDeg * DEG2RAD;
  // +1 means moving in exact same direction wind blows toward (pure tailwind)
  // -1 means moving directly into the wind (pure headwind)
  const align = Math.cos(travelRad - windTowardRad);
  if (align > 0.35) return { relation: "TAILWIND", align };
  if (align < -0.35) return { relation: "HEADWIND", align };
  return { relation: "CROSSWIND", align };
}

function summarizeLeg(label: string, segs: DisplaySegment[]): LegSummaryStats | null {
  if (segs.length === 0) return null;
  let sumVa = 0;
  let sumW = 0;
  let sumS = 0;
  let sumAlign = 0;
  let dz = 0;
  for (const s of segs) {
    sumVa += s.v_app_ms;
    sumW += s.wbgt_eff;
    sumS += s.s_net_w;
    sumAlign += s.windAlign;
    if (s.deadzone) dz++;
  }
  const n = segs.length;
  const meanAlign = sumAlign / n;
  const dominantWind: WindRelation =
    meanAlign > 0.25 ? "TAILWIND" : meanAlign < -0.25 ? "HEADWIND" : "CROSSWIND";
  const startKm = (segs[0].cumDistM / 1000).toFixed(1);
  const endKm = ((segs[n - 1].cumDistM + (segs[n - 1].dist_m ?? 50)) / 1000).toFixed(1);
  return {
    label,
    kmRange: `${startKm}–${endKm} km`,
    segCount: n,
    dominantWind,
    meanVAppMs: Number((sumVa / n).toFixed(1)),
    meanWbgtC: Number((sumW / n).toFixed(1)),
    meanSNetW: Math.round(sumS / n),
    deadzoneCount: dz,
  };
}

/**
 * Compute symmetric lane multiplier for same-direction multi-lap passes (1..6+).
 * Pure same-direction loops center symmetrically around the road centerline.
 * Hybrid repeated out-and-back passes sit neatly on the right-hand side of travel
 * so outgoing laps never collide with returning laps.
 */
function computeLaneSlot(
  passIndex: number,
  passCount: number,
  hasOpposing: boolean
): number {
  const clampedCount = Math.max(1, Math.min(6, passCount));
  const clampedIdx = Math.max(0, Math.min(clampedCount - 1, passIndex));

  if (hasOpposing) {
    if (clampedCount === 1) return 1.0;
    // Stack repeated passes side-by-side on the right side of travel direction
    const step = clampedCount === 2 ? 0.85 : clampedCount === 3 ? 0.72 : 0.62;
    return 0.58 + clampedIdx * step;
  }

  if (clampedCount === 1) return 0;
  if (clampedCount === 2) return clampedIdx === 0 ? -0.82 : 0.82;
  if (clampedCount === 3) return (clampedIdx - 1) * 1.18; // [-1.18, 0, +1.18]
  if (clampedCount === 4) return (clampedIdx - 1.5) * 1.05; // [-1.575, -0.525, +0.525, +1.575]
  return (clampedIdx - (clampedCount - 1) * 0.5) * 0.92;
}

export function analyzeRouteGeometry(
  rawSegments: SimulatedSegment[],
  splitEnabled: boolean
): RouteGeometryAnalysis {
  const n = rawSegments.length;
  if (n === 0) {
    return {
      segments: [],
      hasOverlap: false,
      isOutAndBack: false,
      maxPassCount: 1,
      turnaroundIdx: null,
      turnaroundKm: null,
      laneOffsetM: 0,
      totalDistM: 0,
      outboundStats: null,
      returnStats: null,
    };
  }

  // 1. Cumulative distance & bounding-box span
  const cumDistM = new Float64Array(n);
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (let i = 0; i < n; i++) {
    const s = rawSegments[i];
    if (s.lat < minLat) minLat = s.lat;
    if (s.lat > maxLat) maxLat = s.lat;
    if (s.lon < minLon) minLon = s.lon;
    if (s.lon > maxLon) maxLon = s.lon;
    if (i > 0) {
      const prev = rawSegments[i - 1];
      cumDistM[i] = cumDistM[i - 1] + Math.max(1, haversineM(prev.lat, prev.lon, s.lat, s.lon));
    }
  }
  const totalDistM = cumDistM[n - 1] + (rawSegments[n - 1].dist_m ?? 50);
  const avgSegM = Math.max(1, totalDistM / Math.max(1, n));
  const midLat = (minLat + maxLat) * 0.5;
  const cosLat = Math.max(0.2, Math.cos(midLat * DEG2RAD));
  const spanM = Math.max(800, haversineM(minLat, minLon, maxLat, maxLon));

  // 1b. Detect 400m athletics track loops (compact oval repeated multiple times,
  //     even with a short warm-up/cool-down jog or GPS drift).
  let isTrack = false;
  if (n >= 12 && totalDistM >= 650) {
    const sortedLats = rawSegments.map((s) => s.lat).sort((a, b) => a - b);
    const sortedLons = rawSegments.map((s) => s.lon).sort((a, b) => a - b);
    const p10 = Math.floor((n - 1) * 0.08);
    const p90 = Math.ceil((n - 1) * 0.92);
    const coreH = Math.max(10, (sortedLats[p90] - sortedLats[p10]) * 111320);
    const coreW = Math.max(10, (sortedLons[p90] - sortedLons[p10]) * 111320 * cosLat);
    const coreDiagM = Math.hypot(coreW, coreH);
    const coreMax = Math.max(coreW, coreH);
    const coreMin = Math.max(1, Math.min(coreW, coreH));
    const aspect = coreMax / coreMin;
    const compactionRatio = totalDistM / Math.max(80, coreDiagM);

    // Sum signed heading changes along ~22m chords so 6m high-res track jitter never skews turn sum
    let totalTurnDeg = 0;
    let prevBearing: number | null = null;
    let anchorIdx = 0;
    for (let i = 1; i < n; i++) {
      if (avgSegM < 20 && cumDistM[i] - cumDistM[anchorIdx] < 22) continue;
      let b: number;
      if (avgSegM < 20) {
        const dx = (rawSegments[i].lon - rawSegments[anchorIdx].lon) * cosLat;
        const dy = rawSegments[i].lat - rawSegments[anchorIdx].lat;
        b = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
      } else {
        b = rawSegments[i].bearing;
      }
      if (prevBearing !== null) {
        const dB = ((((b - prevBearing) % 360) + 540) % 360) - 180;
        totalTurnDeg += dB;
      }
      prevBearing = b;
      anchorIdx = i;
    }

    isTrack =
      coreDiagM >= 95 &&
      coreDiagM <= 300 &&
      coreMax <= 265 &&
      aspect <= 4.5 &&
      compactionRatio >= 3.2 &&
      Math.abs(totalTurnDeg) >= 520;
  }

  // Realistic tight lane spacing (~4.5m) on a 400m track so split lanes stay inside the oval
  const laneOffsetM = isTrack ? 4.5 : Math.min(130, Math.max(28, spanM * 0.0125));

  // 2. Unit forward vectors (east, north) for each segment
  const fx = new Float64Array(n);
  const fy = new Float64Array(n);
  const tanStep = isTrack && avgSegM < 20 ? Math.max(1, Math.min(3, Math.round(14 / avgSegM))) : 1;
  for (let i = 0; i < n; i++) {
    const a = rawSegments[Math.max(0, i - tanStep)];
    const b = rawSegments[Math.min(n - 1, i + tanStep)];
    const dx = (b.lon - a.lon) * cosLat;
    const dy = b.lat - a.lat;
    const len = Math.hypot(dx, dy);
    if (len > 1e-9) {
      fx[i] = dx / len;
      fy[i] = dy / len;
    } else {
      const br = rawSegments[i].bearing * DEG2RAD;
      fx[i] = Math.sin(br);
      fy[i] = Math.cos(br);
    }
  }

  // 3. Detect overlapping passes (both opposing out-and-back and N same-direction laps)
  const rawOverlap = new Float64Array(n);
  const rawPassIndex = new Int16Array(n);
  const rawPassCount = new Int16Array(n).fill(1);
  const opposingPartner = new Int32Array(n).fill(-1);
  let opposingCount = 0;
  let sameDirCount = 0;
  const overlapRadiusM = isTrack ? 28 : Math.min(85, Math.max(55, laneOffsetM * 2.2));
  const clusterGapM = isTrack ? 220 : 280;

  const minIdxSep = isTrack && avgSegM < 25 ? Math.max(3, Math.round(90 / avgSegM)) : 3;
  for (let i = 0; i < n; i++) {
    const si = rawSegments[i];
    let bestOppIdx = -1;
    let bestOppDist = Infinity;
    const sameMatches: Array<{ idx: number; dist: number }> = [];

    for (let j = 0; j < n; j++) {
      if (Math.abs(i - j) < minIdxSep) continue;
      if (Math.abs(cumDistM[i] - cumDistM[j]) < 120) continue;
      const dM = haversineM(si.lat, si.lon, rawSegments[j].lat, rawSegments[j].lon);
      if (dM <= overlapRadiusM) {
        const dot = fx[i] * fx[j] + fy[i] * fy[j];
        if (dot < -0.25) {
          if (dM < bestOppDist) {
            bestOppDist = dM;
            bestOppIdx = j;
          }
        } else if (dot > 0.35) {
          sameMatches.push({ idx: j, dist: dM });
        }
      }
    }

    // Cluster same-direction matches (including `i` itself) into distinct chronological passes
    if (sameMatches.length > 0) {
      const allPassPts: Array<{ idx: number; dist: number; isSelf: boolean }> = [
        ...sameMatches.map((m) => ({ idx: m.idx, dist: m.dist, isSelf: false })),
        { idx: i, dist: 0, isSelf: true },
      ];
      allPassPts.sort((a, b) => a.idx - b.idx);

      const clusters: Array<{ repIdx: number; hasSelf: boolean; lastIdx: number }> = [];
      for (const pt of allPassPts) {
        const prev = clusters[clusters.length - 1];
        if (
          prev &&
          !pt.isSelf &&
          !prev.hasSelf &&
          cumDistM[pt.idx] - cumDistM[prev.lastIdx] <= clusterGapM
        ) {
          prev.lastIdx = pt.idx;
        } else if (
          prev &&
          pt.isSelf &&
          cumDistM[pt.idx] - cumDistM[prev.lastIdx] <= clusterGapM * 0.45
        ) {
          prev.hasSelf = true;
          prev.lastIdx = pt.idx;
        } else if (
          prev &&
          prev.hasSelf &&
          cumDistM[pt.idx] - cumDistM[prev.lastIdx] <= clusterGapM * 0.45
        ) {
          prev.lastIdx = pt.idx;
        } else {
          clusters.push({ repIdx: pt.idx, hasSelf: pt.isSelf, lastIdx: pt.idx });
        }
      }

      // Cap gracefully at 6 simultaneous passes
      const cappedTotal = Math.min(6, clusters.length);
      if (cappedTotal >= 2) {
        const selfClusterIdx = clusters.findIndex((c) => c.hasSelf);
        rawPassCount[i] = cappedTotal;
        rawPassIndex[i] = selfClusterIdx >= 0 ? Math.min(cappedTotal - 1, selfClusterIdx) : 0;
        sameDirCount++;
      }
    }

    if (bestOppIdx !== -1) {
      rawOverlap[i] = 1;
      opposingPartner[i] = bestOppIdx;
      opposingCount++;
    } else if (rawPassCount[i] >= 2) {
      rawOverlap[i] = 1;
    }
  }

  // 3b. Stabilize same-direction passCount & passIndex along consecutive segments
  //     so brief GPS drift on a corner never snaps a loop to a different lane.
  const passCount = new Int16Array(rawPassCount);
  const passIndex = new Int16Array(rawPassIndex);

  // Mode helper over small integer values (0..6)
  const modeInWindow = (
    arr: Int16Array,
    center: number,
    radius: number,
    onlyMultiPass: boolean
  ): number => {
    const counts = new Int32Array(7);
    const lo = Math.max(0, center - radius);
    const hi = Math.min(n - 1, center + radius);
    let bestVal = arr[center];
    let bestCnt = 0;
    for (let k = lo; k <= hi; k++) {
      if (onlyMultiPass && rawPassCount[k] < 2) continue;
      const v = Math.max(0, Math.min(6, arr[k]));
      counts[v]++;
      // Higher weight for closer segments inside the smoothing window
      const w = radius + 1 - Math.abs(k - center);
      if (counts[v] * 10 + w > bestCnt) {
        bestCnt = counts[v] * 10 + w;
        bestVal = v;
      }
    }
    return bestVal;
  };

  if (sameDirCount >= 4) {
    // First determine global dominant multi-pass count (ignore rare 1-segment blips)
    const globalHist = new Int32Array(7);
    for (let i = 0; i < n; i++) {
      if (rawPassCount[i] >= 2) {
        globalHist[Math.min(6, rawPassCount[i])]++;
      }
    }
    let dominantMultiCount = 1;
    let dominantHits = 0;
    for (let c = 2; c <= 6; c++) {
      if (globalHist[c] >= Math.max(4, Math.floor(sameDirCount * 0.1))) {
        dominantMultiCount = c;
        dominantHits = globalHist[c];
      }
    }

    // Majority filter passCount first (distance-aware window for high-res tracks)
    const modeWinR = isTrack && avgSegM < 25 ? Math.min(18, Math.max(5, Math.round(60 / avgSegM))) : 5;
    const maxBridgeGap = isTrack && avgSegM < 25 ? Math.min(28, Math.max(6, Math.round(90 / avgSegM))) : 6;
    for (let i = 0; i < n; i++) {
      if (rawPassCount[i] >= 2) {
        const smoothedC = modeInWindow(rawPassCount, i, modeWinR, true);
        // If most of the course is clearly N loops (e.g. 3 loops of a 5k), avoid dropping
        // isolated corners down to 2 lanes — preserve clean N-lane separation!
        if (dominantMultiCount >= 2 && dominantHits >= Math.floor(sameDirCount * 0.35)) {
          passCount[i] = Math.max(smoothedC, dominantMultiCount);
        } else {
          passCount[i] = smoothedC;
        }
      }
    }

    // Majority filter passIndex over distance-aware window
    for (let i = 0; i < n; i++) {
      if (passCount[i] >= 2) {
        const smoothedIdx = modeInWindow(rawPassIndex, i, modeWinR, true);
        passIndex[i] = Math.max(0, Math.min(passCount[i] - 1, smoothedIdx));
      }
    }

    // Bridge short single-segment/corner gaps where overlap dipped slightly below radius
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 1; i < n - 1; i++) {
        if (passCount[i] < 2) {
          let left = i - 1;
          while (left >= 0 && i - left <= maxBridgeGap && passCount[left] < 2) left--;
          let right = i + 1;
          while (right < n && right - i <= maxBridgeGap && passCount[right] < 2) right++;
          if (
            left >= 0 &&
            right < n &&
            passCount[left] >= 2 &&
            passCount[right] >= 2 &&
            passIndex[left] === passIndex[right]
          ) {
            passCount[i] = Math.max(passCount[left], passCount[right]);
            passIndex[i] = passIndex[left];
            rawOverlap[i] = 1;
          }
        }
      }
    }

    // Clamp passIndex consistently if passCount increased during bridging/promotion
    for (let i = 0; i < n; i++) {
      if (passCount[i] >= 2) {
        // Assign passIndex cleanly using chronological bucket check when a promoted corner
        // dropped a match (keeps loop 1, 2, 3 order strictly consistent!)
        passIndex[i] = Math.max(0, Math.min(passCount[i] - 1, passIndex[i]));
      }
    }
  }

  let maxPassCount = 1;
  for (let i = 0; i < n; i++) {
    if (passCount[i] > maxPassCount) maxPassCount = passCount[i];
  }

  const overlapFraction = (opposingCount + sameDirCount) / Math.max(1, n);
  const hasOverlap =
    overlapFraction >= 0.12 || opposingCount >= 6 || sameDirCount >= 8 || maxPassCount >= 2;

  // 4. Detect true 180-degree turnaround apex using mirrored opposing-track symmetry + ~150m heading reversal
  //    (prevents 90-degree bends or mid-route roundabouts from ever triggering a false turnaround).
  let turnaroundIdx: number | null = null;
  let turnaroundKm: number | null = null;
  const isOutAndBack = opposingCount >= Math.max(6, Math.floor(n * 0.15));

  const meanHeadingVec = (fromIdx: number, toIdx: number): [number, number] | null => {
    const lo = Math.max(0, fromIdx);
    const hi = Math.min(n - 1, toIdx);
    if (lo > hi) return null;
    let sx = 0;
    let sy = 0;
    for (let k = lo; k <= hi; k++) {
      sx += fx[k];
      sy += fy[k];
    }
    const len = Math.hypot(sx, sy);
    if (len < 1e-6) return null;
    return [sx / len, sy / len];
  };

  const countBehindDist = (idx: number, targetM: number): number => {
    let k = idx - 1;
    while (k > 0 && cumDistM[idx] - cumDistM[k] < targetM) k--;
    return Math.max(2, idx - k);
  };

  const countAheadDist = (idx: number, targetM: number): number => {
    let k = idx + 1;
    while (k < n - 1 && cumDistM[k] - cumDistM[idx] < targetM) k++;
    return Math.max(2, k - idx);
  };

  if (isOutAndBack && n >= 8) {
    const startLat = rawSegments[0].lat;
    const startLon = rawSegments[0].lon;
    let bestIdx = -1;
    let bestScore = -Infinity;

    const minSearch = Math.max(2, Math.floor(n * 0.08));
    const maxSearch = Math.min(n - 3, Math.ceil(n * 0.92));

    for (let i = minSearch; i <= maxSearch; i++) {
      const maxProbe = Math.min(20, i, n - 1 - i);
      let symMatches = 0;
      let weightedSym = 0;
      for (let k = 1; k <= maxProbe; k++) {
        const preIdx = i - k;
        const oppIdx = opposingPartner[preIdx];
        if (oppIdx <= i) continue;
        const dPre = cumDistM[i] - cumDistM[preIdx];
        const dPost = cumDistM[oppIdx] - cumDistM[i];
        const idxGap = oppIdx - i;
        if (
          idxGap <= Math.max(10, k * 1.65 + 6) &&
          dPost <= Math.max(220, dPre * 1.5 + 160)
        ) {
          symMatches++;
          weightedSym += 1 + Math.max(0, (maxProbe - k) / Math.max(1, maxProbe)) * 0.5;
        }
      }

      if (symMatches < 2) continue;

      const preSpan = countBehindDist(i, 150);
      const postSpan = countAheadDist(i, 150);
      const preVec = meanHeadingVec(i - preSpan, i - 1);
      const postVec = meanHeadingVec(i + 1, i + postSpan);
      let reversalDot = 0;
      if (preVec && postVec) {
        reversalDot = preVec[0] * postVec[0] + preVec[1] * postVec[1];
      }

      if (reversalDot > -0.25 && symMatches < 6) continue;

      const distFromStart = haversineM(startLat, startLon, rawSegments[i].lat, rawSegments[i].lon);
      const reversalScore = Math.max(0, -reversalDot) * 420;
      const score = weightedSym * 160 + reversalScore + distFromStart * 0.12;

      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx !== -1) {
      turnaroundIdx = bestIdx;
      turnaroundKm = Number((cumDistM[bestIdx] / 1000).toFixed(2));
    }
  }

  // 5. Smooth overlap weights & lane slots for seamless lane transitions
  const smoothWeight = new Float64Array(n);
  const rawLaneSlot = new Float64Array(n);
  const smoothLaneSlot = new Float64Array(n);

  if (hasOverlap && splitEnabled) {
    for (let i = 0; i < n; i++) {
      rawLaneSlot[i] = computeLaneSlot(passIndex[i], passCount[i], opposingPartner[i] !== -1);
    }

    for (let i = 0; i < n; i++) {
      let accW = 0;
      let cntW = 0;
      let accSlot = 0;
      let cntSlot = 0;
      const isOpp = opposingPartner[i] !== -1;

      for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
        accW += rawOverlap[k];
        cntW++;
        // Don't smear opposing out-and-back lane slots across same-direction loop boundaries
        if ((opposingPartner[k] !== -1) === isOpp) {
          const weight = k === i ? 2 : 1;
          accSlot += rawLaneSlot[k] * weight;
          cntSlot += weight;
        }
      }
      smoothWeight[i] = accW / Math.max(1, cntW);
      smoothLaneSlot[i] = cntSlot > 0 ? accSlot / cntSlot : rawLaneSlot[i];
    }
  }

  // 6. Compute miter-clamped right-hand vertex normals & separated visLat/visLon
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * cosLat;

  const segments: DisplaySegment[] = rawSegments.map((s, i) => {
    const { relation, align } = classifyRelativeWind(s.bearing, s.wind_from_deg);
    let leg: LegDirection = "loop";
    const oppIdx = opposingPartner[i];
    if (isOutAndBack && turnaroundIdx !== null) {
      if (oppIdx !== -1) {
        const sameSideOfTurn =
          (i <= turnaroundIdx && oppIdx <= turnaroundIdx) ||
          (i > turnaroundIdx && oppIdx > turnaroundIdx);
        if (sameSideOfTurn) {
          leg = i < oppIdx ? "outbound" : "return";
        } else {
          leg = i <= turnaroundIdx ? "outbound" : "return";
        }
      } else {
        leg = i <= turnaroundIdx ? "outbound" : "return";
      }
    } else if (oppIdx !== -1) {
      leg = i < oppIdx ? "outbound" : "return";
    }

    let visLat = s.lat;
    let visLon = s.lon;

    const w = smoothWeight[i];
    if (w > 0.01 && n >= 2) {
      const iPrev = Math.max(0, i - 1);
      const iNext = Math.min(n - 1, i + 1);
      const nxIn = i > 0 ? fy[iPrev] : fy[i];
      const nyIn = i > 0 ? -fx[iPrev] : -fx[i];
      const nxOut = i < n - 1 ? fy[iNext] : fy[i];
      const nyOut = i < n - 1 ? -fx[iNext] : -fx[i];

      const sx = nxIn + nxOut;
      const sy = nyIn + nyOut;
      const sumLen = Math.hypot(sx, sy);

      // Cleanly taper offset down to zero right at a sharp 180-deg turnaround apex
      // so outbound & return lanes converge neatly to the exact turnaround tip.
      let taper = 1.0;
      if (sumLen < 0.75) {
        taper = Math.max(0, sumLen / 0.75);
      }

      if (sumLen > 1e-4 && taper > 0) {
        const ux = sx / sumLen;
        const uy = sy / sumLen;
        // Miter boost up to 1.4x on 90-degree bends
        const cosHalf = Math.max(0.7, sumLen * 0.5);
        const miterScale = Math.min(1.4, 1 / cosHalf);
        const distShiftM = laneOffsetM * w * taper * miterScale * smoothLaneSlot[i];

        visLon = s.lon + (ux * distShiftM) / mPerDegLon;
        visLat = s.lat + (uy * distShiftM) / mPerDegLat;
      }
    }

    return {
      ...s,
      visLat,
      visLon,
      overlapWeight: w,
      leg,
      passIndex: passIndex[i],
      passCount: passCount[i],
      windRelation: relation,
      windAlign: align,
      cumDistM: cumDistM[i],
    };
  });

  const outboundSegs = isOutAndBack ? segments.filter((s) => s.leg === "outbound") : [];
  const returnSegs = isOutAndBack ? segments.filter((s) => s.leg === "return") : [];

  return {
    segments,
    hasOverlap,
    isOutAndBack,
    isTrack,
    maxPassCount,
    turnaroundIdx,
    turnaroundKm,
    laneOffsetM: Number(laneOffsetM.toFixed(1)),
    totalDistM,
    outboundStats: summarizeLeg("Going (Out)", outboundSegs),
    returnStats: summarizeLeg("Coming Back", returnSegs),
  };
}

/**
 * Unroll any route strictly to the side (left-to-right / eastward) like a tightened horizontal coil:
 *   pos'(i) = (x(i) + cumDist(i) * d*, y(i))
 * Sweeps candidate drifts and picks the Pareto-minimal knee d* where distant passes just clear
 * each other (stopping the moment extra stretch stops meaningfully reducing overlap). This avoids
 * over-stretching the second/later loops and keeps exact 1:1 vertical proportions and real shapes.
 */
export function applyUnrollGeometry(
  analysis: RouteGeometryAnalysis,
  unrollEnabled: boolean
): RouteGeometryAnalysis {
  if (!unrollEnabled || analysis.segments.length < 2) return analysis;

  const segs = analysis.segments;
  const n = segs.length;

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const s of segs) {
    if (s.lat < minLat) minLat = s.lat;
    if (s.lat > maxLat) maxLat = s.lat;
    if (s.lon < minLon) minLon = s.lon;
    if (s.lon > maxLon) maxLon = s.lon;
  }

  const midLat = (minLat + maxLat) * 0.5;
  const midLon = (minLon + maxLon) * 0.5;
  const cosLat = Math.max(0.2, Math.cos(midLat * DEG2RAD));
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * cosLat;

  const mx = new Float64Array(n);
  const my = new Float64Array(n);
  const cumDist = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    mx[i] = (segs[i].lon - midLon) * mPerDegLon;
    my[i] = (segs[i].lat - midLat) * mPerDegLat;
    if (i > 0) {
      cumDist[i] = cumDist[i - 1] + Math.hypot(mx[i] - mx[i - 1], my[i] - my[i - 1]);
    }
  }

  const spanFloorM = analysis.isTrack ? 40 : 120;
  const rawSpanX = (maxLon - minLon) * mPerDegLon;
  const rawSpanY = (maxLat - minLat) * mPerDegLat;
  const origSpanX = Math.max(spanFloorM, rawSpanX);
  const origSpanY = Math.max(spanFloorM, rawSpanY);
  const origMaxSpan = Math.max(origSpanX, origSpanY);

  const unrollX = new Float64Array(n);
  const unrollY = new Float64Array(n);

  // Special case: a flat E-W out-and-back collapses onto the same latitude under pure horizontal shift,
  // so unfold outbound and return cleanly side-by-side eastward at true arc-length scale.
  const isFlatEwOutAndBack =
    analysis.isOutAndBack && !analysis.isTrack && rawSpanX > Math.max(1, rawSpanY) * 3.5;

  if (isFlatEwOutAndBack) {
    const minFloorM = 2.0;
    for (let i = 1; i < n; i++) {
      const dx = mx[i] - mx[i - 1];
      const dy = my[i] - my[i - 1];
      const ds = Math.hypot(dx, dy);
      const minStepX = Math.max(ds * 0.32, minFloorM);
      const stepX = Math.max(minStepX, Math.sqrt(Math.max(0, ds * ds - dy * dy)));
      unrollX[i] = unrollX[i - 1] + stepX;
      unrollY[i] = my[i];
    }
  } else {
    // Subsample evenly up to ~170 points for fast continuous overlap evaluation
    const maxSamplePts = 170;
    const sampleIdx: number[] = [];
    if (n <= maxSamplePts) {
      for (let i = 0; i < n; i++) sampleIdx.push(i);
    } else {
      const step = (n - 1) / (maxSamplePts - 1);
      for (let k = 0; k < maxSamplePts; k++) {
        sampleIdx.push(Math.min(n - 1, Math.round(k * step)));
      }
    }
    const m = sampleIdx.length;
    const sx = new Float64Array(m);
    const sy = new Float64Array(m);
    const sd = new Float64Array(m);
    for (let k = 0; k < m; k++) {
      const idx = sampleIdx[k];
      sx[k] = mx[idx];
      sy[k] = my[idx];
      sd[k] = cumDist[idx];
    }

    // Ignore local consecutive segments/hairpins; measure true pass-to-pass ribbon overlap
    const minGapDist = Math.max(analysis.isTrack ? 70 : 220, origMaxSpan * 0.25);
    const clearRadius = Math.max(analysis.isTrack ? 6 : 25, origMaxSpan * 0.045);
    const clearRadiusSq = clearRadius * clearRadius;

    // Precompute which point pairs are far enough apart along the route and share similar Y
    // (Y never changes under pure horizontal drift, so Y-pruning makes each candidate near-instant).
    const computeOverlapFrac = (d: number): number => {
      const ux = new Float64Array(m);
      for (let k = 0; k < m; k++) {
        ux[k] = sx[k] + sd[k] * d;
      }
      let closeCount = 0;
      for (let a = 0; a < m; a++) {
        const ax = ux[a];
        const ay = sy[a];
        const ad = sd[a];
        let hit = false;
        for (let b = 0; b < m; b++) {
          const dy = ay - sy[b];
          if (Math.abs(dy) >= clearRadius) continue;
          if (Math.abs(ad - sd[b]) < minGapDist) continue;
          const dx = ax - ux[b];
          if (Math.abs(dx) >= clearRadius) continue;
          if (dx * dx + dy * dy < clearRadiusSq) {
            hit = true;
            break;
          }
        }
        if (hit) closeCount++;
      }
      return closeCount / m;
    };

    // Pure point-to-point route with virtually zero overlap stays at its real shape
    const overlapAtZero = computeOverlapFrac(0);
    let optimalD = 0;

    if (overlapAtZero > 0.015) {
      const dMin = 0.08;
      const dMax = 0.56;
      const steps = 24;
      const candidates: Array<{ d: number; frac: number }> = [];
      let minFrac = Infinity;

      for (let s = 0; s <= steps; s++) {
        const d = dMin + ((dMax - dMin) * s) / steps;
        const frac = computeOverlapFrac(d);
        candidates.push({ d, frac });
        if (frac < minFrac) minFrac = frac;
      }

      // Pareto knee selection: pick the TIGHTEST (smallest) d that gets within 2% of the best
      // achievable overlap. Extra horizontal pull beyond the knee only stretches loops needlessly
      // without removing the unavoidable single trochoid crossing on closed loops.
      const kneeThreshold = minFrac + 0.02;
      optimalD = candidates[candidates.length - 1].d;
      for (const c of candidates) {
        if (c.frac <= kneeThreshold) {
          optimalD = c.d;
          break;
        }
      }
    }

    for (let i = 0; i < n; i++) {
      unrollX[i] = mx[i] + cumDist[i] * optimalD;
      unrollY[i] = my[i];
    }
  }

  let uMinX = Infinity;
  let uMaxX = -Infinity;
  for (let i = 0; i < n; i++) {
    if (unrollX[i] < uMinX) uMinX = unrollX[i];
    if (unrollX[i] > uMaxX) uMaxX = unrollX[i];
  }

  // Re-center the unrolled coil over the original run's geographic midpoint
  const centerShiftX = -(uMinX + uMaxX) * 0.5;
  const totalUnrollW = Math.max(spanFloorM, uMaxX - uMinX);
  const spanRatio = Math.max(1.0, totalUnrollW / origMaxSpan);

  const unrolledSegments: DisplaySegment[] = segs.map((s, i) => {
    const visLon = Math.max(-179, Math.min(179, midLon + (unrollX[i] + centerShiftX) / mPerDegLon));
    const visLat = Math.max(-82, Math.min(82, midLat + unrollY[i] / mPerDegLat));
    return {
      ...s,
      visLon,
      visLat,
    };
  });

  return {
    ...analysis,
    segments: unrolledSegments,
    isUnrolled: true,
    unrollSpanRatio: Number(spanRatio.toFixed(2)),
  };
}
