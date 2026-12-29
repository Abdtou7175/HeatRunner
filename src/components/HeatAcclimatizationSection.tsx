import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Info, Link2, Loader2, RefreshCw, X } from "lucide-react";
import type {
  AcclimatizationActivityPoint,
  AcclimatizationApiResponse,
  AcclimatizationDayPoint,
  AcclimatizationSyncProgress,
  FitnessActivityPoint,
  FitnessDayPoint,
  FitnessStimulusBand,
  HeatAcclimatizationReport,
  HeatStressBand,
} from "../types/telemetry";
import { useIsMobile } from "../hooks/useIsMobile";
import { getTodayLocalIso } from "../utils/timezone";
import { getConditionMeta, getFitnessPeakMeta } from "../utils/readiness";
import {
  classifyVo2Category,
  computeVo2Axis,
  getVo2ScalePct,
} from "../utils/vo2max";

export interface FitnessSummarySnapshot {
  ctl: number;
  atl: number;
  tsb: number;
  restStreakDays: number;
  source: "strava" | "sample";
  estHrMaxBpm?: number;
  medianRunSpeedMs?: number | null;
  medianRideSpeedMs?: number | null;
}

interface HeatAcclimatizationSectionProps {
  stravaStatusChecked: boolean;
  stravaConnected: boolean;
  stravaConnecting: boolean;
  onConnectStrava: () => void;
  requestedViewMode?: { mode: "heat" | "fitness"; seq: number } | null;
  onFitnessSummary?: (summary: FitnessSummarySnapshot | null) => void;
}

type RangeWindow = "730" | "365" | "180" | "90" | "30";

const RANGE_OPTIONS: ReadonlyArray<{ id: RangeWindow; shortLabel: string; longLabel: string }> = [
  { id: "730", shortLabel: "2Y", longLabel: "2-year" },
  { id: "365", shortLabel: "1Y", longLabel: "1-year" },
  { id: "180", shortLabel: "6M", longLabel: "6-month" },
  { id: "90", shortLabel: "90D", longLabel: "90-day" },
  { id: "30", shortLabel: "30D", longLabel: "30-day" },
];

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function formatShortDate(iso: string | null, includeYear = false): string {
  if (!iso || iso.length < 10) return "--";
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  if (!Number.isFinite(m) || !Number.isFinite(d) || m < 1 || m > 12) return iso;
  if (includeYear) {
    return `${MONTH_SHORT[m - 1]} ${d}, '${iso.slice(2, 4)}`;
  }
  return `${MONTH_SHORT[m - 1]} ${d}`;
}

function formatFullDate(iso: string): string {
  if (iso.length < 10) return iso;
  const y = iso.slice(0, 4);
  return `${formatShortDate(iso)}, ${y}`;
}

function bandColor(band: HeatStressBand): string {
  switch (band) {
    case "extreme":
      return "#8e1b00";
    case "hot":
      return "#f15007";
    case "warm":
      return "#c87b16";
    default:
      return "#6a6c6f";
  }
}

function bandLabel(band: HeatStressBand): string {
  switch (band) {
    case "extreme":
      return "Extreme";
    case "hot":
      return "Hot";
    case "warm":
      return "Warm";
    default:
      return "Cool";
  }
}

function statusToneClass(status: HeatAcclimatizationReport["current"]["status"]): string {
  switch (status) {
    case "Heat Adapted":
      return "text-[var(--orange-safety)]";
    case "Moderately Acclimated":
      return "text-[var(--black-ink)]";
    case "Building":
      return "text-[var(--cobalt)]";
    case "Decaying":
      return "text-[var(--grey-dark)]";
    default:
      return "text-[var(--grey-mid)]";
  }
}

function fitnessBandColor(band: FitnessStimulusBand): string {
  switch (band) {
    case "high":
      return "#8e1b00";
    case "threshold":
      return "#f15007";
    case "base":
      return "#c87b16";
    default:
      return "#6a6c6f";
  }
}

function fitnessBandLabel(band: FitnessStimulusBand): string {
  switch (band) {
    case "high":
      return "High";
    case "threshold":
      return "Threshold";
    case "base":
      return "Base";
    default:
      return "Easy";
  }
}

function computeFitnessAxis(rawMax: number): { max: number; ticks: number[] } {
  const minNeeded = Math.max(4, rawMax * 1.1);
  const niceSteps = [1, 2, 4, 5, 8, 10, 15, 20, 25, 30, 40, 50, 75, 100];
  let bestMax = Infinity;
  let bestStep = 1;
  let bestIntervals = 4;

  for (const intervals of [4, 5, 3]) {
    const targetStep = minNeeded / intervals;
    const step =
      niceSteps.find((s) => s >= targetStep) ?? Math.ceil(targetStep / 25) * 25;
    const candidateMax = step * intervals;
    if (
      candidateMax < bestMax ||
      (candidateMax === bestMax && intervals === 4)
    ) {
      bestMax = candidateMax;
      bestStep = step;
      bestIntervals = intervals;
    }
  }

  const ticks: number[] = [];
  for (let i = 0; i <= bestIntervals; i++) {
    ticks.push(i * bestStep);
  }
  return { max: bestMax, ticks };
}

