// Daten, abgeleitete Geometrie und Server-Anbindung. Ohne DOM und Three.js, damit in Node testbar.
import {apply, conflict} from './ops.js';
import {FLOORS, CATALOG, CABLES, TRAYS, WORK_HEIGHT} from './config.js';

export const CAT = Object.fromEntries(CATALOG.map(c => [c.id, c]));
const UNKNOWN = {name: 'Unbekanntes Modell', short: '?', price: 0, size: [.3, .3, .3], color: '#d0306b'};
// Einstellbare Geräte (cfg im Katalog): Portanzahl und PoE stehen am Gerät, Name, Preis und Größe folgen daraus
export function catOf(d) {
  const c = CAT[d?.model] ?? UNKNOWN;
  if (!c.cfg) return c;
  const ports = d?.ports ?? c.ports, poeOut = d?.poeOut ?? !!c.poeOut, big = ports >= 16;
  // ponytail: Preis linear je Port, PoE +80 %; echte Preisliste, falls die Stückliste stimmen muss
  return {...c, ports, poeOut, name: `${c.name} ${ports} Port${poeOut ? ' PoE' : ''}`,
    price: Math.round(ports * c.pricePort * (poeOut ? 1.8 : 1)),
    size: big ? [.44, .044, .2] : [r3([.04 + ports * .016])[0], .028, .1], ru: big ? 1 : undefined};
}
export const floorById = id => FLOORS.find(f => f.id === id) ?? FLOORS[0];
export const floorAt = y => FLOORS.filter(f => f.elevation <= y + 0.05).at(-1) ?? FLOORS[0];

// ---------- Vektoren ----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => a.map(v => v * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = a => Math.hypot(a[0], a[1], a[2]);
export const dist = (a, b) => len(sub(a, b));
export const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
export const r3 = a => a.map(v => Math.round(v * 1000) / 1000);
export const polyLen = pts => pts.slice(1).reduce((s, p, i) => s + dist(pts[i], p), 0);

// ---------- Trassen ----------
export function trayAt(pts, t) {
  for (let i = 1; i < pts.length; i++) {
    const l = dist(pts[i - 1], pts[i]);
    if (t <= l || i === pts.length - 1) return lerp(pts[i - 1], pts[i], l ? Math.min(1, Math.max(0, t / l)) : 0);
    t -= l;
  }
  return pts[0];
}
export function trayProject(pts, p) {
  let best = {d: Infinity, t: 0, point: pts[0]}, acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], ab = sub(pts[i], a), l = len(ab);
    const u = l ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / (l * l))) : 0;
    const q = lerp(a, pts[i], u), d = dist(p, q);
    if (d < best.d) best = {d, t: acc + u * l, point: q};
    acc += l;
  }
  return best;
}
// Eckpunkte der Trasse, die echt zwischen t1 und t2 liegen, in Laufrichtung t1 → t2
export function trayBetween(pts, t1, t2) {
  let acc = 0;
  const cum = pts.map((p, i) => i ? (acc += dist(pts[i - 1], p)) : 0);
  const out = pts.filter((p, i) => cum[i] > Math.min(t1, t2) && cum[i] < Math.max(t1, t2));
  return t1 <= t2 ? out : out.reverse();
}

