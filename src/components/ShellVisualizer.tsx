"use client";

import { useState } from "react";
import { formatCount } from "@/lib/format";
import type { ShellRow } from "@/lib/live-stats";
import { SHELLS, type ShellId } from "@/lib/groundTracks";
import { pressProps } from "@/lib/press";

const SHELL_ANGLES: Record<ShellId, { deg: number; rx: number; ry: number }> = {
  "43": { deg: 43, rx: 103, ry: 31 },
  "53": { deg: 53, rx: 98, ry: 35 },
  "70": { deg: 70, rx: 101, ry: 27 },
  "97": { deg: 97, rx: 99, ry: 24 },
};

function altitudeRangeCaption(rows: ShellRow[]): string {
  const alts = rows
    .map((row) => {
      if (typeof row.altitudeKm === "number" && Number.isFinite(row.altitudeKm)) {
        return row.altitudeKm;
      }
      const match = row.altitude.match(/(\d{3,4})/);
      return match ? Number(match[1]) : Number.NaN;
    })
    .filter(Number.isFinite);
  if (alts.length === 0) return "LEO belt";
  const minAlt = Math.min(...alts);
  const maxAlt = Math.max(...alts);
  return minAlt === maxAlt
    ? `~${minAlt} km median LEO belt`
    : `${minAlt}–${maxAlt} km median LEO belt`;
}

function isShellId(id: string): id is ShellId {
  return (SHELLS as readonly string[]).includes(id);
}

export function ShellVisualizer({
  rows,
  shells,
  onToggleShell,
  onFocusShellOnGlobe,
}: {
  rows: ShellRow[];
  shells: Record<ShellId, boolean>;
  onToggleShell: (shell: ShellId) => void;
  onFocusShellOnGlobe: (shell: ShellId) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const total = rows.reduce((acc, row) => acc + row.inOrbit, 0) || 1;

  return (
    <div className="shell-viz-layout">
      <figure className="shell-diagram">
        <svg
          viewBox="0 0 280 230"
          role="img"
          aria-label="Orbital inclination diagram comparing 43°, 53°, 70°, and 97° Starlink shells around Earth"
        >
          <defs>
            <radialGradient id="earth-mini-grad" cx="38%" cy="35%" r="65%">
              <stop offset="0%" stopColor="var(--globe-mini-hi)" />
              <stop offset="100%" stopColor="var(--globe-mini-lo)" />
            </radialGradient>
          </defs>

          {/* Polar axis */}
          <line
            x1="140"
            y1="14"
            x2="140"
            y2="216"
            className="shell-axis"
            strokeDasharray="2 3"
          />
          <text x="145" y="22" className="shell-axis-label">
            N 90°
          </text>
          {/* Equatorial reference */}
          <line
            x1="20"
            y1="115"
            x2="260"
            y2="115"
            className="shell-axis"
            strokeDasharray="2 3"
          />
          <text x="234" y="110" className="shell-axis-label">
            EQ 0°
          </text>

          {/* Earth sphere */}
          <circle cx="140" cy="115" r="56" fill="url(#earth-mini-grad)" className="shell-earth" />
          <ellipse cx="140" cy="115" rx="56" ry="18" className="shell-earth-lat" />
          <ellipse cx="140" cy="115" rx="18" ry="56" className="shell-earth-lat" />

          {/* Tilted orbital inclination rings */}
          {SHELLS.map((id) => {
            const spec = SHELL_ANGLES[id];
            const isOn = shells[id];
            const isHot = hovered === id;
            const isDim = hovered != null && hovered !== id;
            return (
              <g
                key={id}
                transform={`translate(140 115) rotate(${-spec.deg})`}
                className={`shell-ring-group${isOn ? " is-on" : " is-off"}${isHot ? " is-hot" : ""}${isDim ? " is-dim" : ""}`}
                data-shell={id}
              >
                <ellipse
                  cx="0"
                  cy="0"
                  rx={spec.rx}
                  ry={spec.ry}
                  className="shell-ring-path"
                />
                <circle cx={spec.rx} cy="0" r={isHot ? 4.2 : 3} className="shell-ring-dot" />
              </g>
            );
          })}
        </svg>
        <figcaption className="shell-diagram-caption">
          Orbital plane inclinations relative to Earth’s equator (
          {altitudeRangeCaption(rows)}).
        </figcaption>
      </figure>

      <div className="shell-rows-wrap">
        <div className="shell-stack" aria-hidden="true">
          {rows.map((row) => (
            <span
              key={row.id}
              data-shell={row.id}
              style={{ flexGrow: row.inOrbit, flexBasis: 0 }}
              className={hovered && hovered !== row.id ? "is-dim" : undefined}
            />
          ))}
        </div>

        <ul className="shell-card-list" role="list">
          {rows.map((row) => {
            const sharePct = (row.inOrbit / total) * 100;
            const shellId = isShellId(row.id) ? row.id : null;
            const active = shellId ? shells[shellId] : true;

            return (
              <li
                key={row.id}
                className={`shell-card${hovered === row.id ? " is-hot" : ""}${!active ? " is-off" : ""}`}
                onMouseEnter={() => setHovered(row.id)}
                onMouseLeave={() => setHovered(null)}
              >
                <div className="shell-card-head">
                  <span className="shell-card-title">
                    <span className="track-swatch" data-shell={row.id} aria-hidden="true" />
                    <strong>{row.name}</strong>
                    {row.altitude ? <span className="shell-alt-tag">{row.altitude}</span> : null}
                  </span>
                  <span className="shell-card-count">
                    {formatCount(row.inOrbit)}{" "}
                    <span className="shell-pct">({sharePct.toFixed(1)}%)</span>
                  </span>
                </div>
                <p className="shell-card-note">{row.note}</p>
                {shellId ? (
                  <div className="shell-card-actions">
                    <button
                      type="button"
                      className="mini-action-btn"
                      aria-pressed={active}
                      {...pressProps(() => onToggleShell(shellId))}
                    >
                      {active ? "Visible on globe" : "Hidden on globe"}
                    </button>
                    <button
                      type="button"
                      className="mini-action-btn is-accent"
                      {...pressProps(() => onFocusShellOnGlobe(shellId))}
                    >
                      Isolate in 3D ↑
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
