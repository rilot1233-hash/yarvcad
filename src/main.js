import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import initOpenCascade from "opencascade.js";
import "./style.css";

const viewport = document.querySelector("#viewport");
const statusLabel = document.querySelector("#kernel-status");
const loadingScreen = document.querySelector("#loading-screen");
const modelList = document.querySelector("#model-list");
const modelCount = document.querySelector("#model-count");
const propertiesContent = document.querySelector("#properties-content");
const exportButton = document.querySelector("#export-button");
const toast = document.querySelector("#toast");

let oc = null;
let selectedId = null;
let nextId = 1;
const models = [];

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
  water: { color: 0x65cfff, opacity: 0.78, roughness: 0.08, metalness: 0.05, radius: 0.075, spread: 1.0, viscosity: 0.12, glow: 0x000000, speed: 1.0 },
  lava: { color: 0xff4a16, opacity: 1, roughness: 0.28, metalness: 0.02, radius: 0.13, spread: 0.28, viscosity: 0.92, glow: 0xff2600, speed: 0.24 },
  oil: { color: 0x26364e, opacity: 0.94, roughness: 0.07, metalness: 0.38, radius: 0.095, spread: 0.48, viscosity: 0.72, glow: 0x000000, speed: 0.43 }
};
const dropGeometry = new THREE.SphereGeometry(1, 12, 10);
function liquidMaterial(kind) {
  const cfg = liquidMaterials[kind];
  return new THREE.MeshPhysicalMaterial({
    color: cfg.color, transparent: cfg.opacity < 1, opacity: cfg.opacity,
    roughness: cfg.roughness, metalness: cfg.metalness,
    clearcoat: kind === "water" ? 1 : 0.75, clearcoatRoughness: 0.08,
    emissive: cfg.glow, emissiveIntensity: kind === "lava" ? 1.35 : 0,
    side: THREE.DoubleSide
  });
}
function spawnLiquidDrop(kind, position, velocity = null) {
  const cfg = liquidMaterials[kind];
  const mesh = new THREE.Mesh(dropGeometry, liquidMaterial(kind));
  const radius = cfg.radius * (0.75 + Math.random() * 0.55);
  mesh.scale.set(radius, radius * (kind === "lava" ? 1.25 : 1), radius);
  mesh.position.copy(position);
  mesh.castShadow = true;
  scene.add(mesh);
  liquidDrops.push({
    mesh, kind, radius, velocity: velocity ? velocity.clone() : new THREE.Vector3(
      (Math.random() - 0.5) * cfg.spread * 1.8,
      -0.3 - Math.random() * 0.45,
      (Math.random() - 0.5) * cfg.spread * 1.8
    ),
    grounded: false, age: 0, normal: new THREE.Vector3(0, 1, 0),
    seed: Math.random() * 100
  });
  if (liquidDrops.length > 520) {
    const old = liquidDrops.shift();
    scene.remove(old.mesh);
    old.mesh.geometry.dispose();
    old.mesh.material.dispose();
  }
}
function addLiquidAt(point, normal = new THREE.Vector3(0, 1, 0)) {
  const kind = document.querySelector("#liquid-material").value;
  pourAnchor.copy(point);
  pourSurfaceNormal.copy(normal);
  for (let i = 0; i < 5; i++) {
    const offset = new THREE.Vector3((Math.random() - 0.5) * 0.18, Math.random() * 0.14, (Math.random() - 0.5) * 0.18);
    spawnLiquidDrop(kind, point.clone().add(offset).addScaledVector(normal, 0.06));
  }
  document.querySelector("#freeze-button").disabled = false;
}
function updateLiquidSimulation(delta) {
  const solids = models.map((item) => item.object);
  const gravity = new THREE.Vector3(0, -9.8, 0);
  const downRay = new THREE.Raycaster();
  for (let i = liquidDrops.length - 1; i >= 0; i--) {
    const drop = liquidDrops[i];
    const cfg = liquidMaterials[drop.kind];
    const pos = drop.mesh.position;
    drop.age += delta;
    if (drop.frozen) continue;
    if (drop.grounded) {
      // Randomized lateral flow keeps the puddle edge wandering in all directions.
      drop.velocity.x += (Math.random() - 0.5) * cfg.spread * delta * 2.2;
      drop.velocity.z += (Math.random() - 0.5) * cfg.spread * delta * 2.2;
      drop.velocity.x *= Math.max(0, 1 - cfg.viscosity * delta * 1.7);
      drop.velocity.z *= Math.max(0, 1 - cfg.viscosity * delta * 1.7);
      pos.x += drop.velocity.x * delta * cfg.speed;
      pos.z += drop.velocity.z * delta * cfg.speed;
      // Tiny irregular ripples make the surface feel alive while it spreads.
      const pulse = 1 + Math.sin(drop.age * (drop.kind === "water" ? 3.4 : 0.8) + drop.seed) * 0.035;
      drop.mesh.scale.set(drop.radius * pulse, drop.radius * 0.48 * pulse, drop.radius * pulse);
      continue;
    }
    drop.velocity.addScaledVector(gravity, delta * (drop.kind === "lava" ? 0.55 : 1));
    const step = drop.velocity.clone().multiplyScalar(delta);
    const distance = step.length();
    if (distance > 0.0001) {
      downRay.set(pos.clone(), step.clone().normalize());
      downRay.far = distance + drop.radius;
      const hit = solids.length ? downRay.intersectObjects(solids, true)[0] : null;
      if (hit) {
        pos.copy(hit.point).addScaledVector(hit.face.normal, drop.radius * 0.9);
        drop.normal.copy(hit.face.normal).normalize();
        // Gravity projected onto the surface makes liquid run downhill and drip off edges.
        const tangentGravity = gravity.clone().addScaledVector(drop.normal, -gravity.dot(drop.normal));
        drop.velocity.addScaledVector(tangentGravity, delta * (1 - cfg.viscosity) * 2.6);
        drop.velocity.add(new THREE.Vector3((Math.random() - 0.5) * 0.35, 0, (Math.random() - 0.5) * 0.35));
        drop.velocity.multiplyScalar(0.72);
      } else {
        pos.add(step);
      }
    }
    if (pos.y <= drop.radius) {
      pos.y = drop.radius;
      drop.grounded = true;
      drop.velocity.y = 0;
      drop.velocity.multiplyScalar(0.55);
    }
    // A slow lava flow cools visually and settles; water remains lively, oil stays viscous.
    if (drop.kind === "lava" && drop.age > 14) {
      drop.grounded = true;
      drop.velocity.multiplyScalar(0.94);
    }
    if (drop.age > 90) {
      scene.remove(drop.mesh);
      liquidDrops.splice(i, 1);
    }
  }
}
function setPouring(enabled) {
  pouring = enabled;
  const button = document.querySelector("#pour-button");
  button.classList.toggle("active", enabled);
  button.textContent = enabled ? "● Pouring mode ON" : "💧 Pour liquid";
  viewport.style.cursor = enabled ? "crosshair" : "";
  notify(enabled ? "Pour mode: click or drag on the workplane." : "Pour mode off.");
}
function freezeLiquids() {
  // Freeze every drop exactly where it is; stop all motion immediately.
  const count = liquidDrops.length;
  for (const drop of liquidDrops) {
    drop.velocity.set(0, 0, 0);
    drop.frozen = true;
    drop.mesh.material.roughness = Math.max(drop.mesh.material.roughness, 0.32);
  }
  if (count) notify(`Frozen ${count} liquid particles in place.`);
  document.querySelector("#freeze-button").disabled = true;
}
document.querySelector("#pour-button").addEventListener("click", () => setPouring(!pouring));
document.querySelector("#freeze-button").addEventListener("click", freezeLiquids);
renderer.domElement.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  if (pouring) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hits = raycaster.intersectObjects(models.map((item) => item.object), true);
    if (hits.length) {
      addLiquidAt(hits[0].point, hits[0].face.normal.clone().transformDirection(hits[0].object.matrixWorld));
    } else if (raycaster.ray.intersectPlane(floor, dragPoint)) {
      addLiquidAt(dragPoint);
    }
    if (hits.length || raycaster.ray.intersectPlane(floor, dragPoint)) {
      if (hits.length) lastPourPoint = hits[0].point.clone();
      else lastPourPoint = dragPoint.clone();
      activePour = true;
      controls.enabled = false;
      renderer.domElement.setPointerCapture(event.pointerId);
    }
    return;
  }
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(models.map((item) => item.object), true);
  if (!hits.length) return;
  let root = hits[0].object;
  while (root.parent && !models.some((item) => item.object === root)) root = root.parent;
  draggingItem = models.find((item) => item.object === root) || null;
  if (!draggingItem) return;
  selectModel(draggingItem.id);
  dragPlane.constant = -draggingItem.object.position.y;
  dragStartY = draggingItem.object.position.y;
  dragStartClientY = event.clientY;
  if (raycaster.ray.intersectPlane(dragPlane, dragPoint)) dragOffset.copy(dragPoint).sub(draggingItem.object.position);
  controls.enabled = false;
  renderer.domElement.setPointerCapture(event.pointerId);
});
renderer.domElement.addEventListener("pointermove", (event) => {
  if (activePour) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hits = raycaster.intersectObjects(models.map((item) => item.object), true);
    let pourPoint = null;
    let pourNormal = new THREE.Vector3(0, 1, 0);
    if (hits.length) {
      pourPoint = hits[0].point.clone();
      pourNormal = hits[0].face.normal.clone().transformDirection(hits[0].object.matrixWorld);
    } else if (raycaster.ray.intersectPlane(floor, dragPoint)) {
      pourPoint = dragPoint.clone();
    }
    if (pourPoint && lastPourPoint && pourPoint.distanceTo(lastPourPoint) > 0.55) {
      addLiquidAt(pourPoint, pourNormal);
      lastPourPoint.copy(pourPoint);
    }
    return;
  }
  if (!draggingItem) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  if (event.shiftKey) {
    // Hold Shift while dragging to move the selected solid vertically.
    draggingItem.object.position.y = Math.max(0, dragStartY + (dragStartClientY - event.clientY) * 0.035);
  } else if (raycaster.ray.intersectPlane(dragPlane, dragPoint)) {
    draggingItem.object.position.x = dragPoint.x - dragOffset.x;
    draggingItem.object.position.z = dragPoint.z - dragOffset.z;
  }
  for (const axis of ["x", "y", "z"]) {
    const field = propertiesContent.querySelector(`[data-transform="${axis}"]`);
    if (field) field.value = draggingItem.object.position[axis].toFixed(2);
  }
});
function stopObjectDrag() {
  if (activePour) {
    activePour = false;
    lastPourPoint = null;
    controls.enabled = true;
    return;
  }
  if (!draggingItem) return;
  draggingItem = null;
  controls.enabled = true;
}
renderer.domElement.addEventListener("pointerup", stopObjectDrag);
renderer.domElement.addEventListener("pointercancel", stopObjectDrag);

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
      spawnLiquidDrop(kind, pourAnchor.clone().add(jitter).addScaledVector(pourSurfaceNormal, 0.07));
      pourAccumulator -= 0.055;
    }
  }
  updateLiquidSimulation(delta);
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
  modelCount.textContent = `${models.length} ITEM${models.length === 1 ? "" : "S"}`;
  if (!models.length) {
    modelList.innerHTML = '<div class="empty-tree">Your solids will appear here.</div>';
    return;
  }
  modelList.innerHTML = "";
  for (const item of models) {
    const row = document.createElement("button");
    row.className = `model-row ${item.id === selectedId ? "selected" : ""}`;
    row.innerHTML = `<span class="tree-cube">◇</span><span>${item.name}</span><span class="tree-kind">SOLID</span>`;
    row.addEventListener("click", () => selectModel(item.id));
    modelList.append(row);
  }
}

