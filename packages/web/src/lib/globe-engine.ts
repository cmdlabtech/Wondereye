import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Landmark } from "./landmarks";
import { EARTH_URL_4K, EARTH_URL_8K, FLY_PLACE_DIST, type MarkerPick } from "./globe-types";
import { EARTH_HD_MEDIA, pickEarthTier } from "./earth-texture";
import { createAtmosphereMesh, createEarthMaterial, SCENE_BG, studioLightDir } from "./globe-look";

export type { MarkerKind, MarkerPick } from "./globe-types";
export { FLY_LANDMARK_DIST, FLY_PLACE_DIST } from "./globe-types";

export type GlobeViewInfo = {
  lat: number;
  lng: number;
  dist: number;
  flying: boolean;
};

type OrbitInternals = OrbitControls & {
  _spherical: THREE.Spherical;
  _sphericalDelta: THREE.Spherical;
  _panOffset: THREE.Vector3;
  _quat: THREE.Quaternion;
  _quatInverse: THREE.Quaternion;
  _scale: number;
  state: number;
};

type FlyAnim = {
  start: THREE.Vector3;
  end: THREE.Vector3;
  startLen: number;
  endLen: number;
  bump: number;
  elapsed: number;
  duration: number;
  resolve: () => void;
};

let earthTex: THREE.Texture | null = null;
const earthTexWaiters: Array<(tex: THREE.Texture) => void> = [];

function applyEarthTex(tex: THREE.Texture) {
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
}

/** MAX_TEXTURE_SIZE from a throwaway context (the globe's renderer does not exist yet). */
function probeMaxTextureSize(): number {
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) return 0;
    const size = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return size;
  } catch {
    return 0;
  }
}

/** 8K only for wide fine-pointer screens whose GPU takes 8192px textures; 4K everywhere else. */
function earthUrl(): string {
  const hdMedia = window.matchMedia(EARTH_HD_MEDIA).matches;
  const tier = pickEarthTier({
    hdMedia,
    // Probe only when it matters, so phones never spin up an extra WebGL context.
    maxTextureSize: hdMedia ? probeMaxTextureSize() : 0,
    deviceMemory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
  });
  return tier === "8k" ? EARTH_URL_8K : EARTH_URL_4K;
}

function preloadEarthTexture() {
  if (typeof window === "undefined" || earthTex) return;
  new THREE.TextureLoader().load(
    earthUrl(),
    (tex) => {
      applyEarthTex(tex);
      earthTex = tex;
      for (const wait of earthTexWaiters) wait(tex);
      earthTexWaiters.length = 0;
    },
    undefined,
    () => {
      for (const wait of earthTexWaiters) wait(makeSolidTex(118, 148, 168) as unknown as THREE.Texture);
      earthTexWaiters.length = 0;
    },
  );
}

function whenEarthTexture(cb: (tex: THREE.Texture) => void) {
  if (earthTex) {
    cb(earthTex);
    return;
  }
  earthTexWaiters.push(cb);
  preloadEarthTexture();
}

preloadEarthTexture();
const GLOBE_R = 1;
const UP = new THREE.Vector3(0, 1, 0);
const PIN_MIN_PX = 11;
const PIN_MAX_PX = 18;
const PIN_IDLE = new THREE.Color(0xffffff);
const PIN_ON = new THREE.Color(0xffe7d6);
const PIN_DIM = new THREE.Color(0x908880);
const MIN_DIST = 1.2;
const MAX_DIST = 4;
const START_LAT = 16;
const START_LNG = 18;
const START_DIST = 2.5;
const IDLE_SPIN = (Math.PI * 2) / 42;
const _east = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _segA = new THREE.Vector3();
const _segB = new THREE.Vector3();
const _projWorld = new THREE.Vector3();
const _projCam = new THREE.Vector3();
const _projN = new THREE.Vector3();
const _projClip = new THREE.Vector3();
const _limb = new THREE.Vector3();
const _limbC = new THREE.Vector3();
const _limbE = new THREE.Vector3();
const _light = new THREE.Vector3();
const _camUp = new THREE.Vector3();

function latLngToVec(lat: number, lng: number, radius = GLOBE_R, out = new THREE.Vector3()): THREE.Vector3 {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lng + 180) * (Math.PI / 180);
  return out.set(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  );
}

