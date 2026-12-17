// Demo ohne Server (GitHub Pages): beantwortet die /api-Anfragen im Browser, wie server.js.
// Start ist demo-seed.json, Änderungen bleiben nur im localStorage dieses Browsers.
import {apply, conflict} from './ops.js';

const KEY = 'netzplaner-demo';
let db; // {versions: [...], plans: [...]}
const save = () => localStorage.setItem(KEY, JSON.stringify(db));
const now = () => new Date().toISOString();
const head = () => db.versions.length;
const err = (error, status = 400) => ({status, body: {error}});

function stateAt(v) {
  const s = new Map();
  for (const r of db.versions.slice(0, v)) for (const o of r.ops) apply(s, o);
  return s;
}
function commit(author, comment, ops) {
  if (!author?.trim()) return err('Name fehlt');
  if (!comment?.trim()) return err('Kommentar fehlt');
  if (!ops?.length) return err('Keine Änderungen');
  const s = stateAt(head()), conflicts = [];
  for (const o of ops) {
    const c = conflict(s, o);
    if (c) { conflicts.push(c); continue; }
    try { apply(s, o); } catch (e) { conflicts.push(e.message); }
  }
  if (conflicts.length) return {status: 409, body: {conflict: true, conflicts}};
  db.versions.push({id: head() + 1, parent: head() || null, author: author.trim(), ts: now(), comment: comment.trim(), ops});
  save();
  return {body: {version: head()}};
}

function route(path, body, method) {
  const url = new URL(path, location.href), p = url.pathname, m = method ?? (body === undefined ? 'GET' : 'POST');
  const plan = id => db.plans.find(x => x.id === id);
  let mt;
  if (p === '/api/me') return {body: {auth: false, user: null}};
  if (p === '/api/head') return {body: {head: head()}};
  if (p === '/api/state') {
    const v = url.searchParams.has('v') ? Number(url.searchParams.get('v')) : head();
    return {body: {version: v, objects: Object.fromEntries(stateAt(v))}};
  }
  if (p === '/api/versions' && m === 'GET')
    return {body: db.versions.map(({id, author, ts, comment, ops}) => ({id, author, ts, comment, count: ops.length})).reverse()};
  if (p === '/api/versions') return commit(body.author, body.comment, body.ops);
  if ((mt = /^\/api\/versions\/(\d+)$/.exec(p))) return {body: {ops: db.versions[mt[1] - 1]?.ops ?? []}};
  if (p === '/api/plans' && m === 'GET')
    return {body: db.plans.filter(x => x.status === 'open').map(({ops, ...x}) => ({...x, count: ops.length}))
      .sort((a, b) => b.updated.localeCompare(a.updated))};
  if (p === '/api/plans') {
    if (!body.author?.trim()) return err('Name fehlt');
    if (!body.name?.trim()) return err('Name der Planung fehlt');
    const id = Math.max(0, ...db.plans.map(x => x.id)) + 1;
    db.plans.push({id, name: body.name.trim(), author: body.author.trim(), base: head(), created: now(), updated: now(), status: 'open', ops: []});
    save();
    return {body: {id}};
  }
  if ((mt = /^\/api\/plans\/(\d+)(\/apply|\/discard)?$/.exec(p))) {
    const x = plan(Number(mt[1]));
    if (!x) return err('Planung nicht gefunden', 404);
    if (!mt[2] && m === 'GET') return {body: x};
    if (x.status !== 'open') return err('Planung ist abgeschlossen');
    if (!mt[2]) { x.ops = body.ops; x.updated = now(); save(); return {body: {ok: true}}; }
    if (mt[2] === '/discard') { x.status = 'discarded'; save(); return {body: {ok: true}}; }
    const r = commit(body.author, body.comment, x.ops);
    if (!r.status) { x.status = 'done'; x.version = r.body.version; save(); }
    return r;
  }
  return err('Unbekannte Adresse', 404);
}

export async function demoApi(path, body, method) {
  db ??= JSON.parse(localStorage.getItem(KEY) ?? 'null')
    ?? {versions: await (await fetch('demo-seed.json')).json(), plans: []};
  return route(path, structuredClone(body), method);
}
