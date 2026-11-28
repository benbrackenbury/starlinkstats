import { NextResponse } from "next/server";
import { getOverheadCatalog } from "@/lib/constellation";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const latParam = url.searchParams.get("lat");
  const lonParam = url.searchParams.get("lon");
  if (latParam === null || lonParam === null || latParam === "" || lonParam === "") {
    return NextResponse.json(
      { error: "Latitude and longitude are required." },
      { status: 400 },
    );
  }
  const lat = Number(latParam);
  const lon = Number(lonParam);

  try {
    const payload = await getOverheadCatalog(lat, lon);
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Could not compute overhead satellites.";
    const status =
      message.startsWith("Latitude") || message.startsWith("Longitude")
        ? 400
        : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
