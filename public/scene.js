// 3D-Szene und 2D-Draufsicht: Darstellung, Auswahl, Platzieren, Zeichnen von Trassen und Kabeln.
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {PointerLockControls} from 'three/addons/controls/PointerLockControls.js';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {CSS2DRenderer, CSS2DObject} from 'three/addons/renderers/CSS2DRenderer.js';
import {Line2} from 'three/addons/lines/Line2.js';
import {LineMaterial} from 'three/addons/lines/LineMaterial.js';
import {LineGeometry} from 'three/addons/lines/LineGeometry.js';
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js';
import {BokehPass} from 'three/addons/postprocessing/BokehPass.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';
import {FLOORS, OUTLINE, CABLES, TRAYS} from './config.js';
import {
  S, emit, act, catOf, floorById, floorAt, pose, cablePoints, portLayout, portEnd, PORT, autoRoute, roundPath, trayProject, viaPos,
  freePort, freePorts, portsOf, cableColor, rackFreeU, rackDevices, r3, dist, lerp, polyLen,
} from './model.js';

export const COL = {sel: '#ff6a13', hover: '#ffb27a', new: '#1f9d55', changed: '#d99a00', removed: '#d1435b', ink: '#1b2a3a'};
const UPV = new THREE.Vector3(0, 1, 0);
const SNAP_PX = 12;
const DOF_NEAR = 5, DOF_APERTURE = 0.004; // Stellschrauben: ab welchem Abstand (m) und wie stark unscharf

let view, canvas, renderer, labels, scene, persp, ortho, orbit3d, orbit2d, grid, workGrid, gizmo;
const proxy = new THREE.Object3D(); // Träger für das Verschiebe-Kreuz
let layer, draftLayer, W = 1, H = 1;
const floorsGfx = new Map(), lineMats = new Set();
let devMeshes = [], handleSprites = [], polylines = [], portMeshes = [];
let hoverId = null, drag = null, down = null, draft = null, cursor = null, focusAnim = null;
let composer, bokeh, pivot, orbiting = false, dof = true, grab = null, lastE = null;
const axisGroup = new THREE.Group();
// Drohne (WASD + Q/E) und Herumlaufen (WASD, Leertaste springt), Maus schaut, Esc beendet
const SPEED = {drone: 8, walk: 3.5}, EYE = 1.7, GRAVITY = 9.81, keys = new Set();
let fpv, nav = null, vy = 0, lastT = 0;

const xs = OUTLINE.map(p => p[0]), zs = OUTLINE.map(p => p[1]);
const site = {cx: (Math.min(...xs) + Math.max(...xs)) / 2, cz: (Math.min(...zs) + Math.max(...zs)) / 2,
  w: Math.max(...xs) - Math.min(...xs), d: Math.max(...zs) - Math.min(...zs)};

const is2d = () => S.view === '2d';
const cam = () => is2d() ? ortho : persp;
const controls = () => is2d() ? orbit2d : orbit3d;
const activeFloor = () => floorById(S.floorId);
const floorVisible = fid => is2d() ? fid === S.floorId : floorById(fid).elevation <= activeFloor().elevation;
const polyVisible = pts => pts.some(p => floorVisible(floorAt(p[1] - 0.1).id));
const toast = msg => emit('toast', msg);

// ---------- Aufbau ----------
export function init(el) {
  view = el;
  renderer = new THREE.WebGLRenderer({antialias: true});
  renderer.setPixelRatio(devicePixelRatio);
  canvas = renderer.domElement;
  el.prepend(canvas);
  labels = new CSS2DRenderer();
  labels.domElement.className = 'labels';
  el.append(labels.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color('#0f1418');
  scene.add(new THREE.HemisphereLight('#ffffff', '#4a545e', 2.1));
  const sun = new THREE.DirectionalLight('#ffffff', 1.3);
  sun.position.set(25, 50, 15);
  scene.add(sun);
  grid = new THREE.GridHelper(200, 200, '#2a333b', '#1b2229');
  grid.position.set(site.cx, -0.22, site.cz);
  scene.add(grid);
  workGrid = new THREE.GridHelper(Math.max(site.w, site.d) + 10, Math.max(site.w, site.d) + 10, COL.sel, '#7a3f1c');
  workGrid.material.transparent = true;
  workGrid.material.opacity = 0.35;
  workGrid.position.set(site.cx, 0, site.cz);
  scene.add(workGrid);

  persp = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
  persp.position.set(site.cx - site.w * 0.55, site.w * 0.9, site.cz + site.w * 0.95);
  ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2000);

  // Eigene Zeiger-Listener VOR den OrbitControls, damit Ziehen von Geräten/Griffen die Kamera sperren kann.
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('dblclick', onDbl);
  canvas.addEventListener('pointerleave', () => { cursor = null; drawDraft(); });
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  orbit3d = new OrbitControls(persp, canvas);
  orbit3d.target.set(site.cx, 0, site.cz);
  orbit3d.enableDamping = true;
  orbit3d.maxPolarAngle = Math.PI * 0.495;
  // wie Blender: mittlere Maustaste dreht, Shift + Mitte schiebt; links bleibt Drehen für Touchpads
  orbit3d.mouseButtons = {LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN};
  orbit3d.zoomToCursor = true;
  orbit3d.addEventListener('start', () => { orbiting = true; });
  orbit3d.addEventListener('end', () => { orbiting = false; });
  fpv = new PointerLockControls(persp, canvas);
  fpv.addEventListener('unlock', exitNav);
  document.addEventListener('pointerlockerror', exitNav);
  addEventListener('keydown', e => { if (nav) keys.add(e.code); });
  addEventListener('keyup', e => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  orbit2d = new OrbitControls(ortho, canvas);
  orbit2d.enableRotate = false;
  orbit2d.screenSpacePanning = true;
  orbit2d.mouseButtons = {LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN};

  // Verschiebe-Kreuz: rote, grüne, blaue Pfeile für x, y, z
  gizmo = new TransformControls(persp, canvas);
  gizmo.setSize(0.85);
  gizmo.setTranslationSnap(0.05); // 5-cm-Raster
  gizmo.addEventListener('dragging-changed', e => {
    controls().enabled = !e.value;
    if (e.value) gizmoStart(); else gizmoEnd();
  });
  gizmo.addEventListener('objectChange', gizmoMove);
  scene.add(proxy, gizmo.getHelper(), axisGroup);

  // Kreuz am Drehpunkt, sichtbar solange die Kamera bewegt wird
  pivot = new THREE.Sprite(new THREE.SpriteMaterial({map: crossTex(), depthTest: false}));
  pivot.userData.px = 26;
  pivot.renderOrder = 40;
  pxSprites.add(pivot);
  scene.add(pivot);

  // Tiefenunschärfe: scharf ist der Drehpunkt
  composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, {type: THREE.HalfFloatType, samples: 4}));
  composer.addPass(new RenderPass(scene, persp));
  bokeh = new BokehPass(scene, persp, {focus: 20, aperture: 0, maxblur: 0.006});
  // Linien und Sprites schreiben mit dem Tiefen-Material Unsinn; im Tiefendurchgang ausblenden.
  // ponytail: traverse pro Frame, reicht für ein Gebäude; bei sehr vielen Objekten eigene Layer nehmen
  const bokehRender = bokeh.render.bind(bokeh);
  bokeh.render = (...a) => {
    const hid = [];
    scene.traverseVisible(o => { if (o.isLine2 || o.isSprite || o.isLine) hid.push(o); });
    hid.forEach(o => { o.visible = false; });
    bokehRender(...a);
    hid.forEach(o => { o.visible = true; });
  };
  composer.addPass(bokeh);
  composer.addPass(new OutputPass());

  buildBuilding();
  layer = new THREE.Group();
  draftLayer = new THREE.Group();
  scene.add(layer, draftLayer);

  new ResizeObserver(resize).observe(el);
  resize();
  setView();
  renderer.setAnimationLoop(frame);
}

