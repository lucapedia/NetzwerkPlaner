import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import {DatabaseSync} from 'node:sqlite';
import {scryptSync, randomBytes, timingSafeEqual} from 'node:crypto';
import {apply, conflict} from './public/ops.js';

const ROOT = import.meta.dirname;
const STATIC = [['/three/', path.join(ROOT, 'node_modules/three/')], ['/', path.join(ROOT, 'public/')]];
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
};
const bad = (msg, status = 400) => Object.assign(new Error(msg), {status});

// ---------- Datenbank ----------
export function openDb(file) {
  const db = new DatabaseSync(file);
  // ponytail: ops as JSON per version; separate operations table once per-object history must be queried in SQL
  db.exec(`
    CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY, parent INTEGER, author TEXT NOT NULL, ts TEXT NOT NULL,
      comment TEXT NOT NULL, ops TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS plans (id INTEGER PRIMARY KEY, name TEXT NOT NULL, author TEXT NOT NULL, base INTEGER NOT NULL,
      created TEXT NOT NULL, updated TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', version INTEGER, ops TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE IF NOT EXISTS users (name TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL);`);
  return db;
}

export const head = db => db.prepare('SELECT max(id) AS h FROM versions').get().h ?? 0;

export function stateAt(db, v) {
  const s = new Map();
  // ponytail: replays from version 1 every time; add a snapshots table when loading gets slow
  for (const r of db.prepare('SELECT ops FROM versions WHERE id <= ? ORDER BY id').iterate(v))
    for (const o of JSON.parse(r.ops)) apply(s, o);
  return s;
}

const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const str = (x, max) => typeof x === 'string' && x.trim() !== '' && x.length <= max;

function checkOps(ops, allowEmpty = false) {
  if (!Array.isArray(ops) || (!allowEmpty && !ops.length)) throw bad('Keine Änderungen');
  for (const o of ops) {
    const ok = isObj(o) && typeof o.id === 'string' && (
      (['create', 'delete'].includes(o.op) && isObj(o.obj)) || (o.op === 'update' && isObj(o.old) && isObj(o.new)));
    if (!ok) throw bad('Ungültige Operation');
  }
}

// Hängt Operationen als neue Bestandsversion an. Geprüft wird feldweise gegen den neuesten Stand,
// daher darf der Client auch auf einer älteren Version gearbeitet haben.
export function commit(db, author, comment, ops) {
  if (!str(author, 100)) throw bad('Name fehlt');
  if (!str(comment, 1000)) throw bad('Kommentar fehlt');
  checkOps(ops);
  const h = head(db), s = stateAt(db, h), conflicts = [];
  for (const o of ops) {
    const c = conflict(s, o);
    if (c) { conflicts.push(c); continue; }
    try { apply(s, o); } catch (e) { conflicts.push(e.message); }
  }
  if (conflicts.length) return {conflict: true, conflicts};
  db.prepare('INSERT INTO versions (parent, author, ts, comment, ops) VALUES (?, ?, ?, ?, ?)')
    .run(h || null, author.trim(), new Date().toISOString(), comment.trim(), JSON.stringify(ops));
  return {version: head(db)};
}

const getPlan = (db, id) => {
  const p = db.prepare('SELECT * FROM plans WHERE id = ?').get(id);
  if (!p) throw bad('Planung nicht gefunden', 404);
  return {...p, ops: JSON.parse(p.ops)};
};
export function createPlan(db, author, name) {
  if (!str(name, 200)) throw bad('Name der Planung fehlt');
  const now = new Date().toISOString();
  const r = db.prepare('INSERT INTO plans (name, author, base, created, updated) VALUES (?, ?, ?, ?, ?)')
    .run(name.trim(), author, head(db), now, now);
  return {id: Number(r.lastInsertRowid)};
}
export function savePlan(db, id, ops) {
  checkOps(ops, true);
  if (getPlan(db, id).status !== 'open') throw bad('Planung ist abgeschlossen');
  db.prepare('UPDATE plans SET ops = ?, updated = ? WHERE id = ?').run(JSON.stringify(ops), new Date().toISOString(), id);
  return {ok: true};
}
export function applyPlan(db, id, author, comment) {
  const p = getPlan(db, id);
  if (p.status !== 'open') throw bad('Planung ist abgeschlossen');
  const r = commit(db, author, comment, p.ops);
  if (!r.conflict) db.prepare("UPDATE plans SET status = 'done', version = ? WHERE id = ?").run(r.version, id);
  return r;
}

// ---------- Benutzer ----------
const hashPw = (pw, salt) => scryptSync(pw, salt, 64);
export function addUser(db, name, pw) {
  const salt = randomBytes(16).toString('hex');
  db.prepare('INSERT OR REPLACE INTO users (name, salt, hash) VALUES (?, ?, ?)').run(name, salt, hashPw(pw, salt).toString('hex'));
}
export function checkUser(db, name, pw) {
  const u = db.prepare('SELECT * FROM users WHERE name = ?').get(name);
  if (!u) { hashPw(pw, 'x'); return false; } // gleiche Laufzeit, egal ob der Name existiert
  return timingSafeEqual(hashPw(pw, u.salt), Buffer.from(u.hash, 'hex'));
}
const authEnabled = db => !!db.prepare('SELECT 1 FROM users LIMIT 1').get();
const sessions = new Map(); // ponytail: in memory, everyone logs in again after a server restart
const sessionUser = req => sessions.get(/(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1]);

// ---------- HTTP ----------
async function readBody(req) {
  let s = '';
  for await (const chunk of req) if ((s += chunk).length > 5e6) throw bad('Anfrage zu groß');
  try { return s ? JSON.parse(s) : {}; } catch { throw bad('Ungültiges JSON'); }
}

