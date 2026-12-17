// Topologie- und Rack-Ansicht als SVG
import {S, emit, act, cableColor, catOf, floorById, portsOf, cablesAt, rackDevices, rackFits, updateOp} from './model.js';
import {COL, deviceName} from './scene.js';

const NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs = {}, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
}
const select = id => { S.selId = id; emit(); };
const ring = id => id === S.selId ? COL.sel : COL[S.diff.get(id)] ?? null;

function empty(host, title, text) {
  host.innerHTML = '<div class="empty"><h2></h2><p></p></div>';
  host.querySelector('h2').textContent = title;
  host.querySelector('p').textContent = text;
}

// ---------- Topologie ----------
let topoView = null; // [x, y, w, h] – bleibt beim Neuzeichnen erhalten
export function renderTopology(host, onOpen3d) {
  const objs = S.objects;
  const cables = [...objs].filter(([, o]) => o.kind === 'cable' && objs.has(o.a.dev) && objs.has(o.b.dev));
  const adj = new Map();
  for (const [id, c] of cables) for (const [x, y] of [[c.a.dev, c.b.dev], [c.b.dev, c.a.dev]]) {
    if (!adj.has(x)) adj.set(x, []);
    adj.get(x).push({to: y, cable: id});
  }
  if (!adj.size) return empty(host, 'Noch keine Verbindungen',
    'Die Topologie entsteht aus den verlegten Kabeln. Wähle in der 3D-Ansicht das Werkzeug Kabel und verbinde zwei Geräte.');

  // Wurzeln: Gateways zuerst, dann aktive Netzwerktechnik, dann Geräte mit den meisten Verbindungen
  const rank = id => {
    const c = catOf(objs.get(id));
    return (c.id === 'gateway' ? 1000 : c.group === 'Netzwerk' && !c.passive ? 500 : 0) + adj.get(id).length;
  };
  const order = [...adj.keys()].sort((a, b) => rank(b) - rank(a));
  const level = new Map(), pos = new Map(), rows = [];
  let xOff = 0;
  for (const root of order) {
    if (level.has(root)) continue;
    const comp = [], queue = [root];
    level.set(root, 0);
    while (queue.length) {
      const id = queue.shift();
      comp.push(id);
      for (const {to} of adj.get(id)) if (!level.has(to)) { level.set(to, level.get(id) + 1); queue.push(to); }
    }
    const perLevel = [];
    for (const id of comp) (perLevel[level.get(id)] ??= []).push(id);
    const width = Math.max(...perLevel.map(l => l.length));
    perLevel.forEach((ids, lv) => ids.forEach((id, i) =>
      pos.set(id, [xOff + (i + (width - ids.length) / 2) * 180, lv * 110])));
    xOff += width * 180 + 60;
    rows.push(perLevel.length);
  }
  const maxY = (Math.max(...rows) - 1) * 110;
  const vw = Math.max(xOff, 1000), vh = Math.max(maxY + 160, 560);
  topoView ??= [(xOff - 240) / 2 - vw / 2, maxY / 2 - vh / 2, vw, vh];

  const svg = svgEl('svg', {class: 'diagram', viewBox: topoView.join(' ')});
  const NW = 150, NH = 46;
  for (const [id, c] of cables) {
    const [ax, ay] = pos.get(c.a.dev), [bx, by] = pos.get(c.b.dev);
    const [p, q, pp, qp] = ay <= by ? [[ax, ay], [bx, by], c.a.port, c.b.port] : [[bx, by], [ax, ay], c.b.port, c.a.port];
    const y1 = p[1] + NH / 2, y2 = q[1] - NH / 2, my = (y1 + y2) / 2;
    const d = p[1] === q[1] ? `M${p[0]},${p[1]} L${q[0]},${q[1]}` : `M${p[0]},${y1} C${p[0]},${my} ${q[0]},${my} ${q[0]},${y2}`;
    const g = svgEl('g', {class: 'edge'});
    const r = ring(id);
    if (r) g.append(svgEl('path', {d, stroke: r, 'stroke-width': 7, fill: 'none', opacity: 0.45}));
    g.append(svgEl('path', {d, stroke: cableColor(c), 'stroke-width': 2, fill: 'none'}));
    g.append(svgEl('path', {d, stroke: 'transparent', 'stroke-width': 12, fill: 'none'}));
    if (p[1] !== q[1]) {
      g.append(svgEl('text', {x: p[0] + 5, y: y1 + 13, class: 'port'}, pp));
      g.append(svgEl('text', {x: q[0] + 5, y: y2 - 5, class: 'port'}, qp));
    }
    g.onclick = () => select(id);
    svg.append(g);
  }
  for (const [id, [x, y]] of pos) {
    const d = objs.get(id), c = catOf(d), r = ring(id);
    const g = svgEl('g', {class: 'node', transform: `translate(${x - NW / 2},${y - NH / 2})`});
    g.append(svgEl('rect', {width: NW, height: NH, rx: 5, fill: '#fff', stroke: r ?? '#3a444e', 'stroke-width': r ? 2.5 : 1}));
    g.append(svgEl('rect', {width: 5, height: NH, fill: c.color}));
    g.append(svgEl('text', {x: 14, y: 19, class: 'name'}, d.name));
    g.append(svgEl('text', {x: 14, y: 35, class: 'model'}, c.name));
    g.onclick = () => select(id);
    g.ondblclick = () => onOpen3d(id);
    svg.append(g);
  }
  panZoom(svg, () => topoView, v => { topoView = v; });
  const save = document.createElement('button');
  save.className = 'btn diag-action';
  save.textContent = 'Als Bild speichern';
  save.onclick = () => exportSvg(svg, 'topologie.svg');
  host.replaceChildren(svg, save);
}

