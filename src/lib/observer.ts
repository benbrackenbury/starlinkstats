import type { GeodeticLocation, OMMJsonObject } from "satellite.js";
import {
  degreesLat,
  degreesLong,
  degreesToRadians,
  eciToEcf,
  eciToGeodetic,
  ecfToLookAngles,
  gstime,
  jday,
  json2satrec,
  propagate,
  radiansToDegrees,
  shadowFraction,
  sunPos,
  type SatRec,
} from "@/lib/sgp4";
import {
  headingDeg,
  positionFromSatrec,
  shellForInclination,
  type GeoPosition,
  type ShellId,
} from "@/lib/groundTracks";
import {
  EARTH_MU_KM3_S2,
  WGS84_EQUATORIAL_RADIUS_KM,
} from "@/lib/shellCatalog";
import {
  EARTH_RADIUS_KM,
  type SatelliteTelemetry,
} from "@/lib/orbital3d";

const AU_KM = 149_597_870.7;
const SPEED_OF_LIGHT_KM_MS = 299.792458;
const DEG2RAD = Math.PI / 180;

export const LOCATION_STORAGE_KEY = "starlink-train-location";

export const SERVING_MIN_ELEVATION_DEG = 25;
export const VISIBLE_MIN_ELEVATION_DEG = 10;
export const DARK_SKY_MAX_SUN_EL_DEG = -6;

export type ObserverLocation = {
  lat: number;
  lon: number;
  label?: string;
};

export type SkyFilterMode = "all" | "visible" | "serving";

/**
 * Compact tuple representation of a CelesTrak OMM GP record for efficient wire
 * transfer of hundreds to thousands of live Starlink satellites.
 */
export type CompactSatTuple = [
  name: string,
  catalogId: number,
  objectId: string,
  epoch: string,
  meanMotion: number,
  eccentricity: number,
  inclination: number,
  raan: number,
  argPericenter: number,
  meanAnomaly: number,
  bstar: number,
  meanMotionDot: number,
  revAtEpoch: number,
];

export type SatelliteMeta = {
  catalogId: number;
  name: string;
  objectId: string;
  launchYear: number | null;
  launchGroup: string;
  isDirectToCell: boolean;
  inclinationDeg: number;
  shell: ShellId;
  eccentricity: number;
  raanDeg: number;
  argPericenterDeg: number;
  meanMotionRevPerDay: number;
  periodMin: number;
  apogeeKm: number;
  perigeeKm: number;
  revAtEpoch: number;
  epoch: string;
  omm: OMMJsonObject;
};

export type ObserverLookMetrics = {
  elevationDeg: number;
  azimuthDeg: number;
  compass: string;
  slantRangeKm: number;
  rfOneWayMs: number;
  rfRoundTripMs: number;
  aboveHorizon: boolean;
  aboveMask10: boolean;
  canServe: boolean;
  opticallyVisible: boolean;
  sunlitAboveMask: boolean;
  serveScore: number;
};

export type OverheadSatelliteSnapshot = {
  meta: SatelliteMeta;
  telemetry: SatelliteTelemetry;
  look: ObserverLookMetrics;
  serveRank: number | null;
};

export type ConstellationPayload = {
  fetchedUtc: string;
  sourceLabel: string;
  sourceUrl: string;
  totalCatalogCount: number;
  sampleCount: number;
  live: boolean;
  shellMedianAltKm: Partial<Record<ShellId, number>>;
  sats: CompactSatTuple[];
};

export type OverheadPayload = {
  lat: number;
  lon: number;
  computedUtc: string;
  fetchedUtc: string;
  sourceLabel: string;
  sourceUrl: string;
  totalCatalogCount: number;
  sats: CompactSatTuple[];
};

