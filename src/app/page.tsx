import { OrbitalDashboardClient } from "@/components/OrbitalDashboardClient";
import { getGroundTracks } from "@/lib/constellation";
import { SHELLS, type ShellId } from "@/lib/groundTracks";
import {
  applyShellAltitudes,
  loadCensus,
  loadLaunches,
  tickCounts,
} from "@/lib/live-stats";
import { oneParam } from "@/lib/query";

export const dynamic = "force-static";
export const revalidate = 3600;

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const [rawCensus, launchList, groundTracks] = await Promise.all([
    loadCensus(),
    loadLaunches(),
    getGroundTracks(),
  ]);
  const census = applyShellAltitudes(rawCensus, groundTracks.shellMedianAltKm);
  const compiled = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/London",
  }).format(new Date());

  const tickSizes = tickCounts(census.versions.map((row) => row.inOrbit));
  const shareTicks = census.versions.flatMap((row, index) =>
    tickSizes[index] > 0
      ? [{ id: row.id, n: tickSizes[index], label: row.short }]
      : [],
  );

  const shellsParam = oneParam(query.shells);
  const initialShells = Object.fromEntries(
    SHELLS.map((shell) => [
      shell,
      shellsParam ? shellsParam.split(",").includes(shell) : true,
    ]),
  ) as Record<ShellId, boolean>;
  const satRaw = oneParam(query.sat);
  const satNum = satRaw ? Number(satRaw) : NaN;
  const initialSat = Number.isFinite(satNum) ? satNum : null;

  return (
    <OrbitalDashboardClient
      census={census}
      launchList={launchList}
      groundTracks={groundTracks}
      compiled={compiled}
      shareTicks={shareTicks}
      initialShells={initialShells}
      initialSat={initialSat}
      initialLat={oneParam(query.lat) ?? ""}
      initialLon={oneParam(query.lon) ?? ""}
    />
  );
}
