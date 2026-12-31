import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import type { DisciplineMode } from "../../types/telemetry";
import { formatPaceOrSpeedValue } from "../../utils/heatInsights";
import {
  EFFORT_STOPS,
  HR_STOPS,
  stopsToCssGradient,
  type WrappedInsightsData,
} from "../../utils/wrappedInsights";
import { WrappedRouteMap, type WrappedMapMarker } from "./WrappedRouteMap";
import {
  RibbonScaleLegend,
  useKineticNumber,
  WRAPPED_EASE,
  WRAPPED_SPRING,
} from "./WrappedUI";

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

const SLIDE_PAD =
  "h-full w-full overflow-hidden px-7 sm:px-14 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(3rem+env(safe-area-inset-bottom,0px))]";

const EMPTY_MARKERS: WrappedMapMarker[] = [];
const EFFORT_GRADIENT = stopsToCssGradient(EFFORT_STOPS);
const HR_GRADIENT = stopsToCssGradient(HR_STOPS);

/* 1. INTRO — Signal Orange #f15007 with FLOATING ORBITING 3D ROUTE */
export const SlideIntro: React.FC<{ data: WrappedInsightsData; dateLabel: string }> = ({
  data,
  dateLabel,
}) => (
  <div className={`${SLIDE_PAD} flex flex-col items-center justify-center text-center gap-4 sm:gap-5`}>
    <motion.div
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ ...WRAPPED_SPRING }}
      className="w-full max-w-[360px] sm:max-w-[500px] h-[34vh] sm:h-[40vh] min-h-[200px]"
    >
      <WrappedRouteMap
        segments={data.geometry.segments}
        isTrack={data.isTrack}
        metrics={data.metrics}
        colorMode="effort"
        variant="interactive"
        basemap="none"
        bgHex="#f15007"
        cameraMotion="orbit"
        initialPitch={50}
        initialBearing={-16}
        fitPadding={{ top: 28, bottom: 28, left: 32, right: 32 }}
        markers={EMPTY_MARKERS}
        className="border-0"
      />
    </motion.div>

    <RibbonScaleLegend
      title="Effort"
      leftLabel="Easy"
      rightLabel="Hard"
      gradient={EFFORT_GRADIENT}
      tone="light"
    />

    <div className="flex flex-col items-center gap-2 sm:gap-3">
      <motion.p
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease: WRAPPED_EASE }}
        className="font-mono-tech text-xs sm:text-sm font-bold uppercase tracking-[0.08em] text-[#090909]/70"
      >
        {dateLabel}
      </motion.p>

      <motion.h1
        initial={{ opacity: 0, y: 24, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
        className="font-display font-extrabold text-[clamp(4.8rem,21vw,11rem)] leading-[0.82] tracking-[-0.055em] text-[#090909] tabular-nums"
      >
        {data.distanceLabel}
      </motion.h1>

      <motion.p
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, delay: 0.22, ease: WRAPPED_EASE }}
        className="text-lg sm:text-2xl font-bold text-[#090909]/85 tracking-[-0.015em] max-w-md text-balance"
      >
        {data.introPhrase}
      </motion.p>
    </div>
  </div>
);

