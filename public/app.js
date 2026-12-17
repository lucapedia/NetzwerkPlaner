// Oberfläche: Kopfzeile, Katalog, Werkzeuge, Eigenschaften, Stückliste, Historie, Dialoge
import {FLOORS, CATALOG, CABLES, TRAYS, CABLE_COLORS, VLAN_COLORS} from './config.js';
import {
  S, subscribe, emit, act, undo, redo, open, saveVersion, createPlan, applyPlan, discardPlan, viewVersion, poll,
  dropConflicts, updateOp, catOf, floorById, pose, portsOf, cablesAt, cableLen, polyLen, bom, rackDevices, rackFreeU,
  viaPos, r3, api, author, portUse, cableColor, trace, checks, autoRoute, portEnd, freePorts, endLabel,
  vlans, vlanByVid, portCfg, linkVlan, parsePorts, parseVids,
} from './model.js';
import {portPanel} from './ports.js';
import * as scene from './scene.js';
import {renderTopology, renderRacks, resetTopology} from './diagrams.js';

const $ = id => document.getElementById(id);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e[k] = v;
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  e.append(...kids.flat(9).filter(k => k != null && k !== false));
  return e;
};
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(9).filter(k => k != null && k !== false));
const ICONS = {
  select: '<path d="M6 3.5l12 7.2-5.3 1.4-2.3 5.4z"/>',
  tray: '<path d="M3 9v6h18V9M3 9h3v3h12V9h3"/>',
  cable: '<circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/><path d="M6.5 16.5C10 13 8 9 12 9s3-1 5.5-2"/>',
  '3d': '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5"/>',
  '2d': '<path d="M4 4h16v16H4zM4 13h7v7M11 4v5M15 13h5"/>',
  topo: '<circle cx="12" cy="5" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="19" r="2"/><path d="M12 7v5M5 17v-5h14v5"/>',
  rack: '<path d="M6 3h12v18H6zM6 8h12M6 13h12M6 18h12M9 5.5h1M9 10.5h1M9 15.5h1"/>',
  undo: '<path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 010 11H11"/>',
  redo: '<path d="M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 000 11H13"/>',
  labels: '<path d="M4 7h16M4 12h11M4 17h7"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  chevron: '<path d="M7 10l5 5 5-5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  drone: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8 8l2 2M16 8l-2 2M8 16l2-2M16 16l-2-2M10 10h4v4h-4z"/>',
  walk: '<circle cx="13" cy="4.5" r="1.8"/><path d="M12.5 8l-2 6 3 3v4M10.5 14L8 21M12.5 8l3.5 3 3 .5M12.5 8L9 10l-2 3"/>',
};
const icon = (name, cls = '') => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'icon ' + cls);
  s.innerHTML = ICONS[name];
  return s;
};
const num = (v, d = 1) => v.toLocaleString('de-DE', {minimumFractionDigits: d, maximumFractionDigits: d});
const ago = ts => {
  const s = (Date.now() - new Date(ts)) / 1000, rtf = new Intl.RelativeTimeFormat('de', {numeric: 'auto'});
  if (s < 60) return 'gerade eben';
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
  if (s < 86400 * 7) return rtf.format(-Math.round(s / 86400), 'day');
  return new Date(ts).toLocaleDateString('de-DE');
};
const VIEWS = [['3d', '3D', '1'], ['2d', 'Draufsicht', '2'], ['topo', 'Topologie', '3'], ['rack', 'Racks', '4']];
const TOOLS = [['select', 'Auswählen', 'V'], ['tray', 'Trasse zeichnen', 'T'], ['cable', 'Kabel verlegen', 'K']];
const STATUS_TEXT = {new: 'Neu', changed: 'Geändert', removed: 'Rückbau'};
let tab = 'props', query = '';

// ---------- Rückmeldungen ----------
function toast(msg, kind = '') {
  const t = h('div', {class: 'toast ' + kind, role: 'status'}, msg);
  $('toasts').append(t);
  setTimeout(() => t.classList.add('out'), 3600);
  setTimeout(() => t.remove(), 4000);
}
// Modaler Dialog. fields: [{name, label, value, placeholder, type}] · Ergebnis: Werte oder null
function dialog({title, text, fields = [], list, ok = 'OK', danger = false, cancel = 'Abbrechen'}) {
  const dlg = $('dlg');
  const inputs = fields.map(f => h('label', {class: 'field'}, h('span', {}, f.label),
    h('input', {name: f.name, value: f.value ?? '', placeholder: f.placeholder, type: f.type ?? 'text', required: true,
      autocomplete: f.type === 'password' ? 'current-password' : 'off'})));
  fill(dlg, h('form', {method: 'dialog'},
    h('h2', {}, title),
    text && h('p', {}, text),
    list && h('ul', {class: 'conflicts'}, list.map(x => h('li', {}, x))),
    inputs,
    h('p', {class: 'err', id: 'dlgErr'}),
    h('menu', {}, // OK zuerst, damit Enter bestätigt; CSS dreht die Reihenfolge
      h('button', {value: 'ok', class: 'btn ' + (danger ? 'danger' : 'primary')}, ok),
      cancel && h('button', {value: 'cancel', class: 'btn ghost', formnovalidate: true}, cancel))));
  dlg.className = '';
  delete dlg.dataset.detail;
  dlg.oncancel = e => { if (!cancel) e.preventDefault(); };
  dlg.showModal();
  return new Promise(res => {
    dlg.onclose = () => res(dlg.returnValue === 'ok'
      ? Object.fromEntries(fields.map(f => [f.name, dlg.querySelector(`[name="${f.name}"]`).value.trim()])) : null);
  });
}
const run = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'bad'); } };

// ---------- Aktionen ----------
function setTool(t) {
  if (S.viewing && t !== 'select') return;
  scene.cancelDraft();
  S.tool = t;
  S.placing = null;
  if (t !== 'select' && S.view !== '3d' && S.view !== '2d') S.view = '3d';
  emit();
}
function setView(v) {
  S.view = v;
  if (v === 'topo') { S.placing = null; S.tool = 'select'; }
  if (v === 'rack') S.tool = 'select';
  emit();
}
function setFloor(id) { S.floorId = id; emit(); }
function choosePlacing(id) {
  if (S.viewing) return;
  scene.cancelDraft();
  S.placing = S.placing === id ? null : id;
  S.tool = 'select';
  if (S.placing && (S.view === 'topo' || (S.view === 'rack' && !catOf({model: id}).ru))) S.view = '3d';
  emit();
}
function removeOps(id) {
  const o = S.objects.get(id), ops = [];
  if (!o) return ops;
  if (o.kind === 'device') {
    for (const [cid, c] of cablesAt(S.objects, id)) ops.push({op: 'delete', id: cid, obj: c});
    for (const [did, d] of rackDevices(S.objects, id)) {
      const p = pose(d, S.objects);
      ops.push(updateOp(did, {rack: null, u: null, pos: r3(p.pos), up: [0, 1, 0], floor: p.floor}));
    }
  }
  if (o.kind === 'tray') for (const [cid, c] of S.objects)
    if (c.kind === 'cable' && c.via.some(w => w.tray === id))
      ops.push(updateOp(cid, {via: c.via.map(w => w.tray === id ? {p: r3(viaPos(w, S.objects))} : w)}));
  ops.push({op: 'delete', id, obj: o});
  return ops;
}
function remove() {
  const o = S.objects.get(S.selId);
  if (!o || S.viewing) return;
  act(removeOps(S.selId));
  toast(`${o.name || 'Objekt'} gelöscht. Strg+Z macht es rückgängig.`);
}
function duplicate() {
  const o = S.objects.get(S.selId);
  if (o?.kind === 'cable' && !S.viewing) return duplicateCable(o);
  if (!o || o.kind !== 'device' || S.viewing) return;
  const c = catOf(o), id = crypto.randomUUID(), copy = {...structuredClone(o), name: scene.deviceName(c)};
  if (o.rack) {
    const u = rackFreeU(S.objects, o.rack, c.ru ?? 1);
    if (u == null) return toast(`In ${S.objects.get(o.rack).name} ist kein Platz mehr frei.`, 'bad');
    copy.u = u;
  } else copy.pos = r3([o.pos[0] + Math.max(0.5, c.size[0] + 0.2), o.pos[1], o.pos[2]]);
  act([{op: 'create', id, obj: copy}]);
  S.selId = id;
  emit();
  toast(`${copy.name} angelegt.`);
}
// Zweites Kabel auf demselben Weg, an beiden Geräten auf den nächsten unbenutzten Port
function duplicateCable(o) {
  const end = e => {
    if (e.p) return e;
    const free = freePorts(S.objects, e.dev), used = portUse(S.objects, e.dev), port = free.find(p => !used.has(p)) ?? free[0];
    return port && {dev: e.dev, port};
  };
  const a = end(o.a), b = end(o.b);
  if (!a || !b) return toast(`An ${S.objects.get((a ? o.b : o.a).dev).name} ist kein Port mehr frei.`, 'bad');
  const id = crypto.randomUUID(), copy = {...structuredClone(o), a, b, name: scene.cableName()};
  act([{op: 'create', id, obj: copy}]);
  S.selId = id;
  emit();
  toast(`${copy.name} angelegt, parallel zu ${o.name}.`);
}
function rotate(deg) {
  const d = S.objects.get(S.selId);
  if (d?.kind !== 'device' || d.rack || S.viewing) return;
  act([updateOp(S.selId, {rot: ((d.rot ?? 0) + deg + 360) % 360})]);
}

