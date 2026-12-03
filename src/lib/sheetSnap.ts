export function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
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
