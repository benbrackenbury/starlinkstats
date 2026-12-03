"use client";

import { useId, useMemo, useState } from "react";
import { Odometer } from "@/components/Odometer";
import { finance, starmind } from "@/data/stats";
import { pressProps } from "@/lib/press";
import {
  atIndex,
  monthLabel,
  RANGE,
  series,
  type MonthPoint,
} from "@/lib/outlook";

const CHART = { w: 680, h: 196, padX: 12, padY: 16 };

type SeriesKey = "revenue" | "profit" | "customers" | "starmindRevenue";

function coordsFor(row: MonthPoint, key: SeriesKey, max: number) {
  const innerW = CHART.w - CHART.padX * 2;
  const innerH = CHART.h - CHART.padY * 2;
  const span = RANGE.end - RANGE.start;
  return {
    x: CHART.padX + ((row.index - RANGE.start) / span) * innerW,
    y: CHART.padY + innerH - (row[key] / max) * innerH,
  };
}

function linePath(rows: MonthPoint[], key: SeriesKey, max: number) {
  return rows
    .map((row, i) => {
      const { x, y } = coordsFor(row, key, max);
      return `${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
}

function areaPath(rows: MonthPoint[], key: SeriesKey, max: number) {
  if (rows.length < 2) return "";
  const baseY = CHART.h - CHART.padY;
  const first = coordsFor(rows[0], key, max);
  const last = coordsFor(rows[rows.length - 1], key, max);
  return `${linePath(rows, key, max)} L${last.x.toFixed(2)} ${baseY} L${first.x.toFixed(2)} ${baseY} Z`;
}

function Chart({
  rows,
  cursor,
}: {
  rows: MonthPoint[];
  cursor: MonthPoint;
}) {
  const uid = useId().replace(/:/g, "");
  const split = rows.findIndex((row) => row.projected);
  const reported = split === -1 ? rows : rows.slice(0, split);
  const projected =
    split <= 0 ? [] : [rows[split - 1], ...rows.slice(split)];
  const play =
    CHART.padX +
    ((cursor.index - RANGE.start) / (RANGE.end - RANGE.start)) *
      (CHART.w - CHART.padX * 2);

  const bands: { key: SeriesKey; color: string }[] = [
    { key: "revenue", color: "var(--shell-53)" },
    { key: "profit", color: "var(--shell-70)" },
    { key: "customers", color: "var(--shell-43)" },
    { key: "starmindRevenue", color: "var(--shell-97)" },
  ];
  const dollarMax = Math.max(
    ...rows.flatMap((row) => [row.revenue, row.starmindRevenue]),
  );

  const splitX =
    split > 0
      ? CHART.padX +
        ((rows[split - 1].index - RANGE.start) / (RANGE.end - RANGE.start)) *
          (CHART.w - CHART.padX * 2)
      : null;

  return (
    <svg
      className="outlook-chart"
      viewBox={`0 0 ${CHART.w} ${CHART.h}`}
      role="img"
      aria-label="Revenue, profit, subscribers, and a naive Starmind overlay with a projected tail to 2030"
    >
      <defs>
        {bands.map((band) => (
          <linearGradient
            key={band.key}
            id={`${uid}-grad-${band.key}`}
            x1="0"
            y1="0"
            x2="0"
            y2="1"
          >
            <stop offset="0%" stopColor={band.color} stopOpacity="0.22" />
            <stop offset="100%" stopColor={band.color} stopOpacity="0.01" />
          </linearGradient>
        ))}
      </defs>

      {/* Horizontal telemetry guide grid */}
      {[0.25, 0.5, 0.75, 1].map((frac) => {
        const y = CHART.padY + (CHART.h - CHART.padY * 2) * frac;
        return (
          <line
            key={frac}
            x1={CHART.padX}
            x2={CHART.w - CHART.padX}
            y1={y}
            y2={y}
            className="outlook-grid"
          />
        );
      })}

      {/* Reported vs Projected boundary */}
      {splitX != null ? (
        <line
          x1={splitX}
          x2={splitX}
          y1={CHART.padY}
          y2={CHART.h - CHART.padY}
          className="outlook-split"
        />
      ) : null}

      {bands.map((band) => {
        const max =
          band.key === "revenue" || band.key === "starmindRevenue"
            ? dollarMax
            : Math.max(...rows.map((row) => row[band.key]));
        const pt = coordsFor(cursor, band.key, max);
        return (
          <g key={band.key}>
            <path
              d={areaPath(reported, band.key, max)}
              fill={`url(#${uid}-grad-${band.key})`}
            />
            <path
              d={linePath(reported, band.key, max)}
              stroke={band.color}
              fill="none"
              strokeWidth="2.3"
              strokeLinecap="round"
            />
            {projected.length > 1 ? (
              <path
                d={linePath(projected, band.key, max)}
                stroke={band.color}
                fill="none"
                strokeWidth="2.1"
                strokeDasharray="5 4"
                opacity="0.82"
              />
            ) : null}
            <circle cx={pt.x} cy={pt.y} r="4" fill={band.color} className="outlook-dot" />
          </g>
        );
      })}

      <line
        className="outlook-play"
        x1={play}
        x2={play}
        y1={6}
        y2={CHART.h - 6}
      />
    </svg>
  );
}

