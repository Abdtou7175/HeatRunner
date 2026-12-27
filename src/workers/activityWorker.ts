/**
 * Client-Side Web Worker:
 * 1. Parses .GPX XML files entirely in-browser (including HR, cadence & speed extensions).
 * 2. Pulls Strava API v3 /activities/{id}/streams directly from the browser when requested.
 * 3. Resamples streams into uniform 50-meter micro-segments with exact compass bearings.
 */

const EARTH_RADIUS_M = 6371000;

interface RawPoint {
  lat: number;
  lon: number;
  ele: number;
  time: number;
  hr: number | null;
  cadence: number | null;
  velocity_ms?: number | null;
}

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rlat1 = (lat1 * Math.PI) / 180;
  const rlat2 = (lat2 * Math.PI) / 180;
  const dlat = rlat2 - rlat1;
  const dlon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dlat / 2) ** 2 +
    Math.cos(rlat1) * Math.cos(rlat2) * Math.sin(dlon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function compassBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dlam = ((lon2 - lon1) * Math.PI) / 180;
  const y = Math.sin(dlam) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dlam);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function classifySportString(raw: string): "running" | "cycling" | null {
  const t = raw.toLowerCase();
  if (!t) return null;
  if (
    t.includes("cycl") ||
    t.includes("ride") ||
    t.includes("bik") ||
    t.includes("mtb") ||
    t.includes("gravel") ||
    t.includes("ebike") ||
    t.includes("handcycle") ||
    t.includes("velomobile") ||
    t.includes("zwift") ||
    t.includes("peloton")
  ) {
    return "cycling";
  }
  if (
    t.includes("run") ||
    t.includes("walk") ||
    t.includes("jog") ||
    t.includes("hike") ||
    t.includes("marathon") ||
    t.includes("trail")
  ) {
    return "running";
  }
  return null;
}

function detectGpxSportHint(text: string, fileName = ""): "running" | "cycling" | null {
  const typeM = /<type>([^<]+)<\/type>/i.exec(text);
  if (typeM) {
    const byType = classifySportString(typeM[1]);
    if (byType) return byType;
  }
  const nameM = /<trk[\s\S]*?<name>([^<]+)<\/name>/i.exec(text) || /<name>([^<]+)<\/name>/i.exec(text);
  if (nameM) {
    const byName = classifySportString(nameM[1]);
    if (byName) return byName;
  }
  return classifySportString(fileName);
}

function parseGPX(
  text: string,
  fileName = ""
): { pts: RawPoint[]; sportHint: "running" | "cycling" | null } {
  const pts: RawPoint[] = [];
  const sportHint = detectGpxSportHint(text, fileName);
  const metaTimeM = /<metadata[\s\S]*?<time>([^<]+)<\/time>[\s\S]*?<\/metadata>/i.exec(text);
  const fallbackBaseTs =
    metaTimeM && Number.isFinite(Date.parse(metaTimeM[1])) ? Date.parse(metaTimeM[1]) / 1000 : null;

  const trkptRegex = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/gi;
  let match: RegExpExecArray | null;
  while ((match = trkptRegex.exec(text)) !== null) {
    const attrs = match[1];
    const inner = match[2];
    const latM = /lat=["']([^"']+)["']/i.exec(attrs);
    const lonM = /lon=["']([^"']+)["']/i.exec(attrs);
    if (!latM || !lonM) continue;

    const eleM = /<ele>([^<]+)<\/ele>/i.exec(inner);
    const timeM = /<time>([^<]+)<\/time>/i.exec(inner);
    const hrM = /<(?:[a-z0-9_]+:)?(?:hr|heartrate)>([^<]+)<\/(?:[a-z0-9_]+:)?(?:hr|heartrate)>/i.exec(inner);
    const cadM = /<(?:[a-z0-9_]+:)?(?:cad|cadence)>([^<]+)<\/(?:[a-z0-9_]+:)?(?:cad|cadence)>/i.exec(inner);
    const spdM = /<(?:[a-z0-9_]+:)?speed>([^<]+)<\/(?:[a-z0-9_]+:)?speed>/i.exec(inner);

    const parsedTs = timeM ? Date.parse(timeM[1]) / 1000 : NaN;
    const ptTime = Number.isFinite(parsedTs)
      ? parsedTs
      : fallbackBaseTs !== null
        ? fallbackBaseTs + pts.length
        : pts.length;

    const hrVal = hrM ? parseFloat(hrM[1]) : NaN;
    const cadVal = cadM ? parseFloat(cadM[1]) : NaN;
    const spdVal = spdM ? parseFloat(spdM[1]) : NaN;

    pts.push({
      lat: parseFloat(latM[1]),
      lon: parseFloat(lonM[1]),
      ele: eleM ? parseFloat(eleM[1]) : 10.0,
      time: ptTime,
      hr: Number.isFinite(hrVal) && hrVal > 20 ? hrVal : null,
      cadence: Number.isFinite(cadVal) && cadVal > 0 ? cadVal : null,
      velocity_ms: Number.isFinite(spdVal) && spdVal > 0 ? spdVal : null,
    });
  }
  return { pts, sportHint };
}

