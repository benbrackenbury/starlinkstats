import type { SatRec } from "@/lib/sgp4";
import {
  degreesLat,
  degreesLong,
  eciToGeodetic,
  gstime,
  jday,
  propagate,
  shadowFraction,
  sunPos,
} from "@/lib/sgp4";
import {
  headingDeg,
  positionFromSatrec,
  type GeoPosition,
  type ShellId,
} from "@/lib/groundTracks";
import {
  FALLBACK_SHELL_MEDIAN_ALT_KM,
  keplerPeriodSecForAltitudeKm,
} from "@/lib/shellCatalog";

export const EARTH_RADIUS_KM = 6371;
export const GLOBE_RADIUS = 1;
const AU_KM = 149_597_870.7;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export type Vec3 = { x: number; y: number; z: number };

export type SatelliteTelemetry = GeoPosition & {
  headingDeg: number;
  speedKmS: number;
  sunlit: boolean;
};

export type SwarmSatellite = {
  shell: ShellId;
  inclinationRad: number;
  raanRad: number;
  phaseRad: number;
  meanMotionRadPerSec: number;
  radius: number;
};

/**
 * Exaggerate LEO altitude slightly (~1.48x) so the ~460–490 km shells float
 * clearly above Earth's limb while preserving relative shell height order.
 */
export function altitudeToGlobeRadius(altKm: number): number {
  const clamped = Math.max(180, Math.min(2400, altKm));
  return GLOBE_RADIUS + (clamped / EARTH_RADIUS_KM) * 1.48;
}

/**
 * Converts geodetic (latDeg, lonDeg) + radial distance into Three.js
 * SphereGeometry-aligned coordinates (prime meridian at +X, North Pole at +Y,
 * 90°W at +Z, 90°E at -Z).
 */
export function geodeticToVec3(
  latDeg: number,
  lonDeg: number,
  radius = GLOBE_RADIUS,
): Vec3 {
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const cosLat = Math.cos(lat);
  return {
    x: radius * cosLat * Math.cos(lon),
    y: radius * Math.sin(lat),
    z: -radius * cosLat * Math.sin(lon),
  };
}

/** Real-time subsolar latitude and longitude using satellite.js ephemeris. */
export function subsolarPoint(date: Date): { lat: number; lon: number } {
  const sun = sunPos(jday(date));
  const eci = {
    x: sun.rsun.x * AU_KM,
    y: sun.rsun.y * AU_KM,
    z: sun.rsun.z * AU_KM,
  };
  const geo = eciToGeodetic(eci, gstime(date));
  return {
    lat: degreesLat(geo.latitude),
    lon: degreesLong(geo.longitude),
  };
}

export function sunDirectionVec3(date: Date): Vec3 {
  const { lat, lon } = subsolarPoint(date);
  return geodeticToVec3(lat, lon, 1);
}

/**
 * Computes an SVG polygon path (in 360x180 equirectangular map coordinates)
 * covering Earth's night hemisphere for the given UTC instant.
 */
export function nightTerminatorPath2D(date: Date, steps = 90): string {
  const { lat: sunLat, lon: sunLon } = subsolarPoint(date);
  const sunLatRad = sunLat * DEG2RAD;
  const tanSunLat = Math.tan(sunLatRad);
  const safeTan = Math.abs(tanSunLat) < 1e-4 ? (tanSunLat >= 0 ? 1e-4 : -1e-4) : tanSunLat;

  const points: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const lon = -180 + (360 * i) / steps;
    const dLon = (lon - sunLon) * DEG2RAD;
    const termLat = Math.atan(-Math.cos(dLon) / safeTan) * RAD2DEG;
    const x = lon + 180;
    const y = 90 - termLat;
    points.push(`${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`);
  }

  // Close the polygon across the winter pole (opposite the subsolar hemisphere)
  const nightPoleY = sunLat >= 0 ? 180 : 0;
  points.push(`L360 ${nightPoleY} L0 ${nightPoleY} Z`);
  return points.join(" ");
}

/** Propagates full live telemetry for a single satellite via SGP4. */
export function telemetryFromSatrec(
  satrec: SatRec,
  date: Date,
): SatelliteTelemetry | null {
  const pv = propagate(satrec, date);
  if (!pv?.position) return null;

  const geo = eciToGeodetic(pv.position, gstime(date));
  const here: GeoPosition = {
    lon: degreesLong(geo.longitude),
    lat: degreesLat(geo.latitude),
    altKm: geo.height,
  };

  const ahead = positionFromSatrec(satrec, new Date(date.getTime() + 20_000));
  const speedKmS = pv.velocity
    ? Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z)
    : 7.58;
  const sunlit = shadowFraction(sunPos(jday(date)).rsun, pv.position) < 1;

  return {
    ...here,
    headingDeg: ahead ? headingDeg(here, ahead) : 0,
    speedKmS,
    sunlit,
  };
}

/**
 * Computes points along a satellite's ~25° minimum-elevation service footprint
 * circle on Earth's surface in 3D globe coordinates.
 */
