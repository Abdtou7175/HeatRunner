import React, { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import type { DisciplineMode } from "../../types/telemetry";
import { formatPaceOrSpeedValue } from "../../utils/heatInsights";
import { formatHourClock } from "../../utils/timezone";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WrappedRouteMap } from "./WrappedRouteMap";
import { useKineticNumber, WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

const SLIDE_PAD =
  "h-full w-full overflow-hidden px-7 sm:px-14 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(3rem+env(safe-area-inset-bottom,0px))]";

const EMPTY_MARKERS: never[] = [];

/* 1. INTRO — Signal Orange #f15007 with FLOATING ORBITING 3D ROUTE */
export const SlideIntro: React.FC<{ data: WrappedInsightsData; dateLabel: string }> = ({
  data,
  dateLabel,
}) => (
  <div className={`${SLIDE_PAD} flex flex-col items-center justify-center text-center gap-4 sm:gap-6`}>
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
        className="text-lg sm:text-2xl font-bold text-[#090909]/85 tracking-[-0.015em]"
      >
        Out the door and done.
      </motion.p>
    </div>
  </div>
);

/* 2. HEAT — Deep Ember #140907 + kinetic count-up + breathing thermal bars */
export const SlideHeat: React.FC<{ data: WrappedInsightsData }> = ({ data }) => {
  const target = Math.round(data.airTempC);
  const animatedTemp = useKineticNumber(target, 950, true, Math.max(12, target - 16));
  const barsRef = useRef<Array<HTMLSpanElement | null>>([]);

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

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.2rem+env(safe-area-inset-top,0px))]">
      <div className="px-7 sm:px-14 flex-1 flex flex-col justify-center items-start max-w-4xl mx-auto w-full gap-4 sm:gap-5">
        <motion.p
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="text-xl sm:text-3xl font-semibold text-[#f5f2eb]/70 tracking-[-0.02em]"
        >
          Out there, it was
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 28, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
          className="font-display font-extrabold text-[clamp(5.2rem,24vw,13rem)] leading-[0.82] tracking-[-0.055em] text-[#ff5a1f] tabular-nums"
        >
          {Math.round(animatedTemp)}°
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.26, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-semibold text-[#f5f2eb]/85 max-w-sm leading-snug text-balance"
        >
          {data.airTempC >= 30
            ? "Hot enough to make every kilometer harder."
            : "Warm air adds real work."}
        </motion.p>
      </div>

      {/* Living thermal equalizer bars */}
      <div
        className="w-full h-[14vh] sm:h-[16vh] flex items-end gap-1.5 sm:gap-2 px-4 sm:px-8 shrink-0"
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
                "linear-gradient(to top, rgba(255,90,31,0.72), rgba(255,140,66,0.12))",
              transform: `scaleY(${(0.35 + (i % 4) * 0.14).toFixed(2)})`,
            }}
          />
        ))}
      </div>
    </div>
  );
};

