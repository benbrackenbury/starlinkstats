"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GroundTrackPanel } from "@/components/GroundTrackPanel";
import { Odometer } from "@/components/Odometer";
import { OrbitalGlobe } from "@/components/OrbitalGlobe";
import { OutlookPanel } from "@/components/OutlookPanel";
import { ShellVisualizer } from "@/components/ShellVisualizer";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";
import { TrainSightingsPanel } from "@/components/TrainSightingsPanel";
import { coverage, directToCell, finance, type Source } from "@/data/stats";
import { formatCount, formatLaunchWhen, formatUtcDay } from "@/lib/format";
import {
  SHELLS,
  type GroundTrackSet,
  type ShellId,
} from "@/lib/groundTracks";
import type { Census, LaunchLists } from "@/lib/live-stats";
import type { SatelliteTelemetry } from "@/lib/orbital3d";
import { pressProps } from "@/lib/press";
import { patchQuery } from "@/lib/query";

type DrawerPanelId = "fleet" | "tracks" | "trains" | "launches" | "business";

const NAV_PANELS: { id: DrawerPanelId; label: string; badge?: string }[] = [
  { id: "fleet", label: "Fleet & Shells" },
  { id: "tracks", label: "Ground Tracks" },
  { id: "trains", label: "Visible Trains" },
  { id: "launches", label: "Launches" },
  { id: "business", label: "Business & Coverage" },
];

const HASH_TO_PANEL: Record<string, DrawerPanelId> = {
  version: "fleet",
  shells: "fleet",
  tracks: "tracks",
  trains: "trains",
  launches: "launches",
  finance: "business",
  customers: "business",
  coverage: "business",
  d2c: "business",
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
  const [paused, setPaused] = useState(false);
  const [activePanel, setActivePanel] = useState<DrawerPanelId | null>(null);
  const [hudExpanded, setHudExpanded] = useState(true);
  const [observer, setObserver] = useState<{ lat: number; lon: number } | null>(null);
  const [simDate, setSimDate] = useState<Date>(() => new Date());
  const liveRef = useRef<Record<number, SatelliteTelemetry>>({});
  const drawerBodyRef = useRef<HTMLDivElement>(null);

  // Sync URL query params & deep-link hashes on mount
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
    const hash = window.location.hash.replace(/^#/, "");
    if (hash && HASH_TO_PANEL[hash]) {
      setActivePanel(HASH_TO_PANEL[hash]);
    }
  }, []);

  // Escape closes active drawer first, then clears satellite selection
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (activePanel != null) {
        setActivePanel(null);
      } else if (selectedId != null) {
        setSelectedId(null);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activePanel, selectedId]);

  // Reset drawer scroll position when switching tabs
  useEffect(() => {
    if (drawerBodyRef.current) {
      drawerBodyRef.current.scrollTop = 0;
    }
  }, [activePanel]);

  const shellRows = useMemo(
    () => census.shells.filter((row) => row.inOrbit > 0),
    [census.shells],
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

  const persist = useCallback(
    (nextShells: Record<ShellId, boolean>, sat: number | null) => {
      patchQuery({
        shells: shellsParam(nextShells),
        sat: sat == null ? null : String(sat),
      });
    },
    [],
  );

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

  const selectSat = useCallback(
    (id: number | null) => {
      setSelectedId(id);
      persist(shells, id);
    },
    [persist, shells],
  );

  const isolateShellOnGlobe = useCallback(
    (shell: ShellId) => {
      const next = Object.fromEntries(
        SHELLS.map((id) => [id, id === shell]),
      ) as Record<ShellId, boolean>;
      setShells(next);
      persist(next, null);
      setSelectedId(null);
      setActivePanel(null);
    },
    [persist],
  );

  const trackIn3D = useCallback(
    (id: number) => {
      const track = groundTracks.tracks.find((t) => t.catalogId === id);
      if (track && !shells[track.shell]) {
        const next = { ...shells, [track.shell]: true };
        setShells(next);
        persist(next, id);
      } else {
        persist(shells, id);
      }
      setSelectedId(id);
      setActivePanel(null);
    },
    [groundTracks.tracks, shells, persist],
  );

  const handleGlobeTick = useCallback(
    (_live: Record<number, SatelliteTelemetry>, nextSimDate: Date) => {
      setSimDate(nextSimDate);
    },
    [],
  );

  const togglePanel = useCallback((panel: DrawerPanelId) => {
    setActivePanel((current) => (current === panel ? null : panel));
  }, []);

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
          shells={shells}
          selectedId={selectedId}
          onSelect={selectSat}
          onToggleShell={toggleShell}
          paused={paused}
          onTogglePause={() => setPaused((v) => !v)}
          drawerOpen={activePanel !== null}
          observer={observer}
          liveRef={liveRef}
          onTick={handleGlobeTick}
          topRightExtra={<ThemeSwitcher />}
        />
      </main>

      {/* Top-Left Floating Mission HUD */}
      <header className={hudExpanded ? "cockpit-masthead" : "cockpit-masthead is-compact"}>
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
            aria-label={hudExpanded ? "Collapse summary HUD" : "Expand summary HUD"}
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
              <strong>{formatCount(census.totalWorking)}</strong> working · compiled{" "}
              {compiled}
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
              <span className="legend-hint">· Click craft to inspect</span>
            </p>
            <p className="masthead-method">
              Ambient swarm shows McDowell’s 4-shell proportions; highlighted rings
              &amp; 12 craft are live CelesTrak SGP4 propagations.
            </p>
          </>
        ) : null}
      </header>

      {/* Floating Module Navigation Dock (Bottom-Left on desktop, Top/Bottom on mobile) */}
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
          className="cockpit-drawer"
          aria-label={activeNavMeta?.label ?? "Telemetry Panel"}
        >
          <div className="drawer-header">
            <div className="drawer-title-group">
              <p className="kicker">Orbital Telemetry</p>
              <h2 className="drawer-title">{activeNavMeta?.label}</h2>
            </div>
            <button
              type="button"
              className="drawer-close-btn"
              aria-label="Close panel and return to full globe"
              {...pressProps(() => setActivePanel(null))}
            >
              ×
            </button>
          </div>

          <div className="drawer-body" ref={drawerBodyRef}>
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
                              <span className="version-card-name">{row.name}</span>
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
                            {formatCount(row.working)} working ({health.toFixed(1)}
                            %)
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
                      onSelectSat={selectSat}
                      onTogglePause={() => setPaused((v) => !v)}
                      onTrackIn3D={trackIn3D}
                      liveRef={liveRef}
                      simDate={simDate}
                      observer={observer}
                    />
                  ) : (
                    <p className="note">
                      Unavailable: SGP4 did not return positions for the stored GP
                      sets.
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
                    sky, satellites in sunlight, at least 20° up, three or more in
                    the same pass. Your coordinates also place a rose beacon on the
                    3D globe.
                  </p>
                  <TrainSightingsPanel
                    initialLat={initialLat}
                    initialLon={initialLon}
                    onObserverChange={setObserver}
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
                    Drag the year to move through prospectus history and a naive
                    projection to 2030.
                  </p>
                  <OutlookPanel />
                  <p className="note">{finance.caveat}</p>
                  <SourceLine {...finance.source} />
                  <SourceLine {...finance.sourceFiling} />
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
                    list from SpaceX is not published as a static table; check the
                    map for current service areas.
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
          </div>
        </aside>
      ) : null}
    </div>
  );
}