/* 2. HEAT + COOL-DAY PACE — Deep Ember #140907, clean 2-beat reveal with zero clutter */
export const SlideHeat: React.FC<{ data: WrappedInsightsData; mode: DisciplineMode }> = ({
  data,
  mode,
}) => {
  const { effort } = data;
  const target = Math.round(data.airTempC);
  const animatedTemp = useKineticNumber(target, 880, true, Math.max(10, target - 14));
  const barsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const [flipped, setFlipped] = useState(false);

  useEffect(() => {
    setFlipped(false);
    const t = window.setTimeout(() => setFlipped(true), 920);
    return () => window.clearTimeout(t);
  }, [effort.actualSpeedMs, effort.coolSpeedMs]);

  const animatedSpeed = useKineticNumber(
    flipped ? effort.coolSpeedMs : effort.actualSpeedMs,
    860,
    flipped,
    effort.actualSpeedMs
  );

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) return;
    let rafId = 0;
    let t = 0;
    let lastTs = performance.now();
    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      t += dt * 2.2;
      barsRef.current.forEach((el, i) => {
        if (!el) return;
        const w = 0.28 + 0.65 * (0.5 + 0.5 * Math.sin(t + i * 0.45));
        el.style.transform = `scaleY(${w.toFixed(3)})`;
      });
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  const rawPaceLabel =
    effort.isCoolConditions || !flipped
      ? effort.clockPaceLabel
      : formatPaceOrSpeedValue(animatedSpeed, mode);
  const unit = mode === "cycling" ? "km/h" : "/km";
  const paceNumber = rawPaceLabel.replace(/\s+(\/km|km\/h)$/, "");

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.2rem+env(safe-area-inset-top,0px))]">
      <div className="px-7 sm:px-14 flex-1 flex flex-col justify-center items-start max-w-4xl mx-auto w-full gap-7 sm:gap-9">
        {/* Beat 1: Air temperature */}
        <div className="flex flex-col items-start gap-2 sm:gap-3">
          <motion.p
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: WRAPPED_EASE }}
            className="text-lg sm:text-2xl font-semibold text-[#f5f2eb]/65 tracking-[-0.02em]"
          >
            Out there, it was
          </motion.p>

          <div className="flex items-baseline gap-4 flex-wrap">
            <motion.h2
              initial={{ opacity: 0, y: 24, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ ...WRAPPED_SPRING, delay: 0.06 }}
              className="font-display font-extrabold text-[clamp(4.6rem,20vw,10.2rem)] leading-[0.82] tracking-[-0.055em] text-[#ff5a1f] tabular-nums"
            >
              {Math.round(animatedTemp)}°
            </motion.h2>

            {data.rhPct >= 55 && (
              <motion.span
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: 0.22, ease: WRAPPED_EASE }}
                className="font-mono-tech text-xs sm:text-sm font-bold uppercase tracking-[0.1em] text-[#f5f2eb]/45 tabular-nums"
              >
                {data.rhPct}% humidity
              </motion.span>
            )}
          </div>
        </div>

        {/* Beat 2: Cool-day equivalent effort */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.48, delay: 0.55, ease: WRAPPED_EASE }}
          className="w-full max-w-2xl pt-6 sm:pt-7 border-t border-white/12 flex flex-col items-start gap-2 sm:gap-2.5"
        >
          <p className="text-base sm:text-xl font-semibold text-[#f5f2eb]/65 tracking-[-0.015em]">
            {effort.isCoolConditions
              ? "Cool air today. Pure pace."
              : "On a cool day, that effort would be"}
          </p>

          <div className="flex items-baseline gap-2 sm:gap-3">
            <span className="font-display font-extrabold text-[clamp(3rem,13vw,6.4rem)] leading-[0.86] tracking-[-0.05em] text-[#d8ff4a] tabular-nums">
              {paceNumber}
            </span>
            <span className="font-display font-extrabold text-xl sm:text-3xl text-[#d8ff4a]/70">
              {unit}
            </span>
          </div>
        </motion.div>
      </div>

      {/* Living thermal equalizer bars */}
      <div
        className="w-full h-[11vh] sm:h-[13vh] flex items-end gap-1.5 sm:gap-2 px-4 sm:px-8 shrink-0"
        aria-hidden="true"
      >
        {Array.from({ length: 22 }).map((_, i) => (
          <span
            key={i}
            ref={(el) => {
              barsRef.current[i] = el;
            }}
            className="flex-1 h-full origin-bottom"
            style={{
              background:
                "linear-gradient(to top, rgba(255,90,31,0.68), rgba(255,140,66,0.1))",
              transform: `scaleY(${(0.35 + (i % 4) * 0.14).toFixed(2)})`,
            }}
          />
        ))}
      </div>
    </div>
  );
};

