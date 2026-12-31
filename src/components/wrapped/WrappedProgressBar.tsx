import React, { useEffect, useRef } from "react";

interface WrappedProgressBarProps {
  total: number;
  currentIndex: number;
  durationSec: number;
  paused: boolean;
  /** Unique key per slide entry / replay so the bar resets cleanly */
  slideKey: string;
  /** Contrasting ink color matching the active slide background */
  isLightSlide: boolean;
  onJumpTo: (index: number) => void;
  onComplete: () => void;
}

/**
 * Zero-re-render delta-time rAF progress bar.
 * Mutates only the active segment's GPU transform (`scaleX`) directly via DOM ref,
 * keeping 60/120/144/180Hz+ playback silk-smooth without re-rendering slides.
 */
export const WrappedProgressBar: React.FC<WrappedProgressBarProps> = ({
  total,
  currentIndex,
  durationSec,
  paused,
  slideKey,
  isLightSlide,
  onJumpTo,
  onComplete,
}) => {
  const barRefs = useRef<Array<HTMLDivElement | null>>([]);
  const progressRef = useRef(0);
  const pausedRef = useRef(paused);
  const onCompleteRef = useRef(onComplete);
  const completedRef = useRef(false);

  pausedRef.current = paused;
  onCompleteRef.current = onComplete;

  useEffect(() => {
    progressRef.current = 0;
    completedRef.current = false;

    const isLast = currentIndex >= total - 1 || durationSec >= 900;
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    // Explicitly synchronize EVERY segment so jumping backward never leaves a prior DOM mutation stuck at 1
    for (let i = 0; i < total; i++) {
      const el = barRefs.current[i];
      if (!el) continue;
      if (i < currentIndex) el.style.transform = "scaleX(1)";
      else if (i > currentIndex) el.style.transform = "scaleX(0)";
      else el.style.transform = isLast || prefersReduced ? "scaleX(1)" : "scaleX(0)";
    }

    if (isLast) {
      progressRef.current = 1;
      return;
    }
    if (prefersReduced) return;

    let rafId = 0;
    let lastTs = performance.now();

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;

      if (!pausedRef.current && !completedRef.current) {
        const next = Math.min(1, progressRef.current + dt / Math.max(0.5, durationSec));
        progressRef.current = next;
        const activeEl = barRefs.current[currentIndex];
        if (activeEl) {
          activeEl.style.transform = `scaleX(${next.toFixed(4)})`;
        }
        if (next >= 1) {
          completedRef.current = true;
          onCompleteRef.current();
          return;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [slideKey, currentIndex, total, durationSec]);

  const trackBg = isLightSlide ? "bg-black/15" : "bg-white/22";
  const fillBg = isLightSlide ? "bg-[#090909]" : "bg-white";

  return (
    <div
      className="flex items-center gap-1.5 w-full"
      role="tablist"
      aria-label="Run Wrapped progress"
    >
      {Array.from({ length: total }).map((_, idx) => {
        const isPast = idx < currentIndex;
        const isCurrent = idx === currentIndex;
        return (
          <button
            key={idx}
            type="button"
            role="tab"
            aria-selected={isCurrent}
            aria-label={`Slide ${idx + 1} of ${total}`}
            onClick={(e) => {
              e.stopPropagation();
              onJumpTo(idx);
            }}
            className="flex-1 py-2.5 -my-2.5 cursor-pointer focus-visible:outline-none"
          >
            <div className={`w-full h-[3px] ${trackBg} overflow-hidden relative`}>
              <div
                ref={(el) => {
                  barRefs.current[idx] = el;
                }}
                className={`h-full w-full ${fillBg} origin-left will-change-transform`}
                style={{ transform: `scaleX(${isPast ? 1 : 0})` }}
              />
            </div>
          </button>
        );
      })}
    </div>
  );
};
