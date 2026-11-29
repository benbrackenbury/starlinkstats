"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { formatCount, formatUtcStamp } from "@/lib/format";
import {
  buildInitialEarthTexture,
  loadHighResEarthAssets,
} from "@/lib/earthGeometry";
import {
  formatLat,
  formatLon,
  samplePositions,
  satrecFromOmm,
  SHELLS,
  type GroundTrack,
  type ShellId,
} from "@/lib/groundTracks";
import {
  eciToEcf,
  gstime,
  jday,
  propagate,
  shadowFraction,
  sunPos,
  type SatRec,
} from "@/lib/sgp4";
import {
  altitudeToGlobeRadius,
  buildShellSwarm,
  coverageFootprintPoints,
  EARTH_RADIUS_KM,
  geodeticToVec3,
  GLOBE_RADIUS,
  sunDirectionVec3,
  swarmPositionAt,
  telemetryFromSatrec,
  type SatelliteTelemetry,
} from "@/lib/orbital3d";
import {
  evaluateLookFromEcf,
  expandCompactOmm,
  footprintRadiusKm,
  observerGeodetic,
  observerSunElevationDeg,
  propagateSatelliteWithLook,
  satelliteMetaFromOmm,
  skyConditionFromSunEl,
  type CompactSatTuple,
  type ObserverLocation,
  type ObserverLookMetrics,
  type OverheadSatelliteSnapshot,
  type SatelliteMeta,
  type SkyFilterMode,
} from "@/lib/observer";
import { pressProps } from "@/lib/press";

export type CameraPreset =
  | "global"
  | "polar"
  | "americas"
  | "europe"
  | "asia"
  | "observer"
  | "follow";

export type GlobeProps = {
  tracks: GroundTrack[];
  shellCounts: Partial<Record<ShellId, number>>;
  shellAltitudes?: Partial<Record<ShellId, number>>;
  shells: Record<ShellId, boolean>;
  constellationSats: CompactSatTuple[];
  overheadSats: CompactSatTuple[];
  selectedId: number | null;
  selectedMeta: SatelliteMeta | null;
  onSelect: (meta: SatelliteMeta | null) => void;
  onToggleShell: (shell: ShellId) => void;
  paused: boolean;
  onTogglePause: () => void;
  drawerOpen: boolean;
  observer: ObserverLocation | null;
  skyMode: SkyFilterMode;
  onSkyModeChange: (mode: SkyFilterMode) => void;
  showServiceBeams: boolean;
  showServiceCone: boolean;
  flyToObserverSignal: number;
  locating: boolean;
  onLocateMe: () => void;
  onOpenMySky: () => void;
  liveRef?: React.MutableRefObject<Record<number, SatelliteTelemetry>>;
  onTick?: (live: Record<number, SatelliteTelemetry>, simDate: Date) => void;
  onOverheadTick?: (
    snapshots: OverheadSatelliteSnapshot[],
    sunElDeg: number | null,
  ) => void;
  topRightExtra?: React.ReactNode;
};

type ThemePalette = {
  isLight: boolean;
  oceanDay: THREE.Color;
  oceanNight: THREE.Color;
  landDay: THREE.Color;
  landNight: THREE.Color;
  coast: THREE.Color;
  border: THREE.Color;
  shelf: THREE.Color;
  grid: THREE.Color;
  rim: THREE.Color;
  nightLight: THREE.Color;
  shellColors: Record<ShellId, THREE.Color>;
  gimbal: THREE.Color;
  serving: THREE.Color;
  servingPrimary: THREE.Color;
  sunlit: THREE.Color;
};

type LivePoolEntry = {
  meta: SatelliteMeta;
  satrec: SatRec;
  isOverhead: boolean;
  isFeatured: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  altKm: number;
  sunlit: boolean;
  valid: boolean;
  alpha: number;
  look: ObserverLookMetrics | null;
  serveRank: number | null;
};

type HoveredSatInfo = {
  meta: SatelliteMeta;
  look: ObserverLookMetrics | null;
  serveRank: number | null;
};

const SPEED_OPTIONS = [1, 20, 60] as const;
const EARTH_ROT_RAD_PER_SEC = 7.292115e-5;

const PRESET_ANGLES: Record<
  Exclude<CameraPreset, "follow" | "observer">,
  { lat: number; lon: number; dist: number; label: string }
> = {
  global: { lat: 22, lon: -24, dist: 3.15, label: "Global" },
  polar: { lat: 79, lon: 15, dist: 2.95, label: "North Pole" },
  americas: { lat: 32, lon: -94, dist: 2.5, label: "Americas" },
  europe: { lat: 48, lon: 9, dist: 2.25, label: "Europe" },
  asia: { lat: 28, lon: 112, dist: 2.5, label: "Asia-Pacific" },
};

const SHELL_LABEL: Record<ShellId, string> = {
  "43": "43°",
  "53": "53°",
  "70": "70°",
  "97": "97°",
};

function readThemePalette(): ThemePalette {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const isLight =
    root.dataset.theme === "light" ||
    (!root.dataset.theme &&
      !window.matchMedia("(prefers-color-scheme: dark)").matches);

  const readHex = (name: string, fallback: string) => {
    const val = cs.getPropertyValue(name).trim();
    try {
      return new THREE.Color(val || fallback);
    } catch {
      return new THREE.Color(fallback);
    }
  };

  if (isLight) {
    return {
      isLight: true,
      oceanDay: new THREE.Color("#dbe7f4"),
      oceanNight: new THREE.Color("#afc3d9"),
      landDay: new THREE.Color("#f8fafc"),
      landNight: new THREE.Color("#8ea6c0"),
      coast: new THREE.Color("#334155"),
      border: new THREE.Color("#64748b"),
      shelf: new THREE.Color("#93c5fd"),
      grid: new THREE.Color("#64748b"),
      rim: new THREE.Color("#2563eb"),
      nightLight: new THREE.Color("#f59e0b"),
      gimbal: new THREE.Color("#64748b"),
      serving: new THREE.Color("#059669"),
      servingPrimary: new THREE.Color("#047857"),
      sunlit: new THREE.Color("#d97706"),
      shellColors: {
        "43": readHex("--shell-43", "#c25e0a"),
        "53": readHex("--shell-53", "#0f766e"),
        "70": readHex("--shell-70", "#0369a1"),
        "97": readHex("--shell-97", "#7e22ce"),
      },
    };
  }

  return {
    isLight: false,
    oceanDay: new THREE.Color("#0c1d34"),
    oceanNight: new THREE.Color("#050a14"),
    landDay: new THREE.Color("#1f3b5c"),
    landNight: new THREE.Color("#0d182b"),
    coast: new THREE.Color("#60a5fa"),
    border: new THREE.Color("#64748b"),
    shelf: new THREE.Color("#38bdf8"),
    grid: new THREE.Color("#38bdf8"),
    rim: new THREE.Color("#38bdf8"),
    nightLight: new THREE.Color("#fbbf24"),
    gimbal: new THREE.Color("#38bdf8"),
    serving: new THREE.Color("#34d399"),
    servingPrimary: new THREE.Color("#6ee7b7"),
    sunlit: new THREE.Color("#fbbf24"),
    shellColors: {
      "43": readHex("--shell-43", "#f59e42"),
      "53": readHex("--shell-53", "#34d399"),
      "70": readHex("--shell-70", "#38bdf8"),
      "97": readHex("--shell-97", "#c084fc"),
    },
  };
}

const EARTH_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;

  void main() {
    vUv = uv;
    vLocalPos = normalize(position);
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vNormalWorld = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const EARTH_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uSunDir;
  uniform float uShowTerminator;
  uniform float uIsLightMode;
  uniform float uZoomDetail;
  uniform vec3 uOceanDay;
  uniform vec3 uOceanNight;
  uniform vec3 uLandDay;
  uniform vec3 uLandNight;
  uniform vec3 uShelfColor;
  uniform vec3 uGridColor;
  uniform vec3 uRimColor;
  uniform vec3 uNightLightColor;

  varying vec2 vUv;
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;

  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float noise3(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);

    return mix(
      mix(
        mix(hash31(i + vec3(0, 0, 0)), hash31(i + vec3(1, 0, 0)), f.x),
        mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x),
        f.y
      ),
      mix(
        mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x),
        mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x),
        f.y
      ),
      f.z
    );
  }

  float fbm3(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise3(p);
      p = p * 2.07 + vec3(17.1, 31.7, 11.3);
      a *= 0.5;
    }
    return v;
  }

  float gridLine(float coord, float stepDeg, float widthPx) {
    float scaled = coord / stepDeg;
    float dist = abs(fract(scaled - 0.5) - 0.5);
    float fw = max(fwidth(scaled), 0.0001);
    return 1.0 - smoothstep(0.0, fw * widthPx, dist);
  }

  void main() {
    vec4 data = texture2D(uMap, vUv);
    float landRaw = data.r;
    float landFw = max(fwidth(landRaw), 0.02);
    float land = smoothstep(0.5 - landFw, 0.5 + landFw, landRaw);
    float shelf = data.g * (1.0 - land);
    float cityGlow = data.b * land;

    vec3 n = normalize(vNormalWorld);
    vec3 sun = normalize(uSunDir);
    float ndotl = dot(n, sun);

    float dayFactor = mix(1.0, smoothstep(-0.18, 0.22, ndotl), uShowTerminator);
    float hemiLight = 0.8 + 0.2 * clamp(ndotl * 0.5 + 0.5, 0.0, 1.0);

    float relief = fbm3(vLocalPos * 14.0);
    float fineRelief = fbm3(vLocalPos * 42.0);
    float terrainShade = mix(0.88, 1.14, relief * 0.72 + fineRelief * 0.28);
    float oceanShade = mix(0.92, 1.08, relief);

    vec3 ocean = mix(uOceanNight, uOceanDay * hemiLight, dayFactor) * oceanShade;
    vec3 landCol = mix(uLandNight, uLandDay * hemiLight, dayFactor) * terrainShade;

    ocean = mix(ocean, uShelfColor, shelf * (uIsLightMode > 0.5 ? 0.16 : 0.14) * mix(0.35, 1.0, dayFactor));

    vec3 color = mix(ocean, landCol, land);

    vec3 halfVec = normalize(sun + normalize(vViewDir));
    float spec = pow(max(dot(n, halfVec), 0.0), 42.0) * (1.0 - land) * dayFactor;
    color += vec3(0.45, 0.74, 0.96) * spec * (uIsLightMode > 0.5 ? 0.14 : 0.22);

    float latDeg = asin(clamp(vLocalPos.y, -1.0, 1.0)) * 57.2957795;
    float lonDeg = atan(-vLocalPos.z, vLocalPos.x) * 57.2957795;
    float polarFade = smoothstep(87.0, 74.0, abs(latDeg));
    float majorLat = gridLine(latDeg, 15.0, 1.15);
    float majorLon = gridLine(lonDeg, 15.0, 1.15) * polarFade;
    float minorLat = gridLine(latDeg, 5.0, 1.0) * uZoomDetail;
    float minorLon = gridLine(lonDeg, 5.0, 1.0) * polarFade * uZoomDetail;

    float majorGrid = max(majorLat, majorLon);
    float minorGrid = max(minorLat, minorLon);
    float gridAlpha = majorGrid * (uIsLightMode > 0.5 ? 0.14 : 0.13) +
                      minorGrid * (uIsLightMode > 0.5 ? 0.07 : 0.06);
    color = mix(color, uGridColor, clamp(gridAlpha, 0.0, 0.3));

    float nightMask = (1.0 - dayFactor) * uShowTerminator;
    float warmCore = pow(clamp(cityGlow, 0.0, 1.0), 1.25);
    float spark = smoothstep(0.38, 0.86, fineRelief);
    float lightIntensity = warmCore * (0.65 + 0.55 * spark) * nightMask;
    vec3 cityTint = mix(uNightLightColor, vec3(1.0, 0.95, 0.8), smoothstep(0.45, 0.95, warmCore));
    color += cityTint * lightIntensity * (uIsLightMode > 0.5 ? 0.35 : 0.95);

    float twilight = exp(-pow(ndotl * 6.8, 2.0)) * uShowTerminator;
    vec3 twilightTint = uIsLightMode > 0.5 ? vec3(0.86, 0.52, 0.26) : vec3(0.98, 0.48, 0.2);
    color += twilightTint * twilight * (uIsLightMode > 0.5 ? 0.1 : 0.22);

    float fresnel = pow(1.0 - max(dot(n, normalize(vViewDir)), 0.0), 3.3);
    float limbSun = mix(0.35, 1.0, dayFactor);
    color += uRimColor * fresnel * limbSun * (uIsLightMode > 0.5 ? 0.22 : 0.42);

    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

const ATMOS_VERT = /* glsl */ `
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vNormalWorld = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const ATMOS_FRAG = /* glsl */ `
  uniform vec3 uRimColor;
  uniform vec3 uSunDir;
  uniform float uShowTerminator;
  uniform float uIntensity;

  varying vec3 vNormalWorld;
  varying vec3 vViewDir;

  void main() {
    float ndotv = dot(normalize(vNormalWorld), normalize(vViewDir));
    float rim = pow(clamp(0.68 - ndotv, 0.0, 1.0), 3.0);
    float sunFactor = mix(1.0, smoothstep(-0.35, 0.45, dot(normalize(vNormalWorld), normalize(uSunDir))), uShowTerminator);
    float alpha = rim * (0.28 + 0.72 * sunFactor) * uIntensity;
    gl_FragColor = vec4(uRimColor, alpha);
  }
`;

const SAT_POINTS_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aSize;
  varying vec3 vColor;
  varying float vAlpha;

  uniform float uPixelRatio;

  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    gl_PointSize = aAlpha > 0.01 ? (aSize * uPixelRatio * (2.8 / max(1.1, -mvPos.z))) : 0.0;
  }
`;

const SAT_POINTS_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.01) discard;
    vec2 c = gl_PointCoord - vec2(0.5);
    float d = length(c);
    if (d > 0.5) discard;
    float core = smoothstep(0.5, 0.07, d);
    gl_FragColor = vec4(vColor, core * vAlpha);
  }
