import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {openDb, commit, stateAt, head, createPlan, savePlan, applyPlan, addUser, checkUser} from './server.js';
import {apply, conflict} from './public/ops.js';
import {cableLen, trayProject, trayBetween, rackFits, rackFreeU, freePort, diffOf} from './public/model.js';

const dev = (over = {}) => ({kind: 'device', model: 'pc', name: 'PC-1', pos: [0, 0, 0], up: [0, 1, 0], floor: 'eg', ...over});

test('Versionen: Historie, feldweise Konflikte, ungültige Daten', () => {
  const db = openDb(':memory:');
  assert.deepEqual(commit(db, 'T', 'a', [{op: 'create', id: 'a', obj: dev()}]), {version: 1});
  assert.deepEqual(commit(db, 'T', 'b', [{op: 'update', id: 'a', old: {name: 'PC-1'}, new: {name: 'PC-Flur'}}]), {version: 2});
  assert.equal(stateAt(db, 1).get('a').name, 'PC-1');
  assert.equal(stateAt(db, 2).get('a').name, 'PC-Flur');
  // veralteter alter Wert → Konflikt, nichts gespeichert
  const r = commit(db, 'T', 'c', [{op: 'update', id: 'a', old: {name: 'PC-1'}, new: {name: 'X'}}]);
  assert.equal(r.conflict, true);
  assert.equal(head(db), 2);
  // anderes Feld darf trotzdem geändert werden
  assert.deepEqual(commit(db, 'T', 'd', [{op: 'update', id: 'a', old: {floor: 'eg'}, new: {floor: 'og1'}}]), {version: 3});
  assert.throws(() => commit(db, 'T', 'e', [{op: 'kaputt', id: 'a'}]), {status: 400});
  assert.throws(() => commit(db, '', 'e', [{op: 'delete', id: 'a', obj: {}}]), {status: 400});
});

test('Planungen: auf altem Stand angelegt, auf neuem umgesetzt', () => {
  const db = openDb(':memory:');
  commit(db, 'T', 'start', [{op: 'create', id: 'a', obj: dev()}]);
  const {id} = createPlan(db, 'T', 'Umbau');
  savePlan(db, id, [{op: 'create', id: 'b', obj: dev({name: 'PC-2'})}, {op: 'update', id: 'a', old: {name: 'PC-1'}, new: {name: 'PC-A'}}]);
  commit(db, 'T', 'parallel', [{op: 'update', id: 'a', old: {floor: 'eg'}, new: {floor: 'og1'}}]);
  assert.deepEqual(applyPlan(db, id, 'T', 'umgesetzt'), {version: 3});
  const s = stateAt(db, 3);
  assert.equal(s.get('a').name, 'PC-A');
  assert.equal(s.get('a').floor, 'og1');
  assert.ok(s.has('b'));
  assert.throws(() => applyPlan(db, id, 'T', 'nochmal'), {status: 400});
});

test('Benutzer: Passwort prüfen', () => {
  const db = openDb(':memory:');
  addUser(db, 'luca', 'geheim123');
  assert.equal(checkUser(db, 'luca', 'geheim123'), true);
  assert.equal(checkUser(db, 'luca', 'falsch'), false);
  assert.equal(checkUser(db, 'niemand', 'geheim123'), false);
});

test('Kabel: Länge über Trasse samt Zuschlag', () => {
  const objs = new Map([
    ['A', dev({model: 'rack42', pos: [0, 0, 0]})], ['B', dev({model: 'rack42', pos: [10, 0, 0]})],
    ['T', {kind: 'tray', points: [[0, 3, 0], [5, 3, 0], [5, 3, 5], [10, 3, 5]]}],
  ]);
  // A hoch zur Trasse (3 m), in der Trasse von t=0 bis t=15 (15 m), dann zu B (√(9+25))
  const c = {kind: 'cable', type: 'cat6a', a: {dev: 'A', port: '1'}, b: {dev: 'B', port: '1'}, via: [{tray: 'T', t: 0}, {tray: 'T', t: 15}]};
  assert.ok(Math.abs(cableLen(c, objs) - (3 + 15 + Math.sqrt(34) + 2)) < 1e-9);
  assert.deepEqual(trayBetween(objs.get('T').points, 15, 0), [[5, 3, 5], [5, 3, 0]]);
  assert.ok(Math.abs(trayProject(objs.get('T').points, [5, 3, 2]).t - 7) < 1e-9);
});

test('Rack und Ports: Platz und freie Anschlüsse', () => {
  const objs = new Map([
    ['R', dev({model: 'rack12', name: 'R1'})],
    ['S', dev({model: 'switch24', rack: 'R', u: 12})],
    ['P', dev({model: 'server', rack: 'R', u: 1})],
  ]);
  assert.equal(rackFits(objs, 'R', 12, 1), false);
  assert.equal(rackFits(objs, 'R', 2, 1), false);   // Server belegt HE 1–2
  assert.equal(rackFits(objs, 'R', 3, 1), true);
  assert.equal(rackFreeU(objs, 'R', 1), 11);
  objs.set('X', dev({model: 'outlet'}));
  objs.set('k1', {kind: 'cable', a: {dev: 'X', port: '1'}, b: {dev: 'S', port: '1'}, via: []});
  objs.set('k2', {kind: 'cable', a: {dev: 'X', port: '1'}, b: {dev: 'S', port: '2'}, via: []});
  assert.equal(freePort(objs, 'X'), '2'); // Dose: Port 1 vorn und hinten belegt
  assert.equal(freePort(objs, 'S'), '3');
});