// SVG mit eingebetteten Schriften speichern, auf den Inhalt zugeschnitten
function exportSvg(svg, name) {
  const b = svg.getBBox(), pad = 30, out = svg.cloneNode(true);
  out.setAttribute('viewBox', `${b.x - pad} ${b.y - pad} ${b.width + 2 * pad} ${b.height + 2 * pad}`);
  out.setAttribute('width', b.width + 2 * pad);
  out.setAttribute('height', b.height + 2 * pad);
  out.setAttribute('xmlns', NS);
  out.prepend(svgEl('style', {}, `text{font-family:"Segoe UI",system-ui,sans-serif}.name{font-weight:600;font-size:13px;fill:#1b2a3a}
    .model{font-size:11px;fill:#687788}.port{font-size:10px;fill:#687788}.node>rect:first-child{fill:#fff}`));
  out.prepend(svgEl('rect', {x: b.x - pad, y: b.y - pad, width: b.width + 2 * pad, height: b.height + 2 * pad, fill: '#ffffff'}));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(out)], {type: 'image/svg+xml'}));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
export const resetTopology = () => { topoView = null; };

function panZoom(svg, get, set) {
  let start = null;
  const apply = v => { set(v); svg.setAttribute('viewBox', v.join(' ')); };
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const [x, y, w, h] = get(), r = svg.getBoundingClientRect(), k = Math.exp(e.deltaY * 0.0012);
    const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    apply([x + fx * w * (1 - k), y + fy * h * (1 - k), w * k, h * k]);
  }, {passive: false});
  svg.addEventListener('pointerdown', e => {
    if (e.target !== svg) return;
    start = {x: e.clientX, y: e.clientY, v: get()};
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', e => {
    if (!start) return;
    const r = svg.getBoundingClientRect(), [x, y, w, h] = start.v, s = Math.max(w / r.width, h / r.height);
    apply([x - (e.clientX - start.x) * s, y - (e.clientY - start.y) * s, w, h]);
  });
  svg.addEventListener('pointerup', () => { start = null; });
}

