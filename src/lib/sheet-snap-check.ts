import { settleSheet } from "./sheetSnap";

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

console.log("sheet-snap-check ok");
