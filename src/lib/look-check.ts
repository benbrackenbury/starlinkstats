import assert from "node:assert/strict";
import {
  eciToEcf,
  ecfToLookAngles,
  gstime,
  jday,
  json2satrec,
  propagate,
  radiansToDegrees,
  sgp4,
} from "./sgp4";
import sample from "../data/celestrak-starlink-sample.json";
import type { OMMJsonObject } from "satellite.js";
import {
  lookFromEci,
  meanLook,
  minutesSinceEpoch,
  observerFrame,
  orbitCanReachElevation,
  overheadScoreDeg,
  spansFromHits,
  unixMsToJd,
} from "./look";
import { degreesToRadians } from "./sgp4";

const omm = (sample.objects as OMMJsonObject[])[0];
const satrec = json2satrec(omm);
const now = new Date("2026-11-30T20:00:00Z");
const jd = unixMsToJd(now.getTime());
assert.ok(Math.abs(jd - jday(now)) < 1e-9, "unixMsToJd must match satellite.js jday");

const observer = {
  latitude: degreesToRadians(51.5074),
  longitude: degreesToRadians(-0.1278),
  height: 0,
};
const frame = observerFrame(observer);
const pv = propagate(satrec, now);
assert.ok(pv?.position);
const lib = ecfToLookAngles(observer, eciToEcf(pv.position, gstime(now)));
const ours = lookFromEci(pv.position, gstime(jd), frame);
assert.ok(Math.abs(lib.elevation - ours.elevation) < 1e-9);
assert.ok(Math.abs(lib.azimuth - ours.azimuth) < 1e-9);
assert.ok(Math.abs(lib.rangeSat - ours.rangeSat) < 1e-6);

const mean = meanLook(satrec, jd, frame);
assert.ok(mean);
assert.ok(
  Math.abs(radiansToDegrees(mean.elevation) - radiansToDegrees(lib.elevation)) < 15,
  "mean-element elevation stays within the coarse screen margin",
);

assert.equal(orbitCanReachElevation(degreesToRadians(53), 460, degreesToRadians(51.5), 10), true);
assert.equal(orbitCanReachElevation(degreesToRadians(43), 480, degreesToRadians(80), 10), false);

const nyc = observerFrame({
  latitude: degreesToRadians(40.7),
  longitude: degreesToRadians(-74.0),
  height: 0,
});
const horizonStart = new Date("2026-11-30T00:00:00Z").getTime();
const horizonEnd = horizonStart + 12 * 60 * 60 * 1000;
let brutePeaks = 0;
let covered = 0;
for (const row of sample.objects as OMMJsonObject[]) {
  const rec = json2satrec(row);
  const hits: number[] = [];
  for (let t = horizonStart; t <= horizonEnd; t += 90_000) {
    const jd = unixMsToJd(t);
    const p = sgp4(rec, minutesSinceEpoch(rec, jd));
    if (!p?.position) continue;
    const el = radiansToDegrees(lookFromEci(p.position, gstime(jd), nyc).elevation);
    if (el >= 2) hits.push(t);
  }
  const windows = spansFromHits(hits, 4 * 60_000, horizonStart, horizonEnd);
  let runPeak: { t: number; el: number } | null = null;
  const flush = () => {
    if (!runPeak || runPeak.el < 10) {
      runPeak = null;
      return;
    }
    brutePeaks += 1;
    if (
      windows.some((w) => runPeak && runPeak.t >= w.startMs && runPeak.t <= w.endMs)
    ) {
      covered += 1;
    }
    runPeak = null;
  };
  for (let t = horizonStart; t <= horizonEnd; t += 30_000) {
    const date = new Date(t);
    const p = propagate(rec, date);
    if (!p?.position) {
      flush();
      continue;
    }
    const el = radiansToDegrees(
      ecfToLookAngles(
        { latitude: nyc.latitude, longitude: nyc.longitude, height: 0 },
        eciToEcf(p.position, gstime(date)),
      ).elevation,
    );
    if (el < 10) {
      flush();
      continue;
    }
    if (!runPeak || el > runPeak.el) runPeak = { t, el };
  }
  flush();
}
assert.equal(covered, brutePeaks, `candidate windows must cover every 10° pass (${covered}/${brutePeaks})`);

const recs = (sample.objects as OMMJsonObject[]).map((row) => ({
  id: Number(row.NORAD_CAT_ID),
  satrec: json2satrec(row),
}));
const overheadCases = [
  { lat: 51.5074, lon: -0.1278, at: "2026-11-30T20:00:00Z" },
  { lat: 40.7, lon: -74.0, at: "2026-11-30T03:30:00Z" },
  { lat: 28.5, lon: -80.6, at: "2026-11-30T11:00:00Z" },
  { lat: -33.87, lon: 151.21, at: "2026-11-27T18:00:00Z" },
];
for (let t = horizonStart; t < horizonStart + 6 * 60 * 60 * 1000; t += 10 * 60_000) {
  overheadCases.push({
    lat: 40.7,
    lon: -74.0,
    at: new Date(t).toISOString(),
  });
}
let overheadBrute = 0;
let overheadRising = 0;
for (const spot of overheadCases) {
  const frameAt = observerFrame({
    latitude: degreesToRadians(spot.lat),
    longitude: degreesToRadians(spot.lon),
    height: 0,
  });
  const nowMs = Date.parse(spot.at);
  const bruteIds: number[] = [];
  const screenedIds: number[] = [];
  for (const rec of recs) {
    const brute = overheadScoreDeg(rec.satrec, frameAt, nowMs, false);
    const screened = overheadScoreDeg(rec.satrec, frameAt, nowMs, true);
    if (brute >= 0) {
      bruteIds.push(rec.id);
      overheadBrute += 1;
      const pvNow = propagate(rec.satrec, new Date(nowMs));
      if (pvNow?.position) {
        const elNow = radiansToDegrees(
          lookFromEci(pvNow.position, gstime(unixMsToJd(nowMs)), frameAt).elevation,
        );
        if (elNow < 0) overheadRising += 1;
      }
    }
    if (screened >= 0) screenedIds.push(rec.id);
    assert.ok(
      brute < 0 || screened >= 0,
      `screen dropped ${rec.id} at ${spot.at} ${spot.lat},${spot.lon}`,
    );
  }
  assert.deepEqual(screenedIds.sort((a, b) => a - b), bruteIds.sort((a, b) => a - b));
}
assert.ok(overheadBrute > 0, "overhead ID check must see at least one satellite above the horizon");
assert.ok(overheadRising > 0, "overhead ID check must include a rising satellite");

console.log("look check ok");