function resize() {
  W = view.clientWidth || 1;
  H = view.clientHeight || 1;
  renderer.setSize(W, H);
  labels.setSize(W, H);
  composer.setSize(W, H);
  persp.aspect = W / H;
  persp.updateProjectionMatrix();
  const half = Math.max(site.d, site.w * H / W) * 0.62;
  Object.assign(ortho, {left: -half * W / H, right: half * W / H, top: half, bottom: -half});
  ortho.updateProjectionMatrix();
  lineMats.forEach(m => m.resolution.set(W, H));
}

function frame(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000);
  lastT = t;
  if (S.view !== '3d' && S.view !== '2d') return;
  if (focusAnim) {
    const c = controls(), k = 0.18;
    const delta = focusAnim.t.clone().sub(c.target).multiplyScalar(k);
    c.target.add(delta);
    cam().position.add(delta);
    let done = delta.length() < 0.002;
    if (focusAnim.dist && !is2d()) { // Abstand mitführen, damit das Objekt bildfüllend wird
      const off = persp.position.clone().sub(c.target), l = off.length() + (focusAnim.dist - off.length()) * k;
      persp.position.copy(c.target).add(off.setLength(l));
      done &&= Math.abs(focusAnim.dist - l) < 0.01;
    }
    if (done) focusAnim = null;
  }
  if (nav) fly(dt); else controls().update();
  pivot.position.copy(orbit3d.target);
  pivot.visible = !is2d() && (orbiting || !!focusAnim);
  sizeSprites();
  // Tiefenunschärfe nur nah dran: scharf ist das ausgewählte Gerät (sonst der Drehpunkt), ab DOF_NEAR aus
  const sel = S.objects.get(S.selId), fd = persp.position.distanceTo(sel?.kind === 'device' && floorVisible(sel.floor ?? S.floorId)
    ? new THREE.Vector3(...pose(sel, S.objects).pos) : orbit3d.target), k = 1 - fd / DOF_NEAR;
  if (dof && !is2d() && !nav && k > 0) {
    bokeh.uniforms.focus.value = fd;
    bokeh.uniforms.aperture.value = DOF_APERTURE * k;
    composer.render();
  } else renderer.render(scene, cam());
  labels.render(scene, cam());
}

function placeholder(f) {
  const g = new THREE.Group();
  const slab = new THREE.Mesh(new THREE.BoxGeometry(site.w, 0.2, site.d), new THREE.MeshStandardMaterial({color: '#28313a'}));
  slab.position.set(site.cx, -0.1, site.cz);
  g.add(slab);
  const wallMat = new THREE.MeshStandardMaterial({color: '#46515c'});
  const edgeMat = new THREE.LineBasicMaterial({color: '#6f7d8a'});
  OUTLINE.forEach((a, i) => {
    const b = OUTLINE[(i + 1) % OUTLINE.length], dx = b[0] - a[0], dz = b[1] - a[1];
    const wall = new THREE.Mesh(new THREE.BoxGeometry(Math.hypot(dx, dz) + 0.2, f.height, 0.2), wallMat);
    wall.position.set((a[0] + b[0]) / 2, f.height / 2, (a[1] + b[1]) / 2);
    wall.rotation.y = -Math.atan2(dz, dx);
    wall.add(new THREE.LineSegments(new THREE.EdgesGeometry(wall.geometry), edgeMat));
    g.add(wall);
  });
  return g;
}

function buildBuilding() {
  for (const f of FLOORS) {
    const group = new THREE.Group();
    group.position.y = f.elevation;
    const model = new THREE.Group();
    group.add(model);
    if (f.model) new GLTFLoader().load(f.model, gltf => { gltf.scene.position.y = -f.elevation; model.add(gltf.scene); }, undefined, () => {
      model.add(placeholder(f));
      toast(`3D-Modell für ${f.name} nicht gefunden (${f.model}). Platzhalter wird angezeigt.`);
    });
    else model.add(placeholder(f));
    let plan = null;
    if (f.plan) {
      const p = f.plan, mat = new THREE.MeshBasicMaterial({transparent: true});
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      mat.map = new THREE.TextureLoader().load(p.src, t => {
        t.colorSpace = THREE.SRGBColorSpace;
        mesh.scale.set(p.width, p.width * t.image.height / t.image.width, 1);
      });
      mesh.rotation.x = -Math.PI / 2;
      plan = new THREE.Group();
      plan.add(mesh);
      plan.position.set(p.center[0], 0.02, p.center[1]);
      plan.rotation.y = -THREE.MathUtils.degToRad(p.rot ?? 0);
      group.add(plan);
    }
    const marks = new THREE.Group();
    group.add(marks);
    scene.add(group);
    floorsGfx.set(f.id, {group, model, plan, marks});
  }
  // Benannte Objekte aus Blender (Tisch, Werkbank, Trasse …) als Umriss + Name in der Draufsicht
  fetch('site/landmarks.json').then(r => r.ok ? r.json() : []).then(list => {
    const mat = new THREE.LineBasicMaterial({color: '#7f8c99'});
    for (const m of list) {
      const g = floorsGfx.get(m.floor)?.marks;
      if (!g) continue;
      const [x, z] = m.center, [w, d] = m.size.map(v => v / 2);
      const pts = [[-w, -d], [w, -d], [w, d], [-w, d]].map(([a, b]) => new THREE.Vector3(x + a, 0.05, z + b));
      g.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), mat));
      const l = label(m.name, 'mark');
      l.position.set(x, 0.05, z);
      g.add(l);
    }
  }).catch(() => {});
}

// Ansicht umschalten (3D / Draufsicht) oder Etage wechseln
export function setView() {
  const f = activeFloor();
  if (is2d()) {
    orbit2d.target.set(orbit3d.target.x, f.elevation, orbit3d.target.z);
    ortho.position.set(orbit3d.target.x, f.elevation + 100, orbit3d.target.z + 1e-4);
  }
  if (is2d()) fpv.unlock();
  orbit3d.enabled = !is2d() && !nav;
  orbit2d.enabled = is2d();
  gizmo.camera = cam();
  gizmo.showY = !is2d(); // in der Draufsicht nur x und z
  draft = null;
  rebuild();
}