/* 4. REPEATS — Warm Cream #f4efe2 */
export const SlideRepeats: React.FC<{ data: WrappedInsightsData }> = ({ data }) => {
  const history = data.routeHistory;
  const total = history?.isRouteDebut ? 1 : history?.timesRunTotal ?? 1;
  const runs = history?.runs ?? [];
  const minS = runs.length ? Math.min(...runs.map((r) => r.coolSpeedMs)) : 1;
  const maxS = runs.length ? Math.max(...runs.map((r) => r.coolSpeedMs)) : 2;
  const span = Math.max(0.15, maxS - minS);

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.5rem+env(safe-area-inset-top,0px))]">
      <div className="px-7 sm:px-14 flex-1 flex flex-col items-center justify-center text-center gap-3 sm:gap-4">
        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-semibold text-[#090909]/65"
        >
          {total === 1 ? "A brand new loop" : "You know this loop"}
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 24, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
          className="font-display font-extrabold text-[clamp(5.2rem,24vw,12.5rem)] leading-[0.82] tracking-[-0.055em] text-[#090909] tabular-nums"
        >
          {ordinal(total)}
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.24, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-bold text-[#090909]/80"
        >
          time running this route.
        </motion.p>
      </div>

      {runs.length >= 2 && (
        <div
          className="w-full max-w-3xl mx-auto px-7 sm:px-14 flex items-end gap-2 sm:gap-3 h-[18vh] sm:h-[22vh]"
          aria-hidden="true"
        >
          {runs.map((r, i) => {
            const pct = Math.round(32 + ((r.coolSpeedMs - minS) / span) * 68);
            return (
              <motion.div
                key={`${r.id}-${i}`}
                initial={{ scaleY: 0 }}
                animate={{ scaleY: 1 }}
                transition={
                  r.isCurrent
                    ? { ...WRAPPED_SPRING, delay: 0.14 + i * 0.08 }
                    : { duration: 0.5, delay: 0.1 + i * 0.06, ease: WRAPPED_EASE }
                }
                style={{ height: `${pct}%` }}
                className={`flex-1 origin-bottom ${
                  r.isCurrent ? "bg-[#f15007]" : "bg-[#090909]/14"
                }`}
              />
            );
          })}
        </div>
      )}
    </div>
  );
};

