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

export interface FitnessPeakMeta {
  label: string;
  shortHint: string;
  pctOfPriorPeak: number;
  isNewPeak: boolean;
  scalePct: number;
  priorPeakCtl: number;
}

export interface ConditionMeta {
  label: string;
  shortHint: string;
  score: number; // 0 (Wiped) -> 100 (Fully ready)
  scalePct: number;
  toneClass: string;
}

/**
 * Classifies long-term FITNESS purely relative to your prior historical max fitness
 * (everything before the last 7 days so pushing past your old max genuinely reads as a New peak).
 */
export function getFitnessPeakMeta(opts: {
  ctl: number;
  priorPeakCtl: number;
  delta7dCtl: number;
}): FitnessPeakMeta {
  const { ctl, priorPeakCtl, delta7dCtl } = opts;

  if (priorPeakCtl < 5 && ctl < 5) {
    return {
      label: "Starting out",
      shortHint: "Building baseline",
      pctOfPriorPeak: 0,
      isNewPeak: false,
      scalePct: 8,
      priorPeakCtl,
    };
  }

  const refPeak = Math.max(1, priorPeakCtl);
  const rawPct = (ctl / refPeak) * 100;
  const pctOfPriorPeak = Math.round(rawPct);

  // Pushing past prior all-time peak!
  if (priorPeakCtl >= 10 && ctl > priorPeakCtl * 1.005) {
    const overshootPct = Math.min(20, ((ctl - priorPeakCtl) / priorPeakCtl) * 100);
    return {
      label: "New peak",
      shortHint: delta7dCtl >= 0.4 ? "Past your old best" : "Holding a new high",
      pctOfPriorPeak,
      isNewPeak: true,
      // Map 100% -> 84%, 120% -> 98% so the arrow clearly crosses past the "Best" tick!
      scalePct: Math.min(98, 84 + (overshootPct / 20) * 14),
      priorPeakCtl,
    };
  }

  // Scale maps 0% -> 0%, 100% (old max) -> 84%, leaving 84–100% exclusively for "New peak"
  const scalePct = Math.max(3, Math.min(84, (rawPct / 100) * 84));

  if (rawPct >= 93) {
    return {
      label: "Peaking",
      shortHint: delta7dCtl >= 0.5 ? "Closing in on best" : "Right at your best",
      pctOfPriorPeak,
      isNewPeak: false,
      scalePct,
      priorPeakCtl,
    };
  }
  if (rawPct >= 80) {
    return {
      label: delta7dCtl >= 1.2 ? "Building fast" : "Strong",
      shortHint: delta7dCtl >= 1.2 ? "Climbing toward best" : "Near your top",
      pctOfPriorPeak,
      isNewPeak: false,
      scalePct,
      priorPeakCtl,
    };
  }
  if (delta7dCtl >= 1.2) {
    return {
      label: "Building",
      shortHint: "Fitness trending up",
      pctOfPriorPeak,
      isNewPeak: false,
      scalePct,
      priorPeakCtl,
    };
  }
  if (rawPct >= 60) {
    return {
      label: "Solid",
      shortHint: "Good aerobic base",
      pctOfPriorPeak,
      isNewPeak: false,
      scalePct,
      priorPeakCtl,
    };
  }
  return {
    label: "Rebuilding",
    shortHint: "Room to climb",
    pctOfPriorPeak,
    isNewPeak: false,
    scalePct,
    priorPeakCtl,
  };
}

/**
 * Classifies TODAY'S CONDITION (Tired / Steady / Fresh / Fully ready) purely from:
 * - Current chronic fitness vs acute fatigue (CTL - ATL / TSB)
 * - How long ago your last run was (recovery clock)
 * - How hard your last run was relative to your normal fitness load
 *
 * Completely separated from whether your fitness is peaking or rebuilding.
 */
export function getConditionMeta(opts: {
  ctl: number;
  atl: number;
  tsb: number;
  restStreakDays: number;
  lastRunLoad: number | null;
  daysSinceLastRun: number | null;
}): ConditionMeta {
  const { ctl, tsb, lastRunLoad, daysSinceLastRun } = opts;

  const baseFitness = Math.max(20, ctl);
  const effectiveDaysOff = daysSinceLastRun ?? opts.restStreakDays;
  const loadRatio = lastRunLoad != null ? lastRunLoad / baseFitness : 0;

  // Immediate acute leg fatigue from a recent big/hard run (decays rapidly over 0–4 days)
  let recentRunPenalty = 0;
  if (effectiveDaysOff <= 0) {
    // Ran today: a big 10K or hard workout immediately leaves legs tired
    recentRunPenalty = Math.min(34, loadRatio * 14);
  } else if (effectiveDaysOff === 1) {
    recentRunPenalty = Math.min(22, loadRatio * 8.5);
  } else if (effectiveDaysOff === 2) {
    recentRunPenalty = Math.min(10, loadRatio * 3.2);
  }

  // Long rest recovery bonus (5–7+ days off moves clearly to the "Fully ready" end)
  const restBonus =
    effectiveDaysOff >= 7
      ? 26
      : effectiveDaysOff >= 5
        ? 18
        : effectiveDaysOff >= 3
          ? 8
          : effectiveDaysOff === 2
            ? 2
            : 0;

  // Normalize TSB around 55 (neutral = 0 TSB)
  const tsbScore = 54 + tsb * 2.1;
  const rawScore = tsbScore - recentRunPenalty + restBonus;
  const score = Math.max(2, Math.min(98, Math.round(rawScore)));

  if (score < 22) {
    return {
      label: "Very tired",
      shortHint:
        effectiveDaysOff <= 1 && loadRatio >= 1.5
          ? "Big recent effort"
          : "Need a recovery day",
      score,
      scalePct: score,
      toneClass: "text-[var(--black-ink)]",
    };
  }
  if (score < 42) {
    return {
      label: "Tired",
      shortHint:
        effectiveDaysOff <= 1 && loadRatio >= 1.2
          ? "Recovering from last run"
          : "Keep today easy",
      score,
      scalePct: score,
      toneClass: "text-[var(--black-ink)]",
    };
  }
  if (score < 64) {
    return {
      label: "Steady",
      shortHint: "Ready for normal training",
      score,
      scalePct: score,
      toneClass: "text-[var(--black-ink)]",
    };
  }
  if (score < 82) {
    return {
      label: "Fresh",
      shortHint: "Good day to push",
      score,
      scalePct: score,
      toneClass: "text-[var(--black-ink)]",
    };
  }
  return {
    label: "Fully ready",
    shortHint:
      effectiveDaysOff >= 5
        ? `Rested · ${effectiveDaysOff}d off`
        : "Legs are fully fresh",
    score,
    scalePct: score,
    toneClass: "text-[var(--orange-safety)]",
  };
}

/**
 * Legacy helper kept for ThermalMapViewport & other badges.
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
