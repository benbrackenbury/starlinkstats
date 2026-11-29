"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GroundTrackMap, paintLive } from "@/components/GroundTrackMap";
import { formatUtcStamp } from "@/lib/format";
import {
  fullOrbitSegmentsAt,
  samplePositions,
  satrecFromOmm,
  segmentsFromLonLat,
  SHELLS,
  type GroundTrackSet,
  type ShellId,
  type TrackSegment,
} from "@/lib/groundTracks";
import {
  nightTerminatorPath2D,
  telemetryFromSatrec,
  type SatelliteTelemetry,
} from "@/lib/orbital3d";
import { pressProps } from "@/lib/press";

const SHELL_LABEL: Record<ShellId, string> = {
  "43": "43°",
  "53": "53°",
  "70": "70°",
  "97": "97°",
};

const TRAIL_MS = 15 * 60 * 1000;
const TRAIL_STEPS = 18;
const FUTURE_MS = 8 * 60 * 1000;
const FUTURE_STEPS = 10;

export function GroundTrackPanel({
  data,
  shells,
  selectedId,
  paused,
  onToggleShell,
  onSelectSat,
  onTogglePause,
  onTrackIn3D,
  liveRef,
  simDate,
  observer,
}: {
  data: GroundTrackSet;
  shells: Record<ShellId, boolean>;
  selectedId: number | null;
  paused: boolean;
  onToggleShell: (shell: ShellId) => void;
  onSelectSat: (id: number | null) => void;
  onTogglePause: () => void;
  onTrackIn3D: (id: number) => void;
  liveRef: React.MutableRefObject<Record<number, SatelliteTelemetry>>;
  simDate: Date;
  observer?: { lat: number; lon: number } | null;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [orbits, setOrbits] = useState<Record<number, TrackSegment[]>>({});
  const [trails, setTrails] = useState<Record<number, TrackSegment[]>>({});
  const [futures, setFutures] = useState<Record<number, TrackSegment[]>>({});
  const lastPathRefreshRef = useRef<number>(0);
  const lastSatrecsRef = useRef<unknown>(null);

  const satrecs = useMemo(
    () =>
      data.tracks.map((track) => ({
        catalogId: track.catalogId,
        periodMin: track.periodMin,
        satrec: satrecFromOmm(track.omm),
      })),
    [data.tracks],
  );

  const visibleTracks = useMemo(
    () => data.tracks.filter((track) => shells[track.shell]),
    [data.tracks, shells],
  );
  const selectedStillVisible = visibleTracks.some(
    (track) => track.catalogId === selectedId,
  );
  const activeId = selectedStillVisible ? selectedId : null;

  // Paint live telemetry & terminator whenever the 3D globe ticks (or on fallback timer)
  useLayoutEffect(() => {
    let live = liveRef.current;
    if (Object.keys(live).length === 0) {
      const computed: Record<number, SatelliteTelemetry> = {};
      for (const item of satrecs) {
        const fix = telemetryFromSatrec(item.satrec, simDate);
        if (fix) computed[item.catalogId] = fix;
      }
      live = computed;
      liveRef.current = computed;
    }

    if (panel.current) {
      paintLive(panel.current, live, simDate, nightTerminatorPath2D(simDate));
    }

    const satrecsChanged = lastSatrecsRef.current !== satrecs;
    if (
      satrecsChanged ||
      Math.abs(simDate.getTime() - lastPathRefreshRef.current) > 15_000
    ) {
      lastSatrecsRef.current = satrecs;
      lastPathRefreshRef.current = simDate.getTime();
      const nextOrbits: Record<number, TrackSegment[]> = {};
      const nextTrails: Record<number, TrackSegment[]> = {};
      const nextFutures: Record<number, TrackSegment[]> = {};
      for (const item of satrecs) {
        nextOrbits[item.catalogId] = fullOrbitSegmentsAt(
          item.satrec,
          item.periodMin,
          simDate,
        );
        const behind = samplePositions(
          item.satrec,
          new Date(simDate.getTime() - TRAIL_MS),
          TRAIL_MS,
          TRAIL_STEPS,
        );
        const forward = samplePositions(item.satrec, simDate, FUTURE_MS, FUTURE_STEPS);
        nextTrails[item.catalogId] = segmentsFromLonLat(behind);
        nextFutures[item.catalogId] = segmentsFromLonLat(forward);
      }
      setOrbits(nextOrbits);
      setTrails(nextTrails);
      setFutures(nextFutures);
    }
  }, [simDate, satrecs, liveRef, visibleTracks, activeId]);

  useEffect(() => {
    document.documentElement.classList.toggle("motion-paused", paused);
    return () => document.documentElement.classList.remove("motion-paused");
  }, [paused]);

  return (
    <div className="track-panel" ref={panel}>
      <div className="track-toolbar">
        <div className="track-legend" role="group" aria-label="Inclination Shells">
          {SHELLS.map((shell) => (
            <button
              key={shell}
              type="button"
              className={
                shells[shell]
                  ? "track-legend-btn is-on"
                  : "track-legend-btn is-off"
              }
              data-shell={shell}
              aria-pressed={shells[shell]}
              {...pressProps(() => onToggleShell(shell))}
            >
              <span className="track-swatch" data-shell={shell} aria-hidden="true" />
              {SHELL_LABEL[shell]} shell
            </button>
          ))}
        </div>
        <div className="track-toolbar-right">
          <p className="track-clock">
            <span className={paused ? "track-live-dot is-paused" : "track-live-dot"} aria-hidden="true" />
            <span data-live-clock aria-live="off">
              Live Positions Starting…
            </span>
          </p>
          <button
            type="button"
            className="track-legend-btn"
            {...pressProps(onTogglePause)}
          >
            {paused ? "Play Motion" : "Pause Motion"}
          </button>
          {activeId != null ? (
            <button
              type="button"
              className="track-legend-btn"
              {...pressProps(() => onSelectSat(null))}
            >
              Clear Selection
            </button>
          ) : null}
        </div>
      </div>

      {visibleTracks.length > 0 ? (
        <GroundTrackMap
          tracks={visibleTracks}
          orbits={orbits}
          trails={trails}
          futures={futures}
          selectedId={activeId}
          onSelect={onSelectSat}
          observer={observer}
        />
      ) : (
        <p className="note">Turn a shell back on to see ground tracks.</p>
      )}

      {visibleTracks.length > 0 ? (
        <div className="table-wrap">
          <table className="track-table">
            <caption className="visually-hidden">
              Live SGP4 telemetry for twelve sampled Starlink satellites across four inclination shells
            </caption>
            <thead>
              <tr>
                <th scope="col">Satellite</th>
                <th scope="col">Position Now</th>
                <th scope="col">Altitude</th>
                <th scope="col">Velocity</th>
                <th scope="col">Lighting</th>
                <th scope="col">Incl.</th>
                <th scope="col">NORAD</th>
                <th scope="col">GP Epoch (UTC)</th>
                <th scope="col">3D</th>
              </tr>
            </thead>
            <tbody>
              {visibleTracks.map((track) => {
                const selected = activeId === track.catalogId;
                return (
                  <tr
                    key={track.catalogId}
                    className={selected ? "is-selected" : undefined}
                    aria-selected={selected}
                  >
                    <td data-label="Satellite">
                      <div className="cell-body">
                        <button
                          type="button"
                          className="track-select"
                          aria-pressed={selected}
                          {...pressProps(() =>
                            onSelectSat(selected ? null : track.catalogId),
                          )}
                        >
                          <span className="track-name">
                            <span
                              className="track-swatch"
                              data-shell={track.shell}
                              aria-hidden="true"
                            />
                            {track.name}
                          </span>
                        </button>
                      </div>
                    </td>
                    <td data-label="Position">
                      <div className="cell-body mono-cell" data-pos={track.catalogId}>
                        …
                      </div>
                    </td>
                    <td data-label="Altitude">
                      <div className="cell-body mono-cell" data-alt={track.catalogId}>
                        …
                      </div>
                    </td>
                    <td data-label="Velocity">
                      <div className="cell-body mono-cell" data-vel={track.catalogId}>
                        …
                      </div>
                    </td>
                    <td data-label="Lighting">
                      <div className="cell-body">
                        <span className="lit-pill" data-lit={track.catalogId}>
                          …
                        </span>
                      </div>
                    </td>
                    <td data-label="Incl.">
                      <div className="cell-body mono-cell">
                        {track.inclinationDeg.toFixed(2)}°
                      </div>
                    </td>
                    <td data-label="NORAD">
                      <div className="cell-body mono-cell">{track.catalogId}</div>
                    </td>
                    <td data-label="Epoch" className="num">
                      <div className="cell-body mono-cell">
                        {formatUtcStamp(track.epoch)}
                      </div>
                    </td>
                    <td data-label="3D View">
                      <div className="cell-body">
                        <button
                          type="button"
                          className="mini-action-btn is-accent"
                          aria-label={`Focus ${track.name} on 3D globe`}
                          {...pressProps(() => onTrackIn3D(track.catalogId))}
                        >
                          Focus ↑
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
