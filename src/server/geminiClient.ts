import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import type { AthleteHistoryContext } from "./stravaHistory.ts";

export interface EffortSummaryPayload {
  mode: "running" | "cycling";
  activityName?: string | null;
  distanceKm: number;
  durationMin: number;
  avgPaceOrSpeed: string;
  coolEquivalentPaceOrSpeed?: string | null;
  heatTaxLabel?: string | null;
  heatPenaltyPct?: number;
  paceFadePct: number;
  secondHalfPaceOrSpeed?: string | null;
  paceVariabilityPct?: number;
  fastSurgeCount?: number;
  fastestStretchPace?: string | null;
  slowestStretchPace?: string | null;
  elevationGainM: number;
  hrMean: number | null;
  hrMax: number | null;
  hrDriftBpm: number | null;
  cadenceMean: number | null;
  cadenceDrift: number | null;
  cadenceUnit: "spm" | "rpm";
  airTempC: number;
  humidityPct: number;
  meanPerceivedTempC: number;
  peakPerceivedTempC: number;
  sweatLossLHr: number;
  meanWindReliefMs: number;
  minWindReliefMs: number;
  deadzonePct: number;
  headwindCoolingPct?: number;
  historyContext?: AthleteHistoryContext | null;
  acclimatizationContext?: {
    acclimPct: number;
    status: string;
    isHistoricalDate: boolean;
  } | null;
}

export interface EffortOverviewResult {
  headline: string;
  body: string;
  summary: string;
  model: string;
  cached: boolean;
}

const OVERVIEW_SYSTEM_INSTRUCTION = `You write sharp, high-contrast activity overviews in the exact style of Strava Athlete Intelligence for runners and cyclists.
Return a JSON object with exactly two string fields: "headline" and "body".

Rules for "headline":
- Write ONE punchy, high-contrast takeaway sentence (18 to 30 words, roughly 2 to 3 lines) that states the single biggest story of the session in plain English.
- Anchor it directly with key concrete figures (such as the distance, air or perceived temperature, cool-day 12°C equivalent effort, or race/workout identity and split).

Rules for "body":
- Write ONE tight, dense, punchy paragraph (60 to 85 words, 3 to 4 sentences). Never split into multiple paragraphs.
- Anchor every sentence to a concrete number, percentage, or baseline comparison:
  1. Raw route pace/speed versus the cool-day 12°C equivalent effort and the heat tax (for example, "5:32/km in conditions carrying a 41 sec/km heat tax, equivalent to 4:51/km on a cool 12°C morning").
  2. Percentage of the route spent with headwind cooling or wind relief, tied to the peak perceived or air temperature.
  3. Pacing execution (such as second-half split, surge, or even rhythm) paired with heart-rate average, peak, and drift (or cadence when HR is absent).
  4. Preceding-session baseline comparison whenever prior-session history is provided (for example, "compared to your usual 5:33/km baseline").

Strict style and wording constraints:
- Always address the athlete in second person ("you" / "your"), never first person ("I" / "my").
- NEVER use an em dash (—) or en dash (–) anywhere in the headline or body. Always use a comma instead.
- NEVER use the words "grit", "gritty", or "fartlek" under any circumstance.
- Activity title awareness: When an Activity title is provided, extract meaningful context from it (for example, if it says "race" or names a race, parkrun, marathon, 10K/5K race, time trial, or specific workout, acknowledge that directly). Ignore generic titles like "Outdoor Run" or "Morning Run".
- Call the session plainly what it is (race when indicated, tempo/threshold, progression, steady run/ride, long run/ride, easy run/ride, or intervals only for clear repeated reps).
- Treat the activity as timeless (it may be archived from months ago). NEVER reference present or future time: no "today", "tonight", "now", "this week", "weeks ahead", "lately", "going forward", "upcoming", or "next session". Never give hydration or recovery reminders.
- Write all numbers as digits with compact units (e.g., "10 km", "33.7°C", "4:51/km", "38%", "169 bpm").
- Never use technical jargon or acronyms like WBGT, VPD, v_app, S_net, Minetti, or "cardiac drift".
- Plain text only inside the JSON strings: no markdown, no asterisks, no bullets, no quotes, no emojis, no ALL-CAPS words.
- Never invent facts or reference training history unless preceding-session baseline data is explicitly given in the prompt.
- Heat acclimatization: Only mention heat acclimatization if explicitly provided in the prompt AND it meaningfully explains how the athlete handled the heat on this session (for example, low adaptation increasing heat strain, or high adaptation helping absorb the thermal load). If it is not provided or adds no clear insight, skip it completely.`;

