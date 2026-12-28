// Web Push: encrypts a message for one browser (RFC 8291) and signs the request (VAPID, RFC 8292).
const utf8 = new TextEncoder();
export const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const ECDH = { name: 'ECDH', namedCurve: 'P-256' }, ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };

async function hkdf(salt, secret, info, length) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// sub is {p256dh, auth} as the browser gave them. "fixed" lets a test supply the key pair and salt.
export async function encrypt(sub, text, fixed) {
  const theirs = unb64(sub.p256dh), secret = unb64(sub.auth);
  const pair = fixed?.pair || await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  const salt = fixed?.salt || crypto.getRandomValues(new Uint8Array(16));
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, ECDH, false, []) }, pair.privateKey, 256));
  const seed = await hkdf(secret, shared, join(utf8.encode('WebPush: info\0'), theirs, ours), 32);
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, seed, utf8.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, seed, utf8.encode('Content-Encoding: nonce\0'), 12);
  // A 2 marks the last (and only) record.
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(utf8.encode(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, body);
}

export async function newKeys() {
  const pair = await crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify']);
  return { publicKey: b64(await crypto.subtle.exportKey('raw', pair.publicKey)), privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}

async function signature(keys, endpoint, contact) {
  const part = o => b64(utf8.encode(JSON.stringify(o)));
  const text = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact });
  const key = await crypto.subtle.importKey('jwk', keys.privateKey, ECDSA, false, ['sign']);
  return `vapid t=${text}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8.encode(text)))}, k=${keys.publicKey}`;
}

// Returns the push service's status: 201 or so is sent, 404 and 410 mean this browser is gone.
export async function send(device, message, keys, contact) {
  const r = await fetch(device.endpoint, {
    method: 'POST',
    headers: { authorization: await signature(keys, device.endpoint, contact), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'high' },
    body: await encrypt(device, JSON.stringify(message)),
  });
  await r.body?.cancel();
  return r.status;
}
