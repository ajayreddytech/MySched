import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  setPersistence,
  indexedDBLocalPersistence,
} from 'firebase/auth';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  collection,
  doc,
  setDoc,
  deleteDoc,
  getDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  arrayUnion,
  arrayRemove,
  deleteField,
  getDocs,
  updateDoc,
  query,
  where,
  documentId,
} from 'firebase/firestore';
import { mergeDayDoc, SECOND_BOX_TAG } from './lib/schedule.js';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const configured = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId);

let auth = null;
let db = null;

if (configured) {
  const app = initializeApp(config);
  auth = getAuth(app);
  // Keep the sign-in session in IndexedDB rather than localStorage.
  setPersistence(auth, indexedDBLocalPersistence).catch((err) => console.error(err));
  // Firestore keeps an offline cache in IndexedDB and syncs it across devices.
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
}

/* ---------- Auth ---------- */

export function watchAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

export function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return signInWithPopup(auth, provider);
}

export function signOutUser() {
  return signOut(auth);
}

/* ---------- Schedules: users/{uid}/schedule/{name} ----------
 * Each weekday has its own document (sun, mon, … sat). Saving "All days", "Monday to Friday",
 * "Saturday and Sunday" or one weekday writes the matching documents.
 * Older documents are still read as fallbacks until a weekday has its own:
 * standard = Monday to Friday, saturday, sunday, and weekend (an older combined Saturday and Sunday). */

/** Document name for each weekday, indexed by JavaScript's getDay() (0 = Sunday). */
export const WEEKDAY_DOC = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function scheduleRef(uid, name) {
  return doc(db, 'users', uid, 'schedule', name);
}

/** Calls back with the items, or null when that schedule has not been saved yet. */
export function watchSchedule(uid, name, onData, onError) {
  return onSnapshot(
    scheduleRef(uid, name),
    (snap) => onData(snap.exists() ? snap.data().items || [] : null),
    onError,
  );
}

/** Watches the older schedule for one weekday (0 = Sunday … 6 = Saturday), used as a fallback. */
export function watchWeekday(uid, dow, onData, onError) {
  return watchSchedule(uid, WEEKDAY_DOC[dow], onData, onError);
}

/* ---------- Dated weekday versions: users/{uid}/weekly/{dow}_{from} ----------
 * A save writes a version that starts on a date. A day uses the latest version that starts on or
 * before it, so a save changes today and later days and leaves earlier days as they were. */

export function watchWeeklyVersions(uid, onData, onError) {
  return onSnapshot(
    collection(db, 'users', uid, 'weekly'),
    (snap) => onData(snap.docs.map((d) => d.data())),
    onError,
  );
}

/** Saves one weekday's schedule and its priorities from the given date key ('YYYY-MM-DD') onwards. */
export function saveWeekdayVersion(uid, dow, from, items, priorities = '') {
  return setDoc(doc(db, 'users', uid, 'weekly', `${dow}_${from}`), {
    dow, from, items, priorities, updatedAt: serverTimestamp(),
  });
}

/* ---------- Start date: users/{uid}/settings/schedule { startDate } ----------
 * The first day the schedule was used. Days before it have no data. */

function startRef(uid) {
  return doc(db, 'users', uid, 'settings', 'schedule');
}

/** Calls back with the start date key, or null when it has not been recorded yet. */
export function watchStartDate(uid, onData, onError) {
  return onSnapshot(
    startRef(uid),
    (snap) => onData(snap.exists() ? snap.data().startDate ?? null : null),
    onError,
  );
}

/** Records the start date, but only if none is recorded yet. */
export function ensureStartDate(uid, startDate) {
  const ref = startRef(uid);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists() || !snap.data().startDate) {
      tx.set(ref, { startDate, updatedAt: serverTimestamp() }, { merge: true });
    }
  });
}

export function watchStandard(uid, onData, onError) {
  return onSnapshot(
    scheduleRef(uid, 'standard'),
    (snap) => onData(snap.exists() ? snap.data().items || [] : []),
    onError,
  );
}

export function watchWeekend(uid, onData, onError) {
  return watchSchedule(uid, 'weekend', onData, onError);
}

export function watchSaturday(uid, onData, onError) {
  return watchSchedule(uid, 'saturday', onData, onError);
}

export function watchSunday(uid, onData, onError) {
  return watchSchedule(uid, 'sunday', onData, onError);
}

/* ---------- Day overrides: users/{uid}/days/{YYYY-MM-DD} ---------- */

function dayRef(uid, key) {
  return doc(db, 'users', uid, 'days', key);
}

export function watchDay(uid, key, onData, onError) {
  return onSnapshot(
    dayRef(uid, key),
    (snap) => onData(snap.exists() ? snap.data() : null),
    onError,
  );
}

