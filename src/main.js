import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { MarchingCubes } from "three/addons/objects/MarchingCubes.js";
import "./style.css";

const viewport = document.querySelector("#viewport");
const statusLabel = document.querySelector("#kernel-status");
const loadingScreen = document.querySelector("#loading-screen");
const modelList = document.querySelector("#model-list");
const modelCount = document.querySelector("#model-count");
const propertiesContent = document.querySelector("#properties-content");
const exportButton = document.querySelector("#export-button");
const toast = document.querySelector("#toast");
const loadScreen = document.querySelector("#load-screen");
const loadButton = document.querySelector("#load-button");
const appRoot = document.querySelector("#app");
const sculptState = { tool: "grab", radius: 1, strength: 35, symmetry: { x: false, y: false, z: false } };
document.querySelectorAll("[data-side-tab]").forEach((button) => {
  button.addEventListener("click", () => {
    const tab = button.dataset.sideTab;
    document.querySelectorAll("[data-side-tab]").forEach((item) => item.classList.toggle("active", item === button));
    document.querySelector("#properties-pane").hidden = tab !== "properties";
    document.querySelector("#sculpt-pane").hidden = tab !== "sculpt";
  });
});
document.querySelectorAll("[data-sculpt-tool]").forEach((button) => {
  button.addEventListener("click", () => {
    sculptState.tool = button.dataset.sculptTool;
    document.querySelectorAll("[data-sculpt-tool]").forEach((item) => item.classList.toggle("active", item === button));
    document.querySelector("#sculpt-status").textContent = `${sculptState.tool[0].toUpperCase() + sculptState.tool.slice(1)} brush selected · Ctrl+Shift+Z undo, Ctrl+Shift+Y redo.`;
  });
});
document.querySelector("#brush-size").addEventListener("input", (event) => {
  sculptState.radius = Number(event.target.value);
  document.querySelector("#brush-size-value").textContent = sculptState.radius.toFixed(1);
});
document.querySelector("#brush-strength").addEventListener("input", (event) => {
  sculptState.strength = Number(event.target.value);
  document.querySelector("#brush-strength-value").textContent = `${sculptState.strength}%`;
});
for (const axis of ["x", "y", "z"]) {
  document.querySelector(`#symmetry-${axis}`).addEventListener("change", (event) => {
    sculptState.symmetry[axis] = event.target.checked;
    const enabled = Object.keys(sculptState.symmetry).filter((key) => sculptState.symmetry[key]).map((key) => key.toUpperCase());
    document.querySelector("#sculpt-status").textContent = enabled.length ? `Symmetry axes: ${enabled.join(", ")} · brush: ${sculptState.tool}.` : `No symmetry · brush: ${sculptState.tool}.`;
  });
}


// Bind the load chooser before initializing the 3D engine so startup choices
// remain responsive even if a graphics subsystem fails during initialization.
window.addEventListener("yarvis-load-mode", (event) => {
  if (event.detail) applyLoadMode(event.detail);
});
const earlyLoadButton = document.querySelector("#load-button");
if (earlyLoadButton) earlyLoadButton.addEventListener("click", () => loadScreen.classList.remove("hidden"));


let oc = null;
let kernelPromise = null;
let selectedId = null;
const selectedIds = new Set();
let sculptingItem = null;
let sculptPointerId = null;
let sculptStrokeBefore = null;
const sculptUndoStack = [], sculptRedoStack = [];
let nextId = 1;
const models = [];
const undoStack = [], redoStack = [];
let snapEnabled = true, snapStep = 0.5, restoringHistory = false;
function cloneHistoryObject(source) { const copy=source.clone(true); copy.traverse(node=>{ if(node.geometry) node.geometry=node.geometry.clone(); if(node.material) node.material=Array.isArray(node.material)?node.material.map(m=>m.clone()):node.material.clone(); }); return copy; }
function historyCopy() { return models.map(item => ({id:item.id,name:item.name,type:item.type,locked:!!item.locked,object:cloneHistoryObject(item.object)})); }
function saveHistory() { if(restoringHistory)return; undoStack.push(historyCopy()); if(undoStack.length>40)undoStack.shift(); redoStack.length=0; updateHistoryButtons(); }
function updateHistoryButtons() { document.querySelector("#undo-button").disabled=!undoStack.length; document.querySelector("#redo-button").disabled=!redoStack.length; }
function restoreHistory(state) { restoringHistory=true; sculptUndoStack.length=0; sculptRedoStack.length=0; sculptStrokeBefore=null; models.forEach(item=>scene.remove(item.object)); models.length=0; state.forEach(saved=>{const item={...saved,object:cloneHistoryObject(saved.object)};scene.add(item.object);models.push(item);}); selectedIds.clear();selectedId=null;restoringHistory=false;refreshSelectionUI();updateHistoryButtons(); }
function undo() { if(!undoStack.length)return;redoStack.push(historyCopy());restoreHistory(undoStack.pop());notify("Undo."); }
function redo() { if(!redoStack.length)return;undoStack.push(historyCopy());restoreHistory(redoStack.pop());notify("Redo."); }
function snapValue(v) { return snapEnabled?Math.round(v/snapStep)*snapStep:v; }
function setObjectColor(item,color) { item.object.traverse(n=>{if(!n.isMesh)return;const set=m=>{if(m.color)m.color.set(color);};if(Array.isArray(n.material))n.material.forEach(set);else if(n.material)set(n.material);}); }
function duplicateSelected() { const originals=models.filter(x=>selectedIds.has(x.id));if(!originals.length)return;saveHistory();const ids=[];originals.forEach(item=>{const object=item.object.clone(true);object.position.x+=snapStep*2;object.position.z+=snapStep*2;scene.add(object);const id=nextId++;models.push({...item,id,name:item.name+" copy",object,shape:null});ids.push(id);});selectedIds.clear();ids.forEach(id=>selectedIds.add(id));selectedId=ids[ids.length-1];refreshSelectionUI();notify("Duplicated "+ids.length+" object(s).");}