test('Änderungsanzeige: neu, geändert, Rückbau', () => {
  const {diff, removed} = diffOf([
    {op: 'create', id: 'n', obj: {}}, {op: 'update', id: 'n', old: {}, new: {}},
    {op: 'update', id: 'c', old: {}, new: {}}, {op: 'delete', id: 'r', obj: {name: 'alt'}},
    {op: 'create', id: 'tmp', obj: {}}, {op: 'delete', id: 'tmp', obj: {}},
  ]);
  assert.deepEqual([...diff], [['n', 'new'], ['c', 'changed']]);
  assert.deepEqual([...removed.keys()], ['r']);
  const s = apply(new Map(), {op: 'create', id: 'a', obj: {name: 'x'}});
  assert.match(conflict(s, {op: 'update', id: 'a', old: {name: 'y'}, new: {name: 'z'}}), /name/);
});

test('Update eines bisher fehlenden Felds ist kein Konflikt', async () => {
  const {conflict} = await import('./public/ops.js');
  const st = new Map([['k', {kind: 'cable', name: 'K'}]]);
  assert.equal(conflict(st, {op: 'update', id: 'k', old: {color: null}, new: {color: '#fff'}}), null);
  assert.ok(conflict(st, {op: 'update', id: 'k', old: {name: 'X'}, new: {name: 'Y'}}));
});

test('Durchverbindung über Dose und Patchfeld, PoE-Prüfung', async () => {
  const {trace, checks} = await import('./public/model.js');
  const dev = (model, x = 0) => ({kind: 'device', model, name: model, pos: [x, 0, 0]});
  const cab = (a, pa, b, pb, len = 0) => ({kind: 'cable', name: a + b, type: 'cat6a', a: {dev: a, port: pa}, b: {dev: b, port: pb}, via: len ? [{p: [len, 0, 0]}] : []});
  const o = new Map(Object.entries({
    sw: dev('switch24'), s8: dev('switch8'), pf: dev('patch24'), d: dev('outlet'), ap: dev('ap'), ap2: dev('ap'), pc: dev('pc'),
    k1: cab('sw', '5', 'pf', '3'), k2: cab('pf', '3', 'd', '1'), k3: cab('d', '1', 'ap', '1'), k4: cab('s8', '1', 'ap2', '1', 60),
  }));
  assert.deepEqual(trace(o, 'ap', '1').map(x => x.dev), ['ap', 'd', 'pf', 'sw']);
  const c = checks(o);
  assert.ok(c.some(x => x.id === 'ap2' && x.level === 'warn'), 'AP an Switch ohne PoE');
  assert.ok(c.some(x => x.id === 'k4' && x.level === 'error'), 'Kabel über 90 m');
  assert.ok(c.some(x => x.id === 'pc' && x.level === 'info'), 'PC nicht angeschlossen');
  assert.ok(!c.some(x => x.id === 'ap'), 'AP über Patchfeld am PoE-Switch ist ok');
});

test('VLANs: Port-Einstellung, Durchverbindung, Prüfung', async () => {
  const {linkVlan, checks, parsePorts, parseVids, portsOf, CAT} = await import('./public/model.js');
  const o = new Map(Object.entries({
    v20: {kind: 'vlan', vid: 20, name: 'Gäste', color: '#000'},
    sw: {kind: 'device', model: 'switch24', name: 'SW', pos: [0, 0, 0], portCfg: {5: {vlan: 20}, 24: {vlan: 30}}},
    s2: {kind: 'device', model: 'switch8', name: 'SW2', pos: [0, 0, 0]},
    pf: {kind: 'device', model: 'patch24', name: 'PF', pos: [0, 0, 0]},
    pc: {kind: 'device', model: 'pc', name: 'PC', pos: [0, 0, 0]},
    k1: {kind: 'cable', type: 'patch', a: {dev: 'sw', port: '5'}, b: {dev: 'pf', port: '1'}, via: []},
    k2: {kind: 'cable', type: 'patch', a: {dev: 'pf', port: '1'}, b: {dev: 'pc', port: '1'}, via: []},
    k3: {kind: 'cable', type: 'patch', a: {dev: 'sw', port: '1'}, b: {dev: 's2', port: '1'}, via: []},
  }));
  o.get('s2').portCfg = {1: {vlan: 20}};
  assert.equal(linkVlan(o, 'pc', '1').vlan, 20);
  const c = checks(o).map(x => x.text).join('\n');
  assert.match(c, /VLAN 30 ist nicht angelegt/);
  assert.match(c, /untagged VLAN (1 gegen 20|20 gegen 1)/);
  assert.deepEqual(parsePorts('1-3, 5, SFP1', portsOf(CAT.switch24)), ['1', '2', '3', '5', 'SFP1']);
  assert.throws(() => parsePorts('30', portsOf(CAT.switch24)));
  assert.deepEqual(parseVids('20 10,10'), [10, 20]);
  assert.throws(() => parseVids('5000'));
});

