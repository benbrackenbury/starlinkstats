import assert from "node:assert/strict";
import { json2satrec, propagate } from "./sgp4";
import { parseGpText, parseTleCatalog } from "./gpCatalog";
import { isCatalogFresh, isStarlinkPayload } from "./shellCatalog";

const tle = `STARLINK-1008
1 44714U 19074B   26334.63968306  .00187091  00000+0  13869-2 0  9994
2 44714  53.1451 337.0111 0002606  43.1841 316.9382 15.71815688390231
STARLINK-1012
1 44718U 19074F   26334.93230796  .00047116  00000+0  35467-3 0  9998
2 44718  53.1463 335.6483 0001357  96.6299 263.4874 15.72079455390277
`;

const objects = parseTleCatalog(tle);
assert.equal(objects.length, 2);

const first = objects[0];
assert.equal(first.OBJECT_NAME, "STARLINK-1008");
assert.equal(first.NORAD_CAT_ID, 44714);
assert.equal(first.OBJECT_ID, "2019-074B");
assert.equal(first.INCLINATION, 53.1451);
assert.equal(first.RA_OF_ASC_NODE, 337.0111);
assert.equal(first.ECCENTRICITY, 0.0002606);
assert.equal(first.MEAN_MOTION, 15.71815688);
assert.equal(first.REV_AT_EPOCH, 39023);
assert.ok(String(first.EPOCH).startsWith("2026-11-30T"));
assert.ok(isStarlinkPayload(first));
assert.ok(isCatalogFresh(objects, new Date("2026-12-01T20:00:00Z")));
assert.equal(parseGpText(tle)?.length, 2);
assert.equal(parseGpText("not a catalog"), null);

const satrec = json2satrec(first);
const pv = propagate(satrec, new Date("2026-12-01T20:00:00Z"));
assert.ok(pv?.position);
assert.ok(Number.isFinite(pv.position.x));

const json = parseGpText(
  JSON.stringify([
    {
      OBJECT_NAME: "STARLINK-1008",
      NORAD_CAT_ID: 44714,
      EPOCH: "2026-12-01T05:05:14.798112",
      MEAN_MOTION: 15.7,
      INCLINATION: 53.1,
    },
  ]),
);
assert.equal(json?.[0]?.NORAD_CAT_ID, 44714);

console.log("constellation-check ok");