const scene = new THREE.Scene();
scene.background = new THREE.Color("#0b111b");
const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 2000);
camera.position.set(9, 8, 11);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
viewport.prepend(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.target.set(0, 1, 0);
controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;

// Select and drag solids directly on the workplane.
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const dragPoint = new THREE.Vector3();
let draggingItem = null;
let dragOffset = new THREE.Vector3();
let dragStartY = 0;
let dragStartClientY = 0;
let pouring = false;
let activePour = false;
let lastPourPoint = null;
const liquids = [];
const liquidDrops = [];
let pourAnchor = new THREE.Vector3();
let pourSurfaceNormal = new THREE.Vector3(0, 1, 0);
let pourAccumulator = 0;
const liquidMaterials = {
  water: { color: 0x77d9ff, opacity: 0.82, roughness: 0.045, metalness: 0.02, radius: 0.11, spread: 1.65, viscosity: 0.08, glow: 0x061c2a, speed: 1.65, surfaceTension: 0.42 },
  lava: { color: 0xff4b12, opacity: 1, roughness: 0.24, metalness: 0.02, radius: 0.16, spread: 0.75, viscosity: 0.7, glow: 0xff2600, speed: 0.75, surfaceTension: 0.9 },
  oil: { color: 0x26364e, opacity: 0.96, roughness: 0.035, metalness: 0.42, radius: 0.13, spread: 0.92, viscosity: 0.56, glow: 0x000000, speed: 0.68, surfaceTension: 0.48 },
  bismuth: { color: 0xc8a4ff, opacity: 1, roughness: 0.2, metalness: 0.82, radius: 0.15, spread: 0.62, viscosity: 0.78, glow: 0x32134d, speed: 0.62, surfaceTension: 0.94 },
  quartz: { color: 0xb9e9ef, opacity: 0.72, roughness: 0.12, metalness: 0.08, radius: 0.13, spread: 0.48, viscosity: 0.84, glow: 0x1c5964, speed: 0.46, surfaceTension: 0.98 },
  copper: { color: 0xb86a3b, opacity: 1, roughness: 0.22, metalness: 0.9, radius: 0.15, spread: 0.58, viscosity: 0.78, glow: 0x4d1808, speed: 0.6, surfaceTension: 0.95 },
  silver: { color: 0xc7d2dc, opacity: 1, roughness: 0.12, metalness: 0.98, radius: 0.14, spread: 0.55, viscosity: 0.76, glow: 0x273545, speed: 0.58, surfaceTension: 0.96 },
  gold: { color: 0xffc94b, opacity: 1, roughness: 0.17, metalness: 0.96, radius: 0.15, spread: 0.54, viscosity: 0.76, glow: 0x583500, speed: 0.56, surfaceTension: 0.96 },
  zinc: { color: 0xaeb9c7, opacity: 1, roughness: 0.25, metalness: 0.86, radius: 0.14, spread: 0.58, viscosity: 0.78, glow: 0x26313e, speed: 0.6, surfaceTension: 0.94 },
  titanium: { color: 0x8799ad, opacity: 1, roughness: 0.28, metalness: 0.9, radius: 0.15, spread: 0.5, viscosity: 0.84, glow: 0x192c42, speed: 0.48, surfaceTension: 0.98 }
};
const crystalClusters = [];
let crystalsFrozen = false;
const crystalColors = { bismuth: 0xe4a5ff, quartz: 0xc8f4ff, copper: 0xc87849, silver: 0xe4edf5, gold: 0xffd35c, zinc: 0xc2d0df, titanium: 0x9fb5ca };

const liquidDomain = { minX: -18, minY: -1, minZ: -18, width: 36, height: 18, depth: 36 };
const fluidSurfaces = {};
for (const kind of Object.keys(liquidMaterials)) {
  const cfg = liquidMaterials[kind];
  const material = new THREE.MeshPhysicalMaterial({
    color: cfg.color,
    transparent: cfg.opacity < 1,
    opacity: cfg.opacity,
    roughness: cfg.roughness,
    metalness: cfg.metalness,
    clearcoat: kind === "water" ? 1 : 0.82,
    clearcoatRoughness: kind === "water" ? 0.025 : 0.1,
    emissive: cfg.glow,
    emissiveIntensity: kind === "lava" ? 1.8 : 0,
    side: THREE.DoubleSide
  });
  const surface = new MarchingCubes(44, material, false, false, 90000);
  surface.isolation = 1.0; // Match the small, real-world-sized liquid droplets.
  surface.position.set(
    liquidDomain.minX + liquidDomain.width / 2,
    liquidDomain.minY + liquidDomain.height / 2,
    liquidDomain.minZ + liquidDomain.depth / 2
  );
  surface.scale.set(liquidDomain.width, liquidDomain.height, liquidDomain.depth);
  surface.frustumCulled = false;
  surface.visible = false;
  scene.add(surface);
  fluidSurfaces[kind] = surface;
}
let liquidSurfaceTimer = 0;
const MAX_LIQUID_DROPS = 6000;
function getPourSize() {
  return Number(document.querySelector("#liquid-size").value);
}
function getPourRadiusScale() {
  return 0.45 + getPourSize() * 0.085;
}
function spawnPourBurst(kind, point, normal = new THREE.Vector3(0, 1, 0)) {
  const size = getPourSize();
  const count = 2 + Math.floor(size * 1.2);
  const radiusScale = getPourRadiusScale();
  for (let i = 0; i < count; i++) {
    const spread = 0.06 + size * 0.035;
    const offset = new THREE.Vector3(
      (Math.random() - 0.5) * spread,
      Math.random() * spread * 0.65,
      (Math.random() - 0.5) * spread
    );
    spawnLiquidDrop(kind, point.clone().add(offset).addScaledVector(normal, 0.08), null, radiusScale);
  }
}
const liquidDropGeometry = new THREE.SphereGeometry(1, 14, 12);
function makeLiquidDropMaterial(kind) {
  const cfg = liquidMaterials[kind];
  const material = new THREE.MeshPhysicalMaterial({
    color: cfg.color, transparent: cfg.opacity < 1, opacity: cfg.opacity,
    roughness: cfg.roughness, metalness: cfg.metalness,
    clearcoat: kind === "water" ? 1 : 0.78,
    clearcoatRoughness: kind === "water" ? 0.025 : 0.08,
    emissive: cfg.glow,
    emissiveIntensity: kind === "lava" ? 2.2 : (["bismuth","copper","silver","gold","zinc","titanium"].includes(kind) ? 0.9 : 0),
    side: THREE.DoubleSide
  });
  if (kind === "lava") {
    const hue = [0.005, 0.025, 0.045, 0.075][Math.floor(Math.random() * 4)];
    material.color.setHSL(hue, 0.98, 0.52 + Math.random() * 0.12);
    material.emissive.setHSL(hue, 1, 0.22);
  }
  return material;
}
function spawnLiquidDrop(kind, position, velocity = null, radiusScale = 1) {
  const cfg = liquidMaterials[kind];
  const radius = cfg.radius * radiusScale * (0.72 + Math.random() * 0.62);
  const mesh = new THREE.Mesh(liquidDropGeometry, makeLiquidDropMaterial(kind));
  mesh.position.copy(position);
  mesh.scale.set(radius, radius * (kind === "lava" ? 1.2 : 0.9), radius);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
  liquidDrops.push({
    mesh, kind, radius,
    velocity: velocity ? velocity.clone() : new THREE.Vector3(
      (Math.random() - 0.5) * cfg.spread * 2.2,
      1.1 + Math.random() * 2.2,
      (Math.random() - 0.5) * cfg.spread * 2.2
    ),
    grounded: false, age: 0, normal: new THREE.Vector3(0, 1, 0),
    seed: Math.random() * 100, frozen: false, lastSplash: 0
  });
  while (liquidDrops.length > MAX_LIQUID_DROPS) {
    const old = liquidDrops.shift();
    if (old) scene.remove(old.mesh);
  }
}
function addLiquidAt(point, normal = new THREE.Vector3(0, 1, 0)) {
  const kind = document.querySelector("#liquid-material").value;
  pourAnchor.copy(point);
  pourSurfaceNormal.copy(normal);
  spawnPourBurst(kind, point, normal);
  document.querySelector("#freeze-button").disabled = false;
}
function updateLiquidSurfaces() {
  // Live liquids use visible bouncing droplets; the metaball skin caused
  // clipping and flicker on lower-powered devices.
  for (const surface of Object.values(fluidSurfaces)) surface.visible = false;
}

function mergeNearbyDrops() {
  const cellSize = 0.72;
  const buckets = new Map();
  const keyFor = (p) => `${Math.floor(p.x / cellSize)},${Math.floor(p.y / cellSize)},${Math.floor(p.z / cellSize)}`;
  for (const drop of liquidDrops) {
    if (drop.frozen) continue;
    const key = keyFor(drop.mesh.position);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(drop);
  }
  const removed = new Set();
  for (const drop of liquidDrops) {
    if (drop.frozen || removed.has(drop)) continue;
    const p = drop.mesh.position;
    const cx = Math.floor(p.x / cellSize), cy = Math.floor(p.y / cellSize), cz = Math.floor(p.z / cellSize);
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      const nearby = buckets.get(`${cx+x},${cy+y},${cz+z}`) || [];
      for (const other of nearby) {
        if (other === drop || other.kind !== drop.kind || removed.has(other)) continue;
        const distance = p.distanceTo(other.mesh.position);
        const isMetal = ["bismuth","copper","silver","gold","zinc","titanium"].includes(drop.kind);
        const mergeAt = (drop.radius + other.radius) * (isMetal ? 1.28 : 1.12);
        if (distance > mergeAt) continue;
        const v1 = Math.pow(drop.radius, 3), v2 = Math.pow(other.radius, 3), total = v1 + v2;
        p.multiplyScalar(v1 / total).addScaledVector(other.mesh.position, v2 / total);
        drop.velocity.multiplyScalar(v1 / total).addScaledVector(other.velocity, v2 / total);
        drop.radius = Math.min(1.5, Math.cbrt(total));
        drop.age = Math.max(drop.age, other.age);
        const isMetalBlob = ["bismuth","copper","silver","gold","zinc","titanium"].includes(drop.kind);
        const puddleFlattening = drop.grounded || isMetalBlob ? 0.48 : 0.72;
        const oilLobe = drop.kind === "oil" ? 1 + Math.sin(drop.seed * 7.1 + drop.age * 0.7) * 0.22 : 1;
        drop.mesh.scale.set(drop.radius * (isMetalBlob ? 1.34 : oilLobe), drop.radius * puddleFlattening, drop.radius * (isMetalBlob ? 1.34 : (2 - oilLobe)));
        removed.add(other);
      }
    }
  }
  if (removed.size) {
    for (let i = liquidDrops.length - 1; i >= 0; i--) {
      if (removed.has(liquidDrops[i])) {
        scene.remove(liquidDrops[i].mesh);
        liquidDrops.splice(i, 1);
      }
    }
  }
}
function updateLiquidSimulation(delta) {
  const solids = models.map((item) => item.object);
  const gravity = new THREE.Vector3(0, -9.8, 0);
  const downRay = new THREE.Raycaster();
  const normalMatrix = new THREE.Matrix3();
  for (const drop of liquidDrops) {
    const cfg = liquidMaterials[drop.kind];
    const pos = drop.mesh.position;
    drop.age += delta;
    if (drop.frozen) continue;

    if (drop.grounded) {
      const tangentGravity = gravity.clone().addScaledVector(drop.normal, -gravity.dot(drop.normal));
      drop.velocity.addScaledVector(tangentGravity, delta * (1 - cfg.viscosity) * 2.6);
      const isMetal = ["bismuth","copper","silver","gold","zinc","titanium"].includes(drop.kind);
      const isOil = drop.kind === "oil";
      const drift = isMetal ? 0.18 : (isOil ? 1.15 : 0.42);
      const irregular = isOil ? 0.45 + 0.55 * Math.abs(Math.sin(drop.seed * 13.7 + drop.age * 0.43)) : 1;
      drop.velocity.x += (Math.random() - 0.5) * cfg.spread * delta * drift * irregular;
      drop.velocity.z += (Math.random() - 0.5) * cfg.spread * delta * drift * (isOil ? 1.5 - irregular * 0.35 : irregular);
      drop.velocity.multiplyScalar(Math.max(0, 1 - cfg.viscosity * delta * (isMetal ? 2.8 : (isOil ? 0.9 : 2.0))));
      pos.addScaledVector(drop.velocity, delta * cfg.speed * (isMetal ? 0.42 : (isOil ? 0.88 : 0.62)));
      const pulse = 1 + Math.sin(drop.age * (drop.kind === "water" ? 2.2 : 0.9) + drop.seed) * 0.025;
      const oilLobe = isOil ? 1 + Math.sin(drop.seed * 7.1 + drop.age * 0.7) * 0.28 : 1;
      drop.mesh.scale.set(drop.radius * (isMetal ? 1.3 : (isOil ? 1.3 * oilLobe : 1.2)) * pulse, drop.radius * (isMetal ? 0.48 : 0.52) * pulse, drop.radius * (isMetal ? 1.3 : (isOil ? 1.3 * (2 - oilLobe) : 1.2)) * pulse);
      if (!isMetal && drop.velocity.length() < 0.08 && drop.age > 1.2 && Math.random() < delta * 0.08) {
        drop.velocity.y = 0.35 + Math.random() * 0.35;
        drop.grounded = false;
      }
    } else {
      drop.velocity.addScaledVector(gravity, delta * (drop.kind === "lava" ? 0.68 : 1));
      drop.velocity.multiplyScalar(1 - cfg.viscosity * delta * 0.08);
      drop.mesh.scale.set(drop.radius, drop.radius * (drop.kind === "lava" ? 1.2 : 0.9), drop.radius);
    }

    const step = drop.velocity.clone().multiplyScalar(delta * cfg.speed);
    const distance = step.length();
    if (distance > 0.0001) {
      downRay.set(pos.clone(), step.clone().normalize());
      downRay.far = distance + drop.radius * 1.35;
      const hit = solids.length ? downRay.intersectObjects(solids, true)[0] : null;
      if (hit && drop.velocity.dot(hit.face.normal) < 0.2) {
        pos.copy(hit.point);
        normalMatrix.getNormalMatrix(hit.object.matrixWorld);
        drop.normal.copy(hit.face.normal).applyMatrix3(normalMatrix).normalize();
        pos.addScaledVector(drop.normal, drop.radius * 0.92);
        const normalSpeed = drop.velocity.dot(drop.normal);
        const isMetal = ["bismuth","copper","silver","gold","zinc","titanium"].includes(drop.kind);
        if (!isMetal && normalSpeed < -0.75 && drop.age - drop.lastSplash > 0.35) {
          drop.velocity.addScaledVector(drop.normal, -0.48 * normalSpeed);
          drop.velocity.multiplyScalar(0.48);
          drop.grounded = false;
          drop.lastSplash = drop.age;
        } else {
          drop.velocity.addScaledVector(drop.normal, -normalSpeed);
          drop.grounded = true;
        }
      } else {
        pos.add(step);
      }
    }

    if (pos.y <= drop.radius) {
      pos.y = drop.radius;
      const isMetal = ["bismuth","copper","silver","gold","zinc","titanium"].includes(drop.kind);
      if (!isMetal && drop.velocity.y < -1.15 && drop.age - drop.lastSplash > 0.35) {
        drop.velocity.y = Math.abs(drop.velocity.y) * 0.28;
        drop.velocity.x += (Math.random() - 0.5) * cfg.spread * 0.35;
        drop.velocity.z += (Math.random() - 0.5) * cfg.spread * 0.35;
        drop.lastSplash = drop.age;
        drop.grounded = false;
      } else {
        drop.velocity.y = 0;
        drop.grounded = true;
      }
      drop.normal.set(0, 1, 0);
    }
    if (drop.kind === "lava" && drop.age > 18) {
      drop.velocity.multiplyScalar(0.992);
      if (drop.age > 55) drop.frozen = true;
    }
    if (drop.age > 120) drop.frozen = true;
  }
  mergeNearbyDrops();
}
function setPouring(enabled) {
  pouring = enabled;
  const button = document.querySelector("#pour-button");
  button.classList.toggle("active", enabled);
  button.textContent = enabled ? "● Pouring mode ON" : "💧 Pour liquid";
  viewport.style.cursor = enabled ? "crosshair" : "";
  notify(enabled ? "Pour mode: click or drag on the workplane." : "Pour mode off.");
}
function buildCrystal(kind, position) {
  const group = new THREE.Group();
  const color = crystalColors[kind] || 0xd9eaff;
  const metalness = kind === "quartz" ? 0.08 : 0.82;
  const material = new THREE.MeshPhysicalMaterial({ color, metalness, roughness: kind === "quartz" ? 0.12 : 0.2, clearcoat: 0.8, transparent: kind === "quartz", opacity: kind === "quartz" ? 0.78 : 1 });
  const addPrism = (radius, height, y, sides = 6, rotation = 0) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.78, radius, height, sides, 1, false, rotation), material);
    mesh.position.y = y;
    mesh.castShadow = true;
    group.add(mesh);
  };
  if (kind === "quartz") {
    addPrism(0.12, 0.55, 0.24, 6);
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.22, 6), material);
    tip.position.y = 0.625;
    group.add(tip);
  } else if (kind === "bismuth") {
    // Stair-stepped hopper crystal: nested metallic terraces.
    for (let i = 0; i < 5; i++) {
      const size = 0.31 - i * 0.045;
      const step = new THREE.Mesh(new THREE.BoxGeometry(size, 0.045, size), new THREE.MeshPhysicalMaterial({ color: new THREE.Color(color).offsetHSL(i * 0.035, 0.08, (i % 2 ? 0.1 : -0.04)), metalness: 0.88, roughness: 0.16 }));
      step.position.y = i * 0.055;
      group.add(step);
    }
  } else {
    addPrism(0.105, 0.36, 0.16, 4 + (kind === "zinc" ? 2 : 0), Math.PI / 4);
    for (let i = 0; i < 4; i++) {
      const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.028, 0.22 + Math.random() * 0.16, 5), material);
      branch.position.set((Math.random() - 0.5) * 0.2, 0.22 + Math.random() * 0.2, (Math.random() - 0.5) * 0.2);
      branch.rotation.z = (Math.random() - 0.5) * 1.2;
      branch.rotation.x = (Math.random() - 0.5) * 1.2;
      group.add(branch);
    }
  }
  group.position.copy(position);
  group.scale.setScalar(0.03);
  group.userData = { growing: true, kind, growth: 0.03, target: 0.65 + Math.random() * 0.75 };
  scene.add(group);
  crystalClusters.push(group);
}
function growCrystalsFromFrozenLiquid() {
  const crystalKinds = new Set(Object.keys(crystalColors));
  let started = 0;

  for (const kind of crystalKinds) {
    const pending = liquidDrops.filter((drop) => drop.frozen && drop.kind === kind && !drop.crystalMade);
    if (!pending.length) continue;

    // Mark the whole frozen pour first so this batch can only crystallize once.
    for (const drop of pending) drop.crystalMade = true;
    crystalsFrozen = false;

    // Pick nuclei across the full frozen pour using farthest-point sampling.
    // This spreads crystals over the metal instead of clustering them near the
    // first droplets that happened to be added to the simulation.
    const spacing = kind === "quartz" ? 0.13 : 0.115;
    const candidates = pending.map((drop) => ({
      position: drop.mesh.position.clone().addScaledVector(drop.normal, drop.radius * 0.62),
      normal: drop.normal.clone(),
      radius: drop.radius
    }));
    const maxCrystals = Math.min(520, Math.max(12, Math.ceil(Math.sqrt(candidates.length) * 7)));
    const seeds = [candidates[0]];
    const chosen = new Set([0]);
    const minDistanceSq = spacing * spacing;

    while (seeds.length < maxCrystals && seeds.length < candidates.length) {
      let bestIndex = -1;
      let bestDistance = -1;
      for (let i = 0; i < candidates.length; i++) {
        if (chosen.has(i)) continue;
        let nearest = Infinity;
        for (const seed of seeds) {
          nearest = Math.min(nearest, candidates[i].position.distanceToSquared(seed.position));
        }
        if (nearest > bestDistance) {
          bestDistance = nearest;
          bestIndex = i;
        }
      }
      if (bestIndex < 0) break;
      if (bestDistance < minDistanceSq && seeds.length >= Math.min(8, maxCrystals)) break;
      chosen.add(bestIndex);
      seeds.push(candidates[bestIndex]);
    }

    // Guarantee a visible handful on small pours; larger pours get a dense,
    // evenly distributed crystal field covering the whole frozen metal surface.
    for (const seed of seeds) {
      buildCrystal(kind, seed.position);
      started++;
    }
  }

  document.querySelector("#freeze-crystals-button").disabled = !crystalClusters.some((item) => item.userData.growing);
  if (started) notify(`Crystallization started: ${started} crystals growing across the frozen material.`);
}
function freezeLiquids() {
  const count = liquidDrops.filter((drop) => !drop.frozen).length;
  for (const drop of liquidDrops) {
    drop.velocity.set(0, 0, 0);
    drop.frozen = true;
    drop.mesh.scale.set(drop.radius * 1.12, drop.radius * 0.58, drop.radius * 1.12);
    if (drop.mesh.material) drop.mesh.material.roughness = Math.max(drop.mesh.material.roughness, 0.32);
  }
  updateLiquidSurfaces();
  growCrystalsFromFrozenLiquid();
  document.querySelector("#freeze-crystals-button").disabled = !crystalClusters.some((item) => item.userData.growing);
  if (count) notify(`Frozen the liquid in place. Crystallization is beginning.`);
  document.querySelector("#freeze-button").disabled = true;
}
document.querySelector("#freeze-crystals-button").addEventListener("click", () => {
  let count = 0;
  for (const crystal of crystalClusters) {
    if (crystal.userData.growing) { crystal.userData.growing = false; count++; }
  }
  crystalsFrozen = true;
  document.querySelector("#freeze-crystals-button").disabled = true;
  notify(count ? `Locked ${count} crystal formations exactly where they are.` : "No growing crystals to freeze.");
});
const liquidSizeControl = document.querySelector("#liquid-size");
const liquidSizeValue = document.querySelector("#liquid-size-value");
liquidSizeControl.addEventListener("input", () => {
  liquidSizeValue.textContent = `${getPourSize()} / 20`;
});
document.querySelector("#pour-button").addEventListener("click", () => setPouring(!pouring));
document.querySelector("#freeze-button").addEventListener("click", freezeLiquids);
function canvasPoint(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width, height: rect.height };
}
function ensureSelectionBox() {
  if (selectionBox) return selectionBox;
  selectionBox = document.createElement("div");
  selectionBox.className = "cad-selection-box";
  selectionBox.style.cssText = "position:absolute;display:none;pointer-events:none;z-index:8;border:1px solid #65b8ff;background:#4b9fff22;box-shadow:0 0 0 1px #13283b";
  viewport.append(selectionBox);
  return selectionBox;
}

