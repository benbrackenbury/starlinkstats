import type { OMMJsonObject } from "satellite.js";
import {
  gstime,
  json2satrec,
  radiansToDegrees,
  sgp4,
  type SatRec,
} from "@/lib/sgp4";
import {
  elevationFromEci,
  meanEciKm,
  minutesSinceEpoch,
  observerFrame,
  orbitCanReachElevation,
  unixMsToJd,
} from "@/lib/look";
import sample from "@/data/celestrak-starlink-sample.json";
import {
  trackForOmm,
  type GroundTrack,
  type GroundTrackSet,
} from "@/lib/groundTracks";
import {
  computeShellMedianAltitudes,
  FALLBACK_SHELL_MEDIAN_ALT_KM,
  isCatalogFresh,
  isStarlinkPayload,
  MAX_GP_EPOCH_AGE_DAYS,
  selectRepresentativeOmm,
  SHELLS,
  shellForInclination,
  type ShellId,
} from "@/lib/shellCatalog";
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
    timeoutMs: 12_000,
  },
  {
    url: "https://raw.githubusercontent.com/satvisorcom/satvisor-data/master/celestrak/json/starlink.json",
    label: "CelesTrak GP mirror (Starlink constellation)",
    timeoutMs: 10_000,
  },
] as const;

const CATALOG_TTL_MS = 2 * 60 * 60 * 1000;
const FALLBACK_RETRY_MS = 5 * 60 * 1000;
const STALE_CACHE_GRACE_MS = 24 * 60 * 60 * 1000;
const TRACK_UA = "starlink-dashboard/0.1 (ground tracks)";

const LIVE_SUBSET_NOTE =
  "Subset of 12 operational satellites (three per inclination shell: 53°, 70°, 43°, and 97°), chosen near each shell’s live median altitude. Full tracks show one orbital revolution centered on the current UTC time, propagated with SGP4 from CelesTrak GP elements.";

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
  live: boolean;
  shellMedianAltKm: Record<ShellId, number>;
  entries: CatalogEntry[];
};

let catalogCache: CatalogCache | null = null;
let inflightLoad: Promise<CatalogCache> | null = null;

function mergeShellAltitudes(
  computed: Partial<Record<ShellId, number>>,
): Record<ShellId, number> {
  return {
    "43": computed["43"] ?? FALLBACK_SHELL_MEDIAN_ALT_KM["43"],
    "53": computed["53"] ?? FALLBACK_SHELL_MEDIAN_ALT_KM["53"],
    "70": computed["70"] ?? FALLBACK_SHELL_MEDIAN_ALT_KM["70"],
    "97": computed["97"] ?? FALLBACK_SHELL_MEDIAN_ALT_KM["97"],
  };
}

function buildEntries(objects: OMMJsonObject[]): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  for (const omm of objects) {
    if (!isStarlinkPayload(omm)) continue;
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
  const now = new Date();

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
      });
      if (!res.ok) continue;
      const text = await res.text();
      if (!text.trimStart().startsWith("[")) continue;
      const body = JSON.parse(text) as OMMJsonObject[];
      if (!Array.isArray(body) || body.length <= 50) continue;

      const entries = buildEntries(body);
      if (entries.length <= 50) continue;

      const ommList = entries.map((e) => e.omm);
      // Reject stale mirrors (e.g. months-old snapshots) whose LEO SGP4 positions drift wildly
      if (!isCatalogFresh(ommList, now, MAX_GP_EPOCH_AGE_DAYS)) {
        console.warn(
          `Skipping stale GP source "${source.label}" (median epoch older than ${MAX_GP_EPOCH_AGE_DAYS}d).`,
        );
        continue;
      }

      return {
        at: Date.now(),
        fetchedUtc: now.toISOString(),
        sourceLabel: source.label,
        sourceUrl: CATALOG_SOURCES[0].url,
        live: true,
        shellMedianAltKm: mergeShellAltitudes(
          computeShellMedianAltitudes(ommList),
        ),
        entries,
      };
    } catch {
      /* fall through to next source */
    } finally {
      clearTimeout(timer);
    }
  }

  // Keep serving a previously fetched live cache for up to 24h rather than downgrading on transient rate-limits
  if (
    catalogCache?.live &&
    Date.now() - catalogCache.at < STALE_CACHE_GRACE_MS
  ) {
    return catalogCache;
  }

  // Offline / last-resort fallback to bundled 12-satellite operational sample
  const fallbackObjects = sample.objects as OMMJsonObject[];
  return {
    at: Date.now(),
    fetchedUtc: sample.fetchedUtc,
    sourceLabel: sample.sourceLabel,
    sourceUrl: sample.sourceUrl,
    live: false,
    shellMedianAltKm: mergeShellAltitudes(
      computeShellMedianAltitudes(fallbackObjects),
    ),
    entries: buildEntries(fallbackObjects),
  };
}