// ---------- Geräte ----------
export const U = 0.04445; // eine Höheneinheit in m
export function pose(d, objs) {
  const c = catOf(d);
  const r = d.rack && objs.get(d.rack);
  if (r) {
    const rc = catOf(r), rp = pose(r, objs), yaw = (rp.rot * Math.PI) / 180, ru = c.ru ?? 1;
    const y = rp.pos[1] - rc.size[1] / 2 + 0.05 + ((d.u ?? 1) - 1 + ru / 2) * U;
    const f = rc.size[2] / 2 - c.size[2] / 2 - 0.04;
    return {pos: [rp.pos[0] + Math.sin(yaw) * f, y, rp.pos[2] + Math.cos(yaw) * f], up: [0, 1, 0], rot: rp.rot,
      floor: rp.floor, size: [c.size[0], ru * U - 0.002, c.size[2]]};
  }
  return {pos: d.pos, up: d.up, rot: d.rot ?? 0, floor: d.floor, size: c.size};
}
export const portsOf = c => [
  ...Array.from({length: c.ports ?? 0}, (_, i) => String(i + 1)),
  ...Array.from({length: c.sfp ?? 0}, (_, i) => `SFP${i + 1}`),
];
// Lage der Ports im Gerät (lokal, Mitte = 0) mit Blickrichtung n. Standgeräte vorn (+z),
// Wanddosen außen (+y), Wand- und Deckengeräte hinten (−y, das Kabel kommt aus der Wand). Racks haben keine.
export const PORT = {w: .0117, h: .0085, pitch: .0145}; // RJ45-Buchse
export function portLayout(c, size) {
  const out = new Map(), cu = c.ports ?? 0, sfp = c.sfp ?? 0;
  if (!cu && !sfp || c.units) return out;
  const [w, h, d] = size, face = c.mount === 'floor' ? 'front' : c.passive ? 'top' : 'back';
  const fh = face === 'front' ? h : d;
  const rows = fh >= 0.03 && (cu > 12 || cu > Math.floor((w - 0.02) / PORT.pitch)) ? 2 : 1; // ab 16 Ports oben/unten wie echte Switches
  const cuCols = Math.ceil(cu / rows), cols = cuCols + (sfp ? 1 + Math.ceil(sfp / rows) : 0);
  const px = Math.min(PORT.pitch, (w - 0.01) / cols), py = Math.min(0.013, fh / (rows + 0.5));
  const put = (name, col, row, isSfp) => {
    const u = (col - (cols - 1) / 2) * px, v = ((rows - 1) / 2 - row) * py;
    out.set(name, face === 'front' ? {p: [u, v, d / 2], n: [0, 0, 1], sfp: isSfp}
      : face === 'top' ? {p: [u, h / 2, -v], n: [0, 1, 0], sfp: isSfp} : {p: [u, -h / 2, -v], n: [0, -1, 0], sfp: isSfp});
  };
  portsOf(c).forEach((name, i) => i < cu ? put(name, Math.floor(i / rows), i % rows, false)
    : put(name, cuCols + 1 + Math.floor((i - cu) / rows), (i - cu) % rows, true));
  return out;
}
// Lokale Richtung in Welt drehen, wie Three.js: erst um y (rot), dann y-Achse auf up kippen
export function orient(p, v) {
  const a = (p.rot ?? 0) * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  const x = v[0] * ca + v[2] * sa, y = v[1], z = -v[0] * sa + v[2] * ca, u = p.up ?? [0, 1, 0];
  if (u[1] > 1 - 1e-9) return [x, y, z];
  if (u[1] < -1 + 1e-9) return [-x, -y, z]; // wie Three.js bei Gegenrichtung: 180° um z
  const kl = Math.hypot(u[2], u[0]), k = [u[2] / kl, 0, -u[0] / kl], ct = u[1], st = Math.sqrt(1 - ct * ct);
  const kv = [k[1] * z - k[2] * y, k[2] * x - k[0] * z, k[0] * y - k[1] * x], kd = k[0] * x + k[2] * z;
  return [0, 1, 2].map(i => [x, y, z][i] * ct + kv[i] * st + k[i] * kd * (1 - ct));
}
// Kabelende am Port: Weltposition und Richtung aus dem Gerät heraus (n = null: Gerätemitte)
// Offenes Ende ({p}): Kabel endet frei im Raum, z. B. für später oder bis zur Wand
export function portEnd(objs, {dev, port, p: free}) {
  if (free) return {pos: free, n: null};
  const d = objs.get(dev), p = pose(d, objs), l = portLayout(catOf(d), p.size).get(port);
  return l ? {pos: add(p.pos, orient(p, l.p)), n: orient(p, l.n)} : {pos: p.pos, n: null};
}
// Kabelende als Text: "Switch-1 Port 3" oder "offenes Ende"
export const endLabel = (objs, e, word = '') => e.p ? 'offenes Ende' : `${objs.get(e.dev)?.name ?? '?'} ${word}${e.port}`;
export const cablesAt = (objs, devId) =>
  [...objs].filter(([, o]) => o.kind === 'cable' && (o.a.dev === devId || o.b.dev === devId));
