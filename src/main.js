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
const liquidMaterials = {
  water: { color: 0x35bfff, opacity: 0.76, roughness: 0.16, metalness: 0.12 },
  lava: { color: 0xff5728, opacity: 0.9, roughness: 0.3, metalness: 0.02 },
  oil: { color: 0x5c78a0, opacity: 0.84, roughness: 0.12, metalness: 0.3 }
};
function addLiquidAt(point) {
  const kind = document.querySelector("#liquid-material").value;
  const config = liquidMaterials[kind];

  // Build a genuinely thick, irregular puddle instead of a flat circle.
  const shape = new THREE.Shape();
  const seed = Math.random() * Math.PI * 2;
  const lobes = 2 + Math.floor(Math.random() * 4);
  const points = 72;
  for (let i = 0; i <= points; i++) {
    const angle = (i / points) * Math.PI * 2;
    const wave = 1
      + 0.15 * Math.sin(angle * lobes + seed)
      + 0.075 * Math.cos(angle * (lobes + 3) - seed * 1.7)
      + 0.035 * Math.sin(angle * 11 + seed * 2);
    const x = Math.cos(angle) * wave * (0.78 + Math.random() * 0.22);
    const y = Math.sin(angle) * wave * (0.78 + Math.random() * 0.22);
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  const thickness = 0.22 + Math.random() * 0.16;
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelSegments: 3,
    steps: 1,
    bevelSize: 0.045,
    bevelThickness: 0.045,
    curveSegments: 12
  });
  geometry.computeVertexNormals();

  const material = new THREE.MeshPhysicalMaterial({
    color: config.color, transparent: true, opacity: config.opacity,
    roughness: config.roughness, metalness: config.metalness,
    clearcoat: 0.85, clearcoatRoughness: 0.12, side: THREE.DoubleSide
  });
  const puddle = new THREE.Mesh(geometry, material);
  puddle.rotation.x = -Math.PI / 2;
  puddle.position.set(point.x, 0.025, point.z);
  puddle.scale.set(0.06, 1, 0.06);
  puddle.userData = {
    kind, age: 0, frozen: false,
    targetX: 1.05 + Math.random() * 0.85,
    targetZ: 0.85 + Math.random() * 1.05
  };
  scene.add(puddle);
  liquids.push(puddle);
  document.querySelector("#freeze-button").disabled = false;
  return puddle;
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
  let count = 0;
  for (const puddle of liquids) {
    if (puddle.userData.frozen) continue;
    puddle.userData.frozen = true;
    // Keep the exact current spread size when freezing; do not snap to a target.
    puddle.material.opacity = Math.min(1, puddle.material.opacity + 0.16);
    puddle.material.roughness = 0.38;
    count++;
  }
  if (count) notify(`Froze ${count} liquid shape${count === 1 ? "" : "s"}.`);
  document.querySelector("#freeze-button").disabled = !liquids.some((item) => !item.userData.frozen);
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
    if (raycaster.ray.intersectPlane(floor, dragPoint)) {
      addLiquidAt(dragPoint);
      lastPourPoint = dragPoint.clone();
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
    if (raycaster.ray.intersectPlane(floor, dragPoint) && lastPourPoint && dragPoint.distanceTo(lastPourPoint) > 0.7) {
      addLiquidAt(dragPoint);
      lastPourPoint.copy(dragPoint);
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
  for (const puddle of liquids) {
    if (puddle.userData.frozen) continue;
    puddle.userData.age += delta;
    const progress = Math.min(1, puddle.userData.age / 3.2);
    const eased = 1 - Math.pow(1 - progress, 2.4);
    const targetX = puddle.userData.targetX;
    const targetZ = puddle.userData.targetZ;
    puddle.scale.set(0.06 + (targetX - 0.06) * eased, 1, 0.06 + (targetZ - 0.06) * eased);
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