function isTrackRawPoints(rawPts: RawPoint[], cumDist: number[]): boolean {
  const n = rawPts.length;
  const totalDist = cumDist[n - 1];
  if (n < 20 || totalDist < 650) return false;

  const sortedLats = rawPts.map((p) => p.lat).sort((a, b) => a - b);
  const sortedLons = rawPts.map((p) => p.lon).sort((a, b) => a - b);
  const p08 = Math.floor((n - 1) * 0.08);
  const p92 = Math.ceil((n - 1) * 0.92);
  const midLat = (sortedLats[p08] + sortedLats[p92]) * 0.5;
  const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
  const coreH = Math.max(10, (sortedLats[p92] - sortedLats[p08]) * 111320);
  const coreW = Math.max(10, (sortedLons[p92] - sortedLons[p08]) * 111320 * cosLat);
  const coreDiagM = Math.hypot(coreW, coreH);
  const coreMax = Math.max(coreW, coreH);
  const coreMin = Math.max(1, Math.min(coreW, coreH));
  const aspect = coreMax / coreMin;
  const compactionRatio = totalDist / Math.max(80, coreDiagM);

  if (
    coreDiagM < 95 ||
    coreDiagM > 300 ||
    coreMax > 265 ||
    aspect > 4.5 ||
    compactionRatio < 3.2
  ) {
    return false;
  }

  // Sum signed heading turn along ~22m chords so 1Hz GPS jitter doesn't inflate turn count
  let totalTurnDeg = 0;
  let prevBearing: number | null = null;
  let anchorIdx = 0;
  for (let i = 1; i < n; i++) {
    if (cumDist[i] - cumDist[anchorIdx] < 22) continue;
    const b = compassBearingDeg(
      rawPts[anchorIdx].lat,
      rawPts[anchorIdx].lon,
      rawPts[i].lat,
      rawPts[i].lon
    );
    if (prevBearing !== null) {
      const dB = ((((b - prevBearing) % 360) + 540) % 360) - 180;
      totalTurnDeg += dB;
    }
    prevBearing = b;
    anchorIdx = i;
  }

  return Math.abs(totalTurnDeg) >= 520;
}

