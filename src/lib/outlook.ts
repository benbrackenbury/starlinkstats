import { finance, starmind } from "../data/stats";

export type MonthPoint = {
  year: number;
  month: number;
  index: number;
  revenue: number;
  profit: number;
  customers: number;
  projected: boolean;
  connectivityRevenue: number;
  starmindRevenue: number;
  starmindGw: number;
};

const snapshots = finance.snapshots.map((row) => ({
  ...row,
  index: monthIndex(row.year, row.month),
}));

export function monthIndex(year: number, month: number) {
  return year * 12 + (month - 1);
}

export function fromIndex(index: number) {
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

export function lerpLog(a: number, b: number, t: number) {
  if (a === b) return a;
  if (a <= 0 || b <= 0) return a + (b - a) * t;
  return Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * t);
}

const first = snapshots[0];
const last = snapshots[snapshots.length - 1];
const prev = snapshots[snapshots.length - 2];
const span = last.index - prev.index;

export const RANGE = {
  start: monthIndex(finance.range.startYear, finance.range.startMonth),
  end: monthIndex(finance.range.endYear, finance.range.endMonth),
  lastReported: last.index,
};

export function starmindAt(index: number) {
  const start = monthIndex(starmind.firstFlight.year, starmind.firstFlight.month);
  const full = monthIndex(starmind.oneGw.year, starmind.oneGw.month);
  if (index <= start || full <= start) {
    return { gw: 0, revenue: 0 };
  }
  const gw = Math.min(starmind.oneGw.gw, ((index - start) / (full - start)) * starmind.oneGw.gw);
  return { gw, revenue: gw * 1_000_000_000 * starmind.dollarsPerWatt };
}

export function atIndex(index: number): MonthPoint {
  const { year, month } = fromIndex(index);
  const overlay = starmindAt(index);
  if (index <= first.index) {
    return withStarmind({ year, month, index, ...pick(first), projected: false }, overlay);
  }
  for (let i = 0; i < snapshots.length - 1; i++) {
    const a = snapshots[i];
    const b = snapshots[i + 1];
    if (index <= b.index) {
      if (index === b.index) {
        return withStarmind({ year, month, index, ...pick(b), projected: false }, overlay);
      }
      const t = (index - a.index) / (b.index - a.index);
      return withStarmind(
        {
          year,
          month,
          index,
          revenue: lerpLog(a.revenue, b.revenue, t),
          profit: lerpLog(a.profit, b.profit, t),
          customers: lerpLog(a.customers, b.customers, t),
          projected: false,
        },
        overlay,
      );
    }
  }
  const steps = index - last.index;
  return withStarmind(
    {
      year,
      month,
      index,
      revenue: last.revenue * Math.pow(last.revenue / prev.revenue, steps / span),
      profit: last.profit * Math.pow(last.profit / prev.profit, steps / span),
      customers:
        last.customers * Math.pow(last.customers / prev.customers, steps / span),
      projected: true,
    },
    overlay,
  );
}

function pick(row: (typeof snapshots)[number]) {
  return {
    revenue: row.revenue,
    profit: row.profit,
    customers: row.customers,
  };
}

function withStarmind(
  point: {
    year: number;
    month: number;
    index: number;
    revenue: number;
    profit: number;
    customers: number;
    projected: boolean;
  },
  overlay: { gw: number; revenue: number },
) {
  return {
    ...point,
    connectivityRevenue: point.revenue,
    starmindRevenue: overlay.revenue,
    starmindGw: overlay.gw,
    revenue: point.revenue + overlay.revenue,
  };
}

export function series() {
  const rows: MonthPoint[] = [];
  for (let index = RANGE.start; index <= RANGE.end; index++) {
    rows.push(atIndex(index));
  }
  return rows;
}

export function clampIndex(index: number) {
  return Math.min(RANGE.end, Math.max(RANGE.start, index));
}

export function defaultIndex(now = new Date()) {
  return clampIndex(monthIndex(now.getFullYear(), now.getMonth() + 1));
}

export function monthLabel(year: number, month: number) {
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-GB", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
