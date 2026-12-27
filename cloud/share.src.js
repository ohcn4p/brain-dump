// The online half: Google sign-in, and whiteboards that live in Firestore.
// index.html loads the built file (../share.js) in the web version. Build it with: npm run build
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, GoogleAuthProvider, signInWithPopup, signInWithCredential, signOut, onAuthStateChanged } from 'firebase/auth';
import {
  initializeFirestore, connectFirestoreEmulator, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, query, where, onSnapshot, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch,
  arrayUnion, arrayRemove, serverTimestamp, waitForPendingWrites, terminate, clearIndexedDbPersistence,
} from 'firebase/firestore';

// These values name the Firebase project. They aren't secret: firestore.rules decides who gets in.
const config = {
  apiKey: 'AIzaSyBKPICl-WIkekzuckXD2j8yKtb_izoEQK4',
  authDomain: 'brain-dump-7e38b.firebaseapp.com',
  projectId: EMULATOR ? 'demo-brain-dump' : 'brain-dump-7e38b',
  storageBucket: 'brain-dump-7e38b.firebasestorage.app',
  messagingSenderId: '71122067311',
  appId: '1:71122067311:web:2ee94995eefcc06f15929a',
};

const app = initializeApp(config);
const auth = getAuth(app);
// WebKit can hold back small pieces of a streamed answer, so in Safari (and every iPhone browser) a save would look stuck.
// Long polling ends each answer instead of streaming it.
const webkit = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Android/.test(navigator.userAgent);
const db = initializeFirestore(app, { ...(webkit ? { experimentalForceLongPolling: true } : {}), localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
if (EMULATOR) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8787);
}

const boardDoc = id => doc(db, 'boards', id);
const itemsOf = id => collection(db, 'boards', id, 'items');
const myEmail = () => auth.currentUser.email.toLowerCase();
const within = (promise, ms) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(Object.assign(Error('Timed out'), { code: 'timeout' })), ms))]);

/* ---------- signing in ---------- */
let stopLists = () => {};

// onUser gets {uid, email} or null. onLists gets every board this person owns or is invited to.
export function start({ onUser, onLists, onListError }) {
  onAuthStateChanged(auth, u => {
    stopLists();
    stopLists = () => {};
    onUser(u ? { uid: u.uid, email: u.email.toLowerCase() } : null);
    if (u) stopLists = watchLists(u, onLists, onListError);
  });
}
export const ready = () => auth.authStateReady();

// Call this straight from a click, or Safari blocks the Google window.
export function signIn() {
  const google = new GoogleAuthProvider();
  google.setCustomParameters({ prompt: 'select_account' });
  return signInWithPopup(auth, google);
}

// True once every edit made here has reached the database.
export const settled = ms => within(waitForPendingWrites(db), ms).then(() => true, () => false);

// Signs out and wipes the offline copy from this browser.
export async function leaveAccount() {
  stopLists();
  await signOut(auth);
  await terminate(db).catch(() => {});
  await clearIndexedDbPersistence(db).catch(() => {});
}

function watchLists(user, onLists, onError) {
  const parts = [null, null];
  const queries = [where('owner', '==', user.uid), where('members', 'array-contains', user.email.toLowerCase())];
  const stops = queries.map((q, i) => onSnapshot(query(collection(db, 'boards'), q), { includeMetadataChanges: true }, snap => {
    parts[i] = { sure: !snap.metadata.fromCache, docs: snap.docs.map(d => [d.id, d.data()]) };
    // "sure" means the server has answered, so a missing board is really gone.
    if (parts[0] && parts[1]) onLists({ boards: new Map([...parts[1].docs, ...parts[0].docs]), sure: parts[0].sure && parts[1].sure });
  }, onError));
  return () => stops.forEach(f => f());
}

/* ---------- one whiteboard ---------- */
export const newId = () => doc(collection(db, 'boards')).id;

// Items with a write on its way. Until it lands, what the listener says about them is older than what we have.
const flying = new Map();
const listeners = new Set();

