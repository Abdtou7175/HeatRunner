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

/* FITNESS — Deep Ink #0a0b0e: no meaningless numbers, graph-first with zoomed contrast on today's jump */
export const SlideFitness: React.FC<{ data: WrappedInsightsData }> = ({ data }) => {
  const fit = data.fitness;
  const uid = useId().replace(/:/g, "");
  const drawT = useSelfDraw(fit, 1.65);

  const chart = useMemo(() => {
    const full = fit?.history30d ?? [];
    // Zoom into recent 8 days so today's fitness breakout pops unmistakably above the past week
    const hist = full.slice(-8);
    if (hist.length < 2) return null;

    const vals = hist.map((d) => d.ctl);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = Math.max(0.9, max - min);
    const yMin = min - span * 0.22;
    const yMax = max + span * 0.26;
    const ySpan = Math.max(0.5, yMax - yMin);

    const W = 840;
    const H = 260;
    const padX = 28;
    const padTop = 34;
    const padBottom = 26;
    const plotW = W - padX * 2;
    const plotH = H - padTop - padBottom;

    // Reserve slightly wider horizontal room for the final jump segment so today's surge stands out clearly
    const priorCount = hist.length - 1;
    const priorSpanW = plotW * 0.84;
    const pts = hist.map((d, i) => {
      const x =
        i < priorCount
          ? padX + (i / Math.max(1, priorCount - 1)) * priorSpanW
          : padX + plotW;
      const y = padTop + (1 - (d.ctl - yMin) / ySpan) * plotH;
      return { x, y, ctl: d.ctl, dateIso: d.dateIso };
    });

    return {
      W,
      H,
      padX,
      baseY: H - 6,
      startLabel: formatMonthDay(hist[0]?.dateIso ?? ""),
      pts,
      prevPt: pts[pts.length - 2],
      todayPt: pts[pts.length - 1],
    };
  }, [fit]);

  if (!fit) return null;

  const isUp = fit.ctlDelta >= 0.05;
  const headline = fit.isNewPeak
    ? "New fitness high"
    : fit.ctlDelta >= 0.35
      ? "Fitness jumped"
      : fit.ctlDelta > 0.05
        ? "Moving upward"
        : fit.ctlDelta <= -0.3
          ? "Recovery dip"
          : "Holding steady";

  // Two-stage draw: 0..0.68 draws prior muted line, 0.68..1.0 pops the bright orange jump from today's run
  const priorDrawT = clamp01(drawT / 0.68);
  const jumpDrawT = clamp01((drawT - 0.68) / 0.32);

  const paths = (() => {
    if (!chart) return null;
    const priorPts = chart.pts.slice(0, -1);
    const head = lerp(0, priorPts.length - 1, priorDrawT);
    const whole = Math.floor(head);
    const visPrior: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= Math.min(priorPts.length - 1, whole); i++) visPrior.push(priorPts[i]);
    if (whole < priorPts.length - 1) {
      const f = head - whole;
      visPrior.push({
        x: lerp(priorPts[whole].x, priorPts[whole + 1].x, f),
        y: lerp(priorPts[whole].y, priorPts[whole + 1].y, f),
      });
    }
    const priorD = visPrior
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    const priorAreaD =
      visPrior.length >= 2
        ? `${priorD} L${visPrior[visPrior.length - 1].x.toFixed(1)},${chart.baseY} L${visPrior[0].x.toFixed(1)},${chart.baseY} Z`
        : "";

    let jumpD = "";
    let jumpAreaD = "";
    let tip = visPrior[visPrior.length - 1];
    if (jumpDrawT > 0) {
      const easedJump = easeOutCubic(jumpDrawT);
      const jx = lerp(chart.prevPt.x, chart.todayPt.x, easedJump);
      const jy = lerp(chart.prevPt.y, chart.todayPt.y, easedJump);
      jumpD = `M${chart.prevPt.x.toFixed(1)},${chart.prevPt.y.toFixed(1)} L${jx.toFixed(1)},${jy.toFixed(1)}`;
      jumpAreaD = `${jumpD} L${jx.toFixed(1)},${chart.baseY} L${chart.prevPt.x.toFixed(1)},${chart.baseY} Z`;
      tip = { x: jx, y: jy };
    }

    return { priorD, priorAreaD, jumpD, jumpAreaD, tip };
  })();

  const jumpTipPctX = chart ? (chart.todayPt.x / chart.W) * 100 : 95;
  const jumpTipPctY = chart ? (chart.todayPt.y / chart.H) * 100 : 30;
  const prevPctY = chart ? (chart.prevPt.y / chart.H) * 100 : 60;

  return (
    <div className="relative h-full w-full overflow-hidden px-7 sm:px-14 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2.6rem+env(safe-area-inset-bottom,0px))] flex flex-col justify-center">
      <div className="max-w-4xl mx-auto w-full flex flex-col gap-6 sm:gap-9">
        <div className="flex flex-col gap-1.5">
          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: WRAPPED_EASE }}
            className="text-lg sm:text-2xl font-semibold text-[#f4efe2]/60"
          >
            Your fitness
          </motion.p>

          <motion.h2
            initial={{ opacity: 0, y: 20, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
            className="font-display font-extrabold text-[clamp(3rem,12vw,6.4rem)] leading-[0.9] tracking-[-0.045em] text-[#f4efe2]"
          >
            {headline}
          </motion.h2>
        </div>

        {chart && paths && (
          <div className="w-full flex flex-col gap-2.5">
            <div className="relative w-full h-[36vh] sm:h-[42vh] min-h-[210px] max-h-[340px] border-b border-white/12">
              <svg
                viewBox={`0 0 ${chart.W} ${chart.H}`}
                preserveAspectRatio="none"
                className="w-full h-full block"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id={`fitPrior_${uid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f4efe2" stopOpacity="0.1" />
                    <stop offset="100%" stopColor="#f4efe2" stopOpacity="0" />
                  </linearGradient>
                  <linearGradient id={`fitJump_${uid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#ff5a1f" stopOpacity="0.4" />
                    <stop offset="100%" stopColor="#ff5a1f" stopOpacity="0.02" />
                  </linearGradient>
                </defs>

                {/* Subtle horizontal baseline anchored at yesterday's fitness so today's rise is obvious */}
                <line
                  x1={chart.padX}
                  x2={chart.W - chart.padX}
                  y1={chart.prevPt.y}
                  y2={chart.prevPt.y}
                  stroke="rgba(244,239,226,0.14)"
                  strokeWidth="1.5"
                  strokeDasharray="5 6"
                  vectorEffect="non-scaling-stroke"
                />

                {/* Prior 2 weeks (muted) */}
                {paths.priorAreaD && <path d={paths.priorAreaD} fill={`url(#fitPrior_${uid})`} />}
                {paths.priorD && (
                  <path
                    d={paths.priorD}
                    fill="none"
                    stroke="rgba(244,239,226,0.36)"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                )}

                {/* Today's jump segment (bold glowing orange emphasis) */}
                {paths.jumpAreaD && <path d={paths.jumpAreaD} fill={`url(#fitJump_${uid})`} />}
                {paths.jumpD && (
                  <>
                    <path
                      d={paths.jumpD}
                      fill="none"
                      stroke="rgba(255,90,31,0.35)"
                      strokeWidth="14"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                    <path
                      d={paths.jumpD}
                      fill="none"
                      stroke="#ff5a1f"
                      strokeWidth="5.5"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  </>
                )}

                {/* Vertical lift bracket from yesterday's level up to today's peak */}
                {jumpDrawT > 0.7 && isUp && (
                  <line
                    x1={chart.todayPt.x}
                    x2={chart.todayPt.x}
                    y1={chart.prevPt.y}
                    y2={chart.todayPt.y}
                    stroke="#ff5a1f"
                    strokeWidth="2"
                    strokeDasharray="3 4"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </svg>

              {/* Yesterday anchor dot */}
              {priorDrawT >= 0.98 && (
                <span
                  className="absolute w-2.5 h-2.5 rounded-full bg-[#f4efe2]/55 border border-[#0a0b0e] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                  style={{
                    left: `${(chart.prevPt.x / chart.W) * 100}%`,
                    top: `${prevPctY}%`,
                  }}
                />
              )}

              {/* Today's pulsing dot + TODAY'S RUN tag */}
              {paths.tip && (
                <>
                  {jumpDrawT >= 0.9 && (
                    <>
                      <motion.span
                        className="absolute w-5 h-5 rounded-full border-2 border-[#ff5a1f] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                        style={{
                          left: `${jumpTipPctX}%`,
                          top: `${jumpTipPctY}%`,
                        }}
                        animate={{ scale: [1, 2.5], opacity: [0.8, 0] }}
                        transition={{ duration: 1.35, repeat: Infinity, ease: "easeOut" }}
                      />
                      <motion.span
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.3, ease: WRAPPED_EASE }}
                        className="absolute -translate-x-full -translate-y-full px-2.5 py-1 bg-[#ff5a1f] text-[#090909] font-mono-tech text-[10px] sm:text-[11px] font-extrabold uppercase tracking-[0.06em] whitespace-nowrap pointer-events-none"
                        style={{
                          left: `${Math.min(97, jumpTipPctX - 1.5)}%`,
                          top: `${Math.max(14, jumpTipPctY - 6)}%`,
                        }}
                      >
                        Today&apos;s run
                      </motion.span>
                    </>
                  )}
                  <span
                    className={`absolute rounded-full -translate-x-1/2 -translate-y-1/2 pointer-events-none ${
                      jumpDrawT > 0
                        ? "w-4 h-4 bg-[#ff5a1f] border-[2.5px] border-[#f4efe2]"
                        : "w-2.5 h-2.5 bg-[#f4efe2]/70"
                    }`}
                    style={{
                      left: `${(paths.tip.x / chart.W) * 100}%`,
                      top: `${(paths.tip.y / chart.H) * 100}%`,
                    }}
                  />
                </>
              )}
            </div>

            <div className="flex items-center justify-between font-mono-tech text-xs font-semibold">
              <span className="text-[#f4efe2]/40">{chart.startLabel}</span>
              <span className="text-[#ff5a1f] font-bold">Today</span>
            </div>
          </div>
        )}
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
  const drawT = useSelfDraw(acclimReport, 1.55);

  const curve = useMemo(() => {
    const tl = acclimReport?.fitness?.timeline ?? [];
    const slice = tl.slice(-180);
    const pts: Array<{ i: number; v: number }> = [];
    for (let i = 0; i < slice.length; i++) {
      const v = slice[i].vo2Max;
      if (v != null && Number.isFinite(v)) pts.push({ i, v });
    }
    if (pts.length < 2) return null;
    const smoothed = smoothVals(
      pts.map((p) => p.v),
      3
    );

    // Tight framing around the 6-month trajectory so the trend has clear shape and presence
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
      endLabel: "Today",
      startVal: smoothed[0],
      ticks,
      pts: pts.map((p, k) => ({
        x: padLeft + (p.i / spanX) * plotW,
        y: padTop + (1 - (smoothed[k] - yMin) / spanY) * plotH,
      })),
    };
  }, [acclimReport]);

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
