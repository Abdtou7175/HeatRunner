import type { EnrichResponse, HourlyWeatherPoint, RouteSegment } from "../types/telemetry.ts";
import { SpatialTTLCache, spatialCache } from "./cache.ts";

const SURFACE_ALBEDO_MAP: Record<string, number> = {
  asphalt: 0.12,
  paved: 0.14,
  concrete: 0.25,
  paving_stones: 0.22,
  compacted: 0.24,
  gravel: 0.23,
  fine_gravel: 0.24,
  dirt: 0.21,
  earth: 0.20,
  sand: 0.34,
  grass: 0.26,
  ground: 0.21,
};

export function syntheticDiurnalWeather(lat: number): HourlyWeatherPoint[] {
  const hours: HourlyWeatherPoint[] = [];
  const latScale = Math.max(0.5, Math.cos((Math.abs(lat) * Math.PI) / 180));
  for (let h = 0; h < 24; h++) {
    const phase = h >= 5 && h <= 19 ? Math.sin((Math.PI * (h - 5)) / 14.0) : -0.3;
    const ta = 27.5 + 8.5 * Math.max(-0.3, phase);
    const td = 19.5 - 1.5 * Math.max(0.0, phase);
    const dni = h >= 6 && h <= 18 ? Math.max(0, 910 * latScale * Math.sin((Math.PI * (h - 6)) / 12.0)) : 0;
    const dhi = h >= 6 && h <= 18 ? Math.max(0, 155 * Math.sin((Math.PI * (h - 6)) / 12.0)) : 0;
    hours.push({
      hour: h,
      ta_c: Number(ta.toFixed(2)),
      td_c: Number(td.toFixed(2)),
      vpd_kpa: Number(Math.max(0.4, 0.12 * (ta - td)).toFixed(2)),
      wind_speed_10m: Number((3.8 + 1.6 * Math.max(0, phase)).toFixed(2)),
      wind_dir_10m: 45.0,
      dni: Number(dni.toFixed(1)),
      dhi: Number(dhi.toFixed(1)),
      p_mb: 1011.5,
    });
  }
  return hours;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 5500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCopernicusDem(coords: Array<[number, number]>): Promise<number[] | null> {
  if (!coords.length) return null;
  const sampleStep = Math.max(1, Math.floor(coords.length / 80));
  const sampledIdx: number[] = [];
  for (let i = 0; i < coords.length; i += sampleStep) sampledIdx.push(i);
  if (sampledIdx[sampledIdx.length - 1] !== coords.length - 1) {
    sampledIdx.push(coords.length - 1);
  }

  const lats = sampledIdx.map((i) => coords[i][0].toFixed(5)).join(",");
  const lons = sampledIdx.map((i) => coords[i][1].toFixed(5)).join(",");
  const url = `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`;

  try {
    const res = await fetchWithTimeout(url, {}, 5000);
    if (!res.ok) return null;
    const json = (await res.json()) as { elevation?: number[] };
    const elevSampled = json.elevation;
    if (!Array.isArray(elevSampled) || elevSampled.length !== sampledIdx.length) return null;

    // Linearly interpolate back to all N segments
    const out: number[] = new Array(coords.length);
    let ptr = 0;
    for (let i = 0; i < coords.length; i++) {
      while (ptr < sampledIdx.length - 2 && sampledIdx[ptr + 1] < i) ptr++;
      const i0 = sampledIdx[ptr];
      const i1 = sampledIdx[ptr + 1] ?? i0;
      const frac = i1 > i0 ? (i - i0) / (i1 - i0) : 0;
      out[i] = elevSampled[ptr] + frac * ((elevSampled[ptr + 1] ?? elevSampled[ptr]) - elevSampled[ptr]);
    }
    return out;
  } catch {
    return null;
  }
}

function parseOpenMeteoHourlyPayload(
  h: Record<string, Array<number | null> | string[]>
): HourlyWeatherPoint[] | null {
  if (!h || !Array.isArray(h.time) || h.time.length < 24) return null;
  const temps = h.temperature_2m as Array<number | null> | undefined;
  const winds = h.wind_direction_10m as Array<number | null> | undefined;
  // Reject ERA5 archive lag responses filled with nulls
  if (!temps || !winds || temps[0] === null || winds[0] === null) return null;

  const out: HourlyWeatherPoint[] = [];
  const count = Math.min(48, h.time.length);
  let prevWd = Number(winds[0] ?? 180.0);
  for (let i = 0; i < count; i++) {
    const wdRaw = winds?.[i];
    const wd = typeof wdRaw === "number" && Number.isFinite(wdRaw) ? wdRaw : prevWd;
    prevWd = wd;
    out.push({
      hour: i,
      ta_c: Number((temps?.[i] as number | null) ?? 26.0),
      td_c: Number((h.dew_point_2m?.[i] as number | null) ?? 17.0),
      vpd_kpa: Number((h.vapour_pressure_deficit?.[i] as number | null) ?? 1.2),
      wind_speed_10m: Number((h.wind_speed_10m?.[i] as number | null) ?? 3.0),
      wind_dir_10m: wd,
      dni: Number((h.direct_normal_irradiance?.[i] as number | null) ?? 0.0),
      dhi: Number((h.diffuse_radiation?.[i] as number | null) ?? 0.0),
      p_mb: Number((h.surface_pressure?.[i] as number | null) ?? 1012.0),
    });
  }
  return out;
}

async function fetchOpenMeteoHourly(
  lat: number,
  lon: number,
  dateIso: string,
  tzName: string
): Promise<{ hourly: HourlyWeatherPoint[]; source: string }> {
  const targetMs = Date.parse(`${dateIso}T12:00:00Z`);
  const deltaDays = Number.isFinite(targetMs) ? (Date.now() - targetMs) / 86400000 : 0;

  const candidates =
    deltaDays > 5
      ? [
          {
            url: "https://archive-api.open-meteo.com/v1/archive",
            source: `Open-Meteo ERA5 (${dateIso})`,
          },
          {
            url: "https://api.open-meteo.com/v1/forecast",
            source: `Open-Meteo Reanalysis (${dateIso})`,
          },
        ]
      : [
          {
            url: "https://api.open-meteo.com/v1/forecast",
            source: `Open-Meteo Forecast (${dateIso})`,
          },
        ];

  // Fetch through the following day so late-evening or multi-hour runs crossing
  // midnight keep transitioning across real wind direction/temperature shifts.
  const nextDayMs = Number.isFinite(targetMs) ? targetMs + 86400000 : NaN;
  const endDateIso = Number.isFinite(nextDayMs)
    ? new Date(nextDayMs).toISOString().slice(0, 10)
    : dateIso;

  const params = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly:
      "temperature_2m,dew_point_2m,vapour_pressure_deficit,wind_speed_10m,wind_direction_10m,direct_normal_irradiance,diffuse_radiation,surface_pressure",
    start_date: dateIso,
    end_date: endDateIso,
    wind_speed_unit: "ms",
    timezone: tzName || "auto",
  });

  for (const cand of candidates) {
    try {
      const res = await fetchWithTimeout(`${cand.url}?${params.toString()}`, {}, 6500);
      if (!res.ok) continue;
      const json = (await res.json()) as {
        hourly?: Record<string, Array<number | null> | string[]>;
      };
      const parsed = json.hourly ? parseOpenMeteoHourlyPayload(json.hourly) : null;
      if (parsed) {
        return { hourly: parsed, source: cand.source };
      }
    } catch {
      // Try next candidate
    }
  }

  return {
    hourly: syntheticDiurnalWeather(lat),
    source: "Diurnal Solar/Thermal Baseline (API Fallback)",
  };
}

