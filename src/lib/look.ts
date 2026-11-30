import type { GeodeticLocation } from "satellite.js";
import {
  geodeticToEcf,
  gstime,
  radiansToDegrees,
  sgp4,
  type SatRec,
} from "@/lib/sgp4";

/** Julian date of Unix epoch (1970-01-01T00:00:00Z). */
export const UNIX_EPOCH_JD = 2_440_587.5;
const MS_PER_DAY = 86_400_000;
const EARTH_RADIUS_KM = 6378.135;

export type EciVec = { x: number; y: number; z: number };

export type ObserverFrame = GeodeticLocation & {
  x: number;
  y: number;
  z: number;
  sinLat: number;
  cosLat: number;
  sinLon: number;
  cosLon: number;
};

export type LookAngles = {
  azimuth: number;
  elevation: number;
  rangeSat: number;
};

export function unixMsToJd(ms: number): number {
  return UNIX_EPOCH_JD + ms / MS_PER_DAY;
}

export function minutesSinceEpoch(satrec: SatRec, jd: number): number {
  return (jd - satrec.jdsatepoch) * 1440;
}

export function observerFrame(observer: GeodeticLocation): ObserverFrame {
  const ecf = geodeticToEcf(observer);
  return {
    ...observer,
    ...ecf,
    sinLat: Math.sin(observer.latitude),
    cosLat: Math.cos(observer.latitude),
    sinLon: Math.sin(observer.longitude),
    cosLon: Math.cos(observer.longitude),
  };
}

/**
 * Look angles from a cached observer ECEF frame. Same geometry as
 * satellite.js `ecfToLookAngles`, without rebuilding the observer each sample.
 */
export function lookFromEci(
  eci: EciVec,
  gmst: number,
  obs: ObserverFrame,
): LookAngles {
  const cosg = Math.cos(gmst);
  const sing = Math.sin(gmst);
  const sx = eci.x * cosg + eci.y * sing;
  const sy = -eci.x * sing + eci.y * cosg;
  const sz = eci.z;
  const rx = sx - obs.x;
  const ry = sy - obs.y;
  const rz = sz - obs.z;
  const topS =
    obs.sinLat * obs.cosLon * rx + obs.sinLat * obs.sinLon * ry - obs.cosLat * rz;
  const topE = -obs.sinLon * rx + obs.cosLon * ry;
  const topZ =
    obs.cosLat * obs.cosLon * rx + obs.cosLat * obs.sinLon * ry + obs.sinLat * rz;
  const rangeSat = Math.hypot(topS, topE, topZ) || 1;
  return {
    azimuth: Math.atan2(-topE, topS) + Math.PI,
    elevation: Math.asin(Math.min(1, Math.max(-1, topZ / rangeSat))),
    rangeSat,
  };
}

/** Elevation only, for cheap horizon screening. */
export function elevationFromEci(
  eci: EciVec,
  gmst: number,
  obs: ObserverFrame,
): number {
  return lookFromEci(eci, gmst, obs).elevation;
}

/**
 * Circular mean-element ECI position using SGP4 secular rates (M, Ω, ω).
 * Close enough on Starlink (e ~ 1e-4) to screen which samples need full SGP4.
 */
export function meanEciKm(satrec: SatRec, tsinceMin: number): EciVec | null {
  const r = satrec.a * EARTH_RADIUS_KM;
  if (!Number.isFinite(r) || r < 6500 || r > 8000) return null;
  const u = satrec.mo + satrec.mdot * tsinceMin + satrec.argpo + satrec.argpdot * tsinceMin;
  const node = satrec.nodeo + satrec.nodedot * tsinceMin;
  const cosu = Math.cos(u);
  const sinu = Math.sin(u);
  const cosi = Math.cos(satrec.inclo);
  const sini = Math.sin(satrec.inclo);
  const cosn = Math.cos(node);
  const sinn = Math.sin(node);
  return {
    x: r * (cosn * cosu - sinn * sinu * cosi),
    y: r * (sinn * cosu + cosn * sinu * cosi),
    z: r * (sinu * sini),
  };
}

export function meanLook(
  satrec: SatRec,
  jd: number,
  obs: ObserverFrame,
): LookAngles | null {
  const eci = meanEciKm(satrec, minutesSinceEpoch(satrec, jd));
  if (!eci) return null;
  return lookFromEci(eci, gstime(jd), obs);
}

