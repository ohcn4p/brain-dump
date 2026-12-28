// The reminder service. It keeps who has which phone and which reminders are waiting, and sends each one on time.
// Its address is public, so every request has to carry a Google login from the whiteboard, and the database itself
// is asked (with that same login) whether the person belongs to the board.
import { DurableObject } from 'cloudflare:workers';
import { newKeys, send } from './push.js';

const PROJECT = 'brain-dump-7e38b';
const SITE = 'https://ohcn4p.github.io';
const HOME = SITE + '/brain-dump/';
const HOUR = 3600e3, DAY = 24 * HOUR;
// Only the push services of real browsers, so nobody can point this service at another website.
const PUSH = /^https:\/\/([\w-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)\//;
const LIMIT = { waiting: 100, perHour: 60, devices: 6, ahead: 2 * 366 * DAY, perAlarm: 8 };

class Refusal extends Error { constructor(status, code) { super(code); this.status = status; } }
const need = (ok, code, status = 400) => { if (!ok) throw new Refusal(status, code); };
const isId = v => typeof v === 'string' && /^[\w-]{1,80}$/.test(v);
const isText = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;

/* ---------- who is asking ---------- */
let certs = { keys: [], until: 0 };
async function certFor(kid) {
  let jwk = certs.keys.find(k => k.kid === kid);
  if ((!jwk && certs.until < Date.now() + HOUR - 60e3) || certs.until < Date.now()) {
    const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
    need(r.ok, 'try-later', 503);
    certs = { keys: (await r.json()).keys, until: Date.now() + HOUR };
    jwk = certs.keys.find(k => k.kid === kid);
  }
  return jwk;
}
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const json = s => JSON.parse(new TextDecoder().decode(bytes(s)));

async function whoIs(request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  let head, claims, mark;
  const parts = token.split('.');
  need(parts.length === 3 && token.length < 8000, 'login', 401);
  try { head = json(parts[0]); claims = json(parts[1]); mark = bytes(parts[2]); } catch { need(false, 'login', 401); }
  need(head.alg === 'RS256', 'login', 401);
  const jwk = await certFor(head.kid);
  need(jwk, 'login', 401);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  need(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, mark, new TextEncoder().encode(parts[0] + '.' + parts[1])), 'login', 401);
  const now = Date.now() / 1000;
  need(claims.iss === 'https://securetoken.google.com/' + PROJECT && claims.aud === PROJECT && claims.sub
    && claims.exp > now && claims.iat < now + 60, 'login', 401);
  need(claims.email && claims.email_verified === true && claims.firebase?.sign_in_provider === 'google.com', 'login', 401);
  const email = claims.email.toLowerCase();
  return { email, name: String(claims.name || email.split('@')[0]).trim().split(/\s+/)[0].slice(0, 30), token };
}

