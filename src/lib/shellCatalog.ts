import type { OMMJsonObject } from "satellite.js";
import {
  degreesLat,
  degreesLong,
  eciToGeodetic,
  gstime,
  json2satrec,
  propagate,
} from "./sgp4";

export const SHELLS = ["43", "53", "70", "97"] as const;
export type ShellId = (typeof SHELLS)[number];

/** WGS84 equatorial radius (km), matching CelesTrak SATCAT altitude conventions. */
export const WGS84_EQUATORIAL_RADIUS_KM = 6378.137;
export const EARTH_MU_KM3_S2 = 398_600.4418;

/**
 * Fallback per-shell median altitudes (km above WGS84 equatorial radius),
 * derived from CelesTrak Starlink GP medians (November 2026).
 * Replaced dynamically at runtime whenever the live CelesTrak catalog is loaded.
 */
export const FALLBACK_SHELL_MEDIAN_ALT_KM: Record<ShellId, number> = {
  "53": 463,
  "43": 483,
  "70": 475,
  "97": 466,
};

export const SHELL_NOMINAL_INCLINATION_DEG: Record<ShellId, number> = {
  "43": 43.0,
  "53": 53.15,
  "70": 70.0,
  "97": 97.4,
};

/** Maximum acceptable median GP epoch age (days) for live SGP4 propagation. */
export const MAX_GP_EPOCH_AGE_DAYS = 7;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const FEATURED_SHELL_ORDER: ShellId[] = ["53", "70", "43", "97"];

export function shellForInclination(inclinationDeg: number): ShellId {
  return SHELLS.reduce((best, shell) =>
    Math.abs(Number(shell) - inclinationDeg) <
    Math.abs(Number(best) - inclinationDeg)
      ? shell
      : best,
  );
}

export function ommEpochDate(epoch: string): Date {
  return new Date(epoch.endsWith("Z") ? epoch : `${epoch}Z`);
}

/**
 * Mean orbital altitude (km above WGS84 equatorial radius) from OMM mean motion
 * via Kepler's third law: a = (mu / n^2)^(1/3).
 */
export function meanAltitudeKmFromOmm(omm: OMMJsonObject): number {
  const meanMotion = Number(omm.MEAN_MOTION);
  if (!Number.isFinite(meanMotion) || meanMotion <= 0) return Number.NaN;
  const nRadPerSec = (meanMotion * 2 * Math.PI) / 86_400;
  const semiMajorAxisKm = Math.cbrt(
    EARTH_MU_KM3_S2 / (nRadPerSec * nRadPerSec),
  );
  return semiMajorAxisKm - WGS84_EQUATORIAL_RADIUS_KM;
}

/** Keplerian circular orbital period (seconds) for an altitude above WGS84 equator. */
export function keplerPeriodSecForAltitudeKm(altKm: number): number {
  const rKm = WGS84_EQUATORIAL_RADIUS_KM + Math.max(180, altKm);
  return 2 * Math.PI * Math.sqrt((rKm * rKm * rKm) / EARTH_MU_KM3_S2);
}