export const QUICK_LOCATIONS: { label: string; lat: number; lon: number }[] = [
  { label: "London", lat: 51.5074, lon: -0.1278 },
  { label: "New York", lat: 40.7128, lon: -74.006 },
  { label: "Los Angeles", lat: 34.0522, lon: -118.2437 },
  { label: "Tokyo", lat: 35.6762, lon: 139.6503 },
  { label: "Sydney", lat: -33.8688, lon: 151.2093 },
];

const COMPASS_POINTS = [
  "N",
  "NNE",
  "NE",
  "ENE",
  "E",
  "ESE",
  "SE",
  "SSE",
  "S",
  "SSW",
  "SW",
  "WSW",
  "W",
  "WNW",
  "NW",
  "NNW",
] as const;

export function compassFromAzimuthDeg(azDeg: number): string {
  const normalized = ((azDeg % 360) + 360) % 360;
  return COMPASS_POINTS[Math.round(normalized / 22.5) % 16];
}

export function compactOmm(omm: OMMJsonObject): CompactSatTuple {
  return [
    String(omm.OBJECT_NAME),
    Number(omm.NORAD_CAT_ID),
    String(omm.OBJECT_ID ?? ""),
    String(omm.EPOCH),
    Number(omm.MEAN_MOTION),
    Number(omm.ECCENTRICITY),
    Number(omm.INCLINATION),
    Number(omm.RA_OF_ASC_NODE),
    Number(omm.ARG_OF_PERICENTER),
    Number(omm.MEAN_ANOMALY),
    Number(omm.BSTAR ?? 0),
    Number(omm.MEAN_MOTION_DOT ?? 0),
    Number(omm.REV_AT_EPOCH ?? 0),
  ];
}

export function expandCompactOmm(tuple: CompactSatTuple): OMMJsonObject {
  return {
    OBJECT_NAME: tuple[0],
    NORAD_CAT_ID: tuple[1],
    OBJECT_ID: tuple[2],
    EPOCH: tuple[3],
    MEAN_MOTION: tuple[4],
    ECCENTRICITY: tuple[5],
    INCLINATION: tuple[6],
    RA_OF_ASC_NODE: tuple[7],
    ARG_OF_PERICENTER: tuple[8],
    MEAN_ANOMALY: tuple[9],
    BSTAR: tuple[10],
    MEAN_MOTION_DOT: tuple[11],
    MEAN_MOTION_DDOT: 0,
    REV_AT_EPOCH: tuple[12],
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: "U",
    ELEMENT_SET_NO: 999,
  };
}

export function satelliteMetaFromOmm(omm: OMMJsonObject): SatelliteMeta {
  const name = String(omm.OBJECT_NAME);
  const objectId = String(omm.OBJECT_ID ?? "");
  const cosparMatch = objectId.match(/^(\d{4})-(\d{3})/);
  const launchYear = cosparMatch ? Number(cosparMatch[1]) : null;
  const launchGroup = cosparMatch ? `${cosparMatch[1]}-${cosparMatch[2]}` : objectId;
  const inclinationDeg = Number(omm.INCLINATION);
  const eccentricity = Number(omm.ECCENTRICITY);
  const meanMotion = Number(omm.MEAN_MOTION);
  const periodMin = meanMotion > 0 ? 1440 / meanMotion : 95.5;

  // Semi-major axis from Kepler's third law: a = (mu / n^2)^(1/3).
  // Apogee/perigee heights above WGS84 equatorial radius match CelesTrak SATCAT.
  const nRadPerSec = (meanMotion * 2 * Math.PI) / 86_400;
  const semiMajorAxisKm =
    nRadPerSec > 0
      ? Math.cbrt(EARTH_MU_KM3_S2 / (nRadPerSec * nRadPerSec))
      : WGS84_EQUATORIAL_RADIUS_KM + 475;
  const apogeeKm = Math.max(
    0,
    semiMajorAxisKm * (1 + eccentricity) - WGS84_EQUATORIAL_RADIUS_KM,
  );
  const perigeeKm = Math.max(
    0,
    semiMajorAxisKm * (1 - eccentricity) - WGS84_EQUATORIAL_RADIUS_KM,
  );

  return {
    catalogId: Number(omm.NORAD_CAT_ID),
    name,
    objectId,
    launchYear,
    launchGroup,
    isDirectToCell: /\[DTC\]/i.test(name),
    inclinationDeg,
    shell: shellForInclination(inclinationDeg),
    eccentricity,
    raanDeg: Number(omm.RA_OF_ASC_NODE),
    argPericenterDeg: Number(omm.ARG_OF_PERICENTER),
    meanMotionRevPerDay: meanMotion,
    periodMin,
    apogeeKm,
    perigeeKm,
    revAtEpoch: Number(omm.REV_AT_EPOCH ?? 0),
    epoch: String(omm.EPOCH),
    omm,
  };
}