// Belegung: Port → [{cid, cable, end ('a'|'b')}]
export function portUse(objs, devId) {
  const use = new Map();
  for (const [cid, o] of cablesAt(objs, devId)) for (const end of ['a', 'b'])
    if (o[end].dev === devId) (use.get(o[end].port) ?? use.set(o[end].port, []).get(o[end].port)).push({cid, cable: o, end});
  return use;
}
// Passive Ports (Dose, Patchfeld) haben vorn und hinten je einen Anschluss
export const portCap = c => c.passive ? 2 : 1;
export function freePorts(objs, devId, ignoreCable) {
  const c = catOf(objs.get(devId)), use = portUse(objs, devId);
  return portsOf(c).filter(p => (use.get(p) ?? []).filter(u => u.cid !== ignoreCable).length < portCap(c));
}
export const freePort = (objs, devId, ignoreCable) => freePorts(objs, devId, ignoreCable)[0] ?? null;
// Rack: belegte HE prüfen und freien Platz suchen
export const rackDevices = (objs, rackId) => [...objs].filter(([, o]) => o.kind === 'device' && o.rack === rackId);
export function rackFits(objs, rackId, u, ru, ignore) {
  const units = catOf(objs.get(rackId)).units;
  if (u < 1 || u + ru - 1 > units) return false;
  return rackDevices(objs, rackId).every(([id, d]) =>
    id === ignore || u + ru - 1 < d.u || d.u + (catOf(d).ru ?? 1) - 1 < u);
}
export function rackFreeU(objs, rackId, ru) {
  for (let u = catOf(objs.get(rackId)).units - ru + 1; u >= 1; u--) if (rackFits(objs, rackId, u, ru)) return u;
  return null;
}

// ---------- Kabel ----------
// Durchverbindung: vom Port aus über passive Geräte (Dose, Patchfeld: vorn und hinten
// am selben Port) bis zum nächsten aktiven Gerät. Liefert die Kette [{dev, port, cid}].
export function trace(objs, dev, port) {
  const path = [{dev, port}], seen = new Set();
  let cur = {dev, port}, came = null;
  while (path.length < 32) {
    const next = [...cablesAt(objs, cur.dev)].find(([cid, c]) => cid !== came && !seen.has(cid) &&
      ((c.a.dev === cur.dev && c.a.port === cur.port) || (c.b.dev === cur.dev && c.b.port === cur.port)));
    if (!next) break;
    const [cid, c] = next, far = c.a.dev === cur.dev && c.a.port === cur.port ? c.b : c.a;
    seen.add(cid);
    path.push({...far, cid});
    if (!catOf(objs.get(far.dev)).passive) break;
    cur = far;
    came = cid;
  }
  return path;
}
// ---------- VLANs und Port-Einstellungen ----------
// VLAN-Objekt: {kind: 'vlan', vid, name, color}
// Gerät: portCfg = {port: {desc, vlan (untagged), tagged: [vid]}}; ohne vlan gilt VLAN 1
export const vlans = objs => [...objs].filter(([, o]) => o.kind === 'vlan').sort(([, a], [, b]) => a.vid - b.vid);
export const vlanByVid = (objs, vid) => vlans(objs).find(([, v]) => v.vid === vid)?.[1] ?? null;
export const portCfg = (d, port) => d?.portCfg?.[port] ?? {};
// VLAN, das an einem Port ankommt: Einstellung des Switch-Ports am Ende der Durchverbindung
export function linkVlan(objs, dev, port) {
  const end = trace(objs, dev, port).at(-1), d = objs.get(end.dev);
  if (!end.cid || !catOf(d).vlans) return null;
  const cfg = portCfg(d, end.port);
  return {dev: end.dev, port: end.port, vlan: cfg.vlan ?? 1, tagged: cfg.tagged ?? []};
}
// "1-4, 7" → ['1','2','3','4','7'], nur vorhandene Ports
export function parsePorts(text, ports) {
  const out = new Set();
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const [a, b] = part.split('-').map(x => x.trim().toUpperCase());
    const i = ports.indexOf(a), j = b ? ports.indexOf(b) : i;
    if (i < 0 || j < 0) throw new Error(`Port „${part}“ gibt es an diesem Gerät nicht`);
    ports.slice(Math.min(i, j), Math.max(i, j) + 1).forEach(p => out.add(p));
  }
  return [...out];
}
export const parseVids = text => [...new Set(text.split(/[,;\s]+/).filter(Boolean).map(x => {
  const n = Number(x);
  if (!Number.isInteger(n) || n < 1 || n > 4094) throw new Error(`„${x}“ ist keine VLAN-ID (1 bis 4094)`);
  return n;
}))].sort((a, b) => a - b);

