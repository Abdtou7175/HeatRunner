import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import type {
  DisciplineMode,
  HeatAcclimatizationReport,
  HourlyWeatherPoint,
  RouteSegment,
  SimulateResponse,
} from "../../types/telemetry";
import {
  computeWrappedInsights,
  getSkipWrappedAuto,
  setSkipWrappedAuto,
} from "../../utils/wrappedInsights";
import { SlideEffort } from "./SlideEffort";
import { SlideFinale } from "./SlideFinale";
import { SlideFitness } from "./SlideFitness";
import { SlideIntro } from "./SlideIntro";
import { SlideMapShowcase } from "./SlideMapShowcase";
import { SlideVo2Trends } from "./SlideVo2Trends";
import { WrappedFluidCanvas } from "./WrappedFluidCanvas";
import { WrappedProgressBar } from "./WrappedProgressBar";
import { WRAPPED_EASE } from "./WrappedUI";

interface RunWrappedOverlayProps {
  open: boolean;
  routeName: string;
  rawSegments: RouteSegment[];
  simData: SimulateResponse | null;
  hourlyWeather: HourlyWeatherPoint[];
  dateIso: string;
  startHour: number;
  targetSpeedMs: number;
  mode: DisciplineMode;
  acclimReport: HeatAcclimatizationReport | null;
  activeStravaActivityId: string | null;
  onClose: () => void;
  onShareCard: () => void;
}

const TOTAL_SLIDES = 8;
// Duration (seconds) each slide auto-advances; Slide 8 (index 7) rests cleanly
const SLIDE_DURATIONS_SEC = [6.0, 7.5, 9.0, 8.0, 9.5, 9.0, 8.5, 999];

