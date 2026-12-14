import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Link2, Loader2, RefreshCw } from "lucide-react";
import type {
  AcclimatizationActivityPoint,
  AcclimatizationApiResponse,
  AcclimatizationDayPoint,
  AcclimatizationSyncProgress,
  HeatAcclimatizationReport,
  HeatStressBand,
} from "../types/telemetry";
import { getTodayLocalIso } from "../utils/timezone";

interface HeatAcclimatizationSectionProps {
  stravaStatusChecked: boolean;
  stravaConnected: boolean;
  stravaConnecting: boolean;
  onConnectStrava: () => void;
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

export const HeatAcclimatizationSection: React.FC<HeatAcclimatizationSectionProps> = ({
  stravaStatusChecked,
  stravaConnected,
  stravaConnecting,
  onConnectStrava,
}) => {
  const [report, setReport] = useState<HeatAcclimatizationReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncProgress, setSyncProgress] = useState<AcclimatizationSyncProgress | null>(null);
  const [stabilizing, setStabilizing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [range, setRange] = useState<RangeWindow>("180");
  const [showAcclim, setShowAcclim] = useState(true);
  const [showPlasma, setShowPlasma] = useState(true);
  const [showSessions, setShowSessions] = useState(true);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const pollSeqRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);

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

  // SVG chart geometry
  const W = 960;
  const H = 264;
  const PAD_L = 44;
  const PAD_R = 16;
  const PAD_T = 18;
  const PAD_B = 30;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const barWidth = useMemo(() => {
    if (range === "30") return 8;
    if (range === "90") return 5;
    if (range === "180") return 3.5;
    if (range === "365") return 2.2;
    return 1.6;
  }, [range]);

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

