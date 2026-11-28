import type { OMMJsonObject } from "satellite.js";
import {
  eciToEcf,
  ecfToLookAngles,
  gstime,
  json2satrec,
  propagate,
  radiansToDegrees,
  type SatRec,
} from "@/lib/sgp4";
import sample from "@/data/celestrak-starlink-sample.json";
import { SHELLS, shellForInclination, type ShellId } from "@/lib/groundTracks";
import {
  compactOmm,
  observerGeodetic,
  type CompactSatTuple,
  type ConstellationPayload,
  type OverheadPayload,
} from "@/lib/observer";

const CATALOG_SOURCES = [
  {
    url: "https://celestrak.org/NORAD/elements/gp.php?GROUP=starlink&FORMAT=JSON",
    label: "CelesTrak GP (Starlink constellation)",
    timeoutMs: 4500,
  },
  {
    url: "https://raw.githubusercontent.com/satvisorcom/satvisor-data/master/celestrak/json/starlink.json",
    label: "CelesTrak GP mirror (Starlink constellation)",
    timeoutMs: 9000,
  },
] as const;

const CATALOG_TTL_MS = 2 * 60 * 60 * 1000;

type CatalogEntry = {
  omm: OMMJsonObject;
  satrec: SatRec;
  shell: ShellId;
  catalogId: number;
};

type CatalogCache = {
  at: number;
  fetchedUtc: string;
  sourceLabel: string;
  sourceUrl: string;
  entries: CatalogEntry[];
};

let catalogCache: CatalogCache | null = null;
let inflightLoad: Promise<CatalogCache> | null = null;

function buildEntries(objects: OMMJsonObject[]): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  for (const omm of objects) {
    const name = String(omm.OBJECT_NAME ?? "").toUpperCase();
    if (!name.startsWith("STARLINK") || name.includes("DEB")) continue;
    const catId = Number(omm.NORAD_CAT_ID);
    const inc = Number(omm.INCLINATION);
    if (!Number.isFinite(catId) || !Number.isFinite(inc)) continue;
    try {
      const satrec = json2satrec(omm);
      entries.push({
        omm,
        satrec,
        shell: shellForInclination(inc),
        catalogId: catId,
      });
    } catch {
      /* skip malformed GP records */
    }
  }
  return entries;
}

async function fetchCatalogFresh(): Promise<CatalogCache> {
  for (const source of CATALOG_SOURCES) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), source.timeoutMs);
    try {
      const res = await fetch(source.url, {
        headers: {
          "User-Agent": "starlink-dashboard/0.1 (constellation)",
          Accept: "application/json",
        },
        signal: controller.signal,
        next: { revalidate: 7200 },
      });
      if (!res.ok) continue;
      const body = (await res.json()) as OMMJsonObject[];
      if (Array.isArray(body) && body.length > 50) {
        const entries = buildEntries(body);
        if (entries.length > 50) {
          return {
            at: Date.now(),
            fetchedUtc: new Date().toISOString(),
            sourceLabel: source.label,
            sourceUrl: CATALOG_SOURCES[0].url,
            entries,
          };
        }
      }
    } catch {
      /* fall through to next source */
    } finally {
      clearTimeout(timer);
    }
  }

  // Offline / last-resort fallback to bundled 12-satellite sample
  return {
    at: Date.now(),
    fetchedUtc: sample.fetchedUtc,
    sourceLabel: sample.sourceLabel,
    sourceUrl: sample.sourceUrl,
    entries: buildEntries(sample.objects as OMMJsonObject[]),
  };
}

export async function loadFullStarlinkCatalog(): Promise<CatalogCache> {
  if (catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) {
    return catalogCache;
  }
  if (!inflightLoad) {
    inflightLoad = fetchCatalogFresh()
      .then((cache) => {
        catalogCache = cache;
        return cache;
      })
      .finally(() => {
        inflightLoad = null;
      });
  }
  return inflightLoad;
}

/**
 * Returns a deterministic shell-proportional sample of real CelesTrak Starlink
 * satellites so the 3D globe renders real selectable spacecraft everywhere.
 */