/* 3. PACE — Acid Lime #d8ff4a + kinetic flip + 2-bar speed comparison */
export const SlidePace: React.FC<{ data: WrappedInsightsData; mode: DisciplineMode }> = ({
  data,
  mode,
}) => {
  const { effort } = data;
  const [flipped, setFlipped] = useState(false);

  useEffect(() => {
    setFlipped(false);
    const t = window.setTimeout(() => setFlipped(true), 420);
    return () => window.clearTimeout(t);
  }, [effort.actualSpeedMs, effort.coolSpeedMs]);

  const animatedSpeed = useKineticNumber(
    flipped ? effort.coolSpeedMs : effort.actualSpeedMs,
    920,
    flipped,
    effort.actualSpeedMs
  );

  const rawLabel =
    effort.isCoolConditions || !flipped
      ? effort.clockPaceLabel
      : formatPaceOrSpeedValue(animatedSpeed, mode);
  const unit = mode === "cycling" ? "km/h" : "/km";
  const numberOnly = rawLabel.replace(/\s+(\/km|km\/h)$/, "");
  const ratio = Math.min(
    1,
    Math.max(0.55, effort.actualSpeedMs / Math.max(0.5, effort.coolSpeedMs))
  );

  return (
    <div className={`${SLIDE_PAD} flex flex-col items-center justify-center text-center gap-5 sm:gap-7`}>
      <motion.p
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease: WRAPPED_EASE }}
        className="text-lg sm:text-2xl font-semibold text-[#090909]/70 max-w-sm leading-snug text-balance"
      >
        {effort.isCoolConditions
          ? "Cool air today. Pure pace."
          : "On a cool day, that effort would be"}
      </motion.p>

      <motion.div
        initial={{ opacity: 0, scale: 0.92, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
        className="flex items-baseline justify-center gap-2 sm:gap-3"
      >
        <span className="font-display font-extrabold text-[clamp(4.6rem,22vw,11.5rem)] leading-[0.82] tracking-[-0.055em] text-[#090909] tabular-nums">
          {numberOnly}
        </span>
        <span className="font-display font-extrabold text-2xl sm:text-4xl text-[#090909]/60">
          {unit}
        </span>
      </motion.div>

      {/* Zero-label animated visual speed bars (pure intuition) */}
      {!effort.isCoolConditions && (
        <div className="w-full max-w-xs sm:max-w-sm flex flex-col gap-2.5" aria-hidden="true">
          <div className="w-full h-3 bg-[#090909]/10 overflow-hidden">
            <motion.div
              initial={{ scaleX: 0 }}
              animate={{ scaleX: ratio }}
              transition={{ duration: 0.85, delay: 0.25, ease: WRAPPED_EASE }}
              className="h-full w-full origin-left bg-[#090909]/35"
            />
          </div>
          <div className="w-full h-4 bg-[#090909]/10 overflow-hidden">
            <motion.div
              initial={{ scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ duration: 1.0, delay: 0.55, ease: WRAPPED_EASE }}
              className="h-full w-full origin-left bg-[#090909]"
            />
          </div>
        </div>
      )}

      <motion.p
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, delay: 0.32, ease: WRAPPED_EASE }}
        className="text-lg sm:text-2xl font-bold text-[#090909]/85 max-w-sm leading-snug text-balance"
      >
        {effort.isCoolConditions ? "Nothing slowed you down." : "The heat held you back."}
      </motion.p>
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

/* 5. COMPARE vs LAST TIME — Electric Cobalt #2618c9 + animated 2-lane ghost race */
export const SlideCompare: React.FC<{ data: WrappedInsightsData }> = ({ data }) => {
  const vs = data.routeHistory?.vsLast;
  if (!vs) return null;

  const d = vs.coolDeltaSecPerKm;
  const hero =
    Math.abs(d) <= 1 ? "Dead even" : d < 0 ? `${Math.abs(d)}s faster` : `${d}s slower`;

  // Lead fraction proportional to pace delta
  const todayFinish = d < 0 ? 1 : d > 0 ? Math.max(0.76, 1 - d * 0.014) : 0.94;
  const prevFinish = d < 0 ? Math.max(0.72, 1 + d * 0.014) : d > 0 ? 1 : 0.94;

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(3.2rem+env(safe-area-inset-bottom,0px))]">
      <div className="px-7 sm:px-14 flex-1 flex flex-col justify-center items-start max-w-4xl mx-auto w-full gap-4 sm:gap-5">
        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="text-xl sm:text-3xl font-semibold text-[#f4efe2]/75 tracking-[-0.02em]"
        >
          Compared to last time here
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 26, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.1 }}
          className="font-display font-extrabold text-[clamp(3.6rem,17vw,9.5rem)] leading-[0.86] tracking-[-0.05em] text-[#d8ff4a] tabular-nums"
        >
          {hero}
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.25, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-semibold text-[#f4efe2]/85 max-w-md leading-snug text-balance"
        >
          per kilometer for the same effort.
        </motion.p>
      </div>

      {/* Live 2-lane ghost race */}
      <div className="px-7 sm:px-14 max-w-4xl mx-auto w-full flex flex-col gap-4 shrink-0" aria-hidden="true">
        <div className="flex flex-col gap-1.5">
          <span className="font-mono-tech text-[10px] font-bold uppercase tracking-[0.12em] text-[#f4efe2]/55">
            Last time
          </span>
          <div className="relative h-2 w-full bg-white/12 overflow-hidden">
            <motion.div
              initial={{ scaleX: 0 }}
              animate={{ scaleX: prevFinish }}
              transition={{ duration: 1.9, delay: 0.25, ease: WRAPPED_EASE }}
              className="h-full w-full origin-left bg-[#f4efe2]/55"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="font-mono-tech text-[10px] font-bold uppercase tracking-[0.12em] text-[#d8ff4a]">
            Today
          </span>
          <div className="relative h-3 w-full bg-white/12 overflow-hidden">
            <motion.div
              initial={{ scaleX: 0 }}
              animate={{ scaleX: todayFinish }}
              transition={{ duration: 1.9, delay: 0.25, ease: WRAPPED_EASE }}
              className="h-full w-full origin-left bg-[#d8ff4a]"
            />
          </div>
        </div>
      </div>
    </div>
  );
};