/* 5. ROUTE RELATIVE EFFORT GRAPH — Deep Charcoal #111216 (No big number; clean graph of all runs on this route) */
export const SlideRouteEffort: React.FC<{
  data: WrappedInsightsData;
  mode: DisciplineMode;
}> = ({ data, mode }) => {
  const rh = data.routeHistory;
  const rpe = rh?.routePaceEffort;
  if (!rh || !rpe || rh.allRuns.length < 2) return null;

  const allRuns = rh.allRuns;
  const n = allRuns.length;
  const nounPlural = mode === "cycling" ? "rides" : "runs";

  const effortDiff = rpe.currentRelativeEffort - rpe.priorAvgRelativeEffort;
  const headline =
    effortDiff >= 8
      ? "Harder than usual"
      : effortDiff <= -8
        ? "Lighter than usual"
        : "Right on your usual";

  // SVG coordinate space matching WrappedTrendSlides aesthetic
  const W = 680;
  const H = 250;
  const padL = 16;
  const padR = 16;
  const padT = 40;
  const padB = 34;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const baseY = padT + innerH;

  const values = allRuns.map((r) => r.relativeEffort);
  const rawMax = Math.max(...values, rpe.priorAvgRelativeEffort, 10);
  const rawMin = Math.min(...values, rpe.priorAvgRelativeEffort);
  const yMin = Math.max(0, Math.floor(rawMin * 0.65));
  const yMax = Math.max(yMin + 12, Math.ceil(rawMax * 1.12));
  const ySpan = Math.max(1, yMax - yMin);

  const yOf = (val: number) =>
    padT + innerH - Math.max(0.06, Math.min(1, (val - yMin) / ySpan)) * innerH;

  const stepX = n > 1 ? innerW / (n - 1) : 0;
  const xOf = (idx: number) =>
    n === 1 ? padL + innerW / 2 : padL + idx * stepX;

  const avgY = yOf(rpe.priorAvgRelativeEffort);
  const dense = n > 20;
  const barW = Math.max(3, Math.min(18, (innerW / Math.max(n, 6)) * (dense ? 0.56 : 0.42)));

  const formatShortIso = (iso: string): string => {
    if (!iso || iso.length < 10) return "";
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const m = Number(iso.slice(5, 7));
    const d = Number(iso.slice(8, 10));
    if (!Number.isFinite(m) || !Number.isFinite(d) || m < 1 || m > 12) return iso;
    return `${months[m - 1]} ${d}`;
  };

  const firstDateLabel = formatShortIso(allRuns[0]?.dateIso ?? "");
  const todayIdx = allRuns.findIndex((r) => r.isCurrent);
  const currentRun = allRuns[todayIdx >= 0 ? todayIdx : n - 1];
  const todayX = xOf(todayIdx >= 0 ? todayIdx : n - 1);
  const todayY = yOf(currentRun.relativeEffort);

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2.8rem+env(safe-area-inset-bottom,0px))] px-7 sm:px-14">
      <div className="max-w-4xl mx-auto w-full flex flex-col gap-2">
        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="text-base sm:text-xl font-semibold text-[#f4efe2]/65"
        >
          Relative effort on this route
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
          className="font-display font-extrabold text-[clamp(2.5rem,9vw,5.2rem)] leading-[0.94] tracking-[-0.04em] text-[#f4efe2]"
        >
          {headline}
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.18, ease: WRAPPED_EASE }}
          className="text-sm sm:text-lg font-medium text-[#f4efe2]/60"
        >
          All {n} {nounPlural} on this exact route, with{" "}
          <span className="text-[#f15007] font-semibold">
            {data.isHistoricalRun ? data.runShortDateLabel : "today"}
          </span>{" "}
          vs your usual.
        </motion.p>
      </div>

      {/* Full-width frameless relative effort chart */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.55, delay: 0.22, ease: WRAPPED_EASE }}
        className="max-w-4xl mx-auto w-full flex-1 flex flex-col justify-center py-4"
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-auto max-h-[44vh] overflow-visible"
          role="img"
          aria-label={`Relative effort across all ${n} ${nounPlural} on this route, with today highlighted`}
        >
          {/* Baseline */}
          <line
            x1={padL}
            y1={baseY}
            x2={W - padR}
            y2={baseY}
            stroke="rgba(244,239,226,0.16)"
            strokeWidth={1.25}
          />

          {/* Usual average reference line */}
          <motion.line
            x1={padL}
            y1={avgY}
            x2={W - padR}
            y2={avgY}
            stroke="rgba(244,239,226,0.38)"
            strokeWidth={1.25}
            strokeDasharray="5 5"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.5, delay: 0.35 }}
          />
          <motion.text
            x={padL}
            y={avgY - 7}
            fill="rgba(244,239,226,0.52)"
            fontSize="11"
            fontFamily="var(--font-mono-tech, monospace)"
            fontWeight="700"
            letterSpacing="0.08em"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.45, delay: 0.4 }}
          >
            USUAL
          </motion.text>

          {/* All runs on this exact route */}
          {allRuns.map((run, idx) => {
            const cx = xOf(idx);
            const cy = yOf(run.relativeEffort);
            const barH = Math.max(4, baseY - cy);
            const isToday = run.isCurrent;
            const staggerDelay = isToday
              ? 0.55
              : 0.22 + (idx / Math.max(1, n - 1)) * 0.3;

            return (
              <g key={`${run.id}-${idx}`}>
                <motion.rect
                  x={cx - barW / 2}
                  y={cy}
                  width={barW}
                  height={barH}
                  fill={isToday ? "#f15007" : "rgba(244,239,226,0.30)"}
                  style={{ transformOrigin: `${cx}px ${baseY}px` }}
                  initial={{ scaleY: 0, opacity: 0 }}
                  animate={{ scaleY: 1, opacity: 1 }}
                  transition={{
                    duration: isToday ? 0.65 : 0.45,
                    delay: staggerDelay,
                    ease: WRAPPED_EASE,
                  }}
                />
                {(!dense || isToday) && (
                  <motion.circle
                    cx={cx}
                    cy={cy}
                    r={isToday ? 6 : 3.2}
                    fill={isToday ? "#f15007" : "#f4efe2"}
                    stroke={isToday ? "#111216" : "none"}
                    strokeWidth={isToday ? 2 : 0}
                    initial={{ scale: 0, opacity: 0 }}
                    animate={{ scale: 1, opacity: isToday ? 1 : 0.72 }}
                    transition={{
                      ...WRAPPED_SPRING,
                      delay: staggerDelay + 0.08,
                    }}
                  />
                )}
              </g>
            );
          })}

          {/* Crisp label anchored above this run's bar */}
          <motion.text
            x={Math.min(W - padR - 2, todayX)}
            y={Math.max(16, todayY - 14)}
            textAnchor="end"
            fill="#f15007"
            fontSize="12"
            fontFamily="var(--font-mono-tech, monospace)"
            fontWeight="800"
            letterSpacing="0.09em"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, delay: 0.72, ease: WRAPPED_EASE }}
          >
            {(data.isHistoricalRun ? data.runShortDateLabel : "Today").toUpperCase()}
          </motion.text>

          {/* Minimal chronological axis anchors */}
          <text
            x={padL}
            y={H - 8}
            fill="rgba(244,239,226,0.45)"
            fontSize="11"
            fontFamily="var(--font-mono-tech, monospace)"
            fontWeight="600"
          >
            {firstDateLabel}
          </text>
          <text
            x={W - padR}
            y={H - 8}
            textAnchor="end"
            fill="#f15007"
            fontSize="11"
            fontFamily="var(--font-mono-tech, monospace)"
            fontWeight="700"
          >
            {data.runShortDateLabel}
          </text>
        </svg>
      </motion.div>

      <div className="max-w-4xl mx-auto w-full flex items-center justify-between text-xs font-mono-tech text-[#f4efe2]/45 uppercase tracking-[0.1em]">
        <span>Lower effort</span>
        <span>Higher effort</span>
      </div>
    </div>
  );
};

