export interface ReadinessMeta {
  label: string;
  shortHint: string;
  toneClass: string;
  badgeBgClass: string;
  badgeTextClass: string;
}

export interface ReadinessContext {
  ctl?: number;
  peakCtl?: number;
}

/**
 * Classifies current training readiness in plain English from Banister TSB
 * (long-term fitness minus short-term fatigue), rest streak, and proximity to peak fitness.
 * Aligned with TrainingPeaks / Friel TSB zones (Peaking/Fresh, Steady/Maintaining, Tired/Optimal load, Very tired).
 */
export function getReadinessMeta(
  tsb: number,
  restStreakDays = 0,
  ctx?: ReadinessContext
): ReadinessMeta {
  const isNearPeakFitness =
    ctx?.peakCtl != null &&
    ctx.peakCtl >= 10 &&
    ctx?.ctl != null &&
    ctx.ctl >= ctx.peakCtl * 0.85;

  if (restStreakDays >= 7 && tsb >= 0) {
    return {
      label: "Well rested",
      shortHint: "Back after a break",
      toneClass: "text-[var(--cobalt)]",
      badgeBgClass: "bg-[var(--cobalt)]",
      badgeTextClass: "text-[var(--white)]",
    };
  }
  if (tsb >= 10) {
    return isNearPeakFitness
      ? {
          label: "Peaking",
          shortHint: "Top shape and fresh",
          toneClass: "text-[var(--orange-safety)]",
          badgeBgClass: "bg-[var(--orange-safety)]",
          badgeTextClass: "text-[var(--black-ink)]",
        }
      : {
          label: "Very fresh",
          shortHint: "Ready to go hard",
          toneClass: "text-[var(--orange-safety)]",
          badgeBgClass: "bg-[var(--orange-safety)]",
          badgeTextClass: "text-[var(--black-ink)]",
        };
  }
  if (tsb >= 2) {
    return isNearPeakFitness
      ? {
          label: "Peaking",
          shortHint: "Fresh near top fitness",
          toneClass: "text-[var(--orange-safety)]",
          badgeBgClass: "bg-[var(--orange-safety)]",
          badgeTextClass: "text-[var(--black-ink)]",
        }
      : {
          label: "Fresh",
          shortHint: "Good day to push",
          toneClass: "text-[#15803d] dark:text-[#4ade80]",
          badgeBgClass: "bg-[#15803d]",
          badgeTextClass: "text-[var(--white)]",
        };
  }
  if (tsb >= -10) {
    return isNearPeakFitness
      ? {
          label: "In shape",
          shortHint: "Holding peak fitness",
          toneClass: "text-[var(--black-ink)]",
          badgeBgClass: "bg-[var(--black-ink)]",
          badgeTextClass: "text-[var(--white)]",
        }
      : {
          label: "Steady",
          shortHint: "Holding your fitness",
          toneClass: "text-[var(--black-ink)]",
          badgeBgClass: "bg-[var(--black-ink)]",
          badgeTextClass: "text-[var(--white)]",
        };
  }
  if (tsb >= -22) {
    return {
      label: "Tired",
      shortHint: "Working hard — go easy",
      toneClass: "text-[#b45309] dark:text-[#f59e0b]",
      badgeBgClass: "bg-[#b45309]",
      badgeTextClass: "text-[var(--white)]",
    };
  }
  return {
    label: "Very tired",
    shortHint: "Take a rest day",
    toneClass: "text-[#b91c1c] dark:text-[#f87171]",
    badgeBgClass: "bg-[#b91c1c]",
    badgeTextClass: "text-[var(--white)]",
  };
}

export function formatSignedForm(tsb: number): string {
  const rounded = Number(tsb.toFixed(1));
  if (rounded > 0) return `+${rounded.toFixed(1)}`;
  return rounded.toFixed(1);
}