/**
 * True if a circular orbit at `inclo` / `altKm` can ever reach `minElDeg`
 * for an observer at `obsLatRad`. Uses the closest point on the ground track
 * latitude band (same longitude as the observer).
 */
export function orbitCanReachElevation(
  incloRad: number,
  altKm: number,
  obsLatRad: number,
  minElDeg: number,
): boolean {
  if (!Number.isFinite(incloRad) || !Number.isFinite(altKm) || altKm < 200) {
    return true;
  }
  const inc = Math.min(incloRad, Math.PI - incloRad);
  const dLat = Math.max(0, Math.abs(obsLatRad) - inc);
  const rEarth = 6378.137;
  const rSat = rEarth + altKm;
  const psi = dLat;
  const el = Math.atan2(rSat * Math.cos(psi) - rEarth, rSat * Math.sin(psi) || 1e-9);
  return el * (180 / Math.PI) >= minElDeg - 3;
}

export type TimeSpan = { startMs: number; endMs: number };

const OVERHEAD_MEAN_NOW_SKIP_DEG = -12;
const OVERHEAD_MEAN_SOON_KEEP_DEG = 6;
const OVERHEAD_RISE_EL_DEG = 6;
const RISE_LOOKAHEAD_MS = 4 * 60_000;

function sgp4ElevationDeg(
  satrec: SatRec,
  jd: number,
  gmst: number,
  obs: ObserverFrame,
): number {
  const pv = sgp4(satrec, minutesSinceEpoch(satrec, jd));
  if (!pv?.position) return -90;
  return radiansToDegrees(elevationFromEci(pv.position, gmst, obs));
}

/**
 * Elevation used by the overhead API: 0°+ now, or a rising craft (>= 6° in 4 minutes).
 * `screen` applies the mean-element skip used in production.
 */
export function overheadScoreDeg(
  satrec: SatRec,
  obs: ObserverFrame,
  nowMs: number,
  screen = true,
): number {
  const altKm = satrec.a * EARTH_RADIUS_KM - EARTH_RADIUS_KM;
  if (screen && !orbitCanReachElevation(satrec.inclo, altKm, obs.latitude, 0)) {
    return -90;
  }

  const jdNow = unixMsToJd(nowMs);
  const jdSoon = unixMsToJd(nowMs + RISE_LOOKAHEAD_MS);
  const gmstNow = gstime(jdNow);
  const gmstSoon = gstime(jdSoon);

  if (screen) {
    const meanNow = meanEciKm(satrec, minutesSinceEpoch(satrec, jdNow));
    const meanSoon = meanEciKm(satrec, minutesSinceEpoch(satrec, jdSoon));
    const meanElNow = meanNow
      ? radiansToDegrees(elevationFromEci(meanNow, gmstNow, obs))
      : -90;
    const meanElSoon = meanSoon
      ? radiansToDegrees(elevationFromEci(meanSoon, gmstSoon, obs))
      : -90;
    if (
      meanElNow < OVERHEAD_MEAN_NOW_SKIP_DEG &&
      meanElSoon < OVERHEAD_MEAN_SOON_KEEP_DEG
    ) {
      return -90;
    }
  }

  let bestEl = sgp4ElevationDeg(satrec, jdNow, gmstNow, obs);
  if (bestEl < 0) {
    const elSoon = sgp4ElevationDeg(satrec, jdSoon, gmstSoon, obs);
    if (elSoon >= OVERHEAD_RISE_EL_DEG) {
      bestEl = Math.max(bestEl, elSoon - OVERHEAD_RISE_EL_DEG);
    }
  }
  return bestEl;
}

export function spansFromHits(
  hits: number[],
  padMs: number,
  startMs: number,
  endMs: number,
  mergeGapMs = 3 * 60_000,
): TimeSpan[] {
  if (hits.length === 0) return [];
  const sorted = [...hits].sort((a, b) => a - b);
  const spans: TimeSpan[] = [];
  let lo = sorted[0];
  let hi = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] - hi <= mergeGapMs) {
      hi = sorted[i];
    } else {
      spans.push({
        startMs: Math.max(startMs, lo - padMs),
        endMs: Math.min(endMs, hi + padMs),
      });
      lo = sorted[i];
      hi = sorted[i];
    }
  }
  spans.push({
    startMs: Math.max(startMs, lo - padMs),
    endMs: Math.min(endMs, hi + padMs),
  });
  return spans;
}
