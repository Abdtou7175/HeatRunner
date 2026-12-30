import React, { useMemo } from "react";
import { motion } from "motion/react";
import {
  HR_STOPS,
  stopsToCssGradient,
  type WrappedInsightsData,
} from "../../utils/wrappedInsights";
import { WrappedRouteMap } from "./WrappedRouteMap";
import { useKineticNumber, WRAPPED_EASE } from "./WrappedUI";

interface SlideHeartRateProps {
  data: WrappedInsightsData;
  paused: boolean;
}

export const SlideHeartRate: React.FC<SlideHeartRateProps> = ({
  data,
  paused,
}) => {
  const { hr } = data;
  const animAvgHr = useKineticNumber(hr.avgHr ?? 0, 820, hr.hasHr);
  const animPeakHr = useKineticNumber(hr.maxHr ?? 0, 900, hr.hasHr);
  const beatSec = Math.max(0.28, Math.min(1.2, hr.beatPeriodMs / 1000));

  const svgPath = useMemo(() => {
    const pts = hr.curvePoints;
    if (pts.length < 2) return { line: "", area: "", peakX: 0, peakY: 0 };
    const W = 720;
    const H = 200;
    const padX = 14;
    const padY = 22;
    const innerW = W - padX * 2;
    const innerH = H - padY * 2;

    let maxNorm = -1;
    let peakX = padX;
    let peakY = padY;

    const coords = pts
      .filter((p) => Number.isFinite(p.norm))
      .map((p, i, arr) => {
        const denom = Math.max(1, arr.length - 1);
        const clampedNorm = Math.max(0, Math.min(1, p.norm));
        const x = padX + (i / denom) * innerW;
        const y = padY + (1 - clampedNorm) * innerH;
        if (clampedNorm > maxNorm) {
          maxNorm = clampedNorm;
          peakX = x;
          peakY = y;
        }
        return { x, y };
      });

    if (coords.length < 2) return { line: "", area: "", peakX: 0, peakY: 0 };
    const line = coords
      .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
      .join(" ");
    const area = `${line} L${coords[coords.length - 1].x.toFixed(1)},${H} L${coords[0].x.toFixed(1)},${H} Z`;
    return { line, area, peakX, peakY };
  }, [hr.curvePoints]);

  return (
    <div className="h-full w-full overflow-hidden px-4 sm:px-8 lg:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
      <div className="h-full w-full max-w-5xl mx-auto flex flex-col justify-between gap-3 sm:gap-5 min-h-0">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-col gap-1"
        >
          <p className="font-mono-tech text-[11px] sm:text-xs font-bold uppercase tracking-[0.14em] text-[#fb7185]">
            Your heart rate
          </p>
          <h2 className="font-display font-extrabold text-[clamp(1.6rem,4.6vw,3.1rem)] leading-[1.0] tracking-[-0.03em] text-white max-w-3xl text-balance line-clamp-2">
            {hr.verdict}
          </h2>
        </motion.div>

        {/* Metrics row */}
        <div className="shrink-0 flex flex-wrap items-center gap-x-5 sm:gap-x-9 gap-y-2">
          {hr.hasHr ? (
            <>
              <div className="flex items-center gap-3">
                <div className="relative w-11 h-11 sm:w-14 sm:h-14 flex items-center justify-center shrink-0">
                  {!paused && (
                    <motion.span
                      aria-hidden="true"
                      className="absolute inset-0 border-2 border-[#fb7185]"
                      animate={{
                        scale: [1, 1.38, 1],
                        opacity: [0.7, 0, 0.7],
                      }}
                      transition={{
                        duration: beatSec,
                        repeat: Infinity,
                        ease: "easeOut",
                      }}
                    />
                  )}
                  <motion.div
                    className="w-10 h-10 sm:w-12 sm:h-12 bg-[#1a0f14] border border-[#fb7185]/60 flex items-center justify-center text-[#fb7185] font-mono-tech text-[10px] sm:text-xs font-extrabold"
                    animate={paused ? undefined : { scale: [1, 1.08, 1] }}
                    transition={{
                      duration: beatSec,
                      repeat: Infinity,
                      ease: "easeOut",
                    }}
                  >
                    BPM
                  </motion.div>
                </div>

                <div>
                  <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.08em] text-white/55">
                    Average HR
                  </span>
                  <span className="font-display font-extrabold text-4xl sm:text-6xl leading-none tracking-tight text-white tabular-nums">
                    {Math.round(animAvgHr)}
                  </span>
                </div>
              </div>

              <div>
                <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.08em] text-white/55">
                  Peak HR
                </span>
                <span className="font-display font-extrabold text-2xl sm:text-4xl leading-none text-white tabular-nums">
                  {Math.round(animPeakHr)}
                </span>
                {hr.peakHrKm != null && (
                  <span className="block font-mono-tech text-[10px] sm:text-[11px] font-semibold text-white/55 mt-0.5 tabular-nums">
                    km {hr.peakHrKm}
                  </span>
                )}
              </div>

              {hr.cadenceMean != null && (
                <div>
                  <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.08em] text-white/55">
                    Cadence
                  </span>
                  <span className="font-display font-extrabold text-2xl sm:text-4xl leading-none text-white tabular-nums">
                    {hr.cadenceMean}
                  </span>
                  <span className="block font-mono-tech text-[10px] sm:text-[11px] font-semibold text-white/55 mt-0.5">
                    {hr.cadenceUnit}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-wrap items-baseline gap-6 sm:gap-8">
              <div>
                <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.08em] text-white/55">
                  Average pace
                </span>
                <span className="font-display font-extrabold text-4xl sm:text-6xl leading-none text-white tabular-nums">
                  {data.effort.clockPaceLabel}
                </span>
              </div>
              {hr.cadenceMean != null && (
                <div>
                  <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.08em] text-white/55">
                    Cadence
                  </span>
                  <span className="font-display font-extrabold text-4xl sm:text-6xl leading-none text-white tabular-nums">
                    {hr.cadenceMean}{" "}
                    <span className="text-lg font-mono-tech text-white/60">
                      {hr.cadenceUnit}
                    </span>
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Flexible chart container fills remaining height without overflowing */}
        {hr.hasHr && svgPath.line ? (
          <div className="flex-1 min-h-[120px] max-h-[300px] w-full border border-[#2f3033] bg-[#0b090b] p-3 sm:p-4 flex flex-col gap-1.5">
            <svg
              viewBox="0 0 720 200"
              className="w-full flex-1 min-h-0 block"
              role="img"
              aria-label="Heart rate across distance"
            >
              <defs>
                <linearGradient id="wrappedHrGradV2" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#e11d48" stopOpacity="0.4" />
                  <stop offset="100%" stopColor="#e11d48" stopOpacity="0.02" />
                </linearGradient>
              </defs>
              {[48, 100, 152].map((y) => (
                <line
                  key={y}
                  x1="14"
                  x2="706"
                  y1={y}
                  y2={y}
                  stroke="rgba(255,255,255,0.08)"
                  strokeDasharray="4 4"
                />
              ))}
              <motion.path
                d={svgPath.area}
                fill="url(#wrappedHrGradV2)"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.6, delay: 0.25 }}
              />
              <motion.path
                d={svgPath.line}
                fill="none"
                stroke="#fb7185"
                strokeWidth={3}
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 1.0, delay: 0.08, ease: WRAPPED_EASE }}
              />
              <motion.circle
                cx={svgPath.peakX}
                cy={svgPath.peakY}
                r={5.5}
                fill="#ffffff"
                stroke="#e11d48"
                strokeWidth={2.5}
                initial={{ scale: 0, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ duration: 0.35, delay: 0.95 }}
              />
            </svg>
            <div className="shrink-0 flex items-center justify-between font-mono-tech text-[10px] sm:text-[11px] text-white/55 tabular-nums">
              <span>Start</span>
              <span>
                {hr.minHr}–{hr.maxHr} bpm
              </span>
              <span>{data.distanceLabel}</span>
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-[140px] max-h-[300px] w-full">
            <WrappedRouteMap
              segments={data.geometry.segments}
              metrics={data.metrics}
              colorMode="effort"
              variant="card"
              replayKey="hr-fallback"
            />
          </div>
        )}

        {/* Bottom HR legend + pacing note */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.25, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-wrap items-center justify-between gap-2.5 border-t border-white/15 pt-2.5 sm:pt-3 font-mono-tech text-[11px] sm:text-xs font-bold text-white"
        >
          <span className="text-white/80">
            {hr.hrDriftBpm != null
              ? hr.hrDriftBpm >= 3
                ? `End was +${hr.hrDriftBpm.toFixed(0)} bpm higher`
                : hr.hrDriftBpm <= -3
                  ? `End was ${hr.hrDriftBpm.toFixed(0)} bpm lower`
                  : "Steady from start to finish"
              : Math.abs(data.paceFadePct) <= 2
                ? "Even pacing start to finish"
                : data.paceFadePct > 0
                  ? `Slowed ${data.paceFadePct}% late`
                  : `Finished ${Math.abs(data.paceFadePct)}% faster`}
          </span>

          <div className="flex items-center gap-2">
            <span className="text-[10px] uppercase tracking-[0.08em] text-white/55">
              Easy
            </span>
            <div
              className="h-2 w-24 sm:w-36 border border-white/20"
              style={{ background: stopsToCssGradient(HR_STOPS) }}
            />
            <span className="text-[10px] uppercase tracking-[0.08em] text-white/55">
              Peak
            </span>
          </div>
        </motion.div>
      </div>
    </div>
  );
};
