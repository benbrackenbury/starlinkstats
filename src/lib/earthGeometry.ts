import * as THREE from "three";
import type { Topology, GeometryCollection } from "topojson-specification";
import { WORLD_LAND_PATH } from "@/data/worldLandPath";
import { geodeticToVec3, GLOBE_RADIUS } from "@/lib/orbital3d";

/**
 * Curated global metropolitan & urban corridor coordinates [lat, lon, weight (0.4..1.0)]
 * for realistic smooth night-side Earth illumination.
 */
const WORLD_CITIES: readonly [number, number, number][] = [
  // UK & Ireland
  [51.51, -0.13, 1.0], [53.48, -2.24, 0.78], [52.49, -1.9, 0.75], [53.8, -1.55, 0.65],
  [55.86, -4.25, 0.65], [55.95, -3.19, 0.58], [54.98, -1.62, 0.55], [51.45, -2.59, 0.58],
  [50.9, -1.4, 0.55], [53.35, -6.26, 0.7], [54.6, -5.93, 0.5],
  // Western & Central Europe
  [48.86, 2.35, 1.0], [50.85, 4.35, 0.85], [52.37, 4.9, 0.88], [51.92, 4.48, 0.78],
  [51.23, 6.78, 0.88], [50.11, 8.68, 0.82], [52.52, 13.4, 0.9], [53.55, 9.99, 0.74],
  [48.14, 11.58, 0.76], [47.37, 8.54, 0.72], [45.46, 9.19, 0.92], [45.07, 7.69, 0.7],
  [41.9, 12.5, 0.84], [40.85, 14.27, 0.76], [45.44, 12.32, 0.65], [43.3, 5.37, 0.68],
  [45.76, 4.84, 0.72], [40.42, -3.7, 0.9], [41.39, 2.17, 0.84], [39.47, -0.38, 0.64],
  [37.39, -5.98, 0.62], [38.72, -9.14, 0.74], [41.15, -8.61, 0.6],
  [48.21, 16.37, 0.78], [50.08, 14.44, 0.72], [52.23, 21.01, 0.8], [50.06, 19.94, 0.68],
  [47.5, 19.04, 0.72], [44.43, 26.1, 0.66], [37.98, 23.73, 0.72],
  // Northern & Eastern Europe
  [55.68, 12.57, 0.72], [59.33, 18.07, 0.74], [59.91, 10.75, 0.65], [60.17, 24.94, 0.66],
  [55.76, 37.62, 1.0], [59.93, 30.34, 0.82], [50.45, 30.52, 0.72], [53.9, 27.57, 0.6],
  [56.33, 44.0, 0.58], [55.79, 49.12, 0.58], [56.84, 60.6, 0.55],
  // Middle East & Africa
  [41.01, 28.98, 0.94], [39.93, 32.86, 0.7], [38.42, 27.14, 0.64], [32.09, 34.78, 0.82],
  [33.89, 35.5, 0.68], [30.04, 31.24, 0.96], [31.2, 29.92, 0.76], [24.71, 46.68, 0.84],
  [21.49, 39.19, 0.74], [25.2, 55.27, 0.92], [24.45, 54.38, 0.76], [25.29, 51.53, 0.74],
  [29.38, 47.98, 0.74], [35.69, 51.39, 0.86], [33.31, 44.37, 0.74],
  [33.57, -7.59, 0.72], [36.75, 3.06, 0.7], [36.81, 10.18, 0.65],
  [6.52, 3.38, 0.82], [5.6, -0.19, 0.58], [14.72, -17.47, 0.55],
  [-1.29, 36.82, 0.64], [9.03, 38.74, 0.56], [-26.2, 28.05, 0.86], [-33.92, 18.42, 0.7],
  [-29.86, 31.02, 0.62],
  // South & Southeast Asia
  [28.61, 77.21, 1.0], [19.08, 72.88, 0.96], [12.97, 77.59, 0.88], [13.08, 80.27, 0.82],
  [17.39, 78.49, 0.8], [22.57, 88.36, 0.88], [23.02, 72.57, 0.78], [18.52, 73.86, 0.74],
  [24.86, 67.01, 0.84], [31.55, 74.36, 0.82], [23.81, 90.41, 0.78], [6.93, 79.86, 0.62],
  [13.76, 100.5, 0.9], [10.82, 106.63, 0.82], [21.03, 105.85, 0.76], [3.14, 101.69, 0.84],
  [1.35, 103.82, 0.9], [-6.21, 106.85, 0.88], [-7.25, 112.75, 0.72], [14.6, 120.98, 0.84],
  // East Asia
  [39.9, 116.41, 1.0], [39.08, 117.2, 0.84], [31.23, 121.47, 1.0], [32.06, 118.8, 0.82],
  [30.27, 120.15, 0.82], [23.13, 113.26, 0.98], [22.54, 114.06, 0.96], [22.32, 114.17, 0.92],
  [30.57, 104.07, 0.82], [29.56, 106.55, 0.8], [30.59, 114.31, 0.82], [34.34, 108.94, 0.76],
  [36.07, 120.38, 0.75], [38.91, 121.61, 0.72], [41.8, 123.43, 0.74], [25.03, 121.57, 0.9],
  [37.57, 126.98, 1.0], [35.18, 129.08, 0.82], [35.68, 139.65, 1.0], [34.69, 135.5, 0.94],
  [35.18, 136.91, 0.84], [33.59, 130.4, 0.76], [43.06, 141.35, 0.68],
  // Oceania
  [-33.87, 151.21, 0.86], [-37.81, 144.96, 0.82], [-27.47, 153.03, 0.72],
  [-31.95, 115.86, 0.66], [-34.93, 138.6, 0.6], [-36.85, 174.76, 0.68],
  // North America
  [40.71, -74.01, 1.0], [42.36, -71.06, 0.88], [39.95, -75.17, 0.86], [38.91, -77.04, 0.88],
  [41.88, -87.63, 0.94], [42.33, -83.05, 0.8], [43.65, -79.38, 0.88], [45.5, -73.57, 0.8],
  [33.75, -84.39, 0.84], [25.76, -80.19, 0.86], [28.54, -81.38, 0.78], [27.95, -82.46, 0.76],
  [29.76, -95.37, 0.92], [32.78, -96.8, 0.9], [30.27, -97.74, 0.76], [29.42, -98.49, 0.74],
  [39.74, -104.99, 0.78], [33.45, -112.07, 0.84], [36.17, -115.14, 0.76],
  [34.05, -118.24, 1.0], [32.72, -117.16, 0.82], [37.77, -122.42, 0.92],
  [47.61, -122.33, 0.82], [45.52, -122.68, 0.72], [49.28, -123.12, 0.74],
  [44.98, -93.27, 0.74], [38.63, -90.2, 0.7], [36.16, -86.78, 0.68], [35.23, -80.84, 0.72],
  [19.43, -99.13, 0.96], [20.66, -103.35, 0.78], [25.69, -100.32, 0.78],
  // South & Central America
  [4.71, -74.07, 0.78], [10.48, -66.9, 0.72], [-12.05, -77.04, 0.78],
  [-23.55, -46.63, 0.98], [-22.91, -43.17, 0.88], [-19.92, -43.94, 0.72],
  [-15.79, -47.88, 0.66], [-12.97, -38.5, 0.66], [-30.03, -51.23, 0.7],
  [-34.6, -58.38, 0.92], [-34.9, -56.16, 0.64], [-33.45, -70.67, 0.82],
];

