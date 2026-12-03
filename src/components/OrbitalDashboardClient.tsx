"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { GroundTrackPanel } from "@/components/GroundTrackPanel";
import { MySkyPanel } from "@/components/MySkyPanel";
import { Odometer } from "@/components/Odometer";
import { OrbitalGlobe } from "@/components/OrbitalGlobe";
import { OutlookPanel } from "@/components/OutlookPanel";
import { ShellVisualizer } from "@/components/ShellVisualizer";
import { InstallAppButton } from "@/components/Pwa";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";
import { TrainSightingsPanel } from "@/components/TrainSightingsPanel";
import {
  coverage,
  directToCell,
  finance,
  starmind,
  type Source,
} from "@/data/stats";
import { formatCount, formatLaunchWhen, formatUtcDay } from "@/lib/format";
import {
  formatLat,
  formatLon,
  SHELLS,
  type GroundTrackSet,
  type ShellId,
} from "@/lib/groundTracks";
import type { Census, LaunchLists } from "@/lib/live-stats";
import type { SatelliteTelemetry } from "@/lib/orbital3d";
import {
  expandCompactOmm,
  readStoredObserver,
  satelliteMetaFromOmm,
  writeStoredObserver,
  type CompactSatTuple,
  type ConstellationPayload,
  type ObserverLocation,
  type OverheadPayload,
  type OverheadSatelliteSnapshot,
  type SatelliteMeta,
  type SkyFilterMode,
} from "@/lib/observer";
import { pressProps } from "@/lib/press";
import { patchQuery } from "@/lib/query";
import { pinSafariChromeBleed } from "@/lib/safariBleed";
import { agedVelocity, clamp, settleSheet, sheetSnapHeights } from "@/lib/sheetSnap";

type DrawerPanelId =
  | "mysky"
  | "fleet"
  | "tracks"
  | "trains"
  | "launches"
  | "business"
  | "starmind";

const NAV_PANELS: { id: DrawerPanelId; label: string }[] = [
  { id: "mysky", label: "My Sky" },
  { id: "fleet", label: "Fleet & Shells" },
  { id: "tracks", label: "Ground Tracks" },
  { id: "trains", label: "Visible Trains" },
  { id: "launches", label: "Launches" },
  { id: "business", label: "Business & Coverage" },
  { id: "starmind", label: "Starmind" },
];

const SHEET_MQ = "(max-width: 1023px)";

type SheetDrag = {
  pointerId: number;
  startY: number;
  startH: number;
  lastY: number;
  lastT: number;
  velocity: number;
  moved: boolean;
  maxH: number;
  midH: number;
};

function sheetHeights(el: HTMLElement) {
  const rem =
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const bottomGap = window.innerHeight - el.getBoundingClientRect().bottom;
  return sheetSnapHeights(window.innerHeight, bottomGap, rem);
}

function ExpandIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M4 6.5V4h2.5M12 6.5V4h-2.5M4 9.5V12h2.5M12 9.5V12H9.5"
      />
    </svg>
  );
}

function RestoreIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M6.5 4v2.5H4M9.5 4v2.5H12M6.5 12V9.5H4M9.5 12V9.5H12"
      />
    </svg>
  );
}

const HASH_TO_PANEL: Record<string, DrawerPanelId> = {
  mysky: "mysky",
  overhead: "mysky",
  location: "mysky",
  version: "fleet",
  shells: "fleet",
  tracks: "tracks",
  trains: "trains",
  launches: "launches",
  finance: "business",
  customers: "business",
  coverage: "business",
  d2c: "business",
  starmind: "starmind",
  odc: "starmind",
  ai1: "starmind",
};

function Brand({ children = "Starlink" }: { children?: string }) {
  return <span translate="no">{children}</span>;
}

function formatSourcePublished(source: Source) {
  const day = formatUtcDay(source.publishedIso);
  if (source.publishedNote === "Fetched") return `Fetched ${day}`;
  if (source.publishedNote) return `${day} (${source.publishedNote})`;
  return day;
}

function SourceLine({ label, url, publishedIso, publishedNote }: Source) {
  return (
    <p className="source">
      <span className="source-chip">
        Source:{" "}
        <a href={url} rel="noreferrer">
          {label}
        </a>
      </span>
      <span>
        {formatSourcePublished({ label, url, publishedIso, publishedNote })}
      </span>
    </p>
  );
}

function LaunchRow({
  name,
  dateIso,
  net,
  site,
  payload,
  status,
  done,
}: {
  name: string;
  dateIso: string;
  net?: boolean;
  site: string;
  payload: string;
  status: string;
  done: boolean;
}) {
  return (
    <li className={done ? "task-row is-done" : "task-row is-upcoming"}>
      <span className="task-mark" aria-hidden="true" />
      <div className="task-copy">
        <p className="task-title">{name}</p>
        <p className="task-meta">
          {formatLaunchWhen(dateIso, net)} · {site}
        </p>
      </div>
      <div className="task-side">
        <span className="task-payload">{payload}</span>
        <span className="task-status">{status}</span>
      </div>
    </li>
  );
}

