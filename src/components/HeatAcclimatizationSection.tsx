import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Info, Link2, Loader2, RefreshCw, X } from "lucide-react";
import type {
  AcclimatizationActivityPoint,
  AcclimatizationApiResponse,
  AcclimatizationDayPoint,
  AcclimatizationSyncProgress,
  FitnessActivityPoint,
  FitnessDayPoint,
  FitnessStatus,
  FitnessStimulusBand,
  HeatAcclimatizationReport,
  HeatStressBand,
} from "../types/telemetry";
import { useIsMobile } from "../hooks/useIsMobile";
import { getTodayLocalIso } from "../utils/timezone";
import { formatSignedForm, getReadinessMeta } from "../utils/readiness";

export interface FitnessSummarySnapshot {
  ctl: number;
  atl: number;
  tsb: number;
  restStreakDays: number;
  source: "strava" | "sample";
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

function fitnessStatusToneClass(status: FitnessStatus): string {
  switch (status) {
    case "Peak Form":
      return "text-[var(--orange-safety)]";
    case "Building":
      return "text-[var(--cobalt)]";
    case "Maintaining":
      return "text-[var(--black-ink)]";
    case "Detraining":
      return "text-[var(--grey-dark)]";
    default:
      return "text-[var(--grey-mid)]";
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

  const [viewMode, setViewMode] = useState<"heat" | "fitness">("heat");
  const [range, setRange] = useState<RangeWindow>("180");
  const [showAcclim, setShowAcclim] = useState(true);
  const [showPlasma, setShowPlasma] = useState(true);
  const [showSessions, setShowSessions] = useState(true);
  const [showCtl, setShowCtl] = useState(true);
  const [showAtl, setShowAtl] = useState(false);
  const [showLoadBars, setShowLoadBars] = useState(true);
  const isMobile = useIsMobile();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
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
    onFitnessSummary({
      ctl: cur.ctl,
      atl: cur.atl,
      tsb: cur.tsb,
      restStreakDays: cur.restStreakDays,
      source: report.source,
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
    const visibleMax = Math.max(
      showCtl ? fitnessWindowStats.peakCtl : 0,
      showAtl ? fitnessWindowStats.peakAtl : 0
    );
    return computeFitnessAxis(visibleMax > 0 ? visibleMax : fitnessWindowStats.peakCtl);
  }, [showCtl, showAtl, fitnessWindowStats.peakCtl, fitnessWindowStats.peakAtl]);
  const fitnessYAxisMax = fitnessAxis.max;

  const activeFitnessDay = useMemo<FitnessDayPoint | null>(() => {
    if (visibleFitnessDays.length === 0) return null;
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < visibleFitnessDays.length) {
      return visibleFitnessDays[hoverIdx];
    }
    return visibleFitnessDays[visibleFitnessDays.length - 1];
  }, [visibleFitnessDays, hoverIdx]);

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
        plasmaPath: "",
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
    const plasmaPts: string[] = [];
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
      const yP = yOf(d.plasmaPct);
      acclimPts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${yA.toFixed(1)}`);
      plasmaPts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${yP.toFixed(1)}`);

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
    const plasmaPath = plasmaPts.join(" ");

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

