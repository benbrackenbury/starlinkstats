export function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

export function agedVelocity(
  velocity: number,
  lastT: number,
  now: number,
  staleMs = 100,
) {
  return now - lastT > staleMs ? 0 : velocity;
}

/** Same caps as the mobile sheet: min(64dvh, 540px, 100dvh - 12.25rem). */
export function sheetSnapHeights(
  viewportH: number,
  bottomGap: number,
  rem: number,
) {
  const maxH = Math.max(0, viewportH - bottomGap - 8);
  const cssCap = Math.max(0, viewportH - 12.25 * rem);
  const midH = Math.min(viewportH * 0.64, 540, cssCap, maxH);
  return { maxH, midH };
}

export function settleSheet(
  currentH: number,
  velocity: number,
  expanded: boolean,
  maxH: number,
  midH: number,
): "expanded" | "mid" | "close" {
  const flickUp = velocity < -0.45;
  const flickDown = velocity > 0.45;
  const expandLine = midH + (maxH - midH) * 0.28;
  const closeLine = midH * 0.7;

  if (expanded) {
    if (flickUp) return "expanded";
    if (currentH < closeLine) return "close";
    if (flickDown || currentH < maxH - (maxH - midH) * 0.28) return "mid";
    return "expanded";
  }
  if (flickUp || currentH >= expandLine) return "expanded";
  if (flickDown || currentH < closeLine) return "close";
  return "mid";
}