function finishSculptStroke() {
  if (sculptStrokeBefore && sculptingItem?.mesh) {
    sculptUndoStack.push({ mesh: sculptingItem.mesh, geometry: sculptStrokeBefore });
    if (sculptUndoStack.length > 40) sculptUndoStack.shift();
    sculptRedoStack.length = 0;
  }
  sculptStrokeBefore = null;
}
function restoreSculptGeometry(entry) {
  if (!entry?.mesh || !entry.geometry) return;
  entry.mesh.geometry = entry.geometry.clone();
  entry.mesh.geometry.computeVertexNormals();
  entry.mesh.geometry.computeBoundingSphere();
}
function undoDeformation() {
  const entry = sculptUndoStack.pop();
  if (!entry) { notify("No sculpt deformation to undo."); return; }
  sculptRedoStack.push({ mesh: entry.mesh, geometry: entry.mesh.geometry.clone() });
  restoreSculptGeometry(entry);
  notify("Sculpt deformation undone.");
}
function redoDeformation() {
  const entry = sculptRedoStack.pop();
  if (!entry) { notify("No sculpt deformation to redo."); return; }
  sculptUndoStack.push({ mesh: entry.mesh, geometry: entry.mesh.geometry.clone() });
  restoreSculptGeometry(entry);
  notify("Sculpt deformation restored.");
}