function LaunchGroup({
  title,
  rows,
  empty,
  done,
}: {
  title: string;
  rows: {
    name: string;
    dateIso: string;
    net?: boolean;
    site: string;
    payload: string;
    status: string;
  }[];
  empty: string;
  done: boolean;
}) {
  return (
    <div className="launch-group">
      <h3>{title}</h3>
      {rows.length > 0 ? (
        <ul className="task-list" role="list">
          {rows.map((row) => (
            <LaunchRow key={row.name} {...row} done={done} />
          ))}
        </ul>
      ) : (
        <p className="note">{empty}</p>
      )}
    </div>
  );
}

function shellsParam(shells: Record<ShellId, boolean>) {
  if (SHELLS.every((shell) => shells[shell])) return null;
  return SHELLS.filter((shell) => shells[shell]).join(",") || "none";
}

export function OrbitalDashboardClient({
  census,
  launchList,
  groundTracks,
  compiled,
  shareTicks,
  initialShells,
  initialSat,
  initialLat,
  initialLon,
}: {
  census: Census;
  launchList: LaunchLists;
  groundTracks: GroundTrackSet;
  compiled: string;
  shareTicks: { id: string; n: number; label: string }[];
  initialShells: Record<ShellId, boolean>;
  initialSat: number | null;
  initialLat: string;
  initialLon: string;
}) {
  const [shells, setShells] = useState<Record<ShellId, boolean>>(initialShells);
  const [selectedId, setSelectedId] = useState<number | null>(initialSat);
  const [selectedCustomMeta, setSelectedCustomMeta] =
    useState<SatelliteMeta | null>(null);
  const [paused, setPaused] = useState(false);
  const [activePanel, setActivePanel] = useState<DrawerPanelId | null>(null);
  const [drawerExpanded, setDrawerExpanded] = useState(false);
  const [sheetDragging, setSheetDragging] = useState(false);
  const [hudExpanded, setHudExpanded] = useState(true);
  const [observer, setObserver] = useState<ObserverLocation | null>(null);
  const [skyMode, setSkyMode] = useState<SkyFilterMode>("all");
  const [showServiceBeams, setShowServiceBeams] = useState(true);
  const [showServiceCone, setShowServiceCone] = useState(true);
  const [flyToObserverSignal, setFlyToObserverSignal] = useState(0);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  // Live full-constellation sample + observer overhead catalog
  const [constellationSats, setConstellationSats] = useState<CompactSatTuple[]>(
    [],
  );
  const [constellationLive, setConstellationLive] = useState(false);
  const [liveShellAltitudes, setLiveShellAltitudes] = useState<
    Partial<Record<ShellId, number>> | undefined
  >(() => groundTracks.shellMedianAltKm);
  const [catalogTotalCount, setCatalogTotalCount] = useState<number | null>(
    null,
  );
  const [overheadSats, setOverheadSats] = useState<CompactSatTuple[]>([]);
  const [overheadLoading, setOverheadLoading] = useState(false);
  const [overheadError, setOverheadError] = useState<string | null>(null);
  const [overheadMeta, setOverheadMeta] = useState<{
    totalCatalogCount: number;
    fetchedUtc: string;
    sourceLabel: string;
    sourceUrl: string;
  } | null>(null);
  const [overheadSnapshots, setOverheadSnapshots] = useState<
    OverheadSatelliteSnapshot[]
  >([]);
  const [sunElevationDeg, setSunElevationDeg] = useState<number | null>(null);

  const [simDate, setSimDate] = useState<Date>(() => new Date());
  const liveRef = useRef<Record<number, SatelliteTelemetry>>({});
  const drawerRef = useRef<HTMLElement>(null);
  const drawerBodyRef = useRef<HTMLDivElement>(null);
  const sheetDragRef = useRef<SheetDrag | null>(null);
  const drawerExpandedRef = useRef(false);
  drawerExpandedRef.current = drawerExpanded;

  useLayoutEffect(() => {
    pinSafariChromeBleed();
  }, []);

  // Sync URL query params, saved observer location & deep-link hashes on mount
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sp = params.get("shells");
    if (sp) {
      const active = sp.split(",");
      setShells(
        Object.fromEntries(
          SHELLS.map((shell) => [shell, active.includes(shell)]),
        ) as Record<ShellId, boolean>,
      );
    }
    const sat = params.get("sat");
    if (sat && Number.isFinite(Number(sat))) {
      setSelectedId(Number(sat));
    }

    const qLat = params.get("lat") ?? initialLat;
    const qLon = params.get("lon") ?? initialLon;
    if (qLat && qLon) {
      const latNum = Number(qLat);
      const lonNum = Number(qLon);
      if (
        Number.isFinite(latNum) &&
        Number.isFinite(lonNum) &&
        latNum >= -90 &&
        latNum <= 90 &&
        lonNum >= -180 &&
        lonNum <= 180
      ) {
        setObserver({ lat: latNum, lon: lonNum });
      }
    } else {
      const saved = readStoredObserver();
      if (saved) setObserver(saved);
    }

    const hash = window.location.hash.replace(/^#/, "");
    if (hash && HASH_TO_PANEL[hash]) {
      setActivePanel(HASH_TO_PANEL[hash]);
    }
  }, [initialLat, initialLon]);

  // Load real live Starlink constellation sample (~1,600 real SGP4 craft)
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/constellation", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: ConstellationPayload | null) => {
        if (!payload?.sats) return;
        if (payload.shellMedianAltKm) {
          setLiveShellAltitudes(payload.shellMedianAltKm);
        }
        if (payload.live && payload.sats.length > 50) {
          setConstellationSats(payload.sats);
          setConstellationLive(true);
          setCatalogTotalCount(payload.totalCatalogCount);
        }
      })
      .catch(() => {
        /* fallback swarm stays active if offline */
      });
    return () => controller.abort();
  }, []);

  // Load ALL real overhead Starlink satellites whenever observer location changes (and refresh every 5 min)
  useEffect(() => {
    if (!observer) {
      setOverheadSats([]);
      setOverheadSnapshots([]);
      setOverheadMeta(null);
      setOverheadError(null);
      setOverheadLoading(false);
      setSkyMode("all");
      return;
    }

    const controller = new AbortController();
    let active = true;

    const loadOverhead = () => {
      setOverheadLoading(true);
      setOverheadError(null);
      fetch(
        `/api/overhead?lat=${encodeURIComponent(observer.lat)}&lon=${encodeURIComponent(observer.lon)}`,
        { signal: controller.signal },
      )
        .then(async (res) => {
          const body = (await res.json()) as OverheadPayload & { error?: string };
          if (!res.ok) {
            throw new Error(body.error || "Could not load overhead satellites.");
          }
          return body;
        })
        .then((payload) => {
          if (!active) return;
          setOverheadSats(payload.sats);
          setOverheadMeta({
            totalCatalogCount: payload.totalCatalogCount,
            fetchedUtc: payload.fetchedUtc,
            sourceLabel: payload.sourceLabel,
            sourceUrl: payload.sourceUrl,
          });
          setCatalogTotalCount(payload.totalCatalogCount);
          setOverheadLoading(false);
        })
        .catch((err) => {
          if (!active || (err instanceof Error && err.name === "AbortError")) {
            return;
          }
          setOverheadLoading(false);
          setOverheadError(
            err instanceof Error
              ? err.message
              : "Could not load overhead Starlink satellites.",
          );
        });
    };

    loadOverhead();
    const timer = window.setInterval(loadOverhead, 5 * 60_000);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [observer]);

  // Escape restores an expanded drawer, then closes it, then clears sat selection
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (activePanel != null) {
        if (drawerExpanded) {
          setDrawerExpanded(false);
        } else {
          setActivePanel(null);
        }
      } else if (selectedId != null) {
        setSelectedId(null);
        setSelectedCustomMeta(null);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activePanel, drawerExpanded, selectedId]);

  useEffect(() => {
    if (activePanel == null) {
      sheetDragRef.current = null;
      setDrawerExpanded(false);
      setSheetDragging(false);
    }
  }, [activePanel]);

  useEffect(() => {
    if (drawerBodyRef.current) {
      drawerBodyRef.current.scrollTop = 0;
    }
    const nav = document.getElementById("cockpit-nav");
    const active = nav?.querySelector<HTMLElement>(".nav-pill.is-active");
    active?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activePanel]);

  const shellRows = useMemo(
    () =>
      census.shells
        .filter((row) => row.inOrbit > 0)
        .map((row) => {
          const liveAlt = liveShellAltitudes?.[row.id as ShellId];
          if (typeof liveAlt !== "number" || !Number.isFinite(liveAlt)) {
            return row;
          }
          const rounded = Math.round(liveAlt);
          return {
            ...row,
            altitude: `~${rounded} km`,
            altitudeKm: rounded,
          };
        }),
    [census.shells, liveShellAltitudes],
  );

  const shellCounts = useMemo(() => {
    const counts: Partial<Record<ShellId, number>> = {};
    for (const row of census.shells) {
      if ((SHELLS as readonly string[]).includes(row.id)) {
        counts[row.id as ShellId] = row.inOrbit;
      }
    }
    return counts;
  }, [census.shells]);

  // Resolve full SatelliteMeta for any selectedId (from custom selection, featured 12, overhead, or global sample)
  const selectedMeta = useMemo<SatelliteMeta | null>(() => {
    if (selectedId == null) return null;
    if (selectedCustomMeta && selectedCustomMeta.catalogId === selectedId) {
      return selectedCustomMeta;
    }
    const featured = groundTracks.tracks.find((t) => t.catalogId === selectedId);
    if (featured) return satelliteMetaFromOmm(featured.omm);

    const overheadMatch = overheadSats.find((t) => t[1] === selectedId);
    if (overheadMatch) return satelliteMetaFromOmm(expandCompactOmm(overheadMatch));

    const globalMatch = constellationSats.find((t) => t[1] === selectedId);
    if (globalMatch) return satelliteMetaFromOmm(expandCompactOmm(globalMatch));

    return null;
  }, [
    selectedId,
    selectedCustomMeta,
    groundTracks.tracks,
    overheadSats,
    constellationSats,
  ]);

  const persist = useCallback(
    (nextShells: Record<ShellId, boolean>, sat: number | null) => {
      patchQuery({
        shells: shellsParam(nextShells),
        sat: sat == null ? null : String(sat),
      });
    },
    [],
  );

  const updateObserver = useCallback(
    (next: ObserverLocation | null, options?: { fly?: boolean }) => {
      setObserver(next);
      setGeoError(null);
      writeStoredObserver(next);
      patchQuery({
        lat: next ? String(next.lat) : null,
        lon: next ? String(next.lon) : null,
      });
      if (next && options?.fly !== false) {
        setFlyToObserverSignal((n) => n + 1);
      }
    },
    [],
  );

  const useDeviceLocation = useCallback(() => {
    setGeoError(null);
    if (!navigator.geolocation) {
      setGeoError(
        "This browser cannot share device location. Enter latitude and longitude in My Sky instead.",
      );
      setActivePanel("mysky");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const next: ObserverLocation = {
          lat: Number(pos.coords.latitude.toFixed(4)),
          lon: Number(pos.coords.longitude.toFixed(4)),
          label: "My Location",
        };
        setLocating(false);
        updateObserver(next, { fly: true });
        setSkyMode("serving");
      },
      (err) => {
        setLocating(false);
        setGeoError(
          err.code === err.PERMISSION_DENIED
            ? "Location permission denied. Allow location access, or enter coordinates / choose a city preset below."
            : "Could not read device location. Enter coordinates or pick a city preset below.",
        );
        setActivePanel("mysky");
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
    );
  }, [updateObserver]);

  const toggleShell = useCallback(
    (shell: ShellId) => {
      setShells((prev) => {
        const next = { ...prev, [shell]: !prev[shell] };
        persist(next, selectedId);
        return next;
      });
    },
    [persist, selectedId],
  );

  const selectSatByMeta = useCallback(
    (meta: SatelliteMeta | null) => {
      const id = meta ? meta.catalogId : null;
      setSelectedId(id);
      setSelectedCustomMeta(meta);
      if (meta && !shells[meta.shell]) {
        const next = { ...shells, [meta.shell]: true };
        setShells(next);
        persist(next, id);
      } else {
        persist(shells, id);
      }
    },
    [persist, shells],
  );

  const selectSatById = useCallback(
    (id: number | null) => {
      if (id == null) {
        selectSatByMeta(null);
        return;
      }
      const track = groundTracks.tracks.find((t) => t.catalogId === id);
      if (track) {
        selectSatByMeta(satelliteMetaFromOmm(track.omm));
        return;
      }
      setSelectedId(id);
      persist(shells, id);
    },
    [groundTracks.tracks, selectSatByMeta, persist, shells],
  );

  const isolateShellOnGlobe = useCallback(
    (shell: ShellId) => {
      const next = Object.fromEntries(
        SHELLS.map((id) => [id, id === shell]),
      ) as Record<ShellId, boolean>;
      setShells(next);
      persist(next, null);
      setSelectedId(null);
      setSelectedCustomMeta(null);
      setActivePanel(null);
    },
    [persist],
  );

  const focusSatIn3D = useCallback(
    (meta: SatelliteMeta) => {
      selectSatByMeta(meta);
      setActivePanel(null);
    },
    [selectSatByMeta],
  );

  const trackIn3D = useCallback(
    (id: number) => {
      const track = groundTracks.tracks.find((t) => t.catalogId === id);
      if (track) {
        focusSatIn3D(satelliteMetaFromOmm(track.omm));
      } else {
        selectSatById(id);
        setActivePanel(null);
      }
    },
    [groundTracks.tracks, focusSatIn3D, selectSatById],
  );

  const handleGlobeTick = useCallback(
    (_live: Record<number, SatelliteTelemetry>, nextSimDate: Date) => {
      setSimDate(nextSimDate);
    },
    [],
  );

  const handleOverheadTick = useCallback(
    (snapshots: OverheadSatelliteSnapshot[], nextSunEl: number | null) => {
      setOverheadSnapshots(snapshots);
      setSunElevationDeg(nextSunEl);
    },
    [],
  );

  const togglePanel = useCallback((panel: DrawerPanelId) => {
    setActivePanel((current) => (current === panel ? null : panel));
  }, []);

  const clearSheetDragStyles = useCallback(() => {
    const el = drawerRef.current;
    if (!el) return;
    el.style.height = "";
    el.style.maxHeight = "";
  }, []);

  const onSheetPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (sheetDragRef.current) return;
    if (!window.matchMedia(SHEET_MQ).matches) return;
    if ((event.target as Element | null)?.closest("button")) return;
    const el = drawerRef.current;
    if (!el) return;
    const { maxH, midH } = sheetHeights(el);
    sheetDragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startH: el.getBoundingClientRect().height,
      lastY: event.clientY,
      lastT: performance.now(),
      velocity: 0,
      moved: false,
      maxH,
      midH,
    };
    el.style.transition = "none";
    setSheetDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }, []);

  const onSheetPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const drag = sheetDragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const now = performance.now();
    const dt = now - drag.lastT;
    if (dt > 0) {
      drag.velocity = (event.clientY - drag.lastY) / dt;
    }
    drag.lastY = event.clientY;
    drag.lastT = now;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(dy) < 6) return;
    if (!drag.moved) {
      drag.moved = true;
      setSheetDragging(true);
    }
    const el = drawerRef.current;
    if (!el) return;
    const minH = Math.min(120, drag.midH * 0.45);
    const nextH = clamp(drag.startH - dy, minH, drag.maxH);
    el.style.height = `${nextH}px`;
    el.style.maxHeight = "none";
  }, []);

  const onSheetLostPointerCapture = useCallback((
    event: PointerEvent<HTMLDivElement>,
  ) => {
    const drag = sheetDragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    sheetDragRef.current = null;
    const el = drawerRef.current;
    if (el) el.style.transition = "";
    setSheetDragging(false);
    if (!drag.moved) return;
    const minH = Math.min(120, drag.midH * 0.45);
    const currentH = clamp(
      drag.startH - (drag.lastY - drag.startY),
      minH,
      drag.maxH,
    );
    const snap = settleSheet(
      currentH,
      agedVelocity(drag.velocity, drag.lastT, performance.now()),
      drawerExpandedRef.current,
      drag.maxH,
      drag.midH,
    );
    if (snap === "close") {
      setActivePanel(null);
    } else {
      setDrawerExpanded(snap === "expanded");
    }
  }, []);

  useEffect(() => {
    if (sheetDragging) return;
    clearSheetDragStyles();
  }, [sheetDragging, drawerExpanded, activePanel, clearSheetDragStyles]);

  const servingCount = useMemo(
    () => overheadSnapshots.filter((s) => s.look.canServe).length,
    [overheadSnapshots],
  );

  const workingPct =
    census.totalInOrbit > 0
      ? ((census.totalWorking / census.totalInOrbit) * 100).toFixed(1)
      : "0.0";

  const activeNavMeta = NAV_PANELS.find((p) => p.id === activePanel);

  return (
    <div className="cockpit-shell" id="main">
      {/* Full-Viewport 3D Earth & Constellation Observatory */}
      <main className="cockpit-stage" aria-label="Interactive 3D Starlink Globe">
        <OrbitalGlobe
          tracks={groundTracks.tracks}
          shellCounts={shellCounts}
          shellAltitudes={liveShellAltitudes}
          shells={shells}
          constellationSats={constellationSats}
          overheadSats={overheadSats}
          selectedId={selectedId}
          selectedMeta={selectedMeta}
          onSelect={selectSatByMeta}
          onToggleShell={toggleShell}
          paused={paused}
          onTogglePause={() => setPaused((v) => !v)}
          drawerOpen={activePanel !== null}
          observer={observer}
          skyMode={skyMode}
          onSkyModeChange={setSkyMode}
          showServiceBeams={showServiceBeams}
          showServiceCone={showServiceCone}
          flyToObserverSignal={flyToObserverSignal}
          locating={locating}
          onLocateMe={useDeviceLocation}
          onOpenMySky={() => setActivePanel("mysky")}
          liveRef={liveRef}
          onTick={handleGlobeTick}
          onOverheadTick={handleOverheadTick}
          topRightExtra={
            <>
              <InstallAppButton />
              <ThemeSwitcher />
            </>
          }
        />
      </main>

      {/* Top-Left Floating Mission HUD */}
      <header
        className={
          hudExpanded ? "cockpit-masthead" : "cockpit-masthead is-compact"
        }
      >
        <div className="masthead-top-row">
          <div className="masthead-brand">
            <span className="status-chip-dot" aria-hidden="true" />
            <h1>
              <Brand /> Stats
            </h1>
          </div>
          <button
            type="button"
            className="hud-collapse-btn"
            aria-expanded={hudExpanded}
            aria-label={
              hudExpanded ? "Collapse summary HUD" : "Expand summary HUD"
            }
            {...pressProps(() => setHudExpanded((v) => !v))}
          >
            {hudExpanded ? "–" : "+"}
          </button>
        </div>

        <div className="masthead-count-row">
          <button
            type="button"
            className="masthead-odometer-btn"
            aria-label="Open fleet and shell breakdown"
            {...pressProps(() => togglePanel("fleet"))}
          >
            <span className="hero-figure">
              <Odometer value={census.totalInOrbit} />
            </span>
            <span className="masthead-unit">in orbit</span>
          </button>
          <span className="status-chip is-muted">{workingPct}% working</span>
        </div>

        {hudExpanded ? (
          <>
            <p className="masthead-sub">
              <strong>{formatCount(census.totalWorking)}</strong> working ·
              compiled {compiled}
            </p>
            <div className="tick-ruler" aria-hidden="true">
              {shareTicks.flatMap((group, gi) => {
                const offset = shareTicks
                  .slice(0, gi)
                  .reduce((n, g) => n + g.n, 0);
                return Array.from({ length: group.n }, (_, i) => (
                  <span
                    key={`${group.id}-${i}`}
                    className={`tick tick-${group.id}`}
                    style={{
                      animationDelay: `${120 + (offset + i) * 16}ms`,
                    }}
                  />
                ));
              })}
            </div>
            <p className="tick-legend">
              <span>
                <i className="tick tick-v1" aria-hidden="true" /> V1
              </span>
              <span>
                <i className="tick tick-v2" aria-hidden="true" /> V2 Mini
              </span>
              <span>
                <i className="tick tick-v3" aria-hidden="true" /> V3
              </span>
              <span className="legend-hint">· Click any sat to inspect</span>
            </p>

            {observer ? (
              <button
                type="button"
                className="masthead-observer-pill"
                aria-label="Open My Sky overhead and serving satellites panel"
                {...pressProps(() => setActivePanel("mysky"))}
              >
                <span className="observer-pin-dot" aria-hidden="true" />
                <span className="masthead-observer-coords">
                  {observer.label
                    ? observer.label
                    : `${formatLat(observer.lat)} ${formatLon(observer.lon)}`}
                </span>
                <span className="masthead-observer-serve">
                  {overheadLoading && servingCount === 0
                    ? "Scanning…"
                    : `${servingCount} serving`}
                </span>
              </button>
            ) : null}

            <p className="masthead-method">
              {constellationLive && catalogTotalCount
                ? `Live CelesTrak SGP4 positions (${formatCount(constellationSats.length)} sampled from ${formatCount(catalogTotalCount)} catalogued craft). Click any satellite for orbital telemetry.`
                : "12 featured CelesTrak SGP4 craft active; background fleet uses an illustrative shell lattice until the live catalog loads."}
            </p>
          </>
        ) : null}
      </header>

      {/* Floating Module Navigation Dock */}
      <nav id="cockpit-nav" className="cockpit-nav" aria-label="Dashboard Panels">
        <button
          type="button"
          className={activePanel === null ? "nav-pill is-active" : "nav-pill"}
          aria-pressed={activePanel === null}
          {...pressProps(() => setActivePanel(null))}
        >
          3D Globe
        </button>
        {NAV_PANELS.map((item) => {
          const isOpen = activePanel === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={isOpen ? "nav-pill is-active" : "nav-pill"}
              aria-expanded={isOpen}
              aria-controls="cockpit-drawer"
              {...pressProps(() => togglePanel(item.id))}
            >
              {item.label}
              {item.id === "mysky" && observer && servingCount > 0 ? (
                <span className="nav-pill-badge">{servingCount}</span>
              ) : null}
              {item.id === "starmind" ? (
                <span className="nav-pill-badge is-soon">Soon</span>
              ) : null}
            </button>
          );
        })}
      </nav>

      {/* Subtle Floating Footer Attribution */}
      <footer className="cockpit-attrib">
        <span>
          Created by{" "}
          <a
            href="https://x.com/benbrackenbury"
            target="_blank"
            rel="noreferrer"
            aria-label="Ben Brackenbury (opens in a new tab)"
          >
            Ben Brackenbury
          </a>
        </span>
      </footer>

      {/* Slide-in Glass Command Drawer */}
      {activePanel ? (
        <aside
          id="cockpit-drawer"
          ref={drawerRef}
          className={[
            "cockpit-drawer",
            drawerExpanded ? "is-expanded" : "",
            sheetDragging ? "is-dragging" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          aria-label={activeNavMeta?.label ?? "Telemetry Panel"}
        >
          <div
            className="drawer-header"
            onPointerDown={onSheetPointerDown}
            onPointerMove={onSheetPointerMove}
            onLostPointerCapture={onSheetLostPointerCapture}
          >
            <span className="drawer-grabber" aria-hidden="true" />
            <div className="drawer-title-group">
              <p className="kicker">Orbital Telemetry</p>
              <h2 className="drawer-title">{activeNavMeta?.label}</h2>
            </div>
            <div className="drawer-header-actions">
              <button
                type="button"
                className="drawer-close-btn"
                aria-pressed={drawerExpanded}
                aria-label={
                  drawerExpanded
                    ? "Restore panel size"
                    : "Expand panel to full screen"
                }
                {...pressProps(() => setDrawerExpanded((open) => !open))}
              >
                {drawerExpanded ? <RestoreIcon /> : <ExpandIcon />}
              </button>
              <button
                type="button"
                className="drawer-close-btn"
                aria-label="Close panel and return to full globe"
                {...pressProps(() => setActivePanel(null))}
              >
                ×
              </button>
            </div>
          </div>

          <div className="drawer-body" ref={drawerBodyRef}>
            {activePanel === "mysky" ? (
              <MySkyPanel
                observer={observer}
                onObserverChange={(next) => updateObserver(next)}
                onFlyToObserver={() => setFlyToObserverSignal((n) => n + 1)}
                skyMode={skyMode}
                onSkyModeChange={(nextMode) => {
                  setSkyMode(nextMode);
                  if (observer && nextMode !== "all") {
                    setFlyToObserverSignal((n) => n + 1);
                  }
                }}
                showServiceBeams={showServiceBeams}
                onToggleServiceBeams={() => setShowServiceBeams((v) => !v)}
                showServiceCone={showServiceCone}
                onToggleServiceCone={() => setShowServiceCone((v) => !v)}
                overheadLoading={overheadLoading}
                overheadError={overheadError}
                overheadMeta={overheadMeta}
                overheadSats={overheadSnapshots}
                sunElevationDeg={sunElevationDeg}
                selectedId={selectedId}
                onSelectSat={selectSatByMeta}
                onFocusSatIn3D={focusSatIn3D}
                locating={locating}
                geoError={geoError}
                onUseDeviceLocation={useDeviceLocation}
              />
            ) : null}

            {activePanel === "fleet" ? (
              <div className="drawer-stack">
                <section id="version" className="drawer-section">
                  <h3>By Version</h3>
                  <p className="sub">
                    Constellation hardware split across generations, with
                    operational working share.
                  </p>
                  <ul className="version-cards" role="list">
                    {census.versions.map((row) => {
                      const share =
                        census.totalInOrbit > 0
                          ? (row.inOrbit / census.totalInOrbit) * 100
                          : 0;
                      const health =
                        row.inOrbit > 0 ? (row.working / row.inOrbit) * 100 : 0;
                      return (
                        <li key={row.name} className="version-card">
                          <div className="version-card-top">
                            <div className="version-card-heading">
                              <span
                                className={`version-pip tick-${row.id}`}
                                aria-hidden="true"
                              />
                              <span className="version-card-name">
                                {row.name}
                              </span>
                              <span className="version-share-pill">
                                {share.toFixed(1)}%
                              </span>
                            </div>
                            <div className="version-card-nums">
                              <strong>{formatCount(row.inOrbit)}</strong>{" "}
                              <span>in orbit</span>
                            </div>
                          </div>
                          <div className="version-bar-track" aria-hidden="true">
                            <span
                              className={`version-bar-fill tick-${row.id}`}
                              style={{ width: `${Math.max(1.5, share)}%` }}
                            />
                          </div>
                          <div className="version-card-foot">
                            {formatCount(row.working)} working (
                            {health.toFixed(1)}%)
                          </div>
                          {row.note ? (
                            <p className="version-card-note">{row.note}</p>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                  <SourceLine {...census.source} />
                  {census.extraSources.map((source) => (
                    <SourceLine key={source.url} {...source} />
                  ))}
                </section>

                <section id="shells" className="drawer-section">
                  <h3>Inclination Shells</h3>
                  <p className="sub">{census.shellIntro}</p>
                  <ShellVisualizer
                    rows={shellRows}
                    shells={shells}
                    onToggleShell={toggleShell}
                    onFocusShellOnGlobe={isolateShellOnGlobe}
                  />
                  <SourceLine {...census.shellSource} />
                </section>
              </div>
            ) : null}

            {activePanel === "tracks" ? (
              <div className="drawer-stack">
                <section id="tracks" className="drawer-section">
                  <h3>Live 2D Projection &amp; SGP4 Telemetry</h3>
                  <p className="sub">{groundTracks.subsetNote}</p>
                  {groundTracks.tracks.length > 0 ? (
                    <GroundTrackPanel
                      data={groundTracks}
                      shells={shells}
                      selectedId={selectedId}
                      paused={paused}
                      onToggleShell={toggleShell}
                      onSelectSat={selectSatById}
                      onTogglePause={() => setPaused((v) => !v)}
                      onTrackIn3D={trackIn3D}
                      liveRef={liveRef}
                      simDate={simDate}
                      observer={observer}
                    />
                  ) : (
                    <p className="note">
                      Unavailable: SGP4 did not return positions for the stored
                      GP sets.
                    </p>
                  )}
                  <SourceLine
                    label={groundTracks.sourceLabel}
                    url={groundTracks.sourceUrl}
                    publishedIso={groundTracks.fetchedUtc}
                    publishedNote="Fetched"
                  />
                </section>
              </div>
            ) : null}

            {activePanel === "trains" ? (
              <div className="drawer-stack">
                <section id="trains" className="drawer-section">
                  <h3>Visible Satellite Trains</h3>
                  <p className="sub">
                    Times when a recent launch is still a string of lights: dark
                    sky, satellites in sunlight, at least 20° up, three or more
                    in the same pass. Your coordinates also sync with My Sky and
                    the 3D globe beacon.
                  </p>
                  <TrainSightingsPanel
                    initialLat={initialLat}
                    initialLon={initialLon}
                    observer={observer}
                    onObserverChange={(next) =>
                      updateObserver(next, { fly: false })
                    }
                  />
                </section>
              </div>
            ) : null}

            {activePanel === "launches" ? (
              <div className="drawer-stack">
                <section id="launches" className="drawer-section">
                  <LaunchGroup
                    title="Upcoming"
                    rows={launchList.upcoming}
                    done={false}
                    empty="No upcoming Starlink launches in this list. Check the source for a new NET date."
                  />
                  <SourceLine {...launchList.upcomingSource} />
                </section>
                <section className="drawer-section">
                  <LaunchGroup
                    title="Recent"
                    rows={launchList.recent}
                    done
                    empty="No recent Starlink launches in this list. Check the source for new missions."
                  />
                  <SourceLine {...launchList.source} />
                </section>
              </div>
            ) : null}

            {activePanel === "business" ? (
              <div className="drawer-stack">
                <section id="finance" className="drawer-section">
                  <h3>Revenue, Profit, and Customers</h3>
                  <p className="sub">
                    Drag the year through prospectus history and a naive
                    projection to 2030. After late 2027 the revenue line includes
                    a Starmind estimate.
                  </p>
                  <OutlookPanel />
                  <p className="note">{finance.caveat}</p>
                  <SourceLine {...finance.source} />
                  <SourceLine {...finance.sourceFiling} />
                  <SourceLine {...starmind.sourceFlight} />
                  <SourceLine {...starmind.sourceValue} />
                </section>

                <section id="coverage" className="drawer-section">
                  <h3>Where It Operates</h3>
                  <div className="figure figure-phrase">{coverage.official}</div>
                  <p className="sub">
                    <span translate="no">Starlink’s</span> own availability map
                    wording.
                  </p>
                  <p className="note">
                    Prospectus reporting: {coverage.prospectus}. A country-level
                    list from SpaceX is not published as a static table; check
                    the map for current service areas.
                  </p>
                  <SourceLine {...coverage.sourceOfficial} />
                  <SourceLine {...coverage.sourceProspectus} />
                </section>

                <section id="d2c" className="drawer-section">
                  <h3>Direct to Cell</h3>
                  <div className="figure figure-phrase">
                    {directToCell.headline}
                  </div>
                  <p className="sub">{directToCell.note}</p>
                  <ul className="task-list version-list" role="list">
                    {directToCell.partners.map((row) => (
                      <li key={row.name} className="task-row">
                        <span
                          className={
                            row.status.startsWith("Live")
                              ? "task-mark is-live-partner"
                              : "task-mark is-dot"
                          }
                          aria-hidden="true"
                        />
                        <div className="task-copy">
                          <p className="task-title">{row.name}</p>
                          <p className="task-meta">{row.market}</p>
                        </div>
                        <div className="task-side">
                          <span
                            className={
                              row.status.startsWith("Live")
                                ? "partner-badge is-live"
                                : "partner-badge"
                            }
                          >
                            {row.status}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <SourceLine {...directToCell.source} />
                </section>
              </div>
            ) : null}

            {activePanel === "starmind" ? (
              <div className="drawer-stack">
                <section id="starmind" className="drawer-section">
                  <h3>In orbit</h3>
                  <div className="figure">
                    {formatCount(starmind.inOrbit)}
                    <span className="status-chip">Coming soon</span>
                  </div>
                  <p className="sub">
                    SpaceX orbital data centers. Each AI1 satellite would run
                    compute in sun-synchronous orbit, then send results to Earth
                    through <Brand /> lasers. None have launched.
                  </p>
                  <p className="note">
                    The Business panel&apos;s dashed revenue line adds a naive
                    Starmind estimate after late 2027. Drag the year there to
                    see it.
                  </p>
                </section>

                <section id="ai1" className="drawer-section">
                  <h3>{starmind.vehicle.name}</h3>
                  <p className="sub">{starmind.vehicle.note}</p>
                  <dl className="telemetry-grid">
                    {starmind.vehicle.specs.map((row) => (
                      <div key={row.label}>
                        <dt>{row.label}</dt>
                        <dd>{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                  <SourceLine {...starmind.source} />
                  <SourceLine {...starmind.sourceNvidia} />
                </section>

                <section id="starmind-shells" className="drawer-section">
                  <h3>Planned shells</h3>
                  <div className="figure">
                    {formatCount(starmind.authorized)}
                    <span className="masthead-unit">FCC grant</span>
                  </div>
                  <p className="sub">
                    Authorised fleet of one million, in 50 km shells from 500 to
                    1,002 km. Optical links carry the traffic. Ka-band is backup
                    TT&amp;C only.
                  </p>
                  <ul className="task-list" role="list">
                    {starmind.shells.map((row) => (
                      <li
                        key={`${row.inclination}-${row.altitude}`}
                        className="task-row is-upcoming"
                      >
                        <span className="task-mark" aria-hidden="true" />
                        <div className="task-copy">
                          <p className="task-title">{row.inclination}</p>
                          <p className="task-meta">{row.kind}</p>
                        </div>
                        <div className="task-side">
                          <span className="task-payload">{row.altitude}</span>
                          <span className="task-status">Planned</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <SourceLine {...starmind.sourceFcc} />
                </section>

                <section id="starmind-when" className="drawer-section">
                  <h3>When</h3>
                  <p className="sub">{starmind.production}</p>
                  <ul className="task-list" role="list">
                    {starmind.milestones.map((row) => (
                      <li key={row.when} className="task-row is-upcoming">
                        <span className="task-mark" aria-hidden="true" />
                        <div className="task-copy">
                          <p className="task-title">{row.when}</p>
                          <p className="task-meta">{row.what}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <SourceLine {...starmind.source} />
                  <SourceLine {...starmind.sourceFlight} />
                  <SourceLine {...starmind.sourceFcc} />
                </section>
              </div>
            ) : null}
          </div>
        </aside>
      ) : null}
    </div>
  );
}