/* 6. HEART — Hot Crimson #e6193c + real-BPM concentric heartbeat rings + HR curve */
export const SlideHeart: React.FC<{ data: WrappedInsightsData }> = ({ data }) => {
  const { hr } = data;
  if (!hr.hasHr || hr.maxHr == null) return null;

  const beatSec = Math.max(0.32, Math.min(1.1, hr.beatPeriodMs / 1000));
  const pts = hr.curvePoints;
  const W = 600;
  const H = 90;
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
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.5rem+env(safe-area-inset-top,0px))] pb-[calc(2rem+env(safe-area-inset-bottom,0px))]">
      <div className="relative px-7 sm:px-14 flex-1 flex flex-col items-center justify-center text-center gap-3 sm:gap-4">
        {/* Subtle concentric rings pulsing at the run's real BPM */}
        <motion.span
          aria-hidden="true"
          className="absolute w-56 h-56 sm:w-72 sm:h-72 rounded-full border-2 border-[#fff8f5]/25 pointer-events-none"
          animate={{ scale: [0.85, 1.5], opacity: [0.4, 0] }}
          transition={{ duration: beatSec * 2, repeat: Infinity, ease: "easeOut" }}
        />
        <motion.span
          aria-hidden="true"
          className="absolute w-56 h-56 sm:w-72 sm:h-72 rounded-full border border-[#fff8f5]/20 pointer-events-none"
          animate={{ scale: [0.85, 1.5], opacity: [0.32, 0] }}
          transition={{
            duration: beatSec * 2,
            repeat: Infinity,
            ease: "easeOut",
            delay: beatSec,
          }}
        />

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="relative z-10 text-lg sm:text-2xl font-semibold text-[#fff8f5]/75"
        >
          Your heart peaked at
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, scale: 0.9, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
          className="relative z-10 font-display font-extrabold text-[clamp(5.4rem,25vw,13rem)] leading-[0.82] tracking-[-0.055em] text-[#fff8f5] tabular-nums"
        >
          {hr.maxHr}
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.24, ease: WRAPPED_EASE }}
          className="relative z-10 text-lg sm:text-2xl font-bold text-[#fff8f5]/85"
        >
          beats per minute.
        </motion.p>
      </div>

      {pathD && (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="w-full h-[14vh] sm:h-[18vh] shrink-0"
          aria-hidden="true"
        >
          <motion.path
            d={pathD}
            fill="none"
            stroke="rgba(255,248,245,0.52)"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 1.4, ease: WRAPPED_EASE }}
          />
        </svg>
      )}
    </div>
  );
};

