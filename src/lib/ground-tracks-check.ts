import assert from "node:assert/strict";
import type { OMMJsonObject } from "satellite.js";
import sample from "../data/celestrak-starlink-sample.json";
import { shells as fallbackShells } from "../data/stats";
import {
  fullOrbitSegmentsAt,
  positionFromSatrec,
  satrecFromOmm,
  segmentsFromLonLat,
  trackForOmm,
  type TrackSegment,
} from "./groundTracks";
import { applyShellAltitudes, parseMcdowell } from "./live-stats";
import { satelliteMetaFromOmm } from "./observer";
import {
  computeShellMedianAltitudes,
  FALLBACK_SHELL_MEDIAN_ALT_KM,
  isCatalogFresh,
  meanAltitudeKmFromOmm,
  selectRepresentativeOmm,
  SHELL_NOMINAL_INCLINATION_DEG,
  SHELLS,
  shellForInclination,
  type ShellId,
} from "./shellCatalog";

function parseSegmentLonLat(segments: TrackSegment[]): { lon: number; lat: number }[][] {
  return segments.map((seg) =>
    seg.points.split(" ").map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return { lon: x - 180, lat: 90 - y };
    }),
  );
}

function angularDegDistance(
  a: { lon: number; lat: number },
  b: { lon: number; lat: number },
): number {
  let dLon = a.lon - b.lon;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  return Math.hypot(a.lat - b.lat, dLon);
}

function minDistanceToSegments(
  target: { lon: number; lat: number },
  segments: TrackSegment[],
): number {
  let best = Infinity;
  for (const seg of parseSegmentLonLat(segments)) {
    for (const pt of seg) {
      const d = angularDegDistance(target, pt);
      if (d < best) best = d;
    }
  }
  return best;
}

const sampleObjects = sample.objects as OMMJsonObject[];

// 1. Sample health: 12 operational satellites (3 per shell), no decaying V1s
assert.equal(sampleObjects.length, 12);
const countsByShell: Record<ShellId, number> = { "43": 0, "53": 0, "70": 0, "97": 0 };
for (const omm of sampleObjects) {
  const inc = Number(omm.INCLINATION);
  const shell = shellForInclination(inc);
  countsByShell[shell] += 1;

  const altKm = meanAltitudeKmFromOmm(omm);
  assert.ok(
    altKm >= 420 && altKm <= 580,
    `${omm.OBJECT_NAME} (${omm.NORAD_CAT_ID}) altitude ${altKm.toFixed(1)} km is outside operational range`,
  );
  assert.ok(
    Number(omm.ECCENTRICITY) < 0.003,
    `${omm.OBJECT_NAME} eccentricity ${omm.ECCENTRICITY} too high`,
  );
  assert.ok(
    Math.abs(inc - SHELL_NOMINAL_INCLINATION_DEG[shell]) <= 1.5,
    `${omm.OBJECT_NAME} inclination ${inc}° does not match ${shell}° shell`,
  );
}
for (const shell of SHELLS) {
  assert.equal(countsByShell[shell], 3, `Expected 3 sample satellites in ${shell}° shell`);
}

// 2. 2D full-orbit track alignment: live marker sits directly on the full-orbit line even days after GP epoch
const checkTimes = [
  new Date("2026-11-29T10:00:00Z"),
  new Date("2026-11-29T16:00:00Z"),
  new Date("2026-12-01T04:30:00Z"),
];
for (const when of checkTimes) {
  for (const omm of sampleObjects) {
    const track = trackForOmm(omm, when);
    assert.ok(track, `trackForOmm returned null for ${omm.OBJECT_NAME}`);
    const satrec = satrecFromOmm(omm);
    const live = positionFromSatrec(satrec, when);
    assert.ok(live, `positionFromSatrec returned null for ${omm.OBJECT_NAME}`);

    const distFromTrack = minDistanceToSegments(live, track.segments);
    assert.ok(
      distFromTrack < 0.05,
      `${omm.OBJECT_NAME} live position at ${when.toISOString()} is ${distFromTrack.toFixed(3)}° off its 2D full-orbit track`,
    );

    const recomputed = fullOrbitSegmentsAt(satrec, track.periodMin, when);
    const distFromRecomputed = minDistanceToSegments(live, recomputed);
    assert.ok(
      distFromRecomputed < 0.05,
      `${omm.OBJECT_NAME} live position is ${distFromRecomputed.toFixed(3)}° off recomputed fullOrbitSegmentsAt`,
    );

    // No segment should jump > 180° in longitude
    for (const seg of parseSegmentLonLat(track.segments)) {
      assert.ok(seg.length >= 2, "Segment must have at least 2 points");
      for (let i = 1; i < seg.length; i += 1) {
        const dLon = Math.abs(seg[i].lon - seg[i - 1].lon);
        assert.ok(
          dLon <= 180.01,
          `${omm.OBJECT_NAME} has unsplit antimeridian jump of ${dLon.toFixed(2)}°`,
        );
      }
    }
  }
}