function vecToLatLng(v: THREE.Vector3): { lat: number; lng: number } {
  const n = v.clone().normalize();
  const lat = 90 - Math.acos(THREE.MathUtils.clamp(n.y, -1, 1)) * (180 / Math.PI);
  const theta = Math.atan2(n.z, -n.x);
  let lng = (theta * 180) / Math.PI - 180;
  if (lng < -180) lng += 360;
  if (lng > 180) lng -= 360;
  return { lat, lng };
}

function slerpDir(a: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3): THREE.Vector3 {
  const na = a.clone().normalize();
  const nb = b.clone().normalize();
  const dot = THREE.MathUtils.clamp(na.dot(nb), -1, 1);
  const theta = Math.acos(dot);
  if (theta < 1e-5) return out.copy(na).lerp(nb, t).normalize();
  const sinT = Math.sin(theta);
  return out
    .copy(na)
    .multiplyScalar(Math.sin((1 - t) * theta) / sinT)
    .addScaledVector(nb, Math.sin(t * theta) / sinT)
    .normalize();
}

function easeInOutQuint(t: number): number {
  return t < 0.5 ? 16 * t * t * t * t * t : 1 - (-2 * t + 2) ** 5 / 2;
}

function scheduleIdle(cb: () => void, timeout = 800) {
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(cb, { timeout });
    return;
  }
  window.setTimeout(cb, Math.min(timeout, 250));
}

function makeSolidTex(r: number, g: number, b: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

let pinTex: THREE.CanvasTexture | null = null;

function getPinTexture(): THREE.CanvasTexture {
  if (pinTex) return pinTex;
  const s = 256;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const g = c.getContext("2d");
  if (!g) {
    pinTex = new THREE.CanvasTexture(c);
    return pinTex;
  }
  const cx = s / 2;
  const glow = g.createRadialGradient(cx, cx, s * 0.16, cx, cx, s * 0.48);
  glow.addColorStop(0, "rgba(208, 61, 42, 0.42)");
  glow.addColorStop(0.55, "rgba(208, 61, 42, 0.12)");
  glow.addColorStop(1, "rgba(208, 61, 42, 0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, s, s);
  g.beginPath();
  g.arc(cx, cx, s * 0.22, 0, Math.PI * 2);
  g.fillStyle = "#fff6ee";
  g.fill();
  g.beginPath();
  g.arc(cx, cx, s * 0.155, 0, Math.PI * 2);
  g.fillStyle = "#d03d2a";
  g.fill();
  pinTex = new THREE.CanvasTexture(c);
  pinTex.colorSpace = THREE.SRGBColorSpace;
  pinTex.needsUpdate = true;
  return pinTex;
}

function simplifyPolylines(lines: number[][][], minDeg: number): number[][][] {
  const out: number[][][] = [];
  for (const line of lines) {
    if (line.length < 2) continue;
    const pts = [line[0]];
    for (let i = 1; i < line.length - 1; i++) {
      const a = pts[pts.length - 1];
      const b = line[i];
      if (Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]) >= minDeg) pts.push(b);
    }
    pts.push(line[line.length - 1]);
    if (pts.length >= 2) out.push(pts);
  }
  return out;
}

function polylinesToSegments(lines: number[][][], radius: number): Float32Array {
  const pts: number[] = [];
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      if (Math.abs(b[0] - a[0]) > 180) continue;
      latLngToVec(a[1], a[0], radius, _segA);
      latLngToVec(b[1], b[0], radius, _segB);
      pts.push(_segA.x, _segA.y, _segA.z, _segB.x, _segB.y, _segB.z);
    }
  }
  return new Float32Array(pts);
}

export type GlobeHandlers = {
  onPick: (pick: MarkerPick | null) => void;
  onHover: (pick: MarkerPick | null) => void;
  onReady: () => void;
};

