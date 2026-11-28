"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { WORLD_LAND_PATH } from "@/data/worldLandPath";
import { formatCount, formatUtcStamp } from "@/lib/format";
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
  altitudeToGlobeRadius,
  buildShellSwarm,
  coverageFootprintPoints,
  geodeticToVec3,
  GLOBE_RADIUS,
  sunDirectionVec3,
  swarmPositionAt,
  telemetryFromSatrec,
  type SatelliteTelemetry,
} from "@/lib/orbital3d";
import { pressProps } from "@/lib/press";

export type CameraPreset = "global" | "polar" | "americas" | "europe" | "asia" | "follow";

export type GlobeProps = {
  tracks: GroundTrack[];
  shellCounts: Partial<Record<ShellId, number>>;
  shells: Record<ShellId, boolean>;
  selectedId: number | null;
  onSelect: (catalogId: number | null) => void;
  onToggleShell: (shell: ShellId) => void;
  paused: boolean;
  onTogglePause: () => void;
  drawerOpen: boolean;
  observer?: { lat: number; lon: number } | null;
  liveRef?: React.MutableRefObject<Record<number, SatelliteTelemetry>>;
  onTick?: (live: Record<number, SatelliteTelemetry>, simDate: Date) => void;
  topRightExtra?: React.ReactNode;
};

type ThemePalette = {
  isLight: boolean;
  oceanDay: THREE.Color;
  oceanNight: THREE.Color;
  landDay: THREE.Color;
  landNight: THREE.Color;
  coast: THREE.Color;
  grid: THREE.Color;
  rim: THREE.Color;
  nightLight: THREE.Color;
  shellColors: Record<ShellId, THREE.Color>;
  gimbal: THREE.Color;
};

const SPEED_OPTIONS = [1, 20, 60] as const;

const PRESET_ANGLES: Record<
  Exclude<CameraPreset, "follow">,
  { lat: number; lon: number; dist: number; label: string }
> = {
  global: { lat: 22, lon: -24, dist: 3.15, label: "Global" },
  polar: { lat: 79, lon: 15, dist: 2.95, label: "North Pole" },
  americas: { lat: 32, lon: -94, dist: 2.55, label: "Americas" },
  europe: { lat: 47, lon: 12, dist: 2.45, label: "Europe" },
  asia: { lat: 28, lon: 112, dist: 2.55, label: "Asia-Pacific" },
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
    (!root.dataset.theme && !window.matchMedia("(prefers-color-scheme: dark)").matches);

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
      grid: new THREE.Color("#94a3b8"),
      rim: new THREE.Color("#2563eb"),
      nightLight: new THREE.Color("#f59e0b"),
      gimbal: new THREE.Color("#64748b"),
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
    oceanDay: new THREE.Color("#0d2138"),
    oceanNight: new THREE.Color("#040812"),
    landDay: new THREE.Color("#1c344f"),
    landNight: new THREE.Color("#0a1322"),
    coast: new THREE.Color("#63a8dc"),
    grid: new THREE.Color("#1e3a5f"),
    rim: new THREE.Color("#38bdf8"),
    nightLight: new THREE.Color("#fbbf24"),
    gimbal: new THREE.Color("#38bdf8"),
    shellColors: {
      "43": readHex("--shell-43", "#f59e42"),
      "53": readHex("--shell-53", "#34d399"),
      "70": readHex("--shell-70", "#38bdf8"),
      "97": readHex("--shell-97", "#c084fc"),
    },
  };
}

/**
 * Generates an equirectangular procedural data texture from Natural Earth 110m
 * vector land outlines (`WORLD_LAND_PATH`):
 * - R: land mask
 * - G: crisp coastline edge
 * - B: 15° graticule
 */