async function primary() {
  if (S.viewing) return open(S.plan?.id ?? null);
  if (S.conflicts.length) return showConflicts();
  if (!S.pending.length) return;
  if (S.plan) {
    const v = await dialog({title: 'Planung umsetzen',
      text: `Die ${S.pending.flat().length} Änderungen aus „${S.plan.name}“ werden in den Bestand übernommen. Die Planung ist danach abgeschlossen.`,
      fields: [{name: 'comment', label: 'Kommentar zur Version', value: `Planung „${S.plan.name}“ umgesetzt`}], ok: 'Umsetzen'});
    if (!v) return;
    const r = await applyPlan(v.comment);
    if (r.conflict || r.conflicts) return showConflicts();
    toast(`Planung umgesetzt. Bestand ist jetzt Version ${r.version}.`, 'good');
    return;
  }
  const fields = [{name: 'comment', label: 'Was hast du geändert?', placeholder: 'z. B. Kameras im Flur EG erfasst'}];
  if (!S.auth) fields.unshift({name: 'author', label: 'Dein Name', value: author()});
  const v = await dialog({title: 'Version speichern', fields, ok: 'Version speichern'});
  if (!v) return;
  if (v.author) localStorage.setItem('author', v.author);
  const r = await saveVersion(v.comment);
  if (r.conflict || r.conflicts) return showConflicts();
  toast(`Version ${r.version} gespeichert.`, 'good');
}
async function showConflicts() {
  const ok = await dialog({title: 'Änderungen passen nicht zum aktuellen Bestand',
    text: 'Seit du angefangen hast, hat jemand anderes dieselben Felder geändert. Diese Änderungen von dir werden nicht angezeigt:',
    list: S.conflicts, ok: 'Diese Änderungen verwerfen', danger: true, cancel: 'Erst ansehen'});
  if (ok) { dropConflicts(); toast('Konflikte verworfen. Du kannst jetzt speichern.'); }
}
async function newPlan() {
  if (S.pending.length && !S.plan) return toast('Speichere oder verwirf zuerst die offenen Änderungen am Bestand.', 'bad');
  const v = await dialog({title: 'Neue Planung',
    text: 'Eine Planung sammelt Änderungen, ohne den Bestand anzufassen. Sie wird automatisch gespeichert und erst beim Umsetzen übernommen.',
    fields: [{name: 'name', label: 'Name der Planung', placeholder: 'z. B. Kameras Flur 1. OG'}], ok: 'Planung anlegen'});
  if (!v) return;
  await createPlan(v.name);
  toast(`Planung „${v.name}“ angelegt.`, 'good');
}
async function switchWorkspace(planId) {
  closeMenu();
  if (S.pending.length && !S.plan) {
    const ok = await dialog({title: 'Ungespeicherte Änderungen verwerfen?',
      text: 'Am Bestand gibt es Änderungen, die noch nicht als Version gespeichert sind.', ok: 'Verwerfen und wechseln', danger: true});
    if (!ok) return;
  }
  await open(planId);
}
async function discard() {
  closeMenu();
  if (S.plan) {
    const ok = await dialog({title: `Planung „${S.plan.name}“ verwerfen?`,
      text: 'Die Planung wird geschlossen. Der Bestand bleibt unverändert.', ok: 'Planung verwerfen', danger: true});
    if (ok) { await discardPlan(); toast('Planung verworfen.'); }
  } else if (S.pending.length) {
    const ok = await dialog({title: 'Änderungen verwerfen?', text: `${S.pending.flat().length} ungespeicherte Änderungen gehen verloren.`,
      ok: 'Verwerfen', danger: true});
    if (ok) await open(null);
  }
}
async function login() {
  for (;;) {
    const v = await dialog({title: 'Anmelden', text: 'Melde dich mit deinem Benutzerkonto an.', cancel: false, ok: 'Anmelden',
      fields: [{name: 'name', label: 'Name'}, {name: 'password', label: 'Passwort', type: 'password'}]});
    try {
      S.user = (await api('/api/login', v)).user;
      return;
    } catch (e) { toast(e.message, 'bad'); }
  }
}

// ---------- Kopfzeile ----------
function closeMenu() { $('menu').hidden = true; }
// Trassen aus Blender (site/trays.json, siehe tools/blender_export.py): neue anlegen, geänderte Verläufe nachziehen.
// Feste IDs ("blender:<Name>"), daher legt ein zweiter Import nichts doppelt an.
let blenderTrays = [];
fetch('site/trays.json').then(r => r.ok ? r.json() : []).then(l => { blenderTrays = l; }).catch(() => {});
function trayImportOps() {
  const ops = [];
  for (const t of blenderTrays) {
    const o = S.objects.get(t.id);
    if (!o) ops.push({op: 'create', id: t.id, obj: {kind: 'tray', name: t.name, type: TRAYS[t.type] ? t.type : 'rinne', points: t.points}});
    else if (JSON.stringify(o.points) !== JSON.stringify(t.points)) ops.push(updateOp(t.id, {points: t.points}));
  }
  return ops;
}
function openMenu() {
  const m = $('menu'), ti = S.viewing ? [] : trayImportOps(), nNew = ti.filter(o => o.op === 'create').length;
  fill(m, 
    h('button', {class: 'mi' + (!S.plan ? ' on' : ''), onclick: run(() => switchWorkspace(null))},
      icon('check', 'tick'), h('span', {}, h('b', {}, 'Bestand'), h('small', {}, `Version ${S.head}`))),
    S.plans.length ? h('div', {class: 'mh'}, 'Offene Planungen') : null,
    S.plans.map(p => h('button', {class: 'mi' + (S.plan?.id === p.id ? ' on' : ''), onclick: run(() => switchWorkspace(p.id))},
      icon('check', 'tick'), h('span', {}, h('b', {}, p.name), h('small', {}, `${p.author}, ${p.count} Änderungen, ${ago(p.updated)}`)))),
    h('hr'),
    h('button', {class: 'mi', onclick: run(() => { closeMenu(); return newPlan(); })}, icon('plus', 'tick always'), h('span', {}, 'Neue Planung')),
    ti.length ? h('button', {class: 'mi', onclick: () => { closeMenu(); act(ti); toast(`${ti.length} Trassen aus Blender übernommen`); }},
      icon('tray', 'tick always'), h('span', {}, h('b', {}, 'Trassen aus Blender übernehmen'),
        h('small', {}, [nNew && `${nNew} neu`, ti.length - nNew && `${ti.length - nNew} geändert`].filter(Boolean).join(', ')))) : null,
    S.plan ? h('button', {class: 'mi danger', onclick: run(discard)}, h('span', {class: 'tick'}), h('span', {}, 'Planung verwerfen')) : null,
    !S.plan && S.pending.length ? h('button', {class: 'mi danger', onclick: run(discard)}, h('span', {class: 'tick'}), h('span', {}, 'Änderungen verwerfen')) : null,
  );
  m.hidden = false;
}