export const HeatAcclimatizationSection: React.FC<HeatAcclimatizationSectionProps> = ({
  stravaStatusChecked,
  stravaConnected,
  stravaConnecting,
  onConnectStrava,
  requestedViewMode = null,
  onFitnessSummary,
}) => {
  const [report, setReport] = useState<HeatAcclimatizationReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncProgress, setSyncProgress] = useState<AcclimatizationSyncProgress | null>(null);
  const [stabilizing, setStabilizing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<"heat" | "fitness">("fitness");
  const [range, setRange] = useState<RangeWindow>("180");
  const [vo2Range, setVo2Range] = useState<"730" | "365" | "180">("180");
  const isMobile = useIsMobile();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [vo2HoverIdx, setVo2HoverIdx] = useState<number | null>(null);
  const [showScoreInfo, setShowScoreInfo] = useState(false);

  const scoreInfoRef = useRef<HTMLDivElement | null>(null);
  const pollSeqRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!showScoreInfo) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (scoreInfoRef.current && !scoreInfoRef.current.contains(event.target as Node)) {
        setShowScoreInfo(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowScoreInfo(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [showScoreInfo]);

  useEffect(() => {
    if (!requestedViewMode) return;
    setViewMode(requestedViewMode.mode);
    setHoverIdx(null);
  }, [requestedViewMode]);

  useEffect(() => {
    if (!onFitnessSummary) return;
    if (!report?.fitness || (report.source === "strava" && report.totals.weatherMatchedSessions === 0)) {
      onFitnessSummary(null);
      return;
    }
    const cur = report.fitness.current;
    const seenIds = new Set<string>();
    const runSpeeds: number[] = [];
    const rideSpeeds: number[] = [];
    for (const day of report.fitness.timeline) {
      for (const act of day.activities) {
        if (seenIds.has(act.id)) continue;
        seenIds.add(act.id);
        if (act.distanceKm > 0.4 && act.durationMin > 2) {
          const spd = (act.distanceKm * 1000) / (act.durationMin * 60);
          if (act.sport === "running" && spd >= 1.5 && spd <= 7.0) {
            runSpeeds.push(spd);
          } else if (act.sport === "cycling" && spd >= 3.0 && spd <= 18.0) {
            rideSpeeds.push(spd);
          }
        }
      }
    }
    const medianOf = (arr: number[]): number | null => {
      if (arr.length < 3) return null;
      const sorted = arr.slice().sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
    };
    onFitnessSummary({
      ctl: cur.ctl,
      atl: cur.atl,
      tsb: cur.tsb,
      restStreakDays: cur.restStreakDays,
      source: report.source,
      estHrMaxBpm: report.fitness.model.estHrMaxBpm,
      medianRunSpeedMs: medianOf(runSpeeds),
      medianRideSpeedMs: medianOf(rideSpeeds),
    });
  }, [report, onFitnessSummary]);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const startSync = useCallback(
    (force = false) => {
      clearPollTimer();
      const seq = ++pollSeqRef.current;

      // Always hide any stale or partial report while loading the complete activity log
      setReport(null);
      setLoading(true);
      setStabilizing(false);
      setSyncProgress(null);
      setError(null);

      let lastCount: number | null = null;
      let stableStreak = 0;

      const pollOnce = async (isFirstCall: boolean) => {
        if (pollSeqRef.current !== seq) return;
        try {
          const todayIso = getTodayLocalIso();
          const params = new URLSearchParams({ end_date: todayIso });
          if (force && isFirstCall) params.set("force", "1");

          const res = await fetch(`/api/strava/acclimatization?${params.toString()}`, {
            credentials: "include",
          });
          if (pollSeqRef.current !== seq) return;

          if (!res.ok) {
            const errBody = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(errBody.error || "Unable to load heat acclimatization data.");
          }

          const payload = (await res.json()) as AcclimatizationApiResponse;
          if (pollSeqRef.current !== seq) return;

          if (payload.progress) {
            setSyncProgress(payload.progress);
          }

          if (payload.status === "syncing" || !payload.report) {
            const observed =
              payload.progress?.weatherMatchedActivities ||
              payload.progress?.activitiesFound ||
              0;
            lastCount = observed;
            stableStreak = 0;
            setStabilizing(false);
            pollTimerRef.current = window.setTimeout(() => {
              void pollOnce(false);
            }, 650);
            return;
          }

          // For real Strava data, verify the logged activity count has stopped changing
          // across a confirmation check before revealing any acclimatization charts.
          const finalCount = payload.report.totals.weatherMatchedSessions;
          if (payload.report.source === "strava") {
            if (lastCount !== null && lastCount === finalCount) {
              stableStreak += 1;
            } else {
              lastCount = finalCount;
              stableStreak = 1;
            }

            if (stableStreak < 2) {
              setStabilizing(true);
              pollTimerRef.current = window.setTimeout(() => {
                void pollOnce(false);
              }, 500);
              return;
            }
          }

          setReport(payload.report);
          setHoverIdx(null);
          setStabilizing(false);
          setLoading(false);
        } catch (err) {
          if (pollSeqRef.current !== seq) return;
          setError(err instanceof Error ? err.message : "Failed to load heat acclimatization.");
          setStabilizing(false);
          setLoading(false);
        }
      };

      void pollOnce(true);
    },
    [clearPollTimer]
  );

  useEffect(() => {
    if (!stravaStatusChecked) return;
    startSync(false);
    return () => {
      pollSeqRef.current += 1;
      clearPollTimer();
    };
  }, [stravaStatusChecked, stravaConnected, startSync, clearPollTimer]);

  const activeRangeMeta = useMemo(
    () => RANGE_OPTIONS.find((o) => o.id === range) ?? RANGE_OPTIONS[2],
    [range]
  );

  const isDemo = report?.source === "sample";
  const showYearInDates = range === "730" || range === "365";

  const visibleDays = useMemo<AcclimatizationDayPoint[]>(() => {
    if (!report) return [];
    const count = Number(range);
    if (report.timeline.length <= count) return report.timeline;
    return report.timeline.slice(report.timeline.length - count);
  }, [report, range]);

  // Recompute window-scoped stats dynamically whenever the user switches 2Y / 1Y / 6M / 90D / 30D
  const windowStats = useMemo(() => {
    const bands = { cool: 0, warm: 0, hot: 0, extreme: 0 };
    let weatherMatchedSessions = 0;
    let heatSessionsCount = 0;
    let totalHeatMin = 0;
    let peakAcclimPct = 0;
    let peakAcclimDateIso: string | null = null;
    let hottestWbgtC: number | null = null;
    let hottestDateIso: string | null = null;
    const allActs: AcclimatizationActivityPoint[] = [];

    for (const day of visibleDays) {
      if (day.acclimPct > peakAcclimPct) {
        peakAcclimPct = day.acclimPct;
        peakAcclimDateIso = day.dateIso;
      }
      for (const act of day.activities) {
        allActs.push(act);
        weatherMatchedSessions += 1;
        bands[act.band] += 1;
        if ((act.wbgtC >= 19.5 || act.airTempC >= 23.0) && act.durationMin >= 15) {
          heatSessionsCount += 1;
          totalHeatMin += act.durationMin;
        }
        if (hottestWbgtC === null || act.wbgtC > hottestWbgtC) {
          hottestWbgtC = act.wbgtC;
          hottestDateIso = act.dateIso;
        }
      }
    }

    const heatSessionSharePct =
      weatherMatchedSessions > 0
        ? Math.round((heatSessionsCount / weatherMatchedSessions) * 100)
        : 0;

    const notableHeatSessions = allActs
      .filter((a) => a.thermalDose > 0.05)
      .sort((a, b) => b.wbgtC - a.wbgtC || b.thermalDose - a.thermalDose)
      .slice(0, 4);

    return {
      weatherMatchedSessions,
      heatSessionsCount,
      heatSessionSharePct,
      totalHeatHours: Number((totalHeatMin / 60).toFixed(1)),
      peakAcclimPct,
      peakAcclimDateIso,
      hottestWbgtC,
      hottestDateIso,
      bands,
      notableHeatSessions,
    };
  }, [visibleDays]);

  const activeDay = useMemo<AcclimatizationDayPoint | null>(() => {
    if (visibleDays.length === 0) return null;
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < visibleDays.length) {
      return visibleDays[hoverIdx];
    }
    return visibleDays[visibleDays.length - 1];
  }, [visibleDays, hoverIdx]);

  const fitnessReport = report?.fitness ?? null;

  const visibleFitnessDays = useMemo<FitnessDayPoint[]>(() => {
    if (!fitnessReport) return [];
    const count = Number(range);
    if (fitnessReport.timeline.length <= count) return fitnessReport.timeline;
    return fitnessReport.timeline.slice(fitnessReport.timeline.length - count);
  }, [fitnessReport, range]);

  const fitnessWindowStats = useMemo(() => {
    const bands = { easy: 0, base: 0, threshold: 0, high: 0 };
    let runsCount = 0;
    let totalDistanceKm = 0;
    let totalMin = 0;
    let totalLoad = 0;
    let peakCtl = 0;
    let peakCtlDateIso: string | null = null;
    let peakAtl = 0;
    const allActs: FitnessActivityPoint[] = [];

    for (const day of visibleFitnessDays) {
      if (day.ctl > peakCtl) {
        peakCtl = day.ctl;
        peakCtlDateIso = day.dateIso;
      }
      if (day.atl > peakAtl) {
        peakAtl = day.atl;
      }
      for (const act of day.activities) {
        allActs.push(act);
        runsCount += 1;
        bands[act.stimulusBand] += 1;
        totalDistanceKm += act.distanceKm;
        totalMin += act.durationMin;
        totalLoad += act.fitnessLoad;
      }
    }

    const topFitnessSessions = allActs
      .slice()
      .sort((a, b) => b.fitnessLoad - a.fitnessLoad || b.durationMin - a.durationMin)
      .slice(0, 4);

    return {
      runsCount,
      totalDistanceKm: Math.round(totalDistanceKm),
      totalHours: Number((totalMin / 60).toFixed(1)),
      avgLoadPerRun: runsCount > 0 ? Math.round(totalLoad / runsCount) : 0,
      peakCtl: Number(peakCtl.toFixed(1)),
      peakAtl: Number(peakAtl.toFixed(1)),
      peakCtlDateIso,
      bands,
      topFitnessSessions,
    };
  }, [visibleFitnessDays]);

  const fitnessAxis = useMemo(() => {
    return computeFitnessAxis(fitnessWindowStats.peakCtl);
  }, [fitnessWindowStats.peakCtl]);
  const fitnessYAxisMax = fitnessAxis.max;

  const vo2Summary = useMemo(() => {
    if (!fitnessReport?.vo2 || fitnessReport.vo2.current == null) {
      return null;
    }
    const current = fitnessReport.vo2.current;
    const { category, toneClass } = classifyVo2Category(current);
    return {
      current,
      delta42d: fitnessReport.vo2.delta42d,
      peak: fitnessReport.vo2.peak,
      peakDateIso: fitnessReport.vo2.peakDateIso,
      sampleCount: fitnessReport.vo2.sampleCount,
      heatAdjustedCount: fitnessReport.vo2.heatAdjustedCount,
      raceCount: fitnessReport.vo2.raceCount,
      excludedCount: fitnessReport.vo2.excludedCount,
      method: fitnessReport.vo2.method,
      hrMaxSource: fitnessReport.model.hrMaxSource ?? "estimated",
      estHrMaxBpm: fitnessReport.model.estHrMaxBpm,
      category,
      toneClass,
      scalePct: getVo2ScalePct(current),
    };
  }, [fitnessReport]);

  const fitnessHeroMeta = useMemo(() => {
    if (!fitnessReport) return null;
    const tl = fitnessReport.timeline;
    // Prior peak excludes the last 7 days so pushing past your old max clearly shows "New peak"
    const priorCutoff = Math.max(1, tl.length - 7);
    let priorPeakCtl = 0;
    for (let i = 0; i < priorCutoff; i++) {
      if (tl[i].ctl > priorPeakCtl) priorPeakCtl = tl[i].ctl;
    }
    return getFitnessPeakMeta({
      ctl: fitnessReport.current.ctl,
      priorPeakCtl,
      delta7dCtl: fitnessReport.current.delta7dCtl,
    });
  }, [fitnessReport]);

  // Helper to find the most recent activity load and days since that run as of any timeline index
  const getLastRunInfoAtIndex = useCallback((timeline: FitnessDayPoint[], idx: number) => {
    for (let i = idx; i >= 0; i--) {
      const day = timeline[i];
      if (day.activities.length > 0) {
        const dayLoad = day.activities.reduce((sum, a) => sum + a.fitnessLoad, 0);
        return {
          lastRunLoad: dayLoad,
          daysSinceLastRun: idx - i,
          lastRunName: day.activities
            .slice()
            .sort((a, b) => b.fitnessLoad - a.fitnessLoad)[0].name,
        };
      }
    }
    return { lastRunLoad: null, daysSinceLastRun: null, lastRunName: null };
  }, []);

  const conditionHeroMeta = useMemo(() => {
    if (!fitnessReport || fitnessReport.timeline.length === 0) return null;
    const lastIdx = fitnessReport.timeline.length - 1;
    const lastRun = getLastRunInfoAtIndex(fitnessReport.timeline, lastIdx);
    return getConditionMeta({
      ctl: fitnessReport.current.ctl,
      atl: fitnessReport.current.atl,
      tsb: fitnessReport.current.tsb,
      restStreakDays: fitnessReport.current.restStreakDays,
      lastRunLoad: lastRun.lastRunLoad,
      daysSinceLastRun: lastRun.daysSinceLastRun,
    });
  }, [fitnessReport, getLastRunInfoAtIndex]);

  const activeFitnessDay = useMemo<FitnessDayPoint | null>(() => {
    if (visibleFitnessDays.length === 0) return null;
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < visibleFitnessDays.length) {
      return visibleFitnessDays[hoverIdx];
    }
    return visibleFitnessDays[visibleFitnessDays.length - 1];
  }, [visibleFitnessDays, hoverIdx]);

  const activeDayCondition = useMemo(() => {
    if (visibleFitnessDays.length === 0) return null;
    const idx =
      hoverIdx !== null && hoverIdx >= 0 && hoverIdx < visibleFitnessDays.length
        ? hoverIdx
        : visibleFitnessDays.length - 1;
    const d = visibleFitnessDays[idx];
    const lastRun = getLastRunInfoAtIndex(visibleFitnessDays, idx);
    return getConditionMeta({
      ctl: d.ctl,
      atl: d.atl,
      tsb: d.tsb,
      restStreakDays: d.restStreakDays,
      lastRunLoad: lastRun.lastRunLoad,
      daysSinceLastRun: lastRun.daysSinceLastRun,
    });
  }, [visibleFitnessDays, hoverIdx, getLastRunInfoAtIndex]);

  // Responsive SVG chart geometry so mobile text stays readable and desktop fits cleanly in one viewport
  const W = isMobile ? 360 : 1120;
  const H = isMobile ? 225 : 215;
  const PAD_L = isMobile ? 34 : 42;
  const PAD_R = isMobile ? 10 : 14;
  const PAD_T = isMobile ? 22 : 14;
  const PAD_B = isMobile ? 28 : 24;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const barWidth = useMemo(() => {
    if (isMobile) {
      if (range === "30") return 4.5;
      if (range === "90") return 2.8;
      if (range === "180") return 2.2;
      if (range === "365") return 1.6;
      return 1.3;
    }
    if (range === "30") return 8;
    if (range === "90") return 5;
    if (range === "180") return 3.5;
    if (range === "365") return 2.2;
    return 1.6;
  }, [range, isMobile]);

  const chartGeometry = useMemo(() => {
    const n = visibleDays.length;
    if (n < 2) {
      return {
        acclimPath: "",
        acclimArea: "",
        xTicks: [] as Array<{ x: number; label: string }>,
        sessionBars: [] as Array<{
          x: number;
          yTop: number;
          h: number;
          color: string;
          idx: number;
        }>,
      };
    }

    const xOf = (i: number) => PAD_L + (i / (n - 1)) * plotW;
    const yOf = (pct: number) => PAD_T + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;

    const acclimPts: string[] = [];
    const sessionBars: Array<{
      x: number;
      yTop: number;
      h: number;
      color: string;
      idx: number;
    }> = [];

    for (let i = 0; i < n; i++) {
      const d = visibleDays[i];
      const x = xOf(i);
      const yA = yOf(d.acclimPct);
      acclimPts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${yA.toFixed(1)}`);

      if (d.dailyDose > 0.04 && d.maxWbgtC !== null) {
        const barH = Math.max(8, Math.min(plotH * 0.42, (d.dailyDose / 1.4) * (plotH * 0.42)));
        const band: HeatStressBand =
          d.maxWbgtC >= 27 ? "extreme" : d.maxWbgtC >= 23 ? "hot" : "warm";
        sessionBars.push({
          x,
          yTop: PAD_T + plotH - barH,
          h: barH,
          color: bandColor(band),
          idx: i,
        });
      }
    }

    const acclimPath = acclimPts.join(" ");
    const baseBottom = (PAD_T + plotH).toFixed(1);
    const acclimArea = `${acclimPath} L${xOf(n - 1).toFixed(1)},${baseBottom} L${xOf(0).toFixed(
      1
    )},${baseBottom} Z`;

    // X-axis ticks scaled cleanly for both mobile (4-5 crisp ticks) and desktop
    const xTicks: Array<{ x: number; label: string }> = [];
    if (range === "30") {
      const step = isMobile ? 9 : 5;
      for (let i = 0; i < n; i += step) {
        xTicks.push({ x: xOf(i), label: formatShortDate(visibleDays[i].dateIso) });
      }
      const lastX = xTicks[xTicks.length - 1]?.x ?? -999;
      if (xOf(n - 1) - lastX >= (isMobile ? 54 : 38)) {
        xTicks.push({ x: xOf(n - 1), label: formatShortDate(visibleDays[n - 1].dateIso) });
      }
    } else {
      const minGapPx = isMobile
        ? range === "730"
          ? 76
          : 66
        : range === "730"
          ? 86
          : range === "365"
            ? 68
            : 64;
      let lastMonth = "";
      let lastYear = "";
      for (let i = 0; i < n; i++) {
        const iso = visibleDays[i].dateIso;
        const ym = iso.slice(0, 7);
        if (ym !== lastMonth) {
          lastMonth = ym;
          const x = xOf(i);
          if (i === 0 || x - (xTicks[xTicks.length - 1]?.x ?? -999) >= minGapPx) {
            const yr = iso.slice(2, 4);
            const mNum = Number(ym.slice(5, 7));
            const mLabel = MONTH_SHORT[Math.max(0, Math.min(11, mNum - 1))];
            const includeYr = range === "730" || (range === "365" && (yr !== lastYear || i === 0));
            lastYear = yr;
            xTicks.push({
              x,
              label: includeYr ? `${mLabel} '${yr}` : mLabel,
            });
          }
        }
      }
    }

    return { acclimPath, acclimArea, xTicks, sessionBars };
  }, [visibleDays, plotW, plotH, range, isMobile, PAD_L, PAD_T]);

  const updateHoverFromClientX = (clientX: number, svgEl: SVGSVGElement) => {
    if (visibleDays.length < 2) return;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((clientX - rect.left) / rect.width) * W;
    const frac = Math.max(0, Math.min(1, (relX - PAD_L) / plotW));
    const idx = Math.round(frac * (visibleDays.length - 1));
    setHoverIdx(idx);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === "touch" && e.buttons === 0) return;
    updateHoverFromClientX(e.clientX, e.currentTarget);
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    updateHoverFromClientX(e.clientX, e.currentTarget);
  };

  const handleTouchMove = (e: React.TouchEvent<SVGSVGElement>) => {
    const touch = e.touches[0];
    if (!touch) return;
    updateHoverFromClientX(touch.clientX, e.currentTarget);
  };

  const hoverCoords = useMemo(() => {
    const n = visibleDays.length;
    if (hoverIdx === null || n < 2 || hoverIdx < 0 || hoverIdx >= n) return null;
    const d = visibleDays[hoverIdx];
    const x = PAD_L + (hoverIdx / (n - 1)) * plotW;
    const yA = PAD_T + plotH - (d.acclimPct / 100) * plotH;
    return { x, yA };
  }, [hoverIdx, visibleDays, plotW, plotH, PAD_L, PAD_T]);

  const fitnessChartGeometry = useMemo(() => {
    const n = visibleFitnessDays.length;
    const yMax = Math.max(1, fitnessYAxisMax);
    if (n < 2) {
      return {
        ctlPath: "",
        ctlArea: "",
        xTicks: [] as Array<{ x: number; label: string }>,
        loadBars: [] as Array<{
          x: number;
          yTop: number;
          h: number;
          color: string;
          idx: number;
        }>,
      };
    }

    const xOf = (i: number) => PAD_L + (i / (n - 1)) * plotW;
    const yOf = (val: number) => PAD_T + plotH - (Math.max(0, Math.min(yMax, val)) / yMax) * plotH;

    const ctlPts: string[] = [];
    const loadBars: Array<{
      x: number;
      yTop: number;
      h: number;
      color: string;
      idx: number;
    }> = [];

    const maxDailyLoad = Math.max(
      80,
      visibleFitnessDays.reduce((m, d) => (d.dailyLoad > m ? d.dailyLoad : m), 0)
    );

    for (let i = 0; i < n; i++) {
      const d = visibleFitnessDays[i];
      const x = xOf(i);
      const yC = yOf(d.ctl);
      ctlPts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${yC.toFixed(1)}`);

      if (d.dailyLoad > 0) {
        const barH = Math.max(5, Math.min(plotH * 0.36, (d.dailyLoad / maxDailyLoad) * (plotH * 0.36)));
        const band: FitnessStimulusBand =
          d.dailyLoad >= 110
            ? "high"
            : d.dailyLoad >= 70
              ? "threshold"
              : d.dailyLoad >= 35
                ? "base"
                : "easy";
        loadBars.push({
          x,
          yTop: PAD_T + plotH - barH,
          h: barH,
          color: fitnessBandColor(band),
          idx: i,
        });
      }
    }

    const ctlPath = ctlPts.join(" ");
    const baseBottom = (PAD_T + plotH).toFixed(1);
    const ctlArea = `${ctlPath} L${xOf(n - 1).toFixed(1)},${baseBottom} L${xOf(0).toFixed(
      1
    )},${baseBottom} Z`;

    const xTicks: Array<{ x: number; label: string }> = [];
    if (range === "30") {
      const step = isMobile ? 9 : 5;
      for (let i = 0; i < n; i += step) {
        xTicks.push({ x: xOf(i), label: formatShortDate(visibleFitnessDays[i].dateIso) });
      }
      const lastX = xTicks[xTicks.length - 1]?.x ?? -999;
      if (xOf(n - 1) - lastX >= (isMobile ? 54 : 38)) {
        xTicks.push({ x: xOf(n - 1), label: formatShortDate(visibleFitnessDays[n - 1].dateIso) });
      }
    } else {
      const minGapPx = isMobile
        ? range === "730"
          ? 76
          : 66
        : range === "730"
          ? 86
          : range === "365"
            ? 68
            : 64;
      let lastMonth = "";
      let lastYear = "";
      for (let i = 0; i < n; i++) {
        const iso = visibleFitnessDays[i].dateIso;
        const ym = iso.slice(0, 7);
        if (ym !== lastMonth) {
          lastMonth = ym;
          const x = xOf(i);
          if (i === 0 || x - (xTicks[xTicks.length - 1]?.x ?? -999) >= minGapPx) {
            const yr = iso.slice(2, 4);
            const mNum = Number(ym.slice(5, 7));
            const mLabel = MONTH_SHORT[Math.max(0, Math.min(11, mNum - 1))];
            const includeYr = range === "730" || (range === "365" && (yr !== lastYear || i === 0));
            lastYear = yr;
            xTicks.push({
              x,
              label: includeYr ? `${mLabel} '${yr}` : mLabel,
            });
          }
        }
      }
    }

    return { ctlPath, ctlArea, xTicks, loadBars };
  }, [visibleFitnessDays, fitnessYAxisMax, plotW, plotH, range, isMobile, PAD_L, PAD_T]);

  const fitnessHoverCoords = useMemo(() => {
    const n = visibleFitnessDays.length;
    const yMax = Math.max(1, fitnessYAxisMax);
    if (hoverIdx === null || n < 2 || hoverIdx < 0 || hoverIdx >= n) return null;
    const d = visibleFitnessDays[hoverIdx];
    const x = PAD_L + (hoverIdx / (n - 1)) * plotW;
    const yC = PAD_T + plotH - (Math.max(0, Math.min(yMax, d.ctl)) / yMax) * plotH;
    return { x, yC };
  }, [hoverIdx, visibleFitnessDays, fitnessYAxisMax, plotW, plotH, PAD_L, PAD_T]);

  const visibleVo2Days = useMemo<FitnessDayPoint[]>(() => {
    if (!fitnessReport) return [];
    const count = Number(vo2Range);
    if (fitnessReport.timeline.length <= count) return fitnessReport.timeline;
    return fitnessReport.timeline.slice(fitnessReport.timeline.length - count);
  }, [fitnessReport, vo2Range]);

  const activeVo2Day = useMemo<FitnessDayPoint | null>(() => {
    if (visibleVo2Days.length === 0) return null;
    if (vo2HoverIdx !== null && vo2HoverIdx >= 0 && vo2HoverIdx < visibleVo2Days.length) {
      return visibleVo2Days[vo2HoverIdx];
    }
    return visibleVo2Days[visibleVo2Days.length - 1];
  }, [visibleVo2Days, vo2HoverIdx]);

  const showYearInVo2Dates = vo2Range === "730" || vo2Range === "365";

  const updateVo2HoverFromClientX = (clientX: number, svgEl: SVGSVGElement) => {
    if (visibleVo2Days.length < 2) return;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((clientX - rect.left) / rect.width) * W;
    const frac = Math.max(0, Math.min(1, (relX - PAD_L) / plotW));
    const idx = Math.round(frac * (visibleVo2Days.length - 1));
    setVo2HoverIdx(idx);
  };

  const VO2_H = isMobile ? 185 : 175;
  const vo2PlotH = VO2_H - PAD_T - PAD_B;

  const vo2ChartGeometry = useMemo(() => {
    const n = visibleVo2Days.length;
    const validCurveVals = visibleVo2Days
      .map((d) => d.vo2Max)
      .filter((v): v is number => v != null && Number.isFinite(v));

    if (n < 2 || validCurveVals.length < 2) {
      return {
        hasData: false,
        axis: { min: 40, max: 60, ticks: [40, 45, 50, 55, 60] },
        linePath: "",
        areaPath: "",
        rawDots: [] as Array<{ x: number; y: number; idx: number; isRace: boolean; heatAdj: boolean }>,
        xTicks: [] as Array<{ x: number; label: string }>,
        hoverPoint: null as null | { x: number; y: number },
      };
    }

    let minVal = Math.min(...validCurveVals);
    let maxVal = Math.max(...validCurveVals);
    for (const d of visibleVo2Days) {
      for (const a of d.activities) {
        if (a.runVo2Est != null && a.runVo2Est >= minVal - 4 && a.runVo2Est <= maxVal + 4) {
          if (a.runVo2Est < minVal) minVal = a.runVo2Est;
          if (a.runVo2Est > maxVal) maxVal = a.runVo2Est;
        }
      }
    }

    const axis = computeVo2Axis(minVal, maxVal);
    const span = Math.max(1, axis.max - axis.min);
    const xOf = (i: number) => PAD_L + (i / (n - 1)) * plotW;
    const yOf = (val: number) =>
      PAD_T + vo2PlotH - (Math.max(0, Math.min(span, val - axis.min)) / span) * vo2PlotH;

    const linePts: string[] = [];
    let firstX: number | null = null;
    let lastX: number | null = null;
    const rawDots: Array<{ x: number; y: number; idx: number; isRace: boolean; heatAdj: boolean }> = [];

    for (let i = 0; i < n; i++) {
      const d = visibleVo2Days[i];
      const x = xOf(i);
      if (d.vo2Max != null && Number.isFinite(d.vo2Max)) {
        const y = yOf(d.vo2Max);
        linePts.push(`${firstX === null ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
        if (firstX === null) firstX = x;
        lastX = x;
      }
      for (const a of d.activities) {
        if (a.runVo2Est != null && Number.isFinite(a.runVo2Est)) {
          if (a.runVo2Est >= axis.min && a.runVo2Est <= axis.max) {
            rawDots.push({
              x,
              y: yOf(a.runVo2Est),
              idx: i,
              isRace: Boolean(a.vo2IsRace),
              heatAdj: Boolean(a.vo2HeatAdjusted),
            });
          }
        }
      }
    }

    const linePath = linePts.join(" ");
    const baseBottom = (PAD_T + vo2PlotH).toFixed(1);
    const areaPath =
      linePath && firstX !== null && lastX !== null
        ? `${linePath} L${lastX.toFixed(1)},${baseBottom} L${firstX.toFixed(1)},${baseBottom} Z`
        : "";

    const xTicks: Array<{ x: number; label: string }> = [];
    const minGapPx = isMobile
      ? vo2Range === "730"
        ? 76
        : 66
      : vo2Range === "730"
        ? 86
        : vo2Range === "365"
          ? 68
          : 64;
    let lastMonth = "";
    let lastYear = "";
    for (let i = 0; i < n; i++) {
      const iso = visibleVo2Days[i].dateIso;
      const ym = iso.slice(0, 7);
      if (ym !== lastMonth) {
        lastMonth = ym;
        const x = xOf(i);
        if (i === 0 || x - (xTicks[xTicks.length - 1]?.x ?? -999) >= minGapPx) {
          const yr = iso.slice(2, 4);
          const mNum = Number(ym.slice(5, 7));
          const mLabel = MONTH_SHORT[Math.max(0, Math.min(11, mNum - 1))];
          const includeYr =
            vo2Range === "730" || (vo2Range === "365" && (yr !== lastYear || i === 0));
          lastYear = yr;
          xTicks.push({
            x,
            label: includeYr ? `${mLabel} '${yr}` : mLabel,
          });
        }
      }
    }

    let hoverPoint: { x: number; y: number } | null = null;
    if (vo2HoverIdx !== null && vo2HoverIdx >= 0 && vo2HoverIdx < n) {
      const hd = visibleVo2Days[vo2HoverIdx];
      if (hd.vo2Max != null && Number.isFinite(hd.vo2Max)) {
        hoverPoint = { x: xOf(vo2HoverIdx), y: yOf(hd.vo2Max) };
      }
    }

    return {
      hasData: Boolean(linePath),
      axis,
      linePath,
      areaPath,
      rawDots,
      xTicks,
      hoverPoint,
    };
  }, [visibleVo2Days, vo2Range, vo2HoverIdx, isMobile, plotW, vo2PlotH, PAD_L, PAD_T]);

  const fitnessBandRows: Array<{
    key: FitnessStimulusBand;
    label: string;
    rangeText: string;
    count: number;
  }> = [
    { key: "easy", label: "Easy", rangeText: "< 35 load", count: fitnessWindowStats.bands.easy },
    { key: "base", label: "Base", rangeText: "35–69 load", count: fitnessWindowStats.bands.base },
    {
      key: "threshold",
      label: "Threshold",
      rangeText: "70–109 load",
      count: fitnessWindowStats.bands.threshold,
    },
    { key: "high", label: "High", rangeText: "≥ 110 load", count: fitnessWindowStats.bands.high },
  ];

  const totalMatched = windowStats.weatherMatchedSessions;
  const bandRows: Array<{ key: HeatStressBand; label: string; rangeText: string; count: number }> =
    report
      ? [
          {
            key: "cool",
            label: "Cool",
            rangeText: "< 18°C WBGT",
            count: windowStats.bands.cool,
          },
          {
            key: "warm",
            label: "Warm",
            rangeText: "18–22.9°C",
            count: windowStats.bands.warm,
          },
          {
            key: "hot",
            label: "Hot",
            rangeText: "23–26.9°C",
            count: windowStats.bands.hot,
          },
          {
            key: "extreme",
            label: "Extreme",
            rangeText: "≥ 27°C",
            count: windowStats.bands.extreme,
          },
        ]
      : [];

  const isBusy = !stravaStatusChecked || loading;

  const progressBarPct = useMemo(() => {
    if (!stravaStatusChecked) return 10;
    if (stabilizing) return 96;
    if (!syncProgress) return 18;
    if (syncProgress.phase === "fetching_strava") {
      return Math.min(38, 18 + syncProgress.stravaPagesLoaded * 7);
    }
    if (syncProgress.phase === "fetching_weather") {
      const total = Math.max(1, syncProgress.weatherBucketsTotal);
      return Math.min(86, 40 + Math.round((syncProgress.weatherBucketsDone / total) * 46));
    }
    if (syncProgress.phase === "computing_physics") return 92;
    return 98;
  }, [stravaStatusChecked, stabilizing, syncProgress]);

  const progressHeadline = useMemo(() => {
    if (!stravaStatusChecked) return "Checking Strava connection...";
    if (stabilizing) return "Verifying all logged activities are settled...";
    if (!syncProgress) return "Loading heat acclimatization history...";
    switch (syncProgress.phase) {
      case "fetching_strava":
        return "Loading your Strava activity log...";
      case "fetching_weather":
        return "Matching historical weather & solar conditions...";
      case "computing_physics":
        return "Computing heat stress & acclimatization curve...";
      default:
        return "Finalizing acclimatization timeline...";
    }
  }, [stravaStatusChecked, stabilizing, syncProgress]);

  return (
    <section
      id="sec-heat-acclimatization"
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-4 py-6 sm:px-8 sm:py-7 font-mono-tech"
      aria-label="Heat acclimatization tracker"
    >
      {/* Header Row: Title + quiet info icon on left, underline mode tabs + refresh on right */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 sm:gap-6 border-b border-[var(--black-ink)]/15">
        <div className="min-w-0 pb-1 sm:pb-3">
          <div className="relative inline-flex items-center gap-1.5" ref={scoreInfoRef}>
            <h2 className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-[var(--black-ink)]">
              {viewMode === "fitness" ? "Fitness over time" : "Heat acclimatization"}
            </h2>
            <button
              type="button"
              onClick={() => setShowScoreInfo((v) => !v)}
              aria-label="How your score is calculated"
              aria-expanded={showScoreInfo}
              title="How your score is calculated"
              className={`inline-flex items-center justify-center w-8 h-8 sm:w-6 sm:h-6 rounded-full transition-colors cursor-pointer shrink-0 ${
                showScoreInfo
                  ? "bg-[var(--ctrl-active-bg)] text-[var(--ctrl-active-text)] border border-[var(--ctrl-active-border)]"
                  : "text-[var(--grey-mid)] hover:text-[var(--black-ink)] hover:bg-[var(--grey-paper)]/55"
              }`}
            >
              <Info className="w-4 h-4 sm:w-3.5 sm:h-3.5" strokeWidth={2.1} />
            </button>

            {showScoreInfo && (
              <div
                role="dialog"
                aria-label="How your score is calculated"
                className="absolute left-0 top-full mt-2 z-30 w-[min(19.5rem,calc(100vw-2rem))] sm:w-80 border border-[var(--black-ink)]/20 bg-[var(--white)] p-3.5 shadow-lg text-xs leading-relaxed text-[var(--grey-dark)]"
              >
                <div className="flex items-center justify-between gap-2 pb-1.5 mb-2 border-b border-[var(--black-ink)]/10">
                  <span className="font-bold text-[var(--black-ink)]">
                    {viewMode === "fitness"
                      ? "How fitness is modeled"
                      : "How your score is calculated"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowScoreInfo(false)}
                    aria-label="Close score calculation info"
                    className="inline-flex items-center justify-center w-7 h-7 sm:w-6 sm:h-6 text-[var(--grey-mid)] hover:text-[var(--black-ink)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {viewMode === "fitness" ? (
                  <p>
                    <strong className="text-[var(--black-ink)]">Fitness</strong> compares your
                    42-day aerobic base against your prior all-time best (crossing past your old max
                    reads <em>New peak</em>).{" "}
                    <strong className="text-[var(--black-ink)]">Condition</strong> is purely how
                    fresh your legs are today, based on your fitness, days since your last run, and
                    how hard that run was.{" "}
                    <strong className="text-[var(--black-ink)]">Est. VO2 max</strong> uses
                    Daniels-Gilbert oxygen cost with Swain heart-rate reserve (and exact VDOT for
                    Strava races), filters out paused, hilly, and overly easy runs, adjusts warm
                    runs for heat cardiac drift, and smooths steady gains over ~6–8 weeks.
                  </p>
                ) : (
                  <p>
                    Every outdoor Strava session above{" "}
                    <strong className="text-[var(--black-ink)]">18°C WBGT or 22°C air</strong> adds a
                    duration- and intensity-weighted thermal impulse into a two-compartment curve (45%
                    fast plasma volume, 55% slower sweat and core adaptation).
                  </p>
                )}
              </div>
            )}
          </div>
          <p className="mt-0.5 text-[11px] sm:text-xs text-[var(--grey-mid)] tabular-nums truncate">
            {isBusy ? (
              <>Loading full activity history...</>
            ) : report?.source === "strava" ? (
              <>
                {activeRangeMeta.shortLabel} ·{" "}
                {viewMode === "fitness"
                  ? `${fitnessWindowStats.runsCount} runs & rides`
                  : `${windowStats.weatherMatchedSessions} outdoor sessions`}
                <span className="hidden sm:inline"> · {report.athleteName ?? "Strava"}</span>
              </>
            ) : (
              <>Demo preview · {activeRangeMeta.shortLabel}</>
            )}
          </p>
        </div>

        <div className="flex items-end justify-between sm:justify-end gap-5 shrink-0">
          {/* Mode Switcher: Fitness first, Heat second */}
          <div className="flex items-center gap-5" role="group" aria-label="View mode">
            <button
              type="button"
              onClick={() => {
                setViewMode("fitness");
                setHoverIdx(null);
              }}
              aria-pressed={viewMode === "fitness"}
              className={`min-h-[40px] sm:min-h-[36px] pb-2.5 text-xs sm:text-[13px] font-bold cursor-pointer whitespace-nowrap border-b-2 -mb-px transition-colors ${
                viewMode === "fitness"
                  ? "border-[var(--orange-safety)] text-[var(--black-ink)]"
                  : "border-transparent text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
              }`}
            >
              Fitness
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode("heat");
                setHoverIdx(null);
              }}
              aria-pressed={viewMode === "heat"}
              className={`min-h-[40px] sm:min-h-[36px] pb-2.5 text-xs sm:text-[13px] font-bold cursor-pointer whitespace-nowrap border-b-2 -mb-px transition-colors ${
                viewMode === "heat"
                  ? "border-[var(--orange-safety)] text-[var(--black-ink)]"
                  : "border-transparent text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
              }`}
            >
              Heat
            </button>
          </div>

          {stravaConnected && (
            <button
              type="button"
              onClick={() => startSync(true)}
              disabled={isBusy}
              className="min-h-[36px] mb-1.5 inline-flex items-center gap-1.5 px-2.5 text-[11px] sm:text-xs font-bold text-[var(--grey-dark)] hover:text-[var(--black-ink)] hover:bg-[var(--grey-paper)]/45 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? "animate-spin" : ""}`} />
              <span>{isBusy ? "Syncing..." : "Refresh"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Loading State */}
      {isBusy && (
        <div
          role="status"
          aria-live="polite"
          className="py-12 px-2 flex flex-col items-center text-center"
        >
          <Loader2 className="w-6 h-6 text-[var(--orange-safety)] animate-spin" strokeWidth={2.25} />
          <p className="mt-3 font-display text-base font-extrabold text-[var(--black-ink)]">
            {progressHeadline}
          </p>
          <p className="mt-1 text-xs text-[var(--grey-mid)] max-w-md leading-relaxed">
            Holding display until every outdoor activity and its historical weather archive have
            finished loading.
          </p>

          <div className="mt-5 w-full max-w-sm bg-[var(--grey-paper)]/65 h-1.5 overflow-hidden">
            <div
              className="h-full bg-[var(--orange-safety)] transition-all duration-300"
              style={{ width: `${progressBarPct}%` }}
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-[var(--grey-dark)] tabular-nums">
            <span>
              Found <strong>{syncProgress?.activitiesFound ?? 0}</strong>
            </span>
            {syncProgress && syncProgress.weatherBucketsTotal > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Weather{" "}
                  <strong>
                    {syncProgress.weatherBucketsDone}/{syncProgress.weatherBucketsTotal}
                  </strong>
                </span>
              </>
            )}
            {syncProgress && syncProgress.weatherMatchedActivities > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Matched <strong>{syncProgress.weatherMatchedActivities}</strong>
                </span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Error State */}
      {!isBusy && error && (
        <div className="mt-5 py-4 border-y border-[var(--black-ink)]/15 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs font-bold text-[var(--black-ink)]">{error}</p>
          <button
            type="button"
            onClick={() => startSync(true)}
            className="min-h-[38px] px-4 border border-[var(--ctrl-active-border)] bg-[var(--ctrl-active-bg)] text-[var(--ctrl-active-text)] text-xs font-bold cursor-pointer hover:bg-[var(--grey-paper)]"
          >
            Try again
          </button>
        </div>
      )}

      {/* Slim Demo Data Strip when Strava is not connected */}
      {!isBusy && !error && isDemo && (
        <div
          role="status"
          className="mt-4 bg-[var(--banner-bg)] border border-[var(--panel-border)] text-[var(--banner-text)] px-3.5 py-2.5 sm:px-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4"
        >
          <div className="flex items-start sm:items-center gap-2 min-w-0">
            <AlertTriangle
              className="w-4 h-4 text-[var(--orange-vivid)] shrink-0 mt-0.5 sm:mt-0"
              strokeWidth={2.25}
            />
            <p className="text-[11px] sm:text-xs leading-snug text-[var(--banner-muted)] min-w-0">
              <strong className="text-[var(--orange-vivid)] font-bold">Demo data.</strong>{" "}
              {viewMode === "fitness"
                ? "Connect Strava to load your real 2-year fitness history."
                : "Connect Strava to load your real 2-year heat acclimatization history."}
            </p>
          </div>

          <button
            type="button"
            onClick={onConnectStrava}
            disabled={stravaConnecting}
            className="w-full sm:w-auto min-h-[40px] sm:min-h-[32px] inline-flex items-center justify-center gap-1.5 bg-[var(--orange-safety)] hover:bg-[var(--orange-vivid)] px-3.5 text-xs font-bold text-[var(--fixed-black)] disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" />
            <span>{stravaConnecting ? "Connecting..." : "Connect Strava"}</span>
          </button>
        </div>
      )}

      {!isBusy && !error && report && report.source === "strava" && report.totals.weatherMatchedSessions === 0 && (
        <div className="py-12 px-4 text-center">
          <p className="text-sm font-bold text-[var(--black-ink)]">
            No outdoor GPS runs or rides found in the last 2 years.
          </p>
          <p className="mt-1.5 text-xs text-[var(--grey-mid)] max-w-md mx-auto">
            Once outdoor GPS activities appear on your Strava account, HeatRunner will track your
            heat exposure and acclimatization automatically.
          </p>
        </div>
      )}

      {!isBusy &&
        !error &&
        report &&
        viewMode === "heat" &&
        (report.source === "sample" || report.totals.weatherMatchedSessions > 0) && (
        <div className="mt-5 sm:mt-6">
          {/* Open Score Hero Row — zero box enclosure */}
          <div className="pb-5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-b border-[var(--black-ink)]/12">
            <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
              <span className="font-display text-4xl sm:text-[44px] font-extrabold tracking-tight text-[var(--black-ink)] tabular-nums leading-none">
                {report.current.acclimPct}%
              </span>
              <div className="flex flex-col">
                <span className={`text-xs sm:text-[13px] font-bold leading-snug ${statusToneClass(report.current.status)}`}>
                  {report.current.status}
                </span>
                <span className="text-[11px] sm:text-xs text-[var(--grey-mid)] tabular-nums">
                  {report.current.delta7dPct > 0
                    ? `+${report.current.delta7dPct}% past 7d`
                    : report.current.delta7dPct < 0
                      ? `${report.current.delta7dPct}% past 7d`
                      : "Steady over 7d"}
                </span>
              </div>
            </div>
            <span className="text-[11px] sm:text-xs text-[var(--grey-mid)] tabular-nums">
              {isDemo ? "Demo acclimatization score" : "Current acclimatization"}
            </span>
          </div>

          {/* Seamless Timeline Chart — edge to edge inside section */}
          <div className="pt-2.5">
            {/* Compact Single-Row Readout + Timeline Window Tabs */}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-4 pb-1.5">
              {activeDay ? (
                <div className="min-w-0 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums">
                  <div className="flex items-center gap-2 shrink-0">
                    <strong className="text-[var(--black-ink)]">
                      {formatFullDate(activeDay.dateIso)}
                    </strong>
                    {isMobile && hoverIdx !== null && (
                      <button
                        type="button"
                        onClick={() => setHoverIdx(null)}
                        className="text-[11px] underline text-[var(--grey-dark)] font-bold cursor-pointer"
                      >
                        Latest
                      </button>
                    )}
                  </div>
                  <span className="text-[var(--orange-safety)] font-bold shrink-0">
                    {activeDay.acclimPct}% acclim
                  </span>
                  <span className="text-[11px] text-[var(--grey-mid)] leading-snug truncate max-w-full">
                    {activeDay.activities.length > 0 ? (
                      (() => {
                        const top = activeDay.activities
                          .slice()
                          .sort((a, b) => b.wbgtC - a.wbgtC)[0];
                        return (
                          <>
                            <strong className="text-[var(--black-ink)]">{top.name}</strong> ·{" "}
                            {top.distanceKm.toFixed(1)} km · {top.durationMin}m ·{" "}
                            <strong className="text-[var(--black-ink)]">
                              {top.wbgtC.toFixed(1)}°C WBGT
                            </strong>{" "}
                            ({top.airTempC.toFixed(0)}°C)
                            {activeDay.activities.length > 1
                              ? ` +${activeDay.activities.length - 1}`
                              : ""}
                          </>
                        );
                      })()
                    ) : activeDay.coolStreakDays > 0 ? (
                      <>
                        Cool/rest day {activeDay.coolStreakDays}
                        {activeDay.coolStreakDays <= 2 ? " · retention" : " · gradual decay"}
                      </>
                    ) : (
                      <>Baseline day</>
                    )}
                  </span>
                </div>
              ) : (
                <div />
              )}

              <div
                className="grid grid-cols-5 w-full sm:w-auto sm:inline-flex items-center sm:gap-0.5 shrink-0 border-b border-[var(--black-ink)]/12 sm:border-b-0"
                role="group"
                aria-label="Timeline window"
              >
                {RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setRange(opt.id);
                      setHoverIdx(null);
                    }}
                    className={`min-h-[36px] sm:min-h-[26px] px-2 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors border-b-2 ${
                      range === opt.id
                        ? "border-[var(--black-ink)] text-[var(--black-ink)]"
                        : "border-transparent text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                    }`}
                  >
                    {opt.shortLabel}
                  </button>
                ))}
              </div>
            </div>

            {/* SVG Timeline Canvas (Native 360px mobile viewBox + compact wide desktop viewBox) */}
            <div className="mt-2 sm:mt-1.5 w-full overflow-hidden">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                className="w-full h-auto block select-none cursor-crosshair touch-pan-y"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onTouchMove={handleTouchMove}
                onMouseLeave={() => {
                  if (!isMobile) setHoverIdx(null);
                }}
                role="img"
                aria-label="Heat acclimatization timeline"
              >
                <defs>
                  <linearGradient id="acclimAreaFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f15007" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#f15007" stopOpacity="0.02" />
                  </linearGradient>
                </defs>

                {/* Adapted zone band (80% - 100%) */}
                <rect
                  x={PAD_L}
                  y={PAD_T}
                  width={plotW}
                  height={plotH * 0.2}
                  fill="var(--cream-tab)"
                  fillOpacity="0.5"
                />
                <text
                  x={W - PAD_R - 4}
                  y={PAD_T + (isMobile ? 12 : 13)}
                  textAnchor="end"
                  fontSize={isMobile ? "9.5" : "10"}
                  fill="var(--grey-mid)"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {isMobile ? "Heat adapted (80–100%)" : "Heat adapted zone (80–100%)"}
                </text>

                {/* Horizontal Gridlines & Y-Axis Labels */}
                {(isMobile ? [0, 50, 100] : [0, 25, 50, 75, 100]).map((pct) => {
                  const y = PAD_T + plotH - (pct / 100) * plotH;
                  return (
                    <g key={pct}>
                      <line
                        x1={PAD_L}
                        x2={W - PAD_R}
                        y1={y}
                        y2={y}
                        stroke="var(--black-ink)"
                        strokeOpacity={pct === 0 ? 0.5 : 0.14}
                        strokeWidth={pct === 0 ? 1.2 : 1}
                        strokeDasharray={pct === 0 ? undefined : "3 3"}
                      />
                      <text
                        x={PAD_L - 6}
                        y={y + 3.5}
                        textAnchor="end"
                        fontSize={isMobile ? "10.5" : "10"}
                        fill="var(--grey-dark)"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {pct}%
                      </text>
                    </g>
                  );
                })}

                {/* Heat Session Stems */}
                {chartGeometry.sessionBars.map((bar) => (
                  <rect
                    key={bar.idx}
                    x={bar.x - barWidth / 2}
                    y={bar.yTop}
                    width={barWidth}
                    height={bar.h}
                    fill={bar.color}
                    fillOpacity={hoverIdx === bar.idx ? 0.95 : 0.45}
                  />
                ))}

                {/* Acclimatization Area + Line */}
                {chartGeometry.acclimPath && (
                  <>
                    <path d={chartGeometry.acclimArea} fill="url(#acclimAreaFill)" />
                    <path
                      d={chartGeometry.acclimPath}
                      fill="none"
                      stroke="#f15007"
                      strokeWidth={isMobile ? "2.3" : range === "730" ? "2" : "2.5"}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  </>
                )}

                {/* X-Axis Labels */}
                {chartGeometry.xTicks.map((t, idx, arr) => {
                  const isFirst = idx === 0;
                  const isNearRight = idx === arr.length - 1 && W - PAD_R - t.x < 28;
                  const anchor = isFirst ? "start" : isNearRight ? "end" : "middle";
                  return (
                    <g key={`${t.label}-${idx}`}>
                      <line
                        x1={t.x}
                        x2={t.x}
                        y1={PAD_T + plotH}
                        y2={PAD_T + plotH + 5}
                        stroke="var(--black-ink)"
                        strokeOpacity="0.4"
                      />
                      <text
                        x={t.x}
                        y={H - 7}
                        textAnchor={anchor}
                        fontSize={isMobile ? "10.5" : "10.5"}
                        fill="var(--grey-dark)"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {t.label}
                      </text>
                    </g>
                  );
                })}

                {/* Interactive Crosshair Probe */}
                {hoverCoords && (
                  <g pointerEvents="none">
                    <line
                      x1={hoverCoords.x}
                      x2={hoverCoords.x}
                      y1={PAD_T}
                      y2={PAD_T + plotH}
                      stroke="var(--black-ink)"
                      strokeWidth="1.1"
                      strokeDasharray="2 2"
                    />
                    <circle
                      cx={hoverCoords.x}
                      cy={hoverCoords.yA}
                      r={isMobile ? "4.8" : "4.5"}
                      fill="var(--orange-safety)"
                      stroke="var(--black-ink)"
                      strokeWidth="1.5"
                    />
                  </g>
                )}
              </svg>
              {isMobile && (
                <div className="mt-1 text-center text-[10px] text-[var(--grey-mid)]">
                  Tap or slide across the chart to inspect any day
                </div>
              )}
            </div>
          </div>

          {/* Open Exposure Breakdown — full width, zero nested boxes */}
          <div className="mt-6 pt-6 border-t border-[var(--black-ink)]/15">
            <div className="flex items-baseline justify-between gap-2 pb-2.5">
              <h3 className="font-display text-sm font-extrabold text-[var(--black-ink)]">
                Thermal exposure
              </h3>
              <span className="text-[11px] text-[var(--grey-mid)] tabular-nums whitespace-nowrap">
                {totalMatched} {isDemo ? "demo" : "sessions"} · {activeRangeMeta.shortLabel}
              </span>
            </div>

            {/* Clean Borderless Proportional Bar */}
            {totalMatched > 0 && (
              <div className="h-2.5 w-full flex overflow-hidden bg-[var(--grey-paper)]/55">
                {bandRows.map((b) => {
                  const pct = (b.count / totalMatched) * 100;
                  if (pct <= 0) return null;
                  return (
                    <div
                      key={b.key}
                      style={{ width: `${pct}%`, backgroundColor: bandColor(b.key) }}
                      title={`${b.label}: ${b.count} sessions (${Math.round(pct)}%)`}
                    />
                  );
                })}
              </div>
            )}

            {/* Unboxed Band Breakdown */}
            <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-4">
              {bandRows.map((b) => {
                const pct = totalMatched > 0 ? Math.round((b.count / totalMatched) * 100) : 0;
                return (
                  <div key={b.key} className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--grey-dark)]">
                      <span
                        className="inline-block w-2 h-2 shrink-0"
                        style={{ backgroundColor: bandColor(b.key) }}
                        aria-hidden="true"
                      />
                      <span>{b.label}</span>
                      <span className="ml-auto text-[10px] font-normal text-[var(--grey-mid)] tabular-nums">
                        {pct}%
                      </span>
                    </div>
                    <div className="mt-1 font-display text-xl font-extrabold text-[var(--black-ink)] tabular-nums leading-none">
                      {b.count}
                    </div>
                    <div className="mt-1 text-[10px] text-[var(--grey-mid)]">{b.rangeText}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Fitness Over Time View (exact same layout, KPIs, 2Y chart, bands, top runs + research) */}
      {!isBusy &&
        !error &&
        report &&
        viewMode === "fitness" &&
        fitnessReport &&
        (report.source === "sample" || report.totals.weatherMatchedSessions > 0) && (
          <div className="mt-5 sm:mt-6">
            {/* Open 3-Score Hero Row — Fitness (vs prior peak) | Condition (today's freshness) | Est. VO2 max */}
            <div className="pb-5 grid grid-cols-1 md:grid-cols-3 gap-5 md:gap-0 border-b border-[var(--panel-border)]">
              {/* 1. Long-term FITNESS vs prior best */}
              {fitnessHeroMeta && (
                <div className="md:pr-7 flex flex-col justify-between gap-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 min-w-0">
                      <span
                        className={`font-display text-3xl sm:text-[34px] font-extrabold tracking-tight leading-none ${
                          fitnessHeroMeta.isNewPeak
                            ? "text-[var(--orange-safety)]"
                            : "text-[var(--black-ink)]"
                        }`}
                      >
                        {fitnessHeroMeta.label}
                      </span>
                      <span className="text-[11px] text-[var(--grey-mid)] leading-snug tabular-nums">
                        {fitnessHeroMeta.pctOfPriorPeak}% of best
                      </span>
                    </div>
                    <span className="text-[11px] text-[var(--grey-mid)] whitespace-nowrap shrink-0">
                      {isDemo ? "Demo fitness" : "Fitness"}
                    </span>
                  </div>

                  {/* Fitness Scale: 0% -> Best (tick at 84%) -> New peak zone (84–100%) */}
                  <div className="pt-0.5">
                    <div className="relative h-2.5 w-full" aria-hidden="true">
                      <div
                        className="absolute top-0 -translate-x-1/2 flex flex-col items-center transition-all duration-300"
                        style={{ left: `${fitnessHeroMeta.scalePct}%` }}
                      >
                        <span className="w-0 h-0 border-x-[4.5px] border-t-[6px] border-x-transparent border-t-[var(--black-ink)]" />
                      </div>
                    </div>
                    <div
                      className="relative h-2 w-full overflow-hidden"
                      role="img"
                      aria-label={`Fitness scale showing ${fitnessHeroMeta.label} at ${fitnessHeroMeta.pctOfPriorPeak}% of prior best`}
                      style={{
                        background:
                          "linear-gradient(90deg, #5d6068 0%, #83868e 35%, #b8b2a2 62%, #d9915d 84%, #dc5829 100%)",
                      }}
                    >
                      <span
                        className="absolute top-0 bottom-0 w-[1.5px] -translate-x-1/2 bg-[var(--white)]/90"
                        style={{ left: "84%" }}
                        aria-hidden="true"
                      />
                      <span
                        className="absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-[var(--black-ink)] transition-all duration-300"
                        style={{ left: `${fitnessHeroMeta.scalePct}%` }}
                      />
                    </div>
                    <div className="mt-1 relative flex justify-between text-[10px] text-[var(--grey-mid)] tabular-nums">
                      <span>{fitnessHeroMeta.shortHint}</span>
                      <span>Best · New peak</span>
                    </div>
                  </div>
                </div>
              )}

              {/* 2. Daily CONDITION (Tired -> Steady -> Fresh -> Fully ready) */}
              {conditionHeroMeta && (
                <div className="pt-4 border-t border-[var(--panel-border)] md:pt-0 md:border-t-0 md:border-l md:border-[var(--panel-border)] md:px-7 flex flex-col justify-between gap-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 min-w-0">
                      <span
                        className={`font-display text-3xl sm:text-[34px] font-extrabold tracking-tight leading-none ${conditionHeroMeta.toneClass}`}
                      >
                        {conditionHeroMeta.label}
                      </span>
                      <span className="text-[11px] text-[var(--grey-mid)] leading-snug">
                        {conditionHeroMeta.shortHint}
                      </span>
                    </div>
                    <span className="text-[11px] text-[var(--grey-mid)] whitespace-nowrap shrink-0">
                      Condition
                    </span>
                  </div>

                  {/* Harmonious Condition Scale with Current Position Arrow */}
                  <div className="pt-0.5">
                    <div className="relative h-2.5 w-full" aria-hidden="true">
                      <div
                        className="absolute top-0 -translate-x-1/2 flex flex-col items-center transition-all duration-300"
                        style={{ left: `${conditionHeroMeta.scalePct}%` }}
                      >
                        <span className="w-0 h-0 border-x-[4.5px] border-t-[6px] border-x-transparent border-t-[var(--black-ink)]" />
                      </div>
                    </div>
                    <div
                      className="relative h-2 w-full overflow-hidden"
                      role="img"
                      aria-label={`Condition scale showing ${conditionHeroMeta.label}`}
                      style={{
                        background:
                          "linear-gradient(90deg, #5d6068 0%, #83868e 26%, #b8b2a2 52%, #d9915d 78%, #dc5829 100%)",
                      }}
                    >
                      {[22, 42, 64, 82].map((tick) => (
                        <span
                          key={tick}
                          className="absolute top-0 bottom-0 w-px bg-[var(--white)]/65"
                          style={{ left: `${tick}%` }}
                          aria-hidden="true"
                        />
                      ))}
                      <span
                        className="absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-[var(--black-ink)] transition-all duration-300"
                        style={{ left: `${conditionHeroMeta.scalePct}%` }}
                      />
                    </div>
                    <div className="mt-1 flex justify-between text-[10px] text-[var(--grey-mid)] tabular-nums">
                      <span>Tired</span>
                      <span>Steady</span>
                      <span>Fresh</span>
                      <span>Ready</span>
                    </div>
                  </div>
                </div>
              )}

              {/* 3. Estimated VO2 Max + Clean Numeric Scale */}
              <div className="pt-4 border-t border-[var(--panel-border)] md:pt-0 md:border-t-0 md:border-l md:border-[var(--panel-border)] md:pl-7 flex flex-col justify-between gap-3">
                <div className="flex items-baseline justify-between gap-3">
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 min-w-0">
                    <span className="font-display text-3xl sm:text-[34px] font-extrabold tracking-tight text-[var(--black-ink)] tabular-nums leading-none">
                      {vo2Summary ? vo2Summary.current.toFixed(1) : "--"}
                    </span>
                    {vo2Summary ? (
                      <span className={`text-xs font-bold leading-snug ${vo2Summary.toneClass}`}>
                        {vo2Summary.category}
                      </span>
                    ) : (
                      <span className="text-[11px] text-[var(--grey-mid)]">Needs outdoor runs</span>
                    )}
                    {vo2Summary?.delta42d != null && Math.abs(vo2Summary.delta42d) >= 0.2 && (
                      <span className="text-[11px] text-[var(--grey-mid)] tabular-nums">
                        {vo2Summary.delta42d > 0
                          ? `+${vo2Summary.delta42d.toFixed(1)}`
                          : vo2Summary.delta42d.toFixed(1)}{" "}
                        vs 6w
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-[var(--grey-mid)] whitespace-nowrap shrink-0">
                    {isDemo ? "Demo VO2 max" : "Est. VO2 max"}
                  </span>
                </div>

                <div className="pt-0.5">
                  <div className="relative h-2.5 w-full" aria-hidden="true">
                    {vo2Summary && (
                      <div
                        className="absolute top-0 -translate-x-1/2 flex flex-col items-center transition-all duration-300"
                        style={{ left: `${vo2Summary.scalePct}%` }}
                      >
                        <span className="w-0 h-0 border-x-[4.5px] border-t-[6px] border-x-transparent border-t-[var(--black-ink)]" />
                      </div>
                    )}
                  </div>
                  <div
                    className="relative h-2 w-full overflow-hidden"
                    role="img"
                    aria-label={
                      vo2Summary
                        ? `VO2 max scale showing ${vo2Summary.current.toFixed(1)} (${vo2Summary.category})`
                        : "VO2 max scale unavailable"
                    }
                    style={{
                      background:
                        "linear-gradient(90deg, #525965 0%, #737b87 28%, #a6a8a2 52%, #c99d6e 76%, #dc5829 100%)",
                    }}
                  >
                    {[25, 45, 62.5, 80].map((tick) => (
                      <span
                        key={tick}
                        className="absolute top-0 bottom-0 w-px bg-[var(--white)]/65"
                        style={{ left: `${tick}%` }}
                        aria-hidden="true"
                      />
                    ))}
                    {vo2Summary && (
                      <span
                        className="absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-[var(--black-ink)] transition-all duration-300"
                        style={{ left: `${vo2Summary.scalePct}%` }}
                      />
                    )}
                  </div>
                  <div className="mt-1 flex justify-between text-[10px] text-[var(--grey-mid)] tabular-nums">
                    <span>30</span>
                    <span>50</span>
                    <span>70</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Seamless Fitness Timeline Chart — edge to edge inside section */}
            <div className="pt-2.5">
              {/* Compact Single-Row Readout + Timeline Window Tabs */}
              <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-4 pb-1.5">
                {activeFitnessDay ? (
                  <div className="min-w-0 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums">
                    <div className="flex items-center gap-2 shrink-0">
                      <strong className="text-[var(--black-ink)]">
                        {formatFullDate(activeFitnessDay.dateIso)}
                      </strong>
                      {isMobile && hoverIdx !== null && (
                        <button
                          type="button"
                          onClick={() => setHoverIdx(null)}
                          className="text-[11px] underline text-[var(--grey-dark)] font-bold cursor-pointer"
                        >
                          Latest
                        </button>
                      )}
                    </div>
                    <span className="text-[var(--orange-safety)] font-bold shrink-0">
                      {activeFitnessDay.ctl.toFixed(1)} fitness
                    </span>
                    <span className="text-[var(--grey-dark)] font-semibold shrink-0">
                      {activeDayCondition?.label ?? "--"}
                    </span>
                    <span className="text-[11px] text-[var(--grey-mid)] leading-snug truncate max-w-full">
                      {activeFitnessDay.activities.length > 0 ? (
                        (() => {
                          const top = activeFitnessDay.activities
                            .slice()
                            .sort((a, b) => b.fitnessLoad - a.fitnessLoad)[0];
                          return (
                            <>
                              <strong className="text-[var(--black-ink)]">{top.name}</strong> ·{" "}
                              {top.distanceKm.toFixed(1)} km · {top.durationMin}m ·{" "}
                              <strong className="text-[var(--black-ink)]">
                                Load {top.fitnessLoad}
                              </strong>
                              {top.avgHr != null ? ` (${top.avgHr} bpm)` : ""}
                              {activeFitnessDay.activities.length > 1
                                ? ` +${activeFitnessDay.activities.length - 1}`
                                : ""}
                            </>
                          );
                        })()
                      ) : activeFitnessDay.restStreakDays > 0 ? (
                        <>Rest day {activeFitnessDay.restStreakDays}</>
                      ) : (
                        <>Recovery day</>
                      )}
                    </span>
                  </div>
                ) : (
                  <div />
                )}

                <div
                  className="grid grid-cols-5 w-full sm:w-auto sm:inline-flex items-center sm:gap-0.5 shrink-0 border-b border-[var(--black-ink)]/12 sm:border-b-0"
                  role="group"
                  aria-label="Timeline window"
                >
                  {RANGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setRange(opt.id);
                        setHoverIdx(null);
                      }}
                      className={`min-h-[36px] sm:min-h-[26px] px-2 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors border-b-2 ${
                        range === opt.id
                          ? "border-[var(--black-ink)] text-[var(--black-ink)]"
                          : "border-transparent text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                      }`}
                    >
                      {opt.shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              {/* SVG Fitness Timeline Canvas */}
              <div className="mt-2 sm:mt-1.5 w-full overflow-hidden">
                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  className="w-full h-auto block select-none cursor-crosshair touch-pan-y"
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onTouchMove={handleTouchMove}
                  onMouseLeave={() => {
                    if (!isMobile) setHoverIdx(null);
                  }}
                  role="img"
                  aria-label="Fitness over time timeline"
                >
                  <defs>
                    <linearGradient id="fitnessAreaFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#f15007" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#f15007" stopOpacity="0.02" />
                    </linearGradient>
                  </defs>

                  {/* Peak fitness zone band relative to window peak */}
                  {fitnessWindowStats.peakCtl > 0 && (() => {
                    const yMax = Math.max(1, fitnessYAxisMax);
                    const bandTopVal = Math.min(yMax, fitnessWindowStats.peakCtl * 1.02);
                    const bandBotVal = Math.max(0, fitnessWindowStats.peakCtl * 0.85);
                    const yTop = PAD_T + plotH - (bandTopVal / yMax) * plotH;
                    const yBot = PAD_T + plotH - (bandBotVal / yMax) * plotH;
                    const labelY = yTop - PAD_T >= 16 ? yTop - 5 : PAD_T + 11;
                    return (
                      <>
                        <rect
                          x={PAD_L}
                          y={yTop}
                          width={plotW}
                          height={Math.max(4, yBot - yTop)}
                          fill="var(--cream-tab)"
                          fillOpacity="0.55"
                        />
                        <text
                          x={W - PAD_R - 4}
                          y={labelY}
                          textAnchor="end"
                          fontSize={isMobile ? "9.5" : "10"}
                          fill="var(--grey-mid)"
                          stroke="var(--white)"
                          strokeWidth="3"
                          paintOrder="stroke"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {isMobile ? "Peak band (85–100%)" : "Peak fitness band (85–100% of max)"}
                        </text>
                      </>
                    );
                  })()}

                  {/* Horizontal Gridlines & Y-Axis Labels */}
                  {(isMobile
                    ? Number.isInteger(fitnessYAxisMax / 2)
                      ? [0, fitnessYAxisMax / 2, fitnessYAxisMax]
                      : [
                          fitnessAxis.ticks[0],
                          fitnessAxis.ticks[Math.floor(fitnessAxis.ticks.length / 2)],
                          fitnessAxis.ticks[fitnessAxis.ticks.length - 1],
                        ]
                    : fitnessAxis.ticks
                  ).map((val) => {
                    const frac = fitnessYAxisMax > 0 ? val / fitnessYAxisMax : 0;
                    const y = PAD_T + plotH - frac * plotH;
                    return (
                      <g key={val}>
                        <line
                          x1={PAD_L}
                          x2={W - PAD_R}
                          y1={y}
                          y2={y}
                          stroke="var(--black-ink)"
                          strokeOpacity={val === 0 ? 0.5 : 0.14}
                          strokeWidth={val === 0 ? 1.2 : 1}
                          strokeDasharray={val === 0 ? undefined : "3 3"}
                        />
                        <text
                          x={PAD_L - 6}
                          y={y + 3.5}
                          textAnchor="end"
                          fontSize={isMobile ? "10.5" : "10"}
                          fill="var(--grey-dark)"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {val}
                        </text>
                      </g>
                    );
                  })}

                  {/* Daily Run Load Stems */}
                  {fitnessChartGeometry.loadBars.map((bar) => (
                    <rect
                      key={bar.idx}
                      x={bar.x - barWidth / 2}
                      y={bar.yTop}
                      width={barWidth}
                      height={bar.h}
                      fill={bar.color}
                      fillOpacity={hoverIdx === bar.idx ? 0.92 : 0.36}
                    />
                  ))}

                  {/* Fitness (CTL) Area + Line */}
                  {fitnessChartGeometry.ctlPath && (
                    <>
                      <path d={fitnessChartGeometry.ctlArea} fill="url(#fitnessAreaFill)" />
                      <path
                        d={fitnessChartGeometry.ctlPath}
                        fill="none"
                        stroke="#f15007"
                        strokeWidth={isMobile ? "2.3" : range === "730" ? "2" : "2.5"}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    </>
                  )}

                  {/* X-Axis Labels */}
                  {fitnessChartGeometry.xTicks.map((t, idx, arr) => {
                    const isFirst = idx === 0;
                    const isNearRight = idx === arr.length - 1 && W - PAD_R - t.x < 28;
                    const anchor = isFirst ? "start" : isNearRight ? "end" : "middle";
                    return (
                      <g key={`fit-${t.label}-${idx}`}>
                        <line
                          x1={t.x}
                          x2={t.x}
                          y1={PAD_T + plotH}
                          y2={PAD_T + plotH + 5}
                          stroke="var(--black-ink)"
                          strokeOpacity="0.4"
                        />
                        <text
                          x={t.x}
                          y={H - 7}
                          textAnchor={anchor}
                          fontSize="10.5"
                          fill="var(--grey-dark)"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {t.label}
                        </text>
                      </g>
                    );
                  })}

                  {/* Interactive Crosshair Probe */}
                  {fitnessHoverCoords && (
                    <g pointerEvents="none">
                      <line
                        x1={fitnessHoverCoords.x}
                        x2={fitnessHoverCoords.x}
                        y1={PAD_T}
                        y2={PAD_T + plotH}
                        stroke="var(--black-ink)"
                        strokeWidth="1.1"
                        strokeDasharray="2 2"
                      />
                      <circle
                        cx={fitnessHoverCoords.x}
                        cy={fitnessHoverCoords.yC}
                        r={isMobile ? "4.8" : "4.5"}
                        fill="var(--orange-safety)"
                        stroke="var(--black-ink)"
                        strokeWidth="1.5"
                      />
                    </g>
                  )}
                </svg>
                {isMobile && (
                  <div className="mt-1 text-center text-[10px] text-[var(--grey-mid)]">
                    Tap or slide across the chart to inspect any day
                  </div>
                )}
              </div>
            </div>

            {/* VO2 Max Over Time Chart — independent discreet 2Y / 1Y / 6M window */}
            {vo2ChartGeometry.hasData && (
              <div className="mt-6 pt-5 border-t border-[var(--panel-border)]">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pb-1.5">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 min-w-0">
                    <h3 className="font-display text-sm font-extrabold text-[var(--black-ink)]">
                      VO2 max over time
                    </h3>
                    {activeVo2Day && activeVo2Day.vo2Max != null && (
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs tabular-nums">
                        <strong className="text-[var(--black-ink)]">
                          {formatShortDate(activeVo2Day.dateIso, showYearInVo2Dates)}
                        </strong>
                        <span className="text-[var(--orange-safety)] font-bold">
                          {activeVo2Day.vo2Max.toFixed(1)} mL/kg/min
                        </span>
                        {(() => {
                          const anchor = activeVo2Day.activities.find(
                            (a) => a.runVo2Est != null
                          );
                          if (!anchor) return null;
                          return (
                            <span className="text-[11px] text-[var(--grey-mid)] truncate max-w-full">
                              Run est. <strong className="text-[var(--black-ink)]">{anchor.runVo2Est!.toFixed(1)}</strong>
                              {anchor.vo2IsRace ? " · race" : ""}
                            </span>
                          );
                        })()}
                      </div>
                    )}
                  </div>

                  {/* Discreet inline 2Y / 1Y / 6M selector */}
                  <div
                    className="inline-flex items-center gap-2 shrink-0 text-[10px] sm:text-[11px] tabular-nums"
                    role="group"
                    aria-label="VO2 max timeline window"
                  >
                    {vo2Summary && (
                      <span className="hidden sm:inline text-[var(--grey-mid)] mr-1 whitespace-nowrap">
                        HRmax {vo2Summary.estHrMaxBpm}
                      </span>
                    )}
                    {([
                      { id: "730", label: "2Y" },
                      { id: "365", label: "1Y" },
                      { id: "180", label: "6M" },
                    ] as const).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setVo2Range(opt.id);
                          setVo2HoverIdx(null);
                        }}
                        aria-pressed={vo2Range === opt.id}
                        className={`px-0.5 pb-0.5 cursor-pointer whitespace-nowrap border-b transition-colors ${
                          vo2Range === opt.id
                            ? "border-[var(--black-ink)] text-[var(--black-ink)] font-bold"
                            : "border-transparent text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-1.5 w-full overflow-hidden">
                  <svg
                    viewBox={`0 0 ${W} ${VO2_H}`}
                    className="w-full h-auto block select-none cursor-crosshair touch-pan-y"
                    onPointerDown={(e) => updateVo2HoverFromClientX(e.clientX, e.currentTarget)}
                    onPointerMove={(e) => {
                      if (e.pointerType === "touch" && e.buttons === 0) return;
                      updateVo2HoverFromClientX(e.clientX, e.currentTarget);
                    }}
                    onTouchMove={(e) => {
                      const touch = e.touches[0];
                      if (!touch) return;
                      updateVo2HoverFromClientX(touch.clientX, e.currentTarget);
                    }}
                    onMouseLeave={() => {
                      if (!isMobile) setVo2HoverIdx(null);
                    }}
                    role="img"
                    aria-label="VO2 max over time chart"
                  >
                    <defs>
                      <linearGradient id="vo2AreaFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#e86231" stopOpacity="0.18" />
                        <stop offset="100%" stopColor="#e86231" stopOpacity="0.01" />
                      </linearGradient>
                    </defs>

                    {/* Horizontal Gridlines & Y-Axis Labels */}
                    {vo2ChartGeometry.axis.ticks.map((val, tIdx) => {
                      const span = Math.max(1, vo2ChartGeometry.axis.max - vo2ChartGeometry.axis.min);
                      const frac = (val - vo2ChartGeometry.axis.min) / span;
                      const y = PAD_T + vo2PlotH - frac * vo2PlotH;
                      return (
                        <g key={`vo2-tick-${val}`}>
                          <line
                            x1={PAD_L}
                            x2={W - PAD_R}
                            y1={y}
                            y2={y}
                            stroke="var(--black-ink)"
                            strokeOpacity={tIdx === 0 ? 0.5 : 0.14}
                            strokeWidth={tIdx === 0 ? 1.2 : 1}
                            strokeDasharray={tIdx === 0 ? undefined : "3 3"}
                          />
                          <text
                            x={PAD_L - 6}
                            y={y + 3.5}
                            textAnchor="end"
                            fontSize={isMobile ? "10.5" : "10"}
                            fill="var(--grey-dark)"
                            fontFamily="JetBrains Mono, monospace"
                          >
                            {val}
                          </text>
                        </g>
                      );
                    })}

                    {/* Subtle raw qualifying run anchor dots behind the smooth physiological curve */}
                    {vo2ChartGeometry.rawDots.map((dot, dIdx) => (
                      <circle
                        key={`vo2-dot-${dot.idx}-${dIdx}`}
                        cx={dot.x}
                        cy={dot.y}
                        r={dot.isRace ? (isMobile ? "4" : "3.6") : isMobile ? "2.6" : "2.3"}
                        fill={dot.isRace ? "var(--orange-safety)" : "var(--grey-dark)"}
                        fillOpacity={
                          vo2HoverIdx === dot.idx
                            ? 0.95
                            : dot.isRace
                              ? 0.85
                              : 0.32
                        }
                        stroke={dot.isRace ? "var(--white)" : "none"}
                        strokeWidth={dot.isRace ? "1" : "0"}
                      />
                    ))}

                    {/* Smooth VO2 max curve */}
                    {vo2ChartGeometry.linePath && (
                      <>
                        <path d={vo2ChartGeometry.areaPath} fill="url(#vo2AreaFill)" />
                        <path
                          d={vo2ChartGeometry.linePath}
                          fill="none"
                          stroke="#e86231"
                          strokeWidth={isMobile ? "2.2" : vo2Range === "730" ? "2" : "2.4"}
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                      </>
                    )}

                    {/* X-Axis Labels */}
                    {vo2ChartGeometry.xTicks.map((t, idx, arr) => {
                      const isFirst = idx === 0;
                      const isNearRight = idx === arr.length - 1 && W - PAD_R - t.x < 28;
                      const anchor = isFirst ? "start" : isNearRight ? "end" : "middle";
                      return (
                        <g key={`vo2-x-${t.label}-${idx}`}>
                          <line
                            x1={t.x}
                            x2={t.x}
                            y1={PAD_T + vo2PlotH}
                            y2={PAD_T + vo2PlotH + 5}
                            stroke="var(--black-ink)"
                            strokeOpacity="0.4"
                          />
                          <text
                            x={t.x}
                            y={VO2_H - 7}
                            textAnchor={anchor}
                            fontSize="10.5"
                            fill="var(--grey-dark)"
                            fontFamily="JetBrains Mono, monospace"
                          >
                            {t.label}
                          </text>
                        </g>
                      );
                    })}

                    {/* Interactive Crosshair Probe */}
                    {vo2ChartGeometry.hoverPoint && (
                      <g pointerEvents="none">
                        <line
                          x1={vo2ChartGeometry.hoverPoint.x}
                          x2={vo2ChartGeometry.hoverPoint.x}
                          y1={PAD_T}
                          y2={PAD_T + vo2PlotH}
                          stroke="var(--black-ink)"
                          strokeWidth="1.1"
                          strokeDasharray="2 2"
                        />
                        <circle
                          cx={vo2ChartGeometry.hoverPoint.x}
                          cy={vo2ChartGeometry.hoverPoint.y}
                          r={isMobile ? "4.6" : "4.2"}
                          fill="var(--orange-safety)"
                          stroke="var(--black-ink)"
                          strokeWidth="1.5"
                        />
                      </g>
                    )}
                  </svg>
                </div>
              </div>
            )}

            {/* Open Stimulus Breakdown — full width, zero nested boxes */}
            <div className="mt-6 pt-5 border-t border-[var(--panel-border)]">
              <div className="flex items-baseline justify-between gap-2 pb-2.5">
                <h3 className="font-display text-sm font-extrabold text-[var(--black-ink)]">
                  Training stimulus
                </h3>
                <span className="text-[11px] text-[var(--grey-mid)] tabular-nums whitespace-nowrap">
                  {fitnessWindowStats.runsCount} {isDemo ? "demo" : "sessions"} · {activeRangeMeta.shortLabel}
                </span>
              </div>

              {/* Clean Borderless Proportional Bar */}
              {fitnessWindowStats.runsCount > 0 && (
                <div className="h-2.5 w-full flex overflow-hidden bg-[var(--grey-paper)]/55">
                  {fitnessBandRows.map((b) => {
                    const pct = (b.count / fitnessWindowStats.runsCount) * 100;
                    if (pct <= 0) return null;
                    return (
                      <div
                        key={b.key}
                        style={{ width: `${pct}%`, backgroundColor: fitnessBandColor(b.key) }}
                        title={`${b.label}: ${b.count} runs (${Math.round(pct)}%)`}
                      />
                    );
                  })}
                </div>
              )}

              {/* Unboxed Band Breakdown */}
              <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-4">
                {fitnessBandRows.map((b) => {
                  const pct =
                    fitnessWindowStats.runsCount > 0
                      ? Math.round((b.count / fitnessWindowStats.runsCount) * 100)
                      : 0;
                  return (
                    <div key={b.key} className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--grey-dark)]">
                        <span
                          className="inline-block w-2 h-2 shrink-0"
                          style={{ backgroundColor: fitnessBandColor(b.key) }}
                          aria-hidden="true"
                        />
                        <span>{b.label}</span>
                        <span className="ml-auto text-[10px] font-normal text-[var(--grey-mid)] tabular-nums">
                          {pct}%
                        </span>
                      </div>
                      <div className="mt-1 font-display text-xl font-extrabold text-[var(--black-ink)] tabular-nums leading-none">
                        {b.count}
                      </div>
                      <div className="mt-1 text-[10px] text-[var(--grey-mid)]">{b.rangeText}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
    </section>
  );
};