// ---------- Zeichnen ----------
function line(pts, {color, width, opacity = 1, dashed = false, depthTest = true, order = 0}) {
  const g = new LineGeometry();
  g.setPositions(pts.flat());
  const m = new LineMaterial({color: new THREE.Color(color), linewidth: width, transparent: opacity < 1, opacity, dashed,
    dashSize: 0.3, gapSize: 0.2, depthTest, worldUnits: false});
  m.resolution.set(W, H);
  lineMats.add(m);
  const l = new Line2(g, m);
  if (dashed) l.computeLineDistances();
  l.renderOrder = order;
  return l;
}
function label(text, cls, y = 0) {
  const div = document.createElement('div');
  div.className = 'lbl ' + cls;
  div.textContent = text;
  const o = new CSS2DObject(div);
  o.position.y = y;
  return o;
}
const dotTex = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.beginPath(); g.arc(32, 32, 26, 0, 7); g.fillStyle = '#ffffff'; g.fill();
  g.lineWidth = 10; g.strokeStyle = COL.sel; g.stroke();
  return new THREE.CanvasTexture(c);
})();
function crossTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.lineCap = 'round';
  for (const [w, col] of [[9, '#ffffff'], [4, COL.ink]]) {
    g.lineWidth = w; g.strokeStyle = col;
    g.beginPath(); g.moveTo(32, 6); g.lineTo(32, 58); g.moveTo(6, 32); g.lineTo(58, 32); g.stroke();
  }
  return new THREE.CanvasTexture(c);
}
// Sprite mit fester Bildschirmgröße in Pixeln (wird in frame() nachgeführt)
const pxSprites = new Set();
function sprite(p, px, color = '#ffffff') {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({map: dotTex, color, depthTest: false}));
  s.userData.px = px;
  s.position.fromArray(p);
  s.renderOrder = 30;
  pxSprites.add(s);
  return s;
}
function sizeSprites() {
  for (const s of pxSprites) {
    if (!s.parent) { pxSprites.delete(s); continue; }
    const perPx = is2d() ? (ortho.top - ortho.bottom) / ortho.zoom / H
      : 2 * Math.tan(THREE.MathUtils.degToRad(persp.fov / 2)) * persp.position.distanceTo(s.position) / H;
    s.scale.setScalar(s.userData.px * perPx);
  }
}
function halo(id) {
  if (id === S.selId) return COL.sel;
  if (id === hoverId) return COL.hover;
  return COL[S.diff.get(id)] ?? null;
}

function clear(g) {
  for (const m of [...g.children]) {
    m.traverse(o => {
      o.geometry?.dispose();
      if (o.material) { lineMats.delete(o.material); o.material.dispose(); }
      if (o.isCSS2DObject) o.element.remove();
    });
    g.remove(m);
  }
}

function updateVisibility() {
  for (const f of FLOORS) {
    const {group, model, plan, marks} = floorsGfx.get(f.id);
    group.visible = floorVisible(f.id);
    marks.visible = is2d() && S.labels;
    // Draufsicht zeigt das Grundrissbild statt der 3D-Geometrie; ohne Bild bleibt das Modell als Ersatz sichtbar.
    model.visible = !is2d() || !plan;
    if (plan) plan.visible = is2d();
  }
  const drawing = S.tool !== 'select' && !S.viewing;
  workGrid.visible = drawing && !is2d();
  workGrid.position.y = activeFloor().elevation + S.workHeight;
}

// ponytail: rebuilds the whole layer on every change; diff per object if large buildings get laggy
export function rebuild() {
  if (!layer) return;
  updateVisibility();
  clear(layer);
  devMeshes = [];
  portMeshes = [];
  handleSprites = [];
  polylines = [];
  const objs = S.objects;

  for (const [id, o] of objs) {
    if (o.kind === 'tray') drawTray(id, o);
    if (o.kind === 'cable') drawCable(id, o, objs);
    if (o.kind === 'device') drawDevice(id, o, objs);
  }
  for (const [id, o] of S.removed) {
    if (o.kind === 'device') drawDevice(id, o, objs, true);
    if (o.kind === 'tray' && polyVisible(o.points)) layer.add(line(o.points, {color: COL.removed, width: 3, dashed: true}));
    if (o.kind === 'cable') {
      const pts = cablePoints(o, new Map([...S.removed, ...objs]));
      if (pts && polyVisible(pts)) layer.add(line(pts, {color: COL.removed, width: 2, dashed: true}));
    }
  }
  drawHandles();
  drawDraft();
  attachGizmo();
}

// ---------- Verschiebe-Kreuz ----------
// Ziel: ausgewähltes Gerät (nicht im Rack) oder ausgewählter Punkt einer Trasse / eines Kabels
function gizmoTarget() {
  const o = S.objects.get(S.selId);
  if (!o || S.viewing || S.tool !== 'select' || S.placing) return null;
  if (o.kind === 'device' && !(o.rack && S.objects.get(o.rack)) && floorVisible(o.floor)) return {pos: o.pos};
  const i = S.selPoint?.id === S.selId ? S.selPoint.i : -1;
  if (o.kind === 'tray' && o.points[i]) return {pos: o.points[i], i};
  if (o.kind === 'cable' && o.via[i]?.p) return {pos: o.via[i].p, i};
  return null;
}
let gizmoDrag = null;
function attachGizmo() {
  if (gizmoDrag) return;
  const t = gizmoTarget();
  if (!t) return gizmo.detach();
  proxy.position.fromArray(t.pos);
  gizmo.attach(proxy);
}
function gizmoStart() {
  const t = gizmoTarget();
  gizmoDrag = t && {id: S.selId, i: t.i, orig: S.objects.get(S.selId)};
}
function gizmoMove() {
  if (!gizmoDrag) return;
  const p = r3(proxy.position.toArray()), o = gizmoDrag.orig;
  if (o.kind === 'device') {
    const pos = gizmoDrag.last = respectWalls(o, p, gizmoDrag.last ?? o.pos);
    S.objects.set(gizmoDrag.id, {...o, pos, floor: floorAt(pos[1] - 0.05).id});
  }
  if (o.kind === 'tray') S.objects.set(gizmoDrag.id, {...o, points: o.points.map((q, k) => k === gizmoDrag.i ? p : q)});
  if (o.kind === 'cable') S.objects.set(gizmoDrag.id, {...o, via: o.via.map((w, k) => k === gizmoDrag.i ? {p} : w)});
  emit('cursor', p);
  rebuild();
}
function gizmoEnd() {
  const g = gizmoDrag;
  gizmoDrag = null;
  if (!g) return;
  const cur = S.objects.get(g.id), keys = {device: ['pos', 'floor'], tray: ['points'], cable: ['via']}[g.orig.kind];
  if (JSON.stringify(keys.map(k => cur[k])) === JSON.stringify(keys.map(k => g.orig[k]))) return;
  act([{op: 'update', id: g.id, old: Object.fromEntries(keys.map(k => [k, g.orig[k]])), new: Object.fromEntries(keys.map(k => [k, cur[k]]))}]);
}

function drawDevice(id, d, objs, ghost = false) {
  const p = pose(d, objs), c = catOf(d), inRack = !!(d.rack && objs.get(d.rack));
  if (!floorVisible(p.floor)) return;
  if (is2d() && inRack) return; // in der Draufsicht steht das Rack für seinen Inhalt
  const root = new THREE.Group();
  root.position.fromArray(p.pos);
  root.userData.id = id;
  const ring = ghost ? COL.removed : halo(id);
  let mesh;
  if (!is2d()) {
    const rack = !!c.units;
    mesh = new THREE.Mesh(SHAPES[c.shape ?? 'box']().scale(...p.size), new THREE.MeshStandardMaterial({
      color: ghost ? COL.removed : c.color, transparent: ghost || rack, opacity: ghost ? 0.25 : rack ? 0.35 : 1,
      depthWrite: !(ghost || rack), emissive: ring ?? '#000000', emissiveIntensity: ring ? 0.55 : 0}));
    mesh.quaternion.setFromUnitVectors(UPV, new THREE.Vector3().fromArray(p.up))
      .multiply(new THREE.Quaternion().setFromAxisAngle(UPV, THREE.MathUtils.degToRad(p.rot)));
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 30),
      new THREE.LineBasicMaterial({color: ring ?? (rack ? '#1b2a3a' : '#ffffff'), transparent: true, opacity: ring ? 1 : 0.5})));
    if (!ghost) addPorts(mesh, c, p.size, id);
  } else if (c.units) {
    mesh = new THREE.Mesh(new THREE.PlaneGeometry(c.size[0], c.size[2]),
      new THREE.MeshBasicMaterial({color: ghost ? '#ffffff' : c.color, depthTest: false}));
    mesh.rotation.set(-Math.PI / 2, 0, THREE.MathUtils.degToRad(p.rot));
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry),
      new THREE.LineBasicMaterial({color: ring ?? '#ffffff', depthTest: false}));
    edge.renderOrder = 11;
    mesh.add(edge);
  } else {
    mesh = new THREE.Mesh(new THREE.CircleGeometry(0.28, 32),
      new THREE.MeshBasicMaterial({color: ghost ? '#ffffff' : c.color, depthTest: false}));
    mesh.rotation.x = -Math.PI / 2;
    const r = new THREE.Mesh(new THREE.RingGeometry(0.28, ring ? 0.4 : 0.33, 32),
      new THREE.MeshBasicMaterial({color: ring ?? '#ffffff', depthTest: false}));
    r.renderOrder = 10;
    mesh.add(r);
  }
  mesh.renderOrder = is2d() ? 11 : 0;
  mesh.userData.id = id;
  root.add(mesh);
  if (!ghost) devMeshes.push(mesh);
  if (S.labels && (!inRack || id === S.selId))
    root.add(label(d.name, (id === S.selId ? 'sel ' : '') + (ghost ? 'ghost' : ''), is2d() ? 0 : p.size[1] / 2 + 0.05));
  layer.add(root);
}