function drawGeoJsonPolygons(
  ctx: CanvasRenderingContext2D,
  geometry: GeoJSON.Geometry,
  width: number,
  height: number,
) {
  const drawRing = (ring: GeoJSON.Position[]) => {
    if (ring.length < 2) return;
    for (let i = 0; i < ring.length; i += 1) {
      const [lon, lat] = ring[i];
      const x = ((lon + 180) / 360) * width;
      const y = ((90 - lat) / 180) * height;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  };

  ctx.beginPath();
  if (geometry.type === "Polygon") {
    for (const ring of geometry.coordinates) drawRing(ring);
  } else if (geometry.type === "MultiPolygon") {
    for (const poly of geometry.coordinates) {
      for (const ring of poly) drawRing(ring);
    }
  }
}

function paintCityLightsChannel(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
) {
  // Paint smooth multi-radius urban light halos in the Blue channel
  ctx.save();
  ctx.globalCompositeOperation = "lighter";

  for (let i = 0; i < WORLD_CITIES.length; i += 1) {
    const [lat, lon, weight] = WORLD_CITIES[i];
    const cx = ((lon + 180) / 360) * width;
    const cy = ((90 - lat) / 180) * height;
    const cosLat = Math.max(0.28, Math.cos((lat * Math.PI) / 180));
    const rx = (width / 360) * (1.35 + weight * 1.45) / cosLat;
    const ry = (height / 180) * (1.35 + weight * 1.45);

    // Soft regional metro halo
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, `rgba(0, 0, 255, ${(0.72 * weight).toFixed(2)})`);
    grad.addColorStop(0.28, `rgba(0, 0, 255, ${(0.34 * weight).toFixed(2)})`);
    grad.addColorStop(0.65, `rgba(0, 0, 255, ${(0.1 * weight).toFixed(2)})`);
    grad.addColorStop(1, "rgba(0, 0, 255, 0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Deterministic satellite town sub-sparks around each metro
    const subCount = Math.round(4 + weight * 7);
    for (let s = 0; s < subCount; s += 1) {
      const seed = (i * 37 + s * 17) * 2654435761;
      const angle = ((seed >>> 0) % 360) * (Math.PI / 180);
      const dist = (0.18 + (((seed >>> 8) % 100) / 100) * 0.65);
      const sx = cx + Math.cos(angle) * rx * dist;
      const sy = cy + Math.sin(angle) * ry * dist;
      const sr = (width / 4096) * (2.2 + ((seed >>> 16) % 10) * 0.25);

      const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr);
      sg.addColorStop(0, `rgba(0, 0, 255, ${(0.55 * weight).toFixed(2)})`);
      sg.addColorStop(1, "rgba(0, 0, 255, 0)");
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Fast initial 2048x1024 Earth texture from inline 110m path (zero async wait).
 * Channels:
 *  R = crisp land mask
 *  G = soft coastal continental shelf glow
 *  B = smooth real-world metropolitan night lights
 */
export function buildInitialEarthTexture(maxAnisotropy = 4): THREE.CanvasTexture {
  const width = 2048;
  const height = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = "rgb(0, 0, 0)";
    ctx.fillRect(0, 0, width, height);

    const path = new Path2D(WORLD_LAND_PATH);
    ctx.save();
    ctx.scale(width / 360, height / 180);
    ctx.fillStyle = "rgb(255, 0, 0)";
    ctx.fill(path);

    // Subtle soft coastal shelf band in Green channel
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = "rgb(0, 140, 0)";
    ctx.lineWidth = 0.6;
    ctx.lineJoin = "round";
    ctx.stroke(path);
    ctx.restore();

    paintCityLightsChannel(ctx, width, height);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Converts a GeoJSON MultiLineString into crisp 3D GPU LineSegments hugging Earth's curvature.
 * Subdivides chords longer than ~2° so zoomed-in lines never clip beneath the sphere.
 */
function buildSphereLines(
  multiLine: GeoJSON.MultiLineString,
  radius: number,
): THREE.BufferGeometry {
  const coords: number[] = [];

  for (const line of multiLine.coordinates) {
    for (let i = 0; i < line.length - 1; i += 1) {
      const [lon1, lat1] = line[i];
      const [lon2, lat2] = line[i + 1];

      // Skip antimeridian jumps or polar seam lines
      if (Math.abs(lon2 - lon1) > 170) continue;
      if (Math.abs(lat1) > 89.6 && Math.abs(lat2) > 89.6) continue;

      const span = Math.hypot(lon2 - lon1, lat2 - lat1);
      const steps = span > 2.2 ? Math.min(12, Math.ceil(span / 2.0)) : 1;

      let prev = geodeticToVec3(lat1, lon1, radius);
      for (let s = 1; s <= steps; s += 1) {
        const t = s / steps;
        const cur = geodeticToVec3(
          lat1 + (lat2 - lat1) * t,
          lon1 + (lon2 - lon1) * t,
          radius,
        );
        coords.push(prev.x, prev.y, prev.z, cur.x, cur.y, cur.z);
        prev = cur;
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(coords, 3));
  return geometry;
}

export type HighResEarthAssets = {
  texture: THREE.CanvasTexture;
  coastGeometry: THREE.BufferGeometry;
  borderGeometry: THREE.BufferGeometry;
};

/**
 * Asynchronously loads Natural Earth 50m TopoJSON (`world-atlas/countries-50m.json`)
 * and builds:
 * - 4096×2048 crisp land mask + coastal shelf + real metro night-lights texture
 * - 3D GPU vector coastlines (infinitely sharp at any zoom)
 * - 3D GPU vector national borders
 */
export async function loadHighResEarthAssets(
  maxAnisotropy = 8,
): Promise<HighResEarthAssets> {
  const [{ feature, mesh }, mod] = await Promise.all([
    import("topojson-client"),
    import("world-atlas/countries-50m.json"),
  ]);
  const topo = (mod.default ?? mod) as unknown as Topology<{
    countries: GeometryCollection;
    land: GeometryCollection;
  }>;

  const landFc = feature(topo, topo.objects.land);
  const coastLines = mesh(topo, topo.objects.countries, (a, b) => a === b);
  const borderLines = mesh(topo, topo.objects.countries, (a, b) => a !== b);

  // Build 4096x2048 high-resolution land + shelf + city-lights texture
  const width = 4096;
  const height = 2048;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = "rgb(0, 0, 0)";
    ctx.fillRect(0, 0, width, height);

    // Pass 1: crisp land fill into Red channel
    ctx.fillStyle = "rgb(255, 0, 0)";
    for (const f of landFc.features) {
      if (!f.geometry) continue;
      drawGeoJsonPolygons(ctx, f.geometry, width, height);
      ctx.fill();
    }

    // Pass 2: soft continental shelf glow into Green channel
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = "rgb(0, 120, 0)";
    ctx.lineWidth = 5.5;
    ctx.lineJoin = "round";
    for (const f of landFc.features) {
      if (!f.geometry) continue;
      drawGeoJsonPolygons(ctx, f.geometry, width, height);
      ctx.stroke();
    }
    ctx.restore();

    // Pass 3: smooth metropolitan night lights into Blue channel
    paintCityLightsChannel(ctx, width, height);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.needsUpdate = true;

  const coastGeometry = buildSphereLines(coastLines, GLOBE_RADIUS + 0.0012);
  const borderGeometry = buildSphereLines(borderLines, GLOBE_RADIUS + 0.0008);

  return { texture, coastGeometry, borderGeometry };
}
