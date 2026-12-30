import { useEffect, useState } from "react";

export const WRAPPED_SPRING = {
  type: "spring" as const,
  stiffness: 340,
  damping: 30,
  mass: 0.9,
};

export const WRAPPED_EASE = [0.16, 1, 0.3, 1] as const;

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