function renderHeader() {
  $('wsName').textContent = S.viewing ? `Version ${S.viewing}` : S.plan ? S.plan.name : 'Bestand';
  $('wsKind').textContent = S.viewing ? 'Ältere Version' : S.plan ? 'Planung' : 'Arbeitsbereich';
  document.body.classList.toggle('planning', !!S.plan && !S.viewing);
  document.body.classList.toggle('viewing', !!S.viewing);
  for (const b of $('views').children) b.classList.toggle('on', b.dataset.v === S.view);
  const n = S.pending.flat().length;
  $('status').textContent = S.viewing ? 'Nur lesen'
    : S.plan ? (S.saving ? 'Speichert …' : n ? `${n} Änderungen, gesichert` : 'Noch keine Änderungen')
      : n ? `${n} ungespeichert` : `Version ${S.head}`;
  $('status').classList.toggle('dirty', !S.plan && n > 0 && !S.viewing);
  $('undo').disabled = !S.pending.length || !!S.viewing;
  $('redo').disabled = !S.redo.length || !!S.viewing;
  const p = $('primary');
  p.textContent = S.viewing ? 'Zum aktuellen Stand' : S.conflicts.length ? 'Konflikte ansehen' : S.plan ? 'Planung umsetzen' : 'Version speichern';
  p.disabled = !S.viewing && !S.conflicts.length && !S.pending.length;
  $('user').textContent = S.user ?? (author() || 'Name festlegen');
}

// ---------- Linke Spalte ----------
function renderCatalog() {
  const groups = Map.groupBy(CATALOG, c => c.group);
  fill($('catalog'), ...[...groups].map(([g, items]) => h('section', {},
    h('h3', {}, g),
    items.map(c => h('button', {class: 'item' + (S.placing === c.id ? ' on' : ''), disabled: !!S.viewing,
      title: c.ru ? `${c.name}, ${c.ru} HE, einbaufähig` : c.name, onclick: () => choosePlacing(c.id)},
    h('i', {class: 'sw', style: `background:${c.color}`}), h('span', {}, c.name))))));
}
function renderResults() {
  const q = query.toLowerCase();
  $('catalog').hidden = !!q;
  $('results').hidden = !q;
  if (!q) return;
  const hits = [...S.objects].filter(([, o]) => o.kind !== 'vlan' && o.name && (o.name.toLowerCase().includes(q)
    || (o.kind === 'device' && catOf(o).name.toLowerCase().includes(q)))).slice(0, 40);
  fill($('results'), hits.length ? h('div', {}, hits.map(([id, o]) => h('button', {class: 'item' + (id === S.selId ? ' on' : ''),
    onclick: () => { if (S.view === 'topo' || S.view === 'rack') { S.selId = id; emit(); } else scene.focus(id); }},
  h('i', {class: 'sw', style: `background:${o.kind === 'device' ? catOf(o).color : o.kind === 'cable' ? CABLES[o.type]?.color : TRAYS[o.type]?.color}`}),
  h('span', {}, o.name), h('small', {}, o.kind === 'device' ? `${catOf(o).short}, ${floorById(pose(o, S.objects).floor).short}` : o.kind === 'cable' ? 'Kabel' : 'Trasse'))))
    : h('p', {class: 'muted pad'}, `Nichts gefunden für „${query}“.`));
}

// ---------- Bühne ----------
function renderStage() {
  const spatial = S.view === '3d' || S.view === '2d';
  $('scene').hidden = !spatial;
  $('diagram').hidden = spatial;
  $('floors').hidden = !spatial;
  $('dock').hidden = !spatial;
  if (S.view === 'topo') renderTopology($('diagram'), id => { S.view = '3d'; emit(); scene.focus(id); });
  if (S.view === 'rack') renderRacks($('diagram'));

  fill($('floors'), ...[...FLOORS].reverse().map(f => h('button', {class: f.id === S.floorId ? 'on' : '',
    title: `${f.name} (Bild auf/ab)`, onclick: () => setFloor(f.id)}, f.short)));

  const ro = !!S.viewing;
  fill($('dock'), 
    ...TOOLS.map(([t, name, key]) => h('button', {class: 'tool' + (S.tool === t && !S.placing ? ' on' : ''), disabled: ro && t !== 'select',
      title: `${name} (${key})`, 'aria-label': name, onclick: () => setTool(t)}, icon(t))),
    h('span', {class: 'sep'}),
    S.tool === 'tray' ? h('label', {class: 'ctl'}, 'Typ', h('select', {onchange: e => { S.trayType = e.target.value; emit(); }},
      Object.entries(TRAYS).map(([k, t]) => h('option', {value: k, selected: k === S.trayType}, t.name)))) : null,
    S.tool === 'cable' ? h('label', {class: 'ctl'}, 'Typ', h('select', {onchange: e => { S.cableType = e.target.value; emit(); }},
      Object.entries(CABLES).map(([k, t]) => h('option', {value: k, selected: k === S.cableType}, t.name)))) : null,
    S.tool !== 'select' ? h('label', {class: 'ctl', title: 'Höhe über Boden, auf der neue Punkte liegen'}, 'Arbeitshöhe',
      h('input', {type: 'number', step: '0.1', min: '0', value: S.workHeight, onchange: e => {
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v)) { S.workHeight = v; emit(); }
      }}), 'm') : null,
    S.tool !== 'select' ? h('span', {class: 'sep'}) : null,
    h('button', {class: 'tool' + (S.labels ? ' on soft' : ''), title: 'Beschriftungen (L)', 'aria-label': 'Beschriftungen',
      onclick: () => { S.labels = !S.labels; emit(); }}, icon('labels')),
    h('label', {class: 'ctl', title: 'Geräte bleiben vor Wänden, Boden und Decke. Aus: Geräte lassen sich in Wände schieben.'},
      h('input', {type: 'checkbox', checked: S.wallGuard, onchange: e => { S.wallGuard = e.target.checked; emit(); }}), 'Platzierhilfe'),
    S.view === '3d' ? [h('span', {class: 'sep'}), ...[['drone', 'Drohne'], ['walk', 'Herumlaufen']].map(([m, name]) =>
      h('button', {class: 'tool' + (scene.navMode() === m ? ' on' : ''), title: name, 'aria-label': name,
        onclick: () => scene.setNav(m)}, icon(m)))] : null,
  );

  const d = scene.draftInfo(), place = S.placing && catOf({model: S.placing});
  const kb = (...parts) => parts.map(p => typeof p === 'string' ? p : h('kbd', {}, p[0]));
  fill($('hint'), ...(
    scene.navMode() === 'drone' ? kb(['W'], ['A'], ['S'], ['D'], ' fliegt, ', ['Q'], ' / ', ['E'], ' runter/hoch, ', ['Shift'], ' schneller, Maus schaut. ', ['Esc'], ' beendet.')
      : scene.navMode() === 'walk' ? kb(['W'], ['A'], ['S'], ['D'], ' läuft, ', ['Leertaste'], ' springt, ', ['Shift'], ' rennt, ', ['Bild auf/ab'], ' wechselt die Etage. ', ['Esc'], ' beendet.')
    : place && S.view === 'rack' ? kb('Klicke auf eine freie Höheneinheit, um ', place.name, ' einzubauen. ', ['Esc'], ' beendet.')
      : place ? kb('Klicke in die Szene, um ', place.name, ' zu platzieren', place.ru ? ' oder auf ein Rack, um es einzubauen' : '', '. ', ['Shift'], '-Klick setzt mehrere, ', ['Esc'], ' beendet.')
        : S.tool === 'tray' ? (d?.n ? kb(['Enter'], ' oder Doppelklick beendet die Trasse, ', ['Rücktaste'], ' nimmt den letzten Punkt zurück, ', ['X'], ['Y'], ['Z'], ' sperrt die Achse, ', ['Shift'], ' setzt senkrecht.')
          : kb(`Klicke den Startpunkt der Trasse. Punkte liegen ${num(S.workHeight, 1)} m über dem Boden. Vorhandene Trassenpunkte rasten ein.`))
          : S.tool === 'cable' ? (d?.started ? kb('Klicke auf Trassen oder setze freie Punkte, ', ['X'], ['Y'], ['Z'], ' sperrt die Achse. Klick auf Zielgerät oder Buchse verbindet, ', ['Enter'], ' beendet mit offenem Ende. Ohne Wegpunkte geht das Kabel automatisch über die Trassen.')
            : kb('Klicke auf das Gerät oder die Buchse, an der das Kabel beginnt.'))
            : S.view === 'topo' ? kb('Klick wählt aus, Doppelklick zeigt das Gerät in 3D. Mausrad zoomt, Ziehen verschiebt.')
              : S.view === 'rack' ? kb('Geräte per Ziehen umsetzen. Zum Einbauen ein Gerät im Katalog wählen und auf eine freie Höheneinheit klicken.')
                : S.view === '2d' ? kb('Ziehen verschiebt die Ansicht, Mausrad zoomt. Geräte lassen sich direkt ziehen.')
                  : kb('Ziehen dreht, rechte Maustaste verschiebt, Mausrad zoomt. Geräte lassen sich direkt ziehen. ', ['F'], ' oder ', ['Num ,'], ' springt zum ausgewählten Objekt.')));

  const banner = $('banner');
  const legend = S.diff.size || S.removed.size ? h('span', {class: 'legend'},
    h('i', {class: 'new'}), 'Neu', h('i', {class: 'changed'}), 'Geändert', h('i', {class: 'removed'}), 'Rückbau') : null;
  const v = S.viewing && S.history.find(x => x.id === S.viewing);
  fill(banner, 
    v ? h('span', {}, `Version ${v.id} von ${v.author}: ${v.comment}`) : null,
    S.conflicts.length ? h('button', {class: 'link bad', onclick: showConflicts}, `${S.conflicts.length} Änderungen passen nicht mehr zum Bestand`) : null,
    legend);
  banner.hidden = !banner.childNodes.length;
}