async function fetchNoaaMetarBaseline(lat: number, lon: number) {
  const bbox = `${(lat - 0.6).toFixed(2)},${(lon - 0.6).toFixed(2)},${(lat + 0.6).toFixed(2)},${(lon + 0.6).toFixed(2)}`;
  const url = `https://aviationweather.gov/api/data/metar?bbox=${bbox}&format=json`;
  try {
    const res = await fetchWithTimeout(url, {}, 4500);
    if (!res.ok) return null;
    const items = (await res.json()) as Array<Record<string, unknown>>;
    if (Array.isArray(items) && items.length > 0) {
      const best = items[0];
      return {
        icao: String(best.icaoId ?? "METAR"),
        temp_c: typeof best.temp === "number" ? best.temp : null,
        dewp_c: typeof best.dewp === "number" ? best.dewp : null,
        wspd_ms: typeof best.wspd === "number" ? Number((best.wspd * 0.514444).toFixed(2)) : null,
        wdir: typeof best.wdir === "number" ? best.wdir : null,
        altim_mb: typeof best.altim === "number" ? best.altim : null,
        rawOb: String(best.rawOb ?? ""),
      };
    }
  } catch {
    return null;
  }
  return null;
}

interface OsmMicroFeature {
  lat: number;
  lon: number;
  surface: string;
  albedo: number;
}