function formatDateBadge(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  const parsed = new Date(`${iso}T12:00:00`);
  if (!Number.isFinite(parsed.getTime())) return iso;
  return parsed.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

interface SlidePalette {
  bg: string;
  waveA: string;
  waveB: string;
  glowA: string;
  glowB: string;
  glowOpacity: number;
  intensity: number;
  isLight: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class WrappedErrorBoundary extends React.Component<
  { onClose: () => void; children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch() {
    // Prevent slide rendering errors from crashing the dashboard underneath
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-full w-full flex flex-col items-center justify-center px-6 text-center gap-4">
          <p className="font-display font-extrabold text-2xl sm:text-3xl text-white">
            Something hiccuped on this slide.
          </p>
          <p className="text-sm sm:text-base text-white/75 max-w-sm">
            Your run data is safe on the main dashboard.
          </p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false });
              this.props.onClose();
            }}
            className="min-h-[44px] px-5 bg-[#f8521e] text-[#090909] font-display text-sm font-extrabold cursor-pointer hover:opacity-90 transition-opacity"
          >
            Back to Dashboard
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export const RunWrappedOverlay: React.FC<RunWrappedOverlayProps> = ({
  open,
  routeName,
  rawSegments,
  simData,
  hourlyWeather,
  dateIso,
  startHour,
  targetSpeedMs,
  mode,
  acclimReport,
  activeStravaActivityId,
  onClose,
  onShareCard,
}) => {
  const [slideIdx, setSlideIdx] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [progress, setProgress] = useState(0);
  const [manualPaused, setManualPaused] = useState(false);
  const [skipAuto, setSkipAuto] = useState(() =>
    typeof window !== "undefined" ? getSkipWrappedAuto() : false
  );

  const progressRef = useRef(0);
  const pointerDownRef = useRef<{ x: number; y: number; ts: number; interactiveTarget: boolean } | null>(
    null
  );

  // Never auto-pause on hover, map interaction, or press-and-hold — only explicit Pause / Space
  const isPaused = manualPaused;

  // Compute all real-data insights cleanly once per route/report update
  const insights = useMemo(() => {
    if (!simData || simData.segments.length < 2) return null;
    return computeWrappedInsights({
      routeName,
      rawSegments,
      simData,
      hourlyWeather,
      dateIso,
      startHour,
      targetSpeedMs,
      mode,
      acclimReport,
      activeStravaActivityId,
    });
  }, [
    simData,
    routeName,
    rawSegments,
    hourlyWeather,
    dateIso,
    startHour,
    targetSpeedMs,
    mode,
    acclimReport,
    activeStravaActivityId,
  ]);

  const dateLabel = useMemo(() => formatDateBadge(dateIso), [dateIso]);

  // Reset to Slide 1 each time overlay opens
  useEffect(() => {
    if (open) {
      setSlideIdx(0);
      setDirection(1);
      setProgress(0);
      progressRef.current = 0;
      setManualPaused(false);
    }
  }, [open, routeName]);

  // Lock background page scroll while story is open
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const goToSlide = useCallback((nextIdx: number, dir?: 1 | -1) => {
    const clamped = Math.max(0, Math.min(TOTAL_SLIDES - 1, nextIdx));
    setSlideIdx((prev) => {
      setDirection(dir ?? (clamped >= prev ? 1 : -1));
      return clamped;
    });
    progressRef.current = 0;
    setProgress(0);
  }, []);

  const goNext = useCallback(() => {
    setSlideIdx((prev) => {
      if (prev >= TOTAL_SLIDES - 1) return prev;
      setDirection(1);
      progressRef.current = 0;
      setProgress(0);
      return prev + 1;
    });
  }, []);

  const goPrev = useCallback(() => {
    setSlideIdx((prev) => {
      if (prev <= 0) {
        progressRef.current = 0;
        setProgress(0);
        return 0;
      }
      setDirection(-1);
      progressRef.current = 0;
      setProgress(0);
      return prev - 1;
    });
  }, []);

  // Delta-time rAF story progress loop (scales natively across 60/120/144/180Hz+)
  useEffect(() => {
    if (!open || !insights) return;
    if (slideIdx >= TOTAL_SLIDES - 1) {
      progressRef.current = 1;
      setProgress(1);
      return;
    }
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced || isPaused) return;

    const duration = SLIDE_DURATIONS_SEC[slideIdx] ?? 7.5;
    let lastTs = performance.now();
    let rafId = 0;

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      const next = progressRef.current + dt / duration;
      if (next >= 1) {
        goNext();
        return;
      }
      progressRef.current = next;
      setProgress(next);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [open, insights, slideIdx, isPaused, goNext]);

  // Keyboard navigation
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === " " || e.code === "Space") {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "BUTTON" || tag === "INPUT") return;
        e.preventDefault();
        setManualPaused((p) => !p);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, goNext, goPrev]);

  const isInteractiveTarget = (el: EventTarget | null) => {
    if (!(el instanceof Element)) return false;
    return Boolean(el.closest("button, a, input, label, [role='tab'], [role='radio']"));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    pointerDownRef.current = {
      x: e.clientX,
      y: e.clientY,
      ts: performance.now(),
      interactiveTarget: isInteractiveTarget(e.target),
    };
  };

  const handlePointerMove = () => {
    // Keep swipe tracking passive; never auto-pause on movement
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerDownRef.current;
    pointerDownRef.current = null;

    if (!start || start.interactiveTarget) return;

    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    // Horizontal swipe navigation
    if (absX > 52 && absX > absY * 1.25) {
      if (dx < 0) goNext();
      else goPrev();
      return;
    }

    // Tap left/right zones (avoid accidentally advancing past slide 7)
    if (absX < 18 && absY < 18 && performance.now() - start.ts < 350) {
      const ratio = e.clientX / Math.max(1, window.innerWidth);
      if (ratio < 0.28) goPrev();
      else if (slideIdx < TOTAL_SLIDES - 1) goNext();
    }
  };

  const handleToggleSkipAuto = () => {
    setSkipAuto((prev) => {
      const next = !prev;
      setSkipWrappedAuto(next);
      return next;
    });
  };

  // Cohesive HeatRunner editorial palettes matching the real map & poster card
  const palette: SlidePalette = useMemo(() => {
    const accent = insights?.archetype.accentHex ?? "#f8521e";
    switch (slideIdx) {
      case 0:
        return {
          bg: "#0c0d10",
          waveA: "#f8521e",
          waveB: "#e4daad",
          glowA: "#f8521e",
          glowB: "#1e293b",
          glowOpacity: 0.22,
          intensity: 0.1,
          isLight: false,
        };
      case 1:
        return {
          bg: "#0f1014",
          waveA: "#f59e0b",
          waveB: "#f8521e",
          glowA: "#f59e0b",
          glowB: "#7c2d12",
          glowOpacity: 0.22,
          intensity: 0.09,
          isLight: false,
        };
      case 2:
        return {
          bg: "#0a0c12",
          waveA: "#f8521e",
          waveB: "#e4daad",
          glowA: "#f8521e",
          glowB: "#7c2d12",
          glowOpacity: 0.22,
          intensity: 0.09,
          isLight: false,
        };
      case 3:
        return {
          bg: "#0e0a0d",
          waveA: "#e11d48",
          waveB: "#fb7185",
          glowA: "#be123c",
          glowB: "#4c0519",
          glowOpacity: 0.26,
          intensity: 0.1,
          isLight: false,
        };
      case 4:
        return {
          bg: "#0a0c12",
          waveA: "#38bdf8",
          waveB: "#ef4444",
          glowA: "#0284c7",
          glowB: "#b91c1c",
          glowOpacity: 0.2,
          intensity: 0.09,
          isLight: false,
        };
      case 5:
        return {
          bg: "#0c0f16",
          waveA: "#f8521e",
          waveB: "#38bdf8",
          glowA: "#f8521e",
          glowB: "#1d4ed8",
          glowOpacity: 0.2,
          intensity: 0.08,
          isLight: false,
        };
      case 6:
        return {
          bg: "#f7f5f0",
          waveA: "#f8521e",
          waveB: "#fb923c",
          glowA: "#fed7aa",
          glowB: "#e4daad",
          glowOpacity: 0.25,
          intensity: 0.08,
          isLight: true,
        };
      default:
        return {
          bg: "#0a0b0d",
          waveA: accent,
          waveB: "#e4daad",
          glowA: accent,
          glowB: "#1e293b",
          glowOpacity: 0.22,
          intensity: 0.1,
          isLight: false,
        };
    }
  }, [slideIdx, insights?.archetype.accentHex]);

  const topTextClass = palette.isLight ? "text-[#0a0a0a]" : "text-white";
  const topBtnClass = palette.isLight
    ? "border-[#0a0a0a]/25 bg-[#0a0a0a]/[0.07] text-[#0a0a0a] hover:bg-[#0a0a0a]/15"
    : "border-white/25 bg-white/10 text-white hover:bg-white/20";

  const slideVariants = {
    enter: (dir: 1 | -1) => ({
      opacity: 0,
      x: dir > 0 ? 48 : -48,
      scale: 0.985,
    }),
    center: {
      opacity: 1,
      x: 0,
      scale: 1,
    },
    exit: (dir: 1 | -1) => ({
      opacity: 0,
      x: dir > 0 ? -42 : 42,
      scale: 0.985,
    }),
  };

  return (
    <AnimatePresence>
      {open && insights && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Run Wrapped interactive story"
          initial={{ opacity: 0, clipPath: "inset(0% 0% 100% 0%)" }}
          animate={{ opacity: 1, clipPath: "inset(0% 0% 0% 0%)" }}
          exit={{ opacity: 0, clipPath: "inset(100% 0% 0% 0%)" }}
          transition={{ duration: 0.42, ease: WRAPPED_EASE }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="fixed inset-0 z-50 h-dvh w-screen overflow-hidden touch-pan-y"
          style={{
            backgroundColor: palette.bg,
            paddingTop: "env(safe-area-inset-top, 0px)",
            paddingBottom: "env(safe-area-inset-bottom, 0px)",
          }}
        >
          {/* Real-time 60/120/144/180Hz+ fluid dynamics canvas */}
          <WrappedFluidCanvas
            bgHex={palette.bg}
            waveColorA={palette.waveA}
            waveColorB={palette.waveB}
            glowColorA={palette.glowA}
            glowColorB={palette.glowB}
            glowOpacity={palette.glowOpacity}
            intensity={palette.intensity}
            windFromDeg={insights.windFromDeg}
            windSpeedMs={insights.windMeanMs}
            wbgtC={insights.wbgtMeanC}
            avgHrBpm={insights.hr.avgHr}
            paused={isPaused}
          />

          {/* Top Chrome: Segmented Progress Bar + Pause + Clean "Dashboard →" exit */}
          <header className="absolute top-0 left-0 right-0 z-30 px-4 sm:px-8 pt-[calc(0.55rem+env(safe-area-inset-top,0px))] flex flex-col gap-1.5 max-w-6xl mx-auto pointer-events-none">
            <div className="pointer-events-auto">
              <WrappedProgressBar
                total={TOTAL_SLIDES}
                currentIndex={slideIdx}
                progress={progress}
                isLightSlide={palette.isLight}
                onJumpTo={(idx) => goToSlide(idx)}
              />
            </div>

            <div className="flex items-center justify-between gap-3 pointer-events-auto">
              <div className={`flex items-center gap-2 font-display font-extrabold text-sm ${topTextClass}`}>
                <span
                  className="h-2.5 w-2.5 shrink-0"
                  style={{
                    backgroundColor: palette.isLight ? "#0a0a0a" : "#f8521e",
                  }}
                  aria-hidden="true"
                />
                <span>HeatRunner</span>
                <span className="font-mono-tech text-[11px] font-bold opacity-65 tabular-nums ml-1">
                  {slideIdx + 1}/{TOTAL_SLIDES}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {slideIdx < TOTAL_SLIDES - 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setManualPaused((p) => !p);
                    }}
                    aria-label={isPaused ? "Resume story" : "Pause story"}
                    className={`min-h-[38px] sm:min-h-[32px] min-w-[38px] sm:min-w-[32px] inline-flex items-center justify-center border cursor-pointer transition-colors ${topBtnClass}`}
                  >
                    {isPaused ? (
                      <Play className="w-3.5 h-3.5 fill-current" />
                    ) : (
                      <Pause className="w-3.5 h-3.5 fill-current" />
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose();
                  }}
                  className={`min-h-[38px] sm:min-h-[32px] px-3 inline-flex items-center gap-1.5 border font-mono-tech text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${topBtnClass}`}
                >
                  <span>Dashboard</span>
                  <ArrowRight className="w-3.5 h-3.5 shrink-0" strokeWidth={2.5} />
                  <span className="hidden sm:inline opacity-55 text-[10px] ml-0.5">ESC</span>
                </button>
              </div>
            </div>
          </header>

          {/* Desktop subtle side arrow buttons */}
          <button
            type="button"
            aria-label="Previous slide"
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            disabled={slideIdx === 0}
            className={`hidden lg:flex fixed left-5 top-1/2 -translate-y-1/2 z-30 w-11 h-11 items-center justify-center border cursor-pointer disabled:opacity-20 disabled:cursor-not-allowed transition-colors ${topBtnClass}`}
          >
            <ChevronLeft className="w-5 h-5" strokeWidth={2.5} />
          </button>

          <button
            type="button"
            aria-label="Next slide"
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            disabled={slideIdx === TOTAL_SLIDES - 1}
            className={`hidden lg:flex fixed right-5 top-1/2 -translate-y-1/2 z-30 w-11 h-11 items-center justify-center border cursor-pointer disabled:opacity-20 disabled:cursor-not-allowed transition-colors ${topBtnClass}`}
          >
            <ChevronRight className="w-5 h-5" strokeWidth={2.5} />
          </button>

          {/* Animated Slide Stage */}
          <div className="relative z-10 h-full w-full">
            <WrappedErrorBoundary onClose={onClose}>
              <AnimatePresence mode="wait" custom={direction}>
                <motion.div
                  key={slideIdx}
                  custom={direction}
                  variants={slideVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{ duration: 0.34, ease: WRAPPED_EASE }}
                  className="h-full w-full"
                >
                  {slideIdx === 0 && (
                    <SlideIntro
                      data={insights}
                      dateLabel={dateLabel}
                      paused={isPaused}
                      onStart={goNext}
                    />
                  )}
                  {slideIdx === 1 && (
                    <SlideEffort data={insights} mode={mode} />
                  )}
                  {slideIdx === 2 && (
                    <SlideMapShowcase
                      kind="unroll"
                      data={insights}
                      mode={mode}
                      paused={isPaused}
                    />
                  )}
                  {slideIdx === 3 && (
                    <SlideMapShowcase
                      kind="hr"
                      data={insights}
                      mode={mode}
                      paused={isPaused}
                    />
                  )}
                  {slideIdx === 4 && (
                    <SlideMapShowcase
                      kind="wind"
                      data={insights}
                      mode={mode}
                      paused={isPaused}
                    />
                  )}
                  {slideIdx === 5 && (
                    <SlideFitness
                      data={insights}
                      paused={isPaused}
                      onInteractChange={() => {}}
                    />
                  )}
                  {slideIdx === 6 && (
                    <SlideVo2Trends
                      data={insights}
                      acclimReport={acclimReport}
                      paused={isPaused}
                      onInteractChange={() => {}}
                    />
                  )}
                  {slideIdx === 7 && (
                    <SlideFinale
                      data={insights}
                      dateLabel={dateLabel}
                      skipAuto={skipAuto}
                      paused={isPaused}
                      onToggleSkipAuto={handleToggleSkipAuto}
                      onShareCard={onShareCard}
                      onOpenDashboard={onClose}
                      onReplay={() => goToSlide(0, -1)}
                    />
                  )}
                </motion.div>
              </AnimatePresence>
            </WrappedErrorBoundary>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