const COPPER_MAX = 90; // Verlegekabel (permanent link), Kanal insgesamt 100 m
// Plausibilitätsprüfung des Netzes: [{level: 'error'|'warn'|'info', id, text}]
export function checks(objs) {
  const out = [], name = id => objs.get(id)?.name ?? '?';
  for (const [id, o] of objs) {
    if (o.kind === 'cable' && (o.a.p || o.b.p)) out.push({level: 'info', id, text: `${o.name}: ein Ende ist offen (an keinem Gerät)`});
    if (o.kind === 'cable' && o.type !== 'fiber') {
      const l = cableLen(o, objs);
      if (l > COPPER_MAX) out.push({level: 'error', id, text: `${o.name}: ${l.toFixed(1)} m Kupfer, erlaubt sind ${COPPER_MAX} m`});
    }
    if (o.kind !== 'device') continue;
    const c = catOf(o), ports = portsOf(c), use = portUse(objs, id);
    if (!ports.length) continue;
    if (c.vlans) for (const p of ports) {
      const cfg = portCfg(o, p), known = new Set(vlans(objs).map(([, v]) => v.vid)).add(1);
      const missing = [cfg.vlan, ...(cfg.tagged ?? [])].filter(v => v != null && !known.has(v));
      if (missing.length) out.push({level: 'warn', id, text: `${o.name} Port ${p}: VLAN ${missing.join(', ')} ist nicht angelegt`});
      const peer = use.has(p) && linkVlan(objs, id, p);
      if (peer && id < peer.dev && peer.vlan !== (cfg.vlan ?? 1))
        out.push({level: 'warn', id, text: `${o.name} Port ${p} und ${name(peer.dev)} Port ${peer.port}: untagged VLAN ${cfg.vlan ?? 1} gegen ${peer.vlan}`});
    }
    if (c.passive) {
      const half = ports.filter(p => use.get(p)?.length === 1).length;
      if (half) out.push({level: 'info', id, text: `${o.name}: ${half} ${half === 1 ? 'Port' : 'Ports'} nur auf einer Seite verbunden`});
      continue;
    }
    if (!use.size) { out.push({level: 'info', id, text: `${o.name} ist nicht angeschlossen`}); continue; }
    if (!c.poe) continue;
    const ends = [...use.keys()].map(p => trace(objs, id, p)).map(t => ({t, end: t.at(-1)}));
    const fed = ends.find(({t, end}) => t.length > 1 && catOf(objs.get(end.dev)).poeOut);
    if (fed) {
      const meters = fed.t.slice(1).reduce((s, x) => s + cableLen(objs.get(x.cid), objs), 0);
      if (meters > 100) out.push({level: 'error', id, text: `${o.name}: Strecke bis ${name(fed.end.dev)} ist ${meters.toFixed(0)} m lang (max. 100 m)`});
      continue;
    }
    const act = ends.find(({t, end}) => t.length > 1 && !catOf(objs.get(end.dev)).passive);
    out.push(act ? {level: 'warn', id, text: `${o.name} braucht PoE, ${name(act.end.dev)} liefert keins`}
      : {level: 'warn', id, text: `${o.name} endet an einem passiven Port und hat keine Verbindung zu einem Switch`});
  }
  const rank = {error: 0, warn: 1, info: 2};
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

export const cableColor = c => c.color ?? CABLES[c.type]?.color ?? '#2a6fdb';
export const viaPos = (w, objs) => w.tray ? (objs.get(w.tray) ? trayAt(objs.get(w.tray).points, w.t) : null) : w.p;
export function cablePoints(c, objs) {
  if (!(c.a.p || objs.get(c.a.dev)) || !(c.b.p || objs.get(c.b.dev))) return null;
  const ea = portEnd(objs, c.a), eb = portEnd(objs, c.b), STUB = 0.06; // gerade aus der Buchse heraus
  const pts = [ea.pos];
  if (ea.n) pts.push(add(ea.pos, scale(ea.n, STUB)));
  let prev = null;
  for (const w of c.via) {
    const tr = w.tray && objs.get(w.tray);
    if (w.tray && !tr) { prev = null; continue; }
    if (tr && prev?.tray === w.tray) pts.push(...trayBetween(tr.points, prev.t, w.t));
    pts.push(tr ? trayAt(tr.points, w.t) : w.p);
    prev = w;
  }
  if (eb.n) pts.push(add(eb.pos, scale(eb.n, STUB)));
  pts.push(eb.pos);
  return pts;
}
export const cableLen = (c, objs) => {
  const p = cablePoints(c, objs);
  return p ? polyLen(p) + (CABLES[c.type]?.slack ?? 0) : 0;
};
// Autorouting: kürzester Weg von a nach b über das Trassennetz (Dijkstra). Freie Strecken (zur Trasse hin,
// zwischen Trassen) kosten detour-fach, damit der Weg die Trassen nutzt, die Luftlinie quer durch den Raum noch viel mehr; Trassen gelten als verbunden,
// wo sie sich auf jump m nahekommen. Liefert die Wegpunkte für cable.via ([] = direkt).
export function autoRoute(objs, a, b, {detour = 3, jump = 0.6} = {}) {
  const trays = [...objs].filter(([, o]) => o.kind === 'tray' && o.points.length > 1);
  const ts = new Map(trays.map(([id]) => [id, new Set()])), free = [];
  const near = (p, skip) => trays.filter(([id]) => id !== skip).map(([id, t]) => ({id, ...trayProject(t.points, p)}));
  for (const [id, t] of trays) {
    let acc = 0;
    t.points.forEach((p, i) => {
      if (i) acc += dist(t.points[i - 1], p);
      ts.get(id).add(Math.round(acc * 1000) / 1000);
      for (const q of near(p, id)) if (q.d < jump) { // Übergang zur anderen Trasse
        const tq = Math.round(q.t * 1000) / 1000;
        ts.get(q.id).add(tq);
        free.push([`${id}@${Math.round(acc * 1000) / 1000}`, `${q.id}@${tq}`, q.d]);
      }
    });
  }
  for (const [end, p] of [['A', a], ['B', b]]) for (const q of near(p)) {
    const tq = Math.round(q.t * 1000) / 1000;
    ts.get(q.id).add(tq);
    free.push([end, `${q.id}@${tq}`, q.d]);
  }
  free.push(['A', 'B', dist(a, b) * (trays.length ? 20 : 1)]); // Luftlinie quer durch den Raum nur, wenn es keinen Trassenweg gibt
  const adj = new Map(), link = (x, y, w) => {
    (adj.get(x) ?? adj.set(x, []).get(x)).push([y, w]);
    (adj.get(y) ?? adj.set(y, []).get(y)).push([x, w]);
  };
  for (const [id, set] of ts) {
    const list = [...set].sort((x, y) => x - y);
    list.slice(1).forEach((t, i) => link(`${id}@${list[i]}`, `${id}@${t}`, t - list[i]));
  }
  for (const [x, y, d] of free) link(x, y, d * detour);
  // ponytail: Dijkstra mit linearer Suche, reicht für ein paar hundert Knoten
  const cost = new Map([['A', 0]]), prev = new Map(), done = new Set();
  while (true) {
    let u = null;
    for (const [k, v] of cost) if (!done.has(k) && (u === null || v < cost.get(u))) u = k;
    if (u === null || u === 'B') break;
    done.add(u);
    for (const [v, w] of adj.get(u) ?? []) if (!(cost.get(v) <= cost.get(u) + w)) { cost.set(v, cost.get(u) + w); prev.set(v, u); }
  }
  const path = [];
  for (let k = prev.get('B'); k && k !== 'A'; k = prev.get(k)) path.unshift(k);
  // je Trassenabschnitt nur Ein- und Ausstieg; dazwischen folgt cablePoints der Trasse
  const nodes = path.map(k => ({tray: k.slice(0, k.lastIndexOf('@')), t: Number(k.slice(k.lastIndexOf('@') + 1))}));
  return nodes.filter((n, i) => n.tray !== nodes[i - 1]?.tray || n.tray !== nodes[i + 1]?.tray);
}

// Polylinie mit abgerundeten Ecken (Biegeradius r) – nur für die Darstellung
export function roundPath(pts, r = 0.12) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1], lab = dist(a, b), lbc = dist(b, c);
    if (!lab || !lbc) continue;
    const p1 = lerp(b, a, Math.min(r, lab / 2) / lab), p2 = lerp(b, c, Math.min(r, lbc / 2) / lbc);
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      out.push(lerp(lerp(p1, b, t), lerp(b, p2, t), t));
    }
  }
  out.push(pts.at(-1));
  return out;
}