// ---------- Rechte Spalte ----------
const row = (k, ...v) => h('div', {class: 'row'}, h('span', {class: 'k'}, k), h('span', {class: 'v'}, ...v));
const badge = id => S.diff.get(id) && h('span', {class: 'badge ' + S.diff.get(id)}, STATUS_TEXT[S.diff.get(id)]);
const go = id => h('button', {class: 'link', onclick: () => scene.focus(id)}, S.objects.get(id)?.name ?? '?');
function nameInput(id, o, ro) {
  return h('input', {class: 'title', value: o.name ?? '', readonly: ro, 'aria-label': 'Name', placeholder: 'Name vergeben', onchange: e => {
    const v = e.target.value.trim();
    if (v && v !== o.name) act([updateOp(id, {name: v})]);
  }});
}
function portOptions(devId, cableId, current) {
  const c = catOf(S.objects.get(devId)), use = new Map();
  for (const [cid, k] of cablesAt(S.objects, devId)) if (cid !== cableId)
    for (const e of [k.a, k.b]) if (e.dev === devId) use.set(e.port, (use.get(e.port) ?? 0) + 1);
  return portsOf(c).filter(p => p === current || (use.get(p) ?? 0) < (c.passive ? 2 : 1));
}

function renderProps() {
  const id = S.selId, o = S.objects.get(id), ro = !!S.viewing, P = [];
  if (!o) {
    const count = k => [...S.objects.values()].filter(x => x.kind === k).length;
    const racks = [...S.objects.values()].filter(x => x.kind === 'device' && catOf(x).units).length;
    P.push(h('div', {class: 'overview'},
      h('div', {class: 'stats'}, [['Geräte', count('device') - racks], ['Racks', racks], ['Kabel', count('cable')], ['Trassen', count('tray')]]
        .map(([k, v]) => h('div', {}, h('b', {}, v), h('span', {}, k)))),
      h('h3', {}, 'So geht es los'),
      h('ol', {class: 'steps'},
        h('li', {}, 'Gerät im Katalog links wählen und in die Szene klicken.'),
        h('li', {}, 'Mit Trasse ', h('kbd', {}, 'T'), ' vorhandene Kabelwege nachzeichnen.'),
        h('li', {}, 'Mit Kabel ', h('kbd', {}, 'K'), ' zwei Geräte verbinden, über Trassen geführt.'),
        h('li', {}, S.plan ? 'Planung umsetzen, wenn alles stimmt.' : 'Als Version speichern oder vorher eine Planung anlegen.'))));
    P.push(renderVlans(ro));
    return P;
  }
  if (o.kind === 'device') {
    const c = catOf(o), p = pose(o, S.objects), f = floorById(p.floor), rack = o.rack && S.objects.get(o.rack);
    P.push(h('div', {class: 'head'}, h('i', {class: 'sw big', style: `background:${c.color}`}), nameInput(id, o, ro), badge(id)));
    P.push(h('div', {class: 'sub'}, c.name));
    if (c.cfg) { // einstellbares Gerät: weniger Ports als belegt geht nicht, im Rack nur 19-Zoll-Größen
      const used = Math.max(0, ...[...portUse(S.objects, id).keys()].map(Number).filter(Number.isFinite));
      P.push(row('Ports', h('select', {disabled: ro, onchange: e => act([updateOp(id, {ports: +e.target.value})])},
        c.cfg.ports.map(n => h('option', {value: n, selected: n === c.ports, disabled: n < used || (rack && n < 16)}, String(n))))));
      P.push(row('PoE', h('input', {type: 'checkbox', checked: c.poeOut, disabled: ro,
        onchange: e => act([updateOp(id, {poeOut: e.target.checked})])})));
    }
    P.push(row('Etage', f.name));
    if (rack) P.push(row('Rack', go(o.rack), `, HE ${o.u}${(c.ru ?? 1) > 1 ? `–${o.u + c.ru - 1}` : ''}`));
    else {
      P.push(row('Höhe über Boden', h('input', {type: 'number', step: '0.05', class: 'num', readonly: ro,
        value: (p.pos[1] - f.elevation).toFixed(2), onchange: e => {
          const v = parseFloat(e.target.value);
          if (Number.isFinite(v)) act([updateOp(id, {pos: r3([o.pos[0], f.elevation + v, o.pos[2]])})]);
        }}), ' m'));
      P.push(row('Position', `x ${num(p.pos[0], 2)}  z ${num(p.pos[2], 2)} m`));
    }
    if (c.units) {
      const used = rackDevices(S.objects, id).reduce((s, [, d]) => s + (catOf(d).ru ?? 1), 0);
      P.push(row('Belegung', `${used} von ${c.units} HE`));
    }
    const actions = h('div', {class: 'actions'});
    if (!ro && !rack) actions.append(h('button', {class: 'btn', onclick: () => rotate(90), title: 'Drehen (R)'}, 'Drehen'));
    if (!ro) actions.append(h('button', {class: 'btn', onclick: duplicate, title: 'Duplizieren (Strg+D)'}, 'Duplizieren'));
    if (!ro && rack) actions.append(h('button', {class: 'btn', onclick: () => {
      act([updateOp(id, {rack: null, u: null, pos: r3(p.pos), up: [0, 1, 0], floor: p.floor})]);
    }}, 'Aus dem Rack nehmen'));
    const racks = [...S.objects].filter(([rid, r]) => r.kind === 'device' && catOf(r).units && rid !== o.rack);
    if (!ro && c.ru && racks.length) actions.append(h('select', {class: 'btn', onchange: e => {
      const rid = e.target.value, u = rackFreeU(S.objects, rid, c.ru);
      if (!u) return toast('In diesem Rack ist kein Platz mehr.', 'bad');
      act([updateOp(id, {rack: rid, u, floor: S.objects.get(rid).floor})]);
    }}, h('option', {value: ''}, 'In Rack einbauen …'), racks.map(([rid, r]) => h('option', {value: rid}, r.name))));
    if (c.units) actions.append(h('button', {class: 'btn', onclick: () => setView('rack')}, 'Rack öffnen'));
    P.push(actions);

    if (portsOf(c).length) {
      P.push(vlanRow(id, o, c));
      P.push(h('h3', {}, 'Anschlüsse', h('small', {}, `${portUse(S.objects, id).size} von ${portsOf(c).length} belegt`)));
      P.push(panelFor(id));
      P.push(h('p', {class: 'help'}, ro ? '' : 'Freien Port anklicken, um dort ein Kabel einzustecken. Stecker auf einen freien Port ziehen, um umzustecken.'));
      P.push(h('div', {class: 'actions'}, h('button', {class: 'btn', onclick: () => openDetail(id)}, 'Detailansicht')));
    }
  }
  if (o.kind === 'tray') {
    const t = TRAYS[o.type] ?? TRAYS.rinne;
    const inside = [...S.objects].filter(([, k]) => k.kind === 'cable' && k.via.some(w => w.tray === id));
    P.push(h('div', {class: 'head'}, h('i', {class: 'sw big', style: `background:${t.color}`}), nameInput(id, o, ro), badge(id)));
    P.push(row('Typ', h('select', {disabled: ro, onchange: e => act([updateOp(id, {type: e.target.value})])},
      Object.entries(TRAYS).map(([k, x]) => h('option', {value: k, selected: k === o.type}, x.name)))));
    P.push(row('Länge', `${num(polyLen(o.points), 2)} m`));
    P.push(row('Eckpunkte', String(o.points.length)));
    P.push(row('Kabel darin', String(inside.length)));
    if (inside.length) P.push(h('div', {class: 'chips'}, inside.map(([cid, k]) =>
      h('button', {class: 'chip', onclick: () => { S.selId = cid; emit(); }}, k.name))));
    if (!ro) P.push(editHelp());
  }
  if (o.kind === 'cable') {
    const t = CABLES[o.type] ?? CABLES.cat6a;
    P.push(h('div', {class: 'head'}, h('i', {class: 'sw big line', style: `background:${cableColor(o)}`}), nameInput(id, o, ro), badge(id)));
    P.push(row('Typ', h('select', {disabled: ro, onchange: e => act([updateOp(id, {type: e.target.value})])},
      Object.entries(CABLES).map(([k, x]) => h('option', {value: k, selected: k === o.type}, x.name)))));
    P.push(row('Farbe', h('div', {class: 'swatches'},
      h('button', {class: 'swatch auto' + (o.color ? '' : ' on'), style: `--c:${t.color}`, disabled: ro,
        title: `Wie Kabeltyp (${t.name})`, 'aria-label': 'Farbe des Kabeltyps', onclick: () => act([updateOp(id, {color: null})])}),
      Object.entries(CABLE_COLORS).map(([n, col]) => h('button', {class: 'swatch' + (o.color === col ? ' on' : ''),
        style: `--c:${col}`, title: n, 'aria-label': n, disabled: ro, onclick: () => act([updateOp(id, {color: col})])})))));
    for (const [end, label] of [['a', 'Von'], ['b', 'Nach']]) {
      const e = o[end];
      if (e.p) { P.push(row(label, 'Offenes Ende', h('small', {class: 'muted'}, ` x ${num(e.p[0], 2)}  z ${num(e.p[2], 2)} m`))); continue; }
      P.push(row(label, go(e.dev), h('select', {class: 'port-sel', disabled: ro, 'aria-label': `Port ${label}`,
        onchange: ev => act([updateOp(id, {[end]: {...e, port: ev.target.value}})])},
      portOptions(e.dev, id, e.port).map(pt => h('option', {value: pt, selected: pt === e.port}, `Port ${pt}`)))));
    }
    P.push(row('Länge', h('b', {}, `${num(cableLen(o, S.objects), 1)} m`), h('small', {class: 'muted'}, ` inkl. ${num(t.slack, 1)} m Zuschlag`)));
    const trays = new Set(o.via.filter(w => w.tray).map(w => w.tray));
    P.push(row('Verlauf', `${o.via.length} Wegpunkte, ${trays.size} Trassen`));
    if (!ro) P.push(h('div', {class: 'actions'},
      h('button', {class: 'btn', title: 'Kürzester Weg über die Trassen, ersetzt die Wegpunkte', onclick: () => {
        const via = autoRoute(S.objects, portEnd(S.objects, o.a).pos, portEnd(S.objects, o.b).pos);
        if (!via.length) return toast('Keine Trasse in der Nähe, das Kabel bleibt direkt.');
        act([updateOp(id, {via})]);
        toast(`${o.name} über ${new Set(via.map(w => w.tray)).size} Trassen geführt.`);
      }}, 'Über Trassen führen'),
      h('button', {class: 'btn', onclick: duplicate, title: 'Paralleles Kabel auf die nächsten freien Ports (Strg+D)'}, 'Duplizieren')));
    if (!ro) P.push(editHelp());
  }
  if (!ro) P.push(h('div', {class: 'actions end'},
    h('button', {class: 'btn', onclick: () => scene.focus(id), title: 'Zentrieren (F)'}, 'Zentrieren'),
    h('button', {class: 'btn danger', onclick: remove, title: 'Löschen (Entf)'}, 'Löschen')));
  return P;
}
// ---------- Ports ----------
const selectCable = cid => { S.selId = cid; tab = 'props'; if ($('dlg').open) $('dlg').close(); emit(); };
function plug(dev, port) {
  if (S.viewing) return;
  if ($('dlg').open) $('dlg').close();
  setTool('cable');
  scene.startCable(dev, port);
  toast(`Kabel steckt in ${S.objects.get(dev).name} Port ${port}. Jetzt Trassen oder Punkte und das Zielgerät anklicken.`);
}
function replug(cid, end, port) {
  const c = S.objects.get(cid);
  act([updateOp(cid, {[end]: {...c[end], port}})]);
}
const panelFor = (id, big = false) => portPanel(id, {big, onCable: selectCable, onFree: port => plug(id, port), onMove: replug});