function selectModel(id) {
  selectedId = id;
  const item = models.find((model) => model.id === id);
  if (!item) {
    propertiesContent.innerHTML = '<div class="property-empty"><span>⌗</span><b>Nothing selected</b></div>';
    document.querySelector("#selection-label").textContent = "No object selected";
  } else {
    propertiesContent.innerHTML = `<div class="property-section"><label>OBJECT NAME</label><div class="property-value">${item.name}</div></div><div class="property-section"><label>GEOMETRY TYPE</label><div class="property-value">${item.type}</div></div><div class="property-section"><label>POSITION (MM)</label><div class="transform-grid"><label>X<input data-transform="x" type="number" step="0.5" value="${item.object.position.x.toFixed(2)}"></label><label>Y<input data-transform="y" type="number" step="0.5" value="${item.object.position.y.toFixed(2)}"></label><label>Z<input data-transform="z" type="number" step="0.5" value="${item.object.position.z.toFixed(2)}"></label></div></div><div class="property-section"><label>UNIFORM SIZE</label><input class="size-input" data-transform="scale" type="number" min="0.1" step="0.1" value="${item.object.scale.x.toFixed(2)}"></div><div class="property-note">Drag the solid on the workplane to move it. Change X, Y, Z or size for precise placement.</div><div class="property-value">OpenCascade B-Rep solid</div><button id="delete-selected" class="danger-button">Delete solid</button>`;
    propertiesContent.querySelector("#delete-selected").addEventListener("click", () => removeModel(id));
    propertiesContent.querySelectorAll("[data-transform]").forEach((input) => {
      input.addEventListener("change", () => {
        const key = input.dataset.transform;
        const value = Number(input.value);
        if (!Number.isFinite(value)) return;
        if (key === "scale") {
          const safe = Math.max(0.1, value);
          item.object.scale.setScalar(safe);
        } else {
          item.object.position[key] = value;
        }
      });
    });
    document.querySelector("#selection-label").textContent = `Selected: ${item.name}`;
  }
  refreshTree();
}