export function medianNumber(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function catalogMedianEpochMs(objects: OMMJsonObject[]): number | null {
  const epochs: number[] = [];
  for (const omm of objects) {
    const ms = ommEpochDate(String(omm.EPOCH ?? "")).getTime();
    if (Number.isFinite(ms)) epochs.push(ms);
  }
  return medianNumber(epochs);
}

/**
 * Guards against stale GP mirrors (e.g. months-old snapshots) whose TLE/OMM
 * elements would propagate to inaccurate LEO positions.
 */
export function isCatalogFresh(
  objects: OMMJsonObject[],
  now = new Date(),
  maxAgeDays = MAX_GP_EPOCH_AGE_DAYS,
): boolean {
  const medEpochMs = catalogMedianEpochMs(objects);
  if (medEpochMs === null) return false;
  const ageMs = now.getTime() - medEpochMs;
  // Reject stale catalogs (> maxAgeDays old) or wildly future-dated epochs (> 2 days ahead)
  return ageMs <= maxAgeDays * MS_PER_DAY && ageMs >= -2 * MS_PER_DAY;
}

export function isStarlinkPayload(omm: OMMJsonObject): boolean {
  const name = String(omm.OBJECT_NAME ?? "").toUpperCase();
  return name.startsWith("STARLINK") && !name.includes("DEB");
}

/**
 * Computes live per-shell median orbital altitudes (rounded km above WGS84
 * equatorial radius) across all valid Starlink payloads in the catalog.
 */
export function computeShellMedianAltitudes(
  objects: OMMJsonObject[],
): Partial<Record<ShellId, number>> {
  const byShell: Record<ShellId, number[]> = {
    "43": [],
    "53": [],
    "70": [],
    "97": [],
  };

  for (const omm of objects) {
    if (!isStarlinkPayload(omm)) continue;
    const inc = Number(omm.INCLINATION);
    if (!Number.isFinite(inc)) continue;
    const altKm = meanAltitudeKmFromOmm(omm);
    if (!Number.isFinite(altKm) || altKm < 250 || altKm > 1200) continue;
    byShell[shellForInclination(inc)].push(altKm);
  }

  const out: Partial<Record<ShellId, number>> = {};
  for (const shell of SHELLS) {
    const med = medianNumber(byShell[shell]);
    if (med !== null) {
      out[shell] = Math.round(med);
    }
  }
  return out;
}

function angularDistanceDeg(a: number, b: number): number {
  let diff = Math.abs(a - b) % 360;
  if (diff > 180) diff = 360 - diff;
  return diff;
}

function propagatesCleanly(omm: OMMJsonObject, now: Date): boolean {
  try {
    const satrec = json2satrec(omm);
    const pv = propagate(satrec, now);
    if (!pv?.position) return false;
    const geo = eciToGeodetic(pv.position, gstime(now));
    const lat = degreesLat(geo.latitude);
    const lon = degreesLong(geo.longitude);
    const alt = geo.height;
    return (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      Number.isFinite(alt) &&
      alt >= 360 &&
      alt <= 1200
    );
  } catch {
    return false;
  }
}

type RepresentativeCandidate = {
  omm: OMMJsonObject;
  catalogId: number;
  inc: number;
  altKm: number;
  ecc: number;
  mmDot: number;
  raan: number;
  epochAgeDays: number;
  isDtc: boolean;
};

/**
 * Deterministically selects `perShell` healthy, operational Starlink satellites
 * for each inclination shell (53°, 70°, 43°, 97°), anchored near each shell's
 * live median altitude and evenly spaced in RAAN so featured tracks never get
 * stuck on decaying disposal satellites.
 */
export function selectRepresentativeOmm(
  objects: OMMJsonObject[],
  options?: {
    now?: Date;
    perShell?: number;
    maxEpochAgeDays?: number;
  },
): OMMJsonObject[] {
  const now = options?.now ?? new Date();
  const perShell = options?.perShell ?? 3;
  const maxEpochAgeDays = options?.maxEpochAgeDays ?? MAX_GP_EPOCH_AGE_DAYS;
  const nowMs = now.getTime();

  const byShell: Record<ShellId, RepresentativeCandidate[]> = {
    "43": [],
    "53": [],
    "70": [],
    "97": [],
  };

  for (const omm of objects) {
    if (!isStarlinkPayload(omm)) continue;
    const catalogId = Number(omm.NORAD_CAT_ID);
    const inc = Number(omm.INCLINATION);
    const ecc = Number(omm.ECCENTRICITY);
    const raan = Number(omm.RA_OF_ASC_NODE);
    const mmDot = Number(omm.MEAN_MOTION_DOT ?? 0);
    const altKm = meanAltitudeKmFromOmm(omm);
    const epochMs = ommEpochDate(String(omm.EPOCH ?? "")).getTime();

    if (
      !Number.isFinite(catalogId) ||
      !Number.isFinite(inc) ||
      !Number.isFinite(ecc) ||
      !Number.isFinite(raan) ||
      !Number.isFinite(altKm) ||
      !Number.isFinite(epochMs)
    ) {
      continue;
    }

    const shell = shellForInclination(inc);
    byShell[shell].push({
      omm,
      catalogId,
      inc,
      altKm,
      ecc,
      mmDot: Number.isFinite(mmDot) ? mmDot : 0,
      raan,
      epochAgeDays: (nowMs - epochMs) / MS_PER_DAY,
      isDtc: /\[DTC\]/i.test(String(omm.OBJECT_NAME ?? "")),
    });
  }

  const selected: OMMJsonObject[] = [];

  for (const shell of FEATURED_SHELL_ORDER) {
    const all = byShell[shell];
    if (all.length === 0) continue;

    const medianAltKm =
      medianNumber(
        all.map((c) => c.altKm).filter((a) => a >= 250 && a <= 1200),
      ) ?? FALLBACK_SHELL_MEDIAN_ALT_KM[shell];
    const nominalInc = SHELL_NOMINAL_INCLINATION_DEG[shell];

    const strict = all.filter(
      (c) =>
        c.epochAgeDays <= maxEpochAgeDays &&
        c.epochAgeDays >= -2 &&
        c.altKm >= 400 &&
        c.altKm <= 650 &&
        Math.abs(c.altKm - medianAltKm) <= 25 &&
        Math.abs(c.inc - nominalInc) <= 2.0 &&
        c.ecc < 0.003 &&
        Math.abs(c.mmDot) < 0.005,
    );

    const nonDtcStrict = strict.filter((c) => !c.isDtc);
    let pool = nonDtcStrict.length >= perShell ? nonDtcStrict : strict;

    if (pool.length < perShell) {
      const relaxed = all.filter(
        (c) =>
          c.epochAgeDays <= maxEpochAgeDays * 2 &&
          c.epochAgeDays >= -2 &&
          c.altKm >= 380 &&
          c.altKm <= 700 &&
          Math.abs(c.altKm - medianAltKm) <= 50 &&
          c.ecc < 0.01,
      );
      pool = relaxed.length >= perShell ? relaxed : all;
    }

    const chosen: RepresentativeCandidate[] = [];
    const chosenIds = new Set<number>();

    for (let slot = 0; slot < perShell; slot += 1) {
      const targetRaan = (slot * 360) / perShell;
      const ranked = pool
        .filter((c) => !chosenIds.has(c.catalogId))
        .sort((a, b) => {
          const scoreA =
            angularDistanceDeg(a.raan, targetRaan) +
            Math.abs(a.altKm - medianAltKm) * 2.5;
          const scoreB =
            angularDistanceDeg(b.raan, targetRaan) +
            Math.abs(b.altKm - medianAltKm) * 2.5;
          return scoreA - scoreB || a.catalogId - b.catalogId;
        });

      const pick = ranked.find((c) => propagatesCleanly(c.omm, now));
      if (pick) {
        chosen.push(pick);
        chosenIds.add(pick.catalogId);
      }
    }

    for (const item of chosen) {
      selected.push(item.omm);
    }
  }

  return selected;
}