// ---------- Stückliste ----------
export function bom(objs, only) {
  const rows = new Map();
  const put = (group, name, unit, price, qty) => {
    const r = rows.get(group + name) ?? {group, name, unit, price, qty: 0};
    r.qty += qty;
    rows.set(group + name, r);
  };
  for (const [id, o] of objs) {
    if (only && !only.has(id)) continue;
    if (o.kind === 'device') { const c = catOf(o); put('Geräte', c.name, 'Stk', c.price, 1); }
    if (o.kind === 'cable') { const t = CABLES[o.type] ?? CABLES.cat6a; put('Kabel', t.name, 'm', t.price, cableLen(o, objs)); }
    if (o.kind === 'tray') { const t = TRAYS[o.type] ?? TRAYS.rinne; put('Trassen', t.name, 'm', t.price, polyLen(o.points)); }
  }
  return [...rows.values()]
    .map(r => ({...r, qty: r.unit === 'm' ? Math.ceil(r.qty) : r.qty}))
    .map(r => ({...r, total: r.qty * r.price}));
}

// ---------- Arbeitsstand ----------
export const S = {
  bestand: new Map(), head: 0,    // neuester gespeicherter Bestand
  objects: new Map(),             // angezeigter Stand = Bestand + Änderungen (oder ältere Version)
  plan: null, plans: [], history: [],
  pending: [], redo: [],          // Änderungen als Liste von Aktionen (je Aktion Liste von Operationen)
  diff: new Map(), removed: new Map(), conflicts: [], conflictOps: new Set(),
  viewing: null, saving: false, auth: false, user: null,
  // Oberfläche
  view: '3d', floorId: FLOORS[0].id, tool: 'select', placing: null, selId: null, labels: true, wallGuard: true,
  workHeight: WORK_HEIGHT, cableType: 'cat6a', trayType: 'rinne', bomScope: 'changes',
};
const subs = [];
export const subscribe = f => subs.push(f);
export const emit = (ev = 'change', data) => subs.forEach(f => f(ev, data));
export const author = () => S.user ?? localStorage.getItem('author') ?? '';