function buildEarthDataTexture(): THREE.CanvasTexture {
  const width = 2048;
  const height = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return new THREE.CanvasTexture(canvas);
  }

  ctx.fillStyle = "rgb(0, 0, 0)";
  ctx.fillRect(0, 0, width, height);

  const path = new Path2D(WORLD_LAND_PATH);
  ctx.save();
  ctx.scale(width / 360, height / 180);

  // Land mask into Red channel
  ctx.fillStyle = "rgb(255, 0, 0)";
  ctx.fill(path);

  // Coastlines into Green channel
  ctx.globalCompositeOperation = "lighter";
  ctx.strokeStyle = "rgb(0, 235, 0)";
  ctx.lineWidth = 0.42;
  ctx.lineJoin = "round";
  ctx.stroke(path);

  // Subtle 15-degree graticule into Blue channel
  ctx.strokeStyle = "rgb(0, 0, 115)";
  ctx.lineWidth = 0.16;
  ctx.beginPath();
  for (let lon = -165; lon <= 180; lon += 15) {
    const x = lon + 180;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 180);
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = 90 - lat;
    ctx.moveTo(0, y);
    ctx.lineTo(360, y);
  }
  ctx.stroke();

  // Slightly stronger equator & prime meridian
  ctx.strokeStyle = "rgb(0, 0, 215)";
  ctx.lineWidth = 0.24;
  ctx.beginPath();
  ctx.moveTo(0, 90);
  ctx.lineTo(360, 90);
  ctx.moveTo(180, 0);
  ctx.lineTo(180, 180);
  ctx.stroke();

  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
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
  uniform vec3 uOceanDay;
  uniform vec3 uOceanNight;
  uniform vec3 uLandDay;
  uniform vec3 uLandNight;
  uniform vec3 uCoastColor;
  uniform vec3 uGridColor;
  uniform vec3 uRimColor;
  uniform vec3 uNightLightColor;

  varying vec2 vUv;
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  void main() {
    vec4 data = texture2D(uMap, vUv);
    float land = smoothstep(0.3, 0.7, data.r);
    float coast = data.g;
    float grid = data.b;

    vec3 n = normalize(vNormalWorld);
    vec3 sun = normalize(uSunDir);
    float ndotl = dot(n, sun);

    float dayFactor = mix(1.0, smoothstep(-0.18, 0.22, ndotl), uShowTerminator);

    float hemiLight = 0.78 + 0.22 * clamp(ndotl * 0.5 + 0.5, 0.0, 1.0);
    vec3 ocean = mix(uOceanNight, uOceanDay * hemiLight, dayFactor);
    vec3 landCol = mix(uLandNight, uLandDay * hemiLight, dayFactor);

    // Subtle dot-matrix topography stipple on landmasses
    vec2 cell = floor(vUv * vec2(360.0, 180.0));
    float dotMask = step(0.86, hash21(cell));
    landCol += (uIsLightMode > 0.5 ? -0.025 : 0.032) * dotMask * land * dayFactor;

    vec3 color = mix(ocean, landCol, land);

    // Specular glint on sunlit oceans
    vec3 halfVec = normalize(sun + normalize(vViewDir));
    float spec = pow(max(dot(n, halfVec), 0.0), 38.0) * (1.0 - land) * dayFactor;
    color += vec3(0.45, 0.74, 0.96) * spec * (uIsLightMode > 0.5 ? 0.16 : 0.24);

    // Subtle lat/lon graticule
    color = mix(color, uGridColor, grid * (uIsLightMode > 0.5 ? 0.26 : 0.36));

    // Luminous vector coastlines
    float coastStrength = mix(0.45, 0.76, dayFactor);
    color = mix(color, uCoastColor, coast * coastStrength);

    // Subtle night-side land glow clusters
    float nightMask = (1.0 - dayFactor) * uShowTerminator;
    float latWeight = smoothstep(0.92, 0.18, abs(vLocalPos.y));
    float citySeed = hash21(floor(vUv * vec2(540.0, 270.0)));
    float cityGlow = smoothstep(0.952, 0.994, citySeed) * land * latWeight * nightMask;
    color += uNightLightColor * cityGlow * (uIsLightMode > 0.5 ? 0.42 : 0.95);

    // Twilight solar terminator scatter band
    float twilight = exp(-pow(ndotl * 6.5, 2.0)) * uShowTerminator;
    vec3 twilightTint = uIsLightMode > 0.5 ? vec3(0.86, 0.52, 0.26) : vec3(0.98, 0.5, 0.22);
    color += twilightTint * twilight * (uIsLightMode > 0.5 ? 0.12 : 0.25);

    // Surface Fresnel limb scatter
    float fresnel = pow(1.0 - max(dot(n, normalize(vViewDir)), 0.0), 3.3);
    float limbSun = mix(0.38, 1.0, dayFactor);
    color += uRimColor * fresnel * limbSun * (uIsLightMode > 0.5 ? 0.24 : 0.5);

    gl_FragColor = vec4(color, 1.0);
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

const SWARM_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aVisible;
  varying vec3 vColor;
  varying float vVisible;

  uniform float uPixelRatio;
  uniform float uPointSize;

  void main() {
    vColor = aColor;
    vVisible = aVisible;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    gl_PointSize = aVisible > 0.5 ? (uPointSize * uPixelRatio * (2.8 / max(1.2, -mvPos.z))) : 0.0;
  }
`;

const SWARM_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vVisible;
  uniform float uOpacity;

  void main() {
    if (vVisible < 0.5) discard;
    vec2 c = gl_PointCoord - vec2(0.5);
    float d = length(c);
    if (d > 0.5) discard;
    float core = smoothstep(0.5, 0.08, d);
    gl_FragColor = vec4(vColor, core * uOpacity);
  }
`;

export function OrbitalGlobe({
  tracks,
  shellCounts,
  shells,
  selectedId,
  onSelect,
  onToggleShell,
  paused,
  onTogglePause,
  drawerOpen,
  observer,
  liveRef,
  onTick,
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
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [selectedTelemetry, setSelectedTelemetry] = useState<SatelliteTelemetry | null>(null);
  const [clockText, setClockText] = useState<string>("Syncing SGP4…");
  const [simOffsetMs, setSimOffsetMs] = useState(0);

  // Refs synced to animation loop
  const shellsRef = useRef(shells);
  shellsRef.current = shells;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const hoveredIdRef = useRef(hoveredId);
  hoveredIdRef.current = hoveredId;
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

  // Camera spherical state + smooth viewport shift when drawer opens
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

  const satrecs = useMemo(
    () =>
      tracks.map((track) => ({
        track,
        satrec: satrecFromOmm(track.omm),
      })),
    [tracks],
  );

  const swarm = useMemo(() => buildShellSwarm(shellCounts, 1900), [shellCounts]);

  const selectedTrack = useMemo(
    () => tracks.find((t) => t.catalogId === selectedId) ?? null,
    [tracks, selectedId],
  );
  const hoveredTrack = useMemo(
    () => tracks.find((t) => t.catalogId === hoveredId) ?? null,
    [tracks, hoveredId],
  );

  const applyCameraPreset = useCallback((next: CameraPreset) => {
    setPreset(next);
    if (next === "follow") {
      camStateRef.current.autoSpin = false;
      camStateRef.current.targetDist = 2.25;
      return;
    }
    const cfg = PRESET_ANGLES[next];
    camStateRef.current.targetLat = cfg.lat;
    camStateRef.current.targetLon = cfg.lon;
    camStateRef.current.targetDist = cfg.dist;
    camStateRef.current.autoSpin = next === "global";
  }, []);

  const zoomBy = useCallback((delta: number) => {
    const cam = camStateRef.current;
    cam.targetDist = Math.max(1.5, Math.min(4.6, cam.targetDist + delta));
  }, []);

  const resetTime = useCallback(() => {
    simTimeRef.current.currentMs = Date.now();
    setSpeed(1);
    setSimOffsetMs(0);
  }, []);

  // Fly camera to selected satellite when picked
  useEffect(() => {
    if (selectedId == null) {
      if (presetRef.current === "follow") setPreset("global");
      setSelectedTelemetry(null);
      return;
    }
    const fix = liveRef?.current[selectedId];
    if (fix) {
      camStateRef.current.targetLat = Math.max(-72, Math.min(72, fix.lat));
      camStateRef.current.targetLon = fix.lon;
      camStateRef.current.targetDist = Math.min(camStateRef.current.targetDist, 2.45);
      camStateRef.current.autoSpin = false;
      setSelectedTelemetry(fix);
    }
  }, [selectedId, liveRef]);

  // Main WebGL Three.js scene
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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
    renderer.setPixelRatio(pixelRatio);
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 45);

    let palette = readThemePalette();

    // 1. Deep-space starfield (dark mode)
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

    // 2. Earth sphere with procedural Natural Earth canvas texture + day/night GLSL shader
    const earthTexture = buildEarthDataTexture();
    const earthUniforms = {
      uMap: { value: earthTexture },
      uSunDir: { value: new THREE.Vector3(1, 0.2, 0) },
      uShowTerminator: { value: 1.0 },
      uIsLightMode: { value: palette.isLight ? 1.0 : 0.0 },
      uOceanDay: { value: palette.oceanDay.clone() },
      uOceanNight: { value: palette.oceanNight.clone() },
      uLandDay: { value: palette.landDay.clone() },
      uLandNight: { value: palette.landNight.clone() },
      uCoastColor: { value: palette.coast.clone() },
      uGridColor: { value: palette.grid.clone() },
      uRimColor: { value: palette.rim.clone() },
      uNightLightColor: { value: palette.nightLight.clone() },
    };

    const earthGeo = new THREE.SphereGeometry(GLOBE_RADIUS, 80, 56);
    const earthMat = new THREE.ShaderMaterial({
      uniforms: earthUniforms,
      vertexShader: EARTH_VERT,
      fragmentShader: EARTH_FRAG,
    });
    const earthMesh = new THREE.Mesh(earthGeo, earthMat);
    scene.add(earthMesh);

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

    // 4. Precision aerospace gimbal ring around equator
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

    // 5. Volumetric 4-shell constellation swarm (~1,900 orbital points)
    const swarmPositions = new Float32Array(swarm.length * 3);
    const swarmColors = new Float32Array(swarm.length * 3);
    const swarmVisible = new Float32Array(swarm.length);

    const syncSwarmStyle = () => {
      for (let i = 0; i < swarm.length; i += 1) {
        const c = palette.shellColors[swarm[i].shell];
        swarmColors[i * 3] = c.r;
        swarmColors[i * 3 + 1] = c.g;
        swarmColors[i * 3 + 2] = c.b;
        swarmVisible[i] =
          showSwarmRef.current && shellsRef.current[swarm[i].shell] ? 1.0 : 0.0;
      }
      swarmGeo.attributes.aColor.needsUpdate = true;
      swarmGeo.attributes.aVisible.needsUpdate = true;
    };

    const swarmGeo = new THREE.BufferGeometry();
    swarmGeo.setAttribute("position", new THREE.BufferAttribute(swarmPositions, 3));
    swarmGeo.setAttribute("aColor", new THREE.BufferAttribute(swarmColors, 3));
    swarmGeo.setAttribute("aVisible", new THREE.BufferAttribute(swarmVisible, 1));
    syncSwarmStyle();

    const swarmUniforms = {
      uPixelRatio: { value: pixelRatio },
      uPointSize: { value: palette.isLight ? 4.4 : 5.0 },
      uOpacity: { value: palette.isLight ? 0.72 : 0.8 },
    };
    const swarmMat = new THREE.ShaderMaterial({
      uniforms: swarmUniforms,
      vertexShader: SWARM_VERT,
      fragmentShader: SWARM_FRAG,
      transparent: true,
      depthWrite: false,
      blending: palette.isLight ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    const swarmPoints = new THREE.Points(swarmGeo, swarmMat);
    scene.add(swarmPoints);

    // 6. 12 Live SGP4 tracked spacecraft
    const satGroup = new THREE.Group();
    scene.add(satGroup);

    type SatVisual = {
      track: GroundTrack;
      satrec: ReturnType<typeof satrecFromOmm>;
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
    const hitGeo = new THREE.SphereGeometry(0.072, 10, 8);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    const hitMeshes: THREE.Mesh[] = [];

    const satVisuals: SatVisual[] = satrecs.map(({ track, satrec }) => {
      const color = palette.shellColors[track.shell];

      const orbitGeo = new THREE.BufferGeometry();
      const orbitMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.22,
      });
      const orbitLine = new THREE.Line(orbitGeo, orbitMat);
      satGroup.add(orbitLine);

      const trailGeo = new THREE.BufferGeometry();
      const trailMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.92,
      });
      const trailLine = new THREE.Line(trailGeo, trailMat);
      satGroup.add(trailLine);

      const futureGeo = new THREE.BufferGeometry();
      const futureMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.45,
      });
      const futureLine = new THREE.Line(futureGeo, futureMat);
      satGroup.add(futureLine);

      const markerMat = new THREE.MeshBasicMaterial({ color });
      const marker = new THREE.Mesh(markerGeo, markerMat);
      satGroup.add(marker);

      const haloMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
      });
      const halo = new THREE.Mesh(haloGeo, haloMat);
      satGroup.add(halo);

      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.userData = { catalogId: track.catalogId };
      satGroup.add(hitMesh);
      hitMeshes.push(hitMesh);

      return {
        track,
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

    // 7. Selected satellite nadir beam & ground coverage footprint
    const nadirGeo = new THREE.BufferGeometry();
    const nadirMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
    });
    const nadirLine = new THREE.Line(nadirGeo, nadirMat);
    nadirLine.visible = false;
    scene.add(nadirLine);

    const footprintGeo = new THREE.BufferGeometry();
    const footprintMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
    });
    const footprintRing = new THREE.Line(footprintGeo, footprintMat);
    footprintRing.visible = false;
    scene.add(footprintRing);

    const groundPinGeo = new THREE.SphereGeometry(0.014, 12, 10);
    const groundPinMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const groundPin = new THREE.Mesh(groundPinGeo, groundPinMat);
    groundPin.visible = false;
    scene.add(groundPin);

    // 8. Optional User Observer Beacon (set from Train Sightings coordinates)
    const obsGroup = new THREE.Group();
    const obsPin = new THREE.Mesh(
      new THREE.SphereGeometry(0.016, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e }),
    );
    const obsRing = new THREE.Mesh(
      new THREE.RingGeometry(0.024, 0.038, 28),
      new THREE.MeshBasicMaterial({
        color: 0xf43f5e,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
      }),
    );
    obsGroup.add(obsPin, obsRing);
    obsGroup.visible = false;
    scene.add(obsGroup);

    const applyPalette = () => {
      palette = readThemePalette();
      earthUniforms.uIsLightMode.value = palette.isLight ? 1.0 : 0.0;
      earthUniforms.uOceanDay.value.copy(palette.oceanDay);
      earthUniforms.uOceanNight.value.copy(palette.oceanNight);
      earthUniforms.uLandDay.value.copy(palette.landDay);
      earthUniforms.uLandNight.value.copy(palette.landNight);
      earthUniforms.uCoastColor.value.copy(palette.coast);
      earthUniforms.uGridColor.value.copy(palette.grid);
      earthUniforms.uRimColor.value.copy(palette.rim);
      earthUniforms.uNightLightColor.value.copy(palette.nightLight);

      atmosUniforms.uRimColor.value.copy(palette.rim);
      atmosUniforms.uIntensity.value = palette.isLight ? 0.3 : 0.76;
      starMat.opacity = palette.isLight ? 0.0 : 0.5;
      gimbalMat.color.copy(palette.gimbal);
      gimbalMat.opacity = palette.isLight ? 0.16 : 0.18;

      swarmUniforms.uPointSize.value = palette.isLight ? 4.4 : 5.0;
      swarmUniforms.uOpacity.value = palette.isLight ? 0.72 : 0.8;
      swarmMat.blending = palette.isLight ? THREE.NormalBlending : THREE.AdditiveBlending;
      swarmMat.needsUpdate = true;

      for (const item of satVisuals) {
        const c = palette.shellColors[item.track.shell];
        item.orbitMat.color.copy(c);
        item.trailMat.color.copy(c);
        item.futureMat.color.copy(c);
        item.markerMat.color.copy(c);
        item.haloMat.color.copy(c);
      }
      syncSwarmStyle();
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

    // Raycasting for hover & click selection
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();

    const pickSat = (clientX: number, clientY: number): number | null => {
      const rect = canvas.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const visibleHits = hitMeshes.filter((mesh) => mesh.visible);
      const hits = raycaster.intersectObjects(visibleHits, false);
      if (hits.length === 0) return null;
      return (hits[0].object.userData?.catalogId as number) ?? null;
    };

    // Multi-touch pinch zoom + single-pointer drag orbit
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
          cam.targetDist = Math.max(1.5, Math.min(4.6, cam.targetDist + delta));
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
        const sensitivity = 0.23 * (cam.dist / 3.0);
        cam.targetLon -= dx * sensitivity;
        cam.targetLat = Math.max(-82, Math.min(82, cam.targetLat + dy * sensitivity));
        if (presetRef.current === "follow") setPreset("global");
        return;
      }

      const id = pickSat(event.clientX, event.clientY);
      if (id !== hoveredIdRef.current) {
        setHoveredId(id);
        canvas.style.cursor = id != null ? "pointer" : "grab";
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
          const hitId = pickSat(event.clientX, event.clientY);
          onSelectRef.current(hitId);
        }
      }
    };

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const cam = camStateRef.current;
      const step = Math.sign(event.deltaY) * Math.min(0.28, Math.abs(event.deltaY) * 0.0022);
      cam.targetDist = Math.max(1.5, Math.min(4.6, cam.targetDist + step));
    };

    const onDoubleClick = () => {
      const cam = camStateRef.current;
      cam.targetDist = cam.targetDist > 2.45 ? 2.1 : 3.15;
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("dblclick", onDoubleClick);

    let lastOrbitRefreshMs = -Infinity;
    let lastUiSyncPerf = 0;
    let frameId = 0;
    let disposed = false;

    const rebuildOrbitalPaths = (simDate: Date) => {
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

    const animate = (perfNow: number) => {
      if (disposed) return;
      frameId = window.requestAnimationFrame(animate);

      const dtSec =
        simTimeRef.current.lastFramePerf > 0
          ? Math.min(0.1, (perfNow - simTimeRef.current.lastFramePerf) / 1000)
          : 0.016;
      simTimeRef.current.lastFramePerf = perfNow;

      const isPaused = pausedRef.current;
      if (!isPaused) {
        if (speedRef.current === 1 && Math.abs(simTimeRef.current.currentMs - Date.now()) < 2500) {
          simTimeRef.current.currentMs = Date.now();
        } else {
          simTimeRef.current.currentMs += dtSec * 1000 * speedRef.current;
        }
      }

      const simDate = new Date(simTimeRef.current.currentMs);

      const sunVec = sunDirectionVec3(simDate);
      earthUniforms.uSunDir.value.set(sunVec.x, sunVec.y, sunVec.z);
      atmosUniforms.uSunDir.value.set(sunVec.x, sunVec.y, sunVec.z);
      earthUniforms.uShowTerminator.value = showTerminatorRef.current ? 1.0 : 0.0;
      atmosUniforms.uShowTerminator.value = showTerminatorRef.current ? 1.0 : 0.0;

      // Update swarm positions
      const swarmSec = simTimeRef.current.currentMs / 1000;
      const swarmPosAttr = swarmGeo.attributes.position as THREE.BufferAttribute;
      const swarmVisAttr = swarmGeo.attributes.aVisible as THREE.BufferAttribute;
      const swarmOn = showSwarmRef.current;
      const activeShells = shellsRef.current;

      for (let i = 0; i < swarm.length; i += 1) {
        const s = swarm[i];
        const vis = swarmOn && activeShells[s.shell] ? 1.0 : 0.0;
        swarmVisAttr.array[i] = vis;
        if (vis > 0.5) {
          const p = swarmPositionAt(s, swarmSec);
          swarmPosAttr.array[i * 3] = p.x;
          swarmPosAttr.array[i * 3 + 1] = p.y;
          swarmPosAttr.array[i * 3 + 2] = p.z;
        }
      }
      swarmPosAttr.needsUpdate = true;
      swarmVisAttr.needsUpdate = true;

      if (Math.abs(simTimeRef.current.currentMs - lastOrbitRefreshMs) > 18_000) {
        rebuildOrbitalPaths(simDate);
      }

      // Propagate the 12 real CelesTrak SGP4 satellites
      const nextLive: Record<number, SatelliteTelemetry> = {};
      const selId = selectedIdRef.current;
      const hovId = hoveredIdRef.current;
      const pulse = 1 + Math.sin(perfNow * 0.0045) * 0.22;

      let selectedFix: SatelliteTelemetry | null = null;
      let selectedShell: ShellId | null = null;

      for (const item of satVisuals) {
        const visible = activeShells[item.track.shell];
        const fix = telemetryFromSatrec(item.satrec, simDate);
        if (fix) nextLive[item.track.catalogId] = fix;

        const isSel = selId === item.track.catalogId;
        const isHov = hovId === item.track.catalogId;
        const dimmed = selId != null && !isSel;

        item.orbitLine.visible = visible;
        item.trailLine.visible = visible;
        item.futureLine.visible = visible;
        item.marker.visible = visible && Boolean(fix);
        item.halo.visible = visible && Boolean(fix);
        item.hitMesh.visible = visible && Boolean(fix);

        item.orbitMat.opacity = isSel ? 0.65 : dimmed ? 0.06 : isHov ? 0.45 : 0.22;
        item.trailMat.opacity = isSel ? 1.0 : dimmed ? 0.16 : 0.9;
        item.futureMat.opacity = isSel ? 0.68 : dimmed ? 0.1 : 0.44;

        if (fix && visible) {
          const r = altitudeToGlobeRadius(fix.altKm);
          const pos = geodeticToVec3(fix.lat, fix.lon, r);
          item.marker.position.set(pos.x, pos.y, pos.z);
          item.halo.position.set(pos.x, pos.y, pos.z);
          item.halo.lookAt(camera.position);
          item.hitMesh.position.set(pos.x, pos.y, pos.z);

          const scale = isSel ? 1.48 : isHov ? 1.25 : 1.0;
          item.marker.scale.setScalar(scale);
          item.halo.scale.setScalar((isSel ? 1.72 : 1.12) * (isPaused || reducedMotion ? 1 : pulse));
          item.haloMat.opacity = isSel ? 0.96 : dimmed ? 0.18 : 0.68;

          if (isSel) {
            selectedFix = fix;
            selectedShell = item.track.shell;
          }
        }
      }

      if (liveRef) liveRef.current = nextLive;

      // Selected satellite nadir beam & ground footprint cone
      if (selectedFix && selectedShell && showFootprintRef.current) {
        const satVec = geodeticToVec3(
          selectedFix.lat,
          selectedFix.lon,
          altitudeToGlobeRadius(selectedFix.altKm),
        );
        const surfVec = geodeticToVec3(selectedFix.lat, selectedFix.lon, GLOBE_RADIUS + 0.004);
        const shellCol = palette.shellColors[selectedShell];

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
          selectedFix.lat,
          selectedFix.lon,
          selectedFix.altKm,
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

      // Observer pin
      const obs = observerRef.current;
      if (obs && Number.isFinite(obs.lat) && Number.isFinite(obs.lon)) {
        const oVec = geodeticToVec3(obs.lat, obs.lon, GLOBE_RADIUS + 0.008);
        obsGroup.visible = true;
        obsPin.position.set(oVec.x, oVec.y, oVec.z);
        obsRing.position.set(oVec.x, oVec.y, oVec.z);
        obsRing.lookAt(oVec.x * 2, oVec.y * 2, oVec.z * 2);
        obsRing.scale.setScalar(
          isPaused || reducedMotion ? 1 : 0.9 + Math.sin(perfNow * 0.006) * 0.25,
        );
      } else {
        obsGroup.visible = false;
      }

      // Camera orbit smoothing + follow + graceful framing shift when right drawer opens
      const cam = camStateRef.current;
      if (presetRef.current === "follow" && selectedFix) {
        cam.targetLat = Math.max(-75, Math.min(75, selectedFix.lat));
        cam.targetLon = selectedFix.lon;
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

      // Shift globe slightly left when the right-side drawer is open on desktop viewports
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

      if (perfNow - lastUiSyncPerf > 160) {
        lastUiSyncPerf = perfNow;
        setClockText(formatUtcStamp(simDate.toISOString()));
        setSelectedTelemetry(selectedFix);
        setSimOffsetMs(simTimeRef.current.currentMs - Date.now());
        onTickRef.current?.(nextLive, simDate);
      }
    };

    rebuildOrbitalPaths(new Date(simTimeRef.current.currentMs));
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
      atmosGeo.dispose();
      atmosMat.dispose();
      starGeo.dispose();
      starMat.dispose();
      gimbalGeo.dispose();
      gimbalMat.dispose();
      swarmGeo.dispose();
      swarmMat.dispose();
      markerGeo.dispose();
      haloGeo.dispose();
      hitGeo.dispose();
      hitMat.dispose();
      nadirGeo.dispose();
      nadirMat.dispose();
      footprintGeo.dispose();
      footprintMat.dispose();
      groundPinGeo.dispose();
      groundPinMat.dispose();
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
  }, [satrecs, swarm, liveRef]);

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

  if (webglError) {
    return (
      <div className="globe-fallback">
        <p>
          Interactive 3D globe requires WebGL. Open the <strong>Tracks</strong>{" "}
          panel below to view the live 2D ground-track map and SGP4 telemetry table.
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
        aria-label="Interactive 3D Earth globe showing live Starlink SGP4 orbits and inclination shells. Drag or use arrow keys to rotate, scroll or press plus and minus to zoom, press zero to reset, press space to pause motion."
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
            {isTimeShifted ? `SIM ${speed}×` : "LIVE"} · {clockText}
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

      {/* Hover quick-tag when hovering an unselected spacecraft */}
      {hoveredTrack && hoveredTrack.catalogId !== selectedId ? (
        <div className="globe-hover-chip" aria-hidden="true">
          <span className="track-swatch" data-shell={hoveredTrack.shell} />
          <strong>{hoveredTrack.name}</strong>
          <span>{hoveredTrack.inclinationDeg.toFixed(1)}° · Click to track</span>
        </div>
      ) : null}

      {/* Selected satellite live telemetry inspector */}
      {selectedTrack && selectedTelemetry ? (
        <aside
          className={
            drawerOpen
              ? "globe-telemetry-card is-shifted"
              : "globe-telemetry-card"
          }
          aria-label={`Telemetry for ${selectedTrack.name}`}
        >
          <div className="telemetry-head">
            <div className="telemetry-title-wrap">
              <span
                className="track-swatch"
                data-shell={selectedTrack.shell}
                aria-hidden="true"
              />
              <div>
                <p className="telemetry-name">{selectedTrack.name}</p>
                <p className="telemetry-id">
                  NORAD {selectedTrack.catalogId} ·{" "}
                  {selectedTrack.inclinationDeg.toFixed(2)}° shell
                </p>
              </div>
            </div>
            <button
              type="button"
              className="hud-close-btn"
              aria-label={`Close ${selectedTrack.name} telemetry`}
              {...pressProps(() => onSelect(null))}
            >
              ×
            </button>
          </div>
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
            <div>
              <dt>Period</dt>
              <dd>{selectedTrack.periodMin.toFixed(1)} min</dd>
            </div>
            <div>
              <dt>Footprint</dt>
              <dd>~950 km radius</dd>
            </div>
          </dl>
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
          </div>
        </aside>
      ) : null}

      {/* Bottom orbital controls (shells, viewpoints, layers, time warp) */}
      <div
        className={drawerOpen ? "globe-controls-bar is-shifted" : "globe-controls-bar"}
      >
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
            Swarm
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
