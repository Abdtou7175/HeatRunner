export type Vo2Category = "Fair" | "Good" | "Very good" | "Excellent" | "Superior";

const VO2_MIN_SCALE = 30;
const VO2_MAX_SCALE = 70;

export function classifyVo2Category(vo2: number): {
  category: Vo2Category;
  toneClass: string;
} {
  if (vo2 >= 62) return { category: "Superior", toneClass: "text-[var(--orange-safety)]" };
  if (vo2 >= 55) return { category: "Excellent", toneClass: "text-[var(--orange-vivid)]" };
  if (vo2 >= 48) return { category: "Very good", toneClass: "text-[var(--black-ink)]" };
  if (vo2 >= 40) return { category: "Good", toneClass: "text-[var(--grey-dark)]" };
  return { category: "Fair", toneClass: "text-[var(--grey-mid)]" };
}

export function getVo2ScalePct(vo2: number): number {
  const frac = (vo2 - VO2_MIN_SCALE) / (VO2_MAX_SCALE - VO2_MIN_SCALE);
  return Math.max(2, Math.min(98, frac * 100));
}

/**
 * Maps Banister TSB [-30, +20] cleanly onto a 5-zone Readiness scale bar:
 * Very tired (0–14%) | Tired (14–36%) | Steady (36–64%) | Fresh (64–86%) | Peaking (86–100%)
 */
export function getReadinessScalePct(tsb: number): number {
  if (tsb <= -22) {
    const t = Math.max(0, (tsb + 30) / 8);
    return Math.max(3, t * 14);
  }
  if (tsb <= -10) {
    const t = (tsb + 22) / 12;
    return 14 + t * 22;
  }
  if (tsb <= 2) {
    const t = (tsb + 10) / 12;
    return 36 + t * 28;
  }
  if (tsb <= 10) {
    const t = (tsb - 2) / 8;
    return 64 + t * 22;
  }
  const t = Math.min(1, (tsb - 10) / 10);
  return Math.min(97, 86 + t * 14);
}

/**
 * Computes a clean, zoomed integer Y-axis for the VO2 max over time chart
 * so meaningful 1–4 mL/kg/min aerobic shifts remain crisp and readable.
 */
export function computeVo2Axis(minVal: number, maxVal: number): {
  min: number;
  max: number;
  ticks: number[];
} {
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    return { min: 40, max: 60, ticks: [40, 45, 50, 55, 60] };
  }
  const span = Math.max(3, maxVal - minVal);
  const pad = Math.max(1.2, span * 0.22);
  let lo = Math.floor(minVal - pad);
  let hi = Math.ceil(maxVal + pad);
  const rawSpan = hi - lo;

  let step = 1;
  if (rawSpan > 16) step = 5;
  else if (rawSpan > 9) step = 2;

  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  if (hi - lo < step * 3) hi = lo + step * 3;

  const ticks: number[] = [];
  for (let v = lo; v <= hi; v += step) {
    ticks.push(v);
  }
  // Keep tick list compact on wide spans
  if (ticks.length > 6) {
    const nextStep = step === 1 ? 2 : step === 2 ? 5 : 10;
    const nLo = Math.floor(lo / nextStep) * nextStep;
    const nHi = Math.ceil(hi / nextStep) * nextStep;
    const compact: number[] = [];
    for (let v = nLo; v <= nHi; v += nextStep) compact.push(v);
    return { min: nLo, max: nHi, ticks: compact };
  }
  return { min: lo, max: hi, ticks };
}