    return { acclimPath, acclimArea, plasmaPath, xTicks, sessionBars };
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
    const yP = PAD_T + plotH - (d.plasmaPct / 100) * plotH;
    return { x, yA, yP };
  }, [hoverIdx, visibleDays, plotW, plotH, PAD_L, PAD_T]);

  const fitnessChartGeometry = useMemo(() => {
    const n = visibleFitnessDays.length;
    const yMax = Math.max(1, fitnessYAxisMax);
    if (n < 2) {
      return {
        ctlPath: "",
        ctlArea: "",
        atlPath: "",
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
    const atlPts: string[] = [];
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
      const yA = yOf(d.atl);
      ctlPts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${yC.toFixed(1)}`);
      atlPts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${yA.toFixed(1)}`);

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
    const atlPath = atlPts.join(" ");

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

    return { ctlPath, ctlArea, atlPath, xTicks, loadBars };
  }, [visibleFitnessDays, fitnessYAxisMax, plotW, plotH, range, isMobile, PAD_L, PAD_T]);

  const fitnessHoverCoords = useMemo(() => {
    const n = visibleFitnessDays.length;
    const yMax = Math.max(1, fitnessYAxisMax);
    if (hoverIdx === null || n < 2 || hoverIdx < 0 || hoverIdx >= n) return null;
    const d = visibleFitnessDays[hoverIdx];
    const x = PAD_L + (hoverIdx / (n - 1)) * plotW;
    const yC = PAD_T + plotH - (Math.max(0, Math.min(yMax, d.ctl)) / yMax) * plotH;
    const yA = PAD_T + plotH - (Math.max(0, Math.min(yMax, d.atl)) / yMax) * plotH;
    return { x, yC, yA };
  }, [hoverIdx, visibleFitnessDays, fitnessYAxisMax, plotW, plotH, PAD_L, PAD_T]);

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
        return "Computing effective WBGT & plasma volume curve...";
      default:
        return "Finalizing acclimatization timeline...";
    }
  }, [stravaStatusChecked, stabilizing, syncProgress]);

  return (
    <section
      id="sec-heat-acclimatization"
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-4 py-5 sm:px-7 sm:py-4 font-mono-tech"
      aria-label="Heat acclimatization tracker"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--black-ink)] pb-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0">
          <div className="relative inline-flex items-center gap-2" ref={scoreInfoRef}>
            <h2 className="font-display text-base sm:text-lg font-extrabold tracking-tight text-[var(--black-ink)]">
              {viewMode === "fitness" ? "Fitness over time" : "Heat acclimatization"}
            </h2>
            <button
              type="button"
              onClick={() => setShowScoreInfo((v) => !v)}
              aria-label="How your score is calculated"
              aria-expanded={showScoreInfo}
              title="How your score is calculated"
              className={`inline-flex items-center justify-center w-6 h-6 sm:w-5 sm:h-5 border transition-colors cursor-pointer shrink-0 ${
                showScoreInfo
                  ? "border-[var(--black-ink)] bg-[var(--black-ink)] text-[var(--white)]"
                  : "border-[var(--black-ink)]/45 bg-[var(--grey-paper)] text-[var(--black-ink)] hover:border-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
              }`}
            >
              <Info className="w-3.5 h-3.5 sm:w-3 sm:h-3" strokeWidth={2.25} />
            </button>

            {showScoreInfo && (
              <div
                role="dialog"
                aria-label="How your score is calculated"
                className="absolute left-0 top-full mt-2 z-30 w-[min(19.5rem,calc(100vw-2rem))] sm:w-80 border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] p-3.5 shadow-[4px_4px_0_0_var(--black-ink)] text-xs leading-relaxed text-[var(--grey-dark)]"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[var(--black-ink)]/20 pb-1.5 mb-2">
                  <span className="font-bold text-[var(--black-ink)]">
                    {viewMode === "fitness"
                      ? "How fitness is modeled"
                      : "How your score is calculated"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowScoreInfo(false)}
                    aria-label="Close score calculation info"
                    className="inline-flex items-center justify-center w-6 h-6 text-[var(--grey-dark)] hover:text-[var(--black-ink)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {viewMode === "fitness" ? (
                  <p>
                    Uses the <strong className="text-[var(--black-ink)]">Banister impulse-response</strong>{" "}
                    model on your outdoor Strava log: heart-rate reserve TRIMP (or relative pace and
                    grade when HR is missing) feeds a slow{" "}
                    <strong className="text-[var(--black-ink)]">42-day Fitness (CTL)</strong> curve
                    and fast <strong className="text-[var(--black-ink)]">7-day Acute (ATL)</strong>{" "}
                    curve. Half-life is ~29 days for aerobic fitness and ~5 days for acute load.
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
          <span className="text-[11px] sm:text-xs text-[var(--grey-dark)] tabular-nums">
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
              <>Demo preview ({activeRangeMeta.shortLabel})</>
            )}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Mode Switcher: Heat Acclimatization vs Fitness Over Time */}
          <div
            className="inline-flex border border-[var(--black-ink)] bg-[var(--grey-paper)]/50"
            role="group"
            aria-label="View mode"
          >
            <button
              type="button"
              onClick={() => {
                setViewMode("heat");
                setHoverIdx(null);
              }}
              aria-pressed={viewMode === "heat"}
              className={`px-3 py-1.5 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                viewMode === "heat"
                  ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                  : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
              }`}
            >
              Heat
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode("fitness");
                setHoverIdx(null);
              }}
              aria-pressed={viewMode === "fitness"}
              className={`px-3 py-1.5 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors border-l border-[var(--black-ink)] ${
                viewMode === "fitness"
                  ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                  : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
              }`}
            >
              Fitness
            </button>
          </div>

          {stravaConnected && (
            <button
              type="button"
              onClick={() => startSync(true)}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 border border-[var(--black-ink)] bg-[var(--grey-paper)] hover:bg-[var(--cream-tab)] px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-bold text-[var(--black-ink)] disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? "animate-spin" : ""}`} />
              <span className="sm:hidden">{isBusy ? "Syncing..." : "Refresh"}</span>
              <span className="hidden sm:inline">
                {isBusy ? "Syncing Strava log..." : "Refresh Strava log"}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Full Blocking Loading Screen until all activities finish logging & count stabilizes */}
      {isBusy && (
        <div
          role="status"
          aria-live="polite"
          className="mt-5 border-[1.5px] border-[var(--black-ink)] bg-[var(--grey-paper)]/55 px-6 py-12 flex flex-col items-center text-center"
        >
          <Loader2 className="w-7 h-7 text-[var(--orange-safety)] animate-spin" strokeWidth={2.25} />
          <p className="mt-3.5 font-display text-base font-extrabold text-[var(--black-ink)]">
            {progressHeadline}
          </p>
          <p className="mt-1.5 text-xs text-[var(--grey-dark)] max-w-lg leading-relaxed">
            Holding display until every outdoor activity and its historical weather archive have
            finished loading so your acclimatization score is accurate.
          </p>

          {/* Progress Bar */}
          <div className="mt-5 w-full max-w-md border border-[var(--black-ink)] bg-[var(--white)] h-3 overflow-hidden">
            <div
              className="h-full bg-[var(--orange-safety)] transition-all duration-300"
              style={{ width: `${progressBarPct}%` }}
            />
          </div>

          {/* Live Activity Logging Counters */}
          <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-[var(--black-ink)] tabular-nums">
            <span>
              Outdoor activities found:{" "}
              <strong>{syncProgress?.activitiesFound ?? 0}</strong>
            </span>
            {syncProgress && syncProgress.weatherBucketsTotal > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Weather regions:{" "}
                  <strong>
                    {syncProgress.weatherBucketsDone} / {syncProgress.weatherBucketsTotal}
                  </strong>
                </span>
              </>
            )}
            {syncProgress && syncProgress.weatherMatchedActivities > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Matched to weather:{" "}
                  <strong>{syncProgress.weatherMatchedActivities}</strong>
                </span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Error State */}
      {!isBusy && error && (
        <div className="mt-5 border border-[var(--black-ink)] bg-[var(--cream-tab)] px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs font-bold text-[var(--black-ink)]">{error}</p>
          <button
            type="button"
            onClick={() => startSync(true)}
            className="border border-[var(--black-ink)] bg-[var(--white)] px-3 py-1.5 text-xs font-bold cursor-pointer hover:bg-[var(--grey-paper)]"
          >
            Try again
          </button>
        </div>
      )}

      {/* Prominent Demo Data Banner when Strava is not connected */}
      {!isBusy && !error && isDemo && (
        <div
          role="status"
          className="mt-3 border-[1.5px] sm:border-[2px] border-[var(--black-ink)] bg-[var(--black-ink)] text-[var(--white)] px-3.5 py-2.5 sm:px-4 sm:py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4"
        >
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <AlertTriangle
              className="w-4 h-4 text-[var(--orange-vivid)] shrink-0 mt-0.5 sm:mt-0"
              strokeWidth={2.25}
            />
            <div className="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5">
              <span className="font-display text-[13px] sm:text-sm font-extrabold tracking-tight text-[var(--orange-vivid)] whitespace-nowrap">
                Demo data only.
              </span>
              <span className="text-[11px] sm:text-xs text-[var(--grey-paper)]/85 leading-snug">
                {viewMode === "fitness"
                  ? "Connect Strava to track your actual 2-year running fitness history."
                  : "Connect Strava to track your actual 2-year heat acclimatization history."}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onConnectStrava}
            disabled={stravaConnecting}
            className="w-full sm:w-auto min-h-[38px] sm:min-h-0 inline-flex items-center justify-center gap-2 border-[1.5px] border-[var(--orange-vivid)] bg-[var(--orange-safety)] hover:bg-[var(--white)] hover:text-[var(--black-ink)] hover:border-[var(--white)] px-3.5 py-1.5 text-xs font-bold text-[var(--black-ink)] disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" />
            <span>{stravaConnecting ? "Connecting Strava..." : "Connect Strava"}</span>
          </button>
        </div>
      )}

      {!isBusy && !error && report && report.source === "strava" && report.totals.weatherMatchedSessions === 0 && (
        <div className="mt-4 border border-[var(--black-ink)] bg-[var(--grey-paper)]/45 px-5 py-8 text-center">
          <p className="text-sm font-bold text-[var(--black-ink)]">
            No outdoor GPS runs or rides found in the last 2 years.
          </p>
          <p className="mt-1.5 text-xs text-[var(--grey-dark)]">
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
        <div className="mt-3 space-y-3">
          {/* 3-Column KPI Strip (Hero full-width + 2-col on mobile, sleek 3-col on desktop) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
            {/* KPI 1: Current Acclimatization */}
            <div className="col-span-2 sm:col-span-1 border-[1.5px] border-[var(--black-ink)] bg-[var(--cream-tab)] p-3 flex flex-col justify-between gap-1.5 sm:gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[11px] sm:text-xs font-bold text-[var(--black-ink)]">
                  {isDemo ? "Demo score" : "Acclimatization"}
                </span>
                <span className={`text-[11px] sm:text-xs font-bold ${statusToneClass(report.current.status)}`}>
                  {report.current.status}
                </span>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-2xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                  {report.current.acclimPct}%
                </span>
                <span className="text-[11px] sm:text-xs text-[var(--grey-dark)] tabular-nums">
                  {report.current.delta7dPct > 0
                    ? `+${report.current.delta7dPct}% (7d)`
                    : report.current.delta7dPct < 0
                      ? `${report.current.delta7dPct}% (7d)`
                      : "Steady 7d"}
                </span>
              </div>
            </div>

            {/* KPI 2: Heat Sessions Count (Window-scoped) */}
            <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/45 p-3 flex flex-col justify-between gap-1.5 sm:gap-2">
              <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-2">
                <span className="text-[11px] sm:text-xs text-[var(--grey-dark)]">
                  Heat runs ({activeRangeMeta.shortLabel})
                </span>
                <span className="text-[11px] text-[var(--grey-dark)] tabular-nums">
                  {windowStats.heatSessionSharePct}% of total
                </span>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                <span className="text-2xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                  {windowStats.heatSessionsCount}
                </span>
                <span className="text-[11px] sm:text-xs text-[var(--grey-mid)] tabular-nums">
                  / {windowStats.weatherMatchedSessions}
                </span>
              </div>
            </div>

            {/* KPI 4: Window Peak & Hottest */}
            <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/45 p-3 flex flex-col justify-between gap-1.5 sm:gap-2">
              <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-2">
                <span className="text-[11px] sm:text-xs text-[var(--grey-dark)]">
                  Peak ({activeRangeMeta.shortLabel})
                </span>
                <span className="text-[11px] text-[var(--grey-dark)] tabular-nums">
                  {formatShortDate(windowStats.peakAcclimDateIso, showYearInDates)}
                </span>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                <span className="text-2xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                  {windowStats.peakAcclimPct}%
                </span>
                <span className="text-[11px] sm:text-xs text-[var(--grey-mid)]">max</span>
              </div>
            </div>
          </div>

          {/* Interactive Timeline Chart Frame */}
          <div className="border border-[var(--black-ink)] bg-[var(--white)] p-3 sm:p-3.5">
            {/* Chart Toolbar: Range Switcher (top on mobile) + Series Toggles */}
            <div className="flex flex-col-reverse sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 pb-2.5 border-b border-[var(--black-ink)]/20">
              <div className="grid grid-cols-3 sm:flex sm:flex-wrap items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => setShowAcclim((v) => !v)}
                  className={`inline-flex items-center justify-center gap-1.5 sm:gap-2 border border-[var(--black-ink)] px-2 sm:px-2.5 py-2 sm:py-1 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                    showAcclim
                      ? "bg-[var(--black-ink)] text-[var(--white)]"
                      : "bg-[var(--white)] text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                  }`}
                >
                  <span
                    className="inline-block w-2.5 sm:w-3 h-[3px] bg-[var(--orange-vivid)] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="sm:hidden">Acclim %</span>
                  <span className="hidden sm:inline">Acclimatization %</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowPlasma((v) => !v)}
                  className={`inline-flex items-center justify-center gap-1.5 sm:gap-2 border border-[var(--black-ink)] px-2 sm:px-2.5 py-2 sm:py-1 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                    showPlasma
                      ? "bg-[var(--black-ink)] text-[var(--white)]"
                      : "bg-[var(--white)] text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                  }`}
                >
                  <span
                    className="inline-block w-2.5 sm:w-3 h-0 border-t-2 border-dashed border-[#6b7cff] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="sm:hidden">Plasma</span>
                  <span className="hidden sm:inline">Blood plasma</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowSessions((v) => !v)}
                  className={`inline-flex items-center justify-center gap-1.5 sm:gap-2 border border-[var(--black-ink)] px-2 sm:px-2.5 py-2 sm:py-1 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                    showSessions
                      ? "bg-[var(--black-ink)] text-[var(--white)]"
                      : "bg-[var(--white)] text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                  }`}
                >
                  <span
                    className="inline-block w-2 h-2.5 bg-[var(--orange-safety)] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="sm:hidden">Sessions</span>
                  <span className="hidden sm:inline">Heat sessions</span>
                </button>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-3">
                {isDemo && (
                  <span className="hidden sm:inline text-[11px] font-bold text-[var(--orange-safety)] whitespace-nowrap">
                    Simulated demo data
                  </span>
                )}
                <div
                  className="grid grid-cols-5 w-full sm:w-auto sm:inline-flex border border-[var(--black-ink)] bg-[var(--grey-paper)]/50"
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
                      className={`py-2 sm:py-1 px-2 sm:px-3 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                        range === opt.id
                          ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                          : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                      }`}
                    >
                      {opt.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Live Day Inspector Card (clean mobile stack + desktop single row) */}
            {activeDay && (
              <div className="mt-2.5 sm:mt-2 px-3 py-2 sm:py-1.5 bg-[var(--grey-paper)]/50 border border-[var(--black-ink)]/20 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-x-5 gap-y-1 text-xs tabular-nums">
                <div className="flex flex-wrap items-center justify-between sm:justify-start gap-x-3 gap-y-1">
                  <div className="flex items-center gap-2">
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
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span className="text-[var(--orange-safety)] font-bold">
                      Acclim {activeDay.acclimPct}%
                    </span>
                    <span className="text-[var(--cobalt)] font-bold">
                      Plasma +{activeDay.plasmaExpansionPct.toFixed(1)}%
                    </span>
                  </div>
                </div>

                <div className="text-[11px] text-[var(--grey-dark)] leading-snug sm:truncate sm:max-w-full">
                  {activeDay.activities.length > 0 ? (
                    (() => {
                      const top = activeDay.activities
                        .slice()
                        .sort((a, b) => b.wbgtC - a.wbgtC)[0];
                      return (
                        <span>
                          <strong className="text-[var(--black-ink)]">{top.name}</strong> ·{" "}
                          {top.distanceKm.toFixed(1)} km · {top.durationMin}m ·{" "}
                          <strong className="text-[var(--black-ink)]">
                            {top.wbgtC.toFixed(1)}°C WBGT
                          </strong>{" "}
                          ({top.airTempC.toFixed(0)}°C air)
                          {activeDay.activities.length > 1
                            ? ` +${activeDay.activities.length - 1} more`
                            : ""}
                        </span>
                      );
                    })()
                  ) : activeDay.coolStreakDays > 0 ? (
                    <span>
                      Cool/rest day {activeDay.coolStreakDays}
                      {activeDay.coolStreakDays <= 2 ? " (retention buffer)" : " (gradual decay)"}
                    </span>
                  ) : (
                    <span>Baseline day</span>
                  )}
                </div>
              </div>
            )}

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
                aria-label="Heat acclimatization and blood plasma volume timeline"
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
                  fill="#e4daad"
                  fillOpacity="0.45"
                />
                <text
                  x={W - PAD_R - 4}
                  y={PAD_T + (isMobile ? 12 : 13)}
                  textAnchor="end"
                  fontSize={isMobile ? "9.5" : "10"}
                  fill="#6a6c6f"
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
                        stroke="#040301"
                        strokeOpacity={pct === 0 ? 0.5 : 0.14}
                        strokeWidth={pct === 0 ? 1.2 : 1}
                        strokeDasharray={pct === 0 ? undefined : "3 3"}
                      />
                      <text
                        x={PAD_L - 6}
                        y={y + 3.5}
                        textAnchor="end"
                        fontSize={isMobile ? "10.5" : "10"}
                        fill="#252525"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {pct}%
                      </text>
                    </g>
                  );
                })}

                {/* Heat Session Stems */}
                {showSessions &&
                  chartGeometry.sessionBars.map((bar) => (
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
                {showAcclim && chartGeometry.acclimPath && (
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

                {/* Blood Plasma Volume Curve (fast response & faster decay) */}
                {showPlasma && chartGeometry.plasmaPath && (
                  <path
                    d={chartGeometry.plasmaPath}
                    fill="none"
                    stroke="#2b16ba"
                    strokeWidth={isMobile ? "1.6" : range === "730" ? "1.35" : "1.75"}
                    strokeDasharray="5 4"
                    strokeLinejoin="round"
                  />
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
                        stroke="#040301"
                        strokeOpacity="0.4"
                      />
                      <text
                        x={t.x}
                        y={H - 7}
                        textAnchor={anchor}
                        fontSize={isMobile ? "10.5" : "10.5"}
                        fill="#252525"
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
                      stroke="#040301"
                      strokeWidth="1.1"
                      strokeDasharray="2 2"
                    />
                    {showAcclim && (
                      <circle
                        cx={hoverCoords.x}
                        cy={hoverCoords.yA}
                        r={isMobile ? "4.8" : "4.5"}
                        fill="#f15007"
                        stroke="#040301"
                        strokeWidth="1.5"
                      />
                    )}
                    {showPlasma && (
                      <circle
                        cx={hoverCoords.x}
                        cy={hoverCoords.yP}
                        r={isMobile ? "3.8" : "3.5"}
                        fill="#2b16ba"
                        stroke="#f5f5f3"
                        strokeWidth="1.5"
                      />
                    )}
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

          {/* Heat Exposure Distribution & Notable Heat Sessions */}
          <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/40 p-3.5 sm:p-5 grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6 items-start">
            <div>
              <div className="flex items-baseline justify-between gap-2 border-b border-[var(--black-ink)]/25 pb-2">
                <h3 className="font-display text-sm font-extrabold text-[var(--black-ink)]">
                  Thermal exposure ({activeRangeMeta.shortLabel})
                </h3>
                <span className="text-[11px] text-[var(--grey-dark)] tabular-nums whitespace-nowrap">
                  {totalMatched} {isDemo ? "demo" : "sessions"}
                </span>
              </div>

              {/* Stacked Proportional Bar */}
              {totalMatched > 0 && (
                <div className="mt-3 h-3 w-full flex border border-[var(--black-ink)] overflow-hidden bg-[var(--white)]">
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

              {/* Band Counts Grid */}
              <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5">
                {bandRows.map((b) => {
                  const pct = totalMatched > 0 ? Math.round((b.count / totalMatched) * 100) : 0;
                  return (
                    <div
                      key={b.key}
                      className="border border-[var(--black-ink)]/25 bg-[var(--white)] p-2.5"
                    >
                      <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-[var(--black-ink)]">
                        <span className="flex items-center gap-1.5">
                          <span
                            className="inline-block w-2 h-2 shrink-0"
                            style={{ backgroundColor: bandColor(b.key) }}
                            aria-hidden="true"
                          />
                          <span>{b.label}</span>
                        </span>
                        <span className="text-[10px] font-normal text-[var(--grey-mid)] tabular-nums">
                          {pct}%
                        </span>
                      </div>
                      <div className="mt-1 text-base font-bold text-[var(--black-ink)] tabular-nums">
                        {b.count}
                      </div>
                      <div className="text-[10px] text-[var(--grey-mid)]">{b.rangeText}</div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Highest Thermal Stress Sessions */}
            <div className="pt-4 lg:pt-0 lg:pl-6 border-t lg:border-t-0 lg:border-l border-dashed border-[var(--black-ink)]/25">
              <div className="flex items-baseline justify-between gap-2 border-b border-[var(--black-ink)]/25 pb-2 mb-2">
                <h3 className="font-display text-sm font-extrabold text-[var(--black-ink)]">
                  Toughest heat sessions
                </h3>
                <span className="text-[11px] text-[var(--grey-dark)]">
                  {activeRangeMeta.longLabel}
                </span>
              </div>
              {windowStats.notableHeatSessions.length > 0 ? (
                <div className="divide-y divide-[var(--black-ink)]/15">
                  {windowStats.notableHeatSessions.map((s) => (
                    <div
                      key={s.id}
                      className="py-2 sm:py-1.5 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-3 text-xs tabular-nums"
                    >
                      <div className="flex items-baseline justify-between gap-2 sm:min-w-0 sm:flex-1">
                        <div className="min-w-0 truncate">
                          <span className="hidden sm:inline text-[var(--grey-mid)] mr-2">
                            {formatShortDate(s.dateIso, showYearInDates)}
                          </span>
                          <span className="font-bold text-[var(--black-ink)]">{s.name}</span>
                          <span className="hidden sm:inline text-[var(--grey-mid)] ml-2">
                            {s.distanceKm.toFixed(1)} km · {s.durationMin}m
                          </span>
                        </div>
                        <div className="sm:hidden shrink-0 whitespace-nowrap font-bold text-[var(--orange-safety)]">
                          {s.wbgtC.toFixed(1)}°C
                        </div>
                      </div>
                      <div className="sm:hidden flex items-center justify-between text-[11px] text-[var(--grey-mid)]">
                        <span>
                          {formatShortDate(s.dateIso, showYearInDates)} · {s.distanceKm.toFixed(1)}{" "}
                          km · {s.durationMin}m
                        </span>
                        <span className="font-semibold text-[var(--grey-dark)]">
                          {bandLabel(s.band)}
                        </span>
                      </div>
                      <div className="hidden sm:block shrink-0 whitespace-nowrap font-bold text-[var(--orange-safety)]">
                        {s.wbgtC.toFixed(1)}°C{" "}
                        <span className="text-[10px] font-normal text-[var(--grey-dark)]">
                          {bandLabel(s.band)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--grey-mid)]">
                  No sessions above 18°C perceived WBGT recorded in this window.
                </p>
              )}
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
          <div className="mt-3 space-y-3">
            {/* 4-Column KPI Strip: Current Fitness, Form/Readiness, Runs, Peak */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
              {/* KPI 1: Current Form / Readiness */}
              {(() => {
                const readiness = getReadinessMeta(
                  fitnessReport.current.tsb,
                  fitnessReport.current.restStreakDays
                );
                return (
                  <div className="col-span-2 sm:col-span-1 border-[1.5px] border-[var(--black-ink)] bg-[var(--cream-tab)] p-3 flex flex-col justify-between gap-1.5 sm:gap-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[11px] sm:text-xs font-bold text-[var(--black-ink)]">
                        {isDemo ? "Demo form" : "Form / readiness"}
                      </span>
                      <span className={`text-[11px] sm:text-xs font-bold ${readiness.toneClass}`}>
                        {readiness.label}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-2xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                        {formatSignedForm(fitnessReport.current.tsb)}
                      </span>
                      <span className="text-[11px] text-[var(--grey-dark)] leading-snug">
                        {readiness.shortHint}
                      </span>
                    </div>
                  </div>
                );
              })()}

              {/* KPI 2: Current Fitness (CTL) */}
              <div className="col-span-2 sm:col-span-1 border border-[var(--black-ink)] bg-[var(--grey-paper)]/45 p-3 flex flex-col justify-between gap-1.5 sm:gap-2">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] sm:text-xs font-bold text-[var(--black-ink)]">
                    {isDemo ? "Demo fitness" : "Current fitness"}
                  </span>
                  <span
                    className={`text-[11px] sm:text-xs font-bold ${fitnessStatusToneClass(
                      fitnessReport.current.status
                    )}`}
                  >
                    {fitnessReport.current.status}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="text-2xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                    {fitnessReport.current.ctl.toFixed(1)}
                  </span>
                  <span className="text-[11px] sm:text-xs text-[var(--grey-dark)] tabular-nums">
                    {fitnessReport.current.delta7dCtl > 0
                      ? `+${fitnessReport.current.delta7dCtl.toFixed(1)} (7d)`
                      : fitnessReport.current.delta7dCtl < 0
                        ? `${fitnessReport.current.delta7dCtl.toFixed(1)} (7d)`
                        : "Steady 7d"}
                  </span>
                </div>
              </div>

              {/* KPI 3: Runs Count (Window-scoped) */}
              <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/45 p-3 flex flex-col justify-between gap-1.5 sm:gap-2">
                <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-2">
                  <span className="text-[11px] sm:text-xs text-[var(--grey-dark)]">
                    Runs ({activeRangeMeta.shortLabel})
                  </span>
                  <span className="text-[11px] text-[var(--grey-dark)] tabular-nums">
                    {fitnessWindowStats.totalDistanceKm.toLocaleString()} km
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                  <span className="text-2xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                    {fitnessWindowStats.runsCount}
                  </span>
                  <span className="text-[11px] sm:text-xs text-[var(--grey-mid)] tabular-nums">
                    avg {fitnessWindowStats.avgLoadPerRun} load
                  </span>
                </div>
              </div>

              {/* KPI 4: Peak Fitness (Window-scoped) */}
              <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/45 p-3 flex flex-col justify-between gap-1.5 sm:gap-2">
                <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-2">
                  <span className="text-[11px] sm:text-xs text-[var(--grey-dark)]">
                    Peak ({activeRangeMeta.shortLabel})
                  </span>
                  <span className="text-[11px] text-[var(--grey-dark)] tabular-nums">
                    {formatShortDate(fitnessWindowStats.peakCtlDateIso, showYearInDates)}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                  <span className="text-2xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                    {fitnessWindowStats.peakCtl.toFixed(1)}
                  </span>
                  <span className="text-[11px] sm:text-xs text-[var(--grey-mid)]">max</span>
                </div>
              </div>
            </div>

            {/* Interactive Fitness Timeline Chart Frame */}
            <div className="border border-[var(--black-ink)] bg-[var(--white)] p-3 sm:p-3.5">
              {/* Chart Toolbar: Range Switcher + Series Toggles */}
              <div className="flex flex-col-reverse sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 pb-2.5 border-b border-[var(--black-ink)]/20">
                <div className="grid grid-cols-3 sm:flex sm:flex-wrap items-center gap-1.5 sm:gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCtl((v) => !v)}
                    className={`inline-flex items-center justify-center gap-1.5 sm:gap-2 border border-[var(--black-ink)] px-2 sm:px-2.5 py-2 sm:py-1 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                      showCtl
                        ? "bg-[var(--black-ink)] text-[var(--white)]"
                        : "bg-[var(--white)] text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                    }`}
                  >
                    <span
                      className="inline-block w-2.5 sm:w-3 h-[3px] bg-[var(--orange-vivid)] shrink-0"
                      aria-hidden="true"
                    />
                    <span className="sm:hidden">Fitness</span>
                    <span className="hidden sm:inline">Fitness (42d)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowAtl((v) => !v)}
                    className={`inline-flex items-center justify-center gap-1.5 sm:gap-2 border border-[var(--black-ink)] px-2 sm:px-2.5 py-2 sm:py-1 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                      showAtl
                        ? "bg-[var(--black-ink)] text-[var(--white)]"
                        : "bg-[var(--white)] text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                    }`}
                  >
                    <span
                      className="inline-block w-2.5 sm:w-3 h-0 border-t-2 border-dashed border-[#6b7cff] shrink-0"
                      aria-hidden="true"
                    />
                    <span className="sm:hidden">Acute</span>
                    <span className="hidden sm:inline">Acute load (7d)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowLoadBars((v) => !v)}
                    className={`inline-flex items-center justify-center gap-1.5 sm:gap-2 border border-[var(--black-ink)] px-2 sm:px-2.5 py-2 sm:py-1 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                      showLoadBars
                        ? "bg-[var(--black-ink)] text-[var(--white)]"
                        : "bg-[var(--white)] text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                    }`}
                  >
                    <span
                      className="inline-block w-2 h-2.5 bg-[var(--orange-safety)] shrink-0"
                      aria-hidden="true"
                    />
                    <span className="sm:hidden">Load</span>
                    <span className="hidden sm:inline">Run load</span>
                  </button>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3">
                  {isDemo && (
                    <span className="hidden sm:inline text-[11px] font-bold text-[var(--orange-safety)] whitespace-nowrap">
                      Simulated demo data
                    </span>
                  )}
                  <div
                    className="grid grid-cols-5 w-full sm:w-auto sm:inline-flex border border-[var(--black-ink)] bg-[var(--grey-paper)]/50"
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
                        className={`py-2 sm:py-1 px-2 sm:px-3 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                          range === opt.id
                            ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                            : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                        }`}
                      >
                        {opt.shortLabel}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Live Day Inspector Card */}
              {activeFitnessDay && (
                <div className="mt-2.5 sm:mt-2 px-3 py-2 sm:py-1.5 bg-[var(--grey-paper)]/50 border border-[var(--black-ink)]/20 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-x-5 gap-y-1 text-xs tabular-nums">
                  <div className="flex flex-wrap items-center justify-between sm:justify-start gap-x-3 gap-y-1">
                    <div className="flex items-center gap-2">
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
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <span
                        className={
                          showCtl
                            ? "text-[var(--orange-safety)] font-bold"
                            : "text-[var(--grey-mid)] font-normal"
                        }
                      >
                        Fitness {activeFitnessDay.ctl.toFixed(1)}
                      </span>
                      <span
                        className={
                          showAtl
                            ? "text-[var(--cobalt)] font-bold"
                            : "text-[var(--grey-mid)] font-normal"
                        }
                      >
                        Acute {activeFitnessDay.atl.toFixed(1)}
                      </span>
                      <span className="text-[var(--grey-dark)] font-semibold">
                        Form {activeFitnessDay.tsb >= 0 ? "+" : ""}
                        {activeFitnessDay.tsb.toFixed(1)}
                      </span>
                    </div>
                  </div>

                  <div className="text-[11px] text-[var(--grey-dark)] leading-snug sm:truncate sm:max-w-full">
                    {activeFitnessDay.activities.length > 0 ? (
                      (() => {
                        const top = activeFitnessDay.activities
                          .slice()
                          .sort((a, b) => b.fitnessLoad - a.fitnessLoad)[0];
                        return (
                          <span>
                            <strong className="text-[var(--black-ink)]">{top.name}</strong> ·{" "}
                            {top.distanceKm.toFixed(1)} km · {top.durationMin}m ·{" "}
                            <strong className="text-[var(--black-ink)]">
                              Load {top.fitnessLoad}
                            </strong>
                            {top.avgHr != null ? ` (${top.avgHr} bpm)` : ""}
                            {activeFitnessDay.activities.length > 1
                              ? ` +${activeFitnessDay.activities.length - 1} more`
                              : ""}
                          </span>
                        );
                      })()
                    ) : activeFitnessDay.restStreakDays > 0 ? (
                      <span>Rest day {activeFitnessDay.restStreakDays}</span>
                    ) : (
                      <span>Recovery day</span>
                    )}
                  </div>
                </div>
              )}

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
                  aria-label="Fitness (42-day CTL) and acute load (7-day ATL) timeline"
                >
                  <defs>
                    <linearGradient id="fitnessAreaFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#f15007" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#f15007" stopOpacity="0.02" />
                    </linearGradient>
                  </defs>

                  {/* Peak fitness zone band relative to window peak */}
                  {showCtl && fitnessWindowStats.peakCtl > 0 && (() => {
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
                          fill="#e4daad"
                          fillOpacity="0.5"
                        />
                        <text
                          x={W - PAD_R - 4}
                          y={labelY}
                          textAnchor="end"
                          fontSize={isMobile ? "9.5" : "10"}
                          fill="#525457"
                          stroke="#ffffff"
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
                          stroke="#040301"
                          strokeOpacity={val === 0 ? 0.5 : 0.14}
                          strokeWidth={val === 0 ? 1.2 : 1}
                          strokeDasharray={val === 0 ? undefined : "3 3"}
                        />
                        <text
                          x={PAD_L - 6}
                          y={y + 3.5}
                          textAnchor="end"
                          fontSize={isMobile ? "10.5" : "10"}
                          fill="#252525"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {val}
                        </text>
                      </g>
                    );
                  })}

                  {/* Daily Run Load Stems */}
                  {showLoadBars &&
                    fitnessChartGeometry.loadBars.map((bar) => (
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
                  {showCtl && fitnessChartGeometry.ctlPath && (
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

                  {/* Acute Load (ATL) Dashed Line */}
                  {showAtl && fitnessChartGeometry.atlPath && (
                    <path
                      d={fitnessChartGeometry.atlPath}
                      fill="none"
                      stroke="#2b16ba"
                      strokeWidth={isMobile ? "1.6" : range === "730" ? "1.35" : "1.75"}
                      strokeDasharray="5 4"
                      strokeLinejoin="round"
                    />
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
                          stroke="#040301"
                          strokeOpacity="0.4"
                        />
                        <text
                          x={t.x}
                          y={H - 7}
                          textAnchor={anchor}
                          fontSize="10.5"
                          fill="#252525"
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
                        stroke="#040301"
                        strokeWidth="1.1"
                        strokeDasharray="2 2"
                      />
                      {showCtl && (
                        <circle
                          cx={fitnessHoverCoords.x}
                          cy={fitnessHoverCoords.yC}
                          r={isMobile ? "4.8" : "4.5"}
                          fill="#f15007"
                          stroke="#040301"
                          strokeWidth="1.5"
                        />
                      )}
                      {showAtl && (
                        <circle
                          cx={fitnessHoverCoords.x}
                          cy={fitnessHoverCoords.yA}
                          r={isMobile ? "3.8" : "3.5"}
                          fill="#2b16ba"
                          stroke="#f5f5f3"
                          strokeWidth="1.5"
                        />
                      )}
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

            {/* Stimulus Distribution & Most Fitness-Inducing Runs */}
            <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/40 p-3.5 sm:p-5 grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6 items-start">
              <div>
                <div className="flex items-baseline justify-between gap-2 border-b border-[var(--black-ink)]/25 pb-2">
                  <h3 className="font-display text-sm font-extrabold text-[var(--black-ink)]">
                    Training stimulus ({activeRangeMeta.shortLabel})
                  </h3>
                  <span className="text-[11px] text-[var(--grey-dark)] tabular-nums whitespace-nowrap">
                    {fitnessWindowStats.runsCount} {isDemo ? "demo" : "sessions"}
                  </span>
                </div>

                {/* Stacked Proportional Bar */}
                {fitnessWindowStats.runsCount > 0 && (
                  <div className="mt-3 h-3 w-full flex border border-[var(--black-ink)] overflow-hidden bg-[var(--white)]">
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

                {/* Band Counts Grid */}
                <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5">
                  {fitnessBandRows.map((b) => {
                    const pct =
                      fitnessWindowStats.runsCount > 0
                        ? Math.round((b.count / fitnessWindowStats.runsCount) * 100)
                        : 0;
                    return (
                      <div
                        key={b.key}
                        className="border border-[var(--black-ink)]/25 bg-[var(--white)] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-[var(--black-ink)]">
                          <span className="flex items-center gap-1.5">
                            <span
                              className="inline-block w-2 h-2 shrink-0"
                              style={{ backgroundColor: fitnessBandColor(b.key) }}
                              aria-hidden="true"
                            />
                            <span>{b.label}</span>
                          </span>
                          <span className="text-[10px] font-normal text-[var(--grey-mid)] tabular-nums">
                            {pct}%
                          </span>
                        </div>
                        <div className="mt-1 text-base font-bold text-[var(--black-ink)] tabular-nums">
                          {b.count}
                        </div>
                        <div className="text-[10px] text-[var(--grey-mid)]">{b.rangeText}</div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Most Fitness-Inducing Runs */}
              <div className="pt-4 lg:pt-0 lg:pl-6 border-t lg:border-t-0 lg:border-l border-dashed border-[var(--black-ink)]/25">
                <div className="flex items-baseline justify-between gap-2 border-b border-[var(--black-ink)]/25 pb-2 mb-2">
                  <h3 className="font-display text-sm font-extrabold text-[var(--black-ink)]">
                    Most fitness-inducing runs
                  </h3>
                  <span className="text-[11px] text-[var(--grey-dark)]">
                    {activeRangeMeta.longLabel}
                  </span>
                </div>
                {fitnessWindowStats.topFitnessSessions.length > 0 ? (
                  <div className="divide-y divide-[var(--black-ink)]/15">
                    {fitnessWindowStats.topFitnessSessions.map((s) => (
                      <div
                        key={s.id}
                        className="py-2 sm:py-1.5 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-3 text-xs tabular-nums"
                      >
                        <div className="flex items-baseline justify-between gap-2 sm:min-w-0 sm:flex-1">
                          <div className="min-w-0 truncate">
                            <span className="hidden sm:inline text-[var(--grey-mid)] mr-2">
                              {formatShortDate(s.dateIso, showYearInDates)}
                            </span>
                            <span className="font-bold text-[var(--black-ink)]">{s.name}</span>
                            <span className="hidden sm:inline text-[var(--grey-mid)] ml-2">
                              {s.distanceKm.toFixed(1)} km · {s.durationMin}m
                            </span>
                          </div>
                          <div className="sm:hidden shrink-0 whitespace-nowrap font-bold text-[var(--orange-safety)]">
                            {s.fitnessLoad} load
                          </div>
                        </div>
                        <div className="sm:hidden flex items-center justify-between text-[11px] text-[var(--grey-mid)]">
                          <span>
                            {formatShortDate(s.dateIso, showYearInDates)} · {s.distanceKm.toFixed(1)}{" "}
                            km · {s.durationMin}m
                          </span>
                          <span className="font-semibold text-[var(--grey-dark)]">
                            {fitnessBandLabel(s.stimulusBand)}
                          </span>
                        </div>
                        <div className="hidden sm:block shrink-0 whitespace-nowrap font-bold text-[var(--orange-safety)]">
                          {s.fitnessLoad}{" "}
                          <span className="text-[10px] font-normal text-[var(--grey-dark)]">
                            {fitnessBandLabel(s.stimulusBand)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-[var(--grey-mid)]">
                    No runs or rides recorded in this window.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
    </section>
  );
};
