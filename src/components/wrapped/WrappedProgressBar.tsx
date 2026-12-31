import React from "react";

interface WrappedProgressBarProps {
  total: number;
  currentIndex: number;
  /** 0..1 fill progress for the active segment (updated cleanly with GPU scaleX) */
  progress: number;
  /** Contrasting ink color for the bars matching the active slide background */
  isLightSlide: boolean;
  onJumpTo: (index: number) => void;
}

export const WrappedProgressBar: React.FC<WrappedProgressBarProps> = ({
  total,
  currentIndex,
  progress,
  isLightSlide,
  onJumpTo,
}) => {
  const trackBg = isLightSlide ? "bg-black/15" : "bg-white/20";
  const fillBg = isLightSlide ? "bg-[#0a0a0a]" : "bg-white";

  return (
    <div
      className="flex items-center gap-1.5 w-full"
      role="tablist"
      aria-label="Run Wrapped progress"
    >
      {Array.from({ length: total }).map((_, idx) => {
        const filled =
          idx < currentIndex
            ? 1
            : idx === currentIndex
              ? Math.max(0, Math.min(1, progress))
              : 0;
        return (
          <button
            key={idx}
            type="button"
            role="tab"
            aria-selected={idx === currentIndex}
            aria-label={`Slide ${idx + 1} of ${total}`}
            onClick={(e) => {
              e.stopPropagation();
              onJumpTo(idx);
            }}
            className="flex-1 py-2.5 -my-2.5 cursor-pointer focus-visible:outline-none"
          >
            <div className={`w-full h-[2.5px] ${trackBg} overflow-hidden relative`}>
              <div
                className={`h-full w-full ${fillBg} origin-left will-change-transform`}
                style={{ transform: `scaleX(${filled})` }}
              />
            </div>
          </button>
        );
      })}
    </div>
  );
};
