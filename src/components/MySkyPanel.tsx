"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatCount, formatUtcStamp } from "@/lib/format";
import { formatLat, formatLon } from "@/lib/groundTracks";
import {
  QUICK_LOCATIONS,
  skyConditionFromSunEl,
  type ObserverLocation,
  type OverheadSatelliteSnapshot,
  type SatelliteMeta,
  type SkyFilterMode,
} from "@/lib/observer";
import { pressProps } from "@/lib/press";

type ListFilter = "serving" | "visible" | "all";

function polarXY(azDeg: number, elDeg: number, cx = 110, cy = 110, radius = 92) {
  const clampedEl = Math.max(0, Math.min(90, elDeg));
  const r = radius * (1 - clampedEl / 90);
  const rad = ((azDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function LiveSkyDome({
  sats,
  selectedId,
  skyMode,
  isDarkSky,
  onSelectSat,
}: {
  sats: OverheadSatelliteSnapshot[];
  selectedId: number | null;
  skyMode: SkyFilterMode;
  isDarkSky: boolean;
  onSelectSat: (meta: SatelliteMeta) => void;
}) {
  const cx = 110;
  const cy = 110;
  const maxR = 92;
  const r10 = maxR * (1 - 10 / 90);
  const r25 = maxR * (1 - 25 / 90);
  const r60 = maxR * (1 - 60 / 90);

  const visibleSats = useMemo(
    () => sats.filter((s) => s.look.aboveHorizon),
    [sats],
  );

  return (
    <figure className="sky-dome-figure">
      <svg
        className="sky-dome-svg"
        viewBox="0 0 220 220"
        role="img"
        aria-label={`Live all-sky radar showing ${visibleSats.length} Starlink satellites above the horizon. Inner emerald ring marks the 25 degree serving cone.`}
      >
        {/* Sky background disc */}
        <circle cx={cx} cy={cy} r={maxR} className="sky-dome-bg" />
        {/* 25° Starlink Serving Cone fill */}
        <circle cx={cx} cy={cy} r={r25} className="sky-dome-serving-fill" />

        {/* Elevation rings: 0° horizon, 10° mask, 25° serving, 60° */}
        <circle cx={cx} cy={cy} r={maxR} className="sky-dome-ring is-horizon" />
        <circle cx={cx} cy={cy} r={r10} className="sky-dome-ring is-mask10" />
        <circle cx={cx} cy={cy} r={r25} className="sky-dome-ring is-serving" />
        <circle cx={cx} cy={cy} r={r60} className="sky-dome-ring is-inner" />

        {/* Crosshairs */}
        <line x1={cx} y1={cy - maxR} x2={cx} y2={cy + maxR} className="sky-dome-cross" />
        <line x1={cx - maxR} y1={cy} x2={cx + maxR} y2={cy} className="sky-dome-cross" />

        {/* Ring degree labels */}
        <text x={cx + 3} y={cy - r25 + 9} className="sky-dome-deg is-serving">
          25° serve
        </text>
        <text x={cx + 3} y={cy - r60 + 8} className="sky-dome-deg">
          60°
        </text>

        {/* Cardinals */}
        <text x={cx} y={12} textAnchor="middle" className="sky-dome-cardinal">
          N
        </text>
        <text x={cx} y={216} textAnchor="middle" className="sky-dome-cardinal">
          S
        </text>
        <text x={212} y={cy + 3} textAnchor="middle" className="sky-dome-cardinal">
          E
        </text>
        <text x={8} y={cy + 3} textAnchor="middle" className="sky-dome-cardinal">
          W
        </text>

        {/* Plotted live Starlink satellites */}
        {visibleSats.map((item) => {
          const { x, y } = polarXY(item.look.azimuthDeg, item.look.elevationDeg, cx, cy, maxR);
          const isSelected = selectedId === item.meta.catalogId;
          const isPrimary = item.serveRank === 1;
          const isServing = item.look.canServe;
          const isOptVis = isDarkSky
            ? item.look.opticallyVisible
            : item.look.sunlitAboveMask;

          const dimmed =
            (skyMode === "serving" && !isServing && !isSelected) ||
            (skyMode === "visible" && !item.look.aboveMask10 && !isSelected);

          const dotClass = isSelected
            ? "sky-dome-dot is-selected"
            : isPrimary
              ? "sky-dome-dot is-primary"
              : isServing
                ? "sky-dome-dot is-serving"
                : isOptVis
                  ? "sky-dome-dot is-sunlit"
                  : "sky-dome-dot is-overhead";

          return (
            <g
              key={item.meta.catalogId}
              className={dimmed ? "sky-dome-sat is-dim" : "sky-dome-sat"}
              transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`}
              role="button"
              tabIndex={0}
              aria-label={`${item.meta.name}, ${Math.round(item.look.elevationDeg)} degrees elevation ${item.look.compass}${isPrimary ? ", primary serving candidate" : isServing ? ", serving candidate" : ""}`}
              onClick={() => onSelectSat(item.meta)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectSat(item.meta);
                }
              }}
            >
              {isPrimary ? <circle r="6.5" className="sky-dome-primary-ring" /> : null}
              {isSelected ? <circle r="7.5" className="sky-dome-select-ring" /> : null}
              <circle
                r={isSelected ? 3.8 : isPrimary ? 3.4 : isServing ? 2.6 : 2.0}
                className={dotClass}
              />
            </g>
          );
        })}
      </svg>
      <figcaption className="sky-dome-legend">
        <span>
          <i className="sky-dot-key is-serving" aria-hidden="true" /> Serving cone (≥25°)
        </span>
        <span>
          <i className="sky-dot-key is-sunlit" aria-hidden="true" />{" "}
          {isDarkSky ? "Optically visible" : "Sunlit (≥10°)"}
        </span>
        <span>
          <i className="sky-dot-key is-overhead" aria-hidden="true" /> Above horizon
        </span>
      </figcaption>
    </figure>
  );
}

export function MySkyPanel({
  observer,
  onObserverChange,
  onFlyToObserver,
  skyMode,
  onSkyModeChange,
  showServiceBeams,
  onToggleServiceBeams,
  showServiceCone,
  onToggleServiceCone,
  overheadLoading,
  overheadError,
  overheadMeta,
  overheadSats,
  sunElevationDeg,
  selectedId,
  onSelectSat,
  onFocusSatIn3D,
  locating,
  geoError,
  onUseDeviceLocation,
}: {
  observer: ObserverLocation | null;
  onObserverChange: (next: ObserverLocation | null) => void;
  onFlyToObserver: () => void;
  skyMode: SkyFilterMode;
  onSkyModeChange: (mode: SkyFilterMode) => void;
  showServiceBeams: boolean;
  onToggleServiceBeams: () => void;
  showServiceCone: boolean;
  onToggleServiceCone: () => void;
  overheadLoading: boolean;
  overheadError: string | null;
  overheadMeta: {
    totalCatalogCount: number;
    fetchedUtc: string;
    sourceLabel: string;
    sourceUrl: string;
  } | null;
  overheadSats: OverheadSatelliteSnapshot[];
  sunElevationDeg: number | null;
  selectedId: number | null;
  onSelectSat: (meta: SatelliteMeta | null) => void;
  onFocusSatIn3D: (meta: SatelliteMeta) => void;
  locating: boolean;
  geoError: string | null;
  onUseDeviceLocation: () => void;
}) {
  const latId = useId();
  const lonId = useId();
  const latHintId = useId();
  const lonHintId = useId();
  const latErrId = useId();
  const lonErrId = useId();
  const searchId = useId();
  const beamsId = useId();
  const coneId = useId();
  const formHeadingId = useId();

  const latInputRef = useRef<HTMLInputElement>(null);
  const lonInputRef = useRef<HTMLInputElement>(null);

  const [latText, setLatText] = useState(observer ? String(observer.lat) : "");
  const [lonText, setLonText] = useState(observer ? String(observer.lon) : "");
  const [latTouched, setLatTouched] = useState(false);
  const [lonTouched, setLonTouched] = useState(false);
  const [showCoordForm, setShowCoordForm] = useState(!observer);
  const [listFilter, setListFilter] = useState<ListFilter>("serving");
  const [searchQuery, setSearchQuery] = useState("");
  const [showAllRows, setShowAllRows] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    if (observer) {
      setLatText(String(observer.lat));
      setLonText(String(observer.lon));
      setLatTouched(false);
      setLonTouched(false);
    }
  }, [observer]);

  // Keep list filter naturally synced when switching globe sky mode
  useEffect(() => {
    if (skyMode === "serving") setListFilter("serving");
    else if (skyMode === "visible") setListFilter("visible");
  }, [skyMode]);

  const latNum = Number(latText);
  const lonNum = Number(lonText);
  const latValid =
    latText.trim() !== "" &&
    Number.isFinite(latNum) &&
    latNum >= -90 &&
    latNum <= 90;
  const lonValid =
    lonText.trim() !== "" &&
    Number.isFinite(lonNum) &&
    lonNum >= -180 &&
    lonNum <= 180;

  const latShowError = latTouched && !latValid;
  const lonShowError = lonTouched && !lonValid;

  const skyCondition = useMemo(
    () => (sunElevationDeg != null ? skyConditionFromSunEl(sunElevationDeg) : null),
    [sunElevationDeg],
  );

  const stats = useMemo(() => {
    let serving = 0;
    let opticallyVisible = 0;
    let sunlitMask10 = 0;
    let aboveMask10 = 0;
    let aboveHorizon = 0;
    let primary: OverheadSatelliteSnapshot | null = null;

    for (const item of overheadSats) {
      if (item.look.aboveHorizon) aboveHorizon += 1;
      if (item.look.aboveMask10) aboveMask10 += 1;
      if (item.look.sunlitAboveMask) sunlitMask10 += 1;
      if (item.look.opticallyVisible) opticallyVisible += 1;
      if (item.look.canServe) {
        serving += 1;
        if (!primary || item.look.serveScore > primary.look.serveScore) {
          primary = item;
        }
      }
    }

    return {
      serving,
      opticallyVisible,
      sunlitMask10,
      aboveMask10,
      aboveHorizon,
      primary,
    };
  }, [overheadSats]);

  const filteredList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base = overheadSats.filter((item) => {
      if (listFilter === "serving") return item.look.canServe;
      if (listFilter === "visible") {
        return skyCondition?.isDarkEnough
          ? item.look.opticallyVisible
          : item.look.sunlitAboveMask;
      }
      return item.look.aboveMask10;
    });

    if (!q) return base;
    return base.filter(
      (item) =>
        item.meta.name.toLowerCase().includes(q) ||
        String(item.meta.catalogId).includes(q) ||
        item.meta.objectId.toLowerCase().includes(q) ||
        item.meta.shell.includes(q),
    );
  }, [overheadSats, listFilter, searchQuery, skyCondition]);

  const visibleRows = showAllRows ? filteredList : filteredList.slice(0, 30);

  function handleSubmitCoords(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLatTouched(true);
    setLonTouched(true);

    if (!latValid) {
      latInputRef.current?.focus();
      setAnnouncement("Latitude error: enter a number between -90 and 90.");
      return;
    }
    if (!lonValid) {
      lonInputRef.current?.focus();
      setAnnouncement("Longitude error: enter a number between -180 and 180.");
      return;
    }

    const next = {
      lat: Number(latNum.toFixed(4)),
      lon: Number(lonNum.toFixed(4)),
    };
    onObserverChange(next);
    setShowCoordForm(false);
    setAnnouncement(
      `Location set to ${formatLat(next.lat)}, ${formatLon(next.lon)}.`,
    );
  }

  function applyQuickLocation(preset: { label: string; lat: number; lon: number }) {
    onObserverChange({ lat: preset.lat, lon: preset.lon, label: preset.label });
    setShowCoordForm(false);
    setAnnouncement(`Location set to ${preset.label}.`);
  }

  return (
    <div className="drawer-stack">
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {/* Section 1: Current Location */}
      <section className="drawer-section">
        <h3 id={formHeadingId}>Current Location</h3>
        {observer ? (
          <div className="observer-banner">
            <div className="observer-banner-main">
              <span className="observer-pin-dot" aria-hidden="true" />
              <div>
                <p className="observer-coords">
                  {observer.label ? `${observer.label} · ` : ""}
                  {formatLat(observer.lat)} {formatLon(observer.lon)}
                </p>
                {skyCondition && sunElevationDeg != null ? (
                  <p className="observer-sky-note">
                    {skyCondition.label} (Sun {sunElevationDeg >= 0 ? "+" : ""}
                    {sunElevationDeg.toFixed(1)}°)
                  </p>
                ) : null}
              </div>
            </div>
            <div className="observer-banner-actions">
              <button
                type="button"
                className="mini-action-btn is-accent"
                {...pressProps(onFlyToObserver)}
              >
                Fly to Pin
              </button>
              <button
                type="button"
                className="mini-action-btn"
                aria-expanded={showCoordForm}
                {...pressProps(() => setShowCoordForm((v) => !v))}
              >
                {showCoordForm ? "Hide Form" : "Change"}
              </button>
              <button
                type="button"
                className="mini-action-btn"
                {...pressProps(() => {
                  onObserverChange(null);
                  setShowCoordForm(true);
                  setAnnouncement("Location cleared.");
                })}
              >
                Clear
              </button>
            </div>
          </div>
        ) : (
          <p className="sub">
            Share your location or pick a city to see live Starlink satellites
            visible above your sky and which ones could be serving your terminal
            right now.
          </p>
        )}

        {showCoordForm || !observer ? (
          <>
            <form
              className="sight-form mysky-form"
              aria-labelledby={formHeadingId}
              noValidate
              onSubmit={handleSubmitCoords}
            >
              <div className="sight-field">
                <label htmlFor={latId}>Latitude</label>
                <span id={latHintId} className="field-hint">
                  Decimal degrees (−90 to 90)
                </span>
                <input
                  ref={latInputRef}
                  id={latId}
                  type="number"
                  name="lat"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  step="0.0001"
                  min={-90}
                  max={90}
                  required
                  placeholder="51.5074"
                  value={latText}
                  aria-invalid={latShowError ? "true" : "false"}
                  aria-describedby={
                    latShowError ? `${latHintId} ${latErrId}` : latHintId
                  }
                  className={latShowError ? "user-invalid-fallback" : undefined}
                  onChange={(e) => setLatText(e.target.value)}
                  onBlur={() => {
                    if (latText.trim() !== "") setLatTouched(true);
                  }}
                />
                {latShowError ? (
                  <p id={latErrId} className="field-error">
                    <span role="img" aria-label="Error">
                      ⚠
                    </span>{" "}
                    Enter a latitude between −90 and 90.
                  </p>
                ) : null}
              </div>

              <div className="sight-field">
                <label htmlFor={lonId}>Longitude</label>
                <span id={lonHintId} className="field-hint">
                  Decimal degrees (−180 to 180)
                </span>
                <input
                  ref={lonInputRef}
                  id={lonId}
                  type="number"
                  name="lon"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  enterKeyHint="done"
                  step="0.0001"
                  min={-180}
                  max={180}
                  required
                  placeholder="-0.1278"
                  value={lonText}
                  aria-invalid={lonShowError ? "true" : "false"}
                  aria-describedby={
                    lonShowError ? `${lonHintId} ${lonErrId}` : lonHintId
                  }
                  className={lonShowError ? "user-invalid-fallback" : undefined}
                  onChange={(e) => setLonText(e.target.value)}
                  onBlur={() => {
                    if (lonText.trim() !== "") setLonTouched(true);
                  }}
                />
                {lonShowError ? (
                  <p id={lonErrId} className="field-error">
                    <span role="img" aria-label="Error">
                      ⚠
                    </span>{" "}
                    Enter a longitude between −180 and 180.
                  </p>
                ) : null}
              </div>

              <div className="sight-actions">
                <button
                  type="button"
                  disabled={locating}
                  {...pressProps(() => {
                    if (!locating) onUseDeviceLocation();
                  })}
                >
                  {locating ? "Locating…" : "Use My Location"}
                </button>
                <button type="submit">Set Coordinates</button>
              </div>
            </form>

            <div className="quick-cities" role="group" aria-label="Quick city presets">
              <span className="quick-cities-label">Presets:</span>
              {QUICK_LOCATIONS.map((city) => (
                <button
                  key={city.label}
                  type="button"
                  className="mini-action-btn"
                  {...pressProps(() => applyQuickLocation(city))}
                >
                  {city.label}
                </button>
              ))}
            </div>
          </>
        ) : null}

        {geoError ? (
          <p className="field-error" role="alert">
            <span role="img" aria-label="Error">
              ⚠
            </span>{" "}
            {geoError}
          </p>
        ) : null}
      </section>

      {observer ? (
        <>
          {/* Section 2: 3D Globe Filter & Visual Options */}
          <section className="drawer-section">
            <h3>3D Globe Sky Mode</h3>
            <fieldset className="sky-mode-fieldset">
              <legend className="visually-hidden">
                Choose which satellites to highlight on the 3D globe
              </legend>
              <div className="sky-mode-radios">
                {(
                  [
                    {
                      id: "all",
                      title: "Full Constellation",
                      desc: "All shells with overhead highlight",
                    },
                    {
                      id: "visible",
                      title: "Visible Overhead",
                      desc: "Highlight sats ≥10° above horizon",
                    },
                    {
                      id: "serving",
                      title: "Serving Me Now",
                      desc: "Isolate ≥25° service cone & RF links",
                    },
                  ] as const
                ).map((option) => (
                  <label
                    key={option.id}
                    className={
                      skyMode === option.id
                        ? "sky-mode-option is-active"
                        : "sky-mode-option"
                    }
                  >
                    <input
                      type="radio"
                      name="globe-sky-mode"
                      value={option.id}
                      checked={skyMode === option.id}
                      onChange={() => onSkyModeChange(option.id)}
                    />
                    <span className="sky-mode-copy">
                      <strong>{option.title}</strong>
                      <span>{option.desc}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="sky-toggle-row">
              <label htmlFor={beamsId} className="sky-checkbox-label">
                <input
                  id={beamsId}
                  type="checkbox"
                  checked={showServiceBeams}
                  onChange={onToggleServiceBeams}
                />
                <span>3D RF link beams to serving candidates</span>
              </label>
              <label htmlFor={coneId} className="sky-checkbox-label">
                <input
                  id={coneId}
                  type="checkbox"
                  checked={showServiceCone}
                  onChange={onToggleServiceCone}
                />
                <span>25° service cone &amp; 10° horizon rings</span>
              </label>
            </div>
          </section>

          {/* Section 3: Live Sky Status, Summary & Interactive Polar Dome */}
          <section className="drawer-section">
            <h3>Live Overhead Status</h3>

            {overheadLoading && overheadSats.length === 0 ? (
              <div className="mysky-loading">
                <progress aria-label="Computing overhead Starlink satellites" />
                <p className="note">
                  Scanning full CelesTrak Starlink catalog for satellites over your
                  location…
                </p>
              </div>
            ) : null}

            {overheadError ? (
              <p className="field-error" role="alert">
                <span role="img" aria-label="Error">
                  ⚠
                </span>{" "}
                {overheadError}
              </p>
            ) : null}

            {overheadSats.length > 0 ? (
              <>
                <div className="mysky-metrics">
                  <div className="mysky-metric-card is-serving">
                    <p className="kicker">Could Serve Now</p>
                    <div className="figure">{formatCount(stats.serving)}</div>
                    <p className="sub">
                      {stats.primary
                        ? `Best ${Math.round(stats.primary.look.elevationDeg)}° el · ${stats.primary.look.rfRoundTripMs.toFixed(1)} ms RF`
                        : "Inside ≥25° cone"}
                    </p>
                  </div>
                  <div className="mysky-metric-card is-visible">
                    <p className="kicker">
                      {skyCondition?.isDarkEnough ? "Visible Now" : "Sunlit ≥10°"}
                    </p>
                    <div className="figure">
                      {formatCount(
                        skyCondition?.isDarkEnough
                          ? stats.opticallyVisible
                          : stats.sunlitMask10,
                      )}
                    </div>
                    <p className="sub">
                      {skyCondition?.isDarkEnough
                        ? "Naked-eye sunlit"
                        : "Hidden by daylight"}
                    </p>
                  </div>
                  <div className="mysky-metric-card">
                    <p className="kicker">Above Horizon</p>
                    <div className="figure">{formatCount(stats.aboveHorizon)}</div>
                    <p className="sub">
                      {overheadMeta
                        ? `of ${formatCount(overheadMeta.totalCatalogCount)} tracked`
                        : "Live SGP4 scan"}
                    </p>
                  </div>
                </div>

                {skyCondition ? (
                  <p className="note">{skyCondition.detail}</p>
                ) : null}

                <LiveSkyDome
                  sats={overheadSats}
                  selectedId={selectedId}
                  skyMode={skyMode}
                  isDarkSky={Boolean(skyCondition?.isDarkEnough)}
                  onSelectSat={(meta) => onSelectSat(meta)}
                />

                {stats.primary ? (
                  <div className="primary-serve-callout">
                    <div className="primary-serve-head">
                      <span className="serve-badge is-primary">
                        Top Serving Candidate #1
                      </span>
                      <span className="mono-cell">
                        {Math.round(stats.primary.look.elevationDeg)}°{" "}
                        {stats.primary.look.compass} ·{" "}
                        {Math.round(stats.primary.look.slantRangeKm)} km
                      </span>
                    </div>
                    <div className="primary-serve-row">
                      <div>
                        <p className="primary-serve-name">
                          {stats.primary.meta.name}
                          {stats.primary.meta.isDirectToCell ? (
                            <span className="dtc-badge">DTC</span>
                          ) : null}
                        </p>
                        <p className="primary-serve-sub">
                          NORAD {stats.primary.meta.catalogId} ·{" "}
                          {stats.primary.meta.inclinationDeg.toFixed(1)}° shell ·{" "}
                          ~{stats.primary.look.rfRoundTripMs.toFixed(1)} ms RF hop
                        </p>
                      </div>
                      <button
                        type="button"
                        className="mini-action-btn is-accent"
                        {...pressProps(() => {
                          if (stats.primary) onFocusSatIn3D(stats.primary.meta);
                        })}
                      >
                        Inspect ↑
                      </button>
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </section>

          {/* Section 4: Selectable Overhead Satellites List */}
          {overheadSats.length > 0 ? (
            <section className="drawer-section">
              <h3>Overhead Satellites</h3>
              <p className="sub">
                Select any individual satellite to view its full orbital
                parameters, live RF link geometry, and 3D beam footprint.
              </p>

              <search className="mysky-search-bar">
                <div className="mysky-filter-pills" role="group" aria-label="Filter satellite list">
                  <button
                    type="button"
                    className={
                      listFilter === "serving"
                        ? "track-legend-btn is-active-pill"
                        : "track-legend-btn"
                    }
                    aria-pressed={listFilter === "serving"}
                    {...pressProps(() => setListFilter("serving"))}
                  >
                    Serving ({stats.serving})
                  </button>
                  <button
                    type="button"
                    className={
                      listFilter === "visible"
                        ? "track-legend-btn is-active-pill"
                        : "track-legend-btn"
                    }
                    aria-pressed={listFilter === "visible"}
                    {...pressProps(() => setListFilter("visible"))}
                  >
                    {skyCondition?.isDarkEnough ? "Visible" : "Sunlit"} (
                    {skyCondition?.isDarkEnough
                      ? stats.opticallyVisible
                      : stats.sunlitMask10}
                    )
                  </button>
                  <button
                    type="button"
                    className={
                      listFilter === "all"
                        ? "track-legend-btn is-active-pill"
                        : "track-legend-btn"
                    }
                    aria-pressed={listFilter === "all"}
                    {...pressProps(() => setListFilter("all"))}
                  >
                    All ≥10° ({stats.aboveMask10})
                  </button>
                </div>

                <div className="mysky-search-field">
                  <label htmlFor={searchId} className="visually-hidden">
                    Search overhead satellites by name, NORAD ID, or DTC
                  </label>
                  <input
                    id={searchId}
                    type="search"
                    name="sat-search"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="Filter by name, NORAD ID, or DTC…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>
              </search>

              {visibleRows.length > 0 ? (
                <>
                  <ul className="sat-rank-list" role="list">
                    {visibleRows.map((item) => {
                      const isSelected = selectedId === item.meta.catalogId;
                      return (
                        <li
                          key={item.meta.catalogId}
                          className={
                            isSelected ? "sat-rank-row is-selected" : "sat-rank-row"
                          }
                        >
                          <button
                            type="button"
                            className="sat-rank-select"
                            aria-pressed={isSelected}
                            {...pressProps(() =>
                              onSelectSat(isSelected ? null : item.meta),
                            )}
                          >
                            <span
                              className="track-swatch"
                              data-shell={item.meta.shell}
                              aria-hidden="true"
                            />
                            <span className="sat-rank-copy">
                              <span className="sat-rank-title">
                                <strong>{item.meta.name}</strong>
                                {item.meta.isDirectToCell ? (
                                  <span className="dtc-badge">DTC</span>
                                ) : null}
                                {item.serveRank === 1 ? (
                                  <span className="serve-badge is-primary">#1</span>
                                ) : item.look.canServe ? (
                                  <span className="serve-badge">Serving</span>
                                ) : item.look.opticallyVisible ? (
                                  <span className="serve-badge is-sunlit">Visible</span>
                                ) : null}
                              </span>
                              <span className="sat-rank-meta">
                                {item.look.elevationDeg.toFixed(1)}°{" "}
                                {item.look.compass} ·{" "}
                                {Math.round(item.look.slantRangeKm)} km ·{" "}
                                {item.look.rfRoundTripMs.toFixed(1)} ms RF ·{" "}
                                {Math.round(item.telemetry.altKm)} km alt
                              </span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="mini-action-btn is-accent"
                            aria-label={`Focus ${item.meta.name} on 3D globe`}
                            {...pressProps(() => onFocusSatIn3D(item.meta))}
                          >
                            3D ↑
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {filteredList.length > 30 ? (
                    <button
                      type="button"
                      className="mini-action-btn mysky-more-btn"
                      {...pressProps(() => setShowAllRows((v) => !v))}
                    >
                      {showAllRows
                        ? "Show top 30"
                        : `Show all ${filteredList.length} satellites`}
                    </button>
                  ) : null}
                </>
              ) : (
                <p className="note">
                  No satellites match this filter right now. Try switching to All ≥10°
                  or clearing your search query.
                </p>
              )}

              <p className="note">
                Starlink dishes dynamically switch beams roughly every 15 seconds
                among satellites above ~25° elevation based on geometry, Clarke-belt
                exclusion, and ground-gateway routing. Ranked candidates reflect live
                SGP4 line-of-sight geometry.
              </p>

              {overheadMeta ? (
                <p className="source">
                  <span className="source-chip">
                    Source:{" "}
                    <a href={overheadMeta.sourceUrl} rel="noreferrer">
                      {overheadMeta.sourceLabel}
                    </a>
                  </span>
                  <span>
                    Catalog synced {formatUtcStamp(overheadMeta.fetchedUtc)}
                  </span>
                </p>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
