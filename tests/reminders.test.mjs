// Runs the reminder service in Cloudflare's local runtime, with stand-ins for Google, the database and the phones.
// Needs the miniflare@4 package. Run: node tests/reminders.test.mjs
import { Miniflare } from 'miniflare';
import { webcrypto as wc, createECDH, createDecipheriv, hkdfSync, createPublicKey, verify } from 'node:crypto';
import { encrypt } from '../reminders/push.js';

let bad = 0;
const ok = (yes, name) => { console.log((yes ? 'ok   ' : 'FAIL ') + name); if (!yes) bad++; };
const b64 = b => Buffer.from(b).toString('base64url');
const SITE = 'https://ohcn4p.github.io';

// The worked example from RFC 8291, appendix A.
{
  const pub = Buffer.from('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', 'base64url');
  const jwk = { kty: 'EC', crv: 'P-256', x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)), d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' };
  const alg = { name: 'ECDH', namedCurve: 'P-256' };
  const pair = { privateKey: await wc.subtle.importKey('jwk', jwk, alg, true, ['deriveBits']), publicKey: await wc.subtle.importKey('raw', pub, alg, true, []) };
  const out = await encrypt({ p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, 'When I grow up, I want to be a watermelon', { pair, salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url') });
  ok(b64(out) === 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN', 'encryption matches the published example');
}

const rsa = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
const [google, forger] = await Promise.all([0, 1].map(() => wc.subtle.generateKey(rsa, true, ['sign', 'verify'])));
async function login(email, { key = google, alg = 'RS256', ...over } = {}) {
  const now = Math.floor(Date.now() / 1000), part = o => b64(JSON.stringify(o));
  const text = part({ alg, kid: 'k1' }) + '.' + part({ iss: 'https://securetoken.google.com/brain-dump-7e38b', aud: 'brain-dump-7e38b', sub: email, email, name: email.split('@')[0] + ' Long', email_verified: true, iat: now, exp: now + 3600, firebase: { sign_in_provider: 'google.com' }, ...over });
  return text + '.' + (alg === 'none' ? '' : b64(await wc.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, Buffer.from(text))));
}

const boards = { b1: ['ann@x.com', 'bo@x.com'], b2: ['eve@x.com', 'ann@x.com'] };
const phones = {}, inbox = [];
let trouble = 0;
function phone(name) {
  const e = createECDH('prime256v1'), auth = wc.getRandomValues(new Uint8Array(16));
  e.generateKeys();
  const endpoint = 'https://web.push.apple.com/' + name;
  phones[endpoint] = { name, e, auth };
  return { endpoint, keys: { p256dh: b64(e.getPublicKey()), auth: b64(auth) } };
}
function open({ e, auth }, body) {
  const salt = body.subarray(0, 16), theirs = body.subarray(21, 86), data = body.subarray(86);
  const seed = hkdfSync('sha256', e.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), e.getPublicKey(), theirs]), 32);
  const d = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', seed, salt, 'Content-Encoding: aes128gcm\0', 16)), Buffer.from(hkdfSync('sha256', seed, salt, 'Content-Encoding: nonce\0', 12)));
  d.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(data.subarray(0, -16)), d.final()]).subarray(0, -1).toString());
}
const signed = {};
async function outside(request) {
  const url = new URL(request.url);
  if (url.pathname.includes('/jwk/')) return Response.json({ keys: [{ ...await wc.subtle.exportKey('jwk', google.publicKey), kid: 'k1' }] });
  if (url.host === 'firestore.googleapis.com') {
    const people = boards[url.pathname.split('/').pop()], who = JSON.parse(Buffer.from(request.headers.get('authorization').split('.')[1], 'base64url')).email.toLowerCase();
    if (!people?.includes(who)) return Response.json({}, { status: 403 });
    return Response.json({ fields: { ownerEmail: { stringValue: people[0] }, members: { arrayValue: { values: people.slice(1).map(stringValue => ({ stringValue })) } } } });
  }
  const p = phones[request.url];
  if (!p || p.gone) return new Response('', { status: 410 });
  if (trouble) { trouble--; return new Response('', { status: 503 }); }
  const [, t, k] = request.headers.get('authorization').match(/^vapid t=(.+), k=(.+)$/), [h, c, s] = t.split('.'), raw = Buffer.from(k, 'base64url');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64(raw.subarray(1, 33)), y: b64(raw.subarray(33)) }, format: 'jwk' });
  Object.assign(signed, { good: verify('sha256', Buffer.from(h + '.' + c), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), k, ...JSON.parse(Buffer.from(c, 'base64url')) });
  inbox.push({ phone: p.name, ...open(p, Buffer.from(await request.arrayBuffer())) });
  return new Response('', { status: 201 });
}

