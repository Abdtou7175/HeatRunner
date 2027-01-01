import React, { useEffect, useState } from "react";

export const WRAPPED_SPRING = {
  type: "spring" as const,
  stiffness: 340,
  damping: 30,
  mass: 0.9,
};

export const WRAPPED_EASE = [0.16, 1, 0.3, 1] as const;

export const RibbonScaleLegend: React.FC<{
  title?: string;
  leftLabel: string;
  rightLabel: string;
  gradient: string;
  tone?: "dark" | "light";
  className?: string;
}> = ({ title, leftLabel, rightLabel, gradient, tone = "dark", className = "" }) => {
  const isLight = tone === "light";
  return (
    <div
      className={`inline-flex items-center gap-2 font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.08em] ${
        isLight ? "text-[#090909]/85" : "text-white/80"
      } ${className}`}
    >
      {title && (
        <>
          <span className={isLight ? "text-[#090909]" : "text-white"}>{title}</span>
          <span aria-hidden="true" className="opacity-45">
            ·
          </span>
        </>
      )}
      <span className="opacity-80">{leftLabel}</span>
      <span
        aria-hidden="true"
        className={`w-24 sm:w-32 h-2.5 shrink-0 border ${
          isLight ? "border-black/35" : "border-white/25"
        }`}
        style={{ background: gradient }}
      />
      <span className="opacity-80">{rightLabel}</span>
    </div>
  );
};

/**
 * Delta-time animated counter so numbers roll up identically on 60Hz, 120Hz, 144Hz, and 180Hz+ displays.
 */
export function useKineticNumber(
  target: number,
  durationMs = 820,
  enabled = true,
  from = 0
): number {
  const [val, setVal] = useState(enabled ? from : target);

  useEffect(() => {
    if (!enabled) {
      setVal(target);
      return;
    }
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      setVal(target);
      return;
    }

    let rafId = 0;
    const startTs = performance.now();
    const tick = (ts: number) => {
      const elapsed = ts - startTs;
      const t = Math.max(0, Math.min(1, elapsed / Math.max(100, durationMs)));
      // Smooth expo-out settle
      const eased = t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
      setVal(from + (target - from) * eased);
      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [target, durationMs, enabled, from]);

  return val;
}