export function observerGeodetic(lat: number, lon: number): GeodeticLocation {
  return {
    latitude: degreesToRadians(lat),
    longitude: degreesToRadians(lon),
    height: 0,
  };
}

export function observerSunElevationDeg(
  lat: number,
  lon: number,
  date: Date,
): number {
  const sun = sunPos(jday(date));
  const eci = {
    x: sun.rsun.x * AU_KM,
    y: sun.rsun.y * AU_KM,
    z: sun.rsun.z * AU_KM,
  };
  const look = ecfToLookAngles(
    observerGeodetic(lat, lon),
    eciToEcf(eci, gstime(date)),
  );
  return radiansToDegrees(look.elevation);
}

export type SkyCondition = {
  id: "night" | "twilight" | "civil" | "daylight";
  label: string;
  isDarkEnough: boolean;
  detail: string;
};

export function skyConditionFromSunEl(sunElDeg: number): SkyCondition {
  if (sunElDeg <= -18) {
    return {
      id: "night",
      label: "Dark night sky",
      isDarkEnough: true,
      detail: "Sunlit satellites above 10° can be seen with the naked eye.",
    };
  }
  if (sunElDeg <= DARK_SKY_MAX_SUN_EL_DEG) {
    return {
      id: "twilight",
      label: "Twilight (prime viewing)",
      isDarkEnough: true,
      detail: "Ideal window: sky is dark while LEO satellites catch sunlight.",
    };
  }
  if (sunElDeg <= 0) {
    return {
      id: "civil",
      label: "Civil twilight",
      isDarkEnough: false,
      detail: "Sky is still bright; wait until the Sun drops below −6° for optical viewing.",
    };
  }
  return {
    id: "daylight",
    label: "Daylight sky",
    isDarkEnough: false,
    detail: "Satellites overhead are active for radio service, but hidden by daylight.",
  };
}

/**
 * Ground footprint radius (great-circle surface km) for a satellite at `altKm`
 * with minimum terminal elevation `minElevationDeg`.
 */
export function footprintRadiusKm(
  altKm: number,
  minElevationDeg = SERVING_MIN_ELEVATION_DEG,
): number {
  const elRad = minElevationDeg * DEG2RAD;
  const ratio =
    (EARTH_RADIUS_KM / (EARTH_RADIUS_KM + Math.max(180, altKm))) *
    Math.cos(elRad);
  const centralAngleRad = Math.max(0.02, Math.acos(Math.min(1, ratio)) - elRad);
  return centralAngleRad * EARTH_RADIUS_KM;
}

/**
 * Evaluates live look angles, optical visibility, and Starlink serving candidacy
 * for a satellite given its current ECI position and an observer's geodetic location.
 */