// ---------- VLANs ----------
const vlanTag = vid => {
  const v = vlanByVid(S.objects, vid);
  return h('span', {class: 'vtag', style: `--c:${v?.color ?? '#8a949e'}`, title: v ? v.name : vid === 1 ? 'Standard' : 'nicht angelegt'}, String(vid));
};
function vlanUsage(vid) {
  let n = 0;
  for (const o of S.objects.values()) if (o.portCfg)
    for (const c of Object.values(o.portCfg)) if (c.vlan === vid || c.tagged?.includes(vid)) n++;
  return n;
}
async function editVlan(id) {
  const v = id && S.objects.get(id);
  const r = await dialog({title: v ? `VLAN ${v.vid} bearbeiten` : 'VLAN anlegen', ok: v ? 'Übernehmen' : 'Anlegen',
    fields: [{name: 'vid', label: 'VLAN-ID (1 bis 4094)', value: v?.vid ?? '', type: 'number'}, {name: 'name', label: 'Name', value: v?.name ?? '', placeholder: 'z. B. Verwaltung'}]});
  if (!r) return;
  const [vid] = parseVids(r.vid);
  if (vid == null) throw new Error('Bitte eine VLAN-ID angeben');
  const other = vlans(S.objects).find(([oid, x]) => x.vid === vid && oid !== id);
  if (other) throw new Error(`VLAN ${vid} gibt es schon („${other[1].name}“)`);
  if (!v) return act([{op: 'create', id: crypto.randomUUID(), obj: {kind: 'vlan', vid, name: r.name,
    color: VLAN_COLORS[vlans(S.objects).length % VLAN_COLORS.length]}}]);
  const ops = [updateOp(id, {vid, name: r.name})];
  if (vid !== v.vid) ops.push(...remapVlan(v.vid, vid)); // Ports ziehen mit
  act(ops);
}
// Ports von VLAN `from` auf `to` umstellen (to = null: Zuordnung entfernen)
function remapVlan(from, to) {
  const ops = [];
  for (const [id, o] of S.objects) {
    if (!o.portCfg || !Object.values(o.portCfg).some(c => c.vlan === from || c.tagged?.includes(from))) continue;
    const next = Object.fromEntries(Object.entries(o.portCfg).map(([p, c]) => [p, clean({...c,
      vlan: c.vlan === from ? to : c.vlan, tagged: c.tagged?.map(t => t === from ? to : t).filter(t => t != null)})]));
    ops.push(updateOp(id, {portCfg: compact(next)}));
  }
  return ops;
}
async function deleteVlan(id) {
  const v = S.objects.get(id), n = vlanUsage(v.vid);
  if (n && !await dialog({title: `VLAN ${v.vid} löschen?`, text: `${n} ${n === 1 ? 'Port nutzt' : 'Ports nutzen'} dieses VLAN. Sie fallen auf VLAN 1 zurück.`, ok: 'Löschen', danger: true})) return;
  act([...remapVlan(v.vid, null), {op: 'delete', id, obj: v}]);
}
function renderVlans(ro) {
  const list = vlans(S.objects);
  return [h('h3', {}, 'VLANs', h('small', {}, list.length ? String(list.length) : '')),
    list.length ? h('ul', {class: 'vlans'}, list.map(([id, v]) => h('li', {},
      h('button', {class: 'vl', disabled: ro, onclick: run(() => editVlan(id)), title: 'Bearbeiten'},
        vlanTag(v.vid), h('span', {}, v.name || 'ohne Namen'), h('small', {}, `${vlanUsage(v.vid)} Ports`)),
      ro ? null : h('button', {class: 'x', title: `VLAN ${v.vid} löschen`, 'aria-label': `VLAN ${v.vid} löschen`, onclick: run(() => deleteVlan(id))}, '×'))))
      : h('p', {class: 'help'}, 'Ohne Einträge laufen alle Ports im Standard-VLAN 1. Zuweisen kannst du VLANs in der Detailansicht eines Switches.'),
    ro ? null : h('button', {class: 'btn', onclick: run(() => editVlan(null))}, 'VLAN anlegen')];
}
// Seitenleiste: welches VLAN kommt an (Endgerät) bzw. welche sind eingestellt (Switch)
function vlanRow(id, o, c) {
  if (c.vlans) {
    const used = new Set(Object.values(o.portCfg ?? {}).flatMap(x => [x.vlan, ...(x.tagged ?? [])]).filter(Boolean));
    return used.size ? row('VLANs', h('span', {class: 'vtags'}, [...used].sort((a, b) => a - b).map(vlanTag))) : null;
  }
  if (c.passive) return null;
  const links = portsOf(c).map(p => linkVlan(S.objects, id, p)).filter(Boolean);
  if (!links.length) return null;
  const l = links[0];
  return row('VLAN', h('span', {class: 'vtags'}, vlanTag(l.vlan), l.tagged.length ? [h('small', {}, ' tagged '), l.tagged.map(vlanTag)] : null),
    h('small', {class: 'muted'}, ` über ${S.objects.get(l.dev)?.name} ${l.port}`));
}