test('Ports: Lage am Gerät und Drehung wie Three.js', async () => {
  const THREE = await import('three');
  const {orient, portLayout, catOf, cablePoints} = await import('./public/model.js');
  for (const up of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [0, 0, -1], [0.6, 0.8, 0]]) for (const rot of [0, 90, 37]) {
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...up))
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot * Math.PI / 180));
    const want = new THREE.Vector3(0.3, -0.2, 0.7).applyQuaternion(q).toArray(), got = orient({up, rot}, [0.3, -0.2, 0.7]);
    got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-9, `up ${up} rot ${rot}`));
  }
  // einstellbarer Switch: 24 Ports in zwei Reihen auf der Front, alle Ports auf dem Gehäuse
  const c = catOf({model: 'switch-u', ports: 24}), l = portLayout(c, c.size);
  assert.equal(c.name, 'Switch unmanaged 24 Port');
  assert.equal(l.size, 24);
  assert.equal(new Set([...l.values()].map(p => p.p[1])).size, 2);
  for (const {p} of l.values()) { assert.ok(Math.abs(p[0]) < c.size[0] / 2); assert.equal(p[2], c.size[2] / 2); }
  // Kabel beginnt an der Buchse, nicht in der Gerätemitte
  const objs = new Map([['s', dev({model: 'switch-u', ports: 8})], ['p', dev({pos: [3, 0, 0]})]]);
  const pts = cablePoints({a: {dev: 's', port: '1'}, b: {dev: 'p', port: '1'}, via: []}, objs);
  assert.equal(pts[0][2], catOf(objs.get('s')).size[2] / 2);
  assert.equal(pts.length, 4);
});

test('Autorouting: nimmt die Trasse statt der Luftlinie, offene Enden', async () => {
  const {autoRoute, cablePoints} = await import('./public/model.js');
  const objs = new Map([['T', {kind: 'tray', points: [[0, 3, 0], [10, 3, 0]]}], ['U', {kind: 'tray', points: [[10.3, 3, 0], [10.3, 3, 8]]}]]);
  // von unter dem Anfang der Trasse T bis unter das Ende von U: über T, Übergang zu U
  const via = autoRoute(objs, [0, 0, 0], [10.3, 0, 8]);
  assert.deepEqual(via.map(w => w.tray), ['T', 'T', 'U', 'U']);
  assert.equal(via[0].t, 0);
  assert.equal(via.at(-1).t, 8);
  // ohne Trassen in der Nähe: direkt
  assert.deepEqual(autoRoute(new Map(), [0, 0, 0], [1, 0, 0]), []);
  // offenes Ende: Kabel endet am Punkt
  const o = new Map([['p', dev({model: 'rack42'})]]);
  assert.deepEqual(cablePoints({a: {dev: 'p', port: '1'}, b: {p: [2, 1, 0]}, via: []}, o).at(-1), [2, 1, 0]);
});

test('Demo ohne Server: Startdaten, Version speichern, Planung umsetzen', async () => {
  const store = {};
  globalThis.localStorage = {getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; }};
  globalThis.location = {href: 'https://x.github.io/NetzwerkPlaner/'};
  globalThis.fetch = async () => ({json: async () => JSON.parse(fs.readFileSync('public/demo-seed.json', 'utf8'))});
  const {demoApi} = await import('./public/demo.js');
  const seed = (await demoApi('/api/state')).body;
  assert.equal(seed.version, 1);
  assert.ok(Object.values(seed.objects).some(o => o.name === 'RACK-1'));
  const add = [{op: 'create', id: 'demo-x', obj: dev({name: 'PC-X'})}];
  assert.deepEqual((await demoApi('/api/versions', {author: 'T', comment: 'x', ops: add})).body, {version: 2});
  const {id} = (await demoApi('/api/plans', {author: 'T', name: 'P'})).body;
  await demoApi(`/api/plans/${id}`, {ops: [{op: 'update', id: 'demo-x', old: {name: 'PC-X'}, new: {name: 'PC-Y'}}]}, 'PUT');
  assert.deepEqual((await demoApi(`/api/plans/${id}/apply`, {author: 'T', comment: 'y'})).body, {version: 3});
  assert.equal((await demoApi('/api/state')).body.objects['demo-x'].name, 'PC-Y');
  assert.equal((await demoApi('/api/versions', {author: 'T', comment: 'z', ops: add})).status, 409);
  assert.equal(JSON.parse(store['netzplaner-demo']).versions.length, 3);
});