function sculptAtPointer(event) {
  if (!sculptingItem) return;
  const p = canvasPoint(event);
  pointer.set((p.x / p.width) * 2 - 1, -(p.y / p.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const mesh = sculptingItem.mesh;
  const hits = raycaster.intersectObject(mesh, false);
  if (!hits.length || !mesh.geometry?.attributes?.position) return;
  const geometry = mesh.geometry;
  mesh.updateMatrixWorld(true);
  const positions = geometry.attributes.position;
  const center = mesh.worldToLocal(hits[0].point.clone());
  const scale = mesh.getWorldScale(new THREE.Vector3());
  const radius = sculptState.radius / Math.max(scale.x, scale.y, scale.z, 0.0001);
  const strength = sculptState.strength / 100 * 0.12;
  const normal = hits[0].face?.normal?.clone() || new THREE.Vector3(0,1,0);
  const axes = Object.entries(sculptState.symmetry).filter(([,on])=>on).map(([axis])=>axis);
  const centers = [center];
  for (const axis of axes) { const mirror=center.clone(); mirror[axis]*=-1; centers.push(mirror); }
  for (let i=0;i<positions.count;i++) {
    const vertex=new THREE.Vector3().fromBufferAttribute(positions,i);
    let influence=0, activeCenter=center;
    for (const c of centers) { const d=vertex.distanceTo(c); const w=d<radius?1-d/radius:0; if(w>influence){influence=w;activeCenter=c;} }
    if(influence<=0)continue;
    const falloff=influence*influence*(3-2*influence), amount=strength*falloff;
    const direction=vertex.clone().sub(activeCenter).normalize();
    switch(sculptState.tool) {
      case "grab": vertex.addScaledVector(normal,amount*2.5); break;
      case "draw": vertex.addScaledVector(normal,amount*2.2); break;
      case "inflate": vertex.addScaledVector(direction,amount*2.2); break;
      case "smooth": vertex.lerp(activeCenter,amount*0.18); break;
      case "flatten": vertex.addScaledVector(normal,-normal.dot(vertex.clone().sub(activeCenter))*amount*0.8); break;
      case "pinch": case "crease": vertex.addScaledVector(activeCenter.clone().sub(vertex).normalize(),amount*(sculptState.tool==="pinch"?1.8:1.4)); break;
      case "twist": { const offset=vertex.clone().sub(activeCenter).applyAxisAngle(normal,amount*2.2); vertex.copy(activeCenter).add(offset); break; }
    }
    positions.setXYZ(i,vertex.x,vertex.y,vertex.z);
  }
  positions.needsUpdate=true; geometry.computeVertexNormals(); geometry.computeBoundingSphere();
}
renderer.domElement.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  if (pouring) {
    const p = canvasPoint(event);
    pointer.set((p.x / p.width) * 2 - 1, -(p.y / p.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hits = raycaster.intersectObjects(models.map((item) => item.object), true);
    if (hits.length) addLiquidAt(hits[0].point, hits[0].face.normal.clone().transformDirection(hits[0].object.matrixWorld));
    else if (raycaster.ray.intersectPlane(floor, dragPoint)) addLiquidAt(dragPoint);
    if (hits.length || raycaster.ray.intersectPlane(floor, dragPoint)) {
      lastPourPoint = hits.length ? hits[0].point.clone() : dragPoint.clone();
      activePour = true; controls.enabled = false; renderer.domElement.setPointerCapture(event.pointerId);
    }
    return;
  }
  const p = canvasPoint(event);
  pointer.set((p.x / p.width) * 2 - 1, -(p.y / p.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(models.map((item) => item.object), true);
  if (hits.length) {
    let root = hits[0].object;
    while (root.parent && !models.some((item) => item.object === root)) root = root.parent;
    const hitItem = models.find((item) => item.object === root);
    if (!hitItem) return;
    if (event.shiftKey) {
      if (selectedIds.has(hitItem.id)) selectedIds.delete(hitItem.id);
      else selectedIds.add(hitItem.id);
      selectedId = hitItem.id;
      refreshSelectionUI();
      return;
    }
    if (!selectedIds.has(hitItem.id)) {
      selectedIds.clear();
      selectedIds.add(hitItem.id);
    }
    selectedId = hitItem.id;
    refreshSelectionUI();
    if (!document.querySelector("#sculpt-pane").hidden && hits[0].object.isMesh && hits[0].object.geometry?.attributes?.position) {
      sculptStrokeBefore = hits[0].object.geometry.clone();
      sculptingItem = { ...hitItem, mesh: hits[0].object };
      controls.enabled = false;
      renderer.domElement.setPointerCapture(event.pointerId);
      sculptAtPointer(event);
      return;
    }
    if (hitItem.locked) { notify("Object locked. Unlock it in Properties first."); return; }
    saveHistory();
    draggingItem = hitItem;
    dragPlane.constant = -hitItem.object.position.y;
    dragStartY = hitItem.object.position.y;
    dragStartClientY = event.clientY;
    if (raycaster.ray.intersectPlane(dragPlane, dragPoint)) dragOffset.copy(dragPoint).sub(hitItem.object.position);
    controls.enabled = false;
    renderer.domElement.setPointerCapture(event.pointerId);
    return;
  }
  selectedIds.clear();
  selectedId = null;
  refreshSelectionUI();
  // Empty-space drags are handled by OrbitControls (left orbit, right pan).
});
renderer.domElement.addEventListener("pointermove", (event) => {
  if (activePour) {
    const p = canvasPoint(event);
    pointer.set((p.x / p.width) * 2 - 1, -(p.y / p.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hits = raycaster.intersectObjects(models.map((item) => item.object), true);
    let pourPoint = null, pourNormal = new THREE.Vector3(0, 1, 0);
    if (hits.length) { pourPoint = hits[0].point.clone(); pourNormal = hits[0].face.normal.clone().transformDirection(hits[0].object.matrixWorld); }
    else if (raycaster.ray.intersectPlane(floor, dragPoint)) pourPoint = dragPoint.clone();
    if (pourPoint && lastPourPoint && pourPoint.distanceTo(lastPourPoint) > 0.55) { addLiquidAt(pourPoint, pourNormal); lastPourPoint.copy(pourPoint); }
    return;
  }
  if (sculptingItem) { sculptAtPointer(event); return; }
  if (!draggingItem) return;
  const p = canvasPoint(event);
  pointer.set((p.x / p.width) * 2 - 1, -(p.y / p.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  if (event.shiftKey) draggingItem.object.position.y = Math.max(0, snapValue(dragStartY + (dragStartClientY-event.clientY)*0.035));
  else if (raycaster.ray.intersectPlane(dragPlane, dragPoint)) {
    draggingItem.object.position.x = snapValue(dragPoint.x-dragOffset.x);
    draggingItem.object.position.z = snapValue(dragPoint.z-dragOffset.z);
  }
  for (const axis of ["x","y","z"]) {
    const field = propertiesContent.querySelector(`[data-transform="${axis}"]`);
    if (field) field.value = draggingItem.object.position[axis].toFixed(2);
  }
});
function finishPointerAction() {
  if (activePour) { activePour=false; lastPourPoint=null; controls.enabled=true; return; }
  if (sculptingItem) { finishSculptStroke(); sculptingItem=null; sculptPointerId=null; controls.enabled=true; return; }
  if (draggingItem) { draggingItem=null; controls.enabled=true; }
}
renderer.domElement.addEventListener("pointerup", finishPointerAction);
renderer.domElement.addEventListener("pointercancel", finishPointerAction);

scene.add(new THREE.HemisphereLight(0xc7dcff, 0x17202d, 2.0));
const keyLight = new THREE.DirectionalLight(0xffffff, 3.1);
keyLight.position.set(7, 12, 8);
keyLight.castShadow = true;
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0x5c9cff, 1.1);
fillLight.position.set(-8, 5, -5);
scene.add(fillLight);

const grid = new THREE.GridHelper(40, 80, 0x34445a, 0x202d3d);
grid.position.y = -0.012;
scene.add(grid);
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(200, 200),
  new THREE.ShadowMaterial({ opacity: 0.18 })
);
ground.rotation.x = -Math.PI / 2;
ground.position.y = -0.02;
ground.receiveShadow = true;
scene.add(ground);

function resize() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  camera.aspect = width / Math.max(height, 1);
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
}
new ResizeObserver(resize).observe(viewport);
resize();

function notify(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => toast.classList.remove("visible"), 2800);
}

const clock = new THREE.Clock();
function renderLoop() {
  requestAnimationFrame(renderLoop);
  const delta = Math.min(clock.getDelta(), 0.05);
  if (activePour) {
    pourAccumulator += delta;
    while (pourAccumulator > 0.055) {
      const kind = document.querySelector("#liquid-material").value;
      const jitter = new THREE.Vector3((Math.random() - 0.5) * 0.12, Math.random() * 0.08, (Math.random() - 0.5) * 0.12);
      spawnPourBurst(kind, pourAnchor.clone().add(jitter), pourSurfaceNormal);
      pourAccumulator -= 0.055;
    }
  }
  updateLiquidSimulation(delta);
  growCrystalsFromFrozenLiquid();
  for (const crystal of crystalClusters) {
    if (!crystal.userData.growing || crystalsFrozen) continue;
    crystal.userData.growth = Math.min(crystal.userData.target, crystal.userData.growth + delta * 0.18);
    const growth = crystal.userData.growth;
    crystal.scale.set(growth, growth, growth);
    crystal.rotation.y += delta * 0.12;
    if (growth >= crystal.userData.target) crystal.userData.growing = false;
  }
  document.querySelector("#freeze-crystals-button").disabled = !crystalClusters.some((item) => item.userData.growing);
  liquidSurfaceTimer += delta;
  if (liquidSurfaceTimer >= 0.085 && liquidDrops.length > 0) {
    updateLiquidSurfaces();
    liquidSurfaceTimer = 0;
  }
  controls.update();
  renderer.render(scene, camera);
}
renderLoop();

function addShapeToKernel(type) {
  if (!oc) throw new Error("The geometry kernel is not ready yet.");
  if (type === "box") {
    return new oc.BRepPrimAPI_MakeBox_2(4, 3, 4).Shape();
  }
  if (type === "sphere") {
    return new oc.BRepPrimAPI_MakeSphere_5(new oc.gp_Pnt_3(0, 2, 0), 2).Shape();
  }
  throw new Error("That shape is not supported yet.");
}

function exportShapeAsGlb(shape) {
  const doc = new oc.TDocStd_Document(new oc.TCollection_ExtendedString_1());
  const shapeTool = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main()).get();
  shapeTool.SetShape(shapeTool.NewShape(), shape);
  new oc.BRepMesh_IncrementalMesh_2(shape, 0.12, false, 0.12, false);
  const writer = new oc.RWGltf_CafWriter(
    new oc.TCollection_AsciiString_2("./yarvis-model.glb"),
    true
  );
  writer.Perform_2(
    new oc.Handle_TDocStd_Document_2(doc),
    new oc.TColStd_IndexedDataMapOfStringString_1(),
    new oc.Message_ProgressRange_1()
  );
  const bytes = oc.FS.readFile("./yarvis-model.glb", { encoding: "binary" });
  return new Blob([bytes], { type: "model/gltf-binary" });
}

function refreshTree() {
  modelCount.textContent = `${models.length} ITEM${models.length === 1 ? "" : "S"} · ${selectedIds.size} SELECTED`;
  if (!models.length) { modelList.innerHTML = '<div class="empty-tree">Your solids will appear here.</div>'; return; }
  modelList.innerHTML = "";
  for (const item of models) {
    const row = document.createElement("button");
    row.className = `model-row ${selectedIds.has(item.id) ? "selected" : ""}`;
    row.innerHTML = `<span class="tree-cube">◇</span><span>${item.name}</span><span class="tree-kind">${item.type}</span>`;
    row.addEventListener("click", (event) => {
      if (event.shiftKey) {
        if (selectedIds.has(item.id)) selectedIds.delete(item.id); else selectedIds.add(item.id);
      } else { selectedIds.clear(); selectedIds.add(item.id); }
      selectedId=item.id; refreshSelectionUI();
    });
    modelList.append(row);
  }
}
function refreshSelectionUI() {
  const selected = models.filter(item => selectedIds.has(item.id));
  selectedId = selectedIds.has(selectedId) ? selectedId : (selected.length ? selected[selected.length-1].id : null);
  if (selected.length > 1) {
    propertiesContent.innerHTML = `<div class="property-section"><label>MULTIPLE SELECTION</label><div class="property-value">${selected.length} objects selected</div></div><div class="property-note">Move any selected object individually. Grouping and shared transforms are coming next.</div><button id="delete-selected" class="danger-button">Delete ${selected.length} objects</button>`;
    propertiesContent.querySelector("#delete-selected").addEventListener("click", deleteSelectedModels);
    document.querySelector("#selection-label").textContent = `${selected.length} objects selected`;
  } else if (selected.length === 1) selectModel(selected[0].id);
  else selectModel(null);
  refreshTree();
}
function selectModel(id) {
  selectedIds.clear();
  if (id !== null && id !== undefined) selectedIds.add(id);
  selectedId = id ?? null;
  const item = models.find(model => model.id === id);
  if (!item) {
    propertiesContent.innerHTML = '<div class="property-empty"><span>⌗</span><b>Nothing selected</b></div>';
    document.querySelector("#selection-label").textContent = "No object selected";
  } else {
    propertiesContent.innerHTML = `<div class="property-section"><label>OBJECT NAME</label><input data-transform="name" type="text" value="${item.name.replace(/"/g,"&quot;")}"></div><div class="property-section"><label>GEOMETRY TYPE</label><div class="property-value">${item.type}</div></div><div class="property-section"><label>POSITION · MM</label><div class="transform-grid"><label>X<input data-transform="x" type="number" step="0.5" value="${item.object.position.x.toFixed(2)}"></label><label>Y · RISE<input data-transform="y" type="number" step="0.5" value="${item.object.position.y.toFixed(2)}"></label><label>Z<input data-transform="z" type="number" step="0.5" value="${item.object.position.z.toFixed(2)}"></label></div></div><div class="property-section"><label>STRETCH / SHRINK · SCALE</label><div class="transform-grid"><label>X<input data-transform="sx" type="number" min="0.01" step="0.1" value="${item.object.scale.x.toFixed(2)}"></label><label>Y<input data-transform="sy" type="number" min="0.01" step="0.1" value="${item.object.scale.y.toFixed(2)}"></label><label>Z<input data-transform="sz" type="number" min="0.01" step="0.1" value="${item.object.scale.z.toFixed(2)}"></label></div></div><div class="property-section"><label>ROTATE · DEGREES</label><div class="transform-grid"><label>X<input data-transform="rx" type="number" step="1" value="${THREE.MathUtils.radToDeg(item.object.rotation.x).toFixed(1)}"></label><label>Y<input data-transform="ry" type="number" step="1" value="${THREE.MathUtils.radToDeg(item.object.rotation.y).toFixed(1)}"></label><label>Z<input data-transform="rz" type="number" step="1" value="${THREE.MathUtils.radToDeg(item.object.rotation.z).toFixed(1)}"></label></div></div><div class="property-note">Drag to move. Raise or lower with Shift + drag, or enter a Y value. Stretch each axis independently and rotate in degrees.</div><button id="delete-selected" class="danger-button">Delete solid</button>`;
    propertiesContent.querySelector("#delete-selected").addEventListener("click", () => removeModel(id));
    propertiesContent.querySelectorAll("[data-transform]").forEach(input => input.addEventListener("change", () => {
      const key=input.dataset.transform, value=input.type==="text"?input.value:Number(input.value);
      if(key==="name"){const name=value.trim();if(name){saveHistory();item.name=name;refreshTree();document.querySelector("#selection-label").textContent=`Selected: ${item.name}`;}return;}
      if(!Number.isFinite(value))return; saveHistory();
      if(["x","y","z"].includes(key))item.object.position[key]=value;
      else if(["sx","sy","sz"].includes(key))item.object.scale[key[1]]=Math.max(0.01,value);
      else if(["rx","ry","rz"].includes(key))item.object.rotation[key[1]]=THREE.MathUtils.degToRad(value);
    }));
    document.querySelector("#selection-label").textContent = `Selected: ${item.name}`;
  }
  refreshTree();
}
function deleteSelectedModels() {
  if(!selectedIds.size)return;
  saveHistory();
  for (let i=models.length-1;i>=0;i--) if (selectedIds.has(models[i].id)) { scene.remove(models[i].object); models.splice(i,1); }
  selectedIds.clear(); selectedId=null; refreshSelectionUI(); notify("Selected objects deleted.");
}
function removeModel(id) {
  const index=models.findIndex(item=>item.id===id); if(index<0)return;
  saveHistory();
  scene.remove(models[index].object); models.splice(index,1); selectedIds.delete(id);
  selectedId=selectedIds.size?[...selectedIds].at(-1):null; refreshSelectionUI(); notify("Solid removed from the scene.");
}
async function createSolid(type) {
  try {
    saveHistory();
    if (!oc) await startKernel();
    const shape = addShapeToKernel(type);
    const blob = exportShapeAsGlb(shape);
    const url = URL.createObjectURL(blob);
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    URL.revokeObjectURL(url);
    const object = gltf.scene;
    object.traverse((node) => {
      if (node.isMesh) {
        node.material = new THREE.MeshStandardMaterial({
          color: type === "box" ? 0x4d9dff : 0x7bc7c0,
          metalness: 0.28,
          roughness: 0.32
        });
        node.castShadow = true;
        node.receiveShadow = true;
      }
    });
    object.position.y += type === "box" ? 0 : 0;
    scene.add(object);
    const id = nextId++;
    const name = `${type === "box" ? "Box" : "Sphere"} ${id}`;
    models.push({ id, name, type: type.toUpperCase(), shape, object });
    selectModel(id);
    notify(`${name} created as a solid.`);
  } catch (error) {
    console.error(error);
    const message = error instanceof Error ? error.message : String(error);
    notify("Could not create solid. See the on-screen error details.");
    statusLabel.textContent = "Geometry operation failed";
    let diagnostic = document.querySelector("#cad-diagnostic");
    if (!diagnostic) {
      diagnostic = document.createElement("div");
      diagnostic.id = "cad-diagnostic";
      diagnostic.style.cssText = "position:absolute;left:16px;right:16px;bottom:46px;z-index:6;max-height:34%;overflow:auto;padding:12px 14px;border:1px solid #a84d5b;border-radius:7px;background:#24151dcc;color:#ffd9df;font:11px/1.5 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere";
      viewport.append(diagnostic);
    }
    diagnostic.textContent = "CAD ERROR\\n" + message + (error && error.stack ? "\\n\\n" + error.stack : "");
  }
}

for (const button of document.querySelectorAll("[data-shape]")) {
  button.addEventListener("click", () => createSolid(button.dataset.shape));
}
const shapeLibraryData = [["Basic","Cube"],["Basic","Sphere"],["Basic","Cylinder"],["Basic","Cone"],["Basic","Pyramid"],["Basic","Triangular prism"],["Basic","Rectangular prism"],["Basic","Torus"],["Basic","Torus knot"],["Basic","Capsule"],["Basic","Plane"],["Basic","Circle"],["Basic","Ring"],["Basic","Tube"],["Basic","Wedge"],["Basic","Tetrahedron"],["Basic","Octahedron"],["Basic","Dodecahedron"],["Basic","Icosahedron"],["Basic","Ellipsoid"],["Mechanical","Gear"],["Mechanical","Bolt"],["Mechanical","Nut"],["Mechanical","Washer"],["Mechanical","Screw"],["Mechanical","Threaded rod"],["Mechanical","Spring"],["Mechanical","Bearing"],["Mechanical","Pulley"],["Mechanical","Wheel"],["Mechanical","Axle"],["Mechanical","Hinge"],["Mechanical","Bracket"],["Mechanical","Flange"],["Mechanical","Pipe"],["Mechanical","Elbow pipe"],["Mechanical","T-joint"],["Mechanical","Valve"],["Mechanical","Piston"],["Mechanical","Crank"],["Mechanical","Chain link"],["Mechanical","Sprocket"],["Mechanical","Fan blade"],["Mechanical","Propeller"],["Mechanical","Handle"],["Mechanical","Knob"],["Mechanical","Clamp"],["Mechanical","Hook"],["Mechanical","Rail"],["Mechanical","Track"],["Architecture","Door"],["Architecture","Window"],["Architecture","Stair"],["Architecture","Column"],["Architecture","Arch"],["Architecture","Dome"],["Architecture","Roof"],["Architecture","Wall"],["Architecture","Beam"],["Architecture","Pillar"],["Architecture","Railing"],["Architecture","Ladder"],["Architecture","Fence panel"],["Architecture","Tile"],["Architecture","Brick"],["Architecture","Gutter"],["Architecture","Gable"],["Architecture","Baluster"],["Architecture","Skirting"],["Architecture","Vent"],["Organic","Heart"],["Organic","Egg"],["Organic","Leaf"],["Organic","Tree"],["Organic","Flower"],["Organic","Mushroom"],["Organic","Shell"],["Organic","Crystal"],["Organic","Rock"],["Organic","Mountain"],["Organic","Cloud"],["Organic","Wave"],["Organic","Drop"],["Organic","Crescent"],["Organic","Star"],["Organic","Spiral"],["Organic","Knot"],["Organic","Mobius strip"],["Organic","Vase"],["Organic","Bowl"]];
const libraryRoot = document.querySelector("#shape-library");
function renderShapeLibrary(filter = "") {
  const normalized = filter.trim().toLowerCase();
  const matches = shapeLibraryData.filter(([category, name]) => !normalized || name.toLowerCase().includes(normalized) || category.toLowerCase().includes(normalized));
  libraryRoot.innerHTML = "";
  if (!matches.length) {
    libraryRoot.innerHTML = '<div class="library-empty">No matching shapes.</div>';
    return;
  }
  for (const [category, name] of matches) {
    const button = document.createElement("button");
    button.className = "library-shape";
    button.textContent = name;
    button.title = category;
    button.addEventListener("click", () => createLibraryShape(name));
    libraryRoot.append(button);
  }
}
document.querySelector("#shape-search").addEventListener("input", (event) => renderShapeLibrary(event.target.value));
renderShapeLibrary();
function createLibraryShape(name) {
  saveHistory();
  const round = (radius, height, segments = 16) => new THREE.CylinderGeometry(radius, radius, height, segments);
  const geometryFactories = {
    "Cube": () => new THREE.BoxGeometry(2,2,2),
    "Sphere": () => new THREE.SphereGeometry(1.25,24,16),
    "Cylinder": () => round(1,2.4,32),
    "Cone": () => new THREE.ConeGeometry(1.1,2.5,32),
    "Pyramid": () => new THREE.ConeGeometry(1.3,2.3,4),
    "Triangular prism": () => new THREE.CylinderGeometry(1,1,2.2,3),
    "Rectangular prism": () => new THREE.BoxGeometry(2.6,1.6,1.8),
    "Torus": () => new THREE.TorusGeometry(1,0.35,12,36),
    "Torus knot": () => new THREE.TorusKnotGeometry(0.8,0.24,80,10),
    "Capsule": () => new THREE.CapsuleGeometry(0.7,1.3,6,16),
    "Plane": () => new THREE.BoxGeometry(3,0.08,3),
    "Circle": () => new THREE.CylinderGeometry(1.2,1.2,0.12,48),
    "Ring": () => new THREE.TorusGeometry(1,0.18,10,40),
    "Tube": () => new THREE.CylinderGeometry(0.8,0.8,2.4,32,1,true),
    "Wedge": () => new THREE.CylinderGeometry(1.2,1.2,2,3),
    "Tetrahedron": () => new THREE.TetrahedronGeometry(1.5),
    "Octahedron": () => new THREE.OctahedronGeometry(1.4),
    "Dodecahedron": () => new THREE.DodecahedronGeometry(1.35),
    "Icosahedron": () => new THREE.IcosahedronGeometry(1.35),
    "Ellipsoid": () => new THREE.SphereGeometry(1,24,16),
    "Gear": () => new THREE.CylinderGeometry(1,1,0.35,16),
    "Bolt": () => new THREE.CylinderGeometry(0.22,0.22,2,12),
    "Nut": () => new THREE.CylinderGeometry(0.65,0.65,0.35,6),
    "Washer": () => new THREE.TorusGeometry(0.65,0.14,8,32),
    "Screw": () => new THREE.CylinderGeometry(0.16,0.16,2,12),
    "Threaded rod": () => new THREE.CylinderGeometry(0.18,0.18,2.8,16),
    "Spring": () => new THREE.TorusKnotGeometry(0.48,0.09,100,8,2,9),
    "Bearing": () => new THREE.TorusGeometry(0.72,0.22,12,32),
    "Pulley": () => new THREE.CylinderGeometry(0.8,0.8,0.5,32),
    "Wheel": () => new THREE.TorusGeometry(0.8,0.25,12,32),
    "Axle": () => new THREE.CylinderGeometry(0.18,0.18,2.8,16),
    "Hinge": () => new THREE.CylinderGeometry(0.28,0.28,1.2,20),
    "Bracket": () => new THREE.BoxGeometry(1.5,0.25,1.5),
    "Flange": () => new THREE.CylinderGeometry(0.8,0.8,0.18,32),
    "Pipe": () => new THREE.CylinderGeometry(0.55,0.55,2.5,24,1,true),
    "Elbow pipe": () => new THREE.TorusGeometry(0.7,0.22,10,24,Math.PI/2),
    "T-joint": () => new THREE.CylinderGeometry(0.35,0.35,2.2,16),
    "Valve": () => new THREE.TorusGeometry(0.45,0.1,8,24),
    "Piston": () => new THREE.CylinderGeometry(0.55,0.55,1.6,24),
    "Crank": () => new THREE.TorusGeometry(0.6,0.14,8,24),
    "Chain link": () => new THREE.TorusGeometry(0.45,0.12,8,20),
    "Sprocket": () => new THREE.CylinderGeometry(0.8,0.8,0.25,12),
    "Fan blade": () => new THREE.BoxGeometry(0.35,0.12,1.3),
    "Propeller": () => new THREE.BoxGeometry(0.3,0.16,2.2),
    "Handle": () => new THREE.TorusGeometry(0.5,0.12,8,24,Math.PI),
    "Knob": () => new THREE.SphereGeometry(0.45,16,12),
    "Clamp": () => new THREE.TorusGeometry(0.55,0.12,8,24,Math.PI),
    "Hook": () => new THREE.TorusGeometry(0.45,0.12,8,24,Math.PI*1.5),
    "Rail": () => new THREE.BoxGeometry(0.22,0.22,3),
    "Track": () => new THREE.BoxGeometry(1.2,0.2,3),
    "Door": () => new THREE.BoxGeometry(1.5,2.8,0.12),
    "Window": () => new THREE.BoxGeometry(1.8,1.6,0.12),
    "Stair": () => new THREE.BoxGeometry(1.8,0.35,0.8),
    "Column": () => round(0.55,2.8,24),
    "Arch": () => new THREE.TorusGeometry(0.8,0.18,10,32,Math.PI),
    "Dome": () => new THREE.SphereGeometry(1.2,24,12,0,Math.PI*2,0,Math.PI/2),
    "Roof": () => new THREE.ConeGeometry(1.5,1.2,4),
    "Wall": () => new THREE.BoxGeometry(3,2.4,0.25),
    "Beam": () => new THREE.BoxGeometry(3,0.25,0.3),
    "Pillar": () => round(0.35,2.6,12),
    "Railing": () => new THREE.BoxGeometry(2.5,0.12,0.12),
    "Ladder": () => new THREE.BoxGeometry(0.15,2.5,0.15),
    "Fence panel": () => new THREE.BoxGeometry(2.4,1.5,0.12),
    "Tile": () => new THREE.BoxGeometry(1.2,0.12,1.2),
    "Brick": () => new THREE.BoxGeometry(1.8,0.8,0.9),
    "Gutter": () => new THREE.CylinderGeometry(0.35,0.35,2.4,16,1,true,0,Math.PI),
    "Gable": () => new THREE.ConeGeometry(1.3,1,4),
    "Baluster": () => new THREE.CylinderGeometry(0.14,0.22,1.2,12),
    "Skirting": () => new THREE.BoxGeometry(2.5,0.22,0.12),
    "Vent": () => new THREE.BoxGeometry(1.2,0.8,0.18),
    "Heart": () => new THREE.SphereGeometry(0.9,18,14),
    "Egg": () => new THREE.SphereGeometry(0.8,20,16),
    "Leaf": () => new THREE.SphereGeometry(0.65,16,12),
    "Tree": () => new THREE.ConeGeometry(1,2.4,8),
    "Flower": () => new THREE.SphereGeometry(0.55,16,12),
    "Mushroom": () => new THREE.SphereGeometry(0.8,18,12),
    "Shell": () => new THREE.SphereGeometry(0.9,20,14),
    "Crystal": () => new THREE.OctahedronGeometry(1.2),
    "Rock": () => new THREE.DodecahedronGeometry(1.2),
    "Mountain": () => new THREE.ConeGeometry(1.5,2.8,7),
    "Cloud": () => new THREE.SphereGeometry(1,16,12),
    "Wave": () => new THREE.TorusGeometry(0.8,0.2,8,24),
    "Drop": () => new THREE.SphereGeometry(0.7,18,12),
    "Crescent": () => new THREE.TorusGeometry(0.75,0.25,8,24,Math.PI*1.35),
    "Star": () => new THREE.CylinderGeometry(1,1,0.25,5),
    "Spiral": () => new THREE.TorusKnotGeometry(0.65,0.12,80,8,2,3),
    "Knot": () => new THREE.TorusKnotGeometry(0.65,0.14,80,8),
    "Mobius strip": () => new THREE.TorusGeometry(0.8,0.18,8,32),
    "Vase": () => new THREE.CylinderGeometry(0.55,0.8,2,24),
    "Bowl": () => new THREE.SphereGeometry(1,24,16,0,Math.PI*2,0,Math.PI/2)
  };
  const geometry = (geometryFactories[name] || (() => new THREE.BoxGeometry(1.5,1.5,1.5)))();
  geometry.computeVertexNormals();
  const color = new THREE.Color().setHSL((shapeLibraryData.findIndex((entry) => entry[1] === name) * 0.071) % 1, 0.48, 0.57);
  const object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, metalness: 0.2, roughness: 0.42 }));
  object.castShadow = true;
  object.receiveShadow = true;
  object.position.set((Math.random()-0.5)*2, 1, (Math.random()-0.5)*2);
  saveHistory();
  scene.add(object);
  const id = nextId++;
  models.push({ id, name: `${name} ${id}`, type: "MESH", shape: null, object });
  selectModel(id);
  notify(`${name} added to the 3D workspace.`);
}