// 3. Antimeridian crossing interpolation
const split = segmentsFromLonLat([
  { lon: 178, lat: 10 },
  { lon: -179, lat: 13 },
]);
assert.equal(split.length, 2);
assert.equal(split[0].points, "358.00,80.00 360.00,78.00");
assert.equal(split[1].points, "0.00,78.00 1.00,77.00");

// 4. Catalog freshness guard (rejects 90-day-old stale mirrors)
const refNow = new Date("2026-11-29T10:00:00Z");
assert.equal(isCatalogFresh(sampleObjects, refNow), true);
const staleMirror = sampleObjects.map((omm) => ({
  ...omm,
  EPOCH: "2026-08-30T22:51:55.020000",
}));
assert.equal(isCatalogFresh(staleMirror, refNow), false);
const futureBad = sampleObjects.map((omm) => ({
  ...omm,
  EPOCH: "2026-12-15T00:00:00.000000",
}));
assert.equal(isCatalogFresh(futureBad, refNow), false);

// 5. Dynamic representative selector rejects decaying V1s, stale entries, and debris
const template53 = sampleObjects.find((o) => Number(o.NORAD_CAT_ID) === 62869)!;
const syntheticCatalog: OMMJsonObject[] = [
  ...sampleObjects,
  // Decaying 350 km V1 in 53° shell (must NOT be selected)
  {
    ...template53,
    OBJECT_NAME: "STARLINK-1008",
    NORAD_CAT_ID: 44714,
    MEAN_MOTION: 15.71564725,
    RA_OF_ASC_NODE: 0.1,
  },
  // Stale 90-day-old satellite at exact RAAN=0 (must NOT be selected)
  {
    ...template53,
    OBJECT_NAME: "STARLINK-99991",
    NORAD_CAT_ID: 99991,
    EPOCH: "2026-08-30T00:00:00.000000",
    RA_OF_ASC_NODE: 0.0,
  },
  // Debris at exact RAAN=0 (must NOT be selected)
  {
    ...template53,
    OBJECT_NAME: "STARLINK-99992 DEB",
    NORAD_CAT_ID: 99992,
    RA_OF_ASC_NODE: 0.0,
  },
];
const picked = selectRepresentativeOmm(syntheticCatalog, { now: refNow, perShell: 3 });
assert.equal(picked.length, 12);
const pickedIds = new Set(picked.map((o) => Number(o.NORAD_CAT_ID)));
assert.equal(pickedIds.has(44714), false, "Must reject decaying 350 km satellite");
assert.equal(pickedIds.has(99991), false, "Must reject 90-day-stale satellite");
assert.equal(pickedIds.has(99992), false, "Must reject debris object");

// 6. Live shell median altitudes & census integration
const computedAlts = computeShellMedianAltitudes(sampleObjects);
for (const shell of SHELLS) {
  const alt = computedAlts[shell];
  assert.ok(typeof alt === "number" && alt >= 450 && alt <= 500, `Unexpected median alt for ${shell}°: ${alt}`);
  const staticRow = fallbackShells.rows.find((r) => r.id === shell);
  assert.equal(
    staticRow?.altitudeKm,
    FALLBACK_SHELL_MEDIAN_ALT_KM[shell],
    `stats.ts fallback altitude for ${shell}° drifted from FALLBACK_SHELL_MEDIAN_ALT_KM`,
  );
}

const dummyHtml = `
<p>Data last updated: 2026 Nov 29 0100:00
<table>
<tr><th>Mission</th><th>Total In Orbit</th><th>Total Working</th></tr>
<tr><td>Starlink V2 Mini Shell 1, 53 deg</td><td>100</td><td>99</td></tr>
<tr><td>Starlink V2 Mini Shell 2, 43 deg</td><td>80</td><td>80</td></tr>
<tr><td>Starlink Gen1</td><td>100</td><td>99</td></tr>
<tr><td>Starlink Gen2</td><td>80</td><td>80</td></tr>
<tr><td>Total</td><td>180</td><td>179</td></tr>
</table>
`;
const updatedCensus = applyShellAltitudes(parseMcdowell(dummyHtml), {
  "53": 442,
  "43": 479,
});
assert.equal(updatedCensus.shells.find((r) => r.id === "53")?.altitude, "~442 km");
assert.equal(updatedCensus.shells.find((r) => r.id === "43")?.altitude, "~479 km");

// 7. WGS84 apogee/perigee matches CelesTrak SATCAT convention (358 / 352 km for 44714)
const satcatCheck = satelliteMetaFromOmm({
  ...template53,
  OBJECT_NAME: "STARLINK-1008",
  NORAD_CAT_ID: 44714,
  MEAN_MOTION: 15.71564725,
  ECCENTRICITY: 0.0003216,
});
assert.ok(Math.abs(satcatCheck.apogeeKm - 358) <= 2, `Apogee ${satcatCheck.apogeeKm} != ~358 km`);
assert.ok(Math.abs(satcatCheck.perigeeKm - 352) <= 2, `Perigee ${satcatCheck.perigeeKm} != ~352 km`);

console.log("ground tracks check ok");