export function coverageFootprintPoints(
  latDeg: number,
  lonDeg: number,
  altKm: number,
  minElevationDeg = 25,
  segments = 64,
): Vec3[] {
  const elRad = minElevationDeg * DEG2RAD;
  const ratio = (EARTH_RADIUS_KM / (EARTH_RADIUS_KM + Math.max(200, altKm))) * Math.cos(elRad);
  const centralAngle = Math.max(0.04, Math.acos(Math.min(1, ratio)) - elRad);

  const center = geodeticToVec3(latDeg, lonDeg, 1);
  // Build an orthonormal tangent frame (u, v) perpendicular to center
  const ref = Math.abs(center.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const ux = ref.y * center.z - ref.z * center.y;
  const uy = ref.z * center.x - ref.x * center.z;
  const uz = ref.x * center.y - ref.y * center.x;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  const u = { x: ux / uLen, y: uy / uLen, z: uz / uLen };
  const v = {
    x: center.y * u.z - center.z * u.y,
    y: center.z * u.x - center.x * u.z,
    z: center.x * u.y - center.y * u.x,
  };

  const cosA = Math.cos(centralAngle);
  const sinA = Math.sin(centralAngle);
  const surfR = GLOBE_RADIUS + 0.004;
  const pts: Vec3[] = [];

  for (let i = 0; i <= segments; i += 1) {
    const phi = (i / segments) * Math.PI * 2;
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    pts.push({
      x: (center.x * cosA + (u.x * c + v.x * s) * sinA) * surfR,
      y: (center.y * cosA + (u.y * c + v.y * s) * sinA) * surfR,
      z: (center.z * cosA + (u.z * c + v.z * s) * sinA) * surfR,
    });
  }
  return pts;
}

const SHELL_SPEC: Record<
  ShellId,
  { incDeg: number; altKm: number; planes: number }
> = {
  "53": { incDeg: 53.15, altKm: FALLBACK_SHELL_MEDIAN_ALT_KM["53"], planes: 36 },
  "43": { incDeg: 43.0, altKm: FALLBACK_SHELL_MEDIAN_ALT_KM["43"], planes: 28 },
  "70": { incDeg: 70.0, altKm: FALLBACK_SHELL_MEDIAN_ALT_KM["70"], planes: 18 },
  "97": { incDeg: 97.4, altKm: FALLBACK_SHELL_MEDIAN_ALT_KM["97"], planes: 14 },
};

/**
 * Generates a deterministic Walker-like orbital swarm proportional to the
 * McDowell shell census counts (~1,800 visible orbital points). Used only as
 * an illustrative placeholder before the live CelesTrak SGP4 catalog loads.
 */
export function buildShellSwarm(
  shellCounts: Partial<Record<ShellId, number>>,
  totalDots = 1800,
  shellAltKm?: Partial<Record<ShellId, number>>,
): SwarmSatellite[] {
  const ids: ShellId[] = ["53", "43", "70", "97"];
  const sum = ids.reduce((acc, id) => acc + Math.max(0, shellCounts[id] ?? 0), 0) || 1;
  const swarm: SwarmSatellite[] = [];

  for (const shell of ids) {
    const rawCount = Math.max(0, shellCounts[shell] ?? 0);
    const count = Math.max(rawCount > 0 ? 40 : 0, Math.round((rawCount / sum) * totalDots));
    const spec = SHELL_SPEC[shell];
    const altKm = shellAltKm?.[shell] ?? spec.altKm;
    const periodSec = keplerPeriodSecForAltitudeKm(altKm);
    const incRad = spec.incDeg * DEG2RAD;
    const radius = altitudeToGlobeRadius(altKm);
    const meanMotionRadPerSec = (Math.PI * 2) / periodSec;

    for (let i = 0; i < count; i += 1) {
      const planeIdx = i % spec.planes;
      const slotInPlane = Math.floor(i / spec.planes);
      const perPlane = Math.max(1, Math.ceil(count / spec.planes));
      const raanRad = (planeIdx / spec.planes) * Math.PI * 2;
      // Walker phasing stagger between adjacent planes creates authentic orbital lattice
      const phaseRad =
        ((slotInPlane + (planeIdx * 0.37) % 1) / perPlane) * Math.PI * 2;
      // Subtle micro-altitude jitter so shells have realistic volumetric thickness
      const altJitter = ((i * 2654435761) % 100) / 100 - 0.5;
      swarm.push({
        shell,
        inclinationRad: incRad,
        raanRad,
        phaseRad,
        meanMotionRadPerSec,
        radius: radius + altJitter * 0.008,
      });
    }
  }

  return swarm;
}

/**
 * Computes Earth-fixed 3D position of a swarm satellite at elapsed seconds `tSec`
 * (including Earth sidereal rotation so inclined planes precess naturally).
 */
export function swarmPositionAt(sat: SwarmSatellite, tSec: number): Vec3 {
  const u = sat.phaseRad + sat.meanMotionRadPerSec * tSec;
  const cosU = Math.cos(u);
  const sinU = Math.sin(u);
  const cosI = Math.cos(sat.inclinationRad);
  const sinI = Math.sin(sat.inclinationRad);
  // Earth rotation rate: 7.292115e-5 rad/s
  const omega = sat.raanRad - 7.292115e-5 * tSec;
  const cosO = Math.cos(omega);
  const sinO = Math.sin(omega);

  const xEci = cosO * cosU - sinO * sinU * cosI;
  const yEci = sinO * cosU + cosO * sinU * cosI;
  const zEci = sinU * sinI;

  // Map (xEci, yEci, zEci) to our globe frame (X=lon0, Y=North, Z=-lon90E)
  return {
    x: xEci * sat.radius,
    y: zEci * sat.radius,
    z: -yEci * sat.radius,
  };
}
