import { GoogleGenAI, ThinkingLevel } from "@google/genai";

export interface EffortSummaryPayload {
  mode: "running" | "cycling";
  distanceKm: number;
  durationMin: number;
  avgPaceOrSpeed: string;
  paceFadePct: number;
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
}

const SYSTEM_INSTRUCTION = `You write short, human post-activity reflections in the style of Strava Athlete Intelligence for runners and cyclists.
Rules:
- Always address the athlete in second person ("you" / "your"), never first person ("I" / "my").
- Write 2 to 3 natural, conversational sentences (35 to 55 words total).
- Open with how the effort felt overall (e.g., "This was a strong, controlled run..." or "This was a demanding effort in the heat...").
- Focus on three things: (1) how the effort felt across the route, (2) how wind relief helped or hindered cooling (e.g., steady airflow keeping the heat manageable, or still tailwind stretches making warmth linger), and (3) the training impact of the session (e.g., building heat resilience, solid aerobic conditioning, or an effort worth backing up with good hydration and recovery).
- Use AT MOST 1 or 2 numbers in the entire summary—never recite a list of stats. Only include a number if it genuinely anchors the story (for example, the distance or peak perceived temperature).
- Whenever you include a number, ALWAYS write it as digits with compact units (e.g., "5 km", "27°C", "4:29/km", "20 bpm")—never spell numbers out in words.
- Use everyday athlete language. Never use technical jargon or acronyms like WBGT, VPD, v_app, S_net, Minetti, or "cardiac drift".
- Plain text only: no markdown, no bullets, no quotes, no emojis, no ALL-CAPS words.
- Do not invent facts or reference past 30-day history.`;

const summaryCache = new Map<string, string>();
const MAX_CACHE_ENTRIES = 120;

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

function buildPrompt(p: EffortSummaryPayload): string {
  const activity = p.mode === "cycling" ? "ride" : "run";
  const splitDesc =
    p.paceFadePct > 3
      ? `second half slowed noticeably (${p.paceFadePct}% fade)`
      : p.paceFadePct < -2
        ? `finished stronger with a negative split (${Math.abs(p.paceFadePct)}% faster late)`
        : `held a very even split from start to finish`;

  const heatFeel =
    p.peakPerceivedTempC >= 28
      ? "very hot, high heat strain"
      : p.peakPerceivedTempC >= 23
        ? "warm conditions with noticeable heat load"
        : p.peakPerceivedTempC >= 18
          ? "mild-to-warm conditions"
          : "cool, comfortable temperatures";

  const windFeel =
    p.deadzonePct >= 10
      ? `tailwind dead-zones (${p.deadzonePct}% of route) stalled wind relief and let heat build up`
      : p.minWindReliefMs < 2.2
        ? `wind relief dipped on slower/sheltered stretches (${p.minWindReliefMs} m/s min), though average airflow was ${p.meanWindReliefMs} m/s`
        : `consistent airflow (${p.meanWindReliefMs} m/s avg) gave reliable wind relief throughout`;

  const lines = [
    `Activity: ${activity} (${p.distanceKm} km, ~${p.durationMin} min, avg ${p.avgPaceOrSpeed})`,
    `Pacing feel: ${splitDesc}`,
    `Terrain: ${p.elevationGainM} m climbing`,
    `Thermal feel: ${heatFeel} (peak perceived temperature ${p.peakPerceivedTempC}°C, sweat rate ${p.sweatLossLHr} L/hr)`,
    `Wind relief: ${windFeel}`,
  ];

  if (p.hrMean != null) {
    const hrFeel =
      p.hrDriftBpm != null && p.hrDriftBpm >= 10
        ? `heart rate climbed sharply in the second half (+${p.hrDriftBpm} bpm)`
        : p.hrDriftBpm != null && p.hrDriftBpm >= 5
          ? `heart rate crept up modestly in the second half (+${p.hrDriftBpm} bpm)`
          : `heart rate stayed well controlled (avg ${p.hrMean} bpm)`;
    lines.push(`Cardiovascular effort: ${hrFeel}`);
  }
  if (p.cadenceMean != null) {
    const cadFeel =
      p.cadenceDrift != null && p.cadenceDrift <= -4
        ? `cadence dropped late under fatigue`
        : `cadence stayed smooth and steady`;
    lines.push(`Mechanics: ${cadFeel}`);
  }

  return `Write a Strava-style reflection for this ${activity}. Remember: use AT MOST 1 or 2 numbers total, and focus on how it felt, the wind relief, and the training impact:\n${lines.join("\n")}`;
}

export async function generateEffortSummary(
  payload: EffortSummaryPayload,
  forceRefresh = false
): Promise<{ summary: string; model: string; cached: boolean }> {
  const model = "gemini-3.5-flash-lite";
  const cacheKey = JSON.stringify(payload);

  if (!forceRefresh && summaryCache.has(cacheKey)) {
    return { summary: summaryCache.get(cacheKey)!, model, cached: true };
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
          systemInstruction: SYSTEM_INSTRUCTION,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        },
      });

      const text = (response.text ?? "").replace(/\s+/g, " ").trim();
      if (!text) {
        throw new Error("Empty summary returned by model.");
      }

      if (summaryCache.size >= MAX_CACHE_ENTRIES) {
        const firstKey = summaryCache.keys().next().value;
        if (firstKey !== undefined) summaryCache.delete(firstKey);
      }
      summaryCache.set(cacheKey, text);

      return { summary: text, model, cached: false };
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

  throw lastError instanceof Error ? lastError : new Error("Failed to generate effort summary.");
}