export function diffOf(ops) {
  const diff = new Map(), removed = new Map();
  for (const o of ops) {
    if (o.op === 'create') diff.set(o.id, 'new');
    else if (o.op === 'update') { if (diff.get(o.id) !== 'new') diff.set(o.id, 'changed'); }
    else if (diff.get(o.id) === 'new') diff.delete(o.id);
    else { diff.delete(o.id); removed.set(o.id, o.obj); }
  }
  return {diff, removed};
}
export function recompute() {
  const s = new Map(S.bestand); // flache Kopie genügt: apply ersetzt Objekte, statt sie zu verändern
  S.conflicts = [];
  S.conflictOps = new Set();
  for (const o of S.pending.flat()) {
    let why = conflict(s, o);
    if (!why) try { apply(s, o); } catch (e) { why = e.message; }
    if (why) { S.conflicts.push(why); S.conflictOps.add(o); }
  }
  S.objects = s;
  ({diff: S.diff, removed: S.removed} = diffOf(S.pending.flat().filter(o => !S.conflictOps.has(o))));
  if (S.selId && !s.has(S.selId)) S.selId = null;
}

let saveTimer = null;
export function act(ops) {
  if (S.viewing || !ops.length) return;
  S.pending.push(ops);
  S.redo = [];
  recompute();
  emit();
  schedulePlanSave();
}
export function undo() {
  if (!S.pending.length || S.viewing) return;
  S.redo.push(S.pending.pop());
  recompute(); emit(); schedulePlanSave();
}
export function redo() {
  if (!S.redo.length || S.viewing) return;
  S.pending.push(S.redo.pop());
  recompute(); emit(); schedulePlanSave();
}
export function dropConflicts() {
  S.pending = S.pending.map(a => a.filter(o => !S.conflictOps.has(o))).filter(a => a.length);
  recompute(); emit(); schedulePlanSave();
}
// Änderung eines Objekts als update-Operation; alte Werte kommen aus dem aktuellen Stand
export function updateOp(id, fields) {
  const o = S.objects.get(id);
  return {op: 'update', id, old: Object.fromEntries(Object.keys(fields).map(k => [k, o[k] ?? null])), new: fields};
}