// ---------- Einfache Gerätemodelle ----------
// Einheitsformen (1 × 1 × 1, Mitte = 0), beim Zeichnen auf die Gerätegröße skaliert. Lokal +y = von der Montagefläche weg.
const ZV = new THREE.Vector3(0, 0, 1);
const SHAPES = {
  box: () => new THREE.BoxGeometry(1, 1, 1),
  disc: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 32),
  dome: () => new THREE.SphereGeometry(1, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2).scale(0.5, 1, 0.5).translate(0, -0.5, 0),
  bullet: () => new THREE.CylinderGeometry(0.42, 0.5, 1, 24),
};
// Buchsen als dunkle Vertiefungen auf der Gehäusefläche, SFP heller und breiter
function addPorts(mesh, c, size, id) {
  const all = [...portLayout(c, size)].map(([name, x]) => ({...x, name}));
  for (const sfp of [false, true]) {
    const list = all.filter(x => x.sfp === sfp);
    if (!list.length) continue;
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({color: sfp ? '#8d99a6' : '#14181d'}), list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = sfp ? new THREE.Vector3(0.0135, 0.0095, 0.002) : new THREE.Vector3(PORT.w, PORT.h, 0.002);
    list.forEach((x, i) => im.setMatrixAt(i, m.compose(new THREE.Vector3(...x.p), q.setFromUnitVectors(ZV, new THREE.Vector3(...x.n)), sc)));
    im.userData = {dev: id, names: list.map(x => x.name)};
    mesh.add(im);
    portMeshes.push(im);
  }
}
// Stecker am Kabelende: RJ45 klar mit Knickschutz in Kabelfarbe, LWL blau
function plug({pos, n}, color, fiber) {
  const g = new THREE.Group();
  g.position.fromArray(pos);
  g.quaternion.setFromUnitVectors(ZV, new THREE.Vector3(...n));
  const head = new THREE.Mesh(new THREE.BoxGeometry(PORT.w * 0.95, PORT.h * 0.9, 0.016),
    new THREE.MeshStandardMaterial({color: fiber ? '#3f8fd6' : '#e8eef2', roughness: 0.25, transparent: !fiber, opacity: 0.85}));
  head.position.z = 0.002; // 6 mm in der Buchse
  const boot = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.011, 0.02), new THREE.MeshStandardMaterial({color}));
  boot.position.z = 0.02;
  g.add(head, boot);
  return g;
}

function drawTray(id, t) {
  if (!polyVisible(t.points)) return;
  const ty = TRAYS[t.type] ?? TRAYS.rinne, ring = halo(id);
  if (is2d()) {
    if (ring) layer.add(line(t.points, {color: ring, width: 14, opacity: 0.6, depthTest: false, order: 2}));
    layer.add(line(t.points, {color: ty.color, width: 8, opacity: 0.9, depthTest: false, order: 3}));
  } else {
    const mat = new THREE.MeshStandardMaterial({color: ty.color, transparent: true, opacity: 0.8, depthWrite: false,
      emissive: ring ?? '#000000', emissiveIntensity: ring ? 0.6 : 0});
    for (let i = 1; i < t.points.length; i++) {
      const a = new THREE.Vector3(...t.points[i - 1]), b = new THREE.Vector3(...t.points[i]), l = a.distanceTo(b);
      if (!l) continue;
      const seg = new THREE.Mesh(new THREE.BoxGeometry(ty.w, ty.h, l), i === 1 ? mat : mat.clone());
      seg.position.copy(a).lerp(b, 0.5);
      seg.lookAt(b);
      layer.add(seg);
    }
    if (ring) layer.add(line(t.points, {color: ring, width: 3, order: 2}));
  }
  polylines.push({kind: 'tray', id, pts: t.points});
}

function drawCable(id, c, objs) {
  const pts = cablePoints(c, objs);
  if (!pts || !polyVisible(pts)) return;
  const shown = roundPath(pts), ring = id === S.selId ? COL.sel : id === hoverId ? COL.hover : null; // kein Status-Schein, sonst ist die Kabelfarbe weg
  if (ring) layer.add(line(shown, {color: ring, width: 8, opacity: 0.55, depthTest: !is2d(), order: 4}));
  layer.add(line(shown, {color: cableColor(c), width: id === S.selId ? 3.5 : 2.5, depthTest: !is2d(), order: 5}));
  if (!is2d()) for (const end of [c.a, c.b]) {
    const e = portEnd(objs, end);
    if (e.n && floorVisible(pose(objs.get(end.dev), objs).floor)) layer.add(plug(e, cableColor(c), c.type === 'fiber'));
  }
  if (c.name && (S.labels || id === S.selId)) {
    let half = polyLen(pts) / 2, k = 1; // Beschriftung auf halber Länge
    while (k < pts.length - 1 && dist(pts[k - 1], pts[k]) < half) half -= dist(pts[k - 1], pts[k++]);
    const l = label(c.name, 'cable' + (id === S.selId ? ' sel' : ''));
    l.position.fromArray(lerp(pts[k - 1], pts[k], Math.min(1, half / (dist(pts[k - 1], pts[k]) || 1))));
    layer.add(l);
  }
  polylines.push({kind: 'cable', id, pts});
}

function drawHandles() {
  const o = S.objects.get(S.selId);
  if (!o || S.viewing || S.tool !== 'select') return;
  const pts = o.kind === 'tray' ? o.points : o.kind === 'cable' ? o.via.map(w => viaPos(w, S.objects)) : [];
  pts.forEach((p, i) => {
    if (!p) return;
    const bound = o.kind === 'cable' && o.via[i].tray;
    const s = sprite(p, bound ? 16 : 13, bound ? '#ffd9c2' : '#ffffff');
    Object.assign(s.userData, {handle: true, kind: o.kind, id: S.selId, i});
    layer.add(s);
    handleSprites.push(s);
  });
}

