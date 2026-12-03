import { agedVelocity, settleSheet, sheetSnapHeights } from "./sheetSnap";

const mid = 400;
const max = 800;

function expect(actual: string, wanted: string, label: string) {
  if (actual !== wanted) {
    throw new Error(`${label}: got ${actual}, want ${wanted}`);
  }
}

expect(settleSheet(mid, 0, false, max, mid), "mid", "rest at mid");
expect(settleSheet(max, 0, false, max, mid), "expanded", "drag to full");
expect(
  settleSheet(mid + (max - mid) * 0.3, 0, false, max, mid),
  "expanded",
  "past expand line",
);
expect(settleSheet(mid * 0.5, 0, false, max, mid), "close", "drag down to close");
expect(settleSheet(mid + 20, -0.6, false, max, mid), "expanded", "flick up");
expect(settleSheet(mid - 20, 0.6, false, max, mid), "close", "flick down");
expect(settleSheet(max - 20, 0, true, max, mid), "expanded", "stay expanded");
expect(settleSheet(max * 0.6, 0, true, max, mid), "mid", "drag down from full");
expect(settleSheet(mid * 0.4, 0, true, max, mid), "close", "drag far down from full");
expect(settleSheet(max - 10, 0.6, true, max, mid), "mid", "flick down from full");

const landscape = sheetSnapHeights(320, 68.8, 16);
expect(String(Math.round(landscape.midH)), "124", "landscape mid matches css max-height");
expect(
  settleSheet(130, 0, false, landscape.maxH, landscape.midH),
  "mid",
  "short landscape drag up stays mid",
);
expect(String(agedVelocity(0.6, 0, 50)), "0.6", "fresh flick kept");
expect(String(agedVelocity(0.6, 0, 200)), "0", "held still drops flick");

console.log("sheet-snap-check ok");
