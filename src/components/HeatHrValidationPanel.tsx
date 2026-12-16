import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Info,
  TrendingDown,
  X,
} from "lucide-react";
import { useIsMobile } from "../hooks/useIsMobile";
import type {
  AcclimatizationDayPoint,
  DisciplineMode,
} from "../types/telemetry";
import {
  analyzeHeatHrCalibration,
  countHrSessionsBySport,
  formatSpeedLabel,
  type AcclimTier,
  type CalibratedHrSession,
} from "../utils/heatHrCalibration";

type LabRange = "730" | "365" | "180" | "90";
type LabView = "scatter" | "timeline";

const LAB_RANGES: Array<{ id: LabRange; label: string; days: number }> = [
  { id: "730", label: "2Y", days: 730 },
  { id: "365", label: "1Y", days: 365 },
  { id: "180", label: "6M", days: 180 },
  { id: "90", label: "90D", days: 90 },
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

function formatDateCompact(iso: string, includeYear: boolean): string {
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  const mon = MONTH_SHORT[Math.max(0, Math.min(11, m - 1))];
  return includeYear ? `${mon} ${d}, '${parts[0].slice(2)}` : `${mon} ${d}`;
}

function tierColor(tier: AcclimTier): string {
  switch (tier) {
    case "high":
      return "#2b16ba";
    case "mid":
      return "#8c8273";
    case "low":
      return "#f15007";
  }
}

function tierLabel(tier: AcclimTier): string {
  switch (tier) {
    case "high":
      return "Heat Adapted (65%+)";
    case "mid":
      return "Building (40-64%)";
    case "low":
      return "Unacclimated (<40%)";
  }
}

function formatSignedBpm(val: number): string {
  const rounded = Number(val.toFixed(1));
  if (rounded > 0) return `+${rounded.toFixed(1)} bpm`;
  return `${rounded.toFixed(1)} bpm`;
}

interface HeatHrValidationPanelProps {
  timeline: AcclimatizationDayPoint[];
  isDemo: boolean;
}

export const HeatHrValidationPanel: React.FC<HeatHrValidationPanelProps> = ({
  timeline,
  isDemo,
}) => {
  const isMobile = useIsMobile();
  const [expanded, setExpanded] = useState(false);
  const [range, setRange] = useState<LabRange>("730");
  const [view, setView] = useState<LabView>("scatter");
  const [showMethodInfo, setShowMethodInfo] = useState(false);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const methodInfoRef = useRef<HTMLDivElement | null>(null);

  const sportCounts = useMemo(() => countHrSessionsBySport(timeline), [timeline]);
  const [sport, setSport] = useState<DisciplineMode>(() =>
    sportCounts.cycling > sportCounts.running ? "cycling" : "running"
  );

  // Keep default sport aligned if Strava report arrives with mostly cycling or running
  useEffect(() => {
    if (sport === "running" && sportCounts.running < 5 && sportCounts.cycling >= 5) {
      setSport("cycling");
    } else if (sport === "cycling" && sportCounts.cycling < 5 && sportCounts.running >= 5) {
      setSport("running");
    }
  }, [sport, sportCounts]);

  useEffect(() => {
    if (!showMethodInfo) return;
    const onPointerDown = (e: MouseEvent) => {
      if (methodInfoRef.current && !methodInfoRef.current.contains(e.target as Node)) {
        setShowMethodInfo(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowMethodInfo(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showMethodInfo]);

  const activeRangeMeta = useMemo(
    () => LAB_RANGES.find((r) => r.id === range) ?? LAB_RANGES[0],
    [range]
  );

  const visibleTimeline = useMemo(() => {
    if (timeline.length === 0) return [];
    return timeline.slice(-Math.min(timeline.length, activeRangeMeta.days));
  }, [timeline, activeRangeMeta.days]);

  const analysis = useMemo(
    () => analyzeHeatHrCalibration(visibleTimeline, sport),
    [visibleTimeline, sport]
  );

  // Quick 2Y preview summary for the collapsed bar
  const previewAnalysis = useMemo(() => {
    if (range === "730") return analysis;
    return analyzeHeatHrCalibration(timeline, sport);
  }, [analysis, range, timeline, sport]);

  const selectedSession = useMemo(() => {
    if (!selectedSessionId) return null;
    return analysis.sessions.find((s) => s.id === selectedSessionId) ?? null;
  }, [analysis.sessions, selectedSessionId]);

  const showYearInDates = range === "730" || range === "365";

  // SVG dimensions: native 360px on mobile, crisp wide 1060px on desktop
  const W = isMobile ? 360 : 1060;
  const H = isMobile ? 240 : 250;
  const PAD_L = isMobile ? 42 : 52;
  const PAD_R = isMobile ? (view === "timeline" ? 32 : 14) : view === "timeline" ? 48 : 22;
  const PAD_T = isMobile ? 20 : 18;
  const PAD_B = isMobile ? 32 : 34;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  // SCATTER GEOMETRY: Perceived Heat (WBGT °C) vs Effort-Calibrated HR Rise (Δ bpm)
  const scatterGeom = useMemo(() => {
    if (!analysis.enoughData || analysis.sessions.length === 0) return null;

    const wbgts = analysis.sessions.map((s) => s.wbgtC);
    const rises = analysis.sessions.map((s) => s.calibratedHrRiseBpm);

    const minX = Math.max(4, Math.floor(Math.min(...wbgts, 12) / 2) * 2);
    const maxX = Math.min(36, Math.ceil(Math.max(...wbgts, analysis.refHotWbgtC + 1) / 2) * 2);

    const lineMaxAtRight = Math.max(
      analysis.unacclimatedSlopeBpmPerC * Math.max(0, maxX - analysis.wbgtThresholdC),
      analysis.adaptedSlopeBpmPerC * Math.max(0, maxX - analysis.wbgtThresholdC)
    );
    const rawMinY = Math.min(...rises, -6);
    const rawMaxY = Math.max(...rises, lineMaxAtRight + 3, 12);
    const minY = Math.max(-20, Math.floor((rawMinY - 2) / 5) * 5);
    const maxY = Math.min(35, Math.ceil((rawMaxY + 2) / 5) * 5);

    const xOf = (wbgt: number) =>
      PAD_L + ((Math.max(minX, Math.min(maxX, wbgt)) - minX) / Math.max(1, maxX - minX)) * plotW;
    const yOf = (bpm: number) =>
      PAD_T +
      plotH -
      ((Math.max(minY, Math.min(maxY, bpm)) - minY) / Math.max(1, maxY - minY)) * plotH;

    const dots = analysis.sessions.map((s) => ({
      session: s,
      cx: xOf(s.wbgtC),
      cy: yOf(s.calibratedHrRiseBpm),
      color: tierColor(s.tier),
    }));

    // Build piecewise trend lines (flat 0 bpm below 17.5°C, linear slope above 17.5°C)
    const threshX = Math.max(minX, Math.min(maxX, analysis.wbgtThresholdC));
    const endExcess = Math.max(0, maxX - analysis.wbgtThresholdC);
    const unaccEndY = analysis.unacclimatedSlopeBpmPerC * endExcess;
    const adaptEndY = analysis.adaptedSlopeBpmPerC * endExcess;

    const unaccPath = `M${xOf(minX).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(threshX).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(maxX).toFixed(1)},${yOf(unaccEndY).toFixed(1)}`;
    const adaptPath = `M${xOf(minX).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(threshX).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(maxX).toFixed(1)},${yOf(adaptEndY).toFixed(1)}`;

    // Shaded wedge between Unacclimated and Heat-Adapted curves (only when adapted is lower)
    const wedgePath =
      unaccEndY > adaptEndY + 0.5 && maxX > threshX
        ? `M${xOf(threshX).toFixed(1)},${yOf(0).toFixed(1)} L${xOf(maxX).toFixed(1)},${yOf(unaccEndY).toFixed(1)} L${xOf(maxX).toFixed(1)},${yOf(adaptEndY).toFixed(1)} Z`
        : "";

    const yTicks: number[] = [];
    const yStep = maxY - minY > 30 ? 10 : 5;
    for (let v = minY; v <= maxY; v += yStep) yTicks.push(v);

    const xTicks: number[] = [];
    const xStep = isMobile ? 6 : 4;
    for (let v = minX; v <= maxX; v += xStep) xTicks.push(v);
    if (xTicks[xTicks.length - 1] !== maxX && maxX - xTicks[xTicks.length - 1] >= 2) {
      xTicks.push(maxX);
    }

    const calloutWbgt = Math.min(maxX - 0.5, analysis.refHotWbgtC);
    const calloutExcess = Math.max(0, calloutWbgt - analysis.wbgtThresholdC);
    const calloutX = xOf(calloutWbgt);
    const calloutYUnacc = yOf(analysis.unacclimatedSlopeBpmPerC * calloutExcess);
    const calloutYAdapt = yOf(analysis.adaptedSlopeBpmPerC * calloutExcess);

    return {
      minX,
      maxX,
      minY,
      maxY,
      xOf,
      yOf,
      dots,
      unaccPath,
      adaptPath,
      wedgePath,
      yTicks,
      xTicks,
      threshScreenX: xOf(threshX),
      zeroScreenY: yOf(0),
      calloutX,
      calloutYUnacc,
      calloutYAdapt,
    };
  }, [analysis, PAD_L, PAD_T, plotW, plotH, isMobile]);

  // TIMELINE GEOMETRY: Acclimatization % (background) + Warm/Hot Calibrated HR Rise (Δ bpm) over time
  const timelineGeom = useMemo(() => {
    if (!analysis.enoughData || visibleTimeline.length < 2) return null;

    const warmSessions = analysis.sessions.filter((s) => s.wbgtC >= 19.5);
    const plotSessions = warmSessions.length >= 4 ? warmSessions : analysis.sessions;
    const n = visibleTimeline.length;

    const rises = plotSessions.map((s) => s.calibratedHrRiseBpm);
    const minY = Math.max(-15, Math.floor((Math.min(...rises, -5) - 2) / 5) * 5);
    const maxY = Math.min(35, Math.ceil((Math.max(...rises, 15) + 2) / 5) * 5);

    const xOfDay = (dayIdx: number) => PAD_L + (dayIdx / Math.max(1, n - 1)) * plotW;
    const yOfBpm = (bpm: number) =>
      PAD_T +
      plotH -
      ((Math.max(minY, Math.min(maxY, bpm)) - minY) / Math.max(1, maxY - minY)) * plotH;
    const yOfAcclim = (pct: number) => PAD_T + plotH - (pct / 100) * plotH;

    // Background acclimatization area path
    const acclimPts = visibleTimeline.map(
      (d, idx) => `${idx === 0 ? "M" : "L"}${xOfDay(idx).toFixed(1)},${yOfAcclim(d.acclimPct).toFixed(1)}`
    );
    const acclimPath = acclimPts.join(" ");
    const baseY = (PAD_T + plotH).toFixed(1);
    const acclimArea = `${acclimPath} L${xOfDay(n - 1).toFixed(1)},${baseY} L${xOfDay(0).toFixed(1)},${baseY} Z`;

    const dots = plotSessions.map((s) => ({
      session: s,
      cx: xOfDay(s.dayIndex),
      cy: yOfBpm(s.calibratedHrRiseBpm),
      color: tierColor(s.tier),
    }));

    // Rolling 5-run smoothed line for hot-run calibrated HR drift
    const sortedDots = dots.slice().sort((a, b) => a.session.dayIndex - b.session.dayIndex);
    const smoothPts: string[] = [];
    for (let i = 0; i < sortedDots.length; i++) {
      const start = Math.max(0, i - 2);
      const end = Math.min(sortedDots.length - 1, i + 2);
      let sum = 0;
      for (let j = start; j <= end; j++) sum += sortedDots[j].session.calibratedHrRiseBpm;
      const avg = sum / (end - start + 1);
      // Break path if gap between hot runs exceeds 45 days (winter break)
      const prevGap =
        i > 0 ? sortedDots[i].session.dayIndex - sortedDots[i - 1].session.dayIndex : 0;
      const cmd = i === 0 || prevGap > 45 ? "M" : "L";
      smoothPts.push(`${cmd}${sortedDots[i].cx.toFixed(1)},${yOfBpm(avg).toFixed(1)}`);
    }

    const yTicks: number[] = [];
    const yStep = maxY - minY > 30 ? 10 : 5;
    for (let v = minY; v <= maxY; v += yStep) yTicks.push(v);

    const xTicks: Array<{ x: number; label: string }> = [];
    const minGapPx = isMobile ? 70 : 88;
    let lastMonth = "";
    let lastYear = "";
    for (let i = 0; i < n; i++) {
      const iso = visibleTimeline[i].dateIso;
      const ym = iso.slice(0, 7);
      if (ym !== lastMonth) {
        lastMonth = ym;
        const x = xOfDay(i);
        if (i === 0 || x - (xTicks[xTicks.length - 1]?.x ?? -999) >= minGapPx) {
          const yr = iso.slice(2, 4);
          const mLabel = MONTH_SHORT[Math.max(0, Math.min(11, Number(ym.slice(5, 7)) - 1))];
          const includeYr = range === "730" || (range === "365" && (yr !== lastYear || i === 0));
          lastYear = yr;
          xTicks.push({ x, label: includeYr ? `${mLabel} '${yr}` : mLabel });
        }
      }
    }

    return {
      dots,
      acclimPath,
      acclimArea,
      smoothPath: smoothPts.join(" "),
      yTicks,
      xTicks,
      zeroScreenY: yOfBpm(0),
      showingOnlyWarm: warmSessions.length >= 4,
    };
  }, [analysis, visibleTimeline, PAD_L, PAD_T, plotW, plotH, isMobile, range]);

  const pickNearestDot = (clientX: number, clientY: number, svgEl: SVGSVGElement) => {
    const activeDots = view === "scatter" ? scatterGeom?.dots : timelineGeom?.dots;
    if (!activeDots || activeDots.length === 0) return;

    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * W;
    const svgY = ((clientY - rect.top) / rect.height) * H;

    let best: { session: CalibratedHrSession; dist2: number } | null = null;
    const maxRadius = isMobile ? 28 : 26;
    const maxDist2 = maxRadius * maxRadius;

    for (const d of activeDots) {
      const dx = d.cx - svgX;
      const dy = d.cy - svgY;
      const dist2 = dx * dx + dy * dy;
      if (dist2 < maxDist2 && (!best || dist2 < best.dist2)) {
        best = { session: d.session, dist2 };
      }
    }

    if (best) {
      setSelectedSessionId(best.session.id);
    }
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === "touch" && e.buttons === 0) return;
    pickNearestDot(e.clientX, e.clientY, e.currentTarget);
  };

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    pickNearestDot(e.clientX, e.clientY, e.currentTarget);
  };

  // Collapsed summary preview text
  const collapsedHint = previewAnalysis.enoughData
    ? previewAnalysis.hrSavedAtRefHeatBpm >= 0.8
      ? `-${previewAnalysis.hrSavedAtRefHeatBpm.toFixed(1)} bpm in ${previewAnalysis.refHotWbgtC}°C heat when adapted`
      : `${previewAnalysis.totalHrSessions} HR runs calibrated`
    : "Calibrate HR for pace, distance & effort";

  return (
    <div className="border border-[var(--black-ink)]/45 bg-[var(--white)]">
      {/* Subtle Collapsible Toggle Header (more hidden by default until opened) */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full min-h-[44px] px-3.5 sm:px-4 py-2.5 bg-[var(--grey-paper)]/45 hover:bg-[var(--cream-tab)]/70 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
      >
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
          <span className="inline-flex items-center gap-1.5 font-display text-xs sm:text-[13px] font-extrabold text-[var(--black-ink)] whitespace-nowrap">
            <Activity className="w-3.5 h-3.5 text-[var(--orange-safety)] shrink-0" strokeWidth={2.3} />
            <span>HR-in-Heat Calibration Lab</span>
          </span>
          <span className="text-[11px] text-[var(--grey-dark)] tabular-nums truncate">
            {collapsedHint}
          </span>
        </div>

        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--black-ink)] shrink-0 whitespace-nowrap">
          <span>{expanded ? "Hide" : "Inspect"}</span>
          {expanded ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </span>
      </button>

      {/* Expanded Calibration Lab */}
      {expanded && (
        <div className="border-t border-[var(--black-ink)] p-3.5 sm:p-5 space-y-4">
          {/* Top Controls: Title + Info + View Toggle + Range Selector */}
          <div className="flex flex-col gap-3 border-b border-[var(--black-ink)]/20 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative inline-flex items-center gap-2 min-w-0" ref={methodInfoRef}>
                <h3 className="font-display text-sm sm:text-base font-extrabold text-[var(--black-ink)]">
                  Does acclimatization actually lower your HR in heat?
                </h3>
                <button
                  type="button"
                  onClick={() => setShowMethodInfo((v) => !v)}
                  aria-label="How HR effort calibration works"
                  aria-expanded={showMethodInfo}
                  className={`inline-flex items-center justify-center w-6 h-6 sm:w-5 sm:h-5 border shrink-0 cursor-pointer transition-colors ${
                    showMethodInfo
                      ? "border-[var(--black-ink)] bg-[var(--black-ink)] text-[var(--white)]"
                      : "border-[var(--black-ink)]/45 bg-[var(--grey-paper)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                  }`}
                >
                  <Info className="w-3.5 h-3.5 sm:w-3 sm:h-3" strokeWidth={2.25} />
                </button>

                {showMethodInfo && (
                  <div
                    role="dialog"
                    aria-label="Calibration methodology"
                    className="absolute left-0 top-full mt-2 z-30 w-[min(20rem,calc(100vw-2.5rem))] sm:w-96 border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] p-3.5 shadow-[4px_4px_0_0_var(--black-ink)] text-xs leading-relaxed text-[var(--grey-dark)] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--black-ink)]/20 pb-1.5">
                      <span className="font-bold text-[var(--black-ink)]">
                        Effort-Calibrated HR Model
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowMethodInfo(false)}
                        aria-label="Close methodology info"
                        className="inline-flex items-center justify-center w-6 h-6 text-[var(--grey-dark)] hover:text-[var(--black-ink)] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <p>
                      A regularized multivariable regression isolates{" "}
                      <strong className="text-[var(--black-ink)]">
                        grade-adjusted pace, distance, and elevation gain
                      </strong>{" "}
                      for every HR session to compute your expected cool-weather heart rate.
                    </p>
                    <p>
                      The remaining <strong className="text-[var(--black-ink)]">Δ bpm</strong> is
                      tested against perceived heat (WBGT &gt; 17.5°C) interacted with your{" "}
                      <strong className="text-[var(--black-ink)]">pre-run acclimatization %</strong>{" "}
                      entering that day.
                    </p>
                  </div>
                )}
              </div>

              {isDemo && (
                <span className="text-[11px] font-bold text-[var(--orange-safety)] whitespace-nowrap">
                  Simulated demo HR data
                </span>
              )}
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {/* Chart View Switcher */}
                <div
                  className="inline-flex border border-[var(--black-ink)] bg-[var(--grey-paper)]/50"
                  role="group"
                  aria-label="Calibration chart view"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setView("scatter");
                      setSelectedSessionId(null);
                    }}
                    className={`px-2.5 py-1.5 sm:py-1 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                      view === "scatter"
                        ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                        : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                    }`}
                  >
                    Heat Curve
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setView("timeline");
                      setSelectedSessionId(null);
                    }}
                    className={`px-2.5 py-1.5 sm:py-1 text-[11px] sm:text-xs font-bold border-l border-[var(--black-ink)] cursor-pointer whitespace-nowrap transition-colors ${
                      view === "timeline"
                        ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                        : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                    }`}
                  >
                    Over Time
                  </button>
                </div>

                {/* Sport Switcher (only shown if both sports have >= 5 HR sessions) */}
                {sportCounts.running >= 5 && sportCounts.cycling >= 5 && (
                  <div
                    className="inline-flex border border-[var(--black-ink)] bg-[var(--white)]"
                    role="group"
                    aria-label="Sport filter"
                  >
                    {(["running", "cycling"] as const).map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => {
                          setSport(sp);
                          setSelectedSessionId(null);
                        }}
                        className={`px-2.5 py-1.5 sm:py-1 text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap ${
                          sp === "cycling" ? "border-l border-[var(--black-ink)]" : ""
                        } ${
                          sport === sp
                            ? "bg-[var(--black-ink)] text-[var(--white)]"
                            : "text-[var(--grey-dark)] hover:bg-[var(--cream-tab)]"
                        }`}
                      >
                        {sp === "running" ? "Run" : "Ride"}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Range Selector (2Y / 1Y / 6M / 90D) */}
              <div
                className="grid grid-cols-4 w-full sm:w-auto sm:inline-flex border border-[var(--black-ink)] bg-[var(--grey-paper)]/50"
                role="group"
                aria-label="Calibration timeframe"
              >
                {LAB_RANGES.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setRange(opt.id);
                      setSelectedSessionId(null);
                    }}
                    className={`py-2 sm:py-1 px-2.5 sm:px-3 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                      range === opt.id
                        ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                        : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {!analysis.enoughData ? (
            <div className="border border-[var(--black-ink)]/30 bg-[var(--grey-paper)]/45 p-4 text-xs text-[var(--grey-dark)] leading-relaxed">
              <strong className="block text-[var(--black-ink)] mb-1">
                {analysis.verdictHeadline}
              </strong>
              <p>{analysis.reason}</p>
            </div>
          ) : (
            <>
              {/* Verdict Banner + 3 Calibrated KPI Cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 sm:gap-3">
                {/* KPI 1: Unacclimated Heat Cost */}
                <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/40 p-3 flex flex-col justify-between gap-1.5 tabular-nums">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] font-bold text-[var(--orange-safety)]">
                      Unacclimated (&lt;40%)
                    </span>
                    <span className="text-[10px] text-[var(--grey-dark)]">
                      at {analysis.refHotWbgtC}°C WBGT
                    </span>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-xl sm:text-2xl font-bold text-[var(--black-ink)] leading-none">
                      {formatSignedBpm(analysis.unacclimatedHotRiseBpm)}
                    </span>
                    <span className="text-[11px] text-[var(--grey-dark)]">
                      {analysis.unacclimatedSlopeBpmPerC >= 0 ? "+" : ""}
                      {analysis.unacclimatedSlopeBpmPerC.toFixed(2)} bpm/°C
                    </span>
                  </div>
                </div>

                {/* KPI 2: Heat-Adapted Cost */}
                <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/40 p-3 flex flex-col justify-between gap-1.5 tabular-nums">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] font-bold text-[var(--cobalt)]">
                      Heat Adapted (85%)
                    </span>
                    <span className="text-[10px] text-[var(--grey-dark)]">
                      same pace &amp; dist
                    </span>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-xl sm:text-2xl font-bold text-[var(--black-ink)] leading-none">
                      {formatSignedBpm(analysis.adaptedHotRiseBpm)}
                    </span>
                    <span className="text-[11px] text-[var(--grey-dark)]">
                      {analysis.adaptedSlopeBpmPerC >= 0 ? "+" : ""}
                      {analysis.adaptedSlopeBpmPerC.toFixed(2)} bpm/°C
                    </span>
                  </div>
                </div>

                {/* KPI 3: Measured Protection */}
                <div
                  className={`border-[1.5px] border-[var(--black-ink)] p-3 flex flex-col justify-between gap-1.5 tabular-nums ${
                    analysis.verdict === "confirmed"
                      ? "bg-[var(--cream-tab)]"
                      : "bg-[var(--grey-paper)]/45"
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--black-ink)]">
                      <TrendingDown className="w-3.5 h-3.5 text-[var(--cobalt)]" strokeWidth={2.4} />
                      <span>Adaptation effect</span>
                    </span>
                    <span className="text-[10px] text-[var(--grey-dark)]">
                      n={analysis.totalHrSessions} · R²={analysis.r2.toFixed(2)}
                    </span>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span
                      className={`text-xl sm:text-2xl font-bold leading-none ${
                        analysis.hrSavedAtRefHeatBpm >= 0.8
                          ? "text-[var(--cobalt)]"
                          : "text-[var(--black-ink)]"
                      }`}
                    >
                      {analysis.hrSavedAtRefHeatBpm > 0
                        ? `-${analysis.hrSavedAtRefHeatBpm.toFixed(1)} bpm`
                        : `+${Math.abs(analysis.hrSavedAtRefHeatBpm).toFixed(1)} bpm`}
                    </span>
                    <span className="text-[11px] text-[var(--grey-dark)]">
                      {analysis.hrSavedAtRefHeatBpm >= 0.8 ? "lower HR in heat" : "no drop yet"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Plain-English Takeaway */}
              <p className="text-xs text-[var(--grey-dark)] leading-relaxed">
                <strong className="text-[var(--black-ink)]">{analysis.verdictHeadline}.</strong>{" "}
                {analysis.verdictSummary}
              </p>

              {/* Chart Container */}
              <div className="border border-[var(--black-ink)] bg-[var(--white)] p-3 sm:p-4">
                {/* Legend Row */}
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 pb-2.5 border-b border-[var(--black-ink)]/15 text-[11px]">
                  <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
                    <span className="inline-flex items-center gap-1.5 font-bold text-[var(--black-ink)]">
                      <span className="inline-block w-2.5 h-2.5 rounded-full bg-[#f15007]" />
                      <span>Unacclimated (&lt;40%)</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-[var(--grey-dark)]">
                      <span className="inline-block w-2.5 h-2.5 rounded-full bg-[#8c8273]" />
                      <span>Building (40-64%)</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-bold text-[var(--black-ink)]">
                      <span className="inline-block w-2.5 h-2.5 rounded-full bg-[#2b16ba]" />
                      <span>Heat Adapted (65%+)</span>
                    </span>
                  </div>

                  <span className="text-[10px] sm:text-[11px] text-[var(--grey-mid)]">
                    {view === "scatter"
                      ? "Lines: effort-adjusted HR trend vs. perceived heat"
                      : "Shaded curve: Heat Acclimatization % · Line: 5-run HR drift"}
                  </span>
                </div>

                {/* Live Session Inspector Strip */}
                <div className="mt-2.5 px-3 py-2 bg-[var(--grey-paper)]/50 border border-[var(--black-ink)]/20 text-[11px] sm:text-xs tabular-nums flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                  {selectedSession ? (
                    <>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
                        <strong className="text-[var(--black-ink)] truncate max-w-[180px] sm:max-w-[240px]">
                          {selectedSession.name}
                        </strong>
                        <span className="text-[var(--grey-dark)]">
                          {formatDateCompact(selectedSession.dateIso, showYearInDates)}
                        </span>
                        <span
                          className="font-bold"
                          style={{ color: tierColor(selectedSession.tier) }}
                        >
                          Acclim {selectedSession.acclimBeforePct}%
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[var(--grey-dark)]">
                        <span>
                          {selectedSession.distanceKm.toFixed(1)} km ·{" "}
                          {formatSpeedLabel(selectedSession.avgSpeedMs, selectedSession.sport)}
                        </span>
                        <span>
                          <strong className="text-[var(--black-ink)]">
                            {selectedSession.wbgtC.toFixed(1)}°C
                          </strong>{" "}
                          WBGT
                        </span>
                        <span>
                          HR <strong className="text-[var(--black-ink)]">{selectedSession.avgHr}</strong>{" "}
                          (cool exp {Math.round(selectedSession.expectedCoolHr)}) →{" "}
                          <strong
                            className={
                              selectedSession.calibratedHrRiseBpm > 4
                                ? "text-[var(--orange-safety)]"
                                : "text-[var(--cobalt)]"
                            }
                          >
                            {formatSignedBpm(selectedSession.calibratedHrRiseBpm)}
                          </strong>
                        </span>
                      </div>
                    </>
                  ) : (
                    <span className="text-[var(--grey-dark)]">
                      {isMobile
                        ? "Tap any dot to inspect that run's calibrated HR vs. cool baseline."
                        : "Hover or click any session dot to compare its actual HR against your cool-weather HR at the same pace and distance."}
                    </span>
                  )}
                </div>

                {/* SVG Plot */}
                <div className="mt-2 w-full overflow-hidden">
                  {view === "scatter" && scatterGeom && (
                    <svg
                      viewBox={`0 0 ${W} ${H}`}
                      className="w-full h-auto block select-none cursor-crosshair touch-pan-y"
                      onPointerDown={handleSvgPointerDown}
                      onPointerMove={handleSvgPointerMove}
                      onMouseLeave={() => {
                        if (!isMobile) setSelectedSessionId(null);
                      }}
                      role="img"
                      aria-label="Scatter plot comparing effort-calibrated heart rate rise against perceived heat WBGT for unacclimated vs heat-adapted sessions"
                    >
                      <defs>
                        <linearGradient id="hrProtectedWedge" x1="0" y1="0" x2="1" y2="0">
                          <stop offset="0%" stopColor="#2b16ba" stopOpacity="0.04" />
                          <stop offset="100%" stopColor="#2b16ba" stopOpacity="0.16" />
                        </linearGradient>
                      </defs>

                      {/* Y-axis Grid & Labels */}
                      {scatterGeom.yTicks.map((val) => {
                        const y = scatterGeom.yOf(val);
                        const isZero = val === 0;
                        return (
                          <g key={val}>
                            <line
                              x1={PAD_L}
                              x2={W - PAD_R}
                              y1={y}
                              y2={y}
                              stroke="#040301"
                              strokeOpacity={isZero ? 0.5 : 0.12}
                              strokeWidth={isZero ? 1.2 : 1}
                              strokeDasharray={isZero ? undefined : "3 3"}
                            />
                            <text
                              x={PAD_L - 6}
                              y={y + 3.5}
                              textAnchor="end"
                              fontSize="10"
                              fill="#252525"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {val > 0 ? `+${val}` : val}
                            </text>
                          </g>
                        );
                      })}

                      {/* Cool / Heat Threshold Line at 17.5°C WBGT */}
                      <line
                        x1={scatterGeom.threshScreenX}
                        x2={scatterGeom.threshScreenX}
                        y1={PAD_T}
                        y2={PAD_T + plotH}
                        stroke="#040301"
                        strokeOpacity="0.22"
                        strokeDasharray="4 4"
                      />
                      <text
                        x={scatterGeom.threshScreenX + 4}
                        y={PAD_T + 10}
                        fontSize="9.5"
                        fill="#6b6c6e"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        17.5°C heat onset
                      </text>

                      {/* Shaded HR-Protected Gap Between Unacclimated & Adapted Slopes */}
                      {scatterGeom.wedgePath && (
                        <path d={scatterGeom.wedgePath} fill="url(#hrProtectedWedge)" />
                      )}

                      {/* Session Dots (render mid first, then low & high on top for clarity) */}
                      {scatterGeom.dots
                        .slice()
                        .sort((a, b) => {
                          const order = { mid: 0, low: 1, high: 2 };
                          return order[a.session.tier] - order[b.session.tier];
                        })
                        .map((d) => {
                          const isSelected = selectedSessionId === d.session.id;
                          return (
                            <circle
                              key={d.session.id}
                              cx={d.cx}
                              cy={d.cy}
                              r={isSelected ? (isMobile ? 6.2 : 6) : isMobile ? 3.6 : 4}
                              fill={d.color}
                              fillOpacity={isSelected ? 1 : d.session.tier === "mid" ? 0.42 : 0.72}
                              stroke={isSelected ? "#040301" : "#ffffff"}
                              strokeWidth={isSelected ? 2 : 0.8}
                            />
                          );
                        })}

                      {/* Unacclimated Trend Line (Dashed Orange) */}
                      <path
                        d={scatterGeom.unaccPath}
                        fill="none"
                        stroke="#f15007"
                        strokeWidth={isMobile ? "2.4" : "2.6"}
                        strokeDasharray="6 4"
                        strokeLinecap="round"
                      />

                      {/* Heat-Adapted Trend Line (Solid Cobalt) */}
                      <path
                        d={scatterGeom.adaptPath}
                        fill="none"
                        stroke="#2b16ba"
                        strokeWidth={isMobile ? "2.5" : "2.8"}
                        strokeLinecap="round"
                      />

                      {/* Direct Gap Callout Bracket at Reference Hot Temp */}
                      {analysis.hrSavedAtRefHeatBpm >= 1.5 &&
                        Math.abs(scatterGeom.calloutYAdapt - scatterGeom.calloutYUnacc) >= 14 && (
                          <g pointerEvents="none">
                            <line
                              x1={scatterGeom.calloutX}
                              x2={scatterGeom.calloutX}
                              y1={scatterGeom.calloutYUnacc}
                              y2={scatterGeom.calloutYAdapt}
                              stroke="#040301"
                              strokeWidth="1.5"
                            />
                            <circle
                              cx={scatterGeom.calloutX}
                              cy={scatterGeom.calloutYUnacc}
                              r="3"
                              fill="#f15007"
                            />
                            <circle
                              cx={scatterGeom.calloutX}
                              cy={scatterGeom.calloutYAdapt}
                              r="3"
                              fill="#2b16ba"
                            />
                            <rect
                              x={
                                scatterGeom.calloutX > W - PAD_R - 72
                                  ? scatterGeom.calloutX - 72
                                  : scatterGeom.calloutX + 6
                              }
                              y={(scatterGeom.calloutYUnacc + scatterGeom.calloutYAdapt) / 2 - 9}
                              width="66"
                              height="18"
                              fill="#040301"
                            />
                            <text
                              x={
                                scatterGeom.calloutX > W - PAD_R - 72
                                  ? scatterGeom.calloutX - 39
                                  : scatterGeom.calloutX + 39
                              }
                              y={(scatterGeom.calloutYUnacc + scatterGeom.calloutYAdapt) / 2 + 3.5}
                              textAnchor="middle"
                              fontSize="10"
                              fontWeight="700"
                              fill="#e4daad"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              -{analysis.hrSavedAtRefHeatBpm.toFixed(1)} bpm
                            </text>
                          </g>
                        )}

                      {/* X-Axis Ticks & Label */}
                      {scatterGeom.xTicks.map((val, idx, arr) => {
                        const x = scatterGeom.xOf(val);
                        const anchor =
                          idx === 0 ? "start" : idx === arr.length - 1 ? "end" : "middle";
                        return (
                          <g key={val}>
                            <line
                              x1={x}
                              x2={x}
                              y1={PAD_T + plotH}
                              y2={PAD_T + plotH + 4}
                              stroke="#040301"
                              strokeOpacity="0.4"
                            />
                            <text
                              x={x}
                              y={H - 12}
                              textAnchor={anchor}
                              fontSize="10"
                              fill="#252525"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {val}°C
                            </text>
                          </g>
                        );
                      })}

                      {/* Axis Captions */}
                      <text
                        x={PAD_L}
                        y={PAD_T - 5}
                        fontSize="9.5"
                        fill="#555555"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        Calibrated HR rise (Δ bpm)
                      </text>
                      <text
                        x={W - PAD_R}
                        y={H - 1}
                        textAnchor="end"
                        fontSize="9.5"
                        fill="#555555"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        Perceived Heat (WBGT °C)
                      </text>
                    </svg>
                  )}

                  {view === "timeline" && timelineGeom && (
                    <svg
                      viewBox={`0 0 ${W} ${H}`}
                      className="w-full h-auto block select-none cursor-crosshair touch-pan-y"
                      onPointerDown={handleSvgPointerDown}
                      onPointerMove={handleSvgPointerMove}
                      onMouseLeave={() => {
                        if (!isMobile) setSelectedSessionId(null);
                      }}
                      role="img"
                      aria-label="Timeline comparing heat acclimatization percentage with effort-calibrated heart rate rise on warm runs"
                    >
                      <defs>
                        <linearGradient id="labAcclimBg" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#e4daad" stopOpacity="0.65" />
                          <stop offset="100%" stopColor="#e4daad" stopOpacity="0.08" />
                        </linearGradient>
                      </defs>

                      {/* Background Acclimatization Area */}
                      <path d={timelineGeom.acclimArea} fill="url(#labAcclimBg)" />
                      <path
                        d={timelineGeom.acclimPath}
                        fill="none"
                        stroke="#c7b87d"
                        strokeWidth="1.4"
                      />

                      {/* Y-axis Grid & Left BPM Labels */}
                      {timelineGeom.yTicks.map((val) => {
                        const y =
                          PAD_T +
                          plotH -
                          ((val - timelineGeom.yTicks[0]) /
                            Math.max(
                              1,
                              timelineGeom.yTicks[timelineGeom.yTicks.length - 1] -
                                timelineGeom.yTicks[0]
                            )) *
                            plotH;
                        const isZero = val === 0;
                        return (
                          <g key={val}>
                            <line
                              x1={PAD_L}
                              x2={W - PAD_R}
                              y1={y}
                              y2={y}
                              stroke="#040301"
                              strokeOpacity={isZero ? 0.48 : 0.12}
                              strokeWidth={isZero ? 1.15 : 1}
                              strokeDasharray={isZero ? undefined : "3 3"}
                            />
                            <text
                              x={PAD_L - 6}
                              y={y + 3.5}
                              textAnchor="end"
                              fontSize="10"
                              fill="#252525"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {val > 0 ? `+${val}` : val}
                            </text>
                          </g>
                        );
                      })}

                      {/* Right Axis Acclim % Markers */}
                      {[0, 50, 100].map((pct) => {
                        const y = PAD_T + plotH - (pct / 100) * plotH;
                        return (
                          <text
                            key={pct}
                            x={W - PAD_R + 5}
                            y={y + 3.5}
                            textAnchor="start"
                            fontSize="9.5"
                            fill="#8a7c45"
                            fontFamily="JetBrains Mono, monospace"
                          >
                            {pct}%
                          </text>
                        );
                      })}

                      {/* Rolling 5-run Smoothed Hot-Run HR Rise Trend */}
                      {timelineGeom.smoothPath && (
                        <path
                          d={timelineGeom.smoothPath}
                          fill="none"
                          stroke="#040301"
                          strokeWidth="1.9"
                          strokeLinejoin="round"
                          strokeOpacity="0.8"
                        />
                      )}

                      {/* Hot/Warm Session Dots */}
                      {timelineGeom.dots.map((d) => {
                        const isSelected = selectedSessionId === d.session.id;
                        return (
                          <circle
                            key={d.session.id}
                            cx={d.cx}
                            cy={d.cy}
                            r={isSelected ? 6 : isMobile ? 3.8 : 4.2}
                            fill={d.color}
                            fillOpacity={isSelected ? 1 : 0.85}
                            stroke={isSelected ? "#040301" : "#ffffff"}
                            strokeWidth={isSelected ? 2 : 0.9}
                          />
                        );
                      })}

                      {/* X-Axis Dates */}
                      {timelineGeom.xTicks.map((t, idx, arr) => {
                        const anchor =
                          idx === 0
                            ? "start"
                            : idx === arr.length - 1 && W - PAD_R - t.x < 30
                              ? "end"
                              : "middle";
                        return (
                          <g key={`${t.label}-${idx}`}>
                            <line
                              x1={t.x}
                              x2={t.x}
                              y1={PAD_T + plotH}
                              y2={PAD_T + plotH + 4}
                              stroke="#040301"
                              strokeOpacity="0.4"
                            />
                            <text
                              x={t.x}
                              y={H - 10}
                              textAnchor={anchor}
                              fontSize="10"
                              fill="#252525"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {t.label}
                            </text>
                          </g>
                        );
                      })}

                      <text
                        x={PAD_L}
                        y={PAD_T - 5}
                        fontSize="9.5"
                        fill="#555555"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {timelineGeom.showingOnlyWarm
                          ? "Warm/hot run Δ bpm (>19.5°C)"
                          : "Calibrated Δ bpm"}
                      </text>
                      <text
                        x={W - PAD_R}
                        y={PAD_T - 5}
                        textAnchor="end"
                        fontSize="9.5"
                        fill="#8a7c45"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        Acclim %
                      </text>
                    </svg>
                  )}
                </div>
              </div>

              {/* Bottom Proof Row: Empirical Hot-Run Averages + Closest Real Matched Pair */}
              {(analysis.lowAcclimHotMeanRiseBpm !== null &&
                analysis.highAcclimHotMeanRiseBpm !== null) ||
              analysis.matchedPair ? (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-stretch">
                  {/* Empirical Group Averages on Hot Runs (>= 21°C WBGT) */}
                  {analysis.lowAcclimHotMeanRiseBpm !== null &&
                    analysis.highAcclimHotMeanRiseBpm !== null && (
                      <div className="lg:col-span-5 border border-[var(--black-ink)]/35 bg-[var(--grey-paper)]/35 p-3.5 flex flex-col justify-between gap-3">
                        <div className="flex items-baseline justify-between gap-2 border-b border-[var(--black-ink)]/20 pb-2">
                          <h4 className="font-display text-xs sm:text-sm font-extrabold text-[var(--black-ink)]">
                            Hot runs grouped (&ge;21°C WBGT)
                          </h4>
                          <span className="text-[10px] text-[var(--grey-dark)] tabular-nums">
                            Empirical avg
                          </span>
                        </div>

                        <div className="space-y-3 text-xs tabular-nums">
                          {[
                            {
                              label: tierLabel("low"),
                              val: analysis.lowAcclimHotMeanRiseBpm,
                              count: analysis.lowAcclimHotCount,
                              color: "#f15007",
                            },
                            {
                              label: tierLabel("high"),
                              val: analysis.highAcclimHotMeanRiseBpm,
                              count: analysis.highAcclimHotCount,
                              color: "#2b16ba",
                            },
                          ].map((row) => {
                            const maxAbs = Math.max(
                              12,
                              Math.abs(analysis.lowAcclimHotMeanRiseBpm ?? 0),
                              Math.abs(analysis.highAcclimHotMeanRiseBpm ?? 0)
                            );
                            const barPct = Math.max(
                              6,
                              Math.min(100, (Math.max(0, row.val) / maxAbs) * 100)
                            );
                            return (
                              <div key={row.label} className="space-y-1">
                                <div className="flex items-baseline justify-between gap-2">
                                  <span className="font-bold text-[var(--black-ink)]">
                                    {row.label}{" "}
                                    <span className="font-normal text-[var(--grey-mid)]">
                                      ({row.count})
                                    </span>
                                  </span>
                                  <strong style={{ color: row.color }}>
                                    {formatSignedBpm(row.val)}
                                  </strong>
                                </div>
                                <div className="h-2.5 w-full border border-[var(--black-ink)]/30 bg-[var(--white)] overflow-hidden">
                                  <div
                                    className="h-full"
                                    style={{ width: `${barPct}%`, backgroundColor: row.color }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        <div className="text-[11px] text-[var(--grey-dark)] pt-1 border-t border-[var(--black-ink)]/15 tabular-nums">
                          Observed gap across hot sessions:{" "}
                          <strong className="text-[var(--black-ink)]">
                            {formatSignedBpm(
                              analysis.highAcclimHotMeanRiseBpm - analysis.lowAcclimHotMeanRiseBpm
                            )}
                          </strong>
                        </div>
                      </div>
                    )}

                  {/* Closest Real Matched Pair */}
                  {analysis.matchedPair && (
                    <div
                      className={`${
                        analysis.lowAcclimHotMeanRiseBpm !== null &&
                        analysis.highAcclimHotMeanRiseBpm !== null
                          ? "lg:col-span-7"
                          : "lg:col-span-12"
                      } border border-[var(--black-ink)]/35 bg-[var(--grey-paper)]/35 p-3.5 flex flex-col justify-between gap-3`}
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--black-ink)]/20 pb-2">
                        <h4 className="font-display text-xs sm:text-sm font-extrabold text-[var(--black-ink)]">
                          Closest matched hot runs (same pace &amp; heat)
                        </h4>
                        <span
                          className={`text-[11px] font-bold tabular-nums ${
                            analysis.matchedPair.hrDiffBpm <= -2
                              ? "text-[var(--cobalt)]"
                              : "text-[var(--black-ink)]"
                          }`}
                        >
                          {analysis.matchedPair.hrDiffBpm > 0
                            ? `+${analysis.matchedPair.hrDiffBpm}`
                            : analysis.matchedPair.hrDiffBpm}{" "}
                          bpm actual
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs tabular-nums">
                        {[
                          {
                            tag: "Unacclimated",
                            accent: "#f15007",
                            s: analysis.matchedPair.unacclimated,
                          },
                          {
                            tag: "Heat Adapted",
                            accent: "#2b16ba",
                            s: analysis.matchedPair.adapted,
                          },
                        ].map(({ tag, accent, s }) => (
                          <div
                            key={s.id}
                            className="border border-[var(--black-ink)]/30 bg-[var(--white)] p-2.5 flex flex-col gap-1"
                          >
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="text-[11px] font-bold" style={{ color: accent }}>
                                {tag} · {s.acclimBeforePct}%
                              </span>
                              <span className="text-[10px] text-[var(--grey-mid)]">
                                {formatDateCompact(s.dateIso, true)}
                              </span>
                            </div>
                            <div className="font-bold text-[var(--black-ink)] truncate">
                              {s.name}
                            </div>
                            <div className="flex items-baseline justify-between gap-2 pt-1 border-t border-[var(--black-ink)]/15">
                              <span className="text-[11px] text-[var(--grey-dark)]">
                                {formatSpeedLabel(s.avgSpeedMs, s.sport)} ·{" "}
                                {s.distanceKm.toFixed(1)} km · {s.wbgtC.toFixed(1)}°C
                              </span>
                              <strong className="text-sm text-[var(--black-ink)] whitespace-nowrap">
                                {s.avgHr} bpm
                              </strong>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </>
          )}
        </div>
      )}
    </div>
  );
};