document.addEventListener("keydown", (event) => {
  const tag = event.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || event.target?.isContentEditable) return;
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "z") { event.preventDefault(); undoDeformation();
  } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "y") { event.preventDefault(); redoDeformation();
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") { event.preventDefault(); undo();
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") { event.preventDefault(); redo();
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
    event.preventDefault(); selectedIds.clear(); for (const item of models) selectedIds.add(item.id);
    selectedId=models.length?models[models.length-1].id:null; refreshSelectionUI();
  } else if (event.key === "Delete" || event.key === "Backspace") {
    if (selectedIds.size) { event.preventDefault(); deleteSelectedModels(); }
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d") { event.preventDefault(); duplicateSelected();
  }
});
document.querySelector("#undo-button").addEventListener("click",undo);
document.querySelector("#redo-button").addEventListener("click",redo);
document.querySelector("#duplicate-button").addEventListener("click",duplicateSelected);
document.querySelector("#snap-toggle").addEventListener("change",e=>{snapEnabled=e.target.checked;notify(snapEnabled?"Snapping on":"Snapping off");});
document.querySelector("#snap-size").addEventListener("change",e=>{snapStep=Number(e.target.value)||0.5;});
updateHistoryButtons();
document.querySelector("#reset-view").addEventListener("click", () => {
  camera.position.set(9, 8, 11);
  controls.target.set(0, 1, 0);
  controls.update();
});
document.querySelector("#clear-scene").addEventListener("click", () => {
  for (const item of [...models]) scene.remove(item.object);
  models.length = 0;
  liquidDrops.length = 0;
  for (const crystal of crystalClusters) scene.remove(crystal);
  crystalClusters.length = 0;
  crystalsFrozen = false;
  for (const surface of Object.values(fluidSurfaces)) {
    surface.reset();
    surface.visible = false;
  }
  document.querySelector("#freeze-button").disabled = true;
  document.querySelector("#freeze-crystals-button").disabled = true;
  selectModel(null);
  notify("Scene and liquids cleared.");
});
document.querySelector("#home-button").addEventListener("click", () => {
  if (document.referrer) history.back();
  else notify("Return to Y.A.R.V.I.S. using your previous browser tab.");
});