/* 7. SWEAT / WATER BOTTLES — Bright Sky #00c2e0 + live sloshing dual sine wave */
export const SlideSweat: React.FC<{ data: WrappedInsightsData }> = ({ data }) => {
  const animatedBottles = useKineticNumber(data.waterBottles, 1000, true, 0);
  const waveBackRef = useRef<SVGPathElement | null>(null);
  const waveFrontRef = useRef<SVGPathElement | null>(null);

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) return;

    const buildWave = (phase: number, amp: number, yMid: number) => {
      let d = `M 0 ${yMid}`;
      const steps = 28;
      for (let i = 0; i <= steps; i++) {
        const x = (i / steps) * 1200;
        const y = yMid + Math.sin(phase + (i / steps) * Math.PI * 2.5) * amp;
        d += ` L ${x.toFixed(0)} ${y.toFixed(1)}`;
      }
      return `${d} L 1200 140 L 0 140 Z`;
    };

    let rafId = 0;
    let phase = 0;
    let lastTs = performance.now();
    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      phase += dt * 1.9;
      if (waveBackRef.current) {
        waveBackRef.current.setAttribute("d", buildWave(-phase * 0.75 + 1.2, 16, 46));
      }
      if (waveFrontRef.current) {
        waveFrontRef.current.setAttribute("d", buildWave(phase, 20, 62));
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.5rem+env(safe-area-inset-top,0px))]">
      <div className="px-7 sm:px-14 flex-1 flex flex-col items-center justify-center text-center gap-3 sm:gap-4">
        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-semibold text-[#090909]/70"
        >
          You sweated out about
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 24, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
          className="font-display font-extrabold text-[clamp(5.2rem,24vw,12.5rem)] leading-[0.82] tracking-[-0.055em] text-[#090909] tabular-nums"
        >
          {animatedBottles.toFixed(1)}
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.24, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-bold text-[#090909]/85"
        >
          water bottles.
        </motion.p>
      </div>

      <svg
        viewBox="0 0 1200 140"
        preserveAspectRatio="none"
        className="w-full h-[18vh] shrink-0"
        aria-hidden="true"
      >
        <path
          ref={waveBackRef}
          d="M 0 46 L 1200 46 L 1200 140 L 0 140 Z"
          fill="rgba(9,9,9,0.08)"
        />
        <path
          ref={waveFrontRef}
          d="M 0 62 L 1200 62 L 1200 140 L 0 140 Z"
          fill="rgba(9,9,9,0.16)"
        />
      </svg>
    </div>
  );
};

/* 8. NEXT TIME — Deep Forest #0d3b2e + animated 24-hour temperature curve */
export const SlideNextTime: React.FC<{ data: WrappedInsightsData }> = ({ data }) => {
  const nw = data.nextWindow;
  if (!nw) return null;
  const coolerDeg = Math.max(1, Math.round(Math.abs(nw.deltaC)));
  const arr = data.hourlyWbgt24;

  const curve = (() => {
    if (!arr || arr.length < 12) return null;
    const min = Math.min(...arr);
    const max = Math.max(...arr);
    const span = Math.max(1, max - min);
    const W = 800;
    const H = 140;
    const padX = 26;
    const padY = 20;
    const pts = arr.map((v, h) => ({
      x: padX + (h / (arr.length - 1)) * (W - padX * 2),
      y: padY + (1 - (v - min) / span) * (H - padY * 2),
    }));
    const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaD = `${d} L${pts[pts.length - 1].x.toFixed(1)},${H} L${pts[0].x.toFixed(1)},${H} Z`;
    const bestIdx = Math.max(0, Math.min(pts.length - 1, Math.round(nw.hour)));
    return { W, H, d, areaD, dot: pts[bestIdx] };
  })();

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.2rem+env(safe-area-inset-top,0px))]">
      <div className="px-7 sm:px-14 flex-1 flex flex-col justify-center items-start max-w-4xl mx-auto w-full gap-4 sm:gap-5">
        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="text-xl sm:text-3xl font-semibold text-[#d8ff4a]/75 tracking-[-0.02em]"
        >
          Next time, try
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 26, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.1 }}
          className="font-display font-extrabold text-[clamp(3.6rem,17vw,9.5rem)] leading-[0.86] tracking-[-0.05em] text-[#d8ff4a] tabular-nums"
        >
          {formatHourClock(nw.hour)}
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.25, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-semibold text-[#f4efe2]/90 max-w-sm leading-snug"
        >
          {`It's about ${coolerDeg}° cooler then.`}
        </motion.p>
      </div>

      {curve && (
        <div className="relative w-full h-[18vh] sm:h-[22vh] shrink-0" aria-hidden="true">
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
            transition={{ ...WRAPPED_SPRING, delay: 0.7 }}
            className="absolute w-4 h-4 rounded-full bg-[#d8ff4a] border-2 border-[#0d3b2e] -translate-x-1/2 -translate-y-1/2"
            style={{
              left: `${(curve.dot.x / curve.W) * 100}%`,
              top: `${(curve.dot.y / curve.H) * 100}%`,
            }}
          />
        </div>
      )}
    </div>
  );
};
