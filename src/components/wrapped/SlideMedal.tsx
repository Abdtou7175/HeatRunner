import React, { useId, useMemo } from "react";
import { motion } from "motion/react";
import type { DisciplineMode } from "../../types/telemetry";
import { computeRunMedal, type MedalEmblemKind } from "../../utils/wrappedMedal";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

const MedalGlyph: React.FC<{ kind: MedalEmblemKind; stroke: string; accent: string }> = ({
  kind,
  stroke,
  accent,
}) => {
  switch (kind) {
    case "peak":
      return (
        <g>
          <path d="M58 122 L100 56 L142 122 Z" fill="none" stroke={stroke} strokeWidth="3.5" />
          <path d="M77 122 L100 84 L123 122" fill="none" stroke={accent} strokeWidth="3.5" />
          <line x1="100" y1="42" x2="100" y2="56" stroke={accent} strokeWidth="3" />
        </g>
      );
    case "loop_record":
      return (
        <g>
          <circle cx="100" cy="100" r="34" fill="none" stroke={stroke} strokeWidth="3.5" strokeDasharray="160 55" />
          <polygon points="100,60 110,82 134,82 115,96 122,118 100,104 78,118 85,96 66,82 90,82" fill={accent} />
        </g>
      );
    case "heatproof":
      return (
        <g>
          <circle cx="100" cy="100" r="22" fill={accent} />
          <circle cx="100" cy="100" r="34" fill="none" stroke={stroke} strokeWidth="2.5" strokeDasharray="6 6" />
          {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
            <line
              key={deg}
              x1="100"
              y1="52"
              x2="100"
              y2="62"
              stroke={stroke}
              strokeWidth="3"
              transform={`rotate(${deg} 100 100)`}
            />
          ))}
        </g>
      );
    case "race_shaver":
      return (
        <g>
          <circle cx="100" cy="104" r="32" fill="none" stroke={stroke} strokeWidth="3.5" />
          <line x1="90" y1="62" x2="110" y2="62" stroke={stroke} strokeWidth="3.5" />
          <line x1="100" y1="62" x2="100" y2="72" stroke={stroke} strokeWidth="3.5" />
          <line x1="100" y1="104" x2="120" y2="86" stroke={accent} strokeWidth="4" />
          <circle cx="100" cy="104" r="4.5" fill={accent} />
        </g>
      );
    case "wind_breaker":
      return (
        <g>
          <path d="M58 84 L120 84 L106 70" fill="none" stroke={accent} strokeWidth="3.5" />
          <path d="M52 100 L142 100 L126 84" fill="none" stroke={stroke} strokeWidth="3.8" />
          <path d="M64 116 L128 116 L114 130" fill="none" stroke={accent} strokeWidth="3.5" />
        </g>
      );
    case "climber":
      return (
        <g>
          <polyline points="56,124 74,124 74,106 94,106 94,88 114,88 114,70 144,70" fill="none" stroke={stroke} strokeWidth="3.5" />
          <polyline points="118,58 144,58 144,84" fill="none" stroke={accent} strokeWidth="3" />
        </g>
      );
    case "negative_split":
      return (
        <g>
          <polyline points="58,124 96,112 140,68" fill="none" stroke={accent} strokeWidth="4.2" />
          <polyline points="120,68 140,68 140,88" fill="none" stroke={accent} strokeWidth="4" />
          <line x1="58" y1="124" x2="142" y2="124" stroke={stroke} strokeWidth="2" strokeOpacity="0.45" />
        </g>
      );
    case "metronome":
      return (
        <g>
          <polyline points="52,102 74,102 84,72 98,128 112,84 122,102 148,102" fill="none" stroke={accent} strokeWidth="4" strokeLinejoin="miter" />
          <line x1="56" y1="126" x2="144" y2="126" stroke={stroke} strokeWidth="2" strokeOpacity="0.35" />
        </g>
      );
    case "long_haul":
      return (
        <g>
          <polygon points="100,56 112,100 100,144 88,100" fill="none" stroke={stroke} strokeWidth="3" />
          <polygon points="100,56 112,100 100,92" fill={accent} />
          <line x1="58" y1="100" x2="142" y2="100" stroke={stroke} strokeWidth="2" strokeOpacity="0.55" />
          <circle cx="100" cy="100" r="5" fill={stroke} />
        </g>
      );
    case "track_oval":
      return (
        <g>
          <rect x="56" y="76" width="88" height="48" rx="24" fill="none" stroke={stroke} strokeWidth="3.5" />
          <rect x="68" y="86" width="64" height="28" rx="14" fill="none" stroke={accent} strokeWidth="3" />
        </g>
      );
    case "momentum":
      return (
        <g>
          <polyline points="64,122 100,86 136,122" fill="none" stroke={stroke} strokeWidth="3.5" />
          <polyline points="64,98 100,62 136,98" fill="none" stroke={accent} strokeWidth="4" />
        </g>
      );
    default:
      return (
        <g>
          <rect x="68" y="68" width="64" height="64" fill="none" stroke={stroke} strokeWidth="3.2" transform="rotate(45 100 100)" />
          <polyline points="82,101 95,114 120,86" fill="none" stroke={accent} strokeWidth="4.2" />
        </g>
      );
  }
};