// Import common mesh formats into the model tree.
const importButton = document.querySelector("#import-button");
const importInput = document.querySelector("#import-input");
importButton.addEventListener("click", () => importInput.click());
importInput.addEventListener("change", async () => {
  const file = importInput.files?.[0];
  if (!file) return;
  const extension = file.name.split(".").pop().toLowerCase();
  try {
    let object;
    if (extension === "glb" || extension === "gltf") {
      const data = await file.arrayBuffer();
      const gltf = await new GLTFLoader().parseAsync(data, "");
      object = gltf.scene || gltf.scenes?.[0];
    } else if (extension === "obj") {
      object = new OBJLoader().parse(await file.text());
    } else if (extension === "stl") {
      const geometry = new STLLoader().parse(await file.arrayBuffer());
      geometry.computeVertexNormals();
      object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
        color: 0x8eabc9, metalness: 0.28, roughness: 0.38
      }));
    } else {
      throw new Error("Choose a GLB, GLTF, OBJ, or STL file.");
    }
    if (!object) throw new Error("The file did not contain a usable 3D scene.");
    object.traverse((node) => {
      if (!node.isMesh) return;
      if (Array.isArray(node.material)) {
        node.material = node.material.map((material) => material.clone());
      } else if (node.material) {
        node.material = node.material.clone();
      } else {
        node.material = new THREE.MeshStandardMaterial({ color: 0x8eabc9, metalness: 0.2, roughness: 0.45 });
      }
      node.castShadow = true;
      node.receiveShadow = true;
    });
    const bounds = new THREE.Box3().setFromObject(object);
    if (!bounds.isEmpty()) {
      const center = bounds.getCenter(new THREE.Vector3());
      object.position.sub(center);
      object.position.y += Math.max(0.5, (bounds.max.y - bounds.min.y) / 2);
    }
    scene.add(object);
    const id = nextId++;
    const baseName = file.name.replace(/\\.[^.]+$/, "");
    saveHistory();
    models.push({ id, name: baseName + " " + id, type: extension.toUpperCase(), shape: null, object });
    selectModel(id);
    notify("Imported " + file.name + " into the workspace.");
  } catch (error) {
    console.error("Model import failed:", error);
    notify("Import failed: " + (error instanceof Error ? error.message : String(error)));
  } finally {
    importInput.value = "";
  }
});