`;

function isOccludedByEarth(
  camX: number,
  camY: number,
  camZ: number,
  px: number,
  py: number,
  pz: number,
): boolean {
  const dx = px - camX;
  const dy = py - camY;
  const dz = pz - camZ;
  const lenSq = dx * dx + dy * dy + dz * dz;
  if (lenSq < 1e-6) return false;
  const t = Math.max(0, Math.min(1, -(camX * dx + camY * dy + camZ * dz) / lenSq));
  const qx = camX + t * dx;
  const qy = camY + t * dy;
  const qz = camZ + t * dz;
  return qx * qx + qy * qy + qz * qz < GLOBE_RADIUS * GLOBE_RADIUS * 0.975;
}

export function OrbitalGlobe({
  tracks,
  shellCounts,
  shellAltitudes,
  shells,
  constellationSats,
  overheadSats,
  selectedId,
  selectedMeta,
  onSelect,
  onToggleShell,
  paused,
  onTogglePause,
  drawerOpen,
  observer,
  skyMode,
  onSkyModeChange,
  showServiceBeams,
  showServiceCone,
  flyToObserverSignal,
  locating,
  onLocateMe,
  onOpenMySky,
  liveRef,
  onTick,
  onOverheadTick,
  topRightExtra,
}: GlobeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [webglError, setWebglError] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEED_OPTIONS)[number]>(1);
  const [preset, setPreset] = useState<CameraPreset>("global");
  const [showSwarm, setShowSwarm] = useState(true);
  const [showTerminator, setShowTerminator] = useState(true);
  const [showFootprint, setShowFootprint] = useState(true);
  const [hoveredInfo, setHoveredInfo] = useState<HoveredSatInfo | null>(null);
  const [selectedTelemetry, setSelectedTelemetry] =
    useState<SatelliteTelemetry | null>(null);
  const [selectedLook, setSelectedLook] = useState<ObserverLookMetrics | null>(
    null,
  );
  const [selectedServeRank, setSelectedServeRank] = useState<number | null>(
    null,
  );
  const [hudCounts, setHudCounts] = useState<{
    serving: number;
    visible: number;
    sunlit: number;
    isDark: boolean;
  }>({ serving: 0, visible: 0, sunlit: 0, isDark: false });
  const [clockText, setClockText] = useState<string>("Syncing SGP4…");
  const [simOffsetMs, setSimOffsetMs] = useState(0);

  // Refs synced to animation loop
  const shellsRef = useRef(shells);
  shellsRef.current = shells;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const selectedMetaRef = useRef(selectedMeta);
  selectedMetaRef.current = selectedMeta;
  const hoveredIdRef = useRef<number | null>(null);
  hoveredIdRef.current = hoveredInfo?.meta.catalogId ?? null;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const showSwarmRef = useRef(showSwarm);
  showSwarmRef.current = showSwarm;
  const showTerminatorRef = useRef(showTerminator);
  showTerminatorRef.current = showTerminator;
  const showFootprintRef = useRef(showFootprint);
  showFootprintRef.current = showFootprint;
  const skyModeRef = useRef(skyMode);
  skyModeRef.current = skyMode;
  const showServiceBeamsRef = useRef(showServiceBeams);
  showServiceBeamsRef.current = showServiceBeams;
  const showServiceConeRef = useRef(showServiceCone);
  showServiceConeRef.current = showServiceCone;
  const presetRef = useRef<CameraPreset>(preset);
  presetRef.current = preset;
  const drawerOpenRef = useRef(drawerOpen);
  drawerOpenRef.current = drawerOpen;
  const observerRef = useRef(observer);
  observerRef.current = observer;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onTickRef = useRef(onTick);
  onTickRef.current = onTick;
  const onOverheadTickRef = useRef(onOverheadTick);
  onOverheadTickRef.current = onOverheadTick;

  const camStateRef = useRef({
    lat: PRESET_ANGLES.global.lat,
    lon: PRESET_ANGLES.global.lon,
    dist: PRESET_ANGLES.global.dist,
    targetLat: PRESET_ANGLES.global.lat,
    targetLon: PRESET_ANGLES.global.lon,
    targetDist: PRESET_ANGLES.global.dist,
    shiftPx: 0,
    autoSpin: true,
    dragging: false,
    lastX: 0,
    lastY: 0,
    movedPx: 0,
    viewportW: 1200,
    viewportH: 800,
  });

  const simTimeRef = useRef({
    currentMs: Date.now(),
    lastFramePerf: 0,
  });

  // 12 featured SGP4 satrecs
  const satrecs = useMemo(
    () =>
      tracks.map((track) => ({
        track,
        meta: satelliteMetaFromOmm(track.omm),
        satrec: satrecFromOmm(track.omm),
      })),
    [tracks],
  );

  // Instant procedural fallback swarm until real CelesTrak catalog loads
  const fallbackSwarm = useMemo(
    () => buildShellSwarm(shellCounts, 1800, shellAltitudes),
    [shellCounts, shellAltitudes],
  );

  // Representative constellation altitude for observer service-cone rings
  const referenceAltKm = useMemo(() => {
    const vals = Object.values(shellAltitudes ?? {}).filter(
      (v): v is number => typeof v === "number" && Number.isFinite(v),
    );
    if (vals.length === 0) return 475;
    const sorted = [...vals].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }, [shellAltitudes]);
  const referenceAltKmRef = useRef(referenceAltKm);
  referenceAltKmRef.current = referenceAltKm;

  // Unified real SGP4 constellation + overhead satellite pool
  const livePoolRef = useRef<LivePoolEntry[]>([]);
  const livePoolVersionRef = useRef(0);

  useEffect(() => {
    const map = new Map<number, LivePoolEntry>();
    const featuredIds = new Set(tracks.map((t) => t.catalogId));

    // Add overhead sats first (marked as isOverhead=true for high-frequency updates)
    for (const tuple of overheadSats) {
      const omm = expandCompactOmm(tuple);
      const meta = satelliteMetaFromOmm(omm);
      try {
        map.set(meta.catalogId, {
          meta,
          satrec: satrecFromOmm(omm),
          isOverhead: true,
          isFeatured: featuredIds.has(meta.catalogId),
          px: 0,
          py: 0,
          pz: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          altKm: referenceAltKmRef.current,
          sunlit: true,
          valid: false,
          alpha: 0,
          look: null,
          serveRank: null,
        });
      } catch {
        /* ignore invalid GP */
      }
    }

    // Add global real constellation sats
    for (const tuple of constellationSats) {
      const catId = tuple[1];
      if (map.has(catId)) continue;
      const omm = expandCompactOmm(tuple);
      const meta = satelliteMetaFromOmm(omm);
      try {
        map.set(meta.catalogId, {
          meta,
          satrec: satrecFromOmm(omm),
          isOverhead: false,
          isFeatured: featuredIds.has(meta.catalogId),
          px: 0,
          py: 0,
          pz: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          altKm: referenceAltKmRef.current,
          sunlit: true,
          valid: false,
          alpha: 0,
          look: null,
          serveRank: null,
        });
      } catch {
        /* ignore invalid GP */
      }
    }

    livePoolRef.current = [...map.values()];
    livePoolVersionRef.current += 1;
  }, [constellationSats, overheadSats, tracks]);

  // Active selected satrec (works for ANY satellite in the catalog)
  const selectedSatrec = useMemo(
    () => (selectedMeta ? satrecFromOmm(selectedMeta.omm) : null),
    [selectedMeta],
  );
  const selectedSatrecRef = useRef<SatRec | null>(selectedSatrec);
  selectedSatrecRef.current = selectedSatrec;

  const flyToObserver = useCallback(() => {
    const obs = observerRef.current;
    if (!obs) return;
    setPreset("observer");
    camStateRef.current.autoSpin = false;
    camStateRef.current.targetLat = Math.max(-72, Math.min(72, obs.lat));
    camStateRef.current.targetLon = obs.lon;
    camStateRef.current.targetDist = 1.92;
  }, []);

  const applyCameraPreset = useCallback(
    (next: CameraPreset) => {
      if (next === "observer") {
        flyToObserver();
        return;
      }
      setPreset(next);
      if (next === "follow") {
        camStateRef.current.autoSpin = false;
        camStateRef.current.targetDist = 2.2;
        return;
      }
      const cfg = PRESET_ANGLES[next];
      camStateRef.current.targetLat = cfg.lat;
      camStateRef.current.targetLon = cfg.lon;
      camStateRef.current.targetDist = cfg.dist;
      camStateRef.current.autoSpin = next === "global";
    },
    [flyToObserver],
  );

  // Fly to observer when triggered externally (Locate Me / Fly to Pin / skyMode change)
  useEffect(() => {
    if (flyToObserverSignal > 0 && observer) {
      flyToObserver();
    }
  }, [flyToObserverSignal, observer, flyToObserver]);

  const zoomBy = useCallback((delta: number) => {
    const cam = camStateRef.current;
    cam.targetDist = Math.max(1.28, Math.min(4.6, cam.targetDist + delta));
  }, []);

  const resetTime = useCallback(() => {
    simTimeRef.current.currentMs = Date.now();
    setSpeed(1);
    setSimOffsetMs(0);
  }, []);

  // Center smoothly when a new individual satellite is selected
  useEffect(() => {
    if (!selectedMeta || !selectedSatrec) {
      if (presetRef.current === "follow") setPreset("global");
      setSelectedTelemetry(null);
      setSelectedLook(null);
      setSelectedServeRank(null);
      return;
    }
    const nowSim = new Date(simTimeRef.current.currentMs);
    const res = propagateSatelliteWithLook(selectedSatrec, nowSim, observerRef.current);
    if (res) {
      camStateRef.current.targetLat = Math.max(-72, Math.min(72, res.telemetry.lat));
      camStateRef.current.targetLon = res.telemetry.lon;
      camStateRef.current.targetDist = Math.min(camStateRef.current.targetDist, 2.28);
      camStateRef.current.autoSpin = false;
      setSelectedTelemetry(res.telemetry);
      setSelectedLook(res.look);
    }
  }, [selectedMeta, selectedSatrec]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reducedMotion) {
      camStateRef.current.autoSpin = false;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      setWebglError(true);
      return;
    }

    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const maxAniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());
    renderer.setPixelRatio(pixelRatio);
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 45);

    let palette = readThemePalette();

    // 1. Deep-space starfield
    const starCount = 950;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i += 1) {
      const u = ((i * 73856093) % 10000) / 10000;
      const v = ((i * 19349663) % 10000) / 10000;
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const r = 11 + ((i * 83492791) % 800) / 100;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi);
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    const starMat = new THREE.PointsMaterial({
      color: 0xcbd5e1,
      size: 0.048,
      transparent: true,
      opacity: palette.isLight ? 0.0 : 0.5,
      depthWrite: false,
    });
    const stars = new THREE.Points(starGeo, starMat);
    scene.add(stars);

    // 2. Earth sphere (instant 110m texture, upgraded async to 4K 50m + 3D vector coastlines/borders)
    let earthTexture = buildInitialEarthTexture(maxAniso);
    const earthUniforms = {
      uMap: { value: earthTexture },
      uSunDir: { value: new THREE.Vector3(1, 0.2, 0) },
      uShowTerminator: { value: 1.0 },
      uIsLightMode: { value: palette.isLight ? 1.0 : 0.0 },
      uZoomDetail: { value: 0.0 },
      uOceanDay: { value: palette.oceanDay.clone() },
      uOceanNight: { value: palette.oceanNight.clone() },
      uLandDay: { value: palette.landDay.clone() },
      uLandNight: { value: palette.landNight.clone() },
      uShelfColor: { value: palette.shelf.clone() },
      uGridColor: { value: palette.grid.clone() },
      uRimColor: { value: palette.rim.clone() },
      uNightLightColor: { value: palette.nightLight.clone() },
    };

    const earthGeo = new THREE.SphereGeometry(GLOBE_RADIUS, 96, 64);
    const earthMat = new THREE.ShaderMaterial({
      uniforms: earthUniforms,
      vertexShader: EARTH_VERT,
      fragmentShader: EARTH_FRAG,
    });
    const earthMesh = new THREE.Mesh(earthGeo, earthMat);
    scene.add(earthMesh);

    const coastMat = new THREE.LineBasicMaterial({
      color: palette.coast,
      transparent: true,
      opacity: palette.isLight ? 0.65 : 0.62,
    });
    const borderMat = new THREE.LineBasicMaterial({
      color: palette.border,
      transparent: true,
      opacity: 0.25,
    });
    let coastLinesMesh: THREE.LineSegments | null = null;
    let borderLinesMesh: THREE.LineSegments | null = null;

    let disposed = false;

    void loadHighResEarthAssets(maxAniso).then((assets) => {
      if (disposed) {
        assets.texture.dispose();
        assets.coastGeometry.dispose();
        assets.borderGeometry.dispose();
        return;
      }
      const prevTex = earthTexture;
      earthTexture = assets.texture;
      earthUniforms.uMap.value = earthTexture;
      prevTex.dispose();

      coastLinesMesh = new THREE.LineSegments(assets.coastGeometry, coastMat);
      borderLinesMesh = new THREE.LineSegments(assets.borderGeometry, borderMat);
      scene.add(coastLinesMesh);
      scene.add(borderLinesMesh);
    });

    // 3. Atmospheric Fresnel halo
    const atmosUniforms = {
      uRimColor: { value: palette.rim.clone() },
      uSunDir: { value: new THREE.Vector3(1, 0.2, 0) },
      uShowTerminator: { value: 1.0 },
      uIntensity: { value: palette.isLight ? 0.3 : 0.76 },
    };
    const atmosGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.095, 56, 36);
    const atmosMat = new THREE.ShaderMaterial({
      uniforms: atmosUniforms,
      vertexShader: ATMOS_VERT,
      fragmentShader: ATMOS_FRAG,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const atmosMesh = new THREE.Mesh(atmosGeo, atmosMat);
    scene.add(atmosMesh);

    // 4. Precision aerospace equatorial gimbal ring
    const gimbalPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 144; i += 1) {
      const a = (i / 144) * Math.PI * 2;
      gimbalPts.push(new THREE.Vector3(Math.cos(a) * 1.24, 0, Math.sin(a) * 1.24));
    }
    const gimbalGeo = new THREE.BufferGeometry().setFromPoints(gimbalPts);
    const gimbalMat = new THREE.LineBasicMaterial({
      color: palette.gimbal,
      transparent: true,
      opacity: palette.isLight ? 0.16 : 0.18,
    });
    const gimbalRing = new THREE.Line(gimbalGeo, gimbalMat);
    scene.add(gimbalRing);

    // 5. Dynamic Starlink satellite point cloud (instant procedural fallback -> real selectable SGP4 pool!)
    const MAX_POINTS = 2600;
    const ptsPositions = new Float32Array(MAX_POINTS * 3);
    const ptsColors = new Float32Array(MAX_POINTS * 3);
    const ptsAlphas = new Float32Array(MAX_POINTS);
    const ptsSizes = new Float32Array(MAX_POINTS);

    const ptsGeo = new THREE.BufferGeometry();
    ptsGeo.setAttribute("position", new THREE.BufferAttribute(ptsPositions, 3));
    ptsGeo.setAttribute("aColor", new THREE.BufferAttribute(ptsColors, 3));
    ptsGeo.setAttribute("aAlpha", new THREE.BufferAttribute(ptsAlphas, 1));
    ptsGeo.setAttribute("aSize", new THREE.BufferAttribute(ptsSizes, 1));
    ptsGeo.setDrawRange(0, fallbackSwarm.length);

    const ptsUniforms = {
      uPixelRatio: { value: pixelRatio },
    };
    const ptsMat = new THREE.ShaderMaterial({
      uniforms: ptsUniforms,
      vertexShader: SAT_POINTS_VERT,
      fragmentShader: SAT_POINTS_FRAG,
      transparent: true,
      depthWrite: false,
      blending: palette.isLight ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    const satPointCloud = new THREE.Points(ptsGeo, ptsMat);
    satPointCloud.frustumCulled = false;
    scene.add(satPointCloud);

    // 6. 12 Featured SGP4 tracked spacecraft
    const satGroup = new THREE.Group();
    scene.add(satGroup);

    type SatVisual = {
      track: GroundTrack;
      meta: SatelliteMeta;
      satrec: SatRec;
      orbitLine: THREE.Line;
      orbitMat: THREE.LineBasicMaterial;
      trailLine: THREE.Line;
      trailMat: THREE.LineBasicMaterial;
      futureLine: THREE.Line;
      futureMat: THREE.LineBasicMaterial;
      marker: THREE.Mesh;
      markerMat: THREE.MeshBasicMaterial;
      halo: THREE.Mesh;
      haloMat: THREE.MeshBasicMaterial;
      hitMesh: THREE.Mesh;
    };

    const markerGeo = new THREE.SphereGeometry(0.017, 16, 12);
    const haloGeo = new THREE.RingGeometry(0.024, 0.033, 24);
    const hitGeo = new THREE.SphereGeometry(0.068, 10, 8);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    const hitMeshes: THREE.Mesh[] = [];

    const satVisuals: SatVisual[] = satrecs.map(({ track, meta, satrec }) => {
      const color = palette.shellColors[track.shell];

      const orbitGeo = new THREE.BufferGeometry();
      const orbitMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.2,
      });
      const orbitLine = new THREE.Line(orbitGeo, orbitMat);
      satGroup.add(orbitLine);

      const trailGeo = new THREE.BufferGeometry();
      const trailMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.88,
      });
      const trailLine = new THREE.Line(trailGeo, trailMat);
      satGroup.add(trailLine);

      const futureGeo = new THREE.BufferGeometry();
      const futureMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.42,
      });
      const futureLine = new THREE.Line(futureGeo, futureMat);
      satGroup.add(futureLine);

      const markerMat = new THREE.MeshBasicMaterial({ color });
      const marker = new THREE.Mesh(markerGeo, markerMat);
      satGroup.add(marker);

      const haloMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.7,
        side: THREE.DoubleSide,
      });
      const halo = new THREE.Mesh(haloGeo, haloMat);
      satGroup.add(halo);

      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.userData = { meta };
      satGroup.add(hitMesh);
      hitMeshes.push(hitMesh);

      return {
        track,
        meta,
        satrec,
        orbitLine,
        orbitMat,
        trailLine,
        trailMat,
        futureLine,
        futureMat,
        marker,
        markerMat,
        halo,
        haloMat,
        hitMesh,
      };
    });

    // 7. Dynamic Selected Individual Satellite Visual Group (works for ANY of the 11,000+ sats!)
    const selOrbitMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.68,
    });
    const selOrbitLine = new THREE.Line(new THREE.BufferGeometry(), selOrbitMat);
    selOrbitLine.visible = false;
    scene.add(selOrbitLine);

    const selTrailMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.98,
    });
    const selTrailLine = new THREE.Line(new THREE.BufferGeometry(), selTrailMat);
    selTrailLine.visible = false;
    scene.add(selTrailLine);

    const selFutureMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.56,
    });
    const selFutureLine = new THREE.Line(new THREE.BufferGeometry(), selFutureMat);
    selFutureLine.visible = false;
    scene.add(selFutureLine);

    const selMarkerMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const selMarker = new THREE.Mesh(markerGeo, selMarkerMat);
    selMarker.visible = false;
    scene.add(selMarker);

    const selHaloMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
    });
    const selHalo = new THREE.Mesh(haloGeo, selHaloMat);
    selHalo.visible = false;
    scene.add(selHalo);

    const nadirMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
    });
    const nadirLine = new THREE.Line(new THREE.BufferGeometry(), nadirMat);
    nadirLine.visible = false;
    scene.add(nadirLine);

    const footprintMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
    });
    const footprintRing = new THREE.Line(new THREE.BufferGeometry(), footprintMat);
    footprintRing.visible = false;
    scene.add(footprintRing);

    const groundPinGeo = new THREE.SphereGeometry(0.014, 12, 10);
    const groundPinMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const groundPin = new THREE.Mesh(groundPinGeo, groundPinMat);
    groundPin.visible = false;
    scene.add(groundPin);

    // Line-of-sight beam from observer pin to selected individual satellite
    const selObsLinkMat = new THREE.LineBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.92,
    });
    const selObsLinkLine = new THREE.Line(new THREE.BufferGeometry(), selObsLinkMat);
    selObsLinkLine.visible = false;
    scene.add(selObsLinkLine);

    // 8. User Observer Beacon, 25° Serving Cone, 10° Horizon Ring & Live RF Downlink Beams
    const obsGroup = new THREE.Group();
    const obsPin = new THREE.Mesh(
      new THREE.SphereGeometry(0.017, 14, 12),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e }),
    );
    const obsRing = new THREE.Mesh(
      new THREE.RingGeometry(0.025, 0.04, 28),
      new THREE.MeshBasicMaterial({
        color: 0xf43f5e,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
      }),
    );
    obsGroup.add(obsPin, obsRing);
    obsGroup.visible = false;
    scene.add(obsGroup);

    const obsServeRingMat = new THREE.LineBasicMaterial({
      color: palette.serving,
      transparent: true,
      opacity: 0.72,
    });
    const obsServeRing = new THREE.Line(new THREE.BufferGeometry(), obsServeRingMat);
    obsServeRing.visible = false;
    scene.add(obsServeRing);

    const obsHorizonRingMat = new THREE.LineBasicMaterial({
      color: palette.rim,
      transparent: true,
      opacity: 0.32,
    });
    const obsHorizonRing = new THREE.Line(
      new THREE.BufferGeometry(),
      obsHorizonRingMat,
    );
    obsHorizonRing.visible = false;
    scene.add(obsHorizonRing);

    // Primary #1 serving beam + secondary serving / visible sightlines
    const primaryBeamMat = new THREE.LineBasicMaterial({
      color: palette.servingPrimary,
      transparent: true,
      opacity: 0.92,
    });
    const primaryBeamLine = new THREE.Line(
      new THREE.BufferGeometry(),
      primaryBeamMat,
    );
    primaryBeamLine.visible = false;
    scene.add(primaryBeamLine);

    const secondaryBeamsMat = new THREE.LineBasicMaterial({
      color: palette.serving,
      transparent: true,
      opacity: 0.42,
    });
    const secondaryBeamsLines = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      secondaryBeamsMat,
    );
    secondaryBeamsLines.visible = false;
    scene.add(secondaryBeamsLines);

    let lastObserverRingKey = "";

    const applyPalette = () => {
      palette = readThemePalette();
      earthUniforms.uIsLightMode.value = palette.isLight ? 1.0 : 0.0;
      earthUniforms.uOceanDay.value.copy(palette.oceanDay);
      earthUniforms.uOceanNight.value.copy(palette.oceanNight);
      earthUniforms.uLandDay.value.copy(palette.landDay);
      earthUniforms.uLandNight.value.copy(palette.landNight);
      earthUniforms.uShelfColor.value.copy(palette.shelf);
      earthUniforms.uGridColor.value.copy(palette.grid);
      earthUniforms.uRimColor.value.copy(palette.rim);
      earthUniforms.uNightLightColor.value.copy(palette.nightLight);

      coastMat.color.copy(palette.coast);
      coastMat.opacity = palette.isLight ? 0.68 : 0.65;
      borderMat.color.copy(palette.border);

      atmosUniforms.uRimColor.value.copy(palette.rim);
      atmosUniforms.uIntensity.value = palette.isLight ? 0.3 : 0.76;
      starMat.opacity = palette.isLight ? 0.0 : 0.5;
      gimbalMat.color.copy(palette.gimbal);
      gimbalMat.opacity = palette.isLight ? 0.16 : 0.18;

      ptsMat.blending = palette.isLight
        ? THREE.NormalBlending
        : THREE.AdditiveBlending;
      ptsMat.needsUpdate = true;

      obsServeRingMat.color.copy(palette.serving);
      obsHorizonRingMat.color.copy(palette.rim);
      primaryBeamMat.color.copy(palette.servingPrimary);
      secondaryBeamsMat.color.copy(palette.serving);

      for (const item of satVisuals) {
        const c = palette.shellColors[item.track.shell];
        item.orbitMat.color.copy(c);
        item.trailMat.color.copy(c);
        item.futureMat.color.copy(c);
        item.markerMat.color.copy(c);
        item.haloMat.color.copy(c);
      }
    };

    const themeMo = new MutationObserver(applyPalette);
    themeMo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-omarchy-theme", "data-omarchy-mode"],
    });
    const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");
    darkMedia.addEventListener("change", applyPalette);

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(240, Math.floor(rect.width));
      const h = Math.max(240, Math.floor(rect.height));
      camStateRef.current.viewportW = w;
      camStateRef.current.viewportH = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    // Unified picking: featured hit spheres + screen-space picking across ALL live Starlink satellites!
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const projVec = new THREE.Vector3();

    const pickSat = (clientX: number, clientY: number): HoveredSatInfo | null => {
      const rect = canvas.getBoundingClientRect();
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      pointerNdc.x = (localX / rect.width) * 2 - 1;
      pointerNdc.y = -(localY / rect.height) * 2 + 1;

      const camX = camera.position.x;
      const camY = camera.position.y;
      const camZ = camera.position.z;

      // 1. Check live real satellite pool first (so overhead/serving satellites take natural precision priority!)
      const pool = livePoolRef.current;
      let bestPoolEntry: LivePoolEntry | null = null;
      let bestScore = Infinity;
      const pickRadiusPx = 15;

      for (let i = 0; i < pool.length; i += 1) {
        const entry = pool[i];
        if (!entry.valid || entry.alpha < 0.08) continue;
        if (
          isOccludedByEarth(camX, camY, camZ, entry.px, entry.py, entry.pz)
        ) {
          continue;
        }
        projVec.set(entry.px, entry.py, entry.pz).project(camera);
        if (projVec.z < -1 || projVec.z > 1) continue;
        const sx = (projVec.x * 0.5 + 0.5) * rect.width;
        const sy = (-projVec.y * 0.5 + 0.5) * rect.height;
        const dist = Math.hypot(sx - localX, sy - localY);
        if (dist <= pickRadiusPx) {
          // Slight tie-break preference for serving/overhead craft
          const bonus = entry.look?.canServe
            ? -2.5
            : entry.isOverhead
              ? -1.2
              : 0;
          const score = dist + bonus;
          if (score < bestScore) {
            bestScore = score;
            bestPoolEntry = entry;
          }
        }
      }

      if (bestPoolEntry) {
        return {
          meta: bestPoolEntry.meta,
          look: bestPoolEntry.look,
          serveRank: bestPoolEntry.serveRank,
        };
      }

      // 2. Fallback raycast against the 12 featured tracked craft hit spheres
      raycaster.setFromCamera(pointerNdc, camera);
      const visibleHits = hitMeshes.filter((mesh) => mesh.visible);
      const hits = raycaster.intersectObjects(visibleHits, false);
      if (hits.length === 0) return null;
      const meta = hits[0].object.userData?.meta as SatelliteMeta | undefined;
      return meta ? { meta, look: null, serveRank: null } : null;
    };

    // Multi-touch pinch + pointer drag
    const activePointers = new Map<number, { x: number; y: number }>();
    let lastPinchDist: number | null = null;

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.pointerType === "mouse") return;
      activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      canvas.setPointerCapture(event.pointerId);

      const cam = camStateRef.current;
      if (activePointers.size === 1) {
        cam.dragging = true;
        cam.autoSpin = false;
        cam.lastX = event.clientX;
        cam.lastY = event.clientY;
        cam.movedPx = 0;
        lastPinchDist = null;
      } else if (activePointers.size === 2) {
        cam.dragging = false;
        const pts = [...activePointers.values()];
        lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const cam = camStateRef.current;
      if (activePointers.has(event.pointerId)) {
        activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      }

      if (activePointers.size === 2) {
        const pts = [...activePointers.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (lastPinchDist != null) {
          const delta = (lastPinchDist - dist) * 0.008;
          cam.targetDist = Math.max(1.28, Math.min(4.6, cam.targetDist + delta));
        }
        lastPinchDist = dist;
        return;
      }

      if (cam.dragging) {
        const dx = event.clientX - cam.lastX;
        const dy = event.clientY - cam.lastY;
        cam.lastX = event.clientX;
        cam.lastY = event.clientY;
        cam.movedPx += Math.hypot(dx, dy);
        const altitudeFactor = Math.max(0.2, (cam.dist - 1.0) / 2.0);
        const sensitivity = 0.24 * altitudeFactor;
        cam.targetLon -= dx * sensitivity;
        cam.targetLat = Math.max(-82, Math.min(82, cam.targetLat + dy * sensitivity));
        if (presetRef.current === "follow") setPreset("global");
        return;
      }

      const hit = pickSat(event.clientX, event.clientY);
      const nextId = hit?.meta.catalogId ?? null;
      if (nextId !== hoveredIdRef.current) {
        setHoveredInfo(hit);
        canvas.style.cursor = hit != null ? "pointer" : "grab";
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      activePointers.delete(event.pointerId);
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      if (activePointers.size < 2) lastPinchDist = null;

      const cam = camStateRef.current;
      if (cam.dragging && activePointers.size === 0) {
        cam.dragging = false;
        if (cam.movedPx < 6) {
          const hit = pickSat(event.clientX, event.clientY);
          onSelectRef.current(hit ? hit.meta : null);
        }
      }
    };

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const cam = camStateRef.current;
      const step =
        Math.sign(event.deltaY) * Math.min(0.26, Math.abs(event.deltaY) * 0.002);
      cam.targetDist = Math.max(1.28, Math.min(4.6, cam.targetDist + step));
    };

    const onDoubleClick = () => {
      const cam = camStateRef.current;
      cam.targetDist = cam.targetDist > 2.3 ? 1.88 : 3.15;
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("dblclick", onDoubleClick);

    let lastOrbitRefreshMs = -Infinity;
    let lastSelectedOrbitId: number | null = null;
    let lastSelectedOrbitMs = -Infinity;
    let lastPoolVersionSeen = -1;
    let poolCursor = 0;
    let lastOverheadEvalMs = -Infinity;
    let lastUiSyncPerf = 0;
    let frameId = 0;

    const rebuildFeaturedPaths = (simDate: Date) => {
      for (const item of satVisuals) {
        const periodMs = item.track.periodMin * 60_000;
        const ringSamples = samplePositions(
          item.satrec,
          new Date(simDate.getTime() - periodMs * 0.5),
          periodMs,
          84,
        );
        const ringPts = ringSamples.map((p) => {
          const v = geodeticToVec3(p.lat, p.lon, altitudeToGlobeRadius(p.altKm));
          return new THREE.Vector3(v.x, v.y, v.z);
        });
        item.orbitLine.geometry.dispose();
        item.orbitLine.geometry = new THREE.BufferGeometry().setFromPoints(ringPts);

        const trailSamples = samplePositions(
          item.satrec,
          new Date(simDate.getTime() - 15 * 60_000),
          15 * 60_000,
          24,
        );
        const trailPts = trailSamples.map((p) => {
          const v = geodeticToVec3(p.lat, p.lon, altitudeToGlobeRadius(p.altKm));
          return new THREE.Vector3(v.x, v.y, v.z);
        });
        item.trailLine.geometry.dispose();
        item.trailLine.geometry = new THREE.BufferGeometry().setFromPoints(trailPts);

        const futureSamples = samplePositions(item.satrec, simDate, 8 * 60_000, 14);
        const futurePts = futureSamples.map((p) => {
          const v = geodeticToVec3(p.lat, p.lon, altitudeToGlobeRadius(p.altKm));
          return new THREE.Vector3(v.x, v.y, v.z);
        });
        item.futureLine.geometry.dispose();
        item.futureLine.geometry = new THREE.BufferGeometry().setFromPoints(futurePts);
      }
      lastOrbitRefreshMs = simDate.getTime();
    };

    const rebuildSelectedPaths = (
      meta: SatelliteMeta,
      satrec: SatRec,
      simDate: Date,
    ) => {
      const periodMs = meta.periodMin * 60_000;
      const ringSamples = samplePositions(
        satrec,
        new Date(simDate.getTime() - periodMs * 0.5),
        periodMs,
        96,
      );
      selOrbitLine.geometry.dispose();
      selOrbitLine.geometry = new THREE.BufferGeometry().setFromPoints(
        ringSamples.map((p) => {
          const v = geodeticToVec3(p.lat, p.lon, altitudeToGlobeRadius(p.altKm));
          return new THREE.Vector3(v.x, v.y, v.z);
        }),
      );

      const trailSamples = samplePositions(
        satrec,
        new Date(simDate.getTime() - 15 * 60_000),
        15 * 60_000,
        28,
      );
      selTrailLine.geometry.dispose();
      selTrailLine.geometry = new THREE.BufferGeometry().setFromPoints(
        trailSamples.map((p) => {
          const v = geodeticToVec3(p.lat, p.lon, altitudeToGlobeRadius(p.altKm));
          return new THREE.Vector3(v.x, v.y, v.z);
        }),
      );

      const futureSamples = samplePositions(satrec, simDate, 8 * 60_000, 16);
      selFutureLine.geometry.dispose();
      selFutureLine.geometry = new THREE.BufferGeometry().setFromPoints(
        futureSamples.map((p) => {
          const v = geodeticToVec3(p.lat, p.lon, altitudeToGlobeRadius(p.altKm));
          return new THREE.Vector3(v.x, v.y, v.z);
        }),
      );

      lastSelectedOrbitId = meta.catalogId;
      lastSelectedOrbitMs = simDate.getTime();
    };

    const propagatePoolEntry = (
      entry: LivePoolEntry,
      simDate: Date,
      gmst: number,
      sunRsun: { x: number; y: number; z: number },
      obsRad: ReturnType<typeof observerGeodetic> | null,
      sunElDeg: number,
    ) => {
      const pv = propagate(entry.satrec, simDate);
      if (!pv?.position) {
        entry.valid = false;
        return;
      }
      const ecf = eciToEcf(pv.position, gmst);
      const rKm = Math.hypot(ecf.x, ecf.y, ecf.z);
      if (rKm < EARTH_RADIUS_KM * 0.9) {
        entry.valid = false;
        return;
      }
      const altKm = rKm - EARTH_RADIUS_KM;
      const rGlobe = altitudeToGlobeRadius(altKm);
      const k = rGlobe / rKm;

      entry.px = ecf.x * k;
      entry.py = ecf.z * k;
      entry.pz = -ecf.y * k;
      entry.altKm = altKm;
      entry.sunlit = shadowFraction(sunRsun, pv.position) < 1;
      entry.valid = true;

      if (pv.velocity) {
        const vRot = eciToEcf(pv.velocity, gmst);
        const vxEcf = vRot.x + EARTH_ROT_RAD_PER_SEC * ecf.y;
        const vyEcf = vRot.y - EARTH_ROT_RAD_PER_SEC * ecf.x;
        const vzEcf = vRot.z;
        entry.vx = vxEcf * k;
        entry.vy = vzEcf * k;
        entry.vz = -vyEcf * k;
      }

      if (obsRad) {
        entry.look = evaluateLookFromEcf(obsRad, ecf, altKm, entry.sunlit, sunElDeg);
      } else {
        entry.look = null;
        entry.serveRank = null;
      }
    };

    const animate = (perfNow: number) => {
      if (disposed) return;
      frameId = window.requestAnimationFrame(animate);

      const dtSec =
        simTimeRef.current.lastFramePerf > 0
          ? Math.min(0.1, (perfNow - simTimeRef.current.lastFramePerf) / 1000)
          : 0.016;
      simTimeRef.current.lastFramePerf = perfNow;

      const isPaused = pausedRef.current;
      const simDtSec = isPaused ? 0 : dtSec * speedRef.current;
      if (!isPaused) {
        if (
          speedRef.current === 1 &&
          Math.abs(simTimeRef.current.currentMs - Date.now()) < 2500
        ) {
          simTimeRef.current.currentMs = Date.now();
        } else {
          simTimeRef.current.currentMs += simDtSec * 1000;
        }
      }

      const simDate = new Date(simTimeRef.current.currentMs);
      const gmst = gstime(simDate);
      const sunEphemeris = sunPos(jday(simDate));
      const sunVec = sunDirectionVec3(simDate);
      earthUniforms.uSunDir.value.set(sunVec.x, sunVec.y, sunVec.z);
      atmosUniforms.uSunDir.value.set(sunVec.x, sunVec.y, sunVec.z);
      earthUniforms.uShowTerminator.value = showTerminatorRef.current ? 1.0 : 0.0;
      atmosUniforms.uShowTerminator.value = showTerminatorRef.current ? 1.0 : 0.0;

      const activeShells = shellsRef.current;
      const swarmOn = showSwarmRef.current;
      const obs = observerRef.current;
      const hasObs = Boolean(
        obs && Number.isFinite(obs.lat) && Number.isFinite(obs.lon),
      );
      const obsRad = hasObs && obs ? observerGeodetic(obs.lat, obs.lon) : null;
      const sunElDeg =
        hasObs && obs ? observerSunElevationDeg(obs.lat, obs.lon, simDate) : 10;
      const isDarkSky = sunElDeg <= -6;
      const mode: SkyFilterMode = hasObs ? skyModeRef.current : "all";

      // Update Real Satellite Pool OR fallback procedural swarm
      const pool = livePoolRef.current;
      const posAttr = ptsGeo.attributes.position as THREE.BufferAttribute;
      const colAttr = ptsGeo.attributes.aColor as THREE.BufferAttribute;
      const alphaAttr = ptsGeo.attributes.aAlpha as THREE.BufferAttribute;
      const sizeAttr = ptsGeo.attributes.aSize as THREE.BufferAttribute;

      const servingCandidates: LivePoolEntry[] = [];
      const visibleCandidates: LivePoolEntry[] = [];

      if (pool.length > 0) {
        const count = Math.min(pool.length, MAX_POINTS);
        const poolChanged = livePoolVersionRef.current !== lastPoolVersionSeen;
        const doFullOverheadEval =
          poolChanged || Math.abs(perfNow - lastOverheadEvalMs) > 150;

        if (poolChanged) {
          lastPoolVersionSeen = livePoolVersionRef.current;
          poolCursor = 0;
          // Initial full propagation so every satellite starts at exact SGP4 position
          for (let i = 0; i < count; i += 1) {
            propagatePoolEntry(
              pool[i],
              simDate,
              gmst,
              sunEphemeris.rsun,
              obsRad,
              sunElDeg,
            );
          }
          lastOverheadEvalMs = perfNow;
        } else {
          // 1. Smooth 60fps velocity advance for all valid entries
          if (simDtSec !== 0) {
            for (let i = 0; i < count; i += 1) {
              const e = pool[i];
              if (!e.valid) continue;
              e.px += e.vx * simDtSec;
              e.py += e.vy * simDtSec;
              e.pz += e.vz * simDtSec;
            }
          }

          // 2. Refresh all overhead satellites every ~150ms for rock-solid serving/visibility accuracy
          if (doFullOverheadEval) {
            lastOverheadEvalMs = perfNow;
            for (let i = 0; i < count; i += 1) {
              if (pool[i].isOverhead) {
                propagatePoolEntry(
                  pool[i],
                  simDate,
                  gmst,
                  sunEphemeris.rsun,
                  obsRad,
                  sunElDeg,
                );
              }
            }
          }

          // 3. Staggered SGP4 refresh for ~200 global non-overhead satellites per frame (~0.6ms/frame!)
          let updated = 0;
          let scanned = 0;
          while (updated < 200 && scanned < count) {
            const idx = poolCursor % count;
            poolCursor = (poolCursor + 1) % count;
            scanned += 1;
            if (!pool[idx].isOverhead) {
              propagatePoolEntry(
                pool[idx],
                simDate,
                gmst,
                sunEphemeris.rsun,
                obsRad,
                sunElDeg,
              );
              updated += 1;
            }
          }
        }

        // Rank serving candidates & collect visible candidates
        if (hasObs) {
          for (let i = 0; i < count; i += 1) {
            const e = pool[i];
            e.serveRank = null;
            if (!e.valid || !e.look) continue;
            if (e.look.canServe) servingCandidates.push(e);
            if (isDarkSky ? e.look.opticallyVisible : e.look.sunlitAboveMask) {
              visibleCandidates.push(e);
            }
          }
          servingCandidates.sort(
            (a, b) => (b.look?.serveScore ?? -1) - (a.look?.serveScore ?? -1),
          );
          for (let r = 0; r < servingCandidates.length; r += 1) {
            servingCandidates[r].serveRank = r + 1;
          }
          visibleCandidates.sort(
            (a, b) =>
              (b.look?.elevationDeg ?? -90) - (a.look?.elevationDeg ?? -90),
          );
        }

        // Write point cloud GPU attributes
        const selId = selectedIdRef.current;
        const hovId = hoveredIdRef.current;
        const baseSize = palette.isLight ? 4.8 : 5.4;

        for (let i = 0; i < count; i += 1) {
          const e = pool[i];
          const shellOn = activeShells[e.meta.shell];
          const isSel = selId === e.meta.catalogId;
          const isHov = hovId === e.meta.catalogId;
          const canServe = Boolean(e.look?.canServe);
          const isPrimary = e.serveRank === 1;
          const isOptVis = Boolean(
            isDarkSky ? e.look?.opticallyVisible : e.look?.sunlitAboveMask,
          );
          const aboveMask10 = Boolean(e.look?.aboveMask10);

          let visible = e.valid && (shellOn || isSel);
          if (mode === "all" && !swarmOn && !e.isOverhead && !isSel) {
            visible = false;
          }

          let alpha = 0;
          let size = baseSize;
          let col = palette.shellColors[e.meta.shell];

          if (visible) {
            if (mode === "serving") {
              if (canServe) {
                col = isPrimary ? palette.servingPrimary : palette.serving;
                alpha = isPrimary ? 1.0 : 0.94;
                size = isPrimary ? baseSize * 1.95 : baseSize * 1.45;
              } else if (aboveMask10) {
                alpha = palette.isLight ? 0.2 : 0.16;
                size = baseSize * 0.8;
              } else {
                alpha = swarmOn ? (palette.isLight ? 0.08 : 0.06) : 0;
                size = baseSize * 0.65;
              }
            } else if (mode === "visible") {
              if (isOptVis) {
                col = palette.sunlit;
                alpha = 0.98;
                size = baseSize * 1.55;
              } else if (canServe) {
                col = palette.serving;
                alpha = 0.84;
                size = baseSize * 1.28;
              } else if (aboveMask10) {
                alpha = 0.66;
                size = baseSize * 1.08;
              } else {
                alpha = swarmOn ? (palette.isLight ? 0.08 : 0.06) : 0;
                size = baseSize * 0.65;
              }
            } else {
              // Full constellation view (with subtle boost for serving sats when observer is set)
              if (hasObs && isPrimary) {
                col = palette.servingPrimary;
                alpha = 1.0;
                size = baseSize * 1.75;
              } else if (hasObs && canServe) {
                col = palette.serving;
                alpha = 0.92;
                size = baseSize * 1.28;
              } else {
                alpha = palette.isLight ? 0.72 : 0.78;
                size = baseSize;
              }
            }

            if (isHov) {
              alpha = 1.0;
              size = Math.max(size, baseSize * 1.8);
            }
            if (isSel) {
              alpha = 0; // Rendered via dedicated selected marker + halo
            }
          }

          e.alpha = alpha;
          posAttr.array[i * 3] = e.px;
          posAttr.array[i * 3 + 1] = e.py;
          posAttr.array[i * 3 + 2] = e.pz;
          colAttr.array[i * 3] = col.r;
          colAttr.array[i * 3 + 1] = col.g;
          colAttr.array[i * 3 + 2] = col.b;
          alphaAttr.array[i] = alpha;
          sizeAttr.array[i] = size;
        }
        ptsGeo.setDrawRange(0, count);
      } else {
        // Fallback procedural swarm while /api/constellation loads
        const swarmSec = simTimeRef.current.currentMs / 1000;
        const count = Math.min(fallbackSwarm.length, MAX_POINTS);
        const baseSize = palette.isLight ? 4.4 : 5.0;
        const baseAlpha = palette.isLight ? 0.72 : 0.8;
        for (let i = 0; i < count; i += 1) {
          const s = fallbackSwarm[i];
          const vis = swarmOn && activeShells[s.shell];
          alphaAttr.array[i] = vis ? baseAlpha : 0;
          sizeAttr.array[i] = baseSize;
          if (vis) {
            const p = swarmPositionAt(s, swarmSec);
            const c = palette.shellColors[s.shell];
            posAttr.array[i * 3] = p.x;
            posAttr.array[i * 3 + 1] = p.y;
            posAttr.array[i * 3 + 2] = p.z;
            colAttr.array[i * 3] = c.r;
            colAttr.array[i * 3 + 1] = c.g;
            colAttr.array[i * 3 + 2] = c.b;
          }
        }
        ptsGeo.setDrawRange(0, count);
      }
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
      sizeAttr.needsUpdate = true;

      if (Math.abs(simTimeRef.current.currentMs - lastOrbitRefreshMs) > 18_000) {
        rebuildFeaturedPaths(simDate);
      }

      // Propagate the 12 featured CelesTrak SGP4 satellites
      const nextLive: Record<number, SatelliteTelemetry> = {};
      const selId = selectedIdRef.current;
      const hovId = hoveredIdRef.current;
      const pulse = 1 + Math.sin(perfNow * 0.0045) * 0.22;
      const dimFeaturedForSkyMode = mode !== "all";

      for (const item of satVisuals) {
        const visible = activeShells[item.track.shell];
        const fix = telemetryFromSatrec(item.satrec, simDate);
        if (fix) nextLive[item.track.catalogId] = fix;

        const isSel = selId === item.track.catalogId;
        const isHov = hovId === item.track.catalogId;
        const dimmed = (selId != null && !isSel) || dimFeaturedForSkyMode;

        // When selected, the dedicated Selected Satellite Group draws the crisp full visuals
        item.orbitLine.visible = visible && !dimFeaturedForSkyMode && !isSel;
        item.trailLine.visible = visible && !dimFeaturedForSkyMode && !isSel;
        item.futureLine.visible = visible && !dimFeaturedForSkyMode && !isSel;
        item.marker.visible = visible && Boolean(fix) && !dimFeaturedForSkyMode && !isSel;
        item.halo.visible = visible && Boolean(fix) && !dimFeaturedForSkyMode && !isSel;
        item.hitMesh.visible = visible && Boolean(fix) && !dimFeaturedForSkyMode;

        item.orbitMat.opacity = dimmed ? 0.06 : isHov ? 0.42 : 0.18;
        item.trailMat.opacity = dimmed ? 0.14 : 0.85;
        item.futureMat.opacity = dimmed ? 0.1 : 0.4;

        if (fix && visible) {
          const r = altitudeToGlobeRadius(fix.altKm);
          const pos = geodeticToVec3(fix.lat, fix.lon, r);
          item.marker.position.set(pos.x, pos.y, pos.z);
          item.halo.position.set(pos.x, pos.y, pos.z);
          item.halo.lookAt(camera.position);
          item.hitMesh.position.set(pos.x, pos.y, pos.z);

          const scale = isHov ? 1.25 : 0.95;
          item.marker.scale.setScalar(scale);
          item.halo.scale.setScalar(1.08 * (isPaused || reducedMotion ? 1 : pulse));
          item.haloMat.opacity = dimmed ? 0.18 : 0.62;
        }
      }

      if (liveRef) liveRef.current = nextLive;

      // Dynamic Selected Individual Satellite visuals (works for ANY satellite!)
      let activeSelectedFix: SatelliteTelemetry | null = null;
      let activeSelectedLook: ObserverLookMetrics | null = null;
      let activeSelectedRank: number | null = null;

      const selMeta = selectedMetaRef.current;
      const selSatrec = selectedSatrecRef.current;

      if (selMeta && selSatrec) {
        const res = propagateSatelliteWithLook(
          selSatrec,
          simDate,
          hasObs ? obs : null,
          sunElDeg,
        );
        if (res) {
          activeSelectedFix = res.telemetry;
          activeSelectedLook = res.look;
          const matchInPool = pool.find((e) => e.meta.catalogId === selMeta.catalogId);
          activeSelectedRank = matchInPool?.serveRank ?? null;

          if (
            lastSelectedOrbitId !== selMeta.catalogId ||
            Math.abs(simTimeRef.current.currentMs - lastSelectedOrbitMs) > 18_000
          ) {
            rebuildSelectedPaths(selMeta, selSatrec, simDate);
          }

          const shellCol =
            activeSelectedLook?.canServe
              ? palette.serving
              : palette.shellColors[selMeta.shell];
          const satR = altitudeToGlobeRadius(res.telemetry.altKm);
          const satVec = geodeticToVec3(res.telemetry.lat, res.telemetry.lon, satR);

          selOrbitLine.visible = true;
          selOrbitMat.color.copy(shellCol);
          selTrailLine.visible = true;
          selTrailMat.color.copy(shellCol);
          selFutureLine.visible = true;
          selFutureMat.color.copy(shellCol);

          selMarker.visible = true;
          selMarkerMat.color.copy(shellCol);
          selMarker.position.set(satVec.x, satVec.y, satVec.z);
          selMarker.scale.setScalar(1.52);

          selHalo.visible = true;
          selHaloMat.color.copy(shellCol);
          selHalo.position.set(satVec.x, satVec.y, satVec.z);
          selHalo.lookAt(camera.position);
          selHalo.scale.setScalar(1.85 * (isPaused || reducedMotion ? 1 : pulse));

          if (showFootprintRef.current) {
            const surfVec = geodeticToVec3(
              res.telemetry.lat,
              res.telemetry.lon,
              GLOBE_RADIUS + 0.004,
            );
            nadirLine.visible = true;
            nadirMat.color.copy(shellCol);
            nadirLine.geometry.dispose();
            nadirLine.geometry = new THREE.BufferGeometry().setFromPoints([
              new THREE.Vector3(satVec.x, satVec.y, satVec.z),
              new THREE.Vector3(surfVec.x, surfVec.y, surfVec.z),
            ]);

            groundPin.visible = true;
            groundPinMat.color.copy(shellCol);
            groundPin.position.set(surfVec.x, surfVec.y, surfVec.z);

            const ringPts = coverageFootprintPoints(
              res.telemetry.lat,
              res.telemetry.lon,
              res.telemetry.altKm,
              25,
            ).map((v) => new THREE.Vector3(v.x, v.y, v.z));
            footprintRing.visible = true;
            footprintMat.color.copy(shellCol);
            footprintRing.geometry.dispose();
            footprintRing.geometry = new THREE.BufferGeometry().setFromPoints(ringPts);
          } else {
            nadirLine.visible = false;
            groundPin.visible = false;
            footprintRing.visible = false;
          }

          // Live line-of-sight vector from observer to selected satellite
          if (hasObs && obs && activeSelectedLook?.aboveHorizon) {
            const oVec = geodeticToVec3(obs.lat, obs.lon, GLOBE_RADIUS + 0.008);
            selObsLinkLine.visible = true;
            selObsLinkMat.color.copy(
              activeSelectedLook.canServe
                ? palette.servingPrimary
                : activeSelectedLook.sunlitAboveMask
                  ? palette.sunlit
                  : palette.rim,
            );
            selObsLinkLine.geometry.dispose();
            selObsLinkLine.geometry = new THREE.BufferGeometry().setFromPoints([
              new THREE.Vector3(oVec.x, oVec.y, oVec.z),
              new THREE.Vector3(satVec.x, satVec.y, satVec.z),
            ]);
          } else {
            selObsLinkLine.visible = false;
          }
        }
      } else {
        selOrbitLine.visible = false;
        selTrailLine.visible = false;
        selFutureLine.visible = false;
        selMarker.visible = false;
        selHalo.visible = false;
        nadirLine.visible = false;
        groundPin.visible = false;
        footprintRing.visible = false;
        selObsLinkLine.visible = false;
      }

      // Observer pin, 25° Service Cone Ring, 10° Horizon Ring & Live Serving RF Beams
      if (hasObs && obs) {
        const oVec = geodeticToVec3(obs.lat, obs.lon, GLOBE_RADIUS + 0.008);
        obsGroup.visible = true;
        obsPin.position.set(oVec.x, oVec.y, oVec.z);
        obsRing.position.set(oVec.x, oVec.y, oVec.z);
        obsRing.lookAt(oVec.x * 2, oVec.y * 2, oVec.z * 2);
        obsRing.scale.setScalar(
          isPaused || reducedMotion ? 1 : 0.9 + Math.sin(perfNow * 0.006) * 0.25,
        );

        const coneAltKm = referenceAltKmRef.current;
        const obsKey = `${obs.lat.toFixed(3)},${obs.lon.toFixed(3)},${Math.round(coneAltKm)}`;
        if (obsKey !== lastObserverRingKey) {
          lastObserverRingKey = obsKey;
          const servePts = coverageFootprintPoints(obs.lat, obs.lon, coneAltKm, 25, 72).map(
            (v) => new THREE.Vector3(v.x, v.y, v.z),
          );
          obsServeRing.geometry.dispose();
          obsServeRing.geometry = new THREE.BufferGeometry().setFromPoints(servePts);

          const horizonPts = coverageFootprintPoints(
            obs.lat,
            obs.lon,
            coneAltKm,
            10,
            72,
          ).map((v) => new THREE.Vector3(v.x, v.y, v.z));
          obsHorizonRing.geometry.dispose();
          obsHorizonRing.geometry = new THREE.BufferGeometry().setFromPoints(
            horizonPts,
          );
        }

        obsServeRing.visible = showServiceConeRef.current;
        obsHorizonRing.visible =
          showServiceConeRef.current && (mode === "visible" || mode === "all");

        // Live RF beams from observer to serving candidates (or sunlit visible sightlines in visible mode)
        if (showServiceBeamsRef.current && mode !== "visible" && servingCandidates.length > 0) {
          const top1 = servingCandidates[0];
          primaryBeamLine.visible = true;
          primaryBeamMat.color.copy(palette.servingPrimary);
          primaryBeamLine.geometry.dispose();
          primaryBeamLine.geometry = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(oVec.x, oVec.y, oVec.z),
            new THREE.Vector3(top1.px, top1.py, top1.pz),
          ]);

          const backupCount = mode === "serving" ? 8 : 3;
          const segPts: THREE.Vector3[] = [];
          for (
            let i = 1;
            i < Math.min(servingCandidates.length, backupCount + 1);
            i += 1
          ) {
            const s = servingCandidates[i];
            segPts.push(
              new THREE.Vector3(oVec.x, oVec.y, oVec.z),
              new THREE.Vector3(s.px, s.py, s.pz),
            );
          }
          if (segPts.length > 0) {
            secondaryBeamsLines.visible = true;
            secondaryBeamsMat.color.copy(palette.serving);
            secondaryBeamsMat.opacity = mode === "serving" ? 0.5 : 0.28;
            secondaryBeamsLines.geometry.dispose();
            secondaryBeamsLines.geometry = new THREE.BufferGeometry().setFromPoints(
              segPts,
            );
          } else {
            secondaryBeamsLines.visible = false;
          }
        } else if (
          showServiceBeamsRef.current &&
          mode === "visible" &&
          visibleCandidates.length > 0
        ) {
          primaryBeamLine.visible = false;
          const segPts: THREE.Vector3[] = [];
          for (let i = 0; i < Math.min(visibleCandidates.length, 6); i += 1) {
            const s = visibleCandidates[i];
            segPts.push(
              new THREE.Vector3(oVec.x, oVec.y, oVec.z),
              new THREE.Vector3(s.px, s.py, s.pz),
            );
          }
          secondaryBeamsLines.visible = segPts.length > 0;
          secondaryBeamsMat.color.copy(palette.sunlit);
          secondaryBeamsMat.opacity = 0.42;
          secondaryBeamsLines.geometry.dispose();
          secondaryBeamsLines.geometry = new THREE.BufferGeometry().setFromPoints(
            segPts,
          );
        } else {
          primaryBeamLine.visible = false;
          secondaryBeamsLines.visible = false;
        }
      } else {
        obsGroup.visible = false;
        obsServeRing.visible = false;
        obsHorizonRing.visible = false;
        primaryBeamLine.visible = false;
        secondaryBeamsLines.visible = false;
      }

      // Camera orbit smoothing + adaptive zoom detail
      const cam = camStateRef.current;
      if (presetRef.current === "follow" && activeSelectedFix) {
        cam.targetLat = Math.max(-75, Math.min(75, activeSelectedFix.lat));
        cam.targetLon = activeSelectedFix.lon;
      } else if (cam.autoSpin && !isPaused && !reducedMotion && !cam.dragging) {
        cam.targetLon += dtSec * 3.5;
      }

      let dLon = cam.targetLon - cam.lon;
      while (dLon > 180) dLon -= 360;
      while (dLon < -180) dLon += 360;
      const lerp = 1 - Math.exp(-dtSec * 6.5);
      cam.lon += dLon * lerp;
      cam.lat += (cam.targetLat - cam.lat) * lerp;
      cam.dist += (cam.targetDist - cam.dist) * lerp;

      const zoomDetail = Math.max(0, Math.min(1, (2.6 - cam.dist) / 1.1));
      earthUniforms.uZoomDetail.value = zoomDetail;
      borderMat.opacity = (palette.isLight ? 0.22 : 0.16) + zoomDetail * 0.28;
      coastMat.opacity = (palette.isLight ? 0.62 : 0.56) + zoomDetail * 0.24;

      const targetShift =
        drawerOpenRef.current && cam.viewportW >= 1024
          ? Math.min(240, cam.viewportW * 0.165)
          : 0;
      cam.shiftPx += (targetShift - cam.shiftPx) * lerp;
      if (Math.abs(cam.shiftPx) > 0.5) {
        camera.setViewOffset(
          cam.viewportW,
          cam.viewportH,
          cam.shiftPx,
          0,
          cam.viewportW,
          cam.viewportH,
        );
      } else {
        camera.clearViewOffset();
      }

      const camPos = geodeticToVec3(cam.lat, cam.lon, cam.dist);
      camera.position.set(camPos.x, camPos.y, camPos.z);
      camera.lookAt(0, 0, 0);

      renderer.render(scene, camera);

      if (perfNow - lastUiSyncPerf > 220) {
        lastUiSyncPerf = perfNow;
        setClockText(formatUtcStamp(simDate.toISOString()));
        setSelectedTelemetry(activeSelectedFix);
        setSelectedLook(activeSelectedLook);
        setSelectedServeRank(activeSelectedRank);
        setSimOffsetMs(simTimeRef.current.currentMs - Date.now());
        onTickRef.current?.(nextLive, simDate);

        if (hasObs) {
          let sunlitCount = 0;
          let optVisCount = 0;
          const snapshots: OverheadSatelliteSnapshot[] = [];

          for (let i = 0; i < pool.length; i += 1) {
            const e = pool[i];
            if (!e.valid || !e.look || !e.look.aboveHorizon) continue;
            if (e.look.sunlitAboveMask) sunlitCount += 1;
            if (e.look.opticallyVisible) optVisCount += 1;
            snapshots.push({
              meta: e.meta,
              telemetry: {
                lat: 0,
                lon: 0,
                altKm: e.altKm,
                headingDeg: 0,
                speedKmS: 7.58,
                sunlit: e.sunlit,
              },
              look: e.look,
              serveRank: e.serveRank,
            });
          }

          snapshots.sort((a, b) => {
            if (a.look.canServe !== b.look.canServe) {
              return a.look.canServe ? -1 : 1;
            }
            return b.look.elevationDeg - a.look.elevationDeg;
          });

          setHudCounts({
            serving: servingCandidates.length,
            visible: optVisCount,
            sunlit: sunlitCount,
            isDark: isDarkSky,
          });
          onOverheadTickRef.current?.(snapshots, sunElDeg);
        } else {
          setHudCounts({ serving: 0, visible: 0, sunlit: 0, isDark: false });
          onOverheadTickRef.current?.([], null);
        }
      }
    };

    rebuildFeaturedPaths(new Date(simTimeRef.current.currentMs));
    frameId = window.requestAnimationFrame(animate);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      themeMo.disconnect();
      darkMedia.removeEventListener("change", applyPalette);
      ro.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDoubleClick);

      earthTexture.dispose();
      earthGeo.dispose();
      earthMat.dispose();
      coastLinesMesh?.geometry.dispose();
      borderLinesMesh?.geometry.dispose();
      coastMat.dispose();
      borderMat.dispose();
      atmosGeo.dispose();
      atmosMat.dispose();
      starGeo.dispose();
      starMat.dispose();
      gimbalGeo.dispose();
      gimbalMat.dispose();
      ptsGeo.dispose();
      ptsMat.dispose();
      markerGeo.dispose();
      haloGeo.dispose();
      hitGeo.dispose();
      hitMat.dispose();
      selOrbitLine.geometry.dispose();
      selOrbitMat.dispose();
      selTrailLine.geometry.dispose();
      selTrailMat.dispose();
      selFutureLine.geometry.dispose();
      selFutureMat.dispose();
      selMarkerMat.dispose();
      selHaloMat.dispose();
      nadirLine.geometry.dispose();
      nadirMat.dispose();
      footprintRing.geometry.dispose();
      footprintMat.dispose();
      groundPinGeo.dispose();
      groundPinMat.dispose();
      selObsLinkLine.geometry.dispose();
      selObsLinkMat.dispose();
      obsServeRing.geometry.dispose();
      obsServeRingMat.dispose();
      obsHorizonRing.geometry.dispose();
      obsHorizonRingMat.dispose();
      primaryBeamLine.geometry.dispose();
      primaryBeamMat.dispose();
      secondaryBeamsLines.geometry.dispose();
      secondaryBeamsMat.dispose();
      for (const item of satVisuals) {
        item.orbitLine.geometry.dispose();
        item.orbitMat.dispose();
        item.trailLine.geometry.dispose();
        item.trailMat.dispose();
        item.futureLine.geometry.dispose();
        item.futureMat.dispose();
        item.markerMat.dispose();
        item.haloMat.dispose();
      }
      renderer.dispose();
    };
  }, [satrecs, fallbackSwarm, liveRef]);

  function handleCanvasKeyDown(event: React.KeyboardEvent<HTMLCanvasElement>) {
    const cam = camStateRef.current;
    const step = 12;
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        cam.autoSpin = false;
        cam.targetLon -= step;
        break;
      case "ArrowRight":
        event.preventDefault();
        cam.autoSpin = false;
        cam.targetLon += step;
        break;
      case "ArrowUp":
        event.preventDefault();
        cam.autoSpin = false;
        cam.targetLat = Math.min(82, cam.targetLat + step);
        break;
      case "ArrowDown":
        event.preventDefault();
        cam.autoSpin = false;
        cam.targetLat = Math.max(-82, cam.targetLat - step);
        break;
      case "+":
      case "=":
        event.preventDefault();
        zoomBy(-0.25);
        break;
      case "-":
      case "_":
        event.preventDefault();
        zoomBy(0.25);
        break;
      case "0":
        event.preventDefault();
        applyCameraPreset("global");
        break;
      case " ":
        event.preventDefault();
        onTogglePause();
        break;
      default:
        break;
    }
  }

  const isTimeShifted = Math.abs(simOffsetMs) > 5000 || speed !== 1;
  const clockModeLabel = paused
    ? "PAUSED"
    : speed !== 1
      ? `SIM ${speed}×`
      : isTimeShifted
        ? "SIM 1×"
        : "LIVE";

  const selectedStatusLabel = useMemo(() => {
    if (!observer || !selectedLook) return null;
    if (selectedServeRank === 1) {
      return {
        tone: "is-primary",
        text: `Primary Serving Candidate #1 · ${Math.round(selectedLook.elevationDeg)}° ${selectedLook.compass}`,
      };
    }
    if (selectedLook.canServe) {
      return {
        tone: "is-serving",
        text: `Could Serve You Now${selectedServeRank ? ` (#${selectedServeRank})` : ""} · ${Math.round(selectedLook.elevationDeg)}° ${selectedLook.compass}`,
      };
    }
    if (selectedLook.opticallyVisible) {
      return {
        tone: "is-sunlit",
        text: `Optically Visible Now · ${Math.round(selectedLook.elevationDeg)}° ${selectedLook.compass}`,
      };
    }
    if (selectedLook.aboveMask10) {
      return {
        tone: "is-overhead",
        text: `Above Your Horizon · ${Math.round(selectedLook.elevationDeg)}° ${selectedLook.compass}`,
      };
    }
    if (selectedLook.aboveHorizon) {
      return {
        tone: "is-overhead",
        text: `Low on Horizon · ${selectedLook.elevationDeg.toFixed(1)}° ${selectedLook.compass}`,
      };
    }
    return {
      tone: "is-below",
      text: `Below Your Horizon (${Math.round(selectedLook.elevationDeg)}°)`,
    };
  }, [observer, selectedLook, selectedServeRank]);

  if (webglError) {
    return (
      <div className="globe-fallback">
        <p>
          Interactive 3D globe requires WebGL. Open the <strong>My Sky</strong> or{" "}
          <strong>Ground Tracks</strong> panel below to view live Starlink
          satellites and telemetry.
        </p>
      </div>
    );
  }

  return (
    <div className="globe-viewport" ref={containerRef}>
      <canvas
        ref={canvasRef}
        className="globe-canvas"
        tabIndex={0}
        role="application"
        aria-label="Interactive 3D Earth globe showing live Starlink SGP4 orbits, serving candidates, and inclination shells. Click any satellite to inspect it. Drag or use arrow keys to rotate, scroll or press plus and minus to zoom, press zero to reset, press space to pause motion."
        onKeyDown={handleCanvasKeyDown}
      />

      {/* Top-right live UTC clock, zoom controls & theme switcher */}
      <div className="globe-hud-top-right">
        <div className="hud-pill hud-clock">
          <span
            className={paused ? "track-live-dot is-paused" : "track-live-dot"}
            aria-hidden="true"
          />
          <span className="hud-mono" aria-live="off">
            {clockModeLabel} · {clockText}
          </span>
        </div>
        <div className="hud-zoom-group" role="group" aria-label="Globe Zoom">
          <button
            type="button"
            className="hud-icon-btn"
            aria-label="Zoom in"
            {...pressProps(() => zoomBy(-0.3))}
          >
            +
          </button>
          <button
            type="button"
            className="hud-icon-btn"
            aria-label="Zoom out"
            {...pressProps(() => zoomBy(0.3))}
          >
            −
          </button>
          <button
            type="button"
            className="hud-icon-btn"
            aria-label="Reset camera view"
            {...pressProps(() => applyCameraPreset("global"))}
          >
            ↺
          </button>
        </div>
        {topRightExtra}
      </div>

      {/* Hover quick-tag for ANY real satellite */}
      {hoveredInfo && hoveredInfo.meta.catalogId !== selectedId ? (
        <div className="globe-hover-chip" aria-hidden="true">
          <span className="track-swatch" data-shell={hoveredInfo.meta.shell} />
          <strong>{hoveredInfo.meta.name}</strong>
          <span>
            {hoveredInfo.serveRank === 1
              ? `Serving #1 · ${Math.round(hoveredInfo.look?.elevationDeg ?? 0)}° el`
              : hoveredInfo.look?.canServe
                ? `Serving · ${Math.round(hoveredInfo.look.elevationDeg)}° el`
                : hoveredInfo.look?.opticallyVisible
                  ? `Visible · ${Math.round(hoveredInfo.look.elevationDeg)}° el`
                  : `${hoveredInfo.meta.inclinationDeg.toFixed(1)}° · Click to inspect`}
          </span>
        </div>
      ) : null}

      {/* Selected Individual Satellite Rich Inspector Card */}
      {selectedMeta && selectedTelemetry ? (
        <aside
          className={
            drawerOpen
              ? "globe-telemetry-card is-shifted"
              : "globe-telemetry-card"
          }
          aria-label={`Details for ${selectedMeta.name}`}
        >
          <div className="telemetry-head">
            <div className="telemetry-title-wrap">
              <span
                className="track-swatch"
                data-shell={selectedMeta.shell}
                aria-hidden="true"
              />
              <div>
                <p className="telemetry-name">
                  {selectedMeta.name}
                  {selectedMeta.isDirectToCell ? (
                    <span className="dtc-badge">DTC</span>
                  ) : null}
                </p>
                <p className="telemetry-id">
                  NORAD {selectedMeta.catalogId}
                  {selectedMeta.objectId ? ` · ${selectedMeta.objectId}` : ""} ·{" "}
                  {selectedMeta.inclinationDeg.toFixed(2)}° shell
                </p>
              </div>
            </div>
            <button
              type="button"
              className="hud-close-btn"
              aria-label={`Close ${selectedMeta.name} details`}
              {...pressProps(() => onSelect(null))}
            >
              ×
            </button>
          </div>

          {selectedStatusLabel ? (
            <div className={`telemetry-status-banner ${selectedStatusLabel.tone}`}>
              <span className="telemetry-status-dot" aria-hidden="true" />
              <span>{selectedStatusLabel.text}</span>
            </div>
          ) : null}

          <dl className="telemetry-grid">
            <div>
              <dt>Position</dt>
              <dd>
                {formatLat(selectedTelemetry.lat)}{" "}
                {formatLon(selectedTelemetry.lon)}
              </dd>
            </div>
            <div>
              <dt>Altitude</dt>
              <dd>{formatCount(Math.round(selectedTelemetry.altKm))} km</dd>
            </div>
            <div>
              <dt>Velocity</dt>
              <dd>{selectedTelemetry.speedKmS.toFixed(2)} km/s</dd>
            </div>
            <div>
              <dt>Illumination</dt>
              <dd
                className={
                  selectedTelemetry.sunlit ? "status-sunlit" : "status-shadow"
                }
              >
                {selectedTelemetry.sunlit ? "☀ Sunlit" : "◐ Earth shadow"}
              </dd>
            </div>

            {observer && selectedLook ? (
              <>
                <div>
                  <dt>From You</dt>
                  <dd>
                    {selectedLook.elevationDeg.toFixed(1)}° {selectedLook.compass}{" "}
                    ({Math.round(selectedLook.azimuthDeg)}°)
                  </dd>
                </div>
                <div>
                  <dt>Slant / RF Hop</dt>
                  <dd>
                    {formatCount(Math.round(selectedLook.slantRangeKm))} km ·{" "}
                    {selectedLook.rfRoundTripMs.toFixed(1)} ms
                  </dd>
                </div>
              </>
            ) : null}

            <div>
              <dt>Apogee × Perigee</dt>
              <dd>
                {Math.round(selectedMeta.apogeeKm)} ×{" "}
                {Math.round(selectedMeta.perigeeKm)} km
              </dd>
            </div>
            <div>
              <dt>Period / Revs</dt>
              <dd>
                {selectedMeta.periodMin.toFixed(1)} min ·{" "}
                {selectedMeta.meanMotionRevPerDay.toFixed(2)}/d
              </dd>
            </div>
            <div>
              <dt>Service Footprint</dt>
              <dd>
                ~{formatCount(Math.round(footprintRadiusKm(selectedTelemetry.altKm)))} km
                rad
              </dd>
            </div>
            <div>
              <dt>Launch / Orbits</dt>
              <dd>
                {selectedMeta.launchYear ?? "—"}
                {selectedMeta.revAtEpoch > 0
                  ? ` · ${formatCount(selectedMeta.revAtEpoch)} rev`
                  : ""}
              </dd>
            </div>
            <div>
              <dt>Eccentricity</dt>
              <dd>{selectedMeta.eccentricity.toFixed(5)}</dd>
            </div>
            <div>
              <dt>RAAN</dt>
              <dd>{selectedMeta.raanDeg.toFixed(1)}°</dd>
            </div>
          </dl>

          <p className="telemetry-epoch">
            GP epoch {formatUtcStamp(selectedMeta.epoch)}
          </p>

          <div className="telemetry-actions">
            <button
              type="button"
              className={preset === "follow" ? "hud-chip is-active" : "hud-chip"}
              aria-pressed={preset === "follow"}
              {...pressProps(() =>
                applyCameraPreset(preset === "follow" ? "global" : "follow"),
              )}
            >
              {preset === "follow" ? "Following Craft" : "Lock Camera"}
            </button>
            <button
              type="button"
              className={showFootprint ? "hud-chip is-active" : "hud-chip"}
              aria-pressed={showFootprint}
              {...pressProps(() => setShowFootprint((v) => !v))}
            >
              Beam Cone
            </button>
            {observer ? (
              <button
                type="button"
                className="hud-chip"
                {...pressProps(onOpenMySky)}
              >
                My Sky
              </button>
            ) : null}
          </div>
        </aside>
      ) : null}

      {/* Bottom orbital controls */}
      <div
        className={
          drawerOpen ? "globe-controls-bar is-shifted" : "globe-controls-bar"
        }
      >
        {/* Location & Live Overhead Sky Filter Controls */}
        <div className="dock-group" role="group" aria-label="My Location and Sky View">
          {observer ? (
            <>
              <button
                type="button"
                className={
                  preset === "observer"
                    ? "hud-chip is-active is-location"
                    : "hud-chip is-location"
                }
                aria-label={`Center globe on your location (${formatLat(observer.lat)} ${formatLon(observer.lon)})`}
                {...pressProps(flyToObserver)}
              >
                <span className="observer-pin-dot" aria-hidden="true" />
                <span>{observer.label ?? "My Spot"}</span>
              </button>
              <button
                type="button"
                className={skyMode === "all" ? "hud-chip is-active" : "hud-chip"}
                aria-pressed={skyMode === "all"}
                {...pressProps(() => onSkyModeChange("all"))}
              >
                All
              </button>
              <button
                type="button"
                className={
                  skyMode === "visible"
                    ? "hud-chip is-active is-sunlit"
                    : "hud-chip"
                }
                aria-pressed={skyMode === "visible"}
                {...pressProps(() => {
                  onSkyModeChange("visible");
                  flyToObserver();
                })}
              >
                Visible
                {hudCounts.sunlit > 0
                  ? ` (${hudCounts.isDark ? hudCounts.visible : hudCounts.sunlit})`
                  : ""}
              </button>
              <button
                type="button"
                className={
                  skyMode === "serving"
                    ? "hud-chip is-active is-serving"
                    : "hud-chip"
                }
                aria-pressed={skyMode === "serving"}
                {...pressProps(() => {
                  onSkyModeChange("serving");
                  flyToObserver();
                })}
              >
                Serving{hudCounts.serving > 0 ? ` (${hudCounts.serving})` : ""}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="hud-chip is-location"
              disabled={locating}
              {...pressProps(() => {
                if (!locating) onLocateMe();
              })}
            >
              <span className="observer-pin-dot" aria-hidden="true" />
              <span>{locating ? "Locating…" : "Locate Me"}</span>
            </button>
          )}
        </div>

        <div className="dock-group" role="group" aria-label="Inclination Shells">
          {SHELLS.map((shell) => (
            <button
              key={shell}
              type="button"
              className={shells[shell] ? "hud-chip is-active" : "hud-chip is-off"}
              aria-pressed={shells[shell]}
              {...pressProps(() => onToggleShell(shell))}
            >
              <span className="track-swatch" data-shell={shell} aria-hidden="true" />
              <span>{SHELL_LABEL[shell]}</span>
            </button>
          ))}
        </div>

        <div className="dock-group dock-presets" role="group" aria-label="Camera Presets">
          {(["global", "polar", "americas", "europe", "asia"] as const).map((key) => (
            <button
              key={key}
              type="button"
              className={preset === key ? "hud-chip is-active" : "hud-chip"}
              aria-pressed={preset === key}
              {...pressProps(() => applyCameraPreset(key))}
            >
              {PRESET_ANGLES[key].label}
            </button>
          ))}
        </div>

        <div className="dock-group" role="group" aria-label="Orbital Layers and Playback">
          <button
            type="button"
            className={showSwarm ? "hud-chip is-active" : "hud-chip"}
            aria-pressed={showSwarm}
            {...pressProps(() => setShowSwarm((v) => !v))}
          >
            Fleet
          </button>
          <button
            type="button"
            className={showTerminator ? "hud-chip is-active" : "hud-chip"}
            aria-pressed={showTerminator}
            {...pressProps(() => setShowTerminator((v) => !v))}
          >
            Day/Night
          </button>
          <div className="dock-speed" role="group" aria-label="Time Speed">
            {SPEED_OPTIONS.map((opt) => (
              <button
                key={opt}
                type="button"
                className={speed === opt ? "hud-chip is-active" : "hud-chip"}
                aria-pressed={speed === opt}
                {...pressProps(() => setSpeed(opt))}
              >
                {opt}×
              </button>
            ))}
          </div>
          {isTimeShifted ? (
            <button type="button" className="hud-chip" {...pressProps(resetTime)}>
              Now
            </button>
          ) : null}
          <button type="button" className="hud-chip" {...pressProps(onTogglePause)}>
            {paused ? "Play" : "Pause"}
          </button>
        </div>
      </div>
    </div>
  );
}