// Vorschau beim Zeichnen von Trassen und Kabeln
function drawDraft() {
  if (!draftLayer) return;
  clear(draftLayer);
  if (!draft || !cursor) return;
  const start = draft.kind === 'tray' ? draft.points.at(-1)
    : draft.via.length ? viaPos(draft.via.at(-1), S.objects) : draft.a && portEnd(S.objects, draft.a).pos;
  if (draft.kind === 'tray' && draft.points.length > 1)
    draftLayer.add(line(draft.points, {color: TRAYS[S.trayType].color, width: 8, depthTest: false, order: 20}));
  if (draft.kind === 'cable' && draft.a) {
    const pts = cablePoints({a: draft.a, b: draft.a, via: draft.via}, S.objects).slice(0, -1); // folgt den Trassen
    if (pts.length > 1) draftLayer.add(line(pts, {color: CABLES[S.cableType].color, width: 3, depthTest: false, order: 20}));
  }
  if (start) draftLayer.add(line([start, cursor.p], {color: COL.sel, width: 2, dashed: true, depthTest: false, order: 21}));
  if (start && draft.axis) { // gesperrte Achse durch den letzten Punkt
    const [dv, color] = AXES[draft.axis], q = new THREE.Vector3(...start);
    draftLayer.add(line([q.clone().addScaledVector(dv, -500).toArray(), q.clone().addScaledVector(dv, 500).toArray()],
      {color, width: 1.5, depthTest: false, order: 19}));
  }
  if (start) {
    const l = label(`${dist(start, cursor.p).toFixed(2)} m`, 'measure');
    l.position.fromArray(cursor.p);
    draftLayer.add(l);
  }
  if (cursor.snap) draftLayer.add(sprite(cursor.p, 16, '#ffd9c2'));
}

// ---------- Treffer ----------
function setRay(e) {
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), cam());
}
const ray = new THREE.Raycaster();
const local = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
function toScreen(p) {
  const v = new THREE.Vector3(...p).project(cam());
  return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H, v.z];
}
// Nächstgelegene Polylinie in Bildschirm-Pixeln
function nearestLine(m, kinds, exclude) {
  let best = null;
  for (const pl of polylines) {
    if (!kinds.includes(pl.kind) || pl.id === exclude) continue;
    const sp = pl.pts.map(toScreen);
    for (let i = 1; i < sp.length; i++) {
      const a = sp[i - 1], b = sp[i];
      if (a[2] > 1 || b[2] > 1) continue;
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      const u = l2 ? Math.max(0, Math.min(1, ((m[0] - a[0]) * dx + (m[1] - a[1]) * dy) / l2)) : 0;
      const d = Math.hypot(m[0] - a[0] - u * dx, m[1] - a[1] - u * dy);
      if (d < SNAP_PX && (!best || d < best.d)) best = {...pl, d, seg: i, p: lerp(pl.pts[i - 1], pl.pts[i], u)};
    }
  }
  return best;
}
function pick(e) {
  setRay(e);
  const h = ray.intersectObjects(handleSprites, false)[0];
  if (h) return h.object.userData;
  const d = ray.intersectObjects(devMeshes, false)[0];
  if (d) return {kind: 'device', id: d.object.userData.id};
  const l = nearestLine(local(e), ['cable', 'tray']);
  return l ? {kind: l.kind, id: l.id, line: l} : null;
}
// Punkt auf der Arbeitsebene (Arbeitshöhe der aktiven Etage); lock = senkrecht über/unter diesem Punkt
function workPoint(e, lock) {
  const y = activeFloor().elevation + S.workHeight;
  if (lock) return r3([lock[0], y, lock[2]]);
  setRay(e);
  const p = ray.ray.intersectPlane(new THREE.Plane(UPV, -y), new THREE.Vector3());
  return p && r3(p.toArray());
}
// Trassenpunkt unter dem Mauszeiger: {tray, t, p}
function traySnap(e, exclude) {
  const l = nearestLine(local(e), ['tray'], exclude);
  if (!l) return null;
  const pr = trayProject(S.objects.get(l.id).points, l.p);
  return {tray: l.id, t: Math.round(pr.t * 1000) / 1000, p: r3(pr.point)};
}
// Vorhandener Trassen-Eckpunkt in Fangnähe
function vertexSnap(e, excludeId) {
  const m = local(e);
  for (const [id, o] of S.objects) {
    if (o.kind !== 'tray' || id === excludeId || !polyVisible(o.points)) continue;
    for (const p of o.points) {
      const s = toScreen(p);
      if (s[2] <= 1 && Math.hypot(s[0] - m[0], s[1] - m[1]) < SNAP_PX) return p;
    }
  }
  return null;
}

// Position für ein Gerät unter dem Mauszeiger. d = vorhandenes Gerät beim Verschieben.
function placement(e, c, d, selfId) {
  setRay(e);
  // Auf ein Rack gezogen: dort einbauen
  if (c.ru) {
    const hit = ray.intersectObjects(devMeshes.filter(m => m.userData.id !== selfId), false)[0];
    const r = hit && S.objects.get(hit.object.userData.id);
    if (r && catOf(r).units) {
      const u = rackFreeU(S.objects, hit.object.userData.id, c.ru);
      if (u) return {rack: hit.object.userData.id, u, floor: r.floor};
    }
  }
  const f = activeFloor();
  if (is2d()) {
    const p = ray.ray.intersectPlane(new THREE.Plane(UPV, -f.elevation), new THREE.Vector3());
    if (!p) return null;
    let y = f.elevation + c.height + (c.mount === 'floor' ? c.size[1] / 2 : c.mount === 'ceiling' ? -c.size[1] / 2 : 0);
    if (d && !d.rack) y = f.elevation + (d.pos[1] - floorById(d.floor).elevation);
    const up = d && !d.rack ? d.up : [0, c.mount === 'ceiling' && !c.units ? -1 : 1, 0];
    return {pos: r3([p.x, y, p.z]), up, floor: f.id, rack: null, u: null};
  }
  const hit = ray.intersectObjects(surfaces(), true)[0];
  if (!hit) return null;
  const n = hitNormal(hit);
  const floor = floorAt(hit.point.y + n.y * 0.05).id;
  if (c.units) { // Racks stehen immer aufrecht und zeigen mit der Front von der Wand weg
    const wall = Math.abs(n.y) < 0.5, p = hit.point.clone();
    if (wall) p.addScaledVector(n, c.size[2] / 2); else p.y += c.size[1] / 2;
    const rot = wall ? Math.round(THREE.MathUtils.radToDeg(Math.atan2(n.x, n.z))) : (d?.rot ?? 0);
    return {pos: r3(p.toArray()), up: [0, 1, 0], rot, floor, rack: null, u: null};
  }
  const p = hit.point.clone().addScaledVector(n, c.size[1] / 2);
  return {pos: r3(p.toArray()), up: r3(n.toArray()), floor, rack: null, u: null};
}
// Flächennormale in Weltkoordinaten, zur Kamera hin (Blender-Modelle sind doppelseitig)
function hitNormal(hit) {
  const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  return n.dot(ray.ray.direction) > 0 ? n.negate() : n;
}
// Freier Kabelpunkt: auf der Wand hinter dem Zeiger, sonst auf der Arbeitsebene. Shift = senkrecht über dem letzten Punkt.
function cablePoint(e, lock) {
  if (lock || is2d()) return workPoint(e, lock);
  setRay(e);
  const hit = ray.intersectObjects(surfaces(), true)[0];
  const n = hit && hitNormal(hit);
  if (n && Math.abs(n.y) < 0.5) return r3(hit.point.addScaledVector(n, 0.02).toArray());
  return workPoint(e);
}
// Platzierhilfe: Gerätebox aus Wänden, Boden und Decke schieben; prev = letzte Position, damit nichts durch Wände tunnelt
// ponytail: 7 Raycasts gegen das ganze Gebäude-Modell je Bewegung; bei Ruckeln three-mesh-bvh nehmen
const wallRay = new THREE.Raycaster(), AXV = [new THREE.Vector3(1, 0, 0), UPV, new THREE.Vector3(0, 0, 1)];
function respectWalls(o, pos, prev) {
  if (!S.wallGuard || is2d()) return pos;
  const surf = surfaces(), p = new THREE.Vector3(...pos), size = catOf(o).size;
  const cast = (from, dir, far) => { wallRay.set(from, dir); wallRay.far = far; return wallRay.intersectObjects(surf, true)[0]; };
  if (prev) {
    const a = new THREE.Vector3(...prev), d = p.clone().sub(a), l = d.length(), h = l > 1e-4 && cast(a, d.normalize(), l);
    if (h) p.copy(a).addScaledVector(d, Math.max(0, h.distance - 0.01));
  }
  const q = new THREE.Quaternion().setFromUnitVectors(UPV, new THREE.Vector3(...(o.up ?? [0, 1, 0])))
    .multiply(new THREE.Quaternion().setFromAxisAngle(UPV, THREE.MathUtils.degToRad(o.rot ?? 0)));
  AXV.forEach((ax, i) => {
    const half = size[i] / 2;
    for (const s of [1, -1]) {
      const d = ax.clone().applyQuaternion(q).multiplyScalar(s), h = cast(p, d, half);
      if (h) p.addScaledVector(d, h.distance - half);
    }
  });
  return r3(p.toArray());
}
function surfaces() {
  const out = [];
  for (const f of FLOORS) {
    if (!floorVisible(f.id)) continue;
    const {model, plan} = floorsGfx.get(f.id);
    if (model.visible) out.push(model);
    if (plan?.visible) out.push(plan);
  }
  return out;
}