/* 6. HEART — Iconic Hot Crimson #e6193c + 3D HR Ribbon + real-BPM pulse rings + HR curve */
export const SlideHeart: React.FC<{ data: WrappedInsightsData; paused: boolean }> = ({
  data,
  paused,
}) => {
  const { hr } = data;
  if (!hr.hasHr || hr.maxHr == null) return null;

  const beatSec = Math.max(0.32, Math.min(1.1, hr.beatPeriodMs / 1000));
  const pts = hr.curvePoints;
  const W = 600;
  const H = 84;
  const pathD =
    pts.length >= 2
      ? pts
          .map((p, i) => {
            const x = (i / (pts.length - 1)) * W;
            const y = H - 8 - p.norm * (H - 18);
            return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ")
      : "";

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(4.8rem+env(safe-area-inset-top,0px))] pb-[calc(1.2rem+env(safe-area-inset-bottom,0px))]">
      <div className="relative px-7 sm:px-14 flex-1 flex flex-col items-center justify-center text-center gap-3 sm:gap-4">
        {/* Orbiting 3D HR route ribbon matching dashboard HR colors */}
        <motion.div
          initial={{ opacity: 0, scale: 0.94 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ ...WRAPPED_SPRING }}
          className="relative z-10 w-full max-w-[330px] sm:max-w-[460px] h-[25vh] sm:h-[30vh] min-h-[155px]"
        >
          <WrappedRouteMap
            segments={data.geometry.segments}
            isTrack={data.isTrack}
            metrics={data.metrics}
            colorMode="hr"
            variant="interactive"
            basemap="none"
            bgHex="#e6193c"
            cameraMotion="orbit"
            initialPitch={50}
            initialBearing={-16}
            fitPadding={{ top: 22, bottom: 22, left: 26, right: 26 }}
            markers={EMPTY_MARKERS}
            paused={paused}
            className="border-0"
          />
        </motion.div>

        <RibbonScaleLegend
          title="Heart rate"
          leftLabel={`${hr.minHr ?? 110} bpm`}
          rightLabel={`${hr.maxHr} bpm`}
          gradient={HR_GRADIENT}
          tone="dark"
          className="relative z-10"
        />

        {/* Original iconic centered BPM hero with real-BPM pulse rings */}
        <div className="relative flex flex-col items-center justify-center gap-1.5 sm:gap-2 mt-2">
          <motion.span
            aria-hidden="true"
            className="absolute w-40 h-40 sm:w-56 sm:h-56 rounded-full border-2 border-[#fff8f5]/25 pointer-events-none"
            animate={paused ? undefined : { scale: [0.85, 1.42], opacity: [0.38, 0] }}
            transition={{ duration: beatSec * 2, repeat: Infinity, ease: "easeOut" }}
          />
          <motion.span
            aria-hidden="true"
            className="absolute w-40 h-40 sm:w-56 sm:h-56 rounded-full border border-[#fff8f5]/20 pointer-events-none"
            animate={paused ? undefined : { scale: [0.85, 1.42], opacity: [0.3, 0] }}
            transition={{
              duration: beatSec * 2,
              repeat: Infinity,
              ease: "easeOut",
              delay: beatSec,
            }}
          />

          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: WRAPPED_EASE }}
            className="relative z-10 text-base sm:text-xl font-semibold text-[#fff8f5]/80"
          >
            Your heart peaked at
          </motion.p>

          <motion.h2
            initial={{ opacity: 0, scale: 0.9, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
            className="relative z-10 font-display font-extrabold text-[clamp(4.6rem,20vw,10.5rem)] leading-[0.82] tracking-[-0.055em] text-[#fff8f5] tabular-nums"
          >
            {hr.maxHr}
          </motion.h2>

          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.22, ease: WRAPPED_EASE }}
            className="relative z-10 text-base sm:text-xl font-bold text-[#fff8f5]/85"
          >
            beats per minute.
          </motion.p>
        </div>
      </div>

      {pathD && (
        <motion.div
          initial={{ clipPath: "inset(0 100% 0 0)" }}
          animate={{ clipPath: "inset(0 0% 0 0)" }}
          transition={{ duration: 1.35, ease: WRAPPED_EASE }}
          className="w-full h-[10vh] sm:h-[13vh] shrink-0"
          aria-hidden="true"
        >
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="w-full h-full block"
          >
            <path
              d={pathD}
              fill="none"
              stroke="rgba(255,248,245,0.52)"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </motion.div>
      )}
    </div>
  );
};

