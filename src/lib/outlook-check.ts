import assert from "node:assert/strict";
import { starmind } from "../data/stats";
import {
  atIndex,
  defaultIndex,
  lerpLog,
  monthIndex,
  RANGE,
  series,
  starmindAt,
} from "./outlook";

assert.equal(monthIndex(2023, 12), 2023 * 12 + 11);
assert.equal(atIndex(monthIndex(2025, 12)).revenue, 11_387_000_000);
assert.equal(atIndex(monthIndex(2025, 12)).customers, 8_900_000);
assert.equal(atIndex(monthIndex(2026, 3)).projected, false);
assert.equal(atIndex(monthIndex(2026, 4)).projected, true);

const mid = atIndex(monthIndex(2024, 6));
assert.ok(mid.revenue > 3_869_000_000 && mid.revenue < 7_599_000_000);
assert.equal(lerpLog(100, 100, 0.5), 100);

const later = atIndex(monthIndex(2027, 3));
const last = atIndex(RANGE.lastReported);
assert.ok(later.connectivityRevenue > last.connectivityRevenue);
assert.ok(later.customers > last.customers);
assert.equal(later.starmindGw, 0);
assert.equal(later.revenue, later.connectivityRevenue);

assert.equal(starmind.inOrbit, 0);
assert.equal(starmindAt(monthIndex(2027, 9)).gw, 0);
assert.equal(starmindAt(monthIndex(2029, 12)).gw, 1);
assert.equal(starmindAt(monthIndex(2030, 12)).gw, 1);
assert.equal(starmindAt(monthIndex(2029, 12)).revenue, 40_000_000_000);

const withStarmind = atIndex(monthIndex(2029, 12));
assert.equal(withStarmind.starmindGw, 1);
assert.equal(withStarmind.starmindRevenue, 40_000_000_000);
assert.equal(
  withStarmind.revenue,
  withStarmind.connectivityRevenue + withStarmind.starmindRevenue,
);
const prevReported = atIndex(monthIndex(2025, 12));
const steps = withStarmind.index - last.index;
const span = last.index - prevReported.index;
assert.equal(
  withStarmind.profit,
  last.profit * Math.pow(last.profit / prevReported.profit, steps / span),
);

const rows = series();
assert.equal(rows[0].index, RANGE.start);
assert.equal(rows.at(-1)?.index, RANGE.end);
assert.equal(rows.length, RANGE.end - RANGE.start + 1);

const clamped = defaultIndex(new Date(Date.UTC(2019, 0, 1)));
assert.equal(clamped, RANGE.start);

console.log("outlook check ok");
