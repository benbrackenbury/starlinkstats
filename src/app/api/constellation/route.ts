import { NextResponse } from "next/server";
import { getConstellationSample } from "@/lib/constellation";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET() {
  try {
    const payload = await getConstellationSample(1600);
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": payload.live
          ? "public, s-maxage=3600, stale-while-revalidate=7200"
          : "public, max-age=0, s-maxage=0, must-revalidate",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Could not load live Starlink constellation.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