export async function getConstellationSample(
  targetCount = 1600,
): Promise<ConstellationPayload> {
  const catalog = await loadFullStarlinkCatalog();
  const total = catalog.entries.length;

  const byShell: Record<ShellId, CatalogEntry[]> = {
    "43": [],
    "53": [],
    "70": [],
    "97": [],
  };
  for (const entry of catalog.entries) {
    byShell[entry.shell].push(entry);
  }

  const picked: CompactSatTuple[] = [];
  const seen = new Set<number>();

  // Always include the 12 featured sample catalog IDs if present in the live catalog
  const featuredIds = new Set(
    (sample.objects as OMMJsonObject[]).map((o) => Number(o.NORAD_CAT_ID)),
  );
  for (const entry of catalog.entries) {
    if (featuredIds.has(entry.catalogId) && !seen.has(entry.catalogId)) {
      seen.add(entry.catalogId);
      picked.push(compactOmm(entry.omm));
    }
  }

  for (const shell of SHELLS) {
    const list = byShell[shell];
    if (list.length === 0) continue;
    // Sort by RAAN then mean anomaly so even-stride sampling preserves authentic orbital plane spacing
    const sorted = [...list].sort(
      (a, b) =>
        Number(a.omm.RA_OF_ASC_NODE) - Number(b.omm.RA_OF_ASC_NODE) ||
        Number(a.omm.MEAN_ANOMALY) - Number(b.omm.MEAN_ANOMALY),
    );
    const quota = Math.max(
      Math.min(list.length, 40),
      Math.round((list.length / Math.max(1, total)) * targetCount),
    );
    const step = sorted.length / quota;
    for (let i = 0; i < quota; i += 1) {
      const idx = Math.min(sorted.length - 1, Math.floor(i * step));
      const entry = sorted[idx];
      if (!seen.has(entry.catalogId)) {
        seen.add(entry.catalogId);
        picked.push(compactOmm(entry.omm));
      }
    }
  }

  return {
    fetchedUtc: catalog.fetchedUtc,
    sourceLabel: catalog.sourceLabel,
    sourceUrl: catalog.sourceUrl,
    totalCatalogCount: total,
    sampleCount: picked.length,
    sats: picked,
  };
}

/**
 * Scans the entire live Starlink catalog (~11,000 satellites) via SGP4 to find
 * every satellite currently above the observer's horizon or rising within 4 minutes.
 */
export async function getOverheadCatalog(
  lat: number,
  lon: number,
  now = new Date(),
): Promise<OverheadPayload> {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new Error("Latitude must be between -90 and 90.");
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new Error("Longitude must be between -180 and 180.");
  }

  const catalog = await loadFullStarlinkCatalog();
  const obsRad = observerGeodetic(lat, lon);
  const gmstNow = gstime(now);
  const soon = new Date(now.getTime() + 4 * 60_000);
  const gmstSoon = gstime(soon);

  const candidates: { entry: CatalogEntry; bestEl: number }[] = [];

  for (const entry of catalog.entries) {
    const pvNow = propagate(entry.satrec, now);
    let bestEl = -90;

    if (pvNow?.position) {
      const lookNow = ecfToLookAngles(obsRad, eciToEcf(pvNow.position, gmstNow));
      bestEl = radiansToDegrees(lookNow.elevation);
    }

    // Also include satellites approaching the sky in the next 4 minutes
    if (bestEl < 0) {
      const pvSoon = propagate(entry.satrec, soon);
      if (pvSoon?.position) {
        const lookSoon = ecfToLookAngles(obsRad, eciToEcf(pvSoon.position, gmstSoon));
        const elSoon = radiansToDegrees(lookSoon.elevation);
        if (elSoon >= 6) {
          bestEl = Math.max(bestEl, elSoon - 6);
        }
      }
    }

    if (bestEl >= 0) {
      candidates.push({ entry, bestEl });
    }
  }

  candidates.sort((a, b) => b.bestEl - a.bestEl);
  const capped = candidates.slice(0, 560).map((c) => compactOmm(c.entry.omm));

  return {
    lat,
    lon,
    computedUtc: now.toISOString(),
    fetchedUtc: catalog.fetchedUtc,
    sourceLabel: catalog.sourceLabel,
    sourceUrl: catalog.sourceUrl,
    totalCatalogCount: catalog.entries.length,
    sats: capped,
  };
}