/** Reads the current day document and merges the new rows into it, atomically. */
export function saveDayChanges(uid, key, mode, rows) {
  const ref = dayRef(uid, key);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.exists() ? snap.data() : null;
    const next = mergeDayDoc(existing, mode, rows);
    tx.set(ref, { ...next, updatedAt: serverTimestamp() });
  });
}

/** Reads one day's override once (used by the editor's special-day picker). */
export async function loadDay(uid, key) {
  const snap = await getDoc(dayRef(uid, key));
  return snap.exists() ? snap.data() : null;
}

/**
 * Replaces one whole day's tasks. Its priorities are written only when a list is given, so a task-only save
 * leaves the day's priorities exactly as they are.
 */
export function saveDayFull(uid, key, items, priorities) {
  const data = { mode: 'full', items, updatedAt: serverTimestamp() };
  if (priorities !== undefined) data.priorities = priorities;
  // Merged, so the other fields of the day are kept.
  return setDoc(dayRef(uid, key), data, { merge: true });
}

/**
 * Sets the priorities of one date from the "+" pop-up: the full list (edited, reordered, or added to). Only this
 * date changes; its tasks are kept. Older extras are folded in, so they are cleared.
 */
/**
 * Removes the date's own priorities from one date on, so a new weekly priority list shows on every day from that date.
 * The "+" extras and the day's tasks are kept; the extras stay between the separator lines.
 */
export async function clearDayPrioritiesFrom(uid, fromKey) {
  const snap = await getDocs(query(collection(db, 'users', uid, 'days'), where(documentId(), '>=', fromKey)));
  await Promise.all(snap.docs
    .filter((d) => d.data().priorities !== undefined)
    .map((d) => updateDoc(d.ref, { priorities: deleteField() })));
}

/**
 * Sets the extra priorities added for one date, from the "+" pop-up. They are kept apart from the day's own
 * priorities (set in Edit Schedules), so the schedule's priorities are not changed.
 */
export function saveDayExtras(uid, key, extras) {
  return setDoc(dayRef(uid, key), { extras, updatedAt: serverTimestamp() }, { merge: true });
}

/* ---------- Tag of the "+" priorities box: users/{uid}/settings/todayTag { label }. The same on every day. ---------- */

function todayTagRef(uid) {
  return doc(db, 'users', uid, 'settings', 'todayTag');
}

/** Calls back with the tag of the "+" box ('' when none is set). */
export function watchTodayTag(uid, onData, onError) {
  return onSnapshot(
    todayTagRef(uid),
    (snap) => onData(snap.exists() ? snap.data().label ?? '' : ''),
    onError,
  );
}

export function saveTodayTag(uid, label) {
  return setDoc(todayTagRef(uid), { label, updatedAt: serverTimestamp() });
}

/* ---------- Tag of the second box: users/{uid}/settings/secondBoxTag { label }. The same on every day. ---------- */

function secondTagRef(uid) {
  return doc(db, 'users', uid, 'settings', 'secondBoxTag');
}

/** Calls back with the tag of the second box (the default until one is set). */
export function watchSecondTag(uid, onData, onError) {
  return onSnapshot(
    secondTagRef(uid),
    (snap) => onData(snap.exists() ? snap.data().label ?? '' : SECOND_BOX_TAG),
    onError,
  );
}

export function saveSecondTag(uid, label) {
  return setDoc(secondTagRef(uid), { label, updatedAt: serverTimestamp() });
}

/** Sets only the day's own priorities (used when a box tag is changed on a day that has its own list). */
export function saveDayPriorities(uid, key, priorities) {
  return setDoc(dayRef(uid, key), { priorities, updatedAt: serverTimestamp() }, { merge: true });
}

export function deleteDayOverride(uid, key) {
  return deleteDoc(dayRef(uid, key));
}

/* ---------- Ticked day priorities: users/{uid}/checks/{YYYY-MM-DD} { done: [text, …] } ----------
 * Each entry is the text of a priority that is ticked off on that date. */

function checksRef(uid, key) {
  return doc(db, 'users', uid, 'checks', key);
}

/** Calls back with { done, notes }: the ticked priority texts and the ticked task notes for a date. */
export function watchChecks(uid, key, onData, onError) {
  return onSnapshot(
    checksRef(uid, key),
    (snap) => {
      const data = snap.exists() ? snap.data() : {};
      onData({ done: data.done || [], notes: data.notes || [] });
    },
    onError,
  );
}

/** Ticks or unticks one entry (a priority or a note) on a date. Atomic, so ticks from several devices do not overwrite each other. */
function setCheckEntry(uid, key, field, text, done) {
  return setDoc(
    checksRef(uid, key),
    { [field]: done ? arrayUnion(text) : arrayRemove(text), updatedAt: serverTimestamp() },
    { merge: true },
  );
}

export function setPriorityDone(uid, key, text, done) {
  return setCheckEntry(uid, key, 'done', text, done);
}

export function setNoteDone(uid, key, noteKey, done) {
  return setCheckEntry(uid, key, 'notes', noteKey, done);
}