// ---------- Ports einstellen ----------
const clean = c => Object.fromEntries(Object.entries(c).filter(([k, v]) =>
  v != null && v !== '' && !(k === 'vlan' && v === 1) && !(Array.isArray(v) && !v.length)));
const compact = all => { const r = Object.fromEntries(Object.entries(all).filter(([, c]) => Object.keys(c).length)); return Object.keys(r).length ? r : null; };
function setPorts(id, ports, patch) {
  const d = S.objects.get(id), all = {...(d.portCfg ?? {})};
  for (const p of ports) all[p] = clean({...portCfg(d, p), ...patch});
  const next = compact(all);
  if (JSON.stringify(next) !== JSON.stringify(d.portCfg ?? null)) act([updateOp(id, {portCfg: next})]);
}
const vlanOptions = (cur, blank) => [
  blank ? h('option', {value: ''}, blank) : null,
  h('option', {value: 1, selected: cur === 1}, '1 Standard'),
  vlans(S.objects).map(([, v]) => h('option', {value: v.vid, selected: cur === v.vid}, `${v.vid} ${v.name}`)),
  cur && cur !== 1 && !vlanByVid(S.objects, cur) ? h('option', {value: cur, selected: true}, `${cur} (nicht angelegt)`) : null];

function renderDetail() {
  const dlg = $('dlg'), id = dlg.dataset.detail, d = S.objects.get(id);
  if (!d) return dlg.close();
  const c = catOf(d), ro = !!S.viewing, managed = c.vlans, ports = portsOf(c), use = portUse(S.objects, id);
  const focusKey = document.activeElement?.dataset?.k;
  const conn = (port, u) => {
    const o = u.cable[u.end === 'a' ? 'b' : 'a'];
    const t = trace(S.objects, id, port), end = t.at(-1), via = t.length > 2 && end.cid !== u.cid;
    return h('button', {type: 'button', class: 'conn-link', onclick: () => selectCable(u.cid), title: 'Kabel auswählen'},
      h('i', {class: 'sw line', style: `background:${cableColor(u.cable)}`}), h('b', {}, u.cable.name || 'Kabel'),
      h('span', {}, endLabel(S.objects, o)),
      via ? h('small', {}, `bis ${endLabel(S.objects, end)}`) : null,
      h('small', {}, `${num(cableLen(u.cable, S.objects), 1)} m`));
  };
  const rows = ports.map(p => {
    const cfg = portCfg(d, p), us = use.get(p) ?? [];
    return h('tr', {class: us.length ? '' : 'idle'},
      h('td', {class: 'pn'}, p),
      h('td', {}, h('input', {value: cfg.desc ?? '', readonly: ro, 'data-k': p + ':desc', 'aria-label': `Beschreibung Port ${p}`,
        placeholder: us.length ? '' : '–', onchange: e => setPorts(id, [p], {desc: e.target.value.trim()})})),
      managed ? h('td', {}, h('select', {disabled: ro, 'data-k': p + ':vlan', 'aria-label': `VLAN Port ${p}`,
        style: `--c:${vlanByVid(S.objects, cfg.vlan)?.color ?? 'transparent'}`,
        onchange: e => setPorts(id, [p], {vlan: Number(e.target.value)})}, vlanOptions(cfg.vlan ?? 1))) : null,
      managed ? h('td', {}, h('input', {value: (cfg.tagged ?? []).join(', '), readonly: ro, 'data-k': p + ':tagged', class: 'tagged',
        'aria-label': `Tagged VLANs Port ${p}`, placeholder: '–',
        onchange: run(e => setPorts(id, [p], {tagged: parseVids(e.target.value)}))})) : null,
      h('td', {}, us.map(u => conn(p, u))));
  });
  // Mehrere Ports auf einmal
  const bulk = managed && !ro ? h('div', {class: 'bulk'},
    h('label', {}, 'Ports', h('input', {id: 'bulkPorts', placeholder: 'z. B. 1-12, 24'})),
    h('label', {}, 'VLAN', h('select', {id: 'bulkVlan'}, vlanOptions(null, 'nicht ändern'))),
    h('label', {}, 'Tagged', h('input', {id: 'bulkTagged', placeholder: 'nicht ändern'})),
    h('button', {type: 'button', class: 'btn', onclick: run(() => {
      const ps = parsePorts($('bulkPorts').value, ports);
      if (!ps.length) throw new Error('Bitte Ports angeben, z. B. 1-12');
      const patch = {};
      if ($('bulkVlan').value) patch.vlan = Number($('bulkVlan').value);
      if ($('bulkTagged').value.trim()) patch.tagged = parseVids($('bulkTagged').value);
      if (!Object.keys(patch).length) throw new Error('VLAN oder Tagged wählen');
      setPorts(id, ps, patch);
      toast(`${ps.length} Ports eingestellt.`);
    })}, 'Zuweisen')) : null;
  const csv = () => downloadCsv(`ports-${d.name}`, [['Gerät', 'Port', 'Beschreibung', ...(managed ? ['VLAN', 'Tagged'] : []), 'Kabel', 'Gegenstelle', 'Endstelle'],
    ...ports.flatMap(p => {
      const cfg = portCfg(d, p), us = use.get(p) ?? [];
      const base = [d.name, p, cfg.desc ?? '', ...(managed ? [cfg.vlan ?? 1, (cfg.tagged ?? []).join(' ')] : [])];
      if (!us.length) return [[...base, '', '', '']];
      return us.map(u => {
        const o = u.cable[u.end === 'a' ? 'b' : 'a'], end = trace(S.objects, id, p).at(-1);
        return [...base, u.cable.name, endLabel(S.objects, o), end.cid !== u.cid ? endLabel(S.objects, end) : ''];
      });
    })]);
  // Enter springt wie in einer Tabelle eine Zeile tiefer (statt den Dialog zu schließen)
  const onkeydown = e => {
    if (e.key !== 'Enter' || !e.target.dataset.k) return;
    e.preventDefault();
    const [p, f] = e.target.dataset.k.split(':'), next = ports[ports.indexOf(p) + (e.shiftKey ? -1 : 1)];
    e.target.blur(); // löst change aus, speichert und zeichnet die Tabelle neu
    if (next) dlg.querySelector(`[data-k="${CSS.escape(next + ':' + f)}"]`)?.focus();
  };
  fill(dlg, h('form', {method: 'dialog', onkeydown},
    h('h2', {}, `${d.name}: Anschlüsse`),
    h('p', {}, ro ? 'Ältere Version, nur lesen.' : 'Freien Port anklicken, um ein Kabel einzustecken. Stecker auf einen freien Port ziehen, um umzustecken.'),
    panelFor(id, true),
    bulk,
    h('div', {class: 'port-table'}, h('table', {class: 'conn'},
      h('tr', {}, h('th', {}, 'Port'), h('th', {}, 'Beschreibung'), managed ? [h('th', {}, 'VLAN'), h('th', {}, 'Tagged')] : null, h('th', {}, 'Verbindung')),
      rows)),
    h('menu', {}, h('button', {value: 'cancel', class: 'btn'}, 'Schließen'),
      h('button', {type: 'button', class: 'btn ghost', onclick: csv}, 'Portliste als CSV'))));
  if (focusKey) dlg.querySelector(`[data-k="${CSS.escape(focusKey)}"]`)?.focus();
}
function openDetail(id) {
  const dlg = $('dlg');
  dlg.className = 'wide';
  dlg.dataset.detail = id;
  dlg.oncancel = null;
  dlg.onclose = () => { delete dlg.dataset.detail; dlg.className = ''; };
  renderDetail();
  dlg.showModal();
}
// Kabel einstecken: Port auf einem der Geräte wählen (beim Verlegen mit dem Kabel-Werkzeug)
function pickPort({devs, title, resolve}) {
  const dlg = $('dlg');
  let picked = null;
  dlg.className = 'wide';
  fill(dlg, h('form', {method: 'dialog'},
    h('h2', {}, title),
    h('p', {}, 'Klicke auf einen freien Port. Belegte Ports zeigen die Farbe ihres Kabels.'),
    devs.map(d => portPanel(d, {pick: true, big: true, onPick: port => { picked = {dev: d, port}; dlg.close(); }})),
    h('menu', {}, h('button', {value: 'cancel', class: 'btn'}, 'Abbrechen'))));
  dlg.oncancel = null;
  dlg.onclose = () => { dlg.className = ''; resolve(picked); };
  dlg.showModal();
}

