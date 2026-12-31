import type {
  DisciplineMode,
  FitnessActivityPoint,
  HeatAcclimatizationReport,
  RouteSegment,
  SimulateResponse,
} from "../types/telemetry";
import { formatPaceOrSpeedValue } from "./heatInsights";

export interface RouteRepeatRun {
  id: string;
  name: string;
  dateIso: string;
  distanceKm: number;
  durationMin: number;
  clockSpeedMs: number;
  coolSpeedMs: number;
  clockPaceLabel: string;
  coolPaceLabel: string;
  avgHr: number | null;
  wbgtC: number;
  startHour: number | null;
  efficiency: number | null; // speed (m/min) per bpm
  relativeEffort: number;
  isCurrent: boolean;
}

export interface RoutePaceEffortSummary {
  currentClockPaceLabel: string;
  priorAvgClockPaceLabel: string;
  currentRelativeEffort: number;
  priorAvgRelativeEffort: number;
  priorCount: number;
  paceDeltaSecPerKm: number; // negative = today faster than route avg
  effortVerdict: string;
}

export interface RouteVsLastComparison {
  daysAgo: number;
  lastDateIso: string;
  lastName: string;
  lastClockPaceLabel: string;
  lastCoolPaceLabel: string;
  lastAvgHr: number | null;
  lastWbgtC: number;
  clockDeltaSecPerKm: number; // negative = today faster
  coolDeltaSecPerKm: number; // negative = today faster
  hrDeltaBpm: number | null; // negative = today lower HR
  wbgtDeltaC: number; // positive = today hotter
  verdict: string;
}

export interface RouteHistoryInsight {
  isDemo: boolean;
  timesRunTotal: number;
  isRouteDebut: boolean;
  matchBasis: "gps" | "name" | "distance";
  scopeLabel: string; // e.g., "On this loop" or "Similar ~10K runs"
  rankLabel: string; // e.g., "#2 of 7 heat-adjusted"
  currentRank: number;
  runs: RouteRepeatRun[]; // chronological, up to 6 prior + current run at end
  allRuns: RouteRepeatRun[]; // chronological, every matched prior run + current run at end
  vsLast: RouteVsLastComparison | null;
  routePaceEffort: RoutePaceEffortSummary | null;
}