const overviewCache = new Map<string, { headline: string; body: string }>();
const MAX_CACHE_ENTRIES = 160;

let cachedClient: GoogleGenAI | null = null;
let cachedKey: string | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured. Check Settings > Secrets.");
  }
  if (!cachedClient || cachedKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
    cachedKey = apiKey;
  }
  return cachedClient;
}

const GENERIC_TITLE_PATTERNS = [
  /^(morning|afternoon|evening|lunch|night|midday|outdoor|indoor|early|late)?\s*(run|running|jog|ride|cycling|bike\s*ride|workout|activity|training|session)$/i,
  /^untitled(\s+activity)?$/i,
  /^loading\s+demo/i,
  /^demo\s+route/i,
  /^activity[_\-\s]*\d+$/i,
  /^\d{4}[-_]\d{2}[-_]\d{2}.*$/i,
];

function extractMeaningfulActivityTitle(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw
    .replace(/\.(gpx|fit|tcx|kml)$/i, "")
    .replace(/\s*\(\d+(?:\.\d+)?\s*km\)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 2) return null;
  if (GENERIC_TITLE_PATTERNS.some((re) => re.test(cleaned))) {
    return null;
  }
  return cleaned.slice(0, 100);
}

function sanitizeOverviewText(raw: string): string {
  return raw
    .replace(/\r?\n+/g, " ")
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/,\s*,+/g, ",")
    .replace(/\s+([,.;!?])/g, "$1")
    .replace(/\b(gritty|grit)\b/gi, "composure")
    .replace(/\bfartlek\b/gi, "steady")
    .replace(/\s+/g, " ")
    .trim();
}

function inferWorkoutType(p: EffortSummaryPayload, meaningfulTitle: string | null): string {
  const noun = p.mode === "cycling" ? "ride" : "run";
  const cv = p.paceVariabilityPct ?? 0;
  const surges = p.fastSurgeCount ?? 0;
  const h = p.historyContext;

  if (
    meaningfulTitle &&
    /\b(race|racing|parkrun|time\s*trial|tt|marathon|half\s*marathon|5k\s*race|10k\s*race|gran\s*fondo|crit|criterium)\b/i.test(
      meaningfulTitle
    )
  ) {
    return `Race (${meaningfulTitle})`;
  }

  if (surges >= 4 && cv >= 15) {
    return `Intervals / speed repeats (${surges} repeated hard efforts)`;
  }

  const pickupNote =
    surges >= 1 && surges <= 3 && cv >= 7.5
      ? " with a noticeable mid-session surge/pickup"
      : "";

  const isLongAbsolute = p.mode === "cycling" ? p.distanceKm >= 65 : p.distanceKm >= 16;
  const isLongRelative =
    h != null &&
    h.sampleCount >= 3 &&
    p.distanceKm >= h.avgDistanceKm * 1.35 &&
    p.distanceKm >= (p.mode === "cycling" ? 30 : 11);
  if (isLongAbsolute || isLongRelative) {
    return `Long aerobic ${noun}${pickupNote}`;
  }

  const isFasterThanBaseline = h != null && h.sampleCount >= 3 && h.speedDeltaPct >= 4.5;
  const isHighSteadyHr = p.hrMean != null && p.hrMean >= 165 && cv < 12;
  if ((isFasterThanBaseline && cv < 12) || isHighSteadyHr) {
    return `Tempo / threshold ${noun}${pickupNote}`;
  }

  if (p.paceFadePct <= -3.5 && cv < 14) {
    return `Progression / fast-finish ${noun}`;
  }

  const isSlowerEasyBaseline =
    h != null &&
    h.sampleCount >= 3 &&
    h.speedDeltaPct <= -5.5 &&
    (h.hrDeltaBpm == null || h.hrDeltaBpm <= -3);
  const isLowHr = p.hrMean != null && p.hrMean <= 138 && p.paceFadePct < 4;
  if (isSlowerEasyBaseline || isLowHr) {
    return `Easy / recovery ${noun}`;
  }

  return `Steady aerobic ${noun}${pickupNote}`;
}