// ---------- Eingabe ----------
const select = id => { S.selId = id; emit(); };
const nextName = (prefix, kind) => {
  const used = new Set([...S.objects.values()].filter(o => o.kind === kind).map(o => o.name));
  let i = 1;
  while (used.has(`${prefix}-${String(i).padStart(kind === 'cable' ? 3 : 1, '0')}`)) i++;
  return `${prefix}-${String(i).padStart(kind === 'cable' ? 3 : 1, '0')}`;
};
export const deviceName = c => nextName(c.short, 'device');

function onDown(e) {
  if (nav) return;
  if (grab) { e.stopImmediatePropagation(); return grabEnd(e.button === 0); } // Linksklick übernimmt, sonst Abbruch
  if (e.button !== 0 || gizmo.axis) return; // Pfeil des Verschiebe-Kreuzes unter dem Zeiger
  down = {x: e.clientX, y: e.clientY};
  if (S.viewing || S.tool !== 'select' || S.placing) return;
  const h = pick(e);
  if (!h || (h.kind !== 'device' && !h.handle)) return;
  if (!h.handle) S.selId = h.id;
  else S.selPoint = {id: h.id, i: h.i};
  controls().enabled = false;
  canvas.setPointerCapture(e.pointerId);
  const o = S.objects.get(h.id);
  drag = {...h, orig: o, shift: e.shiftKey};
  if (h.handle) {
    const p0 = o.kind === 'tray' ? o.points[h.i] : viaPos(o.via[h.i], S.objects);
    const nrm = e.shiftKey ? cam().getWorldDirection(new THREE.Vector3()).setY(0).normalize() : UPV.clone();
    drag.p0 = p0;
    drag.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(nrm, new THREE.Vector3(...p0));
  }
  emit();
}

let hoverQueued = false;
function onMove(e) {
  if (nav) return;
  lastE = {clientX: e.clientX, clientY: e.clientY};
  if (grab) return grabMove(e);
  if (drag) return dragMove(e);
  if (S.tool !== 'select' || S.placing) {
    // Vorschau beim Zeichnen
    if (draft || S.tool !== 'select') {
      let p = null, snap = false;
      const last = draftLast();
      if (S.tool === 'cable') {
        const ph = portAt(e), h = ph ? null : pick(e);
        if (ph) { p = portEnd(S.objects, ph).pos; snap = true; }
        else if (h?.kind === 'device') { p = pose(S.objects.get(h.id), S.objects).pos; snap = true; }
        else if (!draft?.axis) { const t = traySnap(e); if (t) { p = t.p; snap = true; } }
      }
      if (S.tool === 'tray' && !draft?.axis) { p = vertexSnap(e); snap = !!p; }
      if (!p && draft?.axis && last) p = axisPoint(e, last, draft.axis);
      p ??= (S.tool === 'cable' ? cablePoint : workPoint)(e, e.shiftKey && last);
      cursor = p && {p, snap};
      drawDraft();
      if (p) emit('cursor', p);
    }
    return;
  }
  if (hoverQueued) return;
  hoverQueued = true;
  requestAnimationFrame(() => {
    hoverQueued = false;
    const id = pick(e)?.id ?? null;
    canvas.style.cursor = id ? 'pointer' : '';
    if (id !== hoverId) { hoverId = id; rebuild(); }
  });
  const p = workPoint(e);
  if (p) emit('cursor', p);
}

function dragMove(e) {
  const o = drag.orig;
  if (!drag.handle) {
    const pl = placement(e, catOf(o), o, drag.id);
    if (!pl) return;
    if (!pl.rack) pl.pos = respectWalls({...o, ...pl}, pl.pos);
    S.objects.set(drag.id, {...S.objects.get(drag.id), ...pl}); // Vorschau; Operation beim Loslassen
  } else {
    setRay(e);
    const hit = ray.ray.intersectPlane(drag.plane, new THREE.Vector3());
    if (!hit) return;
    const p = r3(drag.shift ? [drag.p0[0], hit.y, drag.p0[2]] : [hit.x, drag.p0[1], hit.z]);
    if (o.kind === 'tray') {
      const points = [...o.points];
      points[drag.i] = (!drag.shift && vertexSnap(e, drag.id)) || p;
      S.objects.set(drag.id, {...o, points});
    } else {
      const via = [...o.via];
      via[drag.i] = (!drag.shift && traySnap(e)) || {p};
      if (via[drag.i].tray) delete via[drag.i].p;
      S.objects.set(drag.id, {...o, via});
    }
  }
  drag.moved = true;
  rebuild();
}

function onUp(e) {
  controls().enabled = true;
  if (drag) {
    const cur = S.objects.get(drag.id), keys = drag.handle ? [drag.kind === 'tray' ? 'points' : 'via'] : ['pos', 'up', 'rot', 'floor', 'rack', 'u'];
    if (drag.moved) act([{op: 'update', id: drag.id,
      old: Object.fromEntries(keys.map(k => [k, drag.orig[k] ?? null])), new: Object.fromEntries(keys.map(k => [k, cur[k] ?? null]))}]);
    drag = null;
    return;
  }
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) { down = null; return; }
  down = null;
  click(e);
}

function click(e) {
  if (S.viewing) return select(pick(e)?.id ?? null);
  if (S.placing) return place(e);
  if (S.tool === 'tray') return trayClick(e);
  if (S.tool === 'cable') return cableClick(e);
  select(pick(e)?.id ?? null);
}

function place(e) {
  const c = catOf({model: S.placing}), pl = placement(e, c);
  if (!pl) return toast('Hier kann nichts platziert werden. Klicke auf Boden oder Wand.');
  const id = crypto.randomUUID();
  const obj = {kind: 'device', model: S.placing, name: deviceName(c), rot: 0, ...pl};
  if (pl.rack) { obj.pos = [0, 0, 0]; obj.up = [0, 1, 0]; } else obj.pos = respectWalls(obj, obj.pos);
  S.selId = id;
  if (!e.shiftKey) S.placing = null; // Shift-Klick setzt weitere
  act([{op: 'create', id, obj}]);
  if (pl.rack) toast(`${obj.name} in ${S.objects.get(pl.rack).name} eingebaut (HE ${pl.u})`);
}