export function OutlookPanel() {
  const sliderId = useId();
  const [index, setIndex] = useState(RANGE.lastReported);
  const rows = useMemo(series, []);
  const point = atIndex(index);
  const marginPct =
    point.connectivityRevenue > 0
      ? (point.profit / point.connectivityRevenue) * 100
      : 0;
  const mixBillions = (n: number) =>
    (n / 1e9).toLocaleString("en-GB", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  const years = [2023, 2024, 2025, 2026, 2027, 2028, 2029, 2030];

  return (
    <>
      <div className="outlook-metrics">
        <div className="outlook-metric-card">
          <div className="figure">
            <Odometer
              value={point.revenue / 1e9}
              prefix="$"
              suffix="B"
              decimals={2}
            />
          </div>
          <p className="sub">
            {point.starmindRevenue > 0
              ? finance.combinedRevenueLabel
              : finance.revenueLabel}
          </p>
          {point.starmindRevenue > 0 ? (
            <p className="outlook-mix">
              Starlink ${mixBillions(point.connectivityRevenue)}B
              <br />
              Starmind ${mixBillions(point.starmindRevenue)}B est.
            </p>
          ) : null}
        </div>
        <div className="outlook-metric-card">
          <div className="figure">
            <Odometer
              value={point.profit / 1e9}
              prefix="$"
              suffix="B"
              decimals={2}
            />
            <span className="margin-badge">{marginPct.toFixed(0)}% margin</span>
          </div>
          <p className="sub">{finance.profitLabel}</p>
        </div>
        <div id="customers" className="outlook-metric-card">
          <div className="figure">
            <Odometer
              value={point.customers / 1e6}
              suffix="M"
              decimals={1}
            />
          </div>
          <p className="sub">{finance.customersLabel}</p>
        </div>
      </div>

      <div className="outlook-starmind">
        <div>
          <div className="figure">
            <Odometer value={point.starmindGw} suffix=" GW" decimals={2} />
            {point.starmindGw <= 0 ? (
              <span className="status-chip">Coming soon</span>
            ) : (
              <span className="outlook-chip is-est">Est.</span>
            )}
          </div>
          <p className="sub">Starmind orbital compute, naive overlay</p>
        </div>
        {point.starmindRevenue > 0 ? (
          <p className="outlook-starmind-dollars">
            {`$${mixBillions(point.starmindRevenue)}B at $${starmind.dollarsPerWatt}/W`}
          </p>
        ) : (
          <p className="outlook-starmind-dollars">$0 until late 2027</p>
        )}
      </div>

      <Chart rows={rows} cursor={point} />
      <p className="outlook-legend">
        <span>
          <i className="outlook-swatch" data-series="revenue" /> Revenue
        </span>
        <span>
          <i className="outlook-swatch" data-series="profit" /> Operating income
        </span>
        <span>
          <i className="outlook-swatch" data-series="customers" /> Subscribers
        </span>
        <span>
          <i className="outlook-swatch" data-series="starmind" /> Starmind est.
        </span>
        <span>Dashed = last reported Starlink growth, plus Starmind from 2027</span>
      </p>

      <div className="outlook-scrub">
        <div className="outlook-scrub-head">
          <label htmlFor={sliderId}>
            As of {monthLabel(point.year, point.month)}
          </label>
          <span className={point.projected ? "outlook-chip is-est" : "outlook-chip"}>
            {point.projected ? "Projected" : "Reported"}
          </span>
        </div>
        <input
          id={sliderId}
          type="range"
          min={RANGE.start}
          max={RANGE.end}
          value={index}
          onChange={(event) => setIndex(Number(event.target.value))}
        />
        <div className="outlook-years">
          {years.map((year) => (
            <button
              key={year}
              type="button"
              className={point.year === year ? "is-active" : undefined}
              {...pressProps(() => setIndex(year * 12 + 11))}
            >
              {year}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