function buildPrompt(p: EffortSummaryPayload): string {
  const activity = p.mode === "cycling" ? "ride" : "run";
  const meaningfulTitle = extractMeaningfulActivityTitle(p.activityName);

  const splitDesc =
    p.paceFadePct > 3
      ? `second half slowed by ${p.paceFadePct}%${p.secondHalfPaceOrSpeed ? ` (second half avg ${p.secondHalfPaceOrSpeed})` : ""}`
      : p.paceFadePct < -2
        ? `strong negative split (${Math.abs(p.paceFadePct)}% faster in the second half${p.secondHalfPaceOrSpeed ? `, closing at ${p.secondHalfPaceOrSpeed}` : ""})`
        : `even split from start to finish${p.secondHalfPaceOrSpeed ? ` (second half ${p.secondHalfPaceOrSpeed})` : ""}`;

  const heatBaselineParts: string[] = [];
  if (p.coolEquivalentPaceOrSpeed) {
    heatBaselineParts.push(`cool-day 12°C equivalent ${p.coolEquivalentPaceOrSpeed}`);
  }
  if (p.heatTaxLabel) {
    heatBaselineParts.push(`heat tax ${p.heatTaxLabel}`);
  }
  if (p.heatPenaltyPct != null && p.heatPenaltyPct >= 0.8) {
    heatBaselineParts.push(`${p.heatPenaltyPct}% thermal slowdown`);
  }

  const airflowParts = [
    p.headwindCoolingPct != null
      ? `${p.headwindCoolingPct}% of route with headwind cooling`
      : null,
    `avg airflow ${p.meanWindReliefMs} m/s (min ${p.minWindReliefMs} m/s)`,
  ].filter(Boolean);

  const lines = [
    ...(meaningfulTitle ? [`Activity title: ${meaningfulTitle}`] : []),
    `Activity: ${activity} (${p.distanceKm} km, ~${p.durationMin} min, avg ${p.avgPaceOrSpeed})`,
    `Workout signature: ${inferWorkoutType(p, meaningfulTitle)}`,
    ...(heatBaselineParts.length > 0
      ? [`True effort baseline: ${p.avgPaceOrSpeed} raw vs. ${heatBaselineParts.join(", ")}`]
      : []),
    `Pacing split: ${splitDesc}`,
    `Terrain: ${p.elevationGainM} m climbing`,
    `Thermal conditions: ${p.airTempC}°C air, ${p.humidityPct}% humidity, mean perceived ${p.meanPerceivedTempC}°C, peak perceived ${p.peakPerceivedTempC}°C, sweat rate ${p.sweatLossLHr} L/hr`,
    `Airflow breakdown: ${airflowParts.join(", ")}`,
  ];

  if (p.fastestStretchPace && p.slowestStretchPace) {
    lines.push(
      `Sustained pace range: ${p.fastestStretchPace} quickest stretch to ${p.slowestStretchPace} easiest stretch`
    );
  }

  if (p.hrMean != null) {
    const driftText =
      p.hrDriftBpm != null && Math.abs(p.hrDriftBpm) >= 3
        ? `, ${p.hrDriftBpm > 0 ? `+${p.hrDriftBpm}` : p.hrDriftBpm} bpm second-half drift`
        : ", stable across both halves";
    lines.push(
      `Heart rate: ${p.hrMean} bpm avg, ${p.hrMax ?? p.hrMean} bpm peak${driftText}`
    );
  }
  if (p.cadenceMean != null) {
    const cadDrift =
      p.cadenceDrift != null && Math.abs(p.cadenceDrift) >= 3
        ? `, ${p.cadenceDrift > 0 ? `+${p.cadenceDrift}` : p.cadenceDrift} ${p.cadenceUnit} late shift`
        : ", steady";
    lines.push(`Cadence: ${p.cadenceMean} ${p.cadenceUnit} avg${cadDrift}`);
  }

  const h = p.historyContext;
  if (h && h.sampleCount >= 3) {
    const nounPlural = p.mode === "cycling" ? "rides" : "runs";
    const paceComp =
      h.speedDeltaPct >= 3
        ? `${h.speedDeltaPct}% faster than your usual ${h.avgPaceOrSpeed} baseline`
        : h.speedDeltaPct <= -3
          ? `${Math.abs(h.speedDeltaPct)}% slower than your usual ${h.avgPaceOrSpeed} baseline`
          : `right on your usual ${h.avgPaceOrSpeed} baseline`;

    const distComp =
      p.distanceKm >= h.longestDistanceKm - 0.3 && p.distanceKm > h.avgDistanceKm * 1.15
        ? `among your longest ${nounPlural} (usual avg ${h.avgDistanceKm} km)`
        : `vs. your typical ${h.avgDistanceKm} km distance`;

    lines.push(
      `Preceding baseline (prior ${h.sampleCount} ${nounPlural}): ${paceComp}, ${distComp}`
    );

    if (h.hrDeltaBpm != null && h.avgHrBpm != null) {
      const sign = h.hrDeltaBpm > 0 ? `+${h.hrDeltaBpm}` : String(h.hrDeltaBpm);
      lines.push(`Heart rate vs. baseline: ${sign} bpm vs. your ${h.avgHrBpm} bpm average`);
    }

    if (h.avgPerceivedTempC != null && h.heatDeltaC != null) {
      const sign = h.heatDeltaC > 0 ? `+${h.heatDeltaC}` : String(h.heatDeltaC);
      lines.push(
        `Heat vs. baseline: ${sign}°C vs. your ${h.avgPerceivedTempC}°C average across ${h.weatherSampleCount} prior ${nounPlural}`
      );
    }
  }

  // Only surface heat acclimatization to the model when conditions are actually warm/hot
  const isHeatRelevant =
    p.meanPerceivedTempC >= 18.0 ||
    p.peakPerceivedTempC >= 20.5 ||
    p.airTempC >= 22.0 ||
    (p.heatPenaltyPct != null && p.heatPenaltyPct >= 1.5);
  if (p.acclimatizationContext && isHeatRelevant) {
    const { acclimPct, status } = p.acclimatizationContext;
    lines.push(
      `Heat acclimatization entering this session: ${acclimPct}% (${status}), weave in briefly only if relevant to the heat impact`
    );
  }

  return `Generate a Strava-style Overview JSON ("headline" + single tight 60 to 85 word "body" paragraph) for this ${activity}. Anchor the body in concrete numbers, percentages, and comparisons (raw pace vs. cool-day 12°C equivalent, dead-zone/headwind percentages, heart-rate stats, preceding baseline if provided, and heat acclimatization only if provided and relevant). Never use em dashes (use commas instead), never say "grit", "gritty", or "fartlek", and keep it completely timeless:\n${lines.join("\n")}`;
}