export class WonderGlobe {
  readonly canvas: HTMLCanvasElement;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private controls: OrbitControls;
  private earth: THREE.Mesh;
  private earthMat: THREE.ShaderMaterial;
  private atmosphere: THREE.Mesh;
  private pinPoints: THREE.Points | null = null;
  private pinPicks: MarkerPick[] = [];
  private pinColors: THREE.Float32BufferAttribute | null = null;
  private geoMarker: THREE.Sprite | null = null;
  private geoPick: MarkerPick | null = null;
  private ripples: { mesh: THREE.Mesh; age: number }[] = [];
  private pulseGeom = new THREE.RingGeometry(0.008, 0.012, 24);
  private countryMat: THREE.LineBasicMaterial | null = null;
  private stateMat: THREE.LineBasicMaterial | null = null;
  private borderMats: THREE.LineBasicMaterial[] = [];
  private statesLoaded = false;
  private statesLoading = false;
  private lastBorderDist = 0;
  private presentation: "hero" | "map" = "hero";
  private interactive = false;
  private container: HTMLElement;
  private handlers: GlobeHandlers;
  private landmarks: Landmark[] = [];
  private flying = false;
  private flyAnim: FlyAnim | null = null;
  private focusLandmark: Landmark | null = null;
  private typeFilter: Set<string> | null = null;
  private reducedMotion: boolean;
  private ignorePickUntil = 0;
  private lastInput = 0;
  private hovered: MarkerPick | null = null;
  private selected: MarkerPick | null = null;
  private pointer = new THREE.Vector2();
  private raycaster = new THREE.Raycaster();
  private downX = 0;
  private downY = 0;
  private raf = 0;
  private disposed = false;
  private painted = false;
  private lastTick = 0;
  private holdIdle = false;
  private resizePaused = false;
  private wantSpin = true;

  get ready() {
    return this.painted;
  }

  get isDisposed() {
    return this.disposed;
  }

  constructor(container: HTMLElement, handlers: GlobeHandlers) {
    this.container = container;
    this.handlers = handlers;
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(SCENE_BG);

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 10);
    this.camera.position.copy(latLngToVec(START_LAT, START_LNG, START_DIST));
    this.camera.lookAt(0, 0, 0);