function resampleTo50mMicroSegments(
  rawPts: RawPoint[],
  sportHint: "running" | "cycling" | null = null
) {
  if (rawPts.length < 2) {
    throw new Error("Activity has fewer than 2 valid GPS trackpoints.");
  }

  const hasNativeSpeed = rawPts.some((p) => p.velocity_ms != null && Number.isFinite(p.velocity_ms));
  const cumDist = [0];
  for (let i = 1; i < rawPts.length; i++) {
    const d = haversineM(rawPts[i - 1].lat, rawPts[i - 1].lon, rawPts[i].lat, rawPts[i].lon);
    cumDist.push(cumDist[i - 1] + d);
    const dt = Math.max(0.5, (rawPts[i].time || i) - (rawPts[i - 1].time || i - 1));
    if (rawPts[i].velocity_ms == null) {
      rawPts[i].velocity_ms = Math.min(18.0, d / dt);
    }
  }
  rawPts[0].velocity_ms = rawPts[1].velocity_ms ?? 3.5;

  // Normalize half-cadence (cycles/min -> steps/min) for running activities
  const inferredRunning =
    sportHint === "running" ||
    (sportHint === null &&
      rawPts.reduce((acc, p) => acc + (p.velocity_ms ?? 0), 0) / rawPts.length < 5.8);
  if (inferredRunning) {
    const nonZeroCads = rawPts.map((p) => p.cadence).filter((c): c is number => c != null && c > 20);
    if (nonZeroCads.length > 0) {
      const avgCad = nonZeroCads.reduce((a, b) => a + b, 0) / nonZeroCads.length;
      if (avgCad > 45 && avgCad <= 122) {
        for (const p of rawPts) {
          if (p.cadence != null && p.cadence > 20) {
            p.cadence = p.cadence * 2;
          }
        }
      }
    }
  }

  const totalDist = cumDist[cumDist.length - 1];
  const isTrack = inferredRunning && isTrackRawPoints(rawPts, cumDist);
  // Use ultra-high 6m resolution (~66 points per 400m lap) exclusively for track intervals
  // while keeping non-track routes at 50m segments.
  const stepM = isTrack
    ? Number(Math.max(6.0, totalDist / 2500).toFixed(2))
    : 50.0;
  const nSeg = Math.max(2, Math.floor(totalDist / stepM));
  const segments = [];

  const sampleAt = (targetD: number) => {
    let lo = 0;
    let hi = cumDist.length - 2;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumDist[mid + 1] < targetD) lo = mid + 1;
      else hi = mid;
    }
    const d0 = cumDist[lo];
    const d1 = cumDist[lo + 1];
    const frac = d1 > d0 ? (targetD - d0) / (d1 - d0) : 0;
    const p0 = rawPts[lo];
    const p1 = rawPts[lo + 1];
    return {
      lat: p0.lat + frac * (p1.lat - p0.lat),
      lon: p0.lon + frac * (p1.lon - p0.lon),
      ele: p0.ele + frac * (p1.ele - p0.ele),
      time: p0.time + frac * (p1.time - p0.time),
      hr: p0.hr != null && p1.hr != null ? p0.hr + frac * (p1.hr - p0.hr) : p0.hr,
      cadence:
        p0.cadence != null && p1.cadence != null
          ? p0.cadence + frac * (p1.cadence - p0.cadence)
          : p0.cadence,
      velocity_ms:
        (p0.velocity_ms ?? 3.5) + frac * ((p1.velocity_ms ?? 3.5) - (p0.velocity_ms ?? 3.5)),
    };
  };

  for (let i = 0; i < nSeg; i++) {
    const dStart = i * stepM;
    const dEnd = (i + 1) * stepM;
    const a = sampleAt(dStart);
    const b = sampleAt(dEnd);
    const bearing = compassBearingDeg(a.lat, a.lon, b.lat, b.lon);
    const grade = isTrack
      ? Math.max(-0.08, Math.min(0.08, (b.ele - a.ele) / stepM))
      : Math.max(-0.45, Math.min(0.45, (b.ele - a.ele) / stepM));

    // When GPX lacks native <speed>, derive velocity over a clean window (~18m on tracks, stepM elsewhere)
    let velMs = a.velocity_ms || 3.5;
    if (!hasNativeSpeed) {
      const halfPad = isTrack ? stepM : 0;
      const wStart = Math.max(0, dStart - halfPad);
      const wEnd = Math.min(totalDist, dEnd + halfPad);
      const aw = halfPad > 0 ? sampleAt(wStart) : a;
      const bw = halfPad > 0 ? sampleAt(wEnd) : b;
      const dtWin = bw.time - aw.time;
      const distWin = wEnd - wStart;
      if (Number.isFinite(dtWin) && dtWin > (isTrack ? 0.8 : 1.5) && dtWin < 120 && distWin > 1) {
        velMs = Math.max(0.8, Math.min(18.0, distWin / dtWin));
      } else {
        velMs = Math.max(0.8, Math.min(18.0, velMs));
      }
    } else {
      velMs = Math.max(0.8, Math.min(18.0, velMs));
    }

    segments.push({
      lat: Number(a.lat.toFixed(6)),
      lon: Number(a.lon.toFixed(6)),
      ele: Number(a.ele.toFixed(2)),
      bearing: Number(bearing.toFixed(2)),
      grade: Number(grade.toFixed(4)),
      dist_m: stepM,
      hr: a.hr != null ? Number(a.hr.toFixed(1)) : null,
      cadence: a.cadence != null && a.cadence > 20 ? Number(a.cadence.toFixed(1)) : null,
      velocity_ms: Number(velMs.toFixed(2)),
      albedo: 0.16,
      surface: "asphalt",
    });
  }

  const validVels = segments
    .map((s) => s.velocity_ms)
    .filter((v): v is number => v != null && Number.isFinite(v) && v >= 0.8 && v <= 18.0);
  const meanSpeedMs =
    validVels.length > 0
      ? Number((validVels.reduce((a, b) => a + b, 0) / validVels.length).toFixed(2))
      : 3.5;

  const rawStart = rawPts[0].time;
  const hasRealTimestamp = Number.isFinite(rawStart) && rawStart > 1e8;
  const startTs = hasRealTimestamp ? rawStart : Date.now() / 1000;
  const startDateObj = new Date(startTs * 1000);
  const y = startDateObj.getFullYear();
  const m = String(startDateObj.getMonth() + 1).padStart(2, "0");
  const d = String(startDateObj.getDate()).padStart(2, "0");
  const dateIso = `${y}-${m}-${d}`;
  const localHours = startDateObj.getHours() + startDateObj.getMinutes() / 60;
  const startHourLocal = Math.min(23.5, Math.max(0, Math.round(localHours * 2) / 2));

  const resolvedSport: "running" | "cycling" =
    sportHint ?? (meanSpeedMs >= 5.8 ? "cycling" : "running");

  return {
    segments,
    totalKm: Number((totalDist / 1000).toFixed(2)),
    dateIso,
    startHourLocal,
    hasRealTimestamp,
    meanSpeedMs,
    detectedSport: resolvedSport,
    rawCount: rawPts.length,
  };
}

