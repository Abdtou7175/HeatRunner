import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import type { HeatAcclimatizationReport } from "../../types/telemetry";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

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

function smoothVals(vals: number[], passes = 2): number[] {
  let cur = vals.slice();
  for (let p = 0; p < passes; p++) {
    const next = cur.slice();
    for (let i = 1; i < cur.length - 1; i++) {
      next[i] = 0.25 * cur[i - 1] + 0.5 * cur[i] + 0.25 * cur[i + 1];
    }
    cur = next;
  }
  return cur;
}

function useSelfDraw(key: unknown, durationSec = 1.45): number {
  const [drawT, setDrawT] = useState(0);
  const rafRef = useRef(0);

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      setDrawT(1);
      return;
    }

    setDrawT(0);
    let elapsed = 0;
    let lastTs = performance.now();

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      elapsed = Math.min(durationSec, elapsed + dt);
      setDrawT(easeOutCubic(elapsed / durationSec));
      if (elapsed < durationSec) {
        rafRef.current = window.requestAnimationFrame(tick);
      }
    };
    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, [key, durationSec]);

  return drawT;
}

function formatMonthDay(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  const d = new Date(`${iso}T12:00:00`);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function easeInOutCubic(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

/* FITNESS: Deep Ink #0a0b0e. Act 1 builds 6-month curve, Act 2 smoothly zooms into recent days & pauses, Act 3 launches today's impact. */
export const SlideFitness: React.FC<{
  data: WrappedInsightsData;
  acclimReport: HeatAcclimatizationReport | null;
}> = ({ data, acclimReport }) => {
  const fit = data.fitness;
  const uid = useId().replace(/:/g, "");
  const [elapsedSec, setElapsedSec] = useState(0);
  const rafRef = useRef(0);

  // Use single-source-of-truth 6-month (180-day) fitness timeline ending on the run's exact date
  const series = useMemo(() => {
    if (!fit) return null;

    let raw: Array<{ dateIso: string; ctl: number }> = [];
    if (fit.history180d && fit.history180d.length >= 3) {
      raw = fit.history180d;
    } else if (fit.history30d.length >= 2) {
      raw = fit.history30d.map((d) => ({
        dateIso: d.dateIso,
        ctl: d.ctl,
      }));
    }

    if (raw.length < 3) return null;

    const n = raw.length;
    const zoomWindowDays = Math.min(9, n - 1);
    const zoomStartIdx = Math.max(0, n - 1 - zoomWindowDays);

    // Full 6M Y-range
    const allVals = raw.map((d) => d.ctl);
    const fullMin = Math.min(...allVals);
    const fullMax = Math.max(...allVals);
    const fullSpan = Math.max(2.0, fullMax - fullMin);
    const fullYMin = fullMin - fullSpan * 0.16;
    const fullYMax = fullMax + fullSpan * 0.18;

    // Tight zoomed-in Y-range around recent window so today's surge hits hard
    const zoomVals = raw.slice(zoomStartIdx).map((d) => d.ctl);
    const zMin = Math.min(...zoomVals);
    const zMax = Math.max(...zoomVals);
    const zSpan = Math.max(0.85, zMax - zMin);
    const zoomYMin = zMin - zSpan * 0.24;
    const zoomYMax = zMax + zSpan * 0.26;

    return {
      raw,
      n,
      zoomStartIdx,
      fullYMin,
      fullYMax,
      zoomYMin,
      zoomYMax,
      spanTag: n >= 120 ? "6M" : `${n}D`,
    };
  }, [fit]);

  // 4.4s 3-act choreography:
  // 0.00 -> 1.45s: Build full 6M fitness curve up to yesterday
  // 1.45 -> 2.55s: Smoothly zoom camera from 6M into last ~10 days
  // 2.55 -> 2.95s: Crisp dramatic pause on yesterday's point
  // 2.95 -> 4.10s: Big explosive orange surge for today's run impact
  const TOTAL_ANIM_SEC = 4.2;

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      setElapsedSec(TOTAL_ANIM_SEC);
      return;
    }

    setElapsedSec(0);
    let acc = 0;
    let lastTs = performance.now();

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      acc = Math.min(TOTAL_ANIM_SEC, acc + dt);
      setElapsedSec(acc);
      if (acc < TOTAL_ANIM_SEC) {
        rafRef.current = window.requestAnimationFrame(tick);
      }
    };
    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, [fit]);

  if (!fit || !series) return null;

  const buildT = easeOutCubic(clamp01(elapsedSec / 1.45));
  const zoomT = easeInOutCubic(clamp01((elapsedSec - 1.45) / 1.1));
  const impactT = easeOutCubic(clamp01((elapsedSec - 2.95) / 0.95));

  const W = 840;
  const H = 270;
  const padLeft = 52;
  const padRight = 20;
  const padTop = 34;
  const padBottom = 24;
  const plotW = W - padLeft - padRight;
  const plotH = H - padTop - padBottom;
  const baseY = H - 6;

  // Interpolate visible X window [curStartIdx .. n-1] and Y scale [curYMin .. curYMax]
  const curStartIdx = lerp(0, series.zoomStartIdx, zoomT);
  const curYMin = lerp(series.fullYMin, series.zoomYMin, zoomT);
  const curYMax = lerp(series.fullYMax, series.zoomYMax, zoomT);
  const curYSpan = Math.max(0.5, curYMax - curYMin);

  // Reserve a wider final runway as we zoom in so today's jump reads big and bold
  const lastIdx = series.n - 1;
  const prevIdx = series.n - 2;
  const priorSpanFrac = lerp(0.96, 0.82, zoomT);

  const xOfIndex = (idx: number): number => {
    if (idx >= lastIdx) return padLeft + plotW;
    const denom = Math.max(1, prevIdx - curStartIdx);
    const frac = (idx - curStartIdx) / denom;
    return padLeft + frac * (plotW * priorSpanFrac);
  };
  const yOfVal = (v: number): number => padTop + (1 - (v - curYMin) / curYSpan) * plotH;

  // Live-interpolating Y-axis ticks that tighten smoothly as the camera zooms in
  const useDecimalTicks = curYSpan < 5;
  const yTicks = [
    curYMax - curYSpan * 0.12,
    (curYMin + curYMax) * 0.5,
    curYMin + curYSpan * 0.12,
  ].map((val) => ({
    label: useDecimalTicks ? val.toFixed(1) : Math.round(val).toString(),
    y: yOfVal(val),
  }));

  // Build visible prior curve up to yesterday (controlled by buildT during Act 1)
  const visiblePriorMaxIdx = lerp(0, prevIdx, buildT);
  const wholePrior = Math.floor(visiblePriorMaxIdx);
  const firstVisIdx = Math.max(0, Math.floor(curStartIdx));

  const priorPts: Array<{ x: number; y: number }> = [];
  for (let i = firstVisIdx; i <= Math.min(prevIdx, wholePrior); i++) {
    priorPts.push({ x: xOfIndex(i), y: yOfVal(series.raw[i].ctl) });
  }
  let liveCtl = series.raw[Math.min(prevIdx, wholePrior)]?.ctl ?? fit.prevCtl;
  if (wholePrior < prevIdx && wholePrior >= firstVisIdx) {
    const f = visiblePriorMaxIdx - wholePrior;
    const nextIdx = wholePrior + 1;
    const ctlInterp = lerp(series.raw[wholePrior].ctl, series.raw[nextIdx].ctl, f);
    liveCtl = ctlInterp;
    priorPts.push({
      x: lerp(xOfIndex(wholePrior), xOfIndex(nextIdx), f),
      y: yOfVal(ctlInterp),
    });
  } else if (buildT >= 0.999) {
    liveCtl = series.raw[prevIdx].ctl;
  }

  const priorD = priorPts
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const priorAreaD =
    priorPts.length >= 2
      ? `${priorD} L${priorPts[priorPts.length - 1].x.toFixed(1)},${baseY} L${priorPts[0].x.toFixed(1)},${baseY} Z`
      : "";

  const prevPt = { x: xOfIndex(prevIdx), y: yOfVal(series.raw[prevIdx].ctl) };
  const todayPt = { x: xOfIndex(lastIdx), y: yOfVal(series.raw[lastIdx].ctl) };

  // Today's impact segment (Act 3)
  let jumpD = "";
  let jumpAreaD = "";
  let tip = priorPts[priorPts.length - 1] ?? prevPt;
  if (impactT > 0.005) {
    const jx = lerp(prevPt.x, todayPt.x, impactT);
    const jy = lerp(prevPt.y, todayPt.y, impactT);
    jumpD = `M${prevPt.x.toFixed(1)},${prevPt.y.toFixed(1)} L${jx.toFixed(1)},${jy.toFixed(1)}`;
    jumpAreaD = `${jumpD} L${jx.toFixed(1)},${baseY} L${prevPt.x.toFixed(1)},${baseY} Z`;
    tip = { x: jx, y: jy };
    liveCtl = lerp(series.raw[prevIdx].ctl, series.raw[lastIdx].ctl, impactT);
  }

  const isUp = fit.ctlDelta >= 0.05;
  const roundedStartIdx = Math.round(curStartIdx);
  const midIdx = Math.round((roundedStartIdx + lastIdx) / 2);
  const startDateLabel = formatMonthDay(series.raw[roundedStartIdx]?.dateIso ?? "");
  const midDateLabel = formatMonthDay(series.raw[midIdx]?.dateIso ?? "");
  const isPausedBeat = elapsedSec >= 2.52 && elapsedSec < 2.95;

  const signedDeltaLabel =
    Math.abs(fit.ctlDelta) < 0.05
      ? "Steady"
      : `${fit.ctlDelta > 0 ? "+" : ""}${fit.ctlDelta.toFixed(1)} pts`;

  const tipPctX = (tip.x / W) * 100;
  const tipPctY = (tip.y / H) * 100;
  const prevPctX = (prevPt.x / W) * 100;
  const prevPctY = (prevPt.y / H) * 100;

  return (
    <div className="relative h-full w-full overflow-hidden px-7 sm:px-14 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2.6rem+env(safe-area-inset-bottom,0px))] flex flex-col justify-center">
      <div className="max-w-4xl mx-auto w-full flex flex-col gap-6 sm:gap-9">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-end justify-between gap-4 flex-wrap">
            <div className="flex flex-col gap-1">
              <motion.p
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: WRAPPED_EASE }}
                className="font-mono-tech text-xs sm:text-sm font-bold uppercase tracking-[0.14em] text-[#f15007] tabular-nums"
              >
                {zoomT < 0.5 ? series.spanTag : "Last 10 days"}
              </motion.p>
              <motion.h2
                initial={{ opacity: 0, y: 20, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
                className="font-display font-extrabold text-[clamp(3.2rem,12vw,6.2rem)] leading-[0.88] tracking-[-0.045em] text-[#f4efe2]"
              >
                Fitness
              </motion.h2>
            </div>

            {/* Live numeric fitness score & unit readout synced with the curve tip */}
            <div className="flex flex-col items-end text-right shrink-0">
              <div className="flex items-baseline gap-1.5">
                <span className="font-display font-extrabold text-3xl sm:text-5xl leading-none tracking-[-0.04em] text-[#f4efe2] tabular-nums">
                  {liveCtl.toFixed(1)}
                </span>
                <span className="font-mono-tech text-[11px] sm:text-xs font-bold uppercase tracking-[0.1em] text-[#f4efe2]/45">
                  pts
                </span>
              </div>
              <span
                className={`mt-1 font-mono-tech text-xs font-bold tabular-nums transition-opacity duration-300 ${
                  impactT >= 0.7 ? "opacity-100" : "opacity-0"
                } ${isUp ? "text-[#f15007]" : "text-[#f4efe2]/60"}`}
              >
                {signedDeltaLabel}
              </span>
            </div>
          </div>
        </div>

        <div className="w-full flex flex-col gap-2.5">
          <div className="relative w-full h-[38vh] sm:h-[44vh] min-h-[215px] max-h-[350px] border-b border-white/12 overflow-hidden">
            {/* Subtle top-left Y-axis unit tag */}
            <span className="absolute left-0 top-0 font-mono-tech text-[9px] sm:text-[10px] font-bold uppercase tracking-[0.12em] text-[#f4efe2]/30 pointer-events-none">
              PTS
            </span>

            <svg
              viewBox={`0 0 ${W} ${H}`}
              preserveAspectRatio="none"
              className="w-full h-full block"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id={`fitPrior_${uid}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f4efe2" stopOpacity="0.12" />
                  <stop offset="100%" stopColor="#f4efe2" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`fitJump_${uid}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f15007" stopOpacity="0.45" />
                  <stop offset="100%" stopColor="#f15007" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {/* Subtle architectural horizontal scale gridlines synced to live Y ticks */}
              {yTicks.map((tk, idx) => (
                <line
                  key={idx}
                  x1={padLeft}
                  x2={W - padRight}
                  y1={tk.y}
                  y2={tk.y}
                  stroke="rgba(244,239,226,0.08)"
                  strokeWidth="1"
                  strokeDasharray={idx === 1 ? "4 6" : undefined}
                  vectorEffect="non-scaling-stroke"
                />
              ))}

              {/* Horizontal reference line anchored at yesterday as zoom finishes */}
              {zoomT > 0.35 && (
                <line
                  x1={padLeft}
                  x2={W - padRight}
                  y1={prevPt.y}
                  y2={prevPt.y}
                  stroke={`rgba(244,239,226,${(0.22 * zoomT).toFixed(2)})`}
                  strokeWidth="1.5"
                  strokeDasharray="5 6"
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {/* Prior fitness curve */}
              {priorAreaD && <path d={priorAreaD} fill={`url(#fitPrior_${uid})`} />}
              {priorD && (
                <path
                  d={priorD}
                  fill="none"
                  stroke="rgba(244,239,226,0.48)"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {/* Today's dramatic impact surge */}
              {jumpAreaD && <path d={jumpAreaD} fill={`url(#fitJump_${uid})`} />}
              {jumpD && (
                <>
                  <path
                    d={jumpD}
                    fill="none"
                    stroke="rgba(241,80,7,0.34)"
                    strokeWidth="15"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                  <path
                    d={jumpD}
                    fill="none"
                    stroke="#f15007"
                    strokeWidth="5.5"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </>
              )}

              {/* Vertical lift guide from yesterday up to today */}
              {impactT > 0.65 && isUp && (
                <line
                  x1={todayPt.x}
                  x2={todayPt.x}
                  y1={prevPt.y}
                  y2={todayPt.y}
                  stroke="#f15007"
                  strokeWidth="2"
                  strokeDasharray="3 4"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>

            {/* Crisp left Y-axis score labels that smoothly tighten during the zoom */}
            {yTicks.map((tk, idx) => (
              <span
                key={idx}
                className="absolute left-0 -translate-y-1/2 font-mono-tech text-[10px] sm:text-[11px] font-bold text-[#f4efe2]/38 tabular-nums pointer-events-none"
                style={{ top: `${(tk.y / H) * 100}%` }}
              >
                {tk.label}
              </span>
            ))}

            {/* Yesterday pause node */}
            {buildT >= 0.98 && (
              <>
                {isPausedBeat && (
                  <motion.span
                    className="absolute w-5 h-5 rounded-full border-2 border-[#f4efe2]/80 -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                    style={{ left: `${prevPctX}%`, top: `${prevPctY}%` }}
                    initial={{ scale: 0.7, opacity: 0.9 }}
                    animate={{ scale: 2.2, opacity: 0 }}
                    transition={{ duration: 0.42, ease: "easeOut" }}
                  />
                )}
                <span
                  className="absolute w-2.5 h-2.5 rounded-full bg-[#f4efe2]/70 border border-[#0a0b0e] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ left: `${prevPctX}%`, top: `${prevPctY}%` }}
                />
              </>
            )}

            {/* Active tip + explosive pulse ring on Today's impact */}
            {impactT >= 0.85 && (
              <>
                <motion.span
                  className="absolute w-6 h-6 rounded-full border-2 border-[#f15007] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ left: `${tipPctX}%`, top: `${tipPctY}%` }}
                  animate={{ scale: [1, 2.7], opacity: [0.85, 0] }}
                  transition={{ duration: 1.35, repeat: Infinity, ease: "easeOut" }}
                />
                <motion.span
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3, ease: WRAPPED_EASE }}
                  className="absolute -translate-x-full -translate-y-full font-mono-tech text-[11px] font-extrabold uppercase tracking-[0.08em] text-[#f15007] whitespace-nowrap pointer-events-none tabular-nums"
                  style={{
                    left: `${Math.min(97, tipPctX - 1.5)}%`,
                    top: `${Math.max(12, tipPctY - 5)}%`,
                  }}
                >
                  {fit.endDateLabel} · {fit.newCtl.toFixed(1)}
                </motion.span>
              </>
            )}

            <span
              className={`absolute rounded-full -translate-x-1/2 -translate-y-1/2 pointer-events-none ${
                impactT > 0.01
                  ? "w-4 h-4 bg-[#f15007] border-[2.5px] border-[#f4efe2]"
                  : "w-2.5 h-2.5 bg-[#f4efe2]/80"
              }`}
              style={{ left: `${tipPctX}%`, top: `${tipPctY}%` }}
            />
          </div>

          <div className="flex items-center justify-between pl-12 pr-1 font-mono-tech text-xs font-semibold tabular-nums">
            <span className="text-[#f4efe2]/45">{startDateLabel}</span>
            <span className="text-[#f4efe2]/30">{midDateLabel}</span>
            <span className="text-[#f15007] font-bold">{fit.endDateLabel}</span>
          </div>
        </div>
      </div>
    </div>
  );
};

function formatMonthShort(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  const d = new Date(`${iso}T12:00:00`);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/* VO2 MAX — Clean Editorial Poster (#f7f5f0): zero clutter text, grounded architectural graph */
export const SlideCardio: React.FC<{
  data: WrappedInsightsData;
  acclimReport: HeatAcclimatizationReport | null;
}> = ({ data, acclimReport }) => {
  const { vo2 } = data;
  const uid = useId().replace(/:/g, "");
  const drawT = useSelfDraw(vo2.anchorDateIso, 1.55);

  const curve = useMemo(() => {
    const slice = vo2.history180d ?? [];
    if (slice.length < 2) return null;
    const smoothed = smoothVals(
      slice.map((p) => p.vo2),
      3
    );

    // Tight framing around the 6-month trajectory ending on this run's exact date
    const rawMin = Math.min(...smoothed);
    const rawMax = Math.max(...smoothed);
    const rawSpan = Math.max(1.8, rawMax - rawMin);
    const yMin = rawMin - rawSpan * 0.25;
    const yMax = rawMax + rawSpan * 0.25;
    const spanY = Math.max(1.5, yMax - yMin);

    const W = 820;
    const H = 240;
    const padLeft = 44;
    const padRight = 18;
    const padTop = 22;
    const padBottom = 22;
    const spanX = Math.max(1, slice.length - 1);
    const plotW = W - padLeft - padRight;
    const plotH = H - padTop - padBottom;

    const tickVals = [yMax - spanY * 0.14, (yMin + yMax) * 0.5, yMin + spanY * 0.14];
    const useDecimalTicks = spanY < 3.5;
    const ticks = tickVals.map((val) => ({
      label: useDecimalTicks ? val.toFixed(1) : Math.round(val).toString(),
      y: padTop + (1 - (val - yMin) / spanY) * plotH,
    }));

    const midIdx = Math.floor(slice.length / 2);

    return {
      W,
      H,
      padLeft,
      padRight,
      baseY: H - 2,
      startLabel: formatMonthShort(slice[0]?.dateIso ?? ""),
      midLabel: formatMonthShort(slice[midIdx]?.dateIso ?? ""),
      endLabel: vo2.endDateLabel,
      startVal: smoothed[0],
      ticks,
      pts: slice.map((_, k) => ({
        x: padLeft + (k / spanX) * plotW,
        y: padTop + (1 - (smoothed[k] - yMin) / spanY) * plotH,
      })),
    };
  }, [vo2.history180d, vo2.endDateLabel]);

  if (vo2.current == null) return null;

  const path = (() => {
    if (!curve) return null;
    const m = curve.pts;
    const head = lerp(0, m.length - 1, drawT);
    const whole = Math.floor(head);
    const vis: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= Math.min(m.length - 1, whole); i++) vis.push(m[i]);
    if (whole < m.length - 1) {
      const f = head - whole;
      vis.push({ x: lerp(m[whole].x, m[whole + 1].x, f), y: lerp(m[whole].y, m[whole + 1].y, f) });
    }
    const d = vis.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaD =
      vis.length >= 2
        ? `${d} L${vis[vis.length - 1].x.toFixed(1)},${curve.baseY.toFixed(1)} L${vis[0].x.toFixed(1)},${curve.baseY.toFixed(1)} Z`
        : "";
    return { d, areaD, tip: vis[vis.length - 1] };
  })();

  const startNum = curve?.startVal ?? (vo2.delta6m != null ? vo2.current - vo2.delta6m : vo2.current);
  const displayVo2 = lerp(startNum, vo2.current, drawT);

  return (
    <div className="h-full w-full overflow-hidden px-6 sm:px-12 lg:px-16 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2.6rem+env(safe-area-inset-bottom,0px))] flex items-center justify-center">
      <div className="w-full max-w-3xl mx-auto flex flex-col items-center text-center gap-7 sm:gap-10">
        {/* Iconic VO2 MAX Hero Block */}
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: WRAPPED_EASE }}
          className="flex flex-col items-center gap-2 sm:gap-3"
        >
          <p className="font-display text-2xl sm:text-4xl font-extrabold uppercase tracking-[-0.02em] text-[#f15007]">
            VO2 max
            {vo2.isDemo && (
              <span className="ml-2.5 font-mono-tech text-xs font-bold uppercase tracking-[0.1em] text-[#090909]/40 align-middle">
                Demo
              </span>
            )}
          </p>

          <div className="flex items-baseline justify-center gap-3 sm:gap-4 flex-wrap">
            <motion.h2
              initial={{ opacity: 0, scale: 0.94, y: 14 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ ...WRAPPED_SPRING, delay: 0.06 }}
              className="font-display font-extrabold text-[clamp(4.4rem,16vw,9rem)] leading-[0.86] tracking-[-0.045em] text-[#090909] tabular-nums"
            >
              {displayVo2.toFixed(1)}
            </motion.h2>

            <div className="flex flex-col items-start text-left">
              <span className="font-display font-extrabold text-2xl sm:text-4xl leading-none text-[#090909]">
                {vo2.category}
              </span>
              <span className="mt-1 font-mono-tech text-xs sm:text-sm font-bold text-[#090909]/50">
                mL/kg/min
              </span>
            </div>
          </div>

          {vo2.runVo2Delta != null && Math.abs(vo2.runVo2Delta) >= 0.1 && (
            <p className="font-mono-tech text-xs sm:text-sm font-bold text-[#f15007] tabular-nums">
              {vo2.runVo2Delta > 0 ? `+${vo2.runVo2Delta.toFixed(1)}` : vo2.runVo2Delta.toFixed(1)}{" "}
              {vo2.isHistorical ? `by ${vo2.endDateLabel}` : "this week"}
            </p>
          )}
        </motion.div>

        {/* Grounded architectural 6-month VO2 curve */}
        {curve && path && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.4, delay: 0.1 }}
            className="w-full flex flex-col gap-2.5"
          >
            <div className="relative w-full h-[26vh] sm:h-[32vh] min-h-[165px] max-h-[255px] border-b border-[#090909]/15">
              <svg
                viewBox={`0 0 ${curve.W} ${curve.H}`}
                preserveAspectRatio="none"
                className="w-full h-full block"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id={`vo2Grad_${uid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f15007" stopOpacity="0.28" />
                    <stop offset="100%" stopColor="#f15007" stopOpacity="0.02" />
                  </linearGradient>
                </defs>

                {/* Crisp horizontal reference hairlines */}
                {curve.ticks.map((tk, idx) => (
                  <line
                    key={idx}
                    x1={curve.padLeft}
                    x2={curve.W - curve.padRight}
                    y1={tk.y}
                    y2={tk.y}
                    stroke="rgba(9,9,9,0.09)"
                    strokeWidth="1"
                    strokeDasharray={idx === 1 ? "4 5" : undefined}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}

                {path.areaD && <path d={path.areaD} fill={`url(#vo2Grad_${uid})`} />}
                {path.d && (
                  <path
                    d={path.d}
                    fill="none"
                    stroke="#f15007"
                    strokeWidth="4.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                )}

                {/* Vertical hairline anchoring Today's endpoint down to baseline */}
                {path.tip && drawT >= 0.9 && (
                  <line
                    x1={path.tip.x}
                    x2={path.tip.x}
                    y1={path.tip.y}
                    y2={curve.baseY}
                    stroke="rgba(241,80,7,0.35)"
                    strokeWidth="1.5"
                    strokeDasharray="3 4"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </svg>

              {/* Crisp left Y-axis labels */}
              {curve.ticks.map((tk, idx) => (
                <span
                  key={idx}
                  className="absolute left-0 -translate-y-1/2 font-mono-tech text-[10px] sm:text-[11px] font-bold text-[#090909]/35 tabular-nums pointer-events-none"
                  style={{ top: `${(tk.y / curve.H) * 100}%` }}
                >
                  {tk.label}
                </span>
              ))}

              {/* Pulsing black-ringed orange endpoint dot */}
              {path.tip && (
                <>
                  {drawT >= 0.92 && (
                    <motion.span
                      className="absolute w-4 h-4 rounded-full border-2 border-[#f15007] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                      style={{
                        left: `${(path.tip.x / curve.W) * 100}%`,
                        top: `${(path.tip.y / curve.H) * 100}%`,
                      }}
                      animate={{ scale: [1, 2.4], opacity: [0.65, 0] }}
                      transition={{ duration: 1.4, repeat: Infinity, ease: "easeOut" }}
                    />
                  )}
                  <span
                    className="absolute w-4 h-4 rounded-full bg-[#f15007] border-[2.5px] border-[#090909] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                    style={{
                      left: `${(path.tip.x / curve.W) * 100}%`,
                      top: `${(path.tip.y / curve.H) * 100}%`,
                    }}
                  />
                </>
              )}
            </div>

            <div className="flex items-center justify-between pl-10 sm:pl-11 pr-1 font-mono-tech text-xs font-semibold">
              <span className="text-[#090909]/45">{curve.startLabel}</span>
              <span className="text-[#090909]/30">{curve.midLabel}</span>
              <span className="text-[#f15007] font-bold">{curve.endLabel}</span>
            </div>
          </motion.div>
        )}
      </div>
    </div>
  );
};

/* RACE PREDICTIONS IMPACT — Deep Ink #0b0c10 + Bone #f4efe2 + Signal Orange #f15007 + Electric Lime #d8ff4a */
export const SlideRacePredictions: React.FC<{
  data: WrappedInsightsData;
}> = ({ data }) => {
  const rp = data.racePredictions;
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    setSettled(false);
    const id = window.setTimeout(() => setSettled(true), 520);
    return () => window.clearTimeout(id);
  }, [rp]);

  if (!rp) return null;

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(4.6rem+env(safe-area-inset-top,0px))] pb-[calc(1.75rem+env(safe-area-inset-bottom,0px))] sm:pb-8 px-7 sm:px-14">
      <div className="max-w-4xl mx-auto w-full shrink-0">
        <motion.h2
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="font-display font-extrabold text-[clamp(1.6rem,min(5vw,5vh),2.5rem)] leading-[1.02] tracking-[-0.035em] text-[#f4efe2]"
        >
          Predicted race times
        </motion.h2>
      </div>

      {/* Dominant 4-row race prediction ledger: 5K / 10K / 21.1K / 42.2K */}
      <div className="max-w-4xl mx-auto w-full flex-1 min-h-0 flex flex-col justify-center py-3">
        <div className="w-full border-t border-white/15">
          {rp.items.map((item, idx) => {
            const isFaster = item.deltaSec <= -2;
            const isSlower = item.deltaSec >= 2;
            const displayTime = settled ? item.formattedTime : item.formattedBeforeTime;

            return (
              <motion.div
                key={item.key}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  ...WRAPPED_SPRING,
                  delay: 0.14 + idx * 0.08,
                }}
                className="flex items-center justify-between gap-4 py-[clamp(0.7rem,2.3vh,1.4rem)] border-b border-white/15"
              >
                <div className="flex flex-col sm:flex-row sm:items-baseline sm:gap-4 min-w-0">
                  <span className="font-display font-extrabold text-[clamp(1.35rem,min(4.2vw,4.4vh),2.25rem)] tracking-[-0.03em] text-[#f4efe2] leading-none">
                    {item.shortLabel}
                  </span>
                  <span className="mt-1 sm:mt-0 font-mono-tech text-xs sm:text-sm text-[#f4efe2]/50 tabular-nums whitespace-nowrap">
                    {item.pacePerKmLabel}
                  </span>
                </div>

                <div className="flex items-baseline gap-2.5 sm:gap-5 shrink-0">
                  <span
                    className={`font-mono-tech text-xs sm:text-sm font-bold tabular-nums transition-opacity duration-300 ${
                      settled ? "opacity-100" : "opacity-0"
                    } ${
                      isFaster
                        ? "text-[#d8ff4a]"
                        : isSlower
                          ? "text-[#f15007]"
                          : "text-[#f4efe2]/40"
                    }`}
                  >
                    {item.deltaLabel}
                  </span>

                  <strong className="font-display font-extrabold text-[clamp(2.1rem,min(8vw,8.6vh),4.4rem)] tracking-[-0.04em] text-[#f4efe2] tabular-nums leading-none">
                    {displayTime}
                  </strong>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      <motion.p
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.45, delay: 0.55 }}
        className="max-w-4xl mx-auto w-full shrink-0 font-mono-tech text-[11px] uppercase tracking-[0.1em] text-[#f4efe2]/40"
      >
        {rp.isHistorical
          ? `As of ${formatMonthShort(rp.asOfDateIso)} · Cool flat course`
          : "Cool flat course · Based on your 2-year history"}
      </motion.p>
    </div>
  );
};