export async function generateEffortSummary(
  payload: EffortSummaryPayload,
  forceRefresh = false
): Promise<EffortOverviewResult> {
  const model = "gemini-3.5-flash-lite";
  const cacheKey = JSON.stringify(payload);

  if (!forceRefresh && overviewCache.has(cacheKey)) {
    const cached = overviewCache.get(cacheKey)!;
    return {
      headline: cached.headline,
      body: cached.body,
      summary: `${cached.headline}\n\n${cached.body}`,
      model,
      cached: true,
    };
  }

  const ai = getGeminiClient();
  const prompt = buildPrompt(payload);

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction: OVERVIEW_SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              headline: { type: Type.STRING },
              body: { type: Type.STRING },
            },
            required: ["headline", "body"],
          },
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        },
      });

      const rawText = (response.text ?? "").trim();
      let headline = "";
      let body = "";

      try {
        const parsed = JSON.parse(rawText) as { headline?: string; body?: string };
        headline = sanitizeOverviewText(String(parsed.headline ?? ""));
        body = sanitizeOverviewText(String(parsed.body ?? ""));
      } catch {
        // Fallback if model returned plain text separated by blank line
        const parts = rawText
          .split(/\n{2,}/)
          .map((s) => sanitizeOverviewText(s))
          .filter(Boolean);
        headline = parts[0] ?? "";
        body = parts.slice(1).join(" ").trim();
      }

      if (!headline || !body) {
        throw new Error("Incomplete overview returned by model.");
      }

      if (overviewCache.size >= MAX_CACHE_ENTRIES) {
        const firstKey = overviewCache.keys().next().value;
        if (firstKey !== undefined) overviewCache.delete(firstKey);
      }
      overviewCache.set(cacheKey, { headline, body });

      return {
        headline,
        body,
        summary: `${headline}\n\n${body}`,
        model,
        cached: false,
      };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRetryable = /500|502|503|504|ETIMEDOUT|ECONNRESET|fetch failed/i.test(msg);
      if (!isRetryable || attempt === 1) {
        break;
      }
      await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Failed to generate overview.");
}