/* 7. SUGGESTED RECOVERY REST — Deep Forest #0d3b2e + Volt Lime #d8ff4a + animated readiness rebound curve */
export const SlideRecoveryRest: React.FC<{ data: WrappedInsightsData }> = ({ data }) => {
  const rest = data.recoveryRest;
  const animatedHours = useKineticNumber(rest.hours, 900, true, Math.max(6, Math.round(rest.hours * 0.4)));

  const curve = useMemo(() => {
    const arr = rest.curvePoints;
    if (!arr || arr.length < 4) return null;
    const W = 800;
    const H = 148;
    const padX = 28;
    const padTop = 22;
    const padBottom = 22;
    const plotW = W - padX * 2;
    const plotH = H - padTop - padBottom;
    const pts = arr.map((v, i) => ({
      x: padX + (i / (arr.length - 1)) * plotW,
      y: padTop + (1 - v) * plotH,
    }));
    const d = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    const areaD = `${d} L${pts[pts.length - 1].x.toFixed(1)},${H} L${pts[0].x.toFixed(1)},${H} Z`;
    const easyFrac = Math.max(0.25, Math.min(0.75, rest.easyAfterHours / Math.max(1, rest.hours)));
    const easyIdx = Math.round(easyFrac * (pts.length - 1));
    return {
      W,
      H,
      padX,
      d,
      areaD,
      easyDot: pts[easyIdx],
      readyDot: pts[pts.length - 1],
    };
  }, [rest]);

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.2rem+env(safe-area-inset-top,0px))]">
      <div className="px-7 sm:px-14 flex-1 flex flex-col justify-center items-start max-w-4xl mx-auto w-full gap-4 sm:gap-5">
        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="text-xl sm:text-3xl font-semibold text-[#d8ff4a]/75 tracking-[-0.02em]"
        >
          Suggested rest
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 26, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.1 }}
          className="font-display font-extrabold text-[clamp(4.4rem,20vw,10.5rem)] leading-[0.84] tracking-[-0.055em] text-[#d8ff4a] tabular-nums"
        >
          {Math.round(animatedHours)}h
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.25, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-semibold text-[#f4efe2]/90 max-w-md leading-snug text-balance"
        >
          {rest.detail}
        </motion.p>
      </div>

      {curve && (
        <div className="relative w-full pb-[calc(1.2rem+env(safe-area-inset-bottom,0px))] shrink-0">
          <div className="relative w-full h-[18vh] sm:h-[21vh]" aria-hidden="true">
            <svg
              viewBox={`0 0 ${curve.W} ${curve.H}`}
              preserveAspectRatio="none"
              className="w-full h-full block"
            >
              <path d={curve.areaD} fill="rgba(216,255,74,0.12)" />
              <motion.path
                d={curve.d}
                fill="none"
                stroke="#d8ff4a"
                strokeWidth="3.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 1.35, ease: WRAPPED_EASE }}
              />
            </svg>
            <motion.span
              initial={{ scale: 0, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ ...WRAPPED_SPRING, delay: 0.65 }}
              className="absolute w-3 h-3 rounded-full bg-[#f4efe2] border-2 border-[#0d3b2e] -translate-x-1/2 -translate-y-1/2"
              style={{
                left: `${(curve.easyDot.x / curve.W) * 100}%`,
                top: `${(curve.easyDot.y / curve.H) * 100}%`,
              }}
            />
            <motion.span
              initial={{ scale: 0, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ ...WRAPPED_SPRING, delay: 0.9 }}
              className="absolute w-4 h-4 rounded-full bg-[#d8ff4a] border-2 border-[#0d3b2e] -translate-x-1/2 -translate-y-1/2"
              style={{
                left: `${(curve.readyDot.x / curve.W) * 100}%`,
                top: `${(curve.readyDot.y / curve.H) * 100}%`,
              }}
            />
          </div>
          <div className="px-7 sm:px-14 max-w-4xl mx-auto w-full flex items-center justify-between font-mono-tech text-[11px] font-bold uppercase tracking-[0.1em] text-[#f4efe2]/55 tabular-nums pt-1">
            <span>0h finish</span>
            <span className="text-[#f4efe2]/75">Easy after {rest.easyAfterHours}h</span>
            <span className="text-[#d8ff4a]">Ready at {rest.hours}h</span>
          </div>
        </div>
      )}
    </div>
  );
};