export function evaluateLookFromEcf(
  observerRad: GeodeticLocation,
  satEcf: { x: number; y: number; z: number },
  altKm: number,
  sunlit: boolean,
  sunElDeg: number,
): ObserverLookMetrics {
  const look = ecfToLookAngles(observerRad, satEcf);
  const elevationDeg = radiansToDegrees(look.elevation);
  const azimuthDeg = radiansToDegrees(look.azimuth);
  const slantRangeKm = look.rangeSat;
  const rfOneWayMs = slantRangeKm / SPEED_OF_LIGHT_KM_MS;
  const rfRoundTripMs = rfOneWayMs * 2;

  const aboveHorizon = elevationDeg > 0;
  const aboveMask10 = elevationDeg >= VISIBLE_MIN_ELEVATION_DEG;
  // Standard Starlink terminal elevation mask is ~25° for operational LEO altitudes
  const operationalAlt = altKm >= 260 && altKm <= 750;
  const canServe = elevationDeg >= SERVING_MIN_ELEVATION_DEG && operationalAlt;
  const sunlitAboveMask = aboveMask10 && sunlit;
  const opticallyVisible =
    sunlitAboveMask && sunElDeg <= DARK_SKY_MAX_SUN_EL_DEG;

  // Higher elevation & shorter slant range = stronger candidate for 15s beam assignment
  const serveScore = canServe
    ? elevationDeg * 2 - slantRangeKm / 120
    : -1;

  return {
    elevationDeg,
    azimuthDeg,
    compass: compassFromAzimuthDeg(azimuthDeg),
    slantRangeKm,
    rfOneWayMs,
    rfRoundTripMs,
    aboveHorizon,
    aboveMask10,
    canServe,
    opticallyVisible,
    sunlitAboveMask,
    serveScore,
  };
}

/**
 * Full single-satellite propagation including live telemetry AND observer look
 * angles if an observer is present.
 */
export function propagateSatelliteWithLook(
  satrec: SatRec,
  date: Date,
  observer: ObserverLocation | null,
  sunElDeg?: number,
): {
  telemetry: SatelliteTelemetry;
  look: ObserverLookMetrics | null;
} | null {
  const pv = propagate(satrec, date);
  if (!pv?.position) return null;

  const gmst = gstime(date);
  const geo = eciToGeodetic(pv.position, gmst);
  const here: GeoPosition = {
    lon: degreesLong(geo.longitude),
    lat: degreesLat(geo.latitude),
    altKm: geo.height,
  };
  const ahead = positionFromSatrec(satrec, new Date(date.getTime() + 20_000));
  const speedKmS = pv.velocity
    ? Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z)
    : 7.58;
  const sun = sunPos(jday(date));
  const sunlit = shadowFraction(sun.rsun, pv.position) < 1;

  const telemetry: SatelliteTelemetry = {
    ...here,
    headingDeg: ahead ? headingDeg(here, ahead) : 0,
    speedKmS,
    sunlit,
  };

  if (!observer || !Number.isFinite(observer.lat) || !Number.isFinite(observer.lon)) {
    return { telemetry, look: null };
  }

  const obsRad = observerGeodetic(observer.lat, observer.lon);
  const ecf = eciToEcf(pv.position, gmst);
  const effectiveSunEl =
    sunElDeg ?? observerSunElevationDeg(observer.lat, observer.lon, date);

  return {
    telemetry,
    look: evaluateLookFromEcf(obsRad, ecf, here.altKm, sunlit, effectiveSunEl),
  };
}

export function readStoredObserver(): ObserverLocation | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      lat?: number;
      lon?: number;
      label?: string;
    };
    if (
      typeof parsed.lat === "number" &&
      typeof parsed.lon === "number" &&
      Number.isFinite(parsed.lat) &&
      Number.isFinite(parsed.lon)
    ) {
      return {
        lat: parsed.lat,
        lon: parsed.lon,
        label: typeof parsed.label === "string" ? parsed.label : undefined,
      };
    }
  } catch {
    /* ignore storage errors */
  }
  return null;
}

export function writeStoredObserver(coords: ObserverLocation | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!coords) {
      window.localStorage.removeItem(LOCATION_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify(coords));
    }
  } catch {
    /* ignore quota / private mode */
  }
}

export function satrecFromCompactTuple(tuple: CompactSatTuple): SatRec {
  return json2satrec(expandCompactOmm(tuple));
}
