export interface LatLonPoint {
  lat: number;
  lon: number;
}

/**
 * Decodes a Google/Strava encoded polyline string into lat/lon pairs.
 */
export function decodePolyline(encoded: string | null | undefined): LatLonPoint[] {
  if (!encoded || typeof encoded !== "string") return [];
  const points: LatLonPoint[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const len = encoded.length;

  while (index < len) {
    let result = 0;
    let shift = 0;
    let byte = 0;
    do {
      if (index >= len) return points;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    result = 0;
    shift = 0;
    do {
      if (index >= len) return points;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lon += result & 1 ? ~(result >> 1) : result >> 1;

    points.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }

  return points;
}

export interface PolylineSvgGeometry {
  pathD: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

/**
 * Converts a Strava summary polyline into aspect-ratio-preserving SVG path geometry
 * fitted comfortably inside the given viewBox dimensions.
 */
export function buildPolylineSvg(
  encoded: string | null | undefined,
  width: number,
  height: number,
  padding = 8
): PolylineSvgGeometry | null {
  const pts = decodePolyline(encoded);
  if (pts.length < 2) return null;

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const p of pts) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }

  const midLatRad = (((minLat + maxLat) * 0.5) * Math.PI) / 180;
  const cosLat = Math.max(0.2, Math.cos(midLatRad));
  const spanX = Math.max((maxLon - minLon) * cosLat, 1e-6);
  const spanY = Math.max(maxLat - minLat, 1e-6);
  const innerW = Math.max(4, width - padding * 2);
  const innerH = Math.max(4, height - padding * 2);
  const scale = Math.min(innerW / spanX, innerH / spanY);
  const offX = padding + (innerW - spanX * scale) * 0.5;
  const offY = padding + (innerH - spanY * scale) * 0.5;

  const mapPt = (p: LatLonPoint): [number, number] => [
    offX + (p.lon - minLon) * cosLat * scale,
    offY + (maxLat - p.lat) * scale,
  ];

  // Downsample only if unusually dense so SVG stays super lightweight
  const step = pts.length > 160 ? Math.ceil(pts.length / 160) : 1;
  const sampled: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i += step) {
    sampled.push(mapPt(pts[i]));
  }
  const lastRaw = mapPt(pts[pts.length - 1]);
  const prev = sampled[sampled.length - 1];
  if (!prev || prev[0] !== lastRaw[0] || prev[1] !== lastRaw[1]) {
    sampled.push(lastRaw);
  }

  const pathD = sampled
    .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
    .join(" ");

  return {
    pathD,
    startX: sampled[0][0],
    startY: sampled[0][1],
    endX: sampled[sampled.length - 1][0],
    endY: sampled[sampled.length - 1][1],
  };
}
