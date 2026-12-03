/**
 * Implicit invariants: each claim is either proven by running the real
 * functions, or recorded as a counterexample with a concrete input.
 *
 * A "proven" block fails this file if the claim is false.
 * A "counterexample" block fails this file if the broken behaviour disappears
 * without the claim being re-proven (characterization of today's code).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OMMJsonObject } from "satellite.js";
import sample from "../data/celestrak-starlink-sample.json";
import {
  compactOmm,
  compassFromAzimuthDeg,
  DARK_SKY_MAX_SUN_EL_DEG,
  expandCompactOmm,
  evaluateLookFromEcf,
  footprintRadiusKm,
  observerGeodetic,
  SERVING_MIN_ELEVATION_DEG,
  satelliteMetaFromOmm,
  skyConditionFromSunEl,
  VISIBLE_MIN_ELEVATION_DEG,
} from "./observer";
import {
  FULL_ORBIT_STEPS,
  headingDeg,
  lonToX,
  latToY,
  positionFromSatrec,
  samplePositions,
  satrecFromOmm,
  segmentsFromLonLat,
} from "./groundTracks";
import {
  altitudeToGlobeRadius,
  buildShellSwarm,
  coverageFootprintPoints,
  EARTH_RADIUS_KM,
  geodeticToVec3,
  nightTerminatorPath2D,
  subsolarPoint,
  swarmPositionAt,
  telemetryFromSatrec,
} from "./orbital3d";
import {
  clusterPasses,
  launchIdFromObjectId,
} from "./sightings";
import {
  computeShellMedianAltitudes,
  EARTH_MU_KM3_S2,
  isCatalogFresh,
  isStarlinkPayload,
  keplerPeriodSecForAltitudeKm,
  MAX_GP_EPOCH_AGE_DAYS,
  meanAltitudeKmFromOmm,
  medianNumber,
  ommEpochDate,
  selectRepresentativeOmm,
  SHELLS,
  shellForInclination,
  WGS84_EQUATORIAL_RADIUS_KM,
} from "./shellCatalog";
import {
  atIndex,
  clampIndex,
  fromIndex,
  lerpLog,
  monthIndex,
  RANGE,
} from "./outlook";
import { parseLaunches, shellIdForMission, tickCounts } from "./live-stats";
import { eciToEcf, gstime, propagate } from "./sgp4";

const sampleObjects = sample.objects as OMMJsonObject[];
const template = sampleObjects[0];
const now = new Date("2026-11-29T12:00:00Z");
const here = dirname(fileURLToPath(import.meta.url));
const readLib = (name: string) => readFileSync(join(here, name), "utf8");
const readApp = (name: string) =>
  readFileSync(join(here, "..", "app", name), "utf8");
const readComponent = (name: string) =>
  readFileSync(join(here, "..", "components", name), "utf8");

function vecLen(v: { x: number; y: number; z: number }) {
  return Math.hypot(v.x, v.y, v.z);
}

function greatCircleAzimuthDeg(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
) {
  const φ1 = (from.lat * Math.PI) / 180;
  const φ2 = (to.lat * Math.PI) / 180;
  const Δλ = ((to.lon - from.lon) * Math.PI) / 180;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x =
    Math.cos(φ1) * Math.sin(φ2) -
    Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// ---------------------------------------------------------------------------
// Proven
// ---------------------------------------------------------------------------

{
  // fromIndex ∘ monthIndex = id on civil months
  for (let year = 1970; year <= 2035; year += 1) {
    for (let month = 1; month <= 12; month += 1) {
      const back = fromIndex(monthIndex(year, month));
      assert.deepEqual(back, { year, month });
    }
  }
  for (let index = RANGE.start; index <= RANGE.end; index += 1) {
    const { year, month } = fromIndex(index);
    assert.equal(monthIndex(year, month), index);
  }
}

{
  // lerpLog: equal positives short-circuit; non-positives are linear; mid is geometric
  assert.equal(lerpLog(5, 5, 0.3), 5);
  assert.equal(lerpLog(-2, 4, 0.5), 1);
  assert.ok(Math.abs(lerpLog(8, 32, 0.5) - 16) < 1e-12);
}

{
  // atIndex hits snapshots exactly; projects only after last reported
  assert.equal(atIndex(monthIndex(2025, 12)).projected, false);
  assert.equal(atIndex(monthIndex(2025, 12)).revenue, 11_387_000_000);
  assert.equal(atIndex(monthIndex(2026, 3)).projected, false);
  assert.equal(atIndex(monthIndex(2026, 4)).projected, true);
  assert.equal(atIndex(monthIndex(2026, 3)).starmindGw, 0);
  assert.equal(atIndex(monthIndex(2029, 12)).starmindGw, 1);
  assert.equal(
    atIndex(monthIndex(2029, 12)).revenue,
    atIndex(monthIndex(2029, 12)).connectivityRevenue + 40_000_000_000,
  );
  assert.equal(clampIndex(RANGE.start - 50), RANGE.start);
  assert.equal(clampIndex(RANGE.end + 50), RANGE.end);
}

{
  // shellForInclination is a total function onto the four bins
  const seen = new Set<string>();
  for (let inc = 0; inc <= 180; inc += 1) {
    const shell = shellForInclination(inc);
    assert.ok((SHELLS as readonly string[]).includes(shell));
    seen.add(shell);
  }
  assert.deepEqual([...seen].sort(), [...SHELLS].sort());
  assert.equal(shellForInclination(53.15), "53");
  assert.equal(shellForInclination(97.4), "97");
}

{
  // Kepler altitude inverts keplerPeriodSecForAltitudeKm for circular orbits
  for (const alt of [250, 350, 463, 550, 1200]) {
    const periodSec = keplerPeriodSecForAltitudeKm(alt);
    const meanMotion = 86_400 / periodSec;
    const recovered = meanAltitudeKmFromOmm({
      ...template,
      MEAN_MOTION: meanMotion,
    });
    assert.ok(
      Math.abs(recovered - alt) < 1e-6,
      `altitude ${alt} recovered as ${recovered}`,
    );
  }
}

{
  // meanAltitude uses WGS84 μ and equatorial radius (CelesTrak SATCAT)
  const n = Number(template.MEAN_MOTION);
  const nRad = (n * 2 * Math.PI) / 86_400;
  const a = Math.cbrt(EARTH_MU_KM3_S2 / (nRad * nRad));
  assert.equal(meanAltitudeKmFromOmm(template), a - WGS84_EQUATORIAL_RADIUS_KM);
}

{
  // FULL_ORBIT_STEPS is even, so i = steps/2 is exactly centerDate
  assert.equal(FULL_ORBIT_STEPS % 2, 0);
  const periodMs = 95.5 * 60_000;
  const center = now.getTime();
  const start = center - periodMs * 0.5;
  const midI = FULL_ORBIT_STEPS / 2;
  const midT = start + (periodMs * midI) / FULL_ORBIT_STEPS;
  assert.equal(midT, center);
}

{
  // geodeticToVec3 has length = radius, poles on +Y, lon 0 on +X
  const r = 2;
  for (const lat of [-90, -45, 0, 30, 90]) {
    for (const lon of [-180, -90, 0, 90, 135, 180]) {
      const v = geodeticToVec3(lat, lon, r);
      assert.ok(Math.abs(vecLen(v) - r) < 1e-12);
    }
  }
  const north = geodeticToVec3(90, 0, 1);
  assert.ok(Math.abs(north.x) < 1e-12 && Math.abs(north.z) < 1e-12);
  assert.ok(Math.abs(north.y - 1) < 1e-12);
  const prime = geodeticToVec3(0, 0, 1);
  assert.ok(Math.abs(prime.x - 1) < 1e-12);
  assert.ok(Math.abs(prime.y) < 1e-12 && Math.abs(prime.z) < 1e-12);
}

{
  // swarmPositionAt stays on its circle; Earth rotation is a z-axis ECI twist
  const swarm = buildShellSwarm({ "53": 100, "43": 0, "70": 0, "97": 0 }, 80);
  assert.ok(swarm.length >= 40);
  for (const sat of swarm) {
    const a = swarmPositionAt(sat, 0);
    const b = swarmPositionAt(sat, 3_600);
    assert.ok(Math.abs(vecLen(a) - sat.radius) < 1e-9);
    assert.ok(Math.abs(vecLen(b) - sat.radius) < 1e-9);
  }
}

{
  // altitudeToGlobeRadius is strictly increasing on the unclamped interior
  let prev = altitudeToGlobeRadius(180);
  for (let alt = 181; alt <= 2400; alt += 17) {
    const r = altitudeToGlobeRadius(alt);
    assert.ok(r > prev);
    prev = r;
  }
  assert.equal(altitudeToGlobeRadius(0), altitudeToGlobeRadius(180));
  assert.equal(altitudeToGlobeRadius(9000), altitudeToGlobeRadius(2400));
}

{
  // compactOmm ∘ expandCompactOmm is identity on the 13 wire fields
  for (const omm of sampleObjects) {
    const tuple = compactOmm(omm);
    assert.deepEqual(compactOmm(expandCompactOmm(tuple)), tuple);
  }
}

{
  // Compass winds wrap 360° onto 16 points
  assert.equal(compassFromAzimuthDeg(0), "N");
  assert.equal(compassFromAzimuthDeg(360), "N");
  assert.equal(compassFromAzimuthDeg(-11.25), "N");
  assert.equal(compassFromAzimuthDeg(90), "E");
}

{
  // skyCondition.isDarkEnough iff sun elevation ≤ −6°
  for (let el = -90; el <= 90; el += 1) {
    const sky = skyConditionFromSunEl(el);
    assert.equal(sky.isDarkEnough, el <= DARK_SKY_MAX_SUN_EL_DEG);
  }
}

{
  // Look-metric implications on a real ECF state
  const satrec = satrecFromOmm(template);
  const pv = propagate(satrec, now);
  assert.ok(pv?.position);
  const ecf = eciToEcf(pv.position, gstime(now));
  const obs = observerGeodetic(51.5, -0.1);
  const lookServe = evaluateLookFromEcf(obs, ecf, 470, true, -20);
  if (lookServe.canServe) {
    assert.ok(lookServe.elevationDeg >= SERVING_MIN_ELEVATION_DEG);
    assert.ok(lookServe.aboveMask10);
    assert.ok(lookServe.aboveHorizon);
    assert.ok(lookServe.serveScore > -1);
  }
  const lookLow = evaluateLookFromEcf(obs, ecf, 200, true, -20);
  assert.equal(lookLow.canServe, false);
  const dayLook = evaluateLookFromEcf(obs, ecf, 470, true, 20);
  if (dayLook.elevationDeg >= VISIBLE_MIN_ELEVATION_DEG) {
    assert.equal(dayLook.opticallyVisible, false);
    assert.equal(dayLook.sunlitAboveMask, true);
  }
  const shadowed = evaluateLookFromEcf(obs, ecf, 470, false, -20);
  assert.equal(shadowed.opticallyVisible, false);
}

{
  // footprintRadiusKm is defined for operational altitudes and 25° mask
  for (const alt of [260, 350, 475, 750]) {
    const r = footprintRadiusKm(alt, 25);
    assert.ok(Number.isFinite(r) && r > 0);
  }
}

{
  // coverageFootprintPoints lie on a sphere just above the globe
  const pts = coverageFootprintPoints(51.5, -0.1, 470, 25, 32);
  const surfR = 1 + 0.004;
  for (const p of pts) {
    assert.ok(Math.abs(vecLen(p) - surfR) < 1e-9);
  }
  assert.equal(pts.length, 33);
}

{
  // tickCounts is a largest-remainder apportionment of max(29, #positive)
  const cases = [[10, 20, 1], [1], [0, 5, 0, 5], [0, 0], [100, 1, 1, 1]];
  for (const weights of cases) {
    const ticks = tickCounts(weights);
    const positive = weights.filter((w) => w > 0).length;
    const sum = ticks.reduce((a, b) => a + b, 0);
    if (positive === 0) {
      assert.deepEqual(ticks, weights.map(() => 0));
    } else {
      assert.equal(sum, Math.max(29, positive));
      for (let i = 0; i < weights.length; i += 1) {
        if (weights[i] <= 0) assert.equal(ticks[i], 0);
        else assert.ok(ticks[i] >= 1);
      }
    }
  }
}

{
  // medianNumber: odd = middle, even = mean of two middles
  assert.equal(medianNumber([3]), 3);
  assert.equal(medianNumber([1, 3, 2]), 2);
  assert.equal(medianNumber([1, 2, 3, 4]), 2.5);
  assert.equal(medianNumber([]), null);
}

{
  // isCatalogFresh window is median epoch in [now−7d, now+2d]
  assert.equal(isCatalogFresh(sampleObjects, now), true);
  const old = sampleObjects.map((o) => ({
    ...o,
    EPOCH: "2026-11-21T11:59:00.000000",
  }));
  assert.equal(isCatalogFresh(old, now, MAX_GP_EPOCH_AGE_DAYS), false);
  const future = sampleObjects.map((o) => ({
    ...o,
    EPOCH: "2026-12-02T12:00:00.000000",
  }));
  assert.equal(isCatalogFresh(future, now), false);
}

{
  // isStarlinkPayload rejects debris and non-Starlink names
  assert.equal(isStarlinkPayload({ ...template, OBJECT_NAME: "STARLINK-1234" }), true);
  assert.equal(
    isStarlinkPayload({ ...template, OBJECT_NAME: "STARLINK-1234 DEB" }),
    false,
  );
  assert.equal(isStarlinkPayload({ ...template, OBJECT_NAME: "ONEWEB-0001" }), false);
}

{
  // launchIdFromObjectId is the COSPAR launch designator
  assert.equal(launchIdFromObjectId("2026-204A"), "2026-204");
  assert.equal(launchIdFromObjectId("2025-280K"), "2025-280");
  assert.equal(launchIdFromObjectId("NOPE"), "NOPE");
}

{
  // clusterPasses splits on a 3-minute idle gap; durationMin is at least 1
  const trains = clusterPasses([
    {
      launchId: "A",
      name: "S1",
      catalogId: 1,
      startMs: 0,
      endMs: 60_000,
      peakMs: 30_000,
      peakEl: 40,
      peakAz: 10,
      startAz: 0,
      endAz: 20,
      rangeKm: 400,
    },
    {
      launchId: "A",
      name: "S2",
      catalogId: 2,
      startMs: 10_000,
      endMs: 70_000,
      peakMs: 40_000,
      peakEl: 30,
      peakAz: 12,
      startAz: 2,
      endAz: 22,
      rangeKm: 410,
    },
  ]);
  assert.equal(trains.length, 1);
  assert.ok(trains[0].durationMin >= 1);
}

{
  // Westbound antimeridian split mirrors the eastbound interpolation
  const west = segmentsFromLonLat([
    { lon: -178, lat: 10 },
    { lon: 179, lat: 13 },
  ]);
  assert.equal(west.length, 2);
  for (const seg of west) {
    const pts = seg.points.split(" ").map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return { lon: x - 180, lat: 90 - y };
    });
    for (let i = 1; i < pts.length; i += 1) {
      assert.ok(Math.abs(pts[i].lon - pts[i - 1].lon) <= 180.01);
    }
  }
}

{
  // Live sample positions exist for every operational bundled object
  for (const omm of sampleObjects) {
    const geo = positionFromSatrec(satrecFromOmm(omm), now);
    assert.ok(geo);
    assert.ok(geo.altKm > 400 && geo.altKm < 600);
  }
}

{
  // ommEpochDate treats a missing Z as UTC
  assert.equal(
    ommEpochDate("2026-11-28T22:00:00.000000").toISOString(),
    "2026-11-28T22:00:00.000Z",
  );
  assert.equal(
    ommEpochDate("2026-11-28T22:00:00.000Z").toISOString(),
    "2026-11-28T22:00:00.000Z",
  );
}

{
  // parseLaunches recent is success-and-past; upcoming is not-success and not stale
  const body = {
    results: [
      {
        name: "Falcon 9 | Starlink Group 1",
        net: "2026-11-28T00:00:00Z",
        status: { name: "Launch Successful", abbrev: "Success" },
        mission: { name: "Starlink Group 1" },
      },
      {
        name: "Falcon 9 | Starlink Group 2",
        net: "2026-12-01T00:00:00Z",
        status: { name: "Go for Launch", abbrev: "Go" },
        mission: { name: "Starlink Group 2" },
      },
    ],
  };
  const t = Date.parse("2026-11-29T12:00:00Z");
  assert.equal(parseLaunches(body, "recent", t)[0]?.name, "Starlink Group 1");
  assert.equal(parseLaunches(body, "upcoming", t)[0]?.name, "Starlink Group 2");
}

{
  // Map heading used by the 2D marker is atan2 in equirectangular pixels
  const from = { lon: 10, lat: 50, altKm: 500 };
  const to = { lon: 10, lat: 51, altKm: 500 };
  let dx = lonToX(to.lon) - lonToX(from.lon);
  const dy = latToY(to.lat) - latToY(from.lat);
  const expected = (Math.atan2(dy, dx) * 180) / Math.PI;
  assert.equal(headingDeg(from, to), expected);
}

{
  // computeShellMedianAltitudes ignores debris and out-of-range altitudes
  const mixed: OMMJsonObject[] = [
    ...sampleObjects,
    { ...template, OBJECT_NAME: "STARLINK-X DEB", MEAN_MOTION: 16.2 },
    { ...template, OBJECT_NAME: "STARLINK-Y", MEAN_MOTION: 1 },
  ];
  const med = computeShellMedianAltitudes(mixed);
  const clean = computeShellMedianAltitudes(sampleObjects);
  assert.deepEqual(med, clean);
}

// ---------------------------------------------------------------------------
// Counterexamples
// ---------------------------------------------------------------------------

{
  // Claim: "same four inclination bins" for McDowell rows and GP objects.
  // shellForInclination seeds reduce() with 43; nearestShell (via "N deg")
  // seeds with 53. Midpoint 48° therefore bins differently.
  assert.equal(shellForInclination(48), "43");
  assert.equal(shellIdForMission("Starlink 48 deg"), "53");
}

{
  // Claim: lerpLog(a,b,0)=a and lerpLog(a,b,1)=b for a,b>0.
  // exp(log(a)) is not an identity in IEEE-754.
  assert.notEqual(lerpLog(8, 32, 0), 8);
  assert.ok(Math.abs(lerpLog(8, 32, 0) - 8) < 1e-12);
}

{
  // Claim: fromIndex ∘ monthIndex works for any integer index.
  // JS remainder keeps the sign, so index -1 is not a civil month.
  const broken = fromIndex(-1);
  assert.equal(broken.month, 0);
  assert.notEqual(monthIndex(broken.year, broken.month), -1);
}

{
  // Claim: expandCompactOmm preserves the OMM.
  // MEAN_MOTION_DDOT / classification / element set are fabricated.
  const fat: OMMJsonObject = {
    ...template,
    MEAN_MOTION_DDOT: 1e-5,
    CLASSIFICATION_TYPE: "C",
    ELEMENT_SET_NO: 12,
  };
  const round = expandCompactOmm(compactOmm(fat));
  assert.equal(round.MEAN_MOTION_DDOT, 0);
  assert.equal(round.CLASSIFICATION_TYPE, "U");
  assert.equal(round.ELEMENT_SET_NO, 999);
  assert.notEqual(round.MEAN_MOTION_DDOT, fat.MEAN_MOTION_DDOT);
}

{
  // Claim: odd full-orbit step counts still pin the live sample on centerDate.
  const periodMs = 95.5 * 60_000;
  const center = now.getTime();
  const start = center - periodMs * 0.5;
  const odd = 97;
  const midT = start + (periodMs * Math.floor(odd / 2)) / odd;
  assert.notEqual(midT, center);
}

{
  // Claim: geodetic altitude (SGP4 / WGS84) equals |r| − 6371 km used on the globe.
  const satrec = satrecFromOmm(template);
  const tel = telemetryFromSatrec(satrec, now);
  const pv = propagate(satrec, now);
  assert.ok(tel && pv?.position);
  const ecf = eciToEcf(pv.position, gstime(now));
  const sphericalAlt = vecLen(ecf) - EARTH_RADIUS_KM;
  assert.ok(
    Math.abs(tel.altKm - sphericalAlt) > 0.5,
    "expected WGS84 geodetic height to differ from spherical |r|-6371",
  );
}

{
  // Claim: headingDeg is geodetic course-over-ground.
  // Due north at 50°N is map-heading −90°, not compass 0°.
  const from = { lon: 10, lat: 50, altKm: 500 };
  const to = { lon: 10, lat: 51, altKm: 500 };
  const mapHeading = headingDeg(from, to);
  const course = greatCircleAzimuthDeg(from, to);
  assert.ok(Math.abs(mapHeading - course) > 80);
}

{
  // Claim: nightTerminatorPath2D is the night hemisphere boundary.
  // At equinox the analytic terminator is the meridians sunLon±90 (all latitudes).
  // The implementation is lat(lon)=atan(−cos Δλ / tan sunLat), which blows up
  // at sunLat≈0 and hugs the poles instead.
  const equinox = new Date("2026-03-20T21:00:00Z");
  const sun = subsolarPoint(equinox);
  assert.ok(Math.abs(sun.lat) < 2, `sun lat ${sun.lat} should be near 0`);
  const path = nightTerminatorPath2D(equinox, 90);
  const termLon = ((sun.lon + 90 + 540) % 360) - 180;
  const x = termLon + 180;
  const ys = [...path.matchAll(/[ML]([\d.]+) ([\d.]+)/g)]
    .filter((m) => Math.abs(Number(m[1]) - x) < 3)
    .map((m) => Number(m[2]));
  assert.ok(ys.length > 0);
  // Equator is y=90. Pole-hugging y is near 0 or 180.
  assert.ok(
    ys.every((y) => Math.abs(y - 90) > 40),
    `terminator at sunLon+90 should sit on the equator, got y=${ys.join(",")}`,
  );
}

{
  // Claim: footprintRadiusKm(h, 90°) is a vanishing zenith-only beam.
  // acos(0)−π/2 is 0, then the 0.02 rad floor yields ~127 km.
  const r = footprintRadiusKm(500, 90);
  assert.ok(r > 100);
}

{
  // Claim: observer footprint and 3D coverage disk use the same Earth model
  // and the same altitude clamp. They do not (6371 vs 6378, 180 vs 200 km,
  // 0.02 vs 0.04 rad floors).
  const alt = 180;
  const el = 25 * (Math.PI / 180);
  const ratioObs =
    (EARTH_RADIUS_KM / (EARTH_RADIUS_KM + Math.max(180, alt))) * Math.cos(el);
  const angObs = Math.max(0.02, Math.acos(Math.min(1, ratioObs)) - el);
  const ratio3d =
    (EARTH_RADIUS_KM / (EARTH_RADIUS_KM + Math.max(200, alt))) * Math.cos(el);
  const ang3d = Math.max(0.04, Math.acos(Math.min(1, ratio3d)) - el);
  assert.notEqual(angObs, ang3d);
}

{
  // Claim: selectRepresentativeOmm always returns 12 craft (3 per shell).
  // Empty shells are skipped, so two populated shells yield 6.
  const onlyTwo = sampleObjects.filter((o) => {
    const s = shellForInclination(Number(o.INCLINATION));
    return s === "53" || s === "43";
  });
  const picked = selectRepresentativeOmm(onlyTwo, { now, perShell: 3 });
  assert.equal(picked.length, 6);
}

{
  // Claim: getConstellationSample(..., targetCount) returns ≤ targetCount.
  // Quota is max(min(n,40), round(n/total * target)), which overshoots when
  // small shells still take 40.
  const targetCount = 1600;
  const lengths = [50, 50, 50, 9800];
  const total = lengths.reduce((a, b) => a + b, 0);
  const quotas = lengths.map((n) =>
    Math.max(Math.min(n, 40), Math.round((n / total) * targetCount)),
  );
  const sum = quotas.reduce((a, b) => a + b, 0);
  assert.ok(sum > targetCount, `quota sum ${sum} should exceed ${targetCount}`);
}

{
  // Claim: live catalog sourceUrl is the URL that actually answered.
  // fetchCatalogFresh always stores CATALOG_SOURCES[0].url.
  assert.match(readLib("constellation.ts"), /sourceUrl:\s*CATALOG_SOURCES\[0\]\.url/);
}

{
  // Starmind is a nav panel, hashed, and still at 0 in orbit
  const dashboard = readComponent("OrbitalDashboardClient.tsx");
  assert.match(dashboard, /id: "starmind", label: "Starmind"/);
  assert.match(dashboard, /starmind: "starmind"/);
  assert.match(readLib("outlook.ts"), /starmindAt/);
}

{
  // Claim: missing lat/lon on /api/trains is rejected.
  // Number(null) is 0, so the route observes (0,0) in the Gulf of Guinea.
  assert.equal(Number(null), 0);
  assert.match(
    readApp("api/trains/route.ts"),
    /Number\(url\.searchParams\.get\("lat"\)\)/,
  );
  assert.match(readApp("api/overhead/route.ts"), /latParam === null/);
}

{
  // Claim: "rising within 4 minutes" means elevation will be ≥ 0.
  // The scan requires soon-elevation ≥ 6° and then stores that minus 6.
  const overheadScan = readLib("look.ts");
  assert.match(overheadScan, /OVERHEAD_RISE_EL_DEG = 6/);
  assert.match(overheadScan, /elSoon - OVERHEAD_RISE_EL_DEG/);
}

{
  // Claim: upcoming launches drop once their NET is in the past.
  // A non-success NET from 5 hours ago is still kept.
  const body = {
    results: [
      {
        name: "Falcon 9 | Starlink Group Late",
        net: "2026-11-29T08:00:00Z",
        status: { name: "Go for Launch", abbrev: "Go" },
        mission: { name: "Starlink Group Late" },
      },
    ],
  };
  const t = Date.parse("2026-11-29T12:00:00Z");
  assert.equal(parseLaunches(body, "upcoming", t).length, 1);
}

{
  // Claim: samplePositions keeps a uniform time grid.
  // Failed propagations are dropped, so the array can skip the centre sample.
  const satrec = satrecFromOmm(template);
  const points = samplePositions(satrec, now, 60_000, 2);
  assert.ok(points.length <= 3);
}

{
  // Claim: canServe uses the same altitude floor as footprintRadiusKm.
  const look = evaluateLookFromEcf(
    observerGeodetic(0, 0),
    { x: 6878, y: 0, z: 0 },
    200,
    true,
    -20,
  );
  assert.equal(look.canServe, false);
  assert.ok(footprintRadiusKm(200, 25) > 0);
}

{
  // Claim: defaultIndex is timezone-independent.
  // It uses local getFullYear/getMonth, not UTC.
  const outlookText = readLib("outlook.ts");
  assert.match(outlookText, /now\.getFullYear\(\), now\.getMonth\(\) \+ 1/);
  assert.doesNotMatch(outlookText, /getUTCFullYear/);
}

console.log(
  "invariants check ok: proven blocks held; counterexample blocks still reproduce",
);
