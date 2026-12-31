import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WrappedRouteMap, type WrappedMapMarker } from "./WrappedRouteMap";
import { useKineticNumber, WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

/* ============================================================================
   ADAPTIVE MOUNTAIN SLIDE 1: ELEVATION SKYLINE & TOTAL VERTICAL GAIN
   ============================================================================ */
export const SlideElevationClimb: React.FC<{ data: WrappedInsightsData }> = ({ data }) => {
  const el = data.elevation;
  const uid = useId().replace(/:/g, "");
  const animatedGain = useKineticNumber(el.eleGainM, 1050, el.isMountain, 0);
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
    let acc = 0;
    let lastTs = performance.now();
    const duration = 1.55;
    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      acc = Math.min(duration, acc + dt);
      const t = acc / duration;
      setDrawT(1 - Math.pow(1 - t, 3));
      if (acc < duration) rafRef.current = window.requestAnimationFrame(tick);
    };
    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, [el]);

  if (!el.isMountain || el.profilePoints.length < 3) return null;

  const pts = el.profilePoints;
  const W = 820;
  const H = 250;
  const padX = 18;
  const padTop = 38;
  const padBottom = 26;
  const plotW = W - padX * 2;
  const plotH = H - padTop - padBottom;
  const baseY = H - padBottom;

  const coords = pts.map((p, idx) => ({
    x: padX + (idx / Math.max(1, pts.length - 1)) * plotW,
    y: padTop + (1 - p.normEle) * plotH,
    inClimb: p.inClimb,
    eleM: p.eleM,
  }));

  const visCount = Math.max(2, Math.round(coords.length * drawT));
  const visCoords = coords.slice(0, visCount);
  const fullLineD = visCoords
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const fullAreaD =
    visCoords.length >= 2
      ? `${fullLineD} L${visCoords[visCoords.length - 1].x.toFixed(1)},${baseY} L${visCoords[0].x.toFixed(1)},${baseY} Z`
      : "";

  // Extract highlighted steepest climb path segment
  const climbCoords = visCoords.filter((p) => p.inClimb);
  const climbD =
    climbCoords.length >= 2
      ? climbCoords.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")
      : "";
  const climbAreaD =
    climbCoords.length >= 2
      ? `${climbD} L${climbCoords[climbCoords.length - 1].x.toFixed(1)},${baseY} L${climbCoords[0].x.toFixed(1)},${baseY} Z`
      : "";

  // Locate summit point on profile
  let summitPt = coords[0];
  for (const c of coords) {
    if (c.eleM > summitPt.eleM) summitPt = c;
  }

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2.6rem+env(safe-area-inset-bottom,0px))] px-7 sm:px-14">
      <div className="max-w-4xl mx-auto w-full flex flex-col gap-1.5">
        <motion.p
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="font-mono-tech text-xs sm:text-sm font-bold uppercase tracking-[0.14em] text-[#f15007]"
        >
          Elevation gained
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 20, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
          className="font-display font-extrabold text-[clamp(3.4rem,15vw,7.8rem)] leading-[0.86] tracking-[-0.05em] text-[#f4efe2] tabular-nums"
        >
          +{Math.round(animatedGain)} m
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.18, ease: WRAPPED_EASE }}
          className="text-base sm:text-xl font-semibold text-[#f4efe2]/70"
        >
          {el.verticalLandmark}
        </motion.p>
      </div>

      {/* Self-drawing topographic skyline profile */}
      <div className="max-w-4xl mx-auto w-full flex-1 flex flex-col justify-center py-3">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-auto max-h-[42vh] overflow-visible"
          role="img"
          aria-label={`Elevation profile climbing ${el.eleGainM} meters up to ${el.summitEleM} meters`}
        >
          <defs>
            <linearGradient id={`eleGrad_${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f4efe2" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#f4efe2" stopOpacity="0.01" />
            </linearGradient>
            <linearGradient id={`climbGrad_${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f15007" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#f15007" stopOpacity="0.04" />
            </linearGradient>
          </defs>

          {/* Topographic contour guide hairlines */}
          {[0.25, 0.5, 0.75].map((f) => (
            <line
              key={f}
              x1={padX}
              x2={W - padX}
              y1={padTop + f * plotH}
              y2={padTop + f * plotH}
              stroke="rgba(244,239,226,0.08)"
              strokeWidth="1"
              strokeDasharray="4 6"
            />
          ))}

          <line
            x1={padX}
            y1={baseY}
            x2={W - padX}
            y2={baseY}
            stroke="rgba(244,239,226,0.18)"
            strokeWidth="1.25"
          />

          {fullAreaD && <path d={fullAreaD} fill={`url(#eleGrad_${uid})`} />}
          {climbAreaD && <path d={climbAreaD} fill={`url(#climbGrad_${uid})`} />}

          {fullLineD && (
            <path
              d={fullLineD}
              fill="none"
              stroke="rgba(244,239,226,0.6)"
              strokeWidth="3"
              strokeLinejoin="round"
            />
          )}
          {climbD && (
            <path
              d={climbD}
              fill="none"
              stroke="#f15007"
              strokeWidth="4.5"
              strokeLinejoin="round"
            />
          )}

          {/* Summit callout once drawn */}
          {drawT >= 0.88 && (
            <g>
              <line
                x1={summitPt.x}
                y1={summitPt.y}
                x2={summitPt.x}
                y2={baseY}
                stroke="rgba(241,80,7,0.45)"
                strokeWidth="1.5"
                strokeDasharray="3 4"
              />
              <circle
                cx={summitPt.x}
                cy={summitPt.y}
                r="5.5"
                fill="#f15007"
                stroke="#f4efe2"
                strokeWidth="2.2"
              />
              <text
                x={Math.max(padX + 74, Math.min(W - padX - 74, summitPt.x))}
                y={Math.max(18, summitPt.y - 14)}
                textAnchor="middle"
                fill="#f15007"
                fontSize="12"
                fontFamily="var(--font-mono-tech, monospace)"
                fontWeight="800"
                letterSpacing="0.08em"
              >
                SUMMIT · {el.summitEleM}M
              </text>
            </g>
          )}
        </svg>
      </div>

      <div className="max-w-4xl mx-auto w-full flex items-center justify-between font-mono-tech text-xs text-[#f4efe2]/55 tabular-nums">
        <span>Low {el.minEleM} m</span>
        <span>High {el.maxEleM} m</span>
      </div>
    </div>
  );
};

