import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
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
  type WrappedInsightsData,
} from "../../utils/wrappedInsights";
import { SlideFinale } from "./SlideFinale";
import { SlideMedal } from "./SlideMedal";
import { Slide3DRun, SlideUnroll, SlideWind3D } from "./Wrapped3DSlides";
import {
  SlideElevationClimb,
  SlideMountain3D,
  SlideTrackLaps,
  SlideTrackSplits,
} from "./WrappedAdaptiveSlides";
import { WrappedFluidCanvas } from "./WrappedFluidCanvas";
import { WrappedProgressBar } from "./WrappedProgressBar";
import {
  SlideCompare,
  SlideHeart,
  SlideHeat,
  SlideIntro,
  SlideNextTime,
  SlidePace,
  SlideRepeats,
  SlideRouteEffort,
} from "./WrappedStatSlides";
import { SlideCardio, SlideFitness, SlideRacePredictions } from "./WrappedTrendSlides";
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

type SlideDef = {
  id: string;
  bg: string;
  waveA: string;
  waveB: string;
  intensity: number;
  isLight: boolean;
  durationSec: number;
  render: (insights: WrappedInsightsData) => React.ReactNode;
};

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
    // Keep dashboard safe if a single slide throws
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-full w-full flex flex-col items-center justify-center px-6 text-center gap-4">
          <p className="font-display font-extrabold text-2xl sm:text-3xl text-white">
            Something went wrong on this slide.
          </p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false });
              this.props.onClose();
            }}
            className="min-h-[44px] px-5 bg-[#f15007] text-[#090909] font-display text-sm font-extrabold cursor-pointer"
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
  const [manualPaused, setManualPaused] = useState(false);
  const [replayTick, setReplayTick] = useState(0);
  const [skipAuto, setSkipAuto] = useState(() =>
    typeof window !== "undefined" ? getSkipWrappedAuto() : false
  );

  const pointerDownRef = useRef<{
    x: number;
    y: number;
    ts: number;
    interactiveTarget: boolean;
  } | null>(null);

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

  const handleToggleSkipAuto = useCallback(() => {
    setSkipAuto((prev) => {
      const next = !prev;
      setSkipWrappedAuto(next);
      return next;
    });
  }, []);

  const goToSlide = useCallback(
    (nextIdx: number, total: number, dir?: 1 | -1) => {
      const clamped = Math.max(0, Math.min(total - 1, nextIdx));
      setSlideIdx((prev) => {
        setDirection(dir ?? (clamped >= prev ? 1 : -1));
        return clamped;
      });
      setReplayTick((t) => t + 1);
    },
    []
  );

  // Build dynamic Spotify-Wrapped deck — skip any slide whose data isn't meaningful
  const slides = useMemo<SlideDef[]>(() => {
    if (!insights) return [];
    const deck: SlideDef[] = [];

    deck.push({
      id: "intro",
      bg: "#f15007",
      waveA: "#090909",
      waveB: "#090909",
      intensity: 0,
      isLight: true,
      durationSec: 4.8,
      render: (d) => <SlideIntro data={d} dateLabel={dateLabel} />,
    });

    deck.push({
      id: "run3d",
      bg: "#0e1015",
      waveA: "#ff5a1f",
      waveB: "#22d3ee",
      intensity: 0,
      isLight: false,
      durationSec: 8.8,
      render: (d) => <Slide3DRun data={d} paused={manualPaused} />,
    });

    if (insights.airTempC >= 24 || !insights.effort.isCoolConditions) {
      deck.push({
        id: "heat",
        bg: "#140907",
        waveA: "#ff5a1f",
        waveB: "#ff5a1f",
        intensity: 0.05,
        isLight: false,
        durationSec: 4.2,
        render: (d) => <SlideHeat data={d} />,
      });
    }

    deck.push({
      id: "pace",
      bg: "#d8ff4a",
      waveA: "#090909",
      waveB: "#090909",
      intensity: 0.04,
      isLight: true,
      durationSec: 5.2,
      render: (d) => <SlidePace data={d} mode={mode} />,
    });

    deck.push({
      id: "unroll",
      bg: "#0e1015",
      waveA: "#ff5a1f",
      waveB: "#e4daad",
      intensity: 0,
      isLight: false,
      durationSec: 6.5,
      render: (d) => <SlideUnroll data={d} paused={manualPaused} />,
    });

    // Adaptive Track Workout slides: 400m oval lap counter + lap-by-lap split bars
    if (insights.isTrack && insights.trackAnalysis) {
      deck.push({
        id: "track-laps",
        bg: "#1a0c08",
        waveA: "#f15007",
        waveB: "#d8ff4a",
        intensity: 0.035,
        isLight: false,
        durationSec: 5.0,
        render: (d) => <SlideTrackLaps data={d} />,
      });

      if (insights.trackAnalysis.laps.length >= 3) {
        deck.push({
          id: "track-splits",
          bg: "#0c0d11",
          waveA: "#d8ff4a",
          waveB: "#f15007",
          intensity: 0.03,
          isLight: false,
          durationSec: 5.4,
          render: (d) => <SlideTrackSplits data={d} />,
        });
      }
    }

    // Adaptive Mountain / Big Elevation slides: topographic skyline + live 3D DEM summit orbit
    if (insights.elevation.isMountain) {
      deck.push({
        id: "elevation-climb",
        bg: "#12100e",
        waveA: "#f15007",
        waveB: "#f4efe2",
        intensity: 0.035,
        isLight: false,
        durationSec: 5.2,
        render: (d) => <SlideElevationClimb data={d} />,
      });

      if (insights.elevation.steepestClimb) {
        deck.push({
          id: "mountain-3d",
          bg: "#0c1017",
          waveA: "#f15007",
          waveB: "#e4daad",
          intensity: 0,
          isLight: false,
          durationSec: 6.2,
          render: (d) => <SlideMountain3D data={d} paused={manualPaused} />,
        });
      }
    }

    if (insights.windMeanMs >= 1.2) {
      deck.push({
        id: "wind3d",
        bg: "#081124",
        waveA: "#38bdf8",
        waveB: "#bae6fd",
        intensity: 0,
        isLight: false,
        durationSec: 10.8,
        render: (d) => <SlideWind3D data={d} paused={manualPaused} />,
      });
    }

    if (insights.routeHistory) {
      deck.push({
        id: "repeats",
        bg: "#f4efe2",
        waveA: "#090909",
        waveB: "#f15007",
        intensity: 0.035,
        isLight: true,
        durationSec: 4.5,
        render: (d) => <SlideRepeats data={d} />,
      });
    }

    if (
      insights.routeHistory &&
      !insights.routeHistory.isRouteDebut &&
      insights.routeHistory.routePaceEffort &&
      insights.routeHistory.allRuns.length >= 2
    ) {
      deck.push({
        id: "route-effort",
        bg: "#111216",
        waveA: "#f15007",
        waveB: "#f4efe2",
        intensity: 0.035,
        isLight: false,
        durationSec: 5.4,
        render: (d) => <SlideRouteEffort data={d} mode={mode} />,
      });
    }

    if (insights.routeHistory?.vsLast) {
      deck.push({
        id: "compare",
        bg: "#ece5d5",
        waveA: "#090909",
        waveB: "#f15007",
        intensity: 0.035,
        isLight: true,
        durationSec: 4.5,
        render: (d) => <SlideCompare data={d} />,
      });
    }

    if (insights.fitness) {
      deck.push({
        id: "fitness",
        bg: "#0a0b0e",
        waveA: "#ff5a1f",
        waveB: "#f4efe2",
        intensity: 0.04,
        isLight: false,
        durationSec: 6.6,
        render: (d) => <SlideFitness data={d} acclimReport={acclimReport} />,
      });
    }

    if (insights.vo2.current != null) {
      deck.push({
        id: "cardio",
        bg: "#f7f5f0",
        waveA: "#f15007",
        waveB: "#e4daad",
        intensity: 0.04,
        isLight: true,
        durationSec: 5.0,
        render: (d) => <SlideCardio data={d} acclimReport={acclimReport} />,
      });
    }

    if (mode === "running" && insights.racePredictions) {
      deck.push({
        id: "race-predictions",
        bg: "#0b0c10",
        waveA: "#f15007",
        waveB: "#d8ff4a",
        intensity: 0.035,
        isLight: false,
        durationSec: 5.8,
        render: (d) => <SlideRacePredictions data={d} />,
      });
    }

    if (insights.nextWindow && insights.nextWindow.deltaC <= -0.5) {
      deck.push({
        id: "next-time",
        bg: "#0d3b2e",
        waveA: "#d8ff4a",
        waveB: "#d8ff4a",
        intensity: 0.045,
        isLight: false,
        durationSec: 4.5,
        render: (d) => <SlideNextTime data={d} />,
      });
    }

    // Earned finisher medal right before the final keepsake receipt
    deck.push({
      id: "medal",
      bg: "#090a0d",
      waveA: "#e8c26b",
      waveB: "#f15007",
      intensity: 0.035,
      isLight: false,
      durationSec: 5.6,
      render: (d) => <SlideMedal data={d} mode={mode} />,
    });

    deck.push({
      id: "finale",
      bg: "#090909",
      waveA: "#f15007",
      waveB: "#f4efe2",
      intensity: 0.045,
      isLight: false,
      durationSec: 999,
      render: (d) => (
        <SlideFinale
          data={d}
          mode={mode}
          dateLabel={dateLabel}
          skipAuto={skipAuto}
          onToggleSkipAuto={handleToggleSkipAuto}
          onShareCard={onShareCard}
          onOpenDashboard={onClose}
          onReplay={() => goToSlide(0, deck.length, -1)}
        />
      ),
    });

    // Guarantee Heart Rate is always Slide 5 (0-based index 4) whenever HR telemetry is present
    if (insights.hr.hasHr && insights.hr.maxHr != null) {
      const insertAt = Math.min(4, deck.length - 2);
      deck.splice(insertAt, 0, {
        id: "heart",
        bg: "#e6193c",
        waveA: "#fff8f5",
        waveB: "#fff8f5",
        intensity: 0.04,
        isLight: false,
        durationSec: 5.2,
        render: (d) => <SlideHeart data={d} paused={manualPaused} />,
      });
    }

    return deck;
  }, [
    insights,
    dateLabel,
    mode,
    manualPaused,
    acclimReport,
    skipAuto,
    handleToggleSkipAuto,
    onShareCard,
    onClose,
    goToSlide,
  ]);

  const totalSlides = slides.length;
  const safeIdx = Math.min(Math.max(0, slideIdx), Math.max(0, totalSlides - 1));
  const activeSlide = slides[safeIdx] ?? null;

  useEffect(() => {
    if (open) {
      setSlideIdx(0);
      setDirection(1);
      setManualPaused(false);
      setReplayTick((t) => t + 1);
    }
  }, [open, routeName]);

  useEffect(() => {
    if (!open) return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [open]);

  const goNext = useCallback(() => {
    setSlideIdx((prev) => {
      if (prev >= totalSlides - 1) return prev;
      setDirection(1);
      return prev + 1;
    });
  }, [totalSlides]);

  const goPrev = useCallback(() => {
    setSlideIdx((prev) => {
      if (prev <= 0) return 0;
      setDirection(-1);
      return prev - 1;
    });
    setReplayTick((t) => t + 1);
  }, []);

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

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerDownRef.current;
    pointerDownRef.current = null;
    if (!start || start.interactiveTarget) return;

    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    if (absX > 52 && absX > absY * 1.25) {
      if (dx < 0) goNext();
      else goPrev();
      return;
    }

    if (absX < 18 && absY < 18 && performance.now() - start.ts < 350) {
      const ratio = e.clientX / Math.max(1, window.innerWidth);
      if (ratio < 0.28) goPrev();
      else if (safeIdx < totalSlides - 1) goNext();
    }
  };

  const isLight = activeSlide?.isLight ?? false;
  const topBtnClass = isLight
    ? "text-[#090909]/70 hover:text-[#090909] hover:bg-black/10"
    : "text-white/70 hover:text-white hover:bg-white/10";

  const slideVariants = {
    enter: (dir: 1 | -1) => ({
      opacity: 0,
      x: dir > 0 ? 30 : -30,
    }),
    center: { opacity: 1, x: 0 },
    exit: (dir: 1 | -1) => ({
      opacity: 0,
      x: dir > 0 ? -24 : 24,
    }),
  };

  return (
    <AnimatePresence>
      {open && insights && activeSlide && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Run Wrapped"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25, ease: WRAPPED_EASE }}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="fixed inset-0 z-50 h-dvh w-screen overflow-hidden touch-pan-y select-none transition-colors duration-300"
          style={{
            backgroundColor: activeSlide.bg,
            paddingTop: "env(safe-area-inset-top, 0px)",
            paddingBottom: "env(safe-area-inset-bottom, 0px)",
          }}
        >
          {/* Whisper-quiet flat fluid streamline layer */}
          <WrappedFluidCanvas
            bgHex={activeSlide.bg}
            waveColorA={activeSlide.waveA}
            waveColorB={activeSlide.waveB}
            glowOpacity={0}
            intensity={activeSlide.intensity}
            windFromDeg={insights.windFromDeg}
            windSpeedMs={insights.windMeanMs}
            wbgtC={insights.wbgtMeanC}
            avgHrBpm={insights.hr.avgHr}
            paused={manualPaused}
          />

          {/* Minimal story chrome: thin progress bar + pause & close icons */}
          <header className="absolute top-0 left-0 right-0 z-30 px-4 sm:px-8 pt-[calc(0.6rem+env(safe-area-inset-top,0px))] flex flex-col gap-1.5 max-w-5xl mx-auto pointer-events-none">
            <div className="pointer-events-auto">
              <WrappedProgressBar
                total={totalSlides}
                currentIndex={safeIdx}
                durationSec={activeSlide.durationSec}
                paused={manualPaused}
                slideKey={`${activeSlide.id}-${replayTick}`}
                isLightSlide={isLight}
                onJumpTo={(idx) => goToSlide(idx, totalSlides)}
                onComplete={goNext}
              />
            </div>

            <div className="flex items-center justify-end gap-0.5 pointer-events-auto">
              {safeIdx < totalSlides - 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setManualPaused((p) => !p);
                  }}
                  aria-label={manualPaused ? "Resume" : "Pause"}
                  className={`min-h-[38px] min-w-[38px] inline-flex items-center justify-center cursor-pointer transition-colors ${topBtnClass}`}
                >
                  {manualPaused ? (
                    <Play className="w-4 h-4 fill-current" />
                  ) : (
                    <Pause className="w-4 h-4 fill-current" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                }}
                aria-label="Close Wrapped"
                className={`min-h-[38px] min-w-[38px] inline-flex items-center justify-center cursor-pointer transition-colors ${topBtnClass}`}
              >
                <X className="w-5 h-5" strokeWidth={2.2} />
              </button>
            </div>
          </header>

          {/* Subtle desktop side navigation */}
          <button
            type="button"
            aria-label="Previous slide"
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            disabled={safeIdx === 0}
            className={`hidden lg:flex fixed left-5 top-1/2 -translate-y-1/2 z-30 w-10 h-10 items-center justify-center cursor-pointer opacity-35 hover:opacity-100 disabled:opacity-0 disabled:pointer-events-none transition-opacity ${topBtnClass}`}
          >
            <ChevronLeft className="w-6 h-6" strokeWidth={2.2} />
          </button>

          <button
            type="button"
            aria-label="Next slide"
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            disabled={safeIdx === totalSlides - 1}
            className={`hidden lg:flex fixed right-5 top-1/2 -translate-y-1/2 z-30 w-10 h-10 items-center justify-center cursor-pointer opacity-35 hover:opacity-100 disabled:opacity-0 disabled:pointer-events-none transition-opacity ${topBtnClass}`}
          >
            <ChevronRight className="w-6 h-6" strokeWidth={2.2} />
          </button>

          {/* Tiny quiet brand signature strictly on clean poster slides (no bar/curve overlap) */}
          {["intro", "heat", "pace", "compare", "next-time"].includes(activeSlide.id) && (
            <span
              className={`pointer-events-none fixed bottom-[calc(0.9rem+env(safe-area-inset-bottom,0px))] right-5 z-20 font-mono-tech text-[10px] font-bold uppercase tracking-[0.12em] ${
                isLight ? "text-[#090909]/35" : "text-white/35"
              }`}
              aria-hidden="true"
            >
              HeatRunner
            </span>
          )}

          {/* Story Stage */}
          <div className="relative z-10 h-full w-full">
            <WrappedErrorBoundary onClose={onClose}>
              <AnimatePresence mode="wait" custom={direction}>
                <motion.div
                  key={activeSlide.id}
                  custom={direction}
                  variants={slideVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{ duration: 0.28, ease: WRAPPED_EASE }}
                  className="h-full w-full"
                >
                  {activeSlide.render(insights)}
                </motion.div>
              </AnimatePresence>
            </WrappedErrorBoundary>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