// Everyone on a board. Reading it with the person's own login means the database decides whether they belong.
async function peopleOn(board, me) {
  need(isId(board), 'board');
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/boards/${board}`, { headers: { authorization: 'Bearer ' + me.token } });
  need(r.status < 500 && r.status !== 429, 'try-later', 503);
  need(r.ok, 'not-on-board', 403);
  const f = (await r.json()).fields || {};
  return [...new Set([f.ownerEmail?.stringValue, ...(f.members?.arrayValue?.values || []).map(v => v.stringValue)].filter(Boolean).map(e => e.toLowerCase()))];
}

/* ---------- requests ---------- */
const routes = {
  key: (_, __, store) => store.publicKey(),
  on: (b, me, store) => {
    const { endpoint, keys } = b.sub || {};
    need(isText(endpoint, 1000) && PUSH.test(endpoint) && isText(keys?.p256dh, 100) && isText(keys?.auth, 40), 'device');
    return store.addDevice(me.email, { endpoint, p256dh: keys.p256dh, auth: keys.auth });
  },
  off: (b, me, store) => { need(isText(b.endpoint, 1000), 'device'); return store.dropDevice(me.email, b.endpoint); },
  mute: (b, me, store) => store.mute(me.email, b.muted === true),
  list: async (b, me, store) => store.list(b.board, me.email, await peopleOn(b.board, me)),
  remind: async (b, me, store) => {
    const at = b.at == null ? 0 : b.at;
    need(isId(b.tile) && isText(b.text, 300) && isText(b.to, 200), 'reminder');
    need(at === 0 || (Number.isFinite(at) && at > Date.now() - DAY && at < Date.now() + LIMIT.ahead), 'time');
    const people = await peopleOn(b.board, me), to = b.to.toLowerCase();
    need(people.includes(to), 'not-on-board', 403);
    return store.remind({ board: b.board, tile: b.tile, text: b.text, sender: me.email, who: me.name, target: to, at });
  },
  // By id, or everything waiting for one tile (it was finished or deleted).
  cancel: async (b, me, store) => {
    need(isId(b.id) || isId(b.tile), 'reminder');
    return store.cancel(b.board, b.id || null, b.tile || null, await peopleOn(b.board, me));
  },
  // After someone was removed: forgets what was waiting for or from people who are no longer on the board.
  check: async (b, me, store) => store.check(b.board, await peopleOn(b.board, me)),
};

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname.slice(1);
    if (request.method === 'GET' && !path) return new Response('The Brain dump reminder service is running.');
    const headers = { 'access-control-allow-origin': SITE, vary: 'origin', 'cache-control': 'no-store' };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '86400' } });
    try {
      need(request.headers.get('origin') === SITE, 'origin', 403);
      need(request.method === 'POST' && Object.hasOwn(routes, path), 'not-found', 404);
      const text = await request.text();
      need(text.length < 5000, 'too-big', 413);
      const me = await whoIs(request);
      let body;
      try { body = JSON.parse(text || '{}'); } catch { body = null; }
      need(body && typeof body === 'object', 'body');
      const answer = await routes[path](body, me, env.REMINDERS.get(env.REMINDERS.idFromName('all')));
      need(!answer.error, answer.error, 429);
      return Response.json(answer, { headers });
    } catch (e) {
      if (!(e instanceof Refusal)) console.error(e.stack || e);
      return Response.json({ error: e instanceof Refusal ? e.message : 'broken' }, { status: e.status || 500, headers });
    }
  },
};

/* ---------- what is remembered, and sending on time ---------- */
export class Reminders extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS devices (endpoint TEXT PRIMARY KEY, email TEXT, p256dh TEXT, auth TEXT, at INTEGER);
        CREATE TABLE IF NOT EXISTS muted (email TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS opened (board TEXT, email TEXT, PRIMARY KEY (board, email));
        CREATE TABLE IF NOT EXISTS sent (sender TEXT, at INTEGER);
        CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, board TEXT, tile TEXT, text TEXT, sender TEXT, who TEXT, target TEXT, at INTEGER, due INTEGER, tries INTEGER DEFAULT 0);
        CREATE INDEX IF NOT EXISTS due ON reminders (due);`);
      // The signing keys are made here once and never leave Cloudflare.
      this.keys = await ctx.storage.get('keys');
      if (!this.keys) await ctx.storage.put('keys', this.keys = await newKeys());
    });
  }
  all(q, ...v) { return this.sql.exec(q, ...v).toArray(); }
  has(q, ...v) { return this.all(q, ...v).length > 0; }

  publicKey() { return { key: this.keys.publicKey }; }
  addDevice(email, d) {
    this.sql.exec('INSERT OR REPLACE INTO devices VALUES (?, ?, ?, ?, ?)', d.endpoint, email, d.p256dh, d.auth, Date.now());
    this.sql.exec('DELETE FROM devices WHERE email = ? AND endpoint NOT IN (SELECT endpoint FROM devices WHERE email = ? ORDER BY at DESC LIMIT ?)', email, email, LIMIT.devices);
    return this.state(email);
  }
  dropDevice(email, endpoint) {
    this.sql.exec('DELETE FROM devices WHERE endpoint = ? AND email = ?', endpoint, email);
    return this.state(email);
  }
  mute(email, on) {
    this.sql.exec(on ? 'INSERT OR IGNORE INTO muted VALUES (?)' : 'DELETE FROM muted WHERE email = ?', email);
    return this.state(email);
  }
  state(email) { return { devices: this.all('SELECT endpoint FROM devices WHERE email = ?', email).length, muted: this.has('SELECT 1 FROM muted WHERE email = ?', email) }; }
  // Someone counts as reachable on a board once they opened it themselves, so a stranger
  // can't invite a person to a board and then send to their phone.
  reach(board, email, me) {
    if (email !== me && !this.has('SELECT 1 FROM opened WHERE board = ? AND email = ?', board, email)) return 'off';
    const s = this.state(email);
    return s.muted ? 'muted' : s.devices ? 'on' : 'off';
  }

  list(board, me, people) {
    this.sql.exec('INSERT OR IGNORE INTO opened VALUES (?, ?)', board, me);
    return {
      ...this.state(me),
      people: Object.fromEntries(people.map(e => [e, this.reach(board, e, me)])),
      waiting: this.all('SELECT id, tile, sender, target, at FROM reminders WHERE board = ? AND (sender = ? OR target = ?) ORDER BY at', board, me, me),
    };
  }

  async remind(r) {
    const now = Date.now(), reach = this.reach(r.board, r.target, r.sender);
    this.sql.exec('DELETE FROM sent WHERE at < ?', now - HOUR);
    if (this.all('SELECT at FROM sent WHERE sender = ?', r.sender).length >= LIMIT.perHour) return { error: 'too-many' };
    if (this.all('SELECT id FROM reminders WHERE sender = ?', r.sender).length >= LIMIT.waiting) return { error: 'too-many' };
    // Sending now to someone who can't get it: say so instead of keeping it.
    if (r.at <= now && reach !== 'on') return { reach, id: null };
    this.sql.exec('INSERT INTO sent VALUES (?, ?)', r.sender, now);
    const id = crypto.randomUUID();
    this.sql.exec('INSERT INTO reminders (id, board, tile, text, sender, who, target, at, due) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, r.board, r.tile, r.text, r.sender, r.who, r.target, r.at || now, r.at || now);
    if (r.at > now) { await this.plan(); return { reach, id }; }
    const left = await this.deliver(this.all('SELECT * FROM reminders WHERE id = ?', id)[0]);
    await this.plan();
    return { reach: left ? 'late' : this.reach(r.board, r.target, r.sender), id: null };
  }
  async cancel(board, id, tile, people) {
    this.sql.exec('DELETE FROM reminders WHERE board = ? AND (id = ? OR tile = ?)', board, id, tile);
    this.check(board, people);
    await this.plan();
    return { ok: true };
  }
  check(board, people) {
    for (const r of this.all('SELECT id, sender, target FROM reminders WHERE board = ?', board)) if (!people.includes(r.sender) || !people.includes(r.target)) this.sql.exec('DELETE FROM reminders WHERE id = ?', r.id);
    for (const o of this.all('SELECT email FROM opened WHERE board = ?', board)) if (!people.includes(o.email)) this.sql.exec('DELETE FROM opened WHERE board = ? AND email = ?', board, o.email);
    return { ok: true };
  }

  // Sends one reminder to every phone and computer of that person. True means it is still waiting for another try.
  async deliver(r) {
    const { muted } = this.state(r.target);
    const devices = muted ? [] : this.all('SELECT * FROM devices WHERE email = ?', r.target);
    const mine = r.sender === r.target;
    const message = { title: mine ? 'Reminder' : r.who + ' reminded you', body: r.text, board: r.board, tile: r.tile, id: r.id };
    const results = await Promise.all(devices.map(async d => {
      const status = await send(d, message, this.keys, HOME).catch(() => 0);
      if (status === 404 || status === 410) this.sql.exec('DELETE FROM devices WHERE endpoint = ?', d.endpoint);
      return status;
    }));
    const busy = results.some(s => s === 0 || s === 429 || s >= 500);
    if (busy && !results.some(s => s >= 200 && s < 300) && r.tries < 5) {
      this.sql.exec('UPDATE reminders SET tries = tries + 1, due = ? WHERE id = ?', Date.now() + 60e3 * 2 ** r.tries, r.id);
      return true;
    }
    this.sql.exec('DELETE FROM reminders WHERE id = ?', r.id);
    return false;
  }
  async plan() {
    const [next] = this.all('SELECT MIN(due) AS due FROM reminders');
    if (next.due == null) await this.ctx.storage.deleteAlarm(); else await this.ctx.storage.setAlarm(Math.max(next.due, Date.now()));
  }
  async alarm() {
    // A few at a time: the free plan caps how many requests one run may make. plan() starts the next run right away.
    const due = this.all('SELECT * FROM reminders WHERE due <= ? ORDER BY due LIMIT ?', Date.now() + 1000, LIMIT.perAlarm);
    for (const r of due) if (this.has('SELECT 1 FROM reminders WHERE id = ?', r.id)) await this.deliver(r);
    await this.plan();
  }
}