export interface RunDiscoveryCard {
  id: string;
  kicker: string;
  stat: string;
  title: string;
  detail: string;
  tone: "cream" | "orange" | "ink";
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

function normalizeName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Estimates heat-adjusted cool-equivalent speed (12°C baseline) for historical summary runs
 * using the same physiological penalty curve as computeHeatPaceAnalysis.
 */
function estimateCoolSpeedFromWbgt(
  actualSpeedMs: number,
  wbgtC: number,
  mode: DisciplineMode
): number {
  const safe = Math.max(0.5, actualSpeedMs);
  if (wbgtC <= 15) return safe;
  const excess = wbgtC - 15;
  const pctPerDeg = mode === "cycling" ? 0.0042 : 0.0096;
  const penaltyFrac = Math.min(0.28, excess * pctPerDeg + Math.max(0, excess - 10) * 0.003);
  return safe * (1 + penaltyFrac);
}

function daysBetweenIso(earlierIso: string, laterIso: string): number {
  const a = Date.parse(`${earlierIso}T12:00:00Z`);
  const b = Date.parse(`${laterIso}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86400000));
}

function formatHourShort(hour: number): string {
  const h = ((Math.round(hour) % 24) + 24) % 24;
  if (h === 0) return "12 AM";
  if (h === 12) return "12 PM";
  return h < 12 ? `${h} AM` : `${h - 12} PM`;
}

function collectUniqueHistory(acclimReport: HeatAcclimatizationReport | null): FitnessActivityPoint[] {
  const tl = acclimReport?.fitness?.timeline ?? [];
  const seen = new Set<string>();
  const out: FitnessActivityPoint[] = [];
  for (const day of tl) {
    for (const act of day.activities) {
      if (seen.has(act.id)) continue;
      seen.add(act.id);
      if (act.distanceKm < 0.5 || act.durationMin < 3) continue;
      out.push(act);
    }
  }
  return out;
}

export function computeRouteHistory(params: {
  startLat: number | null;
  startLon: number | null;
  distanceKm: number;
  routeName: string;
  dateIso: string;
  durationSec: number;
  clockSpeedMs: number;
  coolSpeedMs: number;
  avgHr: number | null;
  wbgtC: number;
  startHour: number;
  mode: DisciplineMode;
  acclimReport: HeatAcclimatizationReport | null;
  activeStravaActivityId: string | null;
}): RouteHistoryInsight | null {
  const {
    startLat,
    startLon,
    distanceKm,
    routeName,
    dateIso,
    durationSec,
    clockSpeedMs,
    coolSpeedMs,
    avgHr,
    wbgtC,
    startHour,
    mode,
    acclimReport,
    activeStravaActivityId,
  } = params;

  const all = collectUniqueHistory(acclimReport).filter((a) => a.sport === mode);
  if (all.length === 0) return null;

  const isDemo = acclimReport?.source === "sample";
  const normCurrent = normalizeName(routeName);
  const currentKm = Math.max(0.5, distanceKm);

  const withoutCurrent = all.filter((a) => {
    if (activeStravaActivityId && String(a.id) === String(activeStravaActivityId)) return false;
    if (dateIso && a.dateIso > dateIso) return false;
    if (a.dateIso === dateIso && Math.abs(a.distanceKm - currentKm) <= 0.35) return false;
    return true;
  });

  // 1) GPS start proximity + similar distance (primary)
  let matchBasis: "gps" | "name" | "distance" = "gps";
  let matched: FitnessActivityPoint[] = [];

  if (startLat != null && startLon != null && Number.isFinite(startLat) && Number.isFinite(startLon)) {
    matched = withoutCurrent.filter((a) => {
      if (a.startLat == null || a.startLon == null) return false;
      const distM = haversineMeters(startLat, startLon, a.startLat, a.startLon);
      const distRatio = Math.abs(a.distanceKm - currentKm) / currentKm;
      return distM <= 650 && distRatio <= 0.16;
    });
  }

  // 2) Fallback: normalized route name + distance
  if (matched.length === 0 && normCurrent.length >= 4 && normCurrent !== "outdoor run") {
    matched = withoutCurrent.filter((a) => {
      const na = normalizeName(a.name);
      const distRatio = Math.abs(a.distanceKm - currentKm) / currentKm;
      return distRatio <= 0.16 && (na === normCurrent || na.includes(normCurrent) || normCurrent.includes(na));
    });
    if (matched.length > 0) matchBasis = "name";
  }

  // 3) Fallback for debut routes: compare against similar-distance recent runs
  const isRouteDebut = matched.length === 0;
  let scopeLabel = "On this loop";
  if (isRouteDebut) {
    matchBasis = "distance";
    matched = withoutCurrent
      .filter((a) => Math.abs(a.distanceKm - currentKm) / currentKm <= 0.25)
      .slice(-6);
    scopeLabel = `Similar ~${Math.round(currentKm)}K runs`;
  }

  const sortedPrior = matched.slice().sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  const recentPrior = sortedPrior.slice(-6);

  const hrMaxEst = Math.max(175, acclimReport?.fitness?.model?.estHrMaxBpm ?? 190);
  const computeRelativeEffort = (
    durationMin: number,
    avgHrVal: number | null,
    speedMs: number
  ): number => {
    const dur = Math.max(5, durationMin);
    if (avgHrVal != null && Number.isFinite(avgHrVal) && avgHrVal >= 70) {
      const hrr = Math.max(0.25, Math.min(1.06, (avgHrVal - 55) / Math.max(85, hrMaxEst - 55)));
      return Math.max(8, Math.round(dur * (0.45 + 1.65 * Math.pow(hrr, 2.2))));
    }
    const refSpeed = mode === "cycling" ? 7.5 : 3.2;
    const ratio = Math.max(0.45, Math.min(1.4, speedMs / refSpeed));
    return Math.max(8, Math.round(dur * (0.5 + 0.9 * Math.pow(ratio, 2))));
  };

  const toRepeatRun = (a: FitnessActivityPoint): RouteRepeatRun => {
    const spd =
      a.avgSpeedMs && a.avgSpeedMs > 0.5
        ? a.avgSpeedMs
        : (a.distanceKm * 1000) / Math.max(60, a.durationMin * 60);
    const adjSpd = estimateCoolSpeedFromWbgt(spd, a.wbgtC, mode);
    const eff = a.avgHr && a.avgHr >= 80 ? (spd * 60) / a.avgHr : null;
    return {
      id: a.id,
      name: a.name,
      dateIso: a.dateIso,
      distanceKm: a.distanceKm,
      durationMin: a.durationMin,
      clockSpeedMs: spd,
      coolSpeedMs: adjSpd,
      clockPaceLabel: formatPaceOrSpeedValue(spd, mode),
      coolPaceLabel: formatPaceOrSpeedValue(adjSpd, mode),
      avgHr: a.avgHr,
      wbgtC: a.wbgtC,
      startHour: a.startHour ?? null,
      efficiency: eff != null ? Number(eff.toFixed(3)) : null,
      relativeEffort: computeRelativeEffort(a.durationMin, a.avgHr, spd),
      isCurrent: false,
    };
  };

  const currentRun: RouteRepeatRun = {
    id: activeStravaActivityId ?? "current",
    name: routeName,
    dateIso,
    distanceKm: Number(currentKm.toFixed(1)),
    durationMin: Math.round(durationSec / 60),
    clockSpeedMs,
    coolSpeedMs,
    clockPaceLabel: formatPaceOrSpeedValue(clockSpeedMs, mode),
    coolPaceLabel: formatPaceOrSpeedValue(coolSpeedMs, mode),
    avgHr,
    wbgtC: Number(wbgtC.toFixed(1)),
    startHour: Math.round(startHour),
    efficiency: avgHr && avgHr >= 80 ? Number(((clockSpeedMs * 60) / avgHr).toFixed(3)) : null,
    relativeEffort: computeRelativeEffort(durationSec / 60, avgHr, clockSpeedMs),
    isCurrent: true,
  };

  const runs = [...recentPrior.map(toRepeatRun), currentRun];
  const allPriorRuns = sortedPrior.map(toRepeatRun);

  // Rank heat-adjusted speed across all matched runs + current
  const rankedByCool = [...allPriorRuns, currentRun].sort((a, b) => b.coolSpeedMs - a.coolSpeedMs);
  const currentRank = rankedByCool.findIndex((r) => r.isCurrent) + 1;
  const totalCompared = rankedByCool.length;
  const rankLabel =
    totalCompared <= 1
      ? "Baseline set"
      : currentRank === 1
        ? `Fastest heat-adjusted of ${totalCompared}`
        : `#${currentRank} of ${totalCompared} heat-adjusted`;

  // Direct comparison vs most recent prior run
  let vsLast: RouteVsLastComparison | null = null;
  if (recentPrior.length > 0) {
    const prev = toRepeatRun(recentPrior[recentPrior.length - 1]);
    const todayClockSecKm = 1000 / Math.max(0.5, clockSpeedMs);
    const prevClockSecKm = 1000 / Math.max(0.5, prev.clockSpeedMs);
    const todayCoolSecKm = 1000 / Math.max(0.5, coolSpeedMs);
    const prevCoolSecKm = 1000 / Math.max(0.5, prev.coolSpeedMs);

    const clockDeltaSecPerKm = Math.round(todayClockSecKm - prevClockSecKm);
    const coolDeltaSecPerKm = Math.round(todayCoolSecKm - prevCoolSecKm);
    const hrDeltaBpm =
      avgHr != null && prev.avgHr != null ? Math.round(avgHr - prev.avgHr) : null;
    const wbgtDeltaC = Number((wbgtC - prev.wbgtC).toFixed(1));
    const daysAgo = daysBetweenIso(prev.dateIso, dateIso);

    const parts: string[] = [];
    if (Math.abs(coolDeltaSecPerKm) >= 2) {
      parts.push(
        coolDeltaSecPerKm < 0
          ? `${Math.abs(coolDeltaSecPerKm)} s/km faster adjusted`
          : `${coolDeltaSecPerKm} s/km slower adjusted`
      );
    } else {
      parts.push("Within 1 s/km adjusted");
    }
    if (hrDeltaBpm != null && Math.abs(hrDeltaBpm) >= 2) {
      parts.push(hrDeltaBpm < 0 ? `${Math.abs(hrDeltaBpm)} bpm lower` : `+${hrDeltaBpm} bpm higher`);
    }

    vsLast = {
      daysAgo,
      lastDateIso: prev.dateIso,
      lastName: prev.name,
      lastClockPaceLabel: prev.clockPaceLabel,
      lastCoolPaceLabel: prev.coolPaceLabel,
      lastAvgHr: prev.avgHr,
      lastWbgtC: prev.wbgtC,
      clockDeltaSecPerKm,
      coolDeltaSecPerKm,
      hrDeltaBpm,
      wbgtDeltaC,
      verdict: parts.join(" · "),
    };
  }

  // Aggregate real avg pace & Strava-style Relative Effort vs all prior runs on this route
  let routePaceEffort: RoutePaceEffortSummary | null = null;
  if (allPriorRuns.length > 0) {
    const priorAvgSpeedMs =
      allPriorRuns.reduce((acc, r) => acc + r.clockSpeedMs, 0) / allPriorRuns.length;
    const priorAvgRelativeEffort = Math.round(
      allPriorRuns.reduce((acc, r) => acc + r.relativeEffort, 0) / allPriorRuns.length
    );
    const todaySecKm = 1000 / Math.max(0.5, clockSpeedMs);
    const priorSecKm = 1000 / Math.max(0.5, priorAvgSpeedMs);
    const paceDeltaSecPerKm = Math.round(todaySecKm - priorSecKm);
    const effortDiff = currentRun.relativeEffort - priorAvgRelativeEffort;
    const effortVerdict =
      effortDiff >= 8
        ? "Harder than your usual loop."
        : effortDiff <= -8
          ? "Lighter than your usual loop."
          : "Right in line with your usual loop.";
    routePaceEffort = {
      currentClockPaceLabel: currentRun.clockPaceLabel,
      priorAvgClockPaceLabel: formatPaceOrSpeedValue(priorAvgSpeedMs, mode),
      currentRelativeEffort: currentRun.relativeEffort,
      priorAvgRelativeEffort,
      priorCount: allPriorRuns.length,
      paceDeltaSecPerKm,
      effortVerdict,
    };
  }

  return {
    isDemo,
    timesRunTotal: isRouteDebut ? 1 : sortedPrior.length + 1,
    isRouteDebut,
    matchBasis,
    scopeLabel,
    rankLabel,
    currentRank,
    runs,
    allRuns: [...allPriorRuns, currentRun],
    vsLast,
    routePaceEffort,
  };
}

export function computeRunDiscoveries(params: {
  simData: SimulateResponse;
  rawSegments: RouteSegment[];
  mode: DisciplineMode;
  isTrack: boolean;
  startHour: number;
  acclimReport: HeatAcclimatizationReport | null;
  routeHistory: RouteHistoryInsight | null;
  hrDriftBpm: number | null;
  paceFadePct: number;
}): RunDiscoveryCard[] {
  const {
    simData,
    mode,
    isTrack,
    startHour,
    acclimReport,
    routeHistory,
    hrDriftBpm,
    paceFadePct,
  } = params;

  const sum = simData.summary;
  const segs = simData.segments;
  const candidates: Array<RunDiscoveryCard & { score: number }> = [];
  const allHistory = collectUniqueHistory(acclimReport).filter((a) => a.sport === mode);

  // 1. Season Heat Rank
  if (allHistory.length >= 8) {
    const hotterCount = allHistory.filter((a) => a.wbgtC > sum.mean_wbgt_c + 0.1).length;
    const rank = hotterCount + 1;
    const total = allHistory.length + 1;
    const topPct = Math.max(1, Math.round((rank / total) * 100));
    const isHotNotable = topPct <= 25;
    candidates.push({
      id: "season-heat-rank",
      score: isHotNotable ? 95 : 58,
      kicker: acclimReport?.source === "sample" ? "Heat rank · Demo" : "Season heat rank",
      stat: isHotNotable ? `#${rank}` : `Top ${topPct}%`,
      title: isHotNotable
        ? `${rank === 1 ? "Hottest" : `#${rank} hottest`} run of ${total}`
        : `Cooler than ${100 - topPct}% of your runs`,
      detail: `Mean perceived temp hit ${sum.mean_wbgt_c.toFixed(1)}°C (peak ${sum.peak_wbgt_c.toFixed(1)}°C).`,
      tone: "orange",
    });
  }

  // 2. Pacing Split & HR Drift
  if (segs.length >= 8) {
    const half = Math.floor(segs.length / 2);
    let v1 = 0;
    let v2 = 0;
    for (let i = 0; i < segs.length; i++) {
      if (i < half) v1 += segs[i].v_seg_ms;
      else v2 += segs[i].v_seg_ms;
    }
    const s1 = 1000 / Math.max(0.5, v1 / half);
    const s2 = 1000 / Math.max(0.5, v2 / Math.max(1, segs.length - half));
    const splitDiff = Math.round(s2 - s1); // negative = faster 2nd half

    if (mode === "running") {
      const isNeg = splitDiff <= -3;
      const isEven = Math.abs(splitDiff) <= 4;
      candidates.push({
        id: "split-discipline",
        score: isNeg ? 90 : isEven ? 78 : 72,
        kicker: "Split pacing",
        stat: isNeg ? `${splitDiff} s/km` : isEven ? "Even" : `+${splitDiff} s/km`,
        title: isNeg
          ? "Negative split finish"
          : isEven
            ? "Held an even pace"
            : "Second half slowed down",
        detail:
          hrDriftBpm != null
            ? `Half 2 ran ${formatPaceOrSpeedValue(v2 / Math.max(1, segs.length - half), mode)} with ${hrDriftBpm >= 0 ? "+" : ""}${Math.round(hrDriftBpm)} bpm HR drift.`
            : `Half 1 averaged ${formatPaceOrSpeedValue(v1 / half, mode)}, half 2 averaged ${formatPaceOrSpeedValue(v2 / Math.max(1, segs.length - half), mode)}.`,
        tone: "cream",
      });
    } else if (Math.abs(paceFadePct) >= 1) {
      candidates.push({
        id: "split-discipline",
        score: 70,
        kicker: "Pacing trend",
        stat: `${paceFadePct > 0 ? "-" : "+"}${Math.abs(paceFadePct).toFixed(1)}%`,
        title: paceFadePct < 0 ? "Faster second half" : "Second-half speed fade",
        detail: `Mean speed held at ${formatPaceOrSpeedValue(sum.mean_speed_ms, mode)} overall.`,
        tone: "cream",
      });
    }
  }

  // 3. Sweat & Fluid Loss
  if (Number.isFinite(sum.total_fluid_loss_l) && sum.total_fluid_loss_l >= 0.35) {
    const liters = sum.total_fluid_loss_l;
    const bottles = liters / 0.5;
    candidates.push({
      id: "sweat-loss",
      score: liters >= 1.0 ? 86 : 64,
      kicker: "Fluid loss",
      stat: `${liters.toFixed(1)} L`,
      title: `About ${bottles.toFixed(1)} running bottles`,
      detail: `Estimated sweat rate ${sum.mean_sweat_l_hr.toFixed(2)} L/hr across ${Math.round(sum.est_duration_min)} min.`,
      tone: "ink",
    });
  }

  // 4. Time-of-Day Habit
  const hours = allHistory
    .map((a) => a.startHour)
    .filter((h): h is number => h != null && Number.isFinite(h));
  if (hours.length >= 6) {
    const isCurrentLate = startHour >= 15;
    const sameBucket = hours.filter((h) => (isCurrentLate ? h >= 15 : h < 11)).length;
    const pct = Math.round((sameBucket / hours.length) * 100);
    if (pct >= 45 || pct <= 25) {
      candidates.push({
        id: "time-habit",
        score: 74,
        kicker: "Clock habit",
        stat: `${pct}%`,
        title: isCurrentLate
          ? pct >= 50
            ? "Afternoon runner pattern"
            : "Rare late start for you"
          : pct >= 50
            ? "Morning runner pattern"
            : "Off-pattern early start",
        detail: `You started at ${formatHourShort(startHour)}, and ${pct}% of tracked runs fall in that window.`,
        tone: "cream",
      });
    }
  }

  // 5. Track loop note or route repeat milestone
  if (isTrack) {
    candidates.push({
      id: "track-session",
      score: 82,
      kicker: "Venue detected",
      stat: "400m",
      title: "Athletics track loop",
      detail: `Unrolled geometry switches cleanly to lap-based analysis.`,
      tone: "orange",
    });
  } else if (routeHistory && !routeHistory.isRouteDebut && routeHistory.currentRank === 1) {
    candidates.push({
      id: "route-pr",
      score: 88,
      kicker: "Loop milestone",
      stat: `#1 / ${routeHistory.timesRunTotal}`,
      title: "Fastest heat-adjusted run here",
      detail: `Best adjusted pace across all ${routeHistory.timesRunTotal} logged efforts on this loop.`,
      tone: "orange",
    });
  }

  // Sort by score descending, pick top 3 with distinct tones when possible
  candidates.sort((a, b) => b.score - a.score);
  const picked: RunDiscoveryCard[] = [];
  for (const c of candidates) {
    if (picked.length >= 3) break;
    picked.push({
      id: c.id,
      kicker: c.kicker,
      stat: c.stat,
      title: c.title,
      detail: c.detail,
      tone: picked.length === 0 ? "cream" : picked.length === 1 ? "orange" : "ink",
    });
  }
  return picked;
}
