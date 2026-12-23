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
  const endKm = ((segs[n - 1].cumDistM + 50) / 1000).toFixed(1);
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
  const totalDistM = cumDistM[n - 1] + 50;
  const midLat = (minLat + maxLat) * 0.5;
  const cosLat = Math.max(0.2, Math.cos(midLat * DEG2RAD));
  const spanM = Math.max(800, haversineM(minLat, minLon, maxLat, maxLon));
  const laneOffsetM = Math.min(130, Math.max(28, spanM * 0.0125));

  // 2. Unit forward vectors (east, north) for each segment
  const fx = new Float64Array(n);
  const fy = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = rawSegments[Math.max(0, i - 1)];
    const b = rawSegments[Math.min(n - 1, i + 1)];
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

  // 3. Detect overlapping passes (both opposing out-and-back and same-direction multi-lap)
  const rawOverlap = new Float64Array(n);
  const sameDirSecondPass = new Uint8Array(n);
  const opposingPartner = new Int32Array(n).fill(-1);
  let opposingCount = 0;
  let sameDirCount = 0;
  const overlapRadiusM = Math.min(85, Math.max(55, laneOffsetM * 2.2));

  for (let i = 0; i < n; i++) {
    const si = rawSegments[i];
    let bestOppIdx = -1;
    let bestOppDist = Infinity;
    let hasSameLater = false;
    let hasSameEarlier = false;
    for (let j = 0; j < n; j++) {
      if (Math.abs(i - j) < 3) continue;
      if (Math.abs(cumDistM[i] - cumDistM[j]) < 120) continue;
      const dM = haversineM(si.lat, si.lon, rawSegments[j].lat, rawSegments[j].lon);
      if (dM <= overlapRadiusM) {
        const dot = fx[i] * fx[j] + fy[i] * fy[j];
        if (dot < -0.25) {
          if (dM < bestOppDist) {
            bestOppDist = dM;
            bestOppIdx = j;
          }
        } else if (dot > 0.35 && bestOppIdx === -1) {
          if (j < i) hasSameEarlier = true;
          else hasSameLater = true;
        }
      }
    }
    if (bestOppIdx !== -1) {
      rawOverlap[i] = 1;
      opposingPartner[i] = bestOppIdx;
      opposingCount++;
    } else if (hasSameEarlier || hasSameLater) {
      rawOverlap[i] = 1;
      sameDirCount++;
      if (hasSameEarlier) sameDirSecondPass[i] = 1;
    }
  }

  const overlapFraction = (opposingCount + sameDirCount) / Math.max(1, n);
  const hasOverlap = overlapFraction >= 0.12 || opposingCount >= 6 || sameDirCount >= 8;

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
      // Mirrored inbound/outbound symmetry: segments just before `i` should pair with
      // opposing-direction segments just after `i` at matching distances from `i`.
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
          // Closer pairs to the apex carry slightly higher weight so the pin lands dead-center
          weightedSym += 1 + Math.max(0, (maxProbe - k) / Math.max(1, maxProbe)) * 0.5;
        }
      }

      if (symMatches < 2) continue;

      // Average heading over ~150m before vs ~150m after `i` to distinguish true 180° turns
      // from mid-route 90° corners or roundabouts.
      const preSpan = countBehindDist(i, 150);
      const postSpan = countAheadDist(i, 150);
      const preVec = meanHeadingVec(i - preSpan, i - 1);
      const postVec = meanHeadingVec(i + 1, i + postSpan);
      let reversalDot = 0;
      if (preVec && postVec) {
        reversalDot = preVec[0] * postVec[0] + preVec[1] * postVec[1];
      }

      // Require clear directional reversal (~105°+) unless symmetry is overwhelming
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

  // 5. Smooth overlap weights over +/- 2 segments for seamless transition
  const smoothWeight = new Float64Array(n);
  if (hasOverlap && splitEnabled) {
    for (let i = 0; i < n; i++) {
      let acc = 0;
      let cnt = 0;
      for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
        acc += rawOverlap[k];
        cnt++;
      }
      smoothWeight[i] = acc / Math.max(1, cnt);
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
      // If a spur/secondary out-and-back places both opposing lanes on the same side of the
      // primary turnaround, label the earlier pass "outbound" and the later pass "return"
      // so parallel opposing lanes never both read "Returning".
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
        const lapFlip = sameDirSecondPass[i] === 1 ? -1 : 1;
        const distShiftM = laneOffsetM * w * taper * miterScale * lapFlip;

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
    turnaroundIdx,
    turnaroundKm,
    laneOffsetM: Number(laneOffsetM.toFixed(1)),
    totalDistM,
    outboundStats: summarizeLeg("Going (Out)", outboundSegs),
    returnStats: summarizeLeg("Coming Back", returnSegs),
  };
}