export async function loadFullStarlinkCatalog(): Promise<CatalogCache> {
  const ttl = catalogCache?.live ? CATALOG_TTL_MS : FALLBACK_RETRY_MS;
  if (catalogCache && Date.now() - catalogCache.at < ttl) {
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

  // Always include the active representative featured IDs so 3D and 2D stay in sync
  const featuredObjects = catalog.live
    ? selectRepresentativeOmm(catalog.entries.map((e) => e.omm))
    : (sample.objects as OMMJsonObject[]);
  const featuredIds = new Set(
    featuredObjects.map((o) => Number(o.NORAD_CAT_ID)),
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
    live: catalog.live,
    shellMedianAltKm: catalog.shellMedianAltKm,
    sats: picked,
  };
}

async function fetchOneFreshObject(
  saved: OMMJsonObject,
  now: Date,
): Promise<OMMJsonObject | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetch(
      `https://celestrak.org/NORAD/elements/gp.php?CATNR=${saved.NORAD_CAT_ID}&FORMAT=JSON`,
      {
        headers: { "User-Agent": TRACK_UA, Accept: "application/json" },
        signal: controller.signal,
        next: { revalidate: 60 * 60 },
      },
    );
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.trimStart().startsWith("[")) return null;
    const body = JSON.parse(text) as OMMJsonObject[];
    const row = Array.isArray(body) ? body[0] : null;
    if (!row || Number(row.NORAD_CAT_ID) !== Number(saved.NORAD_CAT_ID)) {
      return null;
    }
    if (!isCatalogFresh([row], now, MAX_GP_EPOCH_AGE_DAYS)) return null;
    return row;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function formatUtcDateLabel(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/**
 * Loads the 12 featured operational Starlink ground tracks (3 per shell).
 * Prefers dynamic selection from the live full CelesTrak catalog so decaying
 * or deorbited craft are automatically replaced, falling back to individual
 * CATNR fetches and finally the bundled operational snapshot.
 * All initial 2D full-orbit polylines are propagated centered on `now`.
 */
export async function getGroundTracks(
  now = new Date(),
): Promise<GroundTrackSet> {
  const catalog = await loadFullStarlinkCatalog();

  if (catalog.live) {
    const chosen = selectRepresentativeOmm(
      catalog.entries.map((e) => e.omm),
      { now, perShell: 3 },
    );
    const tracks = chosen
      .map((omm) => trackForOmm(omm, now))
      .filter((track): track is GroundTrack => track !== null);

    if (tracks.length >= 4) {
      const fetchedAt = new Date(catalog.fetchedUtc);
      return {
        fetchedUtc: catalog.fetchedUtc,
        fetchedLabel: formatUtcDateLabel(fetchedAt),
        sourceLabel: catalog.sourceLabel,
        sourceUrl: catalog.sourceUrl,
        subsetNote: LIVE_SUBSET_NOTE,
        tracks,
        shellMedianAltKm: catalog.shellMedianAltKm,
        live: true,
      };
    }
  }

  // Fallback when full GROUP=starlink is rate-limited: refresh individual sample CATNRs
  const saved = sample.objects as OMMJsonObject[];
  const freshRows = await Promise.all(
    saved.map((omm) => fetchOneFreshObject(omm, now)),
  );
  const freshCount = freshRows.filter((row) => row !== null).length;
  const merged = saved.map((omm, idx) => freshRows[idx] ?? omm);
  const tracks = merged
    .map((omm) => trackForOmm(omm, now))
    .filter((track): track is GroundTrack => track !== null);

  const usedFresh = freshCount > 0;
  return {
    fetchedUtc: usedFresh ? now.toISOString() : sample.fetchedUtc,
    fetchedLabel: usedFresh ? formatUtcDateLabel(now) : sample.fetchedLabel,
    sourceLabel: usedFresh
      ? "CelesTrak GP (OMM JSON), individual Starlink catalogue numbers"
      : sample.sourceLabel,
    sourceUrl: usedFresh
      ? "https://celestrak.org/NORAD/elements/gp.php?FORMAT=JSON"
      : sample.sourceUrl,
    subsetNote: LIVE_SUBSET_NOTE,
    tracks,
    shellMedianAltKm: mergeShellAltitudes(computeShellMedianAltitudes(merged)),
    live: usedFresh,
  };
}

/**
 * Finds satellites above the observer's horizon, or rising within 4 minutes.
 * Mean-element geometry screens the ~11,000-satellite catalog; SGP4 runs only
 * on the nearby remainder.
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
  const frame = observerFrame(obsRad);
  const jdNow = unixMsToJd(now.getTime());
  const jdSoon = unixMsToJd(now.getTime() + 4 * 60_000);
  const gmstNow = gstime(jdNow);
  const gmstSoon = gstime(jdSoon);

  const candidates: { entry: CatalogEntry; bestEl: number }[] = [];

  for (const entry of catalog.entries) {
    const altKm = entry.satrec.a * 6378.135 - 6378.135;
    if (!orbitCanReachElevation(entry.satrec.inclo, altKm, obsRad.latitude, 0)) {
      continue;
    }

    const meanNow = meanEciKm(entry.satrec, minutesSinceEpoch(entry.satrec, jdNow));
    const meanSoon = meanEciKm(entry.satrec, minutesSinceEpoch(entry.satrec, jdSoon));
    const meanElNow = meanNow ? radiansToDegrees(elevationFromEci(meanNow, gmstNow, frame)) : -90;
    const meanElSoon = meanSoon ? radiansToDegrees(elevationFromEci(meanSoon, gmstSoon, frame)) : -90;
    // Mean-element screen with margin; SGP4 only for craft that could be up now or in 4 minutes
    if (meanElNow < -12 && meanElSoon < 6) continue;

    const pvNow = sgp4(entry.satrec, minutesSinceEpoch(entry.satrec, jdNow));
    let bestEl = -90;

    if (pvNow?.position) {
      bestEl = radiansToDegrees(elevationFromEci(pvNow.position, gmstNow, frame));
    }

    if (bestEl < 0) {
      const pvSoon = sgp4(entry.satrec, minutesSinceEpoch(entry.satrec, jdSoon));
      if (pvSoon?.position) {
        const elSoon = radiansToDegrees(elevationFromEci(pvSoon.position, gmstSoon, frame));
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