function trayClick(e) {
  draft ??= {kind: 'tray', points: []};
  const last = draft.points.at(-1), p = draft.axis && last ? axisPoint(e, last, draft.axis) : vertexSnap(e) ?? workPoint(e, e.shiftKey && last);
  if (!p || (last && dist(last, p) < 0.01)) return;
  draft.points.push(p);
  draft.axis = null;
  drawDraft();
  emit('draft');
}
export function finishDraft() {
  if (draft?.kind === 'tray' && draft.points.length > 1) {
    const id = crypto.randomUUID();
    S.selId = id;
    act([{op: 'create', id, obj: {kind: 'tray', name: nextName('T', 'tray'), type: S.trayType, points: draft.points}}]);
    toast('Trasse angelegt');
  }
  if (draft?.kind === 'cable' && draft.a && draft.via.length) return finishCable({p: r3(viaPos(draft.via.at(-1), S.objects))}, draft.via.slice(0, -1));
  draft = null;
  drawDraft();
  emit('draft');
}
export function cancelDraft() {
  if (!draft) return false;
  draft = null;
  drawDraft();
  emit('draft');
  return true;
}
export function undoDraftPoint() {
  if (!draft) return false;
  if (draft.kind === 'tray') draft.points.pop(); else if (draft.via.length) draft.via.pop(); else draft = null;
  drawDraft();
  emit('draft');
  return true;
}
export const draftInfo = () => draft && {kind: draft.kind, n: draft.kind === 'tray' ? draft.points.length : draft.via.length, started: draft.kind === 'tray' || !!draft.a};

// Anschluss wählen, an dem das Kabel steckt. Ein Rack meint die eingebauten Geräte.
// Nur ein möglicher Port: direkt; sonst Frontansicht zum Stecken (app.js zeigt sie).
async function endpoint(id, exclude) {
  const o = S.objects.get(id);
  const devs = (catOf(o).units ? rackDevices(S.objects, id).sort(([, a], [, b]) => b.u - a.u).map(([did]) => did) : [id])
    .filter(did => did !== exclude && freePorts(S.objects, did).length);
  if (!devs.length) {
    toast(catOf(o).units ? `In ${o.name} ist kein Gerät mit freiem Anschluss eingebaut.` : `${o.name} hat keinen freien Anschluss.`);
    return null;
  }
  if (devs.length === 1 && portsOf(catOf(S.objects.get(devs[0]))).length === 1)
    return {dev: devs[0], port: freePorts(S.objects, devs[0])[0]};
  return new Promise(resolve => emit('pickPort', {devs, resolve,
    title: draft?.a ? 'Kabel einstecken: Zielport wählen' : 'Kabel einstecken: Startport wählen'}));
}
export function startCable(dev, port) {
  draft = {kind: 'cable', a: {dev, port}, via: []};
  drawDraft();
  emit('draft');
}
// Kabel anlegen. b = {dev, port} oder offenes Ende {p}. Ohne eigene Wegpunkte zwischen zwei Geräten: automatisch über Trassen.
function finishCable(b, via = draft.via) {
  const A = S.objects.get(draft.a.dev), routed = !b.p && !via.length;
  if (routed) via = autoRoute(S.objects, portEnd(S.objects, draft.a).pos, portEnd(S.objects, b).pos);
  const id = crypto.randomUUID(), ra = A.rack, sameRack = ra && ra === S.objects.get(b.dev)?.rack;
  S.selId = id;
  act([{op: 'create', id, obj: {kind: 'cable', name: cableName(), type: sameRack ? 'patch' : S.cableType, a: draft.a, b, via}}]);
  toast(b.p ? `Kabel ab ${A.name} Port ${draft.a.port} verlegt, Ende offen`
    : `Kabel ${A.name} Port ${draft.a.port} → ${S.objects.get(b.dev).name} Port ${b.port} verlegt${routed && via.length ? ', automatisch über Trassen' : ''}`);
  draft = null;
  drawDraft();
  emit('draft');
}
export const cableName = () => nextName('K', 'cable');
// Buchse am 3D-Modell unter dem Zeiger: {dev, port}
function portAt(e) {
  if (!portMeshes.length) return null;
  setRay(e);
  const h = ray.intersectObjects(portMeshes, false)[0];
  return h ? {dev: h.object.userData.dev, port: h.object.userData.names[h.instanceId]} : null;
}
function draftLast() {
  if (!draft) return null;
  if (draft.kind === 'tray') return draft.points.at(-1) ?? null;
  return draft.via.length ? viaPos(draft.via.at(-1), S.objects) : draft.a ? portEnd(S.objects, draft.a).pos : null;
}
// Punkt auf der gesperrten Achse durch last, dem Zeiger am nächsten
function axisPoint(e, last, axis) {
  setRay(e);
  const d = AXES[axis][0], p0 = new THREE.Vector3(...last), q = new THREE.Vector3();
  ray.ray.distanceSqToSegment(p0.clone().addScaledVector(d, -1e3), p0.clone().addScaledVector(d, 1e3), null, q);
  return r3(q.toArray());
}
async function cableClick(e) {
  const ph = portAt(e), h = ph ? null : pick(e);
  if (ph || h?.kind === 'device') {
    if (ph && !freePorts(S.objects, ph.dev).includes(ph.port)) return toast(`Port ${ph.port} an ${S.objects.get(ph.dev).name} ist schon belegt.`);
    const ep = ph ?? await endpoint(h.id, draft?.a?.dev);
    if (!ep) return;
    if (!draft?.a) return startCable(ep.dev, ep.port);
    if (ep.dev === draft.a.dev) return;
    return finishCable(ep);
  }
  if (!draft?.a) return toast('Klicke zuerst auf das Gerät oder die Buchse, an der das Kabel beginnt.');
  const last = draftLast();
  const t = !draft.axis && traySnap(e);
  if (t) draft.via.push({tray: t.tray, t: t.t});
  else {
    const p = draft.axis ? axisPoint(e, last, draft.axis) : cablePoint(e, e.shiftKey && last);
    if (p) draft.via.push({p});
  }
  draft.axis = null;
  drawDraft();
  emit('draft');
}

function onDbl(e) {
  if (nav) return;
  if (S.viewing) return;
  if (S.tool === 'tray') return finishDraft();
  if (S.tool !== 'select' || S.placing) return;
  const h = pick(e);
  const o = h && S.objects.get(h.id);
  if (!o) { // Doppelklick auf Wand oder Boden: Drehpunkt dorthin
    const hit = !is2d() && ray.intersectObjects(surfaces(), true)[0];
    if (hit) focusAnim = {t: hit.point};
    return;
  }
  if (h.handle) { // Punkt entfernen
    if (o.kind === 'tray') {
      if (o.points.length <= 2) return toast('Eine Trasse braucht mindestens zwei Punkte.');
      act([{op: 'update', id: h.id, old: {points: o.points}, new: {points: o.points.filter((_, i) => i !== h.i)}}]);
    } else act([{op: 'update', id: h.id, old: {via: o.via}, new: {via: o.via.filter((_, i) => i !== h.i)}}]);
    return;
  }
  if (h.kind === 'device') return focus(h.id);
  if (h.id !== S.selId) return;
  // Punkt einfügen, wo doppelt geklickt wurde
  if (o.kind === 'tray') {
    const points = [...o.points];
    points.splice(h.line.seg, 0, r3(h.line.p));
    act([{op: 'update', id: h.id, old: {points: o.points}, new: {points}}]);
  } else {
    // Steuerpunkte: Gerät A, via..., Gerät B. Gesucht ist der Abschnitt, in dem der Klickpunkt liegt.
    const ctrl = [portEnd(S.objects, o.a).pos, ...o.via.map(w => viaPos(w, S.objects)), portEnd(S.objects, o.b).pos];
    let best = 0, bd = Infinity;
    for (let i = 1; i < ctrl.length; i++) {
      if (o.via[i - 2]?.tray && o.via[i - 1]?.tray === o.via[i - 2]?.tray) continue; // Abschnitt läuft in der Trasse
      const pr = trayProject([ctrl[i - 1], ctrl[i]], h.line.p);
      if (pr.d < bd) { bd = pr.d; best = i; }
    }
    if (!best) return;
    const via = [...o.via];
    via.splice(best - 1, 0, {p: r3(h.line.p)});
    act([{op: 'update', id: h.id, old: {via: o.via}, new: {via}}]);
  }
}

