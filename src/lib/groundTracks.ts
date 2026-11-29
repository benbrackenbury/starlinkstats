import type { OMMJsonObject } from "satellite.js";
import {
  degreesLat,
  degreesLong,
  eciToGeodetic,
  gstime,
  json2satrec,
  propagate,
  type SatRec,
} from "@/lib/sgp4";
import {
  FALLBACK_SHELL_MEDIAN_ALT_KM,
  SHELLS,
  shellForInclination,
  type ShellId,
} from "@/lib/shellCatalog";

export { FALLBACK_SHELL_MEDIAN_ALT_KM, SHELLS, shellForInclination };
export type { ShellId };

export type TrackSegment = { points: string };

export type GroundTrack = {
  name: string;
  catalogId: number;
  inclinationDeg: number;
  epoch: string;
  shell: ShellId;
  periodMin: number;
  omm: OMMJsonObject;
  segments: TrackSegment[];
};

export type GroundTrackSet = {
  fetchedUtc: string;
  fetchedLabel: string;
  sourceLabel: string;
  sourceUrl: string;
  subsetNote: string;
  tracks: GroundTrack[];
  shellMedianAltKm?: Partial<Record<ShellId, number>>;
  live?: boolean;
};

export type GeoPosition = {
  lon: number;
  lat: number;
  altKm: number;
};

export type LiveFix = GeoPosition & {
  headingDeg: number;
};

/** Even step count so the midpoint sample (i = steps / 2) lands exactly on centerDate. */
export const FULL_ORBIT_STEPS = 96;

export function lonToX(lon: number) {
  return lon + 180;
}

export function latToY(lat: number) {
  return 90 - lat;
}

export function formatLat(lat: number) {
  return `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? "N" : "S"}`;
}

export function formatLon(lon: number) {
  return `${Math.abs(lon).toFixed(1)}°${lon >= 0 ? "E" : "W"}`;
}

export function satrecFromOmm(omm: OMMJsonObject): SatRec {
  return json2satrec(omm);
}

export function positionFromSatrec(
  satrec: SatRec,
  date: Date,
): GeoPosition | null {
  const pv = propagate(satrec, date);
  if (!pv?.position) return null;
  const geo = eciToGeodetic(pv.position, gstime(date));
  const lon = degreesLong(geo.longitude);
  const lat = degreesLat(geo.latitude);
  const altKm = geo.height;
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(altKm)) {
    return null;
  }
  return { lon, lat, altKm };
}

export function headingDeg(from: GeoPosition, to: GeoPosition) {
  let dx = lonToX(to.lon) - lonToX(from.lon);
  if (dx > 180) dx -= 360;
  if (dx < -180) dx += 360;
  const dy = latToY(to.lat) - latToY(from.lat);
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

function fmtPoint(lon: number, lat: number) {
  return `${lonToX(lon).toFixed(2)},${latToY(lat).toFixed(2)}`;
}

/**
 * Splits a sequence of (lon, lat) points into equirectangular SVG polyline
 * segments, cleanly interpolating crossings at the ±180° antimeridian so
 * tracks reach map edges without jumping across the globe.
 */
export function segmentsFromLonLat(
  points: { lon: number; lat: number }[],
): TrackSegment[] {
  const segments: TrackSegment[] = [];
  let current: string[] = [];
  let prev: { lon: number; lat: number } | null = null;

  for (const point of points) {
    if (prev !== null && Math.abs(point.lon - prev.lon) > 180) {
      const crossingEast = prev.lon > 0 && point.lon < 0;
      const edgeOut = crossingEast ? 180 : -180;
      const edgeIn = crossingEast ? -180 : 180;
      const unwrappedNextLon = crossingEast ? point.lon + 360 : point.lon - 360;
      const denom = unwrappedNextLon - prev.lon;
      const t =
        Math.abs(denom) > 1e-9
          ? Math.max(0, Math.min(1, (edgeOut - prev.lon) / denom))
          : 0.5;
      const crossLat = prev.lat + t * (point.lat - prev.lat);

      current.push(fmtPoint(edgeOut, crossLat));
      if (current.length > 1) segments.push({ points: current.join(" ") });
      current = [fmtPoint(edgeIn, crossLat)];
    }
    current.push(fmtPoint(point.lon, point.lat));
    prev = point;
  }
  if (current.length > 1) segments.push({ points: current.join(" ") });
  return segments;
}

export function samplePositions(
  satrec: SatRec,
  start: Date,
  durationMs: number,
  steps: number,
): GeoPosition[] {
  const points: GeoPosition[] = [];
  if (steps <= 0) return points;
  for (let i = 0; i <= steps; i += 1) {
    const date = new Date(start.getTime() + (durationMs * i) / steps);
    const geo = positionFromSatrec(satrec, date);
    if (geo) points.push(geo);
  }
  return points;
}

/**
 * Propagates one full orbital revolution centered on `centerDate`
 * (`[centerDate - period/2, centerDate + period/2]`) so the satellite's live
 * position at `centerDate` always sits directly on the 2D ground-track line.
 */
export function fullOrbitSegmentsAt(
  satrec: SatRec,
  periodMin: number,
  centerDate: Date,
  steps = FULL_ORBIT_STEPS,
): TrackSegment[] {
  const periodMs = periodMin * 60_000;
  if (!Number.isFinite(periodMs) || periodMs <= 0) return [];
  const start = new Date(centerDate.getTime() - periodMs * 0.5);
  const samples = samplePositions(satrec, start, periodMs, steps);
  return segmentsFromLonLat(samples);
}

export function trackForOmm(
  omm: OMMJsonObject,
  referenceDate = new Date(),
): GroundTrack | null {
  const meanMotion = Number(omm.MEAN_MOTION);
  if (!Number.isFinite(meanMotion) || meanMotion <= 0) return null;
  const satrec = json2satrec(omm);
  const periodMin = 1440 / meanMotion;
  const segments = fullOrbitSegmentsAt(
    satrec,
    periodMin,
    referenceDate,
    FULL_ORBIT_STEPS,
  );
  if (segments.length === 0) return null;

  return {
    name: omm.OBJECT_NAME,
    catalogId: Number(omm.NORAD_CAT_ID),
    inclinationDeg: Number(omm.INCLINATION),
    epoch: omm.EPOCH,
    shell: shellForInclination(Number(omm.INCLINATION)),
    periodMin,
    omm,
    segments,
  };
}