async function fetchOsmMicroclimate(
  minLat: number,
  minLon: number,
  maxLat: number,
  maxLon: number
): Promise<{ features: OsmMicroFeature[]; source: string }> {
  const pad = 0.002;
  const bboxStr = `${(minLat - pad).toFixed(5)},${(minLon - pad).toFixed(5)},${(maxLat + pad).toFixed(5)},${(maxLon + pad).toFixed(5)}`;
  const query = `
    [out:json][timeout:6];
    (
      way["surface"](${bboxStr});
      way["landuse"~"forest|grass|meadow|park|residential|commercial"](${bboxStr});
      way["natural"~"wood|scrub|water"](${bboxStr});
    );
    out center 250;
  `;
  try {
    const body = new URLSearchParams({ data: query });
    const res = await fetchWithTimeout(
      "https://overpass-api.de/api/interpreter",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      },
      6000
    );
    if (!res.ok) throw new Error("Overpass error");
    const json = (await res.json()) as {
      elements?: Array<{ center?: { lat: number; lon: number }; tags?: Record<string, string> }>;
    };
    const elements = json.elements ?? [];
    const features: OsmMicroFeature[] = [];
    for (const el of elements) {
      if (!el.center) continue;
      const tags = el.tags ?? {};
      const surf = tags.surface;
      const alb =
        surf && SURFACE_ALBEDO_MAP[surf] !== undefined ? SURFACE_ALBEDO_MAP[surf] : 0.16;
      features.push({
        lat: el.center.lat,
        lon: el.center.lon,
        surface: surf || tags.natural || tags.landuse || "asphalt",
        albedo: alb,
      });
    }
    return { features, source: `OSM Overpass (${features.length} features)` };
  } catch {
    return { features: [], source: "OSM Heuristic Surface Baseline" };
  }
}

