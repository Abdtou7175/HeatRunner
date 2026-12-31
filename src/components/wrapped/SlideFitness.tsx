import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { FitnessHistoryPoint, WrappedInsightsData } from "../../utils/wrappedInsights";
import { WRAPPED_EASE } from "./WrappedUI";

interface SlideFitnessProps {
  data: WrappedInsightsData;
  paused?: boolean;
}

const FITNESS_SCALE_BG =
  "linear-gradient(90deg, #5d6068 0%, #83868e 35%, #b8b2a2 62%, #d9915d 84%, #dc5829 100%)";

const ACT_SWITCH_SEC = 4.9;
const TOTAL_TIMELINE_SEC = 9.4;

function formatShortDate(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  const d = new Date(`${iso}T12:00:00`);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatRunDelta(v: number): string {
  if (Math.abs(v) < 0.05) return "Steady";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
}

function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

function easeInOutCubic(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function easeOutBack(t: number): number {
  const c = clamp01(t);
  const c1 = 1.5;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
}

/**
 * Clean, frameless fitness line (no bar-chart clutter):
 * Zooms in on last 7 days -> surges on today's run -> zooms out smoothly to 30 days.
 */
const MinimalFitnessCurve: React.FC<{
  history: FitnessHistoryPoint[];
  ctlDelta: number;
  elapsed: number;
}> = ({ history, ctlDelta, elapsed }) => {
  const uid = useId().replace(/:/g, "");
  const clipId = `minFitClip_${uid}`;
  const areaId = `minFitArea_${uid}`;

  const bounds = useMemo(() => {
    const n = history.length;
    if (n < 2) return null;

    const zoomStartIdx = Math.max(0, n - 7);
    const tail7 = history.slice(zoomStartIdx);
    const allCtls = history.map((d) => d.ctl);
    const tailCtls = tail7.map((d) => d.ctl);

    const tMinRaw = Math.min(...tailCtls);
    const tMaxRaw = Math.max(...tailCtls);
    const tSpan = Math.max(0.6, tMaxRaw - tMinRaw);
    const yMin7 = Math.max(0, tMinRaw - tSpan * 0.4);
    const yMax7 = tMaxRaw + tSpan * 0.45;

    const fMinRaw = Math.min(...allCtls);
    const fMaxRaw = Math.max(...allCtls);
    const fSpan = Math.max(2.0, fMaxRaw - fMinRaw);
    const yMin30 = Math.max(0, fMinRaw - fSpan * 0.25);
    const yMax30 = fMaxRaw + fSpan * 0.25;

    return { n, zoomStartIdx, yMin7, yMax7, yMin30, yMax30 };
  }, [history]);

  if (!bounds) return null;

  const zoomOutT = easeInOutCubic((elapsed - 2.85) / 1.25);
  const W = 880;
  const H = 300;
  const padL = 20;
  const padR = 24;
  const padT = 26;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const baseY = padT + plotH;

  const startIdxF = lerp(bounds.zoomStartIdx, 0, zoomOutT);
  const endIdxF = bounds.n - 1;
  const spanIdx = Math.max(1, endIdxF - startIdxF);

  const yMin = lerp(bounds.yMin7, bounds.yMin30, zoomOutT);
  const yMax = lerp(bounds.yMax7, bounds.yMax30, zoomOutT);
  const ySpan = Math.max(0.35, yMax - yMin);

  const xOf = (i: number) => padL + ((i - startIdxF) / spanIdx) * plotW;
  const yOf = (v: number) => padT + (1 - (v - yMin) / ySpan) * plotH;

  const pts = history.map((d, i) => ({
    dateIso: d.dateIso,
    x: xOf(i),
    y: yOf(d.ctl),
  }));

  const prevPt = pts[pts.length - 2];
  const lastPt = pts[pts.length - 1];

  const buildT = easeOutCubic(elapsed / 1.05);
  const startDraw = bounds.zoomStartIdx;
  const endDraw = pts.length - 2;
  const drawHeadF = lerp(startDraw, endDraw, buildT);

  const visibleBase: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= endDraw; i++) {
    if (i <= Math.floor(drawHeadF)) visibleBase.push({ x: pts[i].x, y: pts[i].y });
  }
  if (Math.floor(drawHeadF) < endDraw) {
    const aIdx = Math.floor(drawHeadF);
    const frac = drawHeadF - aIdx;
    visibleBase.push({
      x: lerp(pts[aIdx].x, pts[aIdx + 1].x, frac),
      y: lerp(pts[aIdx].y, pts[aIdx + 1].y, frac),
    });
  }

  const basePathD = visibleBase
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const baseAreaD =
    visibleBase.length >= 2
      ? `${basePathD} L${visibleBase[visibleBase.length - 1].x.toFixed(1)},${baseY.toFixed(1)} L${visibleBase[0].x.toFixed(1)},${baseY.toFixed(1)} Z`
      : "";

  const surgeRaw = clamp01((elapsed - 1.25) / 0.65);
  const surgeT = easeOutCubic(surgeRaw);
  const surgeX = lerp(prevPt.x, lastPt.x, surgeT);
  const surgeY = lerp(prevPt.y, lastPt.y, surgeT);
  const surgeColor = ctlDelta >= -0.049 ? "#f8521e" : "#38bdf8";

  const burst = clamp01((elapsed - 1.8) / 0.9);
  const firstVisIdx = Math.max(0, Math.round(startIdxF));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full block">
      <defs>
        <clipPath id={clipId}>
          <rect x={padL - 4} y={0} width={plotW + 12} height={H} />
        </clipPath>
        <linearGradient id={areaId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#e4daad" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#e4daad" stopOpacity="0" />
        </linearGradient>
      </defs>

      <g clipPath={`url(#${clipId})`}>
        {baseAreaD && <path d={baseAreaD} fill={`url(#${areaId})`} />}
        {basePathD && (
          <path
            d={basePathD}
            fill="none"
            stroke="#e4daad"
            strokeWidth={3.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {surgeRaw > 0 && (
          <line
            x1={prevPt.x}
            y1={prevPt.y}
            x2={surgeX}
            y2={surgeY}
            stroke={surgeColor}
            strokeWidth={6}
            strokeLinecap="round"
          />
        )}

        {burst > 0 && burst < 1 && (
          <circle
            cx={lastPt.x}
            cy={lastPt.y}
            r={30}
            fill="none"
            stroke={surgeColor}
            strokeWidth={2.4}
            style={{
              transformBox: "fill-box",
              transformOrigin: "center",
              transform: `scale(${0.25 + burst * 1.25})`,
              opacity: (1 - burst) * 0.85,
            }}
          />
        )}

        {surgeRaw > 0 && (
          <circle
            cx={surgeX}
            cy={surgeY}
            r={7}
            fill={surgeColor}
            stroke="#ffffff"
            strokeWidth={2.5}
          />
        )}
      </g>

      <text x={padL} y={H - 6} className="fill-white/40 font-mono-tech text-[13px] font-semibold">
        {formatShortDate(pts[firstVisIdx].dateIso)}
      </text>
      <text
        x={W - padR}
        y={H - 6}
        textAnchor="end"
        className="fill-[#f8521e] font-mono-tech text-[13px] font-bold"
      >
        Today
      </text>
    </svg>
  );
};

export const SlideFitness: React.FC<SlideFitnessProps> = ({ data, paused = false }) => {
  const fit = data.fitness;
  const [elapsed, setElapsed] = useState(0);
  const elapsedRef = useRef(0);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    if (!fit) return;
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      elapsedRef.current = TOTAL_TIMELINE_SEC;
      setElapsed(TOTAL_TIMELINE_SEC);
      return;
    }

    elapsedRef.current = 0;
    setElapsed(0);
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      if (!pausedRef.current) {
        elapsedRef.current = Math.min(TOTAL_TIMELINE_SEC, elapsedRef.current + dt);
        setElapsed(elapsedRef.current);
      }
      if (elapsedRef.current < TOTAL_TIMELINE_SEC) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [fit]);

  if (!fit) {
    return (
      <div className="h-full w-full overflow-hidden px-6 sm:px-12 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2rem+env(safe-area-inset-bottom,0px))] flex items-center justify-center">
        <div className="max-w-xl text-center flex flex-col gap-3">
          <p className="font-mono-tech text-xs font-bold uppercase tracking-[0.14em] text-[#f8521e]">
            Fitness over time
          </p>
          <h2 className="font-display font-extrabold text-3xl sm:text-5xl leading-[0.98] text-white text-balance">
            Connect Strava to track how each run builds your fitness.
          </h2>
        </div>
      </div>
    );
  }

  const activeAct: 1 | 2 = elapsed < ACT_SWITCH_SEC ? 1 : 2;
  const act2T = Math.max(0, elapsed - ACT_SWITCH_SEC);
  const leverRaw = clamp01((act2T - 0.35) / 1.25);
  const leverT = leverRaw > 0 ? easeOutBack(leverRaw) : 0;
  const currentPct = Math.max(
    2,
    Math.min(98, fit.prevFitnessScalePct + (fit.fitnessScalePct - fit.prevFitnessScalePct) * leverT)
  );
  const prevPct = Math.max(2, Math.min(98, fit.prevFitnessScalePct));
  const animatedCtl = lerp(fit.prevCtl, fit.newCtl, clamp01(leverT));

  const act1Hero = fit.isNewPeak
    ? "New 30-day peak"
    : Math.abs(fit.ctlDelta) < 0.05
      ? "Fitness held steady"
      : `${formatRunDelta(fit.ctlDelta)} fitness`;

  return (
    <div className="h-full w-full overflow-hidden px-6 sm:px-12 lg:px-16 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2.2rem+env(safe-area-inset-bottom,0px))] flex items-center justify-center">
      <div className="w-full max-w-4xl mx-auto h-full flex flex-col justify-center min-h-0">
        <AnimatePresence mode="wait">
          {activeAct === 1 ? (
            <motion.div
              key="fit-curve"
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.38, ease: WRAPPED_EASE }}
              className="flex flex-col gap-5 sm:gap-7 h-full justify-center min-h-0"
            >
              <div className="shrink-0 flex flex-col gap-1.5">
                <p className="font-mono-tech text-xs font-bold uppercase tracking-[0.14em] text-[#f8521e]">
                  {elapsed < 3.1 ? "Last 7 days" : "30-day fitness"}
                  {fit.isDemo ? " · Demo" : ""}
                </p>
                <h2 className="font-display font-extrabold text-[clamp(2.4rem,7vw,4.75rem)] leading-[0.94] tracking-[-0.04em] text-white tabular-nums">
                  {act1Hero}
                </h2>
              </div>

              <div className="w-full h-[36vh] sm:h-[42vh] min-h-[180px] max-h-[340px]">
                <MinimalFitnessCurve
                  history={fit.history30d}
                  ctlDelta={fit.ctlDelta}
                  elapsed={elapsed}
                />
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="fit-verdict"
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.4, ease: WRAPPED_EASE }}
              className="flex flex-col items-center text-center gap-6 sm:gap-8 max-w-2xl mx-auto w-full"
            >
              <div className="flex flex-col gap-2">
                <p className="font-mono-tech text-xs font-bold uppercase tracking-[0.14em] text-[#f8521e]">
                  What today did
                </p>
                <h2 className="font-display font-extrabold text-[clamp(2.2rem,6.5vw,4.25rem)] leading-[0.96] tracking-[-0.04em] text-white text-balance">
                  {fit.takeawayTitle}
                </h2>
              </div>

              {/* ONE clean animated Fitness lever */}
              <div className="w-full max-w-xl flex flex-col gap-2.5">
                <div className="flex items-baseline justify-between font-mono-tech text-xs sm:text-sm font-bold tabular-nums">
                  <span className="text-white/55">{fit.fitnessPeakLabel}</span>
                  <span className="text-[#e4daad]">
                    {fit.prevCtl.toFixed(1)} → {animatedCtl.toFixed(1)}
                  </span>
                </div>

                <div className="relative h-4 w-full" aria-hidden="true">
                  <div
                    className="absolute top-0 -translate-x-1/2 will-change-transform"
                    style={{ left: `${currentPct}%` }}
                  >
                    <span className="block w-0 h-0 border-x-[7px] border-t-[9px] border-x-transparent border-t-[#f8521e]" />
                  </div>
                </div>

                <div className="relative h-3.5 w-full overflow-hidden" style={{ background: FITNESS_SCALE_BG }}>
                  <span
                    className="absolute top-0 bottom-0 right-0 bg-[#0b0d13]/58"
                    style={{ left: `${currentPct}%` }}
                    aria-hidden="true"
                  />
                  {leverRaw > 0.05 && Math.abs(currentPct - prevPct) > 0.5 && (
                    <span
                      className="absolute top-0 bottom-0 bg-white/40"
                      style={{
                        left: `${Math.min(currentPct, prevPct)}%`,
                        width: `${Math.abs(currentPct - prevPct)}%`,
                      }}
                      aria-hidden="true"
                    />
                  )}
                  <span
                    className="absolute top-0 bottom-0 w-[4px] -translate-x-1/2 bg-[#f8521e]"
                    style={{ left: `${currentPct}%` }}
                    aria-hidden="true"
                  />
                </div>

                <div className="flex justify-between font-mono-tech text-[11px] text-white/45">
                  <span>Building</span>
                  <span>Peak form</span>
                </div>
              </div>

              <p className="text-base sm:text-xl font-medium text-white/75 max-w-lg leading-relaxed text-balance">
                {fit.takeawayLine}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