    // X-axis ticks scaled cleanly for 30D, 90D, 6M, 1Y, and 2Y
    const xTicks: Array<{ x: number; label: string }> = [];
    if (range === "30") {
      for (let i = 0; i < n; i += 5) {
        xTicks.push({ x: xOf(i), label: formatShortDate(visibleDays[i].dateIso) });
      }
      if (n - 1 - Math.floor((n - 1) / 5) * 5 >= 3) {
        xTicks.push({ x: xOf(n - 1), label: formatShortDate(visibleDays[n - 1].dateIso) });
      }
    } else {
      const minGapPx = range === "730" ? 86 : range === "365" ? 68 : 64;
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
  }, [visibleDays, plotW, plotH, range]);

  const handlePointerMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (visibleDays.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const frac = Math.max(0, Math.min(1, (relX - PAD_L) / plotW));
    const idx = Math.round(frac * (visibleDays.length - 1));
    setHoverIdx(idx);
  };

  const hoverCoords = useMemo(() => {
    const n = visibleDays.length;
    if (hoverIdx === null || n < 2 || hoverIdx < 0 || hoverIdx >= n) return null;
    const d = visibleDays[hoverIdx];
    const x = PAD_L + (hoverIdx / (n - 1)) * plotW;
    const yA = PAD_T + plotH - (d.acclimPct / 100) * plotH;
    const yP = PAD_T + plotH - (d.plasmaPct / 100) * plotH;
    return { x, yA, yP };
  }, [hoverIdx, visibleDays, plotW, plotH]);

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
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-6 py-7 sm:px-8 sm:py-8 font-mono-tech"
      aria-label="Heat acclimatization tracker"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-[var(--black-ink)] pb-3.5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="font-display text-lg font-extrabold tracking-tight text-[var(--black-ink)]">
            Heat acclimatization
          </h2>
          <span className="text-xs text-[var(--grey-dark)] tabular-nums">
            {isBusy ? (
              <>Waiting for full activity history to finish logging...</>
            ) : report?.source === "strava" ? (
              <>
                {activeRangeMeta.shortLabel} view · {report.athleteName ?? "Strava"} ·{" "}
                {windowStats.weatherMatchedSessions} outdoor sessions
              </>
            ) : (
              <>Demo data preview ({activeRangeMeta.shortLabel} view)</>
            )}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {stravaConnected && (
            <button
              type="button"
              onClick={() => startSync(true)}
              disabled={isBusy}
              className="inline-flex items-center gap-2 border border-[var(--black-ink)] bg-[var(--grey-paper)] hover:bg-[var(--cream-tab)] px-3 py-1.5 text-xs font-bold text-[var(--black-ink)] disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? "animate-spin" : ""}`} />
              <span>{isBusy ? "Syncing Strava log..." : "Refresh Strava log"}</span>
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
          className="mt-5 border-[2px] border-[var(--black-ink)] bg-[var(--black-ink)] text-[var(--white)] px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 text-[var(--orange-vivid)] shrink-0 mt-0.5"
              strokeWidth={2.25}
            />
            <div>
              <div className="font-display text-sm sm:text-[15px] font-extrabold tracking-tight text-[var(--orange-vivid)]">
                Demo data only. You need to connect Strava to get real data.
              </div>
              <p className="mt-1 text-xs text-[var(--grey-paper)]/85 leading-relaxed">
                The numbers and timeline below are simulated demo runs showing how heat
                acclimatization and blood plasma respond across seasons. Connect your Strava
                account to calculate your actual history up to 2 years back.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onConnectStrava}
            disabled={stravaConnecting}
            className="inline-flex items-center justify-center gap-2 border-[1.5px] border-[var(--orange-vivid)] bg-[var(--orange-safety)] hover:bg-[var(--white)] hover:text-[var(--black-ink)] hover:border-[var(--white)] px-4 py-2.5 text-xs font-bold text-[var(--black-ink)] disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Link2 className="w-4 h-4 shrink-0" />
            <span>{stravaConnecting ? "Connecting Strava..." : "Connect Strava"}</span>
          </button>
        </div>
      )}

      {!isBusy && !error && report && report.source === "strava" && report.totals.weatherMatchedSessions === 0 && (
        <div className="mt-5 border border-[var(--black-ink)] bg-[var(--grey-paper)]/45 px-5 py-8 text-center">
          <p className="text-sm font-bold text-[var(--black-ink)]">
            No outdoor GPS runs or rides found in the last 2 years.
          </p>
          <p className="mt-1.5 text-xs text-[var(--grey-dark)]">
            Once outdoor GPS activities appear on your Strava account, HeatRunner will track your
            heat exposure and acclimatization automatically.
          </p>
        </div>
      )}

      {!isBusy && !error && report && (report.source === "sample" || report.totals.weatherMatchedSessions > 0) && (
        <div className="mt-5 space-y-5">
          {/* 4-Column KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {/* KPI 1: Current Acclimatization */}
            <div className="border-[1.5px] border-[var(--black-ink)] bg-[var(--cream-tab)] p-4 flex flex-col justify-between gap-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-bold text-[var(--black-ink)]">
                  {isDemo ? "Demo acclimatization" : "Acclimatization"}
                </span>
                <span className={`text-xs font-bold ${statusToneClass(report.current.status)}`}>
                  {report.current.status}
                </span>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                  {report.current.acclimPct}%
                </span>
                <span className="text-xs text-[var(--grey-dark)] tabular-nums">
                  {report.current.delta7dPct > 0
                    ? `+${report.current.delta7dPct}% vs 7d`
                    : report.current.delta7dPct < 0
                      ? `${report.current.delta7dPct}% vs 7d`
                      : "Steady vs 7d"}
                </span>
              </div>
              <div className="pt-2.5 border-t border-dashed border-[var(--black-ink)]/25 text-[11px] text-[var(--grey-dark)] tabular-nums">
                Est. HR offset in heat: -{report.current.estHrBenefitBpm} bpm
              </div>
            </div>

            {/* KPI 2: Estimated Plasma Volume Expansion */}
            <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/45 p-4 flex flex-col justify-between gap-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-[var(--grey-dark)]">Est. blood plasma</span>
                <span className="text-[11px] font-bold text-[var(--cobalt)] tabular-nums">
                  {report.current.plasmaPct}% adapted
                </span>
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-3xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                  +{report.current.plasmaExpansionPct.toFixed(1)}%
                </span>
                <span className="text-xs text-[var(--grey-mid)]">volume</span>
              </div>
              <div className="pt-2.5 border-t border-dashed border-[var(--black-ink)]/25 text-[11px] text-[var(--grey-dark)]">
                Peaks in 5–7 heat days, fades in 1–2 wks
              </div>
            </div>

            {/* KPI 3: Heat Sessions Count (Window-scoped) */}
            <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/45 p-4 flex flex-col justify-between gap-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-[var(--grey-dark)]">
                  Heat sessions ({activeRangeMeta.shortLabel})
                </span>
                <span className="text-[11px] text-[var(--grey-dark)] tabular-nums">
                  {windowStats.heatSessionSharePct}% of runs
                </span>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                  {windowStats.heatSessionsCount}
                </span>
                <span className="text-xs text-[var(--grey-mid)] tabular-nums">
                  / {windowStats.weatherMatchedSessions} logged
                </span>
              </div>
              <div className="pt-2.5 border-t border-dashed border-[var(--black-ink)]/25 text-[11px] text-[var(--grey-dark)] tabular-nums">
                {windowStats.totalHeatHours.toFixed(1)} hrs in ≥ 19.5°C WBGT
              </div>
            </div>

            {/* KPI 4: Window Peak & Hottest */}
            <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/45 p-4 flex flex-col justify-between gap-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-[var(--grey-dark)]">
                  Peak ({activeRangeMeta.shortLabel})
                </span>
                <span className="text-[11px] text-[var(--grey-dark)] tabular-nums">
                  {formatShortDate(windowStats.peakAcclimDateIso, showYearInDates)}
                </span>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-bold text-[var(--black-ink)] tabular-nums leading-none">
                  {windowStats.peakAcclimPct}%
                </span>
                <span className="text-xs text-[var(--grey-mid)]">max score</span>
              </div>
              <div className="pt-2.5 border-t border-dashed border-[var(--black-ink)]/25 text-[11px] text-[var(--grey-dark)] tabular-nums">
                {windowStats.hottestWbgtC !== null
                  ? `Hottest: ${windowStats.hottestWbgtC.toFixed(1)}°C WBGT (${formatShortDate(
                      windowStats.hottestDateIso,
                      showYearInDates
                    )})`
                  : "No heat sessions in window"}
              </div>
            </div>
          </div>

          {/* Interactive Timeline Chart Frame */}
          <div className="border border-[var(--black-ink)] bg-[var(--white)] p-4 sm:p-5">
            {/* Chart Toolbar: Series Toggles + Range Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--black-ink)]/20">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAcclim((v) => !v)}
                  className={`inline-flex items-center gap-2 border border-[var(--black-ink)] px-2.5 py-1 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                    showAcclim
                      ? "bg-[var(--black-ink)] text-[var(--white)]"
                      : "bg-[var(--white)] text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                  }`}
                >
                  <span
                    className="inline-block w-3 h-[3px] bg-[var(--orange-vivid)]"
                    aria-hidden="true"
                  />
                  <span>Acclimatization %</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowPlasma((v) => !v)}
                  className={`inline-flex items-center gap-2 border border-[var(--black-ink)] px-2.5 py-1 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                    showPlasma
                      ? "bg-[var(--black-ink)] text-[var(--white)]"
                      : "bg-[var(--white)] text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                  }`}
                >
                  <span
                    className="inline-block w-3 h-0 border-t-2 border-dashed border-[#6b7cff]"
                    aria-hidden="true"
                  />
                  <span>Blood plasma</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowSessions((v) => !v)}
                  className={`inline-flex items-center gap-2 border border-[var(--black-ink)] px-2.5 py-1 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                    showSessions
                      ? "bg-[var(--black-ink)] text-[var(--white)]"
                      : "bg-[var(--white)] text-[var(--grey-mid)] hover:text-[var(--black-ink)]"
                  }`}
                >
                  <span
                    className="inline-block w-2 h-2.5 bg-[var(--orange-safety)]"
                    aria-hidden="true"
                  />
                  <span>Heat sessions</span>
                </button>
              </div>

              <div className="flex items-center gap-3">
                {isDemo && (
                  <span className="text-[11px] font-bold text-[var(--orange-safety)] whitespace-nowrap">
                    Simulated demo data
                  </span>
                )}
                <div
                  className="inline-flex border border-[var(--black-ink)] bg-[var(--grey-paper)]/50"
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
                      className={`px-2.5 sm:px-3 py-1 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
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

            {/* Live Crosshair Readout Bar */}
            {activeDay && (
              <div className="mt-3 px-3 py-2 bg-[var(--grey-paper)]/50 border border-[var(--black-ink)]/20 flex flex-wrap items-center justify-between gap-x-5 gap-y-1 text-xs tabular-nums">
                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
                  <strong className="text-[var(--black-ink)]">
                    {formatFullDate(activeDay.dateIso)}
                  </strong>
                  <span className="text-[var(--orange-safety)] font-bold">
                    Acclim {activeDay.acclimPct}%
                  </span>
                  <span className="text-[var(--cobalt)] font-bold">
                    Plasma +{activeDay.plasmaExpansionPct.toFixed(1)}% ({activeDay.plasmaPct}%)
                  </span>
                  <span className="text-[var(--grey-dark)]">
                    Sweat/Core {activeDay.thermoPct}%
                  </span>
                </div>

                <div className="text-[11px] text-[var(--grey-dark)] truncate max-w-full">
                  {activeDay.activities.length > 0 ? (
                    (() => {
                      const top = activeDay.activities
                        .slice()
                        .sort((a, b) => b.wbgtC - a.wbgtC)[0];
                      return (
                        <span>
                          <strong className="text-[var(--black-ink)]">{top.name}</strong> ·{" "}
                          {top.distanceKm.toFixed(1)} km · {top.durationMin} min ·{" "}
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
                      No heat stimulus · Cool/rest day {activeDay.coolStreakDays}
                      {activeDay.coolStreakDays <= 2 ? " (retention buffer)" : " (gradual decay)"}
                    </span>
                  ) : (
                    <span>Baseline day</span>
                  )}
                </div>
              </div>
            )}

            {/* SVG Timeline Canvas */}
            <div className="mt-3 w-full overflow-hidden">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                className="w-full h-auto block select-none cursor-crosshair"
                onMouseMove={handlePointerMove}
                onMouseLeave={() => setHoverIdx(null)}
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
                  y={PAD_T + 13}
                  textAnchor="end"
                  fontSize="10"
                  fill="#6a6c6f"
                  fontFamily="JetBrains Mono, monospace"
                >
                  Heat adapted zone (80–100%)
                </text>

                {/* Horizontal Gridlines & Y-Axis Labels */}
                {[0, 25, 50, 75, 100].map((pct) => {
                  const y = PAD_T + plotH - (pct / 100) * plotH;
                  return (
                    <g key={pct}>
                      <line
                        x1={PAD_L}
                        x2={W - PAD_R}
                        y1={y}
                        y2={y}
                        stroke="#040301"
                        strokeOpacity={pct === 0 ? 0.5 : 0.12}
                        strokeWidth={pct === 0 ? 1.2 : 1}
                        strokeDasharray={pct === 0 ? undefined : "3 3"}
                      />
                      <text
                        x={PAD_L - 8}
                        y={y + 3.5}
                        textAnchor="end"
                        fontSize="10"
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
                      fillOpacity={hoverIdx === bar.idx ? 0.95 : 0.42}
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
                      strokeWidth={range === "730" ? "2" : "2.5"}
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
                    strokeWidth={range === "730" ? "1.35" : "1.75"}
                    strokeDasharray="5 4"
                    strokeLinejoin="round"
                  />
                )}

                {/* X-Axis Labels */}
                {chartGeometry.xTicks.map((t, idx) => (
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
                      y={H - 8}
                      textAnchor={idx === 0 ? "start" : "middle"}
                      fontSize="10.5"
                      fill="#252525"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {t.label}
                    </text>
                  </g>
                ))}

                {/* Interactive Crosshair Probe */}
                {hoverCoords && (
                  <g pointerEvents="none">
                    <line
                      x1={hoverCoords.x}
                      x2={hoverCoords.x}
                      y1={PAD_T}
                      y2={PAD_T + plotH}
                      stroke="#040301"
                      strokeWidth="1"
                      strokeDasharray="2 2"
                    />
                    {showAcclim && (
                      <circle
                        cx={hoverCoords.x}
                        cy={hoverCoords.yA}
                        r="4.5"
                        fill="#f15007"
                        stroke="#040301"
                        strokeWidth="1.5"
                      />
                    )}
                    {showPlasma && (
                      <circle
                        cx={hoverCoords.x}
                        cy={hoverCoords.yP}
                        r="3.5"
                        fill="#2b16ba"
                        stroke="#f5f5f3"
                        strokeWidth="1.5"
                      />
                    )}
                  </g>
                )}
              </svg>
            </div>
          </div>

          {/* Bottom 2-Column Split: Heat Exposure Distribution + Physiology Kinetics Reference */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
            {/* Left: Thermal Stress Distribution & Notable Heat Sessions */}
            <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/40 p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-baseline justify-between gap-2 border-b border-[var(--black-ink)]/25 pb-2.5">
                  <h3 className="font-display text-sm font-extrabold text-[var(--black-ink)]">
                    Thermal exposure breakdown ({activeRangeMeta.shortLabel})
                  </h3>
                  <span className="text-[11px] text-[var(--grey-dark)] tabular-nums">
                    {totalMatched} {isDemo ? "demo sessions" : "sessions matched"}
                  </span>
                </div>

                {/* Stacked Proportional Bar */}
                {totalMatched > 0 && (
                  <div className="mt-3.5 h-3 w-full flex border border-[var(--black-ink)] overflow-hidden bg-[var(--white)]">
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
                <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {bandRows.map((b) => {
                    const pct = totalMatched > 0 ? Math.round((b.count / totalMatched) * 100) : 0;
                    return (
                      <div
                        key={b.key}
                        className="border border-[var(--black-ink)]/25 bg-[var(--white)] p-2.5"
                      >
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--black-ink)]">
                          <span
                            className="inline-block w-2 h-2 shrink-0"
                            style={{ backgroundColor: bandColor(b.key) }}
                            aria-hidden="true"
                          />
                          <span>{b.label}</span>
                        </div>
                        <div className="mt-1 text-base font-bold text-[var(--black-ink)] tabular-nums">
                          {b.count}{" "}
                          <span className="text-[11px] font-normal text-[var(--grey-mid)]">
                            ({pct}%)
                          </span>
                        </div>
                        <div className="text-[10px] text-[var(--grey-mid)]">{b.rangeText}</div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Highest Thermal Stress Sessions */}
              <div className="pt-3 border-t border-dashed border-[var(--black-ink)]/25">
                <div className="text-[11px] font-bold text-[var(--grey-dark)] mb-2">
                  Toughest heat sessions ({activeRangeMeta.longLabel} window)
                </div>
                {windowStats.notableHeatSessions.length > 0 ? (
                  <div className="divide-y divide-[var(--black-ink)]/15">
                    {windowStats.notableHeatSessions.map((s) => (
                      <div
                        key={s.id}
                        className="py-1.5 flex items-baseline justify-between gap-3 text-xs tabular-nums"
                      >
                        <div className="min-w-0 truncate">
                          <span className="text-[var(--grey-mid)] mr-2">
                            {formatShortDate(s.dateIso, showYearInDates)}
                          </span>
                          <span className="font-bold text-[var(--black-ink)]">{s.name}</span>
                          <span className="text-[var(--grey-mid)] ml-2">
                            {s.distanceKm.toFixed(1)} km · {s.durationMin}m
                          </span>
                        </div>
                        <div className="shrink-0 whitespace-nowrap font-bold text-[var(--orange-safety)]">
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

            {/* Right: Sports Science Physiology & Kinetics Model */}
            <div className="border border-[var(--black-ink)] bg-[var(--white)] p-5 flex flex-col justify-between gap-3">
              <div className="flex items-baseline justify-between gap-2 border-b border-[var(--black-ink)]/25 pb-2.5">
                <h3 className="font-display text-sm font-extrabold text-[var(--black-ink)]">
                  Physiology &amp; decay model
                </h3>
                <span className="text-[11px] text-[var(--grey-mid)]">
                  Relative 0–100% scale
                </span>
              </div>

              <div className="divide-y divide-[var(--black-ink)]/15 text-xs leading-relaxed text-[var(--grey-dark)]">
                <div className="py-2.5">
                  <div className="font-bold text-[var(--black-ink)]">
                    Blood plasma volume (3–6 days)
                  </div>
                  <p className="mt-0.5">
                    Plasma volume is the fastest adaptation, expanding by roughly{" "}
                    <strong className="text-[var(--black-ink)]">5% to 10%</strong> within 3 to 6
                    heat sessions (Périard et al. 2015, Garrett et al. 2009). It also drops fastest
                    once cool weather returns, receding significantly over 1 to 2 weeks.
                  </p>
                </div>

                <div className="py-2.5">
                  <div className="font-bold text-[var(--black-ink)]">
                    Heart rate &amp; sweating adaptation (7–14 days)
                  </div>
                  <p className="mt-0.5">
                    Exercising heart rate drops{" "}
                    <strong className="text-[var(--black-ink)]">10 to 20 bpm</strong> over days 4
                    to 7, while earlier sweat onset, higher sweat output, and lower core
                    temperature stabilize around days 10 to 14 (Pandolf 1998, Périard et al. 2021).
                  </p>
                </div>

                <div className="py-2.5">
                  <div className="font-bold text-[var(--black-ink)]">
                    Cool-weather decay (~2.5% per day)
                  </div>
                  <p className="mt-0.5">
                    Adaptations hold steady for about 2 to 3 cool days, then decline roughly{" "}
                    <strong className="text-[var(--black-ink)]">2.3% to 2.6% per day</strong>{" "}
                    (about 1 day lost per 2 cool days, returning near baseline in 3 to 5 weeks,
                    Daanen et al. 2018). Roughly 2 to 3 heat runs per week preserves adaptation.
                  </p>
                </div>

                <div className="pt-2.5">
                  <div className="font-bold text-[var(--black-ink)]">
                    How your score is calculated
                  </div>
                  <p className="mt-0.5">
                    Every outdoor Strava session above{" "}
                    <strong className="text-[var(--black-ink)]">18°C WBGT or 22°C air</strong>{" "}
                    adds a duration- and intensity-weighted thermal impulse into a two-compartment
                    curve (45% fast plasma volume, 55% slower sweat and core adaptation).
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