const root = new URL('../reminders/', import.meta.url).pathname;
const mf = new Miniflare({ modules: true, modulesRoot: root, scriptPath: root + 'worker.js', modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }], compatibilityDate: '2026-06-01', durableObjects: { REMINDERS: { className: 'Reminders', useSQLite: true } }, outboundService: outside });
async function ask(path, who, body = {}, { origin = SITE, token } = {}) {
  const r = await mf.dispatchFetch('https://brain-dump.test/' + path, { method: 'POST', headers: { origin, authorization: 'Bearer ' + (token || await login(who)) }, body: JSON.stringify(body) });
  return { status: r.status, ...await r.json() };
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const soap = { board: 'b1', tile: 't1', text: 'Buy soap' };

// Who gets in
for (const [name, over] of [['a forged login', { key: forger }], ['an unsigned login', { alg: 'none' }], ['another project', { aud: 'other' }], ['an expired login', { exp: 5 }], ['an unconfirmed email', { email_verified: false }], ['a password login', { firebase: { sign_in_provider: 'password' } }]])
  ok((await ask('key', '', {}, { token: await login('ann@x.com', over) })).status === 401, name + ' is refused');
ok((await ask('key', 'ann@x.com', {}, { origin: 'https://evil.com' })).status === 403, 'another website is refused');
ok((await ask('key', 'ann@x.com')).key.length === 87, 'a real login gets the public key');
ok((await ask('constructor', 'ann@x.com')).status === 404, 'unknown requests are refused');

// Phones
ok((await ask('on', 'ann@x.com', { sub: { ...phone('x'), endpoint: 'https://evil.com/push.apple.com/' } })).status === 400, 'a made-up push address is refused');
const annPhone = phone('ann'), boPhone = phone('bo');
ok((await ask('on', 'Ann@x.com', { sub: annPhone })).devices === 1, 'a phone is added');

// Sending now
ok((await ask('remind', 'ann@x.com', { ...soap, to: 'bo@x.com' })).reach === 'off', 'says so when the other person has no phone yet');
await ask('on', 'bo@x.com', { sub: boPhone });
ok((await ask('remind', 'ann@x.com', { ...soap, to: 'bo@x.com' })).reach === 'off' && !inbox.length, 'nothing arrives before they opened the board');
ok((await ask('list', 'bo@x.com', { board: 'b1' })).people['ann@x.com'] === 'off', 'opening a board lists its people');
ok((await ask('remind', 'ann@x.com', { ...soap, to: 'bo@x.com' })).reach === 'on', 'sends now');
ok(inbox.length === 1 && inbox[0].phone === 'bo' && inbox[0].title === 'ann reminded you' && inbox[0].body === 'Buy soap' && inbox[0].tile === 't1', 'the phone can read it');
ok(signed.good && signed.aud === 'https://web.push.apple.com' && signed.sub.startsWith('https://') && signed.exp > Date.now() / 1000, 'it is signed the way Apple wants');
await ask('remind', 'ann@x.com', { ...soap, to: 'ann@x.com' });
ok(inbox[1]?.phone === 'ann' && inbox[1].title === 'Reminder', 'reminds yourself');

// Who may send to whom
ok((await ask('remind', 'eve@x.com', { ...soap, to: 'bo@x.com' })).status === 403, 'a stranger can\'t use the board');
ok((await ask('remind', 'ann@x.com', { ...soap, to: 'eve@x.com' })).status === 403, 'nobody can send to someone outside the board');
ok((await ask('remind', 'eve@x.com', { ...soap, board: 'b2', to: 'ann@x.com' })).reach === 'off' && inbox.length === 2, 'a stranger\'s invitation doesn\'t open your phone');
ok((await ask('list', 'eve@x.com', { board: 'b1' })).status === 403 && (await ask('cancel', 'eve@x.com', { board: 'b1', tile: 't1' })).status === 403, 'a stranger can\'t list or cancel');
ok((await ask('list', 'ann@x.com', { board: '../x' })).status === 400, 'an odd board name is refused');

// Mute
ok((await ask('mute', 'bo@x.com', { muted: true })).muted, 'mutes');
ok((await ask('remind', 'ann@x.com', { ...soap, to: 'bo@x.com' })).reach === 'muted' && inbox.length === 2, 'a muted person gets nothing, and the sender is told');
await ask('mute', 'bo@x.com', { muted: false });

// Later
const at = Date.now() + 1500;
const later = await ask('remind', 'ann@x.com', { ...soap, text: 'Later', to: 'bo@x.com', at });
const gone = await ask('remind', 'ann@x.com', { ...soap, tile: 't2', text: 'Cancelled', to: 'bo@x.com', at });
ok(later.id && (await ask('list', 'bo@x.com', { board: 'b1' })).waiting.length === 2, 'both people see what is waiting');
await ask('cancel', 'ann@x.com', { board: 'b1', tile: 't2' });
ok(inbox.length === 2, 'nothing is sent early');
await wait(2500);
ok(inbox.length === 3 && inbox[2].body === 'Later' && gone.id, 'the scheduled one arrives on time, the cancelled one doesn\'t');
ok(!(await ask('list', 'ann@x.com', { board: 'b1' })).waiting.length, 'then nothing is waiting');
ok((await ask('remind', 'ann@x.com', { ...soap, to: 'bo@x.com', at: Date.now() + 9e11 })).status === 400, 'a date years away is refused');

// Trouble
trouble = 1;
ok((await ask('remind', 'ann@x.com', { ...soap, to: 'bo@x.com' })).reach === 'late' && (await ask('list', 'ann@x.com', { board: 'b1' })).waiting.length === 1, 'a failed send is kept for another try');
await ask('cancel', 'ann@x.com', { board: 'b1', tile: 't1' });
phones[boPhone.endpoint].gone = true;
ok((await ask('remind', 'ann@x.com', { ...soap, to: 'bo@x.com' })).reach === 'off', 'a phone that is gone is forgotten');

// Removed people
await ask('on', 'bo@x.com', { sub: phone('bo2') });
await ask('remind', 'ann@x.com', { ...soap, text: 'Removed', to: 'bo@x.com', at: Date.now() + 1000 });
boards.b1 = ['ann@x.com'];
await ask('check', 'ann@x.com', { board: 'b1' });
await wait(1600);
ok(!inbox.some(m => m.body === 'Removed'), 'someone removed from the board gets nothing more');

let last;
for (let i = 0; i < 61; i++) last = await ask('remind', 'ann@x.com', { ...soap, to: 'ann@x.com' });
ok(last.status === 429 && last.error === 'too-many', 'too many in an hour are stopped');

await mf.dispose();
console.log(bad ? bad + ' FAILED' : 'ALL GOOD');
process.exit(bad ? 1 : 0);