// ---------- Racks ----------
const UH = 16, COLW = 330, RW = 240, TOP = 120;
export function renderRacks(host) {
  const objs = S.objects;
  const racks = [...objs].filter(([, o]) => o.kind === 'device' && catOf(o).units)
    .sort(([, a], [, b]) => floorById(a.floor).elevation - floorById(b.floor).elevation || a.name.localeCompare(b.name));
  if (!racks.length) return empty(host, 'Noch kein Rack',
    'Platziere einen Serverschrank oder Wandschrank aus dem Katalog in der 3D-Ansicht oder Draufsicht. Hier baust du dann Geräte ein.');

  const maxU = Math.max(...racks.map(([, r]) => catOf(r).units));
  const svg = svgEl('svg', {class: 'diagram racks', width: racks.length * COLW + 40, height: TOP + maxU * UH + 60});
  let dragging = null;

  racks.forEach(([rid, r], ri) => {
    const units = catOf(r).units, x0 = 40 + ri * COLW, y0 = TOP + (maxU - units) * UH;
    const used = rackDevices(objs, rid).reduce((s, [, d]) => s + (catOf(d).ru ?? 1), 0);
    const head = svgEl('g', {class: 'rackhead' + (rid === S.selId ? ' sel' : '')});
    head.append(svgEl('text', {x: x0, y: y0 - 30, class: 'title'}, r.name));
    head.append(svgEl('text', {x: x0, y: y0 - 12, class: 'sub'}, `${floorById(r.floor).name}, ${used} von ${units} HE belegt`));
    head.onclick = () => select(rid);
    svg.append(head);
    svg.append(svgEl('rect', {x: x0 - 10, y: y0 - 4, width: RW + 20, height: units * UH + 8, rx: 4, class: 'frame',
      stroke: ring(rid) ?? '#1b2a3a'}));
    for (let u = 1; u <= units; u++) {
      const y = y0 + (units - u) * UH;
      svg.append(svgEl('text', {x: x0 - 16, y: y + 11, class: 'unum'}, u));
      const slot = svgEl('rect', {x: x0, y, width: RW, height: UH, class: 'slot'});
      slot.onclick = () => slotClick(rid, u);
      svg.append(slot);
    }
    for (const [id, d] of rackDevices(objs, rid)) {
      const c = catOf(d), ru = c.ru ?? 1, y = y0 + (units - (d.u + ru - 1)) * UH;
      const ports = portsOf(c), usedPorts = new Set(cablesAt(objs, id).flatMap(([, k]) => [k.a, k.b]).filter(e => e.dev === id).map(e => e.port));
      const g = svgEl('g', {class: 'unit', transform: `translate(${x0},${y})`});
      const rr = ring(id);
      g.append(svgEl('rect', {width: RW, height: ru * UH - 1, rx: 2, fill: c.color, stroke: rr ?? 'none', 'stroke-width': 2.5}));
      g.append(svgEl('text', {x: 8, y: Math.min(ru * UH, 15) - 4, class: 'uname'}, d.name));
      if (ports.length) g.append(svgEl('text', {x: RW - 8, y: Math.min(ru * UH, 15) - 4, class: 'uports'}, `${usedPorts.size}/${ports.length}`));
      g.onpointerdown = e => {
        if (S.viewing) return select(id);
        select(id);
        dragging = {id, ru, sy: e.clientY, u0: d.u, rack: rid};
        svg.setPointerCapture(e.pointerId);
      };
      svg.append(g);
    }
  });

  const ghost = svgEl('rect', {class: 'ghost', width: RW, height: 0, x: -999, y: 0});
  svg.append(ghost);
  const target = e => {
    const r = svg.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const ri = Math.floor((x - 30) / COLW), rk = racks[ri];
    if (!rk) return null;
    const units = catOf(rk[1]).units, y0 = TOP + (maxU - units) * UH;
    const u = units - Math.floor((y - y0) / UH) - Math.floor(dragging.ru / 2);
    return {rack: rk[0], u, x0: 40 + ri * COLW, y: y0 + (units - (u + dragging.ru - 1)) * UH,
      ok: rackFits(objs, rk[0], u, dragging.ru, dragging.id)};
  };
  svg.addEventListener('pointermove', e => {
    if (!dragging || Math.abs(e.clientY - dragging.sy) < 4 && !dragging.moved) return;
    dragging.moved = true;
    const t = target(e);
    if (!t) return ghost.setAttribute('x', -999);
    Object.entries({x: t.x0, y: t.y, height: dragging.ru * UH, class: 'ghost' + (t.ok ? '' : ' bad')})
      .forEach(([k, v]) => ghost.setAttribute(k, v));
  });
  svg.addEventListener('pointerup', e => {
    if (!dragging) return;
    const t = dragging.moved && target(e), id = dragging.id;
    dragging = null;
    if (!t) return emit();
    if (!t.ok) { emit('toast', 'Dort ist nicht genug Platz.'); return emit(); }
    act([updateOp(id, {rack: t.rack, u: t.u, floor: S.objects.get(t.rack).floor})]);
  });
  host.replaceChildren(svg);
}

// Klick auf freie HE: Gerät aus dem Katalog einbauen oder ausgewähltes Gerät hierher setzen
function slotClick(rid, u) {
  if (S.viewing) return;
  const c = S.placing && catOf({model: S.placing}), sel = S.objects.get(S.selId);
  if (c && !c.ru) return emit('toast', `${c.name} lässt sich nicht in ein Rack einbauen.`);
  if (c) {
    if (!rackFits(S.objects, rid, u, c.ru)) return emit('toast', 'Dort ist nicht genug Platz.');
    const id = crypto.randomUUID();
    S.selId = id;
    return act([{op: 'create', id, obj: {kind: 'device', model: S.placing, name: deviceName(c), rack: rid, u,
      floor: S.objects.get(rid).floor, pos: [0, 0, 0], up: [0, 1, 0], rot: 0}}]);
  }
  if (sel?.kind === 'device' && catOf(sel).ru && S.selId !== rid) {
    if (!rackFits(S.objects, rid, u, catOf(sel).ru, S.selId)) return emit('toast', 'Dort ist nicht genug Platz.');
    return act([updateOp(S.selId, {rack: rid, u, floor: S.objects.get(rid).floor})]);
  }
  emit('toast', 'Wähle im Katalog ein einbaufähiges Gerät, dann klicke auf eine freie Höheneinheit.');
}