export const SlideMedal: React.FC<{
  data: WrappedInsightsData;
  mode: DisciplineMode;
}> = ({ data, mode }) => {
  const uid = useId().replace(/:/g, "");
  const medal = useMemo(() => computeRunMedal(data, mode), [data, mode]);

  const dialTicks = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < 36; i++) out.push(i * 10);
    return out;
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col items-center justify-between gap-4 sm:gap-6 pt-[calc(5rem+env(safe-area-inset-top,0px))] pb-[calc(2.4rem+env(safe-area-inset-bottom,0px))] px-7 sm:px-14">
      <div className="max-w-3xl mx-auto w-full text-center flex flex-col items-center gap-1 shrink-0">
        <motion.p
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="font-mono-tech text-xs sm:text-sm font-bold uppercase tracking-[0.16em]"
          style={{ color: medal.accentHex }}
        >
          Medal earned
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 18, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
          className="font-display font-extrabold text-[clamp(2.2rem,8.5vw,4.4rem)] leading-[1.02] tracking-[-0.04em] text-[#f4efe2]"
        >
          {medal.title}
        </motion.h2>
      </div>

      {/* Precision-milled Swiss architectural finisher medallion (strictly bounded inside viewBox) */}
      <div className="flex-1 min-h-0 flex items-center justify-center w-full py-2">
        <motion.div
          initial={{ opacity: 0, scale: 0.76, rotateY: -36 }}
          animate={{ opacity: 1, scale: 1, rotateY: 0 }}
          transition={{
            duration: 0.85,
            delay: 0.16,
            ease: WRAPPED_EASE,
          }}
          style={{ perspective: 900 }}
          className="relative flex items-center justify-center h-full max-h-[38vh]"
        >
          <motion.div
            animate={{ rotateZ: [0, 1.2, -1.2, 0] }}
            transition={{ duration: 7.5, repeat: Infinity, ease: "easeInOut" }}
            className="relative h-full w-auto max-w-[min(56vw,210px)] sm:max-w-[235px] aspect-[200/218]"
          >
            <svg
              viewBox="0 0 200 218"
              className="w-full h-full block"
              role="img"
              aria-label={`${medal.title} finisher medal`}
            >
              <defs>
                <linearGradient id={`rim_${uid}`} x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor={medal.metalHex} />
                  <stop offset="48%" stopColor="#fff8e8" stopOpacity="0.92" />
                  <stop offset="100%" stopColor={medal.metalDarkHex} />
                </linearGradient>
                <linearGradient id={`face_${uid}`} x1="0" y1="0" x2="0.9" y2="1">
                  <stop offset="0%" stopColor="#1b1c22" />
                  <stop offset="55%" stopColor="#0f1014" />
                  <stop offset="100%" stopColor="#090a0d" />
                </linearGradient>
                <linearGradient id={`sheen_${uid}`} x1="0" y1="0" x2="1" y2="0.3">
                  <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
                  <stop offset="50%" stopColor="#ffffff" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
                </linearGradient>
                <clipPath id={`clip_${uid}`}>
                  <polygon points="100,22 165,49 192,114 165,179 100,206 35,179 8,114 35,49" />
                </clipPath>
              </defs>

              {/* Top ribbon hanger bar cleanly inside viewBox */}
              <rect
                x="76"
                y="6"
                width="48"
                height="9"
                fill="none"
                stroke={`url(#rim_${uid})`}
                strokeWidth="2.5"
              />
              <rect
                x="84"
                y="9"
                width="32"
                height="3"
                fill={medal.accentHex}
              />

              {/* Medallion body shifted down by +14px so hanger never clips */}
              <g transform="translate(0, 14)">
                {/* Outer machined octagon rim */}
                <polygon
                  points="100,8 165,35 192,100 165,165 100,192 35,165 8,100 35,35"
                  fill={`url(#face_${uid})`}
                  stroke={`url(#rim_${uid})`}
                  strokeWidth="4.5"
                />

                {/* Inner bezel ring */}
                <circle
                  cx="100"
                  cy="100"
                  r="76"
                  fill="none"
                  stroke={medal.metalHex}
                  strokeOpacity="0.35"
                  strokeWidth="1.25"
                />

                {/* 36 machined dial ticks */}
                {dialTicks.map((deg) => (
                  <line
                    key={deg}
                    x1="100"
                    y1="26"
                    x2="100"
                    y2={deg % 90 === 0 ? "34" : "30"}
                    stroke={deg % 90 === 0 ? medal.accentHex : medal.metalHex}
                    strokeOpacity={deg % 90 === 0 ? "0.95" : "0.35"}
                    strokeWidth={deg % 90 === 0 ? "2" : "1"}
                    transform={`rotate(${deg} 100 100)`}
                  />
                ))}

                {/* Center bespoke geometric emblem */}
                <MedalGlyph
                  kind={medal.kind}
                  stroke={medal.metalHex}
                  accent={medal.accentHex}
                />

                {/* Engraved bottom stamp inside medallion */}
                <text
                  x="100"
                  y="156"
                  textAnchor="middle"
                  fill={medal.metalHex}
                  fillOpacity="0.78"
                  fontSize="8.5"
                  fontFamily="var(--font-mono-tech, monospace)"
                  fontWeight="700"
                  letterSpacing="0.14em"
                >
                  {medal.engravedStat}
                </text>
              </g>

              {/* Sweeping metallic light reflection across the machined face */}
              <g clipPath={`url(#clip_${uid})`}>
                <motion.rect
                  x="-110"
                  y="-10"
                  width="70"
                  height="250"
                  fill={`url(#sheen_${uid})`}
                  transform="rotate(24 100 114)"
                  initial={{ x: -120 }}
                  animate={{ x: 260 }}
                  transition={{
                    duration: 1.5,
                    delay: 0.65,
                    ease: "easeInOut",
                  }}
                />
              </g>
            </svg>
          </motion.div>
        </motion.div>
      </div>

      {/* Grounded explanation + tier stamp */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, delay: 0.42, ease: WRAPPED_EASE }}
        className="max-w-xl mx-auto w-full text-center flex flex-col items-center gap-2 shrink-0"
      >
        <span
          className="font-mono-tech text-[11px] font-bold uppercase tracking-[0.14em] px-3 py-1 border"
          style={{
            color: medal.metalHex,
            borderColor: `${medal.metalHex}44`,
          }}
        >
          {medal.tierLabel}
        </span>

        <p className="text-base sm:text-xl font-semibold text-[#f4efe2]/85 leading-snug">
          {medal.reason}
        </p>
      </motion.div>
    </div>
  );
};