// ---------- Server ----------
// Auf GitHub Pages (oder mit ?demo) gibt es keinen Server: demo.js antwortet im Browser
export const DEMO = typeof location !== 'undefined' && (location.hostname.endsWith('github.io') || location.search.includes('demo'));
export async function api(path, body, method) {
  if (DEMO) {
    const {status = 200, body: j} = await (await import('./demo.js')).demoApi(path, body, method);
    if (status >= 400 && status !== 409) throw new Error(j.error);
    return j;
  }
  const r = await fetch(path, body === undefined ? undefined :
    {method: method ?? 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login') { S.user = null; emit('login'); }
  if (!r.ok && r.status !== 409) throw new Error(j.error ?? `Serverfehler ${r.status}`);
  return j;
}
async function loadBestand() {
  const j = await api('/api/state');
  S.bestand = new Map(Object.entries(j.objects));
  S.head = j.version;
}
async function loadLists() {
  [S.history, S.plans] = await Promise.all([api('/api/versions'), api('/api/plans')]);
}
// Arbeitsbereich öffnen: null = Bestand, sonst ID einer Planung
export async function open(planId = null) {
  await flushPlan();
  await loadBestand();
  S.viewing = null;
  S.redo = [];
  if (planId) {
    S.plan = await api(`/api/plans/${planId}`);
    S.pending = S.plan.ops.map(o => [o]);
  } else {
    S.plan = null;
    S.pending = [];
  }
  await loadLists();
  recompute();
  emit();
}
function schedulePlanSave() {
  if (!S.plan) return;
  S.saving = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => flushPlan().catch(e => emit('error', e.message)), 700);
}
export async function flushPlan() {
  clearTimeout(saveTimer);
  if (!S.plan || !S.saving) return;
  await api(`/api/plans/${S.plan.id}`, {ops: S.pending.flat()}, 'PUT');
  S.saving = false;
  emit();
}
export async function saveVersion(comment) {
  if (S.conflicts.length) return {conflicts: S.conflicts};
  const r = await api('/api/versions', {author: author(), comment, ops: S.pending.flat()});
  if (r.conflict) { await loadBestand(); recompute(); emit(); return r; }
  S.pending = [];
  await open(null);
  return r;
}
export async function createPlan(name) {
  const {id} = await api('/api/plans', {name, author: author()});
  await open(id);
}
export async function applyPlan(comment) {
  if (S.conflicts.length) return {conflicts: S.conflicts};
  await flushPlan();
  const r = await api(`/api/plans/${S.plan.id}/apply`, {author: author(), comment});
  if (r.conflict) { await loadBestand(); recompute(); emit(); return r; }
  await open(null);
  return r;
}
export async function discardPlan() {
  await api(`/api/plans/${S.plan.id}/discard`, {});
  S.saving = false;
  await open(null);
}
export async function viewVersion(v) {
  if (v === S.head) return open(null);
  const [st, ver] = await Promise.all([api(`/api/state?v=${v}`), api(`/api/versions/${v}`)]);
  S.viewing = v;
  S.objects = new Map(Object.entries(st.objects));
  ({diff: S.diff, removed: S.removed} = diffOf(ver.ops));
  if (S.selId && !S.objects.has(S.selId)) S.selId = null;
  S.placing = null;
  S.tool = 'select';
  emit();
}
// Prüft, ob jemand anderes gespeichert hat; Änderungen bleiben erhalten und werden auf den neuen Stand gelegt.
export async function poll() {
  if (S.viewing) return null;
  const {head} = await api('/api/head');
  if (head <= S.head) return null;
  await loadBestand();
  await loadLists();
  recompute();
  emit();
  return S.history.find(v => v.id === head) ?? {id: head};
}