const editHelp = () => h('p', {class: 'help'}, 'Punkte ziehen verschiebt sie, mit ', h('kbd', {}, 'Shift'),
  ' nur in der Höhe. Doppelklick auf die Linie fügt einen Punkt ein, Doppelklick auf einen Punkt entfernt ihn.');

function downloadCsv(base, lines) {
  const text = '\ufeff' + lines.map(l => l.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const a = h('a', {href: URL.createObjectURL(new Blob([text], {type: 'text/csv'})),
    download: `${base}-${S.plan ? S.plan.name.replace(/\W+/g, '-') : 'bestand'}.csv`});
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- Prüfung ----------
const LEVELS = {error: ['Fehler', 'bad'], warn: ['Warnungen', 'warn'], info: ['Hinweise', 'info']};
function renderChecks() {
  const list = checks(S.objects);
  if (!list.length) return [h('p', {class: 'sub'}, 'Keine Auffälligkeiten.'),
    h('p', {class: 'help'}, 'Geprüft werden Kupferlängen über 90 m, PoE-Versorgung von Access Points, Kameras und Telefonen, nicht angeschlossene Geräte und Dosen oder Patchfelder, die nur auf einer Seite verbunden sind.')];
  return Object.entries(LEVELS).map(([lv, [title, cls]]) => {
    const items = list.filter(x => x.level === lv);
    return items.length ? [h('h3', {}, title, h('small', {}, String(items.length))),
      h('ul', {class: 'checks'}, items.map(x => h('li', {class: cls},
        h('button', {onclick: () => { S.selId = x.id; tab = 'props'; scene.focus(x.id); emit(); }}, x.text))))] : null;
  });
}

function renderBom() {
  const changes = S.pending.length > 0 || !!S.viewing;
  const scope = changes ? S.bomScope : 'all';
  let rows, removed = [];
  if (scope === 'all') rows = bom(S.objects);
  else {
    rows = bom(S.objects, new Set([...S.diff].filter(([, s]) => s === 'new').map(([id]) => id)));
    removed = bom(S.removed.size ? new Map([...S.removed, ...S.objects]) : new Map(), new Set(S.removed.keys()));
  }
  const table = (list, cls = '') => h('table', {class: 'bom ' + cls}, [...Map.groupBy(list, r => r.group)].map(([g, rs]) => [
    h('tr', {class: 'g'}, h('th', {colspan: 2}, g)),
    rs.map(r => h('tr', {}, h('td', {}, r.name), h('td', {class: 'n'}, `${r.qty} ${r.unit}`)))]).flat());
  const csv = () => downloadCsv('stueckliste', [['Gruppe', 'Bezeichnung', 'Menge', 'Einheit'],
    ...rows.map(r => [r.group, r.name, r.qty, r.unit]),
    ...removed.map(r => ['Rückbau ' + r.group, r.name, r.qty, r.unit])]);
  // Kabelliste zum Beschriften: beide Enden, Durchverbindung, Länge
  const cableCsv = () => {
    const end = e => e.p ? ['offen', ''] : [S.objects.get(e.dev)?.name ?? '?', e.port];
    const far = e => {
      if (e.p) return '';
      const t = trace(S.objects, e.dev, e.port).at(-1);
      return t.dev === e.dev ? '' : t.p ? 'offen' : `${S.objects.get(t.dev)?.name} ${t.port}`;
    };
    const colorName = c => Object.entries(CABLE_COLORS).find(([, v]) => v === c.color)?.[0] ?? 'wie Typ';
    downloadCsv('kabelliste', [['Kabel', 'Typ', 'Farbe', 'Von', 'Port', 'Nach', 'Port', 'Länge m', 'Endstellen'],
      ...[...S.objects].filter(([, c]) => c.kind === 'cable').sort(([, a], [, b]) => (a.name ?? '').localeCompare(b.name ?? '', 'de', {numeric: true}))
        .map(([, c]) => [c.name, CABLES[c.type]?.name ?? c.type, colorName(c), ...end(c.a), ...end(c.b), num(cableLen(c, S.objects), 1),
          [far(c.a), far(c.b)].filter(Boolean).join(' / ')])]);
  };
  return [
    changes ? h('div', {class: 'seg'}, [['changes', S.viewing ? 'Diese Version' : 'Änderungen'], ['all', 'Gesamt']].map(([k, l]) =>
      h('button', {class: scope === k ? 'on' : '', onclick: () => { S.bomScope = k; emit(); }}, l))) : null,
    h('p', {class: 'sub'}, scope === 'all' ? 'Alles, was im angezeigten Stand vorhanden ist.'
      : 'Neu hinzukommendes Material. Geänderte Kabelwege sind nicht eingerechnet.'),
    rows.length ? table(rows) : h('p', {class: 'muted'}, scope === 'all' ? 'Noch nichts erfasst.' : 'Keine neuen Teile.'),
    removed.length ? [h('h3', {}, 'Rückbau'), table(removed, 'removed')] : null,
    rows.length ? h('button', {class: 'btn wide', onclick: csv}, 'Stückliste als CSV') : null,
    [...S.objects.values()].some(o => o.kind === 'cable') ? h('button', {class: 'btn wide', onclick: cableCsv,
      title: 'Alle Kabel mit beiden Enden und Länge, zum Beschriften'}, 'Kabelliste als CSV') : null,
  ];
}

function renderHistory() {
  if (!S.history.length) return [h('p', {class: 'muted'}, 'Noch keine Versionen. Die erste entsteht beim Speichern.')];
  const cur = S.viewing ?? (S.plan ? null : S.head);
  return [h('ol', {class: 'history'}, S.history.map(v => h('li', {class: v.id === cur ? 'on' : ''},
    h('button', {onclick: run(async () => {
      if (S.pending.length && !S.plan) return toast('Speichere oder verwirf zuerst die offenen Änderungen.', 'bad');
      await viewVersion(v.id);
    })},
    h('span', {class: 'vn'}, v.id), h('span', {class: 'vc'}, v.comment),
    h('small', {}, `${v.author}, ${ago(v.ts)}, ${v.count} Änderungen`)))))];
}

let panelKey = '';
function renderPanel() {
  for (const b of $('tabs').children) b.classList.toggle('on', b.dataset.t === tab);
  const issues = checks(S.objects).filter(x => x.level !== 'info');
  $('checkCount').textContent = issues.length || '';
  $('checkCount').className = 'count' + (issues.some(x => x.level === 'error') ? ' bad' : '');
  const key = tab + S.selId, panel = $('panel');
  if (panel.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON' && key === panelKey) return;
  panelKey = key;
  fill(panel, ...[tab === 'props' ? renderProps() : tab === 'bom' ? renderBom() : tab === 'checks' ? renderChecks() : renderHistory()].flat(3).filter(Boolean));
}

// ---------- Gesamtdarstellung ----------
let last = {};
function render() {
  if (last.view !== S.view || last.floor !== S.floorId) {
    if (last.view === 'topo' && S.view !== 'topo') resetTopology();
    scene.setView();
  } else scene.rebuild();
  last = {view: S.view, floor: S.floorId};
  renderHeader();
  renderCatalog();
  renderResults();
  renderStage();
  renderPanel();
}

subscribe((ev, data) => {
  if (ev === 'change') { render(); if ($('dlg').dataset.detail) renderDetail(); return; }
  if (ev === 'pickPort') return pickPort(data);
  if (ev === 'toast') return toast(data);
  if (ev === 'error') return toast(data, 'bad');
  if (ev === 'draft') return renderStage();
  if (ev === 'cursor') $('coords').textContent = `x ${num(data[0], 2)}   z ${num(data[2], 2)}   Höhe ${num(data[1] - floorById(S.floorId).elevation, 2)} m`;
  if (ev === 'login') run(async () => { await login(); await open(S.plan?.id ?? null); })();
});

// ---------- Verdrahtung ----------
fill($('views'), ...VIEWS.map(([v, name, key]) => h('button', {'data-v': v, title: `${name} (${key})`,
  onclick: () => setView(v)}, icon(v), h('span', {}, name))));
fill($('tabs'), ...[['props', 'Eigenschaften'], ['bom', 'Stückliste'], ['checks', 'Prüfung'], ['history', 'Historie']].map(([t, l]) =>
  h('button', {'data-t': t, onclick: () => { tab = t; renderPanel(); }}, l, t === 'checks' ? h('span', {class: 'count', id: 'checkCount'}) : null)));
$('undo').append(icon('undo'));
$('redo').append(icon('redo'));
$('undo').onclick = undo;
$('redo').onclick = redo;
$('primary').onclick = run(primary);
$('ws').onclick = e => { e.stopPropagation(); $('menu').hidden ? openMenu() : closeMenu(); };
document.addEventListener('click', e => { if (!$('menu').contains(e.target)) closeMenu(); });
$('user').onclick = run(async () => {
  if (S.auth) {
    const ok = await dialog({title: `Angemeldet als ${S.user}`, ok: 'Abmelden'});
    if (ok) { await api('/api/logout', {}); location.reload(); }
    return;
  }
  const v = await dialog({title: 'Dein Name', text: 'Wird bei Versionen und Planungen als Autor eingetragen.',
    fields: [{name: 'author', label: 'Name', value: author()}], ok: 'Übernehmen'});
  if (v) { localStorage.setItem('author', v.author); renderHeader(); }
});
$('searchIcon').append(icon('search'));
$('search').oninput = e => { query = e.target.value.trim(); renderResults(); };
$('search').onkeydown = e => {
  if (e.key === 'Enter') $('results').querySelector('button')?.click();
  if (e.key === 'Escape') { e.target.value = ''; query = ''; renderResults(); e.target.blur(); }
};

addEventListener('keydown', e => {
  const typing = e.target.matches('input, select, textarea') || $('dlg').open;
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (mod && k === 's') { e.preventDefault(); return run(primary)(); }
  if (mod && k === 'f') { e.preventDefault(); return $('search').focus(); }
  if (typing) return;
  if (scene.navMode() && !e.key.startsWith('Page')) return e.preventDefault(); // Tasten gehören der Drohne / dem Läufer
  if (!mod && scene.grabKey(e)) return e.preventDefault(); // G / X / Y / Z: Greifen wie in Blender
  if (mod && k === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && k === 'y') { e.preventDefault(); return redo(); }
  if (mod && k === 'd') { e.preventDefault(); return duplicate(); }
  if (mod) return;
  if (e.key === 'Escape') {
    if (scene.cancelDraft()) return;
    if (S.placing || S.tool !== 'select') return setTool('select');
    S.selId = null;
    return emit();
  }
  if (e.key === 'Enter') return scene.finishDraft();
  if (e.key === 'Backspace' && scene.undoDraftPoint()) return;
  if ((k === 'f' || e.code === 'NumpadDecimal') && S.selId) return scene.focus(S.selId); // vor Entf: ohne NumLock meldet Num , "Delete"
  if (e.key === 'Delete' || e.key === 'Backspace') return remove();
  if (e.key === 'PageUp' || e.key === 'PageDown') {
    const i = FLOORS.findIndex(f => f.id === S.floorId) + (e.key === 'PageUp' ? 1 : -1);
    if (FLOORS[i]) setFloor(FLOORS[i].id);
    return e.preventDefault();
  }
  const tool = TOOLS.find(t => t[2].toLowerCase() === k), viewKey = VIEWS.find(v => v[2] === k);
  if (tool) return setTool(tool[0]);
  if (viewKey) return setView(viewKey[0]);
  if (e.key === 'Home') return scene.focusAll();
  if (k === 'b') return toast(scene.toggleDof() ? 'Tiefenunschärfe an' : 'Tiefenunschärfe aus');
  if (k === 'r') return rotate(e.shiftKey ? -90 : 90);
  if (k === 'l') { S.labels = !S.labels; emit(); }
});
addEventListener('beforeunload', e => { if ((!S.plan && S.pending.length) || S.saving) e.preventDefault(); });

// ---------- Start ----------
scene.init($('scene'));
render();
run(async () => {
  const me = await api('/api/me');
  S.auth = me.auth;
  S.user = me.user;
  if (S.auth && !S.user) await login();
  await open(null);
  setInterval(run(async () => {
    if (document.hidden) return;
    const v = await poll();
    if (v) toast(`${v.author ?? 'Jemand'} hat Version ${v.id} gespeichert. Die Ansicht ist aktualisiert.`);
  }), 15000);
})();