// Kamera auf ein Objekt ausrichten
export function focus(id) {
  const o = S.objects.get(id);
  if (!o) return;
  const p = o.kind === 'device' ? pose(o, S.objects).pos : o.kind === 'tray' ? o.points[Math.floor(o.points.length / 2)]
    : cablePoints(o, S.objects)?.[1];
  if (!p) return;
  const f = floorAt(p[1] - 0.1);
  if (!floorVisible(f.id) || is2d()) { S.floorId = f.id; }
  S.selId = id;
  const pts = o.kind === 'device' ? null : o.kind === 'tray' ? o.points : cablePoints(o, S.objects);
  const ext = pts ? new THREE.Box3().setFromPoints(pts.map(q => new THREE.Vector3(...q))).getSize(new THREE.Vector3()).length()
    : Math.max(...pose(o, S.objects).size) * 6;
  focusAnim = {t: new THREE.Vector3(p[0], is2d() ? f.elevation : p[1], p[2]), dist: Math.max(2.5, ext * 1.2)};
  emit();
}
// Ganze Halle zeigen (Pos1 wie in Blender)
export function focusAll() {
  focusAnim = {t: new THREE.Vector3(site.cx, activeFloor().elevation, site.cz), dist: Math.max(site.w, site.d) * 1.3};
}
export const toggleDof = () => (dof = !dof);

// ---------- Greifen wie in Blender ----------
// G greift das Ausgewählte, X/Y/Z sperrt auf eine Achse (nochmal = frei), Strg rastet auf 5 cm.
// Klick/Enter übernimmt, Esc/Rechtsklick bricht ab. X/Y/Z direkt greift gleich mit Achse.
// Achsen nach Blender (Z = oben), umgerechnet auf Three.js (Y = oben, Blender-Y = −Z).
const AXES = {x: [new THREE.Vector3(1, 0, 0), '#e8473f'], y: [new THREE.Vector3(0, 0, -1), '#6cbf3a'], z: [new THREE.Vector3(0, 1, 0), '#3d7fe0']};
export function grabKey(e) {
  const k = e.key.toLowerCase(), axisOk = k in AXES && !(is2d() && k === 'z');
  if (draft && !grab && axisOk && draftLast()) { // beim Zeichnen: nächster Punkt auf dieser Achse (nochmal = frei)
    draft.axis = draft.axis === k ? null : k;
    if (lastE) onMove(lastE);
    emit('draft');
    return true;
  }
  if (grab) {
    if (axisOk) { grab.axis = grab.axis === k ? null : k; showAxis(); grabMove(lastE); }
    else if (e.key === 'Escape') grabEnd(false);
    else if (e.key === 'Enter') grabEnd(true);
    else if (e.key === 'Control') grabMove({...lastE, ctrlKey: true});
    return true; // solange gegriffen wird, keine anderen Kürzel
  }
  if (k !== 'g' && !axisOk) return false;
  const t = gizmoTarget();
  if (!t || !lastE) return false;
  gizmoStart();
  grab = {p0: new THREE.Vector3(...t.pos), e0: lastE, axis: axisOk ? k : null};
  canvas.style.cursor = 'move';
  showAxis();
  return true;
}
function grabPoint(e) {
  setRay(e);
  const {p0, axis} = grab;
  if (!axis) return ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(UPV, p0), new THREE.Vector3());
  const d = AXES[axis][0], q = new THREE.Vector3();
  ray.ray.distanceSqToSegment(p0.clone().addScaledVector(d, -1e3), p0.clone().addScaledVector(d, 1e3), null, q);
  return q;
}
function grabMove(e) {
  const a = grabPoint(grab.e0), b = grabPoint(e);
  if (!a || !b) return;
  proxy.position.copy(grab.p0).add(b.sub(a));
  if (e.ctrlKey) proxy.position.set(...proxy.position.toArray().map(v => Math.round(v * 20) / 20));
  gizmoMove();
}
function grabEnd(ok) {
  grab = null;
  canvas.style.cursor = '';
  showAxis();
  if (ok) return gizmoEnd();
  if (gizmoDrag) S.objects.set(gizmoDrag.id, gizmoDrag.orig);
  gizmoDrag = null;
  rebuild();
}
function showAxis() {
  clear(axisGroup);
  if (!grab?.axis) return;
  const [d, color] = AXES[grab.axis], p = grab.p0;
  axisGroup.add(line([p.clone().addScaledVector(d, -500).toArray(), p.clone().addScaledVector(d, 500).toArray()],
    {color, width: 1.5, depthTest: false, order: 25}));
}
export const resetCursor = () => { cursor = null; draft = null; hoverId = null; if (canvas) canvas.style.cursor = ''; };

// ---------- Drohne / Herumlaufen ----------
export const navMode = () => nav;
export function setNav(mode) {
  if (!mode || is2d()) return fpv.unlock();
  nav = mode;
  vy = 0;
  focusAnim = null;
  orbit3d.enabled = gizmo.enabled = false;
  if (mode === 'walk') { // am angeschauten Punkt absetzen, Blick waagerecht
    const d = orbit3d.target.clone().sub(persp.position).setY(0).normalize();
    persp.position.set(orbit3d.target.x, activeFloor().elevation + EYE, orbit3d.target.z);
    persp.lookAt(persp.position.clone().add(d));
  }
  fpv.lock();
  emit();
}
function exitNav() {
  if (!nav) return;
  nav = null;
  keys.clear();
  // Drehpunkt vor die Kamera legen, damit die normale Ansicht nahtlos weitergeht
  orbit3d.target.copy(persp.position).addScaledVector(persp.getWorldDirection(new THREE.Vector3()), 8);
  orbit3d.enabled = !is2d();
  gizmo.enabled = true;
  emit();
}
function fly(dt) {
  const k = c => keys.has(c) ? 1 : 0;
  const v = SPEED[nav] * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 2.5 : 1) * dt;
  fpv.moveForward((k('KeyW') - k('KeyS')) * v);
  fpv.moveRight((k('KeyD') - k('KeyA')) * v);
  if (nav === 'drone') return void (persp.position.y += (k('KeyE') - k('KeyQ')) * v);
  // ponytail: keine Kollision mit Wänden, man läuft durch alles durch; Raycast gegen floorsGfx-Modelle, falls es echt wirken soll
  const ground = activeFloor().elevation + EYE;
  vy -= GRAVITY * dt;
  persp.position.y += vy * dt;
  if (persp.position.y <= ground) { persp.position.y = ground; vy = keys.has('Space') ? 4.5 : 0; }
}