self.onmessage = async (event: MessageEvent) => {
  const { type, payload } = event.data;
  try {
    if (type === "PARSE_FILE") {
      const { name, buffer } = payload as { name: string; buffer: ArrayBuffer };
      if (!name.toLowerCase().endsWith(".gpx")) {
        throw new Error("Unsupported file format. Please upload a .GPX activity file.");
      }
      const text = new TextDecoder().decode(buffer);
      const { pts, sportHint } = parseGPX(text, name);
      const resampled = resampleTo50mMicroSegments(pts, sportHint);
      self.postMessage({ ok: true, type: "PARSED_ROUTE", name, ...resampled });
    } else if (type === "PULL_STRAVA") {
      const { activityId } = payload as { activityId: string };
      const proxyUrl = `/api/strava/activities/${encodeURIComponent(activityId)}/streams`;
      const resp = await fetch(proxyUrl, { credentials: "include" });
      if (!resp.ok) {
        const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || `Strava stream request failed (${resp.status}).`);
      }
      const { streams, meta } = (await resp.json()) as {
        streams: Record<string, { data?: unknown[] }>;
        meta?: {
          name?: string;
          start_date?: string;
          type?: string;
          sport_type?: string;
        } | null;
      };

      let actName = `Strava Activity #${activityId}`;
      let baseTs = Date.now() / 1000;
      let sportHint: "running" | "cycling" | null = null;
      if (meta) {
        if (meta.name) actName = meta.name;
        if (meta.start_date && Number.isFinite(Date.parse(meta.start_date))) {
          baseTs = Date.parse(meta.start_date) / 1000;
        }
        sportHint =
          classifySportString(meta.sport_type || meta.type || "") ??
          classifySportString(meta.name || "");
      }

      const latlng = (streams?.latlng?.data as Array<[number, number]>) || [];
      if (latlng.length < 2) {
        throw new Error("This Strava activity does not contain GPS coordinates.");
      }
      const alt = (streams?.altitude?.data as number[]) || [];
      const vel = (streams?.velocity_smooth?.data as number[]) || [];
      const hr = (streams?.heartrate?.data as number[]) || [];
      const cad = (streams?.cadence?.data as number[]) || [];
      const tm = (streams?.time?.data as number[]) || [];
      const rawPts: RawPoint[] = latlng.map((pt, i) => ({
        lat: pt[0],
        lon: pt[1],
        ele: alt[i] ?? 10.0,
        time: baseTs + (tm[i] ?? i),
        velocity_ms: vel[i] ?? null,
        hr: hr[i] ?? null,
        cadence: cad[i] ?? null,
      }));
      const resampled = resampleTo50mMicroSegments(rawPts, sportHint);
      self.postMessage({
        ok: true,
        type: "PARSED_ROUTE",
        name: actName,
        ...resampled,
      });
    }
  } catch (err) {
    self.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
