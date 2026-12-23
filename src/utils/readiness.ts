export interface ReadinessMeta {
  label: string;
  shortHint: string;
  toneClass: string;
  badgeBgClass: string;
  badgeTextClass: string;
}

/**
 * Classifies current training readiness from Banister TSB (Fitness CTL - Acute ATL)
 * and recent consecutive rest days.
 */
export function getReadinessMeta(tsb: number, restStreakDays = 0): ReadinessMeta {
  if (restStreakDays >= 7 && tsb >= 0) {
    return {
      label: "Well rested",
      shortHint: "Ease back in after time off",
      toneClass: "text-[var(--cobalt)]",
      badgeBgClass: "bg-[var(--cobalt)]",
      badgeTextClass: "text-[var(--white)]",
    };
  }
  if (tsb >= 10) {
    return {
      label: "Peak ready",
      shortHint: "Fresh for a hard effort or race",
      toneClass: "text-[var(--orange-safety)]",
      badgeBgClass: "bg-[var(--orange-safety)]",
      badgeTextClass: "text-[var(--black-ink)]",
    };
  }
  if (tsb >= 2) {
    return {
      label: "Fresh",
      shortHint: "Good day for quality or steady miles",
      toneClass: "text-[#15803d]",
      badgeBgClass: "bg-[#15803d]",
      badgeTextClass: "text-[var(--white)]",
    };
  }
  if (tsb >= -10) {
    return {
      label: "Balanced",
      shortHint: "Normal training day",
      toneClass: "text-[var(--black-ink)]",
      badgeBgClass: "bg-[var(--black-ink)]",
      badgeTextClass: "text-[var(--white)]",
    };
  }
  if (tsb >= -20) {
    return {
      label: "Tired",
      shortHint: "Productive load — favor easy pace",
      toneClass: "text-[#b45309]",
      badgeBgClass: "bg-[#b45309]",
      badgeTextClass: "text-[var(--white)]",
    };
  }
  return {
    label: "Fatigued",
    shortHint: "Heavy load — prioritize recovery",
    toneClass: "text-[#b91c1c]",
    badgeBgClass: "bg-[#b91c1c]",
    badgeTextClass: "text-[var(--white)]",
  };
}

export function formatSignedForm(tsb: number): string {
  const rounded = Number(tsb.toFixed(1));
  if (rounded > 0) return `+${rounded.toFixed(1)}`;
  return rounded.toFixed(1);
}
