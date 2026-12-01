import type { OMMJsonObject } from "satellite.js";

/**
 * Parses CelesTrak GP JSON or 2/3-line TLE text into OMM records.
 * Datacenter IPs often cannot reach celestrak.org; GitHub TLE mirrors still work.
 */
export function parseGpText(text: string): OMMJsonObject[] | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    try {
      const body = JSON.parse(trimmed) as OMMJsonObject[];
      return Array.isArray(body) && body.length > 0 ? body : null;
    } catch {
      return null;
    }
  }
  if (trimmed.includes("\n1 ") && trimmed.includes("\n2 ")) {
    const parsed = parseTleCatalog(trimmed);
    return parsed.length > 0 ? parsed : null;
  }
  return null;
}

export function parseTleCatalog(text: string): OMMJsonObject[] {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: OMMJsonObject[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i += 1;
      continue;
    }
    let name = "";
    let l1 = "";
    let l2 = "";
    if (line.startsWith("1 ")) {
      l1 = line;
      l2 = lines[i + 1] ?? "";
      i += 2;
    } else {
      name = line.trim();
      l1 = lines[i + 1] ?? "";
      l2 = lines[i + 2] ?? "";
      i += 3;
    }
    if (!l1.startsWith("1 ") || !l2.startsWith("2 ")) continue;
    const omm = tlePairToOmm(name, l1.padEnd(69, " "), l2.padEnd(69, " "));
    if (omm) out.push(omm);
  }
  return out;
}

function tlePairToOmm(
  name: string,
  l1: string,
  l2: string,
): OMMJsonObject | null {
  const catalogId = Number(l1.substring(2, 7));
  const epoch = tleEpochToOmm(l1.substring(18, 32));
  const meanMotion = Number(l2.substring(52, 63));
  const inclination = Number(l2.substring(8, 16));
  if (
    !Number.isFinite(catalogId) ||
    !epoch ||
    !Number.isFinite(meanMotion) ||
    !Number.isFinite(inclination)
  ) {
    return null;
  }

  const intl = l1.substring(9, 17).trim();
  const objectId = intlDesToObjectId(intl);
  const eccRaw = l2.substring(26, 33).replace(/\s/g, "0");

  return {
    OBJECT_NAME: name || `SAT-${catalogId}`,
    OBJECT_ID: objectId,
    NORAD_CAT_ID: catalogId,
    EPOCH: epoch,
    MEAN_MOTION: meanMotion,
    ECCENTRICITY: Number(`.${eccRaw}`),
    INCLINATION: inclination,
    RA_OF_ASC_NODE: Number(l2.substring(17, 25)),
    ARG_OF_PERICENTER: Number(l2.substring(34, 42)),
    MEAN_ANOMALY: Number(l2.substring(43, 51)),
    BSTAR: tleExpField(l1, 53),
    MEAN_MOTION_DOT: Number(l1.substring(33, 43)),
    MEAN_MOTION_DDOT: tleExpField(l1, 44),
    REV_AT_EPOCH: Number(l2.substring(63, 68)),
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: "U",
    ELEMENT_SET_NO: Number(l1.substring(64, 68)) || 999,
  };
}

function tleExpField(line: string, start: number): number {
  const value = Number(
    `${line.substring(start, start + 1)}.${line.substring(start + 1, start + 6)}E${line.substring(start + 6, start + 8)}`,
  );
  return Number.isFinite(value) ? value : 0;
}

function tleEpochToOmm(raw: string): string | null {
  const yy = Number(raw.slice(0, 2));
  const doy = Number(raw.slice(2));
  if (!Number.isFinite(yy) || !Number.isFinite(doy)) return null;
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const ms = Date.UTC(year, 0, 1, 0, 0, 0, 0) + (doy - 1) * 86_400_000;
  const iso = new Date(ms).toISOString();
  return iso.endsWith("Z") ? iso.slice(0, -1) : iso;
}

function intlDesToObjectId(intl: string): string {
  const match = intl.match(/^(\d{2})(\d{3})([A-Z0-9]+)$/i);
  if (!match) return intl;
  const year = Number(match[1]) < 57 ? 2000 + Number(match[1]) : 1900 + Number(match[1]);
  return `${year}-${match[2]}${match[3].toUpperCase()}`;
}