function removeModel(id) {
  const index = models.findIndex((item) => item.id === id);
  if (index < 0) return;
  scene.remove(models[index].object);
  models.splice(index, 1);
  selectModel(null);
  notify("Solid removed from the scene.");
}

async function createSolid(type) {
  try {
    if (!oc) return notify("CAD kernel is still loading.");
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

document.querySelector("#reset-view").addEventListener("click", () => {
  camera.position.set(9, 8, 11);
  controls.target.set(0, 1, 0);
  controls.update();
});
document.querySelector("#clear-scene").addEventListener("click", () => {
  for (const item of [...models]) scene.remove(item.object);
  models.length = 0;
  selectModel(null);
  notify("Scene cleared.");
});
document.querySelector("#home-button").addEventListener("click", () => {
  if (document.referrer) history.back();
  else notify("Return to Y.A.R.V.I.S. using your previous browser tab.");
});

exportButton.addEventListener("click", () => {
  if (!models.length) return notify("Create a solid before exporting.");
  try {
    const blobs = models.map((item) => exportShapeAsGlb(item.shape));
    if (blobs.length === 1) {
      downloadBlob(blobs[0], "yarvis-model.glb");
    } else {
      notify("Export one solid at a time for now. Multi-solid export is coming next.");
    }
  } catch (error) {
    console.error(error);
    notify("Export failed. Check the browser console.");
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
  try {
    statusLabel.textContent = "Loading OpenCascade WebAssembly…";
    oc = await initOpenCascade();
    statusLabel.textContent = "OpenCascade ready";
    document.querySelector(".status-dot").classList.add("ready");
    document.querySelectorAll("[data-shape]").forEach((button) => (button.disabled = false));
    exportButton.disabled = false;
    loadingScreen.classList.add("hidden");
    notify("CAD geometry kernel is ready.");
  } catch (error) {
    console.error("OpenCascade initialization failed:", error);
    statusLabel.textContent = "Kernel failed to load";
    loadingScreen.innerHTML = '<b>CAD kernel could not start</b><span>Check the deployment build and WebAssembly asset path.</span>';
  }
}
startKernel();