exportButton.addEventListener("click", async () => {
  if (!models.length) return notify("Create an object before exporting.");
  try {
    const group = new THREE.Group();
    for (const item of models) {
      const clone = item.object.clone(true);
      clone.position.copy(item.object.position);
      clone.rotation.copy(item.object.rotation);
      clone.scale.copy(item.object.scale);
      group.add(clone);
    }
    const exporter = new GLTFExporter();
    const result = await exporter.parseAsync(group, { binary: true, onlyVisible: true });
    downloadBlob(new Blob([result], { type: "model/gltf-binary" }), "yarvis-model.glb");
    notify("Exported all visible CAD objects to GLB.");
  } catch (error) {
    console.error(error);
    notify("Export failed. Try removing unsupported objects and retry.");
  }
});

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function startKernel() {
  if (oc) return oc;
  if (kernelPromise) return kernelPromise;

  kernelPromise = (async () => {
    loadingScreen.classList.remove("hidden");
    loadingScreen.innerHTML = '<div class="loader-ring"></div><b>Starting CAD geometry kernel</b><span>Downloading and compiling OpenCascade. On a Chromebook, the first startup can take a little while…</span>';
    statusLabel.textContent = "Loading OpenCascade WebAssembly…";

    try {
      // Load the very large CAD engine only when the user first creates a true solid.
      // This lets the 3D workspace and liquid lab start immediately on lower-memory devices.
      const { default: initOpenCascade } = await import("opencascade.js");
      // Never leave the workspace covered forever if WebAssembly initialization stalls.
      // The user can still open the Load menu and switch to a lightweight profile.
      const timeout = new Promise((_, reject) => {
        setTimeout(() => reject(new Error("OpenCascade took longer than 60 seconds to initialize. Switch to Offline / lightweight mode, or try again later.")), 60000);
      });
      oc = await Promise.race([initOpenCascade(), timeout]);

      statusLabel.textContent = "OpenCascade ready";
      document.querySelector(".status-dot").classList.add("ready");
      document.querySelectorAll("[data-shape]").forEach((button) => (button.disabled = false));
      exportButton.disabled = false;
      loadingScreen.classList.add("hidden");
      notify("CAD geometry kernel is ready.");
      return oc;
    } catch (error) {
      console.error("OpenCascade initialization failed:", error);
      statusLabel.textContent = "Kernel failed to load";
      const message = error instanceof Error ? error.message : String(error);
      loadingScreen.innerHTML = "";
      const heading = document.createElement("b");
      heading.textContent = "CAD kernel could not start";
      const detail = document.createElement("span");
      detail.textContent = message || "The browser could not initialize WebAssembly.";
      const hint = document.createElement("span");
      hint.textContent = "Refresh and try again. If it repeats, send us this error.";
      loadingScreen.append(heading, detail, hint);
      throw error;
    } finally {
      kernelPromise = null;
    }
  })();

  return kernelPromise;
}