function serveStatic(p, res) {
  const [prefix, dir] = STATIC.find(([k]) => p.startsWith(k));
  const file = path.join(dir, decodeURIComponent(p.slice(prefix.length)) || 'index.html');
  if (!file.startsWith(dir)) return res.writeHead(403).end();
  fs.readFile(file, (err, data) => {
    if (err) return res.writeHead(404).end();
    // ponytail: no-cache ohne ETag lädt jedes Mal neu; reicht lokal, sonst ETag aus mtime ergänzen
    res.writeHead(200, {'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache'}).end(data);
  });
}

export function handler(db) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost'), p = url.pathname, m = req.method;
    const send = (status, data, headers = {}) =>
      res.writeHead(status, {'content-type': 'application/json', ...headers}).end(JSON.stringify(data));
    try {
      if (!p.startsWith('/api/')) {
        if (m !== 'GET') return send(405, {error: 'Methode nicht erlaubt'});
        return serveStatic(p, res);
      }
      const auth = authEnabled(db), user = sessionUser(req);
      if (p === '/api/me') return send(200, {auth, user: user ?? null});
      if (p === '/api/login' && m === 'POST') {
        const {name, password} = await readBody(req);
        if (!str(name, 100) || typeof password !== 'string' || !checkUser(db, name, password))
          throw bad('Name oder Passwort stimmt nicht', 401);
        const sid = randomBytes(32).toString('hex');
        sessions.set(sid, name);
        return send(200, {user: name}, {'set-cookie': `sid=${sid}; HttpOnly; SameSite=Strict; Path=/`});
      }
      if (p === '/api/logout' && m === 'POST') {
        sessions.delete(/sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1]);
        return send(200, {ok: true}, {'set-cookie': 'sid=; Max-Age=0; Path=/'});
      }
      if (auth && !user) throw bad('Bitte anmelden', 401);
      const body = m === 'POST' || m === 'PUT' ? await readBody(req) : {};
      const author = auth ? user : body.author; // ohne Benutzerverwaltung nennt der Client den Namen

      if (p === '/api/head') return send(200, {head: head(db)});
      if (p === '/api/state') {
        const v = url.searchParams.has('v') ? Number(url.searchParams.get('v')) : head(db);
        if (!Number.isInteger(v) || v < 0) throw bad('Ungültige Version');
        return send(200, {version: v, objects: Object.fromEntries(stateAt(db, v))});
      }
      if (p === '/api/versions' && m === 'GET')
        return send(200, db.prepare('SELECT id, author, ts, comment, json_array_length(ops) AS count FROM versions ORDER BY id DESC').all());
      if (p === '/api/versions' && m === 'POST') {
        const r = commit(db, author, body.comment, body.ops);
        return send(r.conflict ? 409 : 200, r);
      }
      let mt;
      if ((mt = /^\/api\/versions\/(\d+)$/.exec(p))) {
        const v = db.prepare('SELECT ops FROM versions WHERE id = ?').get(Number(mt[1]));
        if (!v) throw bad('Version nicht gefunden', 404);
        return send(200, {ops: JSON.parse(v.ops)});
      }
      if (p === '/api/plans' && m === 'GET')
        return send(200, db.prepare(`SELECT id, name, author, base, updated, json_array_length(ops) AS count
          FROM plans WHERE status = 'open' ORDER BY updated DESC`).all());
      if (p === '/api/plans' && m === 'POST') {
        if (!str(author, 100)) throw bad('Name fehlt');
        return send(200, createPlan(db, author.trim(), body.name));
      }
      if ((mt = /^\/api\/plans\/(\d+)(\/apply|\/discard)?$/.exec(p))) {
        const id = Number(mt[1]);
        if (!mt[2] && m === 'GET') return send(200, getPlan(db, id));
        if (!mt[2] && m === 'PUT') return send(200, savePlan(db, id, body.ops));
        if (mt[2] === '/apply' && m === 'POST') {
          const r = applyPlan(db, id, author, body.comment);
          return send(r.conflict ? 409 : 200, r);
        }
        if (mt[2] === '/discard' && m === 'POST') {
          getPlan(db, id);
          db.prepare("UPDATE plans SET status = 'discarded' WHERE id = ?").run(id);
          return send(200, {ok: true});
        }
      }
      send(404, {error: 'Unbekannte Adresse'});
    } catch (e) {
      send(e.status ?? 500, {error: e.message});
    }
  };
}

if (import.meta.main) {
  const db = openDb(process.env.DB || path.join(ROOT, 'netzplan.db'));
  const [cmd, name] = process.argv.slice(2);
  if (cmd === 'adduser') {
    if (!name) throw new Error('Aufruf: npm run adduser -- <name>');
    const rl = readline.createInterface({input: process.stdin, output: process.stdout});
    const pw = await rl.question(`Passwort für ${name}: `);
    rl.close();
    if (pw.length < 8) throw new Error('Passwort muss mindestens 8 Zeichen haben');
    addUser(db, name, pw);
    console.log(`Benutzer ${name} gespeichert. Ab jetzt ist die Anmeldung Pflicht.`);
  } else {
    const port = Number(process.env.PORT) || 8080, host = process.env.HOST || '127.0.0.1';
    if (host !== '127.0.0.1' && !authEnabled(db))
      console.warn('Achtung: Server ist im Netz erreichbar, aber es gibt keine Benutzer. Erst "npm run adduser -- <name>" ausführen.');
    http.createServer(handler(db)).listen(port, host, () => console.log(`NetzwerkPlaner läuft: http://localhost:${port}`));
  }
}