// onItems gets a Map of id to {kind, data, by}, or null for a deleted one. The first call holds everything.
// An empty answer from the offline copy only counts when the board really is new here, or blank() says there's nothing to lose.
export function openBoard(id, { onMeta, onItems, onError, blank }) {
  const now = new Map();
  let first = true, over = false, fresh = false, idle = false;
  const stops = [];
  const stop = () => { over = true; listeners.delete(entry); stops.forEach(f => f()); };
  const fail = e => { if (!over) { stop(); onError(e.code || 'unknown'); } };
  const entry = { id, landed: ids => { if (!first && !over) onItems(new Map(ids.map(k => [k, now.get(k) || null])), false); } };
  const begin = () => { first = false; onItems(new Map(now), true); };
  listeners.add(entry);
  stops.push(onSnapshot(boardDoc(id), snap => { if (snap.exists()) { fresh = snap.metadata.hasPendingWrites; onMeta(snap.data()); if (first && idle && fresh) begin(); } else if (!snap.metadata.fromCache) fail({ code: 'not-found' }); }, fail));
  stops.push(onSnapshot(itemsOf(id), { includeMetadataChanges: true }, snap => {
    const changed = [];
    snap.docChanges().forEach(c => {
      changed.push(c.doc.id);
      if (c.type === 'removed') now.delete(c.doc.id); else now.set(c.doc.id, c.doc.data());
    });
    if (first) {
      if (snap.metadata.fromCache && !snap.size && !fresh && (navigator.onLine || !blank())) { idle = true; return; }
      begin();
    } else {
      const ids = changed.filter(k => !flying.has(id + '/' + k));
      if (ids.length) entry.landed(ids);
    }
  }, fail));
  return stop;
}

// sets is a list of [id, kind, data], dels a list of ids. Big changes go out in several batches.
export function write(id, sets, dels) {
  const by = myEmail(), jobs = [];
  const ops = [...sets.map(([k, kind, data]) => ({ k, size: data.length, run: b => b.set(doc(itemsOf(id), k), { kind, data, by, at: serverTimestamp() }) })),
    ...dels.map(k => ({ k, size: 0, run: b => b.delete(doc(itemsOf(id), k)) }))];
  for (let i = 0; i < ops.length;) {
    const batch = writeBatch(db), ids = [];
    for (let size = 0; i < ops.length && ids.length < 400 && (!ids.length || size + ops[i].size < 2e6); i++) {
      size += ops[i].size;
      ops[i].run(batch);
      ids.push(ops[i].k);
    }
    ids.forEach(k => flying.set(id + '/' + k, (flying.get(id + '/' + k) || 0) + 1));
    const landed = () => {
      const done = ids.filter(k => { const n = flying.get(id + '/' + k) - 1; if (n) flying.set(id + '/' + k, n); else flying.delete(id + '/' + k); return !n; });
      if (done.length) listeners.forEach(l => l.id === id && l.landed(done));
    };
    jobs.push(batch.commit().finally(landed));
  }
  return Promise.all(jobs);
}

const boardData = meta => ({ ...meta, owner: auth.currentUser.uid, ownerEmail: myEmail(), created: serverTimestamp(), updated: serverTimestamp() });
// A new board. Works offline: both parts wait in line, board first, because the rules need it to accept its items.
export const put = (id, meta, sets) => Promise.all([setDoc(boardDoc(id), boardData(meta)), write(id, sets, [])]);
// Copies a board into the account and returns only when the database has it all. Safe to repeat after an interruption.
export async function upload(id, meta, sets, exists) {
  let extra = [];
  if (exists) {
    const keep = new Set(sets.map(s => s[0]));
    extra = (await within(getDocs(itemsOf(id)), 20000)).docs.map(d => d.id).filter(k => !keep.has(k));
  } else await within(setDoc(boardDoc(id), boardData(meta)), 20000);
  await within(write(id, sets, extra), 60000);
}
export async function fetchBoard(id) {
  const [meta, items] = await within(Promise.all([getDoc(boardDoc(id)), getDocs(itemsOf(id))]), 15000);
  if (!meta.exists() || (items.metadata.fromCache && !items.size)) throw Object.assign(Error('Not available'), { code: 'unavailable' });
  return { meta: meta.data(), items: new Map(items.docs.map(d => [d.id, d.data()])) };
}
// Deletes a private board whose items are known. Works offline.
export const scrap = (id, ids) => Promise.all([write(id, [], ids), deleteDoc(boardDoc(id))]);
const change = (id, patch) => updateDoc(boardDoc(id), { ...patch, updated: serverTimestamp() });
export const setMeta = change;
export const invite = (id, email) => within(change(id, { members: arrayUnion(email) }), 20000);
export const uninvite = (id, email) => within(change(id, { members: arrayRemove(email) }), 20000);
export const onlyMe = id => within(change(id, { members: [] }), 20000);
export const leaveBoard = id => within(change(id, { members: arrayRemove(myEmail()) }), 20000);

// Everyone else loses access first. The board goes last, because the rules need it to allow deleting its items.
export async function destroy(id) {
  await within(change(id, { members: [] }), 20000);
  const all = await within(getDocs(itemsOf(id)), 20000);
  await within(write(id, [], all.docs.map(d => d.id)), 60000);
  await within(deleteDoc(boardDoc(id)), 20000);
}

// Only in the test build: signs in to the emulator without a Google window.
export const testSignIn = EMULATOR ? email => signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true }))) : null;