export async function enrichRouteContext(
  segments: RouteSegment[],
  dateIso: string,
  useMetar = false,
  tzName = "auto",
  tzOffsetMin = 0
): Promise<EnrichResponse> {
  const mid = segments[Math.floor(segments.length / 2)];
  const lat0 = mid.lat;
  const lon0 = mid.lon;
  const safeTz = tzName || "auto";
  const cacheKey = SpatialTTLCache.makeSpatialKey(
    "enrich_v3",
    lat0,
    lon0,
    `${dateIso}:tz=${safeTz}:m${useMetar ? 1 : 0}`
  );
  const cached = spatialCache.get<EnrichResponse>(cacheKey);
  if (cached) {
    return { ...cached, cache_status: "HIT (15m TTL)" };
  }

  const lats = segments.map((s) => s.lat);
  const lons = segments.map((s) => s.lon);
  const coords: Array<[number, number]> = segments.map((s) => [s.lat, s.lon]);

  const targetMs = Date.parse(`${dateIso}T12:00:00Z`);
  const deltaDays = Number.isFinite(targetMs) ? (Date.now() - targetMs) / 86400000 : 0;
  const allowLiveMetar = useMetar && Math.abs(deltaDays) <= 1.5;

  const [demElev, weatherRes, osm, metar] = await Promise.all([
    fetchCopernicusDem(coords),
    fetchOpenMeteoHourly(lat0, lon0, dateIso, safeTz),
    fetchOsmMicroclimate(
      Math.min(...lats),
      Math.min(...lons),
      Math.max(...lats),
      Math.max(...lons)
    ),
    allowLiveMetar ? fetchNoaaMetarBaseline(lat0, lon0) : Promise.resolve(null),
  ]);

  const hourly = weatherRes.hourly;
  if (metar) {
    const nowLocalMs = Date.now() + tzOffsetMin * 60000;
    const nowLocalHour = new Date(nowLocalMs).getUTCHours();
    const refH = hourly[nowLocalHour] ?? hourly[12];
    const dt =
      metar.temp_c !== null && refH ? Math.max(-5, Math.min(5, metar.temp_c - refH.ta_c)) : 0;
    const dtd =
      metar.dewp_c !== null && refH ? Math.max(-5, Math.min(5, metar.dewp_c - refH.td_c)) : 0;
    const dws =
      metar.wspd_ms !== null && refH ? Math.max(-4, Math.min(4, metar.wspd_ms - refH.wind_speed_10m)) : 0;

    // Apply METAR adjustment with a smooth time-decay centered on the current observation hour
    // so live readings calibrate nearby hours without flattening wind-direction shifts earlier or later in the day.
    const dayOffsetHours = Number.isFinite(targetMs)
      ? Math.round((nowLocalMs - Date.parse(`${dateIso}T00:00:00Z`)) / 3600000)
      : nowLocalHour;
    for (let idx = 0; idx < hourly.length; idx++) {
      const h = hourly[idx];
      const distHrs = Math.abs(idx - dayOffsetHours);
      const decay = distHrs <= 2 ? 1 : distHrs >= 7 ? 0 : 1 - (distHrs - 2) / 5;
      const w = 0.5 * decay;
      if (w <= 0.01) continue;
      if (metar.temp_c !== null) h.ta_c = Number((h.ta_c + dt * w).toFixed(2));
      if (metar.dewp_c !== null) h.td_c = Number((h.td_c + dtd * w).toFixed(2));
      if (metar.wspd_ms !== null) {
        h.wind_speed_10m = Number(Math.max(0.2, h.wind_speed_10m + dws * w).toFixed(2));
      }
      if (metar.wdir !== null) {
        // Shortest-arc circular blend toward observed airport METAR wind direction
        const diff = ((((metar.wdir - h.wind_dir_10m) % 360) + 540) % 360) - 180;
        h.wind_dir_10m = Number((((h.wind_dir_10m + diff * w) + 360) % 360).toFixed(1));
      }
      if (metar.altim_mb !== null) {
        h.p_mb = Number((h.p_mb + (metar.altim_mb - h.p_mb) * decay).toFixed(1));
      }
    }
  }

  const segMicro = segments.map((s, i) => {
    let alb = s.albedo ?? 0.16;
    let surf = s.surface ?? "asphalt";
    if (osm.features.length > 0) {
      let bestD2 = Infinity;
      let bestF: OsmMicroFeature | null = null;
      for (const f of osm.features) {
        const d2 = (f.lat - s.lat) ** 2 + (f.lon - s.lon) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestF = f;
        }
      }
      if (bestF && bestD2 < 0.0015 ** 2) {
        alb = bestF.albedo;
        surf = bestF.surface;
      }
    }
    const elev = demElev ? demElev[i] : s.ele ?? 10.0;
    return {
      ele: Number(elev.toFixed(2)),
      albedo: Number(alb.toFixed(3)),
      surface: surf,
    };
  });

  const payload: EnrichResponse = {
    hourly_weather: hourly,
    seg_micro: segMicro,
    sources: {
      weather: weatherRes.source,
      dem: demElev ? "Copernicus 90m DEM" : "Activity Elevation Baseline",
      osm: osm.source,
      metar,
    },
    cache_status: "MISS (Fetched & Cached 15m)",
  };

  spatialCache.set(cacheKey, payload);
  return payload;
}