/* ============================================================================
   ADAPTIVE MOUNTAIN SLIDE 2: 3D TERRAIN SUMMIT & STEEPEST CLIMB ORBIT
   ============================================================================ */
const MOUNTAIN_FIT_PADDING = { top: 96, bottom: 220, left: 48, right: 48 };

export const SlideMountain3D: React.FC<{
  data: WrappedInsightsData;
  paused: boolean;
}> = ({ data, paused }) => {
  const el = data.elevation;
  const climb = el.steepestClimb;

  const markers = useMemo<WrappedMapMarker[]>(() => {
    if (!el.isMountain) return [];
    const list: WrappedMapMarker[] = [
      {
        id: "summit",
        idx: el.summitIdx,
        label: "Summit",
        value: `${el.summitEleM} m`,
        color: "#f15007",
        textColor: "#090909",
      },
    ];
    return list;
  }, [el.isMountain, el.summitIdx, el.summitEleM]);

  const focusCamera = useMemo(() => {
    if (!climb) return null;
    const idxs: number[] = [];
    for (let i = climb.startIdx; i <= climb.endIdx; i++) idxs.push(i);
    return {
      segIndices: idxs,
      pitch: 62,
      bearing: -24,
      maxZoom: 14.4,
      durationMs: 1100,
    };
  }, [climb]);

  if (!el.isMountain || !climb) return null;

  const climbKm = (climb.lengthM / 1000).toFixed(1);
  const heroText =
    climb.maxGradePct >= 10
      ? `${climb.maxGradePct}% max grade`
      : `+${climb.gainM} m climb`;

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0c1017]">
      <WrappedRouteMap
        segments={data.geometry.segments}
        isTrack={false}
        metrics={data.metrics}
        colorMode="effort"
        variant="interactive"
        basemap="dark"
        bgHex="#0c1017"
        enableTerrain
        terrainExaggeration={1.55}
        cameraMotion="orbit"
        initialPitch={62}
        initialBearing={-22}
        fitPadding={MOUNTAIN_FIT_PADDING}
        highlightMask={climb.mask}
        highlightColor="#f15007"
        focusCamera={focusCamera}
        markers={markers}
        paused={paused}
        className="border-0"
      />

      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-7 sm:px-14 pt-24 pb-[calc(2.4rem+env(safe-area-inset-bottom,0px))]"
        style={{
          background:
            "linear-gradient(to top, rgba(12,16,23,0.96) 30%, rgba(12,16,23,0.52) 68%, rgba(12,16,23,0) 100%)",
        }}
      >
        <div className="max-w-4xl mx-auto flex flex-col gap-1.5">
          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: WRAPPED_EASE }}
            className="font-mono-tech text-xs sm:text-sm font-bold uppercase tracking-[0.14em] text-[#f15007]"
          >
            Biggest climb · 3D terrain
          </motion.p>

          <motion.h2
            initial={{ opacity: 0, y: 20, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
            className="font-display font-extrabold text-[clamp(2.8rem,12vw,6.2rem)] leading-[0.88] tracking-[-0.045em] text-[#f4efe2] tabular-nums"
          >
            {heroText}
          </motion.h2>

          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.18, ease: WRAPPED_EASE }}
            className="text-base sm:text-xl font-semibold text-[#f4efe2]/80 tabular-nums"
          >
            {climbKm} km at {climb.avgGradePct}% average grade (+{climb.gainM} m)
          </motion.p>
        </div>
      </div>
    </div>
  );
};