// The startup chooser keeps heavy systems off until the user selects a load profile.
function applyLoadMode(mode) {
  appRoot.dataset.loadMode = mode;
  loadScreen.classList.add("hidden");
  document.querySelector("#geometry-tools").hidden = mode === "liquid";
  document.querySelector("#liquid-tools").hidden = mode === "shape";
  document.querySelector("#shape-tools").hidden = mode === "liquid";
  const trueSolids = document.querySelectorAll("[data-shape]");
  const useKernel = mode === "full";
  trueSolids.forEach((button) => { button.disabled = !useKernel; });
  exportButton.disabled = !useKernel;
  if (mode === "full") {
    statusLabel.textContent = "Full load · starting CAD kernel…";
    startKernel().catch(() => {});
  } else if (mode === "liquid") {
    statusLabel.textContent = "Liquid Lab loaded · CAD engine off";
    notify("Liquid-only mode loaded.");
  } else if (mode === "shape") {
    statusLabel.textContent = "Shape tools loaded · kernel on demand";
    trueSolids.forEach((button) => { button.disabled = false; });
    notify("Shape mode loaded. True solids initialize the CAD kernel when selected.");
  } else {
    statusLabel.textContent = "Offline / lightweight · local tools";
    trueSolids.forEach((button) => { button.disabled = true; });
    exportButton.disabled = false;
    notify("Lightweight mode loaded without OpenCascade.");
  }
}


// Secure cross-window bridge for the Y.A.R.V.I.S. host application.
const yarvisHostOrigin = "https://script.google.com";
function reportToYarvis(type, extra = {}) {
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ source: "YARVIS_CAD", type, ...extra }, "*");
  }
}
window.addEventListener("message", (event) => {
  if (event.source !== window.parent || !event.data || event.data.source !== "YARVIS_HOST") return;
  const message = event.data;
  if (message.type === "add-shape") {
    const allowed = new Set(["Cube", "Sphere", "Cylinder", "Cone", "Pyramid", "Crystal"]);
    const shape = allowed.has(message.shape) ? message.shape : "Cube";
    createLibraryShape(shape);
    reportToYarvis("status", { message: shape + " added to CAD scene" });
  } else if (message.type === "export") {
    exportButton.click();
    reportToYarvis("status", { message: "Export requested from CAD Studio" });
  }
});
reportToYarvis("ready");

statusLabel.textContent = "Choose a load profile";
loadingScreen.classList.add("hidden");