    const bootDpr = window.devicePixelRatio || 1;
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(bootDpr, 1));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setClearColor(SCENE_BG, 1);
    this.canvas = this.renderer.domElement;
    this.canvas.style.display = "block";
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.touchAction = "none";
    this.canvas.style.cursor = "grab";
    container.appendChild(this.canvas);

    this.earthMat = createEarthMaterial(makeSolidTex(118, 148, 168));
    this.earth = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R, 160, 120), this.earthMat);
    this.earth.name = "globe";
    this.scene.add(this.earth);
    this.atmosphere = createAtmosphereMesh(GLOBE_R);
    this.scene.add(this.atmosphere);

    this.pulseGeom.rotateX(-Math.PI / 2);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = this.reducedMotion ? 0.18 : 0.062;
    this.controls.minDistance = MIN_DIST;
    this.controls.maxDistance = MAX_DIST;
    this.controls.rotateSpeed = 0.85;
    this.controls.zoomSpeed = 1.15;
    this.controls.autoRotate = false;
    this.controls.autoRotateSpeed = 0;
    this.wantSpin = !this.reducedMotion;
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.syncLight();
    this.syncAtmosphere();

    this.lastInput = performance.now();
    this.controls.addEventListener("start", () => {
      this.lastInput = performance.now();
      this.wantSpin = false;
    });
    this.controls.addEventListener("end", () => {
      this.lastInput = performance.now();
    });

    this.raycaster.params.Points = { threshold: 0.05 };
    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerleave", this.onPointerLeave);
    this.canvas.addEventListener("dblclick", this.onDblClick);

    this.sizeRenderer();
    this.ro.observe(container);
    this.lastTick = performance.now();
    this.renderer.render(this.scene, this.camera);
    this.loop();
    whenEarthTexture((tex) => {
      if (this.disposed) return;
      tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      const prev = this.earthMat.uniforms.map.value as THREE.Texture | null;
      this.earthMat.uniforms.map.value = tex;
      this.earthMat.uniformsNeedUpdate = true;
      if (prev && prev !== earthTex && prev !== tex) prev.dispose();
      this.syncLight();
      this.renderer.render(this.scene, this.camera);
      this.notifyReady();
    });
    scheduleIdle(() => {
      if (!this.disposed) void this.loadBorders("c");
    }, 800);
  }

  private notifyReady() {
    if (this.painted) return;
    this.painted = true;
    this.handlers.onReady();
  }

  private ro = new ResizeObserver(() => this.sizeRenderer());

  setResizePaused(paused: boolean) {
    if (this.resizePaused === paused) return;
    this.resizePaused = paused;
    if (!paused) this.sizeRenderer();
  }

  private sizeRenderer() {
    if (this.resizePaused) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    const minSideFov = 60;
    this.camera.fov =
      w >= h
        ? minSideFov
        : THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(minSideFov) / 2) * (h / w)));
    this.camera.updateProjectionMatrix();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.syncPinSize();
  }

  private syncPinSize() {
    if (!this.pinPoints) return;
    const dist = this.camera.position.length();
    const h = Math.max(1, this.container.clientHeight);
    const distToSurf = Math.max(dist - GLOBE_R, 0.18);
    const t = THREE.MathUtils.clamp(THREE.MathUtils.inverseLerp(MIN_DIST, 2.7, dist), 0, 1);
    const targetPx = THREE.MathUtils.lerp(PIN_MAX_PX, PIN_MIN_PX, t);
    const mat = this.pinPoints.material as THREE.PointsMaterial;
    mat.size = (targetPx * 2 * distToSurf) / h;
    if (this.geoMarker) {
      const world = targetPx * ((2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) * distToSurf) / h);
      this.geoMarker.scale.setScalar(world);
    }
  }

  private async loadBorders(kind: "c" | "s") {
    if (kind === "s") {
      if (this.statesLoaded || this.statesLoading || this.presentation !== "map") return;
      this.statesLoading = true;
    }
    try {
      const res = await fetch(kind === "c" ? "/borders-c.json" : "/borders-s.json");
      if (!res.ok || this.disposed) return;
      const lines = (await res.json()) as number[][][];
      if (this.disposed) return;
      if (kind === "c" && !this.countryMat) {
        this.countryMat = this.addBorderLayer(simplifyPolylines(lines, 0.45), 0x2a241c, 0.12, GLOBE_R * 1.003);
      }
      if (kind === "s" && !this.stateMat) {
        this.stateMat = this.addBorderLayer(simplifyPolylines(lines, 0.9), 0x3d3428, 0, GLOBE_R * 1.0022);
        this.statesLoaded = true;
      }
      this.fadeBorders();
    } catch {
      /* borders are decorative */
    } finally {
      if (kind === "s") this.statesLoading = false;
    }
  }

  private addBorderLayer(
    lines: number[][][],
    color: number,
    opacity: number,
    radius: number,
  ): THREE.LineBasicMaterial | null {
    const positions = polylinesToSegments(lines, radius);
    if (positions.length < 6) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
    });
    const mesh = new THREE.LineSegments(geo, mat);
    mesh.renderOrder = 3;
    mesh.raycast = () => {};
    this.scene.add(mesh);
    this.borderMats.push(mat);
    return mat;
  }

  private fadeBorders() {
    const dist = this.camera.position.length();
    if (Math.abs(dist - this.lastBorderDist) < 0.012) return;
    this.lastBorderDist = dist;
    const zoom = THREE.MathUtils.clamp(THREE.MathUtils.inverseLerp(2.35, 1.38, dist), 0, 1);
    if (this.countryMat) this.countryMat.opacity = THREE.MathUtils.lerp(0.08, 0.18, zoom);
    if (this.presentation === "map" && zoom > 0.12) void this.loadBorders("s");
    if (this.stateMat) {
      this.stateMat.opacity = zoom < 0.12 ? 0 : THREE.MathUtils.lerp(0, 0.14, zoom);
      this.stateMat.visible = this.stateMat.opacity > 0.01;
    }
  }

  setLandmarks(list: Landmark[]) {
    this.landmarks = list;
    this.rebuildMarkers();
  }

  setFocus(lm: Landmark | null) {
    this.focusLandmark = lm;
    this.selected = null;
    if (lm) {
      const hit = this.pinPicks.find((p) => p.landmark && this.isFocus(p.landmark));
      if (hit) this.selected = hit;
    }
    this.tintPins();
  }

  setTypeFilter(types: string[] | null) {
    this.typeFilter = types && types.length ? new Set(types) : null;
    this.tintPins();
  }

  visibleLandmarks(limit = 24): Landmark[] {
    if (!this.pinPoints) return [];
    const pos = this.pinPoints.geometry.getAttribute("position");
    const camLen = this.camera.position.length();
    if (camLen < 1e-5) return [];
    const hits: { lm: Landmark; score: number }[] = [];
    for (let i = 0; i < this.pinPicks.length; i++) {
      const lm = this.pinPicks[i].landmark;
      if (!lm) continue;
      if (this.typeFilter && !this.typeFilter.has(lm.type)) continue;
      _tmp.set(pos.getX(i), pos.getY(i), pos.getZ(i));
      const score = _tmp.dot(this.camera.position) / (_tmp.length() * camLen);
      if (score < 0.42) continue;
      hits.push({ lm, score });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit).map((h) => h.lm);
  }

  getView(): GlobeViewInfo {
    const { lat, lng } = vecToLatLng(this.camera.position);
    return {
      lat,
      lng,
      dist: this.camera.position.length(),
      flying: this.flying,
    };
  }

  project(lat: number, lng: number, lift = 0.02): { x: number; y: number; visible: boolean } | null {
    latLngToVec(lat, lng, GLOBE_R + lift, _projWorld);
    _projCam.copy(this.camera.position).normalize();
    _projN.copy(_projWorld).normalize();
    _projClip.copy(_projWorld).project(this.camera);
    const visible =
      _projN.dot(_projCam) > 0.08 &&
      _projClip.z < 1 &&
      Math.abs(_projClip.x) < 1.2 &&
      Math.abs(_projClip.y) < 1.2;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    return {
      x: (_projClip.x * 0.5 + 0.5) * w,
      y: (-_projClip.y * 0.5 + 0.5) * h,
      visible,
    };
  }

  private framedCameraPos(lat: number, lng: number, distance: number): THREE.Vector3 {
    const pos = latLngToVec(lat, lng, distance);
    _dir.copy(pos).normalize();
    _east.crossVectors(UP, _dir);
    if (_east.lengthSq() < 1e-10) return pos;
    _east.normalize();
    _dir.applyAxisAngle(_east, -THREE.MathUtils.degToRad(2.6));
    return _dir.multiplyScalar(distance);
  }

  async flyTo(lat: number, lng: number, distance: number, duration = 1600): Promise<void> {
    if (this.disposed) return;
    if (this.flyAnim) {
      this.flyAnim.resolve();
      this.flyAnim = null;
    }

    this.wantSpin = false;
    this.controls.enabled = false;
    this.controls.target.set(0, 0, 0);
    this.clearControlInertia();

    const start = this.camera.position.clone();
    const end = this.framedCameraPos(lat, lng, distance);
    const startLen = Math.max(start.length(), MIN_DIST);
    const endLen = end.length();
    const ang = start.angleTo(end);
    const bump = this.reducedMotion ? 0 : Math.min(0.42, ang * 0.3);
    const dur = this.reducedMotion ? 0 : duration / 1000;

    this.flying = true;
    this.lastInput = performance.now();

    return new Promise((resolve) => {
      this.flyAnim = {
        start,
        end,
        startLen,
        endLen,
        bump,
        elapsed: 0,
        duration: dur,
        resolve,
      };
    });
  }

  dropGeocode(lat: number, lng: number, label: string) {
    if (this.geoMarker) {
      this.scene.remove(this.geoMarker);
      this.geoMarker.material.dispose();
      this.geoMarker = null;
    }
    const mat = new THREE.SpriteMaterial({
      map: getPinTexture(),
      transparent: true,
      depthTest: true,
      depthWrite: false,
      sizeAttenuation: true,
      color: 0xffffff,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.center.set(0.5, 0.5);
    latLngToVec(lat, lng, GLOBE_R * 1.01, _tmp);
    sprite.position.copy(_tmp);
    sprite.scale.setScalar(0.028);
    this.scene.add(sprite);
    this.geoMarker = sprite;
    this.geoPick = { kind: "geocode", lat, lng, label };
  }

  suppressPicks(ms = 400) {
    this.ignorePickUntil = performance.now() + ms;
  }

  setSpin(on: boolean) {
    if (this.reducedMotion) return;
    if (this.holdIdle && on) return;
    this.wantSpin = on;
    this.lastInput = performance.now();
  }

  holdIdleSpin(held: boolean) {
    this.holdIdle = held;
    if (held) this.wantSpin = false;
  }

  get spinning() {
    return this.wantSpin;
  }

  freezeView() {
    if (this.flyAnim) {
      this.flyAnim.resolve();
      this.flyAnim = null;
    }
    this.flying = false;
    this.wantSpin = false;
    this.holdIdle = true;
    this.syncControlsToCamera();
  }

  pullBack(duration = 900): Promise<void> {
    const from = this.camera.position.clone();
    const startLen = Math.max(from.length(), MIN_DIST);
    this.holdIdle = false;
    if (startLen >= START_DIST - 0.05) {
      this.wantSpin = !this.reducedMotion;
      return Promise.resolve();
    }
    if (this.flyAnim) {
      this.flyAnim.resolve();
      this.flyAnim = null;
    }
    this.wantSpin = false;
    this.controls.enabled = false;
    this.controls.target.set(0, 0, 0);
    this.clearControlInertia();
    const end = from.clone().normalize().multiplyScalar(START_DIST);
    const dur = this.reducedMotion ? 0 : duration / 1000;
    this.flying = true;
    this.lastInput = performance.now();
    return new Promise((resolve) => {
      this.flyAnim = {
        start: from,
        end,
        startLen,
        endLen: START_DIST,
        bump: 0,
        elapsed: 0,
        duration: dur,
        resolve,
      };
    });
  }

  setPresentation(mode: "hero" | "map", opts?: { interactive?: boolean }) {
    const hero = mode === "hero";
    const interactive = opts?.interactive ?? !hero;
    const changed = this.presentation !== mode;
    this.presentation = mode;
    this.interactive = interactive;
    this.controls.enabled = interactive;
    this.controls.enableRotate = interactive;
    this.controls.enableZoom = interactive;
    this.canvas.style.pointerEvents = interactive ? "auto" : "none";
    this.canvas.style.cursor = interactive ? "grab" : "default";
    if (hero) {
      this.holdIdle = false;
      if (changed) void this.pullBack();
      else if (!this.flying) this.wantSpin = !this.reducedMotion;
    }
    if (this.landmarks.length && !this.pinPoints) this.rebuildMarkers();
    if (this.pinPoints) this.pinPoints.visible = !hero;
    if (changed) this.sizeRenderer();
  }

  attach(container: HTMLElement) {
    if (this.container === container) return;
    this.ro.unobserve(this.container);
    this.container = container;
    container.appendChild(this.canvas);
    this.ro.observe(container);
    this.sizeRenderer();
  }

  setHandlers(handlers: Partial<GlobeHandlers>) {
    this.handlers = { ...this.handlers, ...handlers };
  }

  globeScreenRadius(): number {
    _projCam.copy(this.camera.position).normalize();
    _limb.crossVectors(_projCam, UP);
    if (_limb.lengthSq() < 1e-8) _limb.set(1, 0, 0);
    _limb.normalize().multiplyScalar(GLOBE_R);
    _limbC.set(0, 0, 0).project(this.camera);
    _limbE.copy(_limb).project(this.camera);
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const dx = (_limbE.x - _limbC.x) * 0.5 * w;
    const dy = (_limbE.y - _limbC.y) * 0.5 * h;
    return Math.max(24, Math.hypot(dx, dy));
  }

  dispose() {
    this.disposed = true;
    if (this.flyAnim) {
      this.flyAnim.resolve();
      this.flyAnim = null;
    }
    this.flying = false;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
    this.canvas.removeEventListener("dblclick", this.onDblClick);
    this.controls.dispose();
    for (const r of this.ripples) {
      this.scene.remove(r.mesh);
      (r.mesh.material as THREE.Material).dispose();
    }
    this.ripples.length = 0;
    this.earth.geometry.dispose();
    const earthMap = this.earthMat.uniforms.map.value as THREE.Texture | null;
    if (earthMap && earthMap !== earthTex) earthMap.dispose();
    this.earthMat.dispose();
    this.scene.remove(this.atmosphere);
    this.atmosphere.geometry.dispose();
    (this.atmosphere.material as THREE.Material).dispose();
    this.pulseGeom.dispose();
    this.scene.traverse((obj) => {
      if (obj instanceof THREE.LineSegments) obj.geometry.dispose();
    });
    for (const mat of this.borderMats) mat.dispose();
    this.clearPins();
    if (this.geoMarker) {
      this.scene.remove(this.geoMarker);
      this.geoMarker.material.dispose();
      this.geoMarker = null;
    }
    this.renderer.dispose();
    this.canvas.remove();
  }

  private orbit(): OrbitInternals {
    return this.controls as OrbitInternals;
  }

  private clearControlInertia() {
    const c = this.orbit();
    c._sphericalDelta.set(0, 0, 0);
    c._panOffset.set(0, 0, 0);
    c._scale = 1;
    c.state = -1;
  }

  private syncControlsToCamera() {
    const c = this.orbit();
    this.controls.target.set(0, 0, 0);
    this.clearControlInertia();
    _tmp.copy(this.camera.position).sub(this.controls.target);
    _tmp.applyQuaternion(c._quat);
    c._spherical.setFromVector3(_tmp);
    this.camera.lookAt(this.controls.target);
  }

  private finishFly() {
    const f = this.flyAnim;
    if (!f) return;
    this.camera.position.copy(f.end);
    this.syncControlsToCamera();
    this.flying = false;
    this.flyAnim = null;
    this.controls.enabled = this.interactive;
    this.controls.enableRotate = this.interactive;
    this.controls.enableZoom = this.interactive;
    this.canvas.style.pointerEvents = this.interactive ? "auto" : "none";
    this.canvas.style.cursor = this.interactive ? "grab" : "default";
    this.wantSpin = this.presentation === "hero" && !this.reducedMotion;
    this.lastInput = performance.now();
    f.resolve();
  }

  private stepFly(dt: number) {
    const f = this.flyAnim;
    if (!f) return;
    f.elapsed += dt;
    const t = f.duration <= 0 ? 1 : Math.min(1, f.elapsed / f.duration);
    const e = easeInOutQuint(t);
    slerpDir(f.start, f.end, e, this.camera.position);
    const dist = THREE.MathUtils.lerp(f.startLen, f.endLen, e) + Math.sin(Math.PI * e) * f.bump;
    this.camera.position.multiplyScalar(dist);
    this.camera.lookAt(0, 0, 0);
    if (t >= 1) this.finishFly();
  }

  private isFocus(lm: Landmark): boolean {
    const f = this.focusLandmark;
    return !!f && f.name === lm.name && Math.abs(f.lat - lm.lat) < 1e-5 && Math.abs(f.lng - lm.lng) < 1e-5;
  }

  private clearPins() {
    if (this.pinPoints) {
      this.scene.remove(this.pinPoints);
      this.pinPoints.geometry.dispose();
      (this.pinPoints.material as THREE.Material).dispose();
      this.pinPoints = null;
    }
    this.pinColors = null;
    this.pinPicks = [];
  }

  private rebuildMarkers() {
    this.clearPins();
    this.selected = null;
    const n = this.landmarks.length;
    if (!n) return;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    this.pinPicks = [];
    for (let i = 0; i < n; i++) {
      const lm = this.landmarks[i];
      latLngToVec(lm.lat, lm.lng, GLOBE_R * 1.01, _tmp);
      pos[i * 3] = _tmp.x;
      pos[i * 3 + 1] = _tmp.y;
      pos[i * 3 + 2] = _tmp.z;
      col[i * 3] = 1;
      col[i * 3 + 1] = 1;
      col[i * 3 + 2] = 1;
      const data: MarkerPick = { kind: "pin", lat: lm.lat, lng: lm.lng, landmark: lm };
      this.pinPicks.push(data);
      if (this.focusLandmark && this.isFocus(lm)) this.selected = data;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const colors = new THREE.Float32BufferAttribute(col, 3);
    geo.setAttribute("color", colors);
    this.pinColors = colors;
    const mat = new THREE.PointsMaterial({
      map: getPinTexture(),
      vertexColors: true,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      size: 16,
      sizeAttenuation: true,
      alphaTest: 0.08,
    });
    this.pinPoints = new THREE.Points(geo, mat);
    this.pinPoints.renderOrder = 4;
    this.pinPoints.visible = this.presentation === "map";
    this.scene.add(this.pinPoints);
    this.syncPinSize();
    this.tintPins();
  }

  private tintPins() {
    if (!this.pinColors) return;
    const arr = this.pinColors.array as Float32Array;
    for (let i = 0; i < this.pinPicks.length; i++) {
      const pick = this.pinPicks[i];
      const lm = pick.landmark;
      const on = this.selected === pick || this.hovered === pick;
      const dim = !!(this.typeFilter && lm && !this.typeFilter.has(lm.type));
      const c = dim && !on ? PIN_DIM : on ? PIN_ON : PIN_IDLE;
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
    this.pinColors.needsUpdate = true;
  }

  private hitPin(clientX: number, clientY: number): MarkerPick | null {
    if (!this.pinPoints || this.presentation !== "map") return null;
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObject(this.pinPoints, false);
    const idx = hits[0]?.index;
    if (idx == null) return null;
    return this.pinPicks[idx] ?? null;
  }

  private hitEarth(clientX: number, clientY: number): THREE.Intersection | null {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.raycaster.intersectObject(this.earth, false)[0] ?? null;
  }

  private spawnRipple(point: THREE.Vector3) {
    if (this.reducedMotion) return;
    const mat = new THREE.MeshBasicMaterial({
      color: 0xc24e1d,
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(this.pulseGeom, mat);
    const n = point.clone().normalize();
    mesh.position.copy(n).multiplyScalar(GLOBE_R * 1.006);
    mesh.quaternion.setFromUnitVectors(UP, n);
    this.scene.add(mesh);
    this.ripples.push({ mesh, age: 0 });
    while (this.ripples.length > 6) {
      const old = this.ripples.shift();
      if (!old) break;
      this.scene.remove(old.mesh);
      (old.mesh.material as THREE.Material).dispose();
    }
  }

  private onPointerDown = (e: PointerEvent) => {
    this.downX = e.clientX;
    this.downY = e.clientY;
    this.lastInput = performance.now();
    this.wantSpin = false;
    this.canvas.style.cursor = "grabbing";
  };

  private onPointerUp = (e: PointerEvent) => {
    this.canvas.style.cursor = this.hovered ? "pointer" : "grab";
    if (this.flying) return;
    if (performance.now() < this.ignorePickUntil) return;
    if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 7) return;
    const pin = this.hitPin(e.clientX, e.clientY);
    if (pin) {
      this.selected = pin;
      this.tintPins();
      this.handlers.onPick(pin);
      return;
    }
    this.selected = null;
    this.tintPins();
    this.handlers.onPick(null);
    const earth = this.hitEarth(e.clientX, e.clientY);
    if (earth) this.spawnRipple(earth.point);
  };

  private onPointerMove = (e: PointerEvent) => {
    if (this.presentation !== "map" || this.flying) return;
    const pin = this.hitPin(e.clientX, e.clientY);
    if (pin !== this.hovered) {
      this.hovered = pin;
      this.tintPins();
      this.handlers.onHover(pin);
    }
    this.canvas.style.cursor = pin ? "pointer" : "grab";
  };

  private onPointerLeave = () => {
    if (this.hovered) {
      this.hovered = null;
      this.tintPins();
      this.handlers.onHover(null);
    }
    this.canvas.style.cursor = "grab";
  };

  private onDblClick = (e: MouseEvent) => {
    if (this.flying || this.reducedMotion) return;
    const earth = this.hitEarth(e.clientX, e.clientY);
    if (!earth) return;
    const { lat, lng } = vecToLatLng(earth.point);
    void this.flyTo(lat, lng, FLY_PLACE_DIST, 1100);
  };

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min((now - this.lastTick) / 1000, 0.1);
    this.lastTick = now;
    if (this.flyAnim) {
      this.stepFly(dt);
    } else {
      const dragging = this.orbit().state !== -1;
      if (this.wantSpin && !this.reducedMotion && !this.holdIdle && !dragging) {
        this.camera.position.applyAxisAngle(UP, dt * IDLE_SPIN);
        this.camera.lookAt(0, 0, 0);
      }
      this.controls.update(dt);
    }

    if (!this.reducedMotion && !this.flyAnim && !this.wantSpin && !this.holdIdle) {
      if (now - this.lastInput > 8000) this.wantSpin = true;
    }

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.age += dt;
      const k = Math.min(1, r.age / 0.65);
      r.mesh.scale.setScalar(1 + k * 4.2);
      const mat = r.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.5 * (1 - k);
      if (k >= 1) {
        this.scene.remove(r.mesh);
        mat.dispose();
        this.ripples.splice(i, 1);
      }
    }

    this.syncPinSize();
    this.fadeBorders();
    this.syncLight();
    this.syncAtmosphere();
    this.renderer.render(this.scene, this.camera);
  };

  private syncLight() {
    this.camera.updateMatrixWorld();
    studioLightDir(this.camera, _light, _east, _camUp);
    this.earthMat.uniforms.lightDir.value.copy(_light);
  }

  private syncAtmosphere() {
    const dist = this.camera.position.length();
    const k = THREE.MathUtils.smoothstep(dist, 1.38, 1.9);
    const mat = this.atmosphere.material as THREE.ShaderMaterial;
    mat.uniforms.intensity.value = k;
    this.atmosphere.visible = k > 0.02;
  }
}

let sharedGlobe: WonderGlobe | null = null;
let globeUsers = 0;

export function acquireGlobe(container: HTMLElement, handlers: GlobeHandlers): WonderGlobe {
  globeUsers += 1;
  if (sharedGlobe && !sharedGlobe.isDisposed) {
    sharedGlobe.attach(container);
    sharedGlobe.setHandlers(handlers);
    if (sharedGlobe.ready) queueMicrotask(() => handlers.onReady());
    return sharedGlobe;
  }
  sharedGlobe = new WonderGlobe(container, handlers);
  return sharedGlobe;
}

export function releaseGlobe(globe: WonderGlobe) {
  globeUsers = Math.max(0, globeUsers - 1);
  window.setTimeout(() => {
    if (globeUsers > 0 || sharedGlobe !== globe) return;
    globe.dispose();
    sharedGlobe = null;
  }, 0);
}
