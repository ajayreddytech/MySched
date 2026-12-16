import './styles.css';
import {
  configured,
  watchAuth,
  signInWithGoogle,
  signOutUser,
  watchStandard,
  watchWeekend,
  watchSaturday,
  watchSunday,
  watchWeekday,
  watchWeeklyVersions,
  watchStartDate,
  ensureStartDate,
  watchDay,
  watchChecks,
  setPriorityDone,
  setNoteDone,
  saveWeekdayVersion,
  saveDayChanges,
  saveDayFull,
  saveDayExtras,
  watchTodayTag,
  saveTodayTag,
  watchSecondTag,
  saveSecondTag,
  saveDayPriorities,
  clearDayPrioritiesFrom,
  loadDay,
} from './firebase.js';
import { parseSpeech } from './lib/parser.js';
import { formatNotes } from './lib/text.js';
import { parseStructured, looksStructured, describeWrites, aiInstructions } from './lib/plan.js';
import {
  resolveDay,
  applyChanges,
  sortItems,
  findOverlaps,
  pickItem,
  pickPriorities,
  PRIORITY_RULE,
  EXTRAS_MARK,
  TODAY_MARK,
  isRule,
  ruleLabel,
  savedBoxIndex,
  setSegmentLabel,
  isTodayBox,
  isSecondBox,
  SECOND_BOX_TAG,
  cleanTag,
  mergeDayDoc,
  pickChange,
  scheduleVersionFor,
  versionFor,
  WEEKDAY_GROUPS,
  WEEKDAY_NAMES,
} from './lib/schedule.js';
import {
  dateKey,
  parseDateKey,
  addDays,
  startOfDay,
  formatTime,
  formatDayLong,
  formatDayShort,
  formatDayMonth,
  formatWeekday,
  isValidHHMM,
  isValidDateKey,
  isToday,
  toMinutes,
  nextWeekdayOnOrAfter,
} from './lib/time.js';

const $ = (sel) => document.querySelector(sel);
const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

const app = $('#app');
const dialog = $('#review');
const captureDialog = $('#capture');
const authSlot = $('#auth-slot');
const menuEl = $('#menu');
const menuPanel = $('#menu-panel');
const menuBtn = $('#menu-btn');
const toastEl = $('#toast');
const listeningBar = $('#listening');
const listeningText = $('#listening-text');
const SpeechAPI = window.SpeechRecognition || window.webkitSpeechRecognition;

const MIC_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"/></svg>`;
const PLUS_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2Z"/></svg>`;
const GRIP_ICON =`<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 4h2v2H9zm4 0h2v2h-2zM9 9h2v2H9zm4 0h2v2h-2zM9 14h2v2H9zm4 0h2v2h-2zM9 19h2v2H9zm4 0h2v2h-2z"/></svg>`;
const TRASH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 3h6l1 2h4v2H4V5h4l1-2Zm-2 6h10l-1 11a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2L7 9Zm3 2v7h2v-7h-2Zm4 0v7h2v-7h-2Z"/></svg>`;
const COPY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1Zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16H8V7h11v14Z"/></svg>`;

// Must be declared before the boot code below, which calls render().

const state = {
  user: undefined, // undefined = checking, null = signed out, object = signed in
  standard: null, // null = loading; older Monday to Friday schedule (fallback) as an array of items
  weekend: undefined, // older combined Saturday and Sunday schedule: undefined = loading; null = none; array = items
  saturday: undefined, // older Saturday schedule: undefined = loading; null = not saved yet; array = items
  sunday: undefined, // older Sunday schedule, same as saturday
  // Older per-weekday schedules, keyed by getDay() (0 = Sunday): undefined = loading; null = not saved; array = items
  weekly: {},
  versions: undefined, // dated weekday schedules: undefined = loading; array of { dow, from, items }
  startDate: undefined, // first day the schedule was used ('YYYY-MM-DD'): undefined = loading
  dayDoc: undefined, // undefined = loading; null = no override; object = override
  todayTag: '', // the tag of the "+" priorities box, the same on every day ('' = "Today's")
  unsubTodayTag: null,
  secondTag: SECOND_BOX_TAG, // the tag of the second box, the same on every day
  unsubSecondTag: null,
  checked: [], // texts of the day priorities ticked off on the viewed date (synced across devices)
  checkedNotes: [], // keys ("start|note") of the task notes ticked off on the viewed date (synced)
  addPriorities: null, // the day priorities pop-up: { rows, text }; null = closed
  unsubChecks: null,
  viewDate: startOfDay(),
  unsubStandard: null,
  unsubWeekend: null,
  unsubSaturday: null,
  unsubSunday: null,
  unsubWeekly: [],
  unsubVersions: null,
  unsubStart: null,
  unsubDay: null,
  recognizer: null,
  draft: null, // review dialog state
  edit: null, // in-place editor state while editing a day
  capture: null, // add dialog state: { text }
  busy: false,
};

/* ---------- Boot ---------- */

if (!configured) {
  app.innerHTML = setupHTML();
} else {
  watchAuth((user) => {
    state.user = user;
    subscribe();
    render();
  });
  render();
  // Refresh the "now" highlight once a minute.
  setInterval(() => {
    if (state.user && isToday(state.viewDate)) render();
  }, 60_000);
}

/* ---------- Subscriptions (live sync across devices) ---------- */

function subscribe() {
  state.unsubStandard?.();
  state.unsubWeekend?.();
  state.unsubSaturday?.();
  state.unsubSunday?.();
  state.unsubWeekly.forEach((unsub) => unsub());
  state.unsubVersions?.();
  state.unsubStart?.();
  state.unsubDay?.();
  state.unsubTodayTag?.();
  state.unsubSecondTag?.();
  state.unsubChecks?.();
  state.standard = null;
  state.weekend = undefined;
  state.saturday = undefined;
  state.sunday = undefined;
  state.weekly = {};
  state.versions = undefined;
  state.startDate = undefined;
  state.dayDoc = undefined;
  state.unsubStandard = null;
  state.unsubWeekend = null;
  state.unsubSaturday = null;
  state.unsubSunday = null;
  state.unsubWeekly = [];
  state.unsubVersions = null;
  state.unsubStart = null;
  state.unsubTodayTag = null;
  state.todayTag = '';
  state.unsubSecondTag = null;
  state.secondTag = SECOND_BOX_TAG;
  state.unsubDay = null;
  if (!state.user) return;
  state.unsubStandard = watchStandard(
    state.user.uid,
    (items) => { state.standard = items; render(); },
    fail,
  );
  state.unsubWeekend = watchWeekend(
    state.user.uid,
    (items) => { state.weekend = items; render(); },
    fail,
  );
  state.unsubSaturday = watchSaturday(
    state.user.uid,
    (items) => { state.saturday = items; render(); },
    fail,
  );
  state.unsubSunday = watchSunday(
    state.user.uid,
    (items) => { state.sunday = items; render(); },
    fail,
  );
  for (let dow = 0; dow < 7; dow++) {
    state.unsubWeekly.push(watchWeekday(
      state.user.uid,
      dow,
      (items) => { state.weekly[dow] = items; render(); },
      fail,
    ));
  }
  state.unsubVersions = watchWeeklyVersions(
    state.user.uid,
    (versions) => { state.versions = versions; render(); },
    fail,
  );
  state.unsubTodayTag = watchTodayTag(
    state.user.uid,
    (label) => { state.todayTag = label; render(); },
    fail,
  );
  state.unsubSecondTag = watchSecondTag(
    state.user.uid,
    (label) => { state.secondTag = label; render(); },
    fail,
  );
  state.unsubStart = watchStartDate(
    state.user.uid,
    (startDate) => {
      if (startDate) {
        state.startDate = startDate;
      } else {
        // First use: today is the start date. It is recorded once and never changed.
        ensureStartDate(state.user.uid, todayKey()).catch(fail);
      }
      render();
    },
    fail,
  );
  subscribeDay();
}

const todayKey = () => dateKey(startOfDay());
const PAST_DAY_MESSAGE = 'Past days cannot be changed. Pick today or a later day.';

/** True for a day before the start date: those days have no data. */
const isBeforeStart = (date) => Boolean(state.startDate) && dateKey(date) < state.startDate;

/**
 * The standard schedule for one weekday (0 = Sunday) on a date. A dated version wins; otherwise the
 * older schedules are used: Saturday and Sunday fall back to the older weekend one, then Monday to Friday.
 */
function weekdaySchedule(dow, date = startOfDay()) {
  const version = scheduleVersionFor(state.versions || [], dow, dateKey(date));
  if (version) return version;
  if (state.weekly[dow]) return state.weekly[dow];
  if (dow === 6) return state.saturday ?? state.weekend ?? state.standard;
  if (dow === 0) return state.sunday ?? state.weekend ?? state.standard;
  return state.standard;
}

/** The standard schedule for a date. */
function baseFor(date) {
  return weekdaySchedule(date.getDay(), date);
}

/** The day priorities of a weekday on a date (its dated version's; '' when none). */
function weekdayPriorities(dow, date = startOfDay()) {
  return versionFor(state.versions || [], dow, dateKey(date))?.priorities ?? '';
}

/** The priorities a date starts from when it has no day priorities of its own. */
const basePriorities = (date) => weekdayPriorities(date.getDay(), date);

function scheduleLoading() {
  return state.standard === null || state.weekend === undefined
    || state.saturday === undefined || state.sunday === undefined || state.dayDoc === undefined
    || state.versions === undefined || state.startDate === undefined
    || WEEKDAY_GROUPS.all.days.some((dow) => state.weekly[dow] === undefined);
}

function subscribeDay() {
  state.unsubDay?.();
  state.unsubChecks?.();
  state.dayDoc = undefined;
  state.unsubDay = null;
  state.unsubChecks = null;
  state.checked = [];
  state.checkedNotes = [];
  if (!state.user) return;
  state.unsubDay = watchDay(
    state.user.uid,
    dateKey(state.viewDate),
    (doc) => { state.dayDoc = doc; render(); },
    fail,
  );
  state.unsubChecks = watchChecks(
    state.user.uid,
    dateKey(state.viewDate),
    ({ done, notes }) => { state.checked = done; state.checkedNotes = notes; render(); },
    fail,
  );
}

/* ---------- Rendering ---------- */

function render() {
  renderAuth();
  renderMain();
  renderMenuEditLabel();
}

function avatarHTML(u) {
  if (u.photoURL) return `<img src="${esc(u.photoURL)}" alt="" referrerpolicy="no-referrer" />`;
  const name = u.displayName || u.email || 'Account';
  return `<span>${esc(name.charAt(0).toUpperCase())}</span>`;
}

function renderAuth() {
  const u = state.user;
  document.body.classList.toggle('signed-in', Boolean(u));
  if (u === undefined) {
    authSlot.innerHTML = '';
  } else if (u === null) {
    authSlot.innerHTML = `<button class="link-btn" data-action="signin"><span class="long">Sign in with Google</span><span class="short">Sign in</span></button>`;
  } else {
    const name = u.displayName || u.email || 'Account';
    authSlot.innerHTML = `<button class="avatar-btn" data-action="signout" title="Sign out" aria-label="Signed in as ${esc(name)}. Click to sign out">${avatarHTML(u)}</button>`;
  }
  // Phone menu (the top bar shows it only on small screens): profile details at the top.
  const profile = $('#menu-profile');
  if (u) {
    const name = u.displayName || u.email || 'Account';
    const email = u.email && u.email !== name ? `<small>${esc(u.email)}</small>` : '';
    profile.innerHTML = `<span class="avatar">${avatarHTML(u)}</span><span class="menu-name"><strong>${esc(name)}</strong>${email}</span>`;
  } else {
    profile.innerHTML = '';
  }
}

function renderMain() {
  if (!configured) return;
  if (state.user === undefined) {
    app.innerHTML = `<p class="panel center">Loading…</p>`;
    return;
  }
  if (state.user === null) {
    app.innerHTML = heroHTML();
    return;
  }
  if (scheduleLoading()) {
    app.innerHTML = navHTML(null) + `<p class="panel center">Loading your schedule…</p>`;
    return;
  }
  if (state.edit) {
    app.innerHTML = navHTML(null) + editorHTML(state.edit);
    return;
  }
  if (isBeforeStart(state.viewDate)) {
    app.innerHTML = navHTML(null) + `<div class="panel center empty">No data is available.</div>`;
    return;
  }
  const day = resolveDay(baseFor(state.viewDate), state.dayDoc, basePriorities(state.viewDate), state.todayTag);
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  // The page is redrawn on every change; keep the pop-up's list where it was scrolled to.
  const scrollTop = app.querySelector('.today-rows')?.scrollTop ?? 0;
  app.innerHTML = navHTML(day) + prioritiesHTML(day.priorities, state.checked, state.secondTag)
    + timelineHTML(day.items, isToday(state.viewDate), nowMin, state.checkedNotes);
  const rows = app.querySelector('.today-rows');
  if (rows) rows.scrollTop = scrollTop;
}

/* ---------- In-place editor: all days, a group of days, one weekday, or one specific day ---------- */

// state.edit = { kind, date: 'YYYY-MM-DD', drafts, loading }
// kind: 'all' | 'weekdays' | 'weekends' (groups in WEEKDAY_GROUPS), 'dow:N' (one weekday, N = 0 Sunday … 6 Saturday),
// or 'day' (the specific date in e.date).
// A draft = { items, priorities, original, when, pickDate, pickMonth }: original is the normalised starting tasks and
// priorities, used to tell what changed; when is the chosen start option (see whenOptions) and pickDate / pickMonth
// hold its date or month.

const DOW_KINDS = WEEKDAY_NAMES.map((_, dow) => `dow:${dow}`);
// Monday first, as people usually read a week.
const WEEKDAY_KIND_ORDER = [1, 2, 3, 4, 5, 6, 0].map((dow) => `dow:${dow}`);
const KIND_LABEL = {
  all: WEEKDAY_GROUPS.all.label,
  weekdays: WEEKDAY_GROUPS.weekdays.label,
  weekends: WEEKDAY_GROUPS.weekends.label,
  ...Object.fromEntries(DOW_KINDS.map((k, dow) => [k, WEEKDAY_NAMES[dow]])),
};

/** Short chip labels for the schedule picker in the editor. */
const SHORT_CHIP_LABEL = {
  all: 'All',
  weekdays: 'Mon - Fri',
  weekends: 'Sat - Sun',
  ...Object.fromEntries(DOW_KINDS.map((k, dow) => [k, WEEKDAY_NAMES[dow].slice(0, 3)])),
};

/** The weekdays (getDay numbers) a weekly kind covers; null for a specific day. */
function kindDays(kind) {
  if (kind === 'day') return null;
  if (kind.startsWith('dow:')) return [Number(kind.slice(4))];
  return WEEKDAY_GROUPS[kind].days;
}

const draftKey = (e) => (e.kind === 'day' ? `day:${e.date}` : e.kind);
const currentDraft = () => (state.edit ? state.edit.drafts[draftKey(state.edit)] : null);
const normDraft = (items, priorities) => JSON.stringify({
  items: sortItems(items.map(pickItem)),
  priorities: pickPriorities(priorities),
});
const normItems = (items) => JSON.stringify(sortItems(items.map(pickItem)));
const makeDraft = (items, isDay = false, priorities = '') => ({
  items,
  priorities,
  original: normDraft(items, priorities),
  // Kept apart, so saving can write only the part that changed and leave the other part of each day as it is.
  originalItems: normItems(items),
  originalPriorities: pickPriorities(priorities),
  when: isDay ? 'once' : 'today',
  pickDate: todayKey(),
  pickMonth: todayKey().slice(0, 7),
});

/** Changes the chosen start option, or the date or month picked for it, of the open draft. */
function setDraftOption(patch) {
  const d = currentDraft();
  if (!d) return;
  Object.assign(d, patch);
  render();
}

/** The schedule a weekly kind starts from: its first weekday's schedule. */
function startingItems(kind) {
  return weekdaySchedule(kindDays(kind)[0]);
}

/** The priorities a weekly kind starts from: its first weekday's priorities. */
const startingPriorities = (kind) => weekdayPriorities(kindDays(kind)[0]);

function renderMenuEditLabel() {
  const label = $('#menu-edit-label');
  if (label) label.textContent = state.edit ? 'Save' : 'Edit';
}

/** Opens the editor (or saves if it is already open). */
function toggleEdit() {
  if (!state.user) return toast('Sign in with Google first.');
  if (state.edit) return saveEdit();
  if (scheduleLoading()) return toast('Still loading your schedule…');
  state.edit = { kind: 'all', date: dateKey(state.viewDate), drafts: {}, loading: null };
  ensureDraft();
  render();
}

function discardEdit() {
  state.edit = null;
  render();
  toast('Edits discarded.');
}

/** Makes sure the chosen schedule has a draft; a specific day is read from Firestore first. */
function ensureDraft() {
  const e = state.edit;
  if (!e) return;
  const key = draftKey(e);
  if (e.drafts[key]) return;
  if (e.kind === 'day') {
    loadDayDraft(e, key);
  } else {
    e.drafts[key] = makeDraft(startingItems(e.kind).map(pickItem), false, startingPriorities(e.kind));
  }
}

/**
 * The date key a changed draft starts from, or null when the choice has no date yet.
 * Weekly schedules start on a date; a picked date or month is never in the past, and for one
 * weekday it moves to the first matching weekday on or after that date.
 */
function startKeyFor(key, d) {
  const today = todayKey();
  const notPast = (k) => (k > today ? k : today);
  if (key.startsWith('day:')) {
    const date = key.slice(4);
    const dow = parseDateKey(date).getDay();
    if (d.when === 'onward') return date;
    if (d.when === 'date') return d.pickDate ? nextWeekdayOnOrAfter(notPast(d.pickDate), dow) : null;
    if (d.when === 'month') return d.pickMonth ? nextWeekdayOnOrAfter(notPast(`${d.pickMonth}-01`), dow) : null;
    return null; // 'once' saves that one day instead
  }
  if (d.when === 'today') return today;
  if (d.when === 'date') return d.pickDate ? notPast(d.pickDate) : null;
  if (d.when === 'month') return d.pickMonth ? notPast(`${d.pickMonth}-01`) : null;
  return null;
}

const isOnceDay = (key, d) => key.startsWith('day:') && d.when === 'once';

/** The start options offered for the open editor, with their pickers. Specific days and weekly schedules differ. */
function whenOptions(e, d) {
  if (e.kind !== 'day') {
    return [
      { value: 'today', title: 'Today', short: 'From Today On', hint: 'Changes this schedule from today. Earlier days keep what they had.' },
      {
        value: 'date',
        title: 'Date',
        short: 'From A Date You Pick',
        hint: 'Changes this schedule from the date you pick.',
        input: { type: 'date', field: 'pickDate', value: d.pickDate, min: todayKey(), label: 'Start date' },
      },
      {
        value: 'month',
        title: 'Month',
        short: 'From A Month You Pick',
        hint: 'Changes this schedule from the start of the month you pick (from today, if that month has begun).',
        input: { type: 'month', field: 'pickMonth', value: d.pickMonth, min: todayKey().slice(0, 7), label: 'Start month' },
      },
    ];
  }
  const day = parseDateKey(e.date);
  const name = WEEKDAY_NAMES[day.getDay()];
  const when = formatDayMonth(day);
  return [
    { value: 'once', title: `Only ${name}, ${when}`, hint: 'Changes only this one day. Other days keep their schedule.' },
    {
      value: 'onward',
      title: `Every ${name} from ${when} on`,
      hint: `Every ${name} from this date on uses this schedule. Earlier ${name}s keep what they had.`,
    },
    {
      value: 'date',
      title: `Every ${name} from a date I pick`,
      hint: `Starts on the first ${name} on or after the date you pick.`,
      input: { type: 'date', field: 'pickDate', value: d.pickDate, min: todayKey(), label: 'Start date' },
    },
    {
      value: 'month',
      title: `Every ${name} from a month I pick`,
      hint: `Starts on the first ${name} of the month you pick (from today, if that month has begun).`,
      input: { type: 'month', field: 'pickMonth', value: d.pickMonth, min: todayKey().slice(0, 7), label: 'Start month' },
    },
  ];
}

async function loadDayDraft(e, key) {
  if (!state.user || e.loading === key) return;
  e.loading = key;
  render();
  try {
    const dayDoc = await loadDay(state.user.uid, e.date);
    if (state.edit !== e) return; // editor was closed meanwhile
    const date = parseDateKey(e.date);
    const day = resolveDay(baseFor(date), dayDoc, basePriorities(date), state.todayTag);
    // The day's own priorities (not the extras added from the "+" pop-up), so saving here does not bake them in.
    e.drafts[key] = makeDraft(day.items.map(pickItem), true, dayDoc?.priorities ?? basePriorities(date));
  } catch (err) {
    fail(err);
  } finally {
    if (e.loading === key) e.loading = null;
    render();
  }
}

/**
 * The notes of one task in the editor: one row per line, with a grip and a delete icon on the right.
 */
function notesEditHTML(item, i) {
  const lines = item.description ? item.description.split('\n') : [];
  return `<div class="note-edit" role="group" aria-label="Task ${i + 1} notes">${lines
    .map((line, j) => {
      return `<div class="note-row"><input type="text" data-note-idx="${i}" data-note-line="${j}" value="${esc(line)}" placeholder="${j === 0 ? 'Notes (optional)' : ''}" aria-label="Task ${i + 1} note ${j + 1}" /><button type="button" class="icon-btn small note-grip" data-ngrip="${j}" data-nidx="${i}" aria-label="Drag to reorder note ${j + 1}" title="Drag to reorder">${GRIP_ICON}</button><button type="button" class="icon-btn small note-del" data-action="note-del" data-nidx="${i}" data-nline="${j}" aria-label="Delete note ${j + 1}" title="Delete">${TRASH_ICON}</button></div>`;
    })
    .join('')}</div>`;
}

/** Focuses one note line in the editor after it has been re-rendered. */
function focusNote(i, j) {
  app.querySelector(`[data-note-idx="${i}"][data-note-line="${j}"]`)?.focus();
}

function scheduleEditorHTML(title, items) {
  const rows = items.map((it, i) => `
    <li class="slot editing ed-task ed-c${i % 3}">
      <div class="time-edit ed-block ed-time" data-label="Time">
        <input type="time" data-idx="${i}" data-f="start" value="${esc(it.start)}" aria-label="Task ${i + 1} start time" />
        <span class="to">to</span>
        <input type="time" data-idx="${i}" data-f="end" value="${it.end && it.end !== it.start ? esc(it.end) : ''}" aria-label="Task ${i + 1} end time (leave blank for start only)" title="Leave blank for a start-only task" />
      </div>
      <div class="spine" aria-hidden="true"><span class="dot"></span></div>
      <article class="task edit-card">
        <div class="ed-block ed-title" data-label="Task">
          <button type="button" class="icon-btn small ed-act ed-del" data-action="edit-del" data-idx="${i}" aria-label="Remove task ${i + 1}" title="Remove task">${TRASH_ICON}</button>
          <input type="text" data-idx="${i}" data-f="title" value="${esc(it.title)}" placeholder="Task name" aria-label="Task ${i + 1} name" />
        </div>
        <div class="ed-block ed-subs" data-label="Subtasks">
          <button type="button" class="icon-btn small ed-act" data-action="subtask-add" data-idx="${i}" aria-label="Add subtask" title="Add subtask">${PLUS_ICON}</button>
          ${notesEditHTML(it, i)}
        </div>
      </article>
    </li>`).join('');
  return `
    <section class="schedule-edit panel" aria-label="${esc(title)}">
      <header class="schedule-edit-head">
        <h2>${esc(title)}</h2>
      </header>
      <ol class="timeline editing-list">
        ${rows || '<li class="empty center">No tasks yet. Add one below.</li>'}
      </ol>
      <button class="ghost" data-action="edit-add">+ Add task</button>
    </section>`;
}

/**
 * Drags one row of a list by its grip to a new place. Works with mouse and touch.
 * The rows move as a preview while dragging; on release the lines are saved in their new order.
 * read() returns the lines (or null when there is nothing to change); write(lines) saves them.
 */
function startLineDrag(e, grip, container, rowSelector, read, write) {
  if (e.button !== 0) return;
  const rowEls = [...container.querySelectorAll(`:scope > ${rowSelector}`)];
  // The row's own number: a priority's data-grip, or a subtask line's data-ngrip (data-nidx is the task, not the row).
  const from = Number(grip.dataset.grip ?? grip.dataset.ngrip);
  const mids = rowEls.map((r) => {
    const b = r.getBoundingClientRect();
    return b.top + b.height / 2;
  });
  const startY = e.clientY;
  let to = from;
  grip.setPointerCapture(e.pointerId);
  rowEls[from].classList.add('dragging');

  const onMove = (ev) => {
    const dy = ev.clientY - startY;
    const centre = mids[from] + dy;
    // The new position is the number of other rows now above the dragged row.
    to = rowEls.reduce((n, _, j) => n + (j !== from && mids[j] < centre ? 1 : 0), 0);
    rowEls.forEach((r, j) => {
      let shift = 0;
      if (j === from) shift = dy;
      else if (to > from && j > from && j <= to) shift = mids[j - 1] - mids[j];
      else if (to < from && j >= to && j < from) shift = mids[j + 1] - mids[j];
      r.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  };

  const onEnd = () => {
    grip.removeEventListener('pointermove', onMove);
    grip.removeEventListener('pointerup', onEnd);
    grip.removeEventListener('pointercancel', onEnd);
    const lines = read();
    if (!lines || to === from) {
      rowEls.forEach((r) => { r.style.transform = ''; r.classList.remove('dragging'); });
      return;
    }
    const [moved] = lines.splice(from, 1);
    lines.splice(to, 0, moved);
    write(lines);
    render();
  };

  grip.addEventListener('pointermove', onMove);
  grip.addEventListener('pointerup', onEnd);
  grip.addEventListener('pointercancel', onEnd);
}

/** Drags a day priority row (or separator line) by its grip. */
function startPriorityDrag(e, grip) {
  startLineDrag(e, grip, grip.closest('.prio-edit-list'), '.prio-row',
    () => {
      const d = currentDraft();
      return d ? (d.priorities ?? '').split('\n') : null;
    },
    (lines) => { currentDraft().priorities = lines.join('\n'); });
}

/** Drags a note line of one task by its grip. */
function startNoteDrag(e, grip) {
  const itemOf = () => currentDraft()?.items[Number(grip.dataset.nidx)];
  startLineDrag(e, grip, grip.closest('.note-edit'), '.note-row',
    () => {
      const item = itemOf();
      const lines = item ? (item.description ?? '').split('\n') : [];
      // The empty line at the end is not a real line, so it cannot be moved.
      return Number(grip.dataset.ngrip) < lines.length ? lines : null;
    },
    (lines) => { itemOf().description = lines.join('\n'); });
}

/** Adds a row (a priority or a separator line) to the open editor's day priorities. */
function addPriorityLine(line) {
  const d = currentDraft();
  if (!d) return;
  const lines = (d.priorities ?? '').split('\n');
  lines.push(line);
  d.priorities = lines.join('\n');
  render();
}

/**
 * The day priorities in the editor: one row per priority, like the checklist on the schedule page.
 * Rows are the lines of the draft's priorities; a "---" row is a separator line.
 */
function prioritiesEditHTML(priorities) {
  const rows = (priorities ?? '').split('\n').map((line, i) => (isRule(line)
    ? `
      <li class="prio-row rule-row">
        <span class="rule-line" aria-hidden="true"></span>
        <button type="button" class="icon-btn small prio-grip" data-grip="${i}" aria-label="Drag to reorder separator line" title="Drag to reorder">${GRIP_ICON}</button>
        <button type="button" class="icon-btn small prio-del" data-action="prio-del" data-pidx="${i}" aria-label="Delete separator line" title="Delete">${TRASH_ICON}</button>
      </li>`
    : line === EXTRAS_MARK
    ? `
      <li class="prio-row extras-row">
        <span class="extras-label">Day priorities go here</span>
        <button type="button" class="icon-btn small prio-grip" data-grip="${i}" aria-label="Drag to reorder day priorities marker" title="Drag to reorder">${GRIP_ICON}</button>
        <button type="button" class="icon-btn small prio-del" data-action="prio-del" data-pidx="${i}" aria-label="Delete day priorities marker" title="Delete">${TRASH_ICON}</button>
      </li>`
    : `
      <li class="prio-row">
        <input type="text" data-prio="${i}" value="${esc(line.replace(/^•\s?/, ''))}" placeholder="Priority" aria-label="Priority ${i + 1}" />
        <button type="button" class="icon-btn small prio-grip" data-grip="${i}" aria-label="Drag to reorder priority ${i + 1}" title="Drag to reorder">${GRIP_ICON}</button>
        <button type="button" class="icon-btn small prio-del" data-action="prio-del" data-pidx="${i}" aria-label="Delete priority ${i + 1}" title="Delete">${TRASH_ICON}</button>
      </li>`)).join('');
  return `
    <section class="schedule-edit panel priorities-edit" aria-label="Day priorities">
      <header class="schedule-edit-head">
        <h2>Day priorities</h2>
      </header>
      <ul class="prio-edit-list check-list shape-${DEFAULT_SHAPE}">${rows}</ul>
      <div class="prio-add">
        <button type="button" class="ghost" data-action="prio-add">+ Add priority</button>
        <button type="button" class="ghost" data-action="prio-rule">+ Separator line</button>
        <button type="button" class="ghost" data-action="prio-extras">+ Day priorities here</button>
      </div>
    </section>`;
}

/** The start-option cards for the open draft: a radio for each option, with its date or month picker when chosen. */
function whenHTML(e, d) {
  const start = startKeyFor(draftKey(e), d);
  const startText = start ? `Starts ${formatDayLong(parseDateKey(start))}.` : 'Pick a date first.';
  // Weekly schedules show short cards in one row: the long hint is left out, the chosen start is shown.
  const compact = e.kind !== 'day';
  const cards = whenOptions(e, d).map((o) => {
    const on = d.when === o.value;
    const picker = on && o.input
      ? `<input type="${o.input.type}" data-action="edit-pick" data-field="${o.input.field}" value="${esc(o.input.value)}" min="${o.input.min}" aria-label="${o.input.label}" />`
      : '';
    const note = on && o.input ? startText : (compact ? (o.short ?? '') : o.hint);
    return `
      <div class="when-card${on ? ' on' : ''}">
        <label class="when-pick">
          <input type="radio" name="when" value="${o.value}" data-action="edit-when" ${on ? 'checked' : ''} />
          <span><strong>${esc(o.title)}</strong><small>${esc(note)}</small></span>
        </label>
        ${picker}
      </div>`;
  }).join('');
  return `
    <p class="eyebrow">2 · When should it apply?</p>
    <div class="when-list${compact ? ' compact' : ''}" role="radiogroup" aria-label="When this applies">${cards}</div>`;
}

function editorHTML(e) {
  const isDay = e.kind === 'day';
  // Which schedule: chips, not a dropdown. Monday to Friday and the like come first, then each weekday.
  const kinds = ['all', 'weekdays', 'weekends', ...WEEKDAY_KIND_ORDER, 'day'];
  const chips = kinds.map((v) => {
    const label = v === 'day' ? 'Specific day' : (SHORT_CHIP_LABEL[v] ?? KIND_LABEL[v]);
    const on = e.kind === v;
    return `<button type="button" class="chip" data-action="edit-kind" data-value="${v}" aria-pressed="${on}">${label}</button>`;
  }).join('');
  const draft = currentDraft();
  let body;
  if (!draft) {
    body = `<p class="panel center empty">Loading…</p>`;
  } else {
    const title = isDay ? `Specific day: ${formatDayLong(parseDateKey(e.date))}` : KIND_LABEL[e.kind];
    body = prioritiesEditHTML(draft.priorities) + scheduleEditorHTML(title, draft.items);
  }
  return `
    <div class="editor-top">
      <button class="ghost" data-action="edit-discard">Discard</button>
      <button class="primary" data-action="edit-save">Save</button>
      <button type="button" class="ghost" data-action="edit-discard" aria-label="Close without saving" title="Close without saving">Close</button>
    </div>
    <section class="editor-bar panel">
      <div class="editor-speak">
        <button type="button" class="ghost" data-action="edit-speak" ${draft ? '' : 'disabled'}>${MIC_ICON}<span>Speak or type changes</span></button>
      </div>
      <div>
        <p class="eyebrow">1 · What to edit</p>
        <div class="scope-grid" role="group" aria-label="Schedule to edit">${chips}</div>
        ${isDay ? `
        <label class="field deadline-field day-pick">
          <span>Specific day</span>
          <input type="date" data-action="edit-date" value="${esc(e.date)}" aria-label="Specific day" />
        </label>` : ''}
      </div>
      ${draft ? whenHTML(e, draft) : ''}
    </section>
    ${body}
    <div class="editor-actions">
      <span class="spacer"></span>
      <button class="ghost" data-action="edit-discard">Discard</button>
      <button class="primary" data-action="edit-save">Save</button>
    </div>`;
}

function editErrors(items, label) {
  const errors = [];
  items.forEach((it, i) => {
    const n = i + 1;
    if (!isValidHHMM(it.start)) errors.push(`${label}, task ${n}: set a start time.`);
    // An end earlier than the start is an overnight task (e.g. 11 pm to 7 am), which is allowed.
    const end = it.end || it.start;
    if (!isValidHHMM(end)) errors.push(`${label}, task ${n}: set a valid end time.`);
    if (!(it.title || '').trim()) errors.push(`${label}, task ${n}: give it a name.`);
  });
  return errors;
}

function draftLabel(key) {
  if (key.startsWith('day:')) return formatDayLong(parseDateKey(key.slice(4)));
  return KIND_LABEL[key];
}

async function saveEdit() {
  const e = state.edit;
  if (!e || state.busy) return;
  if (e.loading) return toast('Still loading that day…');
  // Only schedules that were actually changed are saved.
  const changed = Object.entries(e.drafts).filter(([, d]) => normDraft(d.items, d.priorities) !== d.original);
  if (!changed.length) {
    state.edit = null;
    render();
    return toast('No changes to save.');
  }
  if (changed.some(([key]) => key.startsWith('day:') && key.slice(4) < todayKey())) {
    return toast(PAST_DAY_MESSAGE);
  }
  const missing = changed
    .filter(([key, d]) => !isOnceDay(key, d) && !startKeyFor(key, d))
    .map(([key]) => `${draftLabel(key)}: pick a date or month first.`);
  const errors = [...missing, ...changed.flatMap(([key, d]) => editErrors(d.items, draftLabel(key)))];
  if (errors.length) return toast(errors[0]);
  if (!state.user) return toast('Sign in first.');

  state.busy = true;
  try {
    const uid = state.user.uid;
    for (const [key, d] of changed) {
      const items = sortItems(d.items.map(pickItem));
      const priorities = pickPriorities(d.priorities);
      if (isOnceDay(key, d)) {
        await saveDayFull(uid, key.slice(4), items, priorities);
        continue;
      }
      // Weekly versions: a whole group or one weekday, or (for a specific day) that day's weekday.
      // Only the part that changed is written. If just the priorities changed, each weekday keeps its own tasks;
      // if just the tasks changed, each weekday keeps its own priorities.
      const itemsChanged = normItems(d.items) !== d.originalItems;
      const prioritiesChanged = priorities !== d.originalPriorities;
      const from = startKeyFor(key, d);
      // New weekly priorities must show on every day from this date, so a date's own priorities no longer override them.
      if (prioritiesChanged) await clearDayPrioritiesFrom(uid, from);
      const days = key.startsWith('day:') ? [parseDateKey(key.slice(4)).getDay()] : kindDays(key);
      for (const dow of days) {
        const fromDate = parseDateKey(from);
        const dayItems = itemsChanged ? items : sortItems(weekdaySchedule(dow, fromDate).map(pickItem));
        const dayPriorities = prioritiesChanged ? priorities : weekdayPriorities(dow, fromDate);
        await saveWeekdayVersion(uid, dow, from, dayItems, dayPriorities);
      }
    }
    state.edit = null;
    render();
    toast(`Saved ${changed.map(([k]) => draftLabel(k)).join(', ')}.`);
  } catch (err) {
    fail(err);
  } finally {
    state.busy = false;
  }
}

/** Dropdown or date changed in the editor. */
function editorPicked(field, value) {
  const e = state.edit;
  if (!e) return;
  if (field === 'kind') e.kind = value === 'day' ? 'day' : value;
  if (field === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    if (value < todayKey()) {
      toast(PAST_DAY_MESSAGE);
      return render();
    }
    e.date = value;
  }
  ensureDraft();
  render();
}

function heroHTML() {
  return `
    <section class="hero panel">
      <p class="eyebrow">MySched</p>
      <h1>Speak your schedule. See it at a glance.</h1>
      <p class="lead">Sign in with Google, tap + and speak or type your day, for example:
        <em>“9 to 10 gym, 10 to 11 coding, 1 to 2 pm lunch.”</em></p>
      <button class="primary" data-action="signin">Sign in with Google</button>
    </section>`;
}

function setupHTML() {
  return `
    <section class="hero panel">
      <h1>One setup step left</h1>
      <p class="lead">Add your Firebase web app keys to a <code>.env</code> file (see <code>.env.example</code>) and restart the dev server. On Netlify, add the same <code>VITE_FIREBASE_*</code> values under Site settings → Environment variables.</p>
    </section>`;
}

function navHTML(day) {
  const goToday = isToday(state.viewDate)
    ? ''
    : `<button class="ghost small" data-action="today">Go to Today</button>`;
  const actions = goToday ? `<div class="nav-actions">${goToday}</div>` : '';
  return `
    <section class="day-nav panel">
      <button class="icon-btn" data-action="prev" aria-label="Previous day">‹</button>
      <div class="day-title">
        <p class="weekday">${esc(formatWeekday(state.viewDate))}</p>
        <h1>${esc(formatDayMonth(state.viewDate))}</h1>
      </div>
      <button class="icon-btn" data-action="next" aria-label="Next day">›</button>
      ${actions}
    </section>`;
}

/** The circle checkbox used for every task note (the small circle from the priorities preview). */
const NOTE_SHAPE = 'heart';

/** Key of one note on one task: the task's start time and the note's text. */
const noteKey = (start, label) => `${start}|${label}`;

/** Notes: every line is a circle checkbox; a bullet mark is dropped. Ticks are saved per date. */
function notesHTML(task, checked = []) {
  const labels = (task.description ?? '').split('\n')
    .map((l) => l.replace(/^•\s?/, '').trim())
    .filter(Boolean);
  if (!labels.length) return '';
  return `<ul class="notes-list check-list shape-${NOTE_SHAPE}">${labels
    .map((label) => {
      const key = noteKey(task.start, label);
      return `<li class="check"><label><input type="checkbox" data-note="${esc(key)}"${checked.includes(key) ? ' checked' : ''} /><span class="tick" aria-hidden="true"></span><span class="check-text">${esc(label)}</span></label></li>`;
    })
    .join('')}</ul>`;
}

/** Priorities as a simple checklist; a "---" line becomes a separator line at that spot. */
const PREVIEW_SHAPES = ['3', '4', '9', '10', '11', '12', '13', '14', '15', '16'];
const DEFAULT_SHAPE = '15';

/** TEMPORARY: ?shape=N shows one previewed checkbox shape; ?shape=all shows every one of them. */
function previewShapes() {
  const n = new URLSearchParams(location.search).get('shape');
  if (n === 'all') return PREVIEW_SHAPES;
  // The star is the checkbox shape the schedule page uses, unless a preview is asked for.
  return PREVIEW_SHAPES.includes(n) ? [n] : [DEFAULT_SHAPE];
}

function prioritiesListHTML(text, shape = null, checked = []) {
  return `<ul class="notes-list check-list${shape ? ` shape-${shape}` : ''}">${text
    .split('\n')
    .map((l) => {
      if (l === PRIORITY_RULE) return '<li class="rule" aria-hidden="true"></li>';
      const label = l.replace(/^•\s?/, '');
      const done = checked.includes(label);
      return `<li class="check"><label><input type="checkbox" data-done="${esc(label)}"${done ? ' checked' : ''} /><span class="tick" aria-hidden="true"></span><span class="check-text">${esc(label)}</span></label></li>`;
    })
    .join('')}</ul>`;
}

/** The day priorities as boxes: each box ends at a "---" break line, and the next box starts after a small gap. */
/** The tag of a middle box: a button to click (type a name, or clear it), or the input while it is being edited. */
function boxTagEditHTML(k, label, fallback = '+ tag') {
  if (state.boxTagEdit === k) {
    return `<input type="text" class="box-tag box-tag-input" data-box-tag="${k}" value="${esc(label)}" maxlength="20" placeholder="${esc(fallback)}" aria-label="Tag for this box" />`;
  }
  const shown = label ? label.charAt(0).toUpperCase() + label.slice(1) : fallback;
  return `<button type="button" class="box-tag box-tag-btn" data-action="box-tag-edit" data-box="${k}" aria-label="Edit the tag for this box" title="Click to edit the tag">${esc(shown)}</button>`;
}

function prioritiesBoxesHTML(text, shape, checked, secondLabel = '') {
  if (!text) return '<article class="task priorities-card"></article>';
  const segments = [{ today: false, label: '', lines: [] }];
  for (const l of String(text).replace(/\r/g, '').split('\n')) {
    if (isRule(l)) segments.push({ today: false, label: ruleLabel(l), lines: [] });
    else if (l === TODAY_MARK) segments[segments.length - 1].today = true;
    else segments[segments.length - 1].lines.push(l);
  }
  // Each box's tag is set by its segment number (its position in the text, see setSegmentLabel), so it can be edited.
  const filled = segments
    .map((s, idx) => ({ ...s, idx, lines: formatNotes(s.lines.join('\n')).split('\n').filter(Boolean) }))
    .filter((s) => s.lines.length);
  // The "+" box is tagged Today's. Of the other boxes, the first is the morning and the last is the evening.
  // Every tag can be edited; a box with no tag of its own shows its default name.
  const fixed = filled.filter((s) => !s.today);
  const boxes = filled.map((s) => {
    const body = prioritiesListHTML(s.lines.join('\n'), shape, checked);
    let tag;
    if (s.today) tag = boxTagEditHTML(s.idx, s.label, "Today's");
    else if (s === fixed[0]) tag = boxTagEditHTML(s.idx, s.label, 'Morning');
    // The second box's tag is the same on every day, so it comes from the account, not from this day's text.
    else if (s === fixed[1]) tag = boxTagEditHTML(s.idx, secondLabel);
    else if (s === fixed[fixed.length - 1]) tag = boxTagEditHTML(s.idx, s.label, 'Evening');
    else tag = boxTagEditHTML(s.idx, s.label);
    return `<article class="task priorities-card">${tag}${body}</article>`;
  });
  return boxes.length ? boxes.join('') : '<article class="task priorities-card"></article>';
}

/** The delete icon for one row of the day priorities pop-up. */
function todayDelHTML(idx) {
  return `<button type="button" class="icon-btn small prio-del" data-action="today-row-del" data-ridx="${idx}" aria-label="Delete priority ${idx + 1}" title="Delete">${TRASH_ICON}</button>`;
}

/** The pop-up: all of this date's priorities as editable rows (drag to reorder, delete), then a box for new ones. */
function todayModalHTML(p) {
  const grip = (idx) => `<button type="button" class="icon-btn small prio-grip" data-grip="${idx}" aria-label="Drag to reorder priority ${idx + 1}" title="Drag to reorder">${GRIP_ICON}</button>`;
  const rows = p.rows.map(({ t: line }, idx) => (isRule(line)
    ? `<div class="today-row"><span class="rule-line" aria-hidden="true"></span>${grip(idx)}${todayDelHTML(idx)}</div>`
    : `<div class="today-row"><input type="text" data-today-row="${idx}" value="${esc(line.replace(/^•\s?/, ''))}" aria-label="Priority ${idx + 1}" />${grip(idx)}${todayDelHTML(idx)}</div>`)).join('');
  return `
    <div class="today-modal">
      <section class="today-panel" role="dialog" aria-modal="true" aria-labelledby="today-title">
        <h2 id="today-title">Add priorities for this date</h2>
        ${rows ? `<div class="today-rows">${rows}</div>` : ''}
        <textarea data-today-prio rows="3" placeholder="Finish report; Call Sam; Gym" aria-label="New priorities for this date">${esc(p.text)}</textarea>
        <div class="prio-today-actions">
          <button type="button" class="ghost" data-action="today-prio-cancel">Cancel</button>
          <button type="button" class="primary" data-action="today-prio-add">Save</button>
        </div>
      </section>
    </div>`;
}

/**
 * The day's priorities, above the schedule. One row on the timeline grid: a filled "Day priorities" box in the
 * times column, and the bullet list in a card the same width as the task cards.
 */
function prioritiesHTML(text, checked = [], secondLabel = '') {
  // The "+" below adds a priority to this date only, so the box is shown even when it is still empty.
  // The "+" is a green box like the Day Priorities box, placed just below it.
  const add = state.addPriorities === null
    ? `<button type="button" class="pl-add" data-action="today-prio-open" aria-label="Add a priority for this day" title="Add a priority for this day"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg></button>`
    : '';
  // The pop-up for this date's priorities: edit or delete them, or type new ones. Save writes them for this date only.
  const modal = state.addPriorities === null ? '' : todayModalHTML(state.addPriorities);
  return previewShapes().map((shape) => `
    ${shape && location.search.includes('shape=') ? `<p class="preview-caption">Shape ${shape}</p>` : ''}
    <div class="timeline priorities-row" aria-label="Day priorities">
      <div class="slot priorities-slot">
        <div class="priorities-label"><span class="pl-deco pl-dot pl-up" aria-hidden="true"></span><span class="pl-deco pl-line pl-up" aria-hidden="true"></span><span class="pl-deco pl-line pl-down" aria-hidden="true"></span><span class="pl-deco pl-dot pl-down" aria-hidden="true"></span>Day Priorities${add}</div>
        <div class="priorities-gap" aria-hidden="true"></div>
        <div class="priorities-boxes">${prioritiesBoxesHTML(text, shape, checked, secondLabel)}</div>
      </div>
    </div>`).join('') + modal;
}

const STATUS_TAG = {
  changed: '<span class="tag changed">Changed</span>',
  new: '<span class="tag new">Added</span>',
  custom: '<span class="tag custom">Custom day</span>',
};

function timelineHTML(items, today, nowMin, checkedNotes = []) {
  if (!items.length) {
    return `<div class="panel center empty">Nothing planned for this day. Tap + to add your day by voice or text.</div>`;
  }
  return `
    <ol class="timeline" aria-label="Schedule">
      ${items
        .map((i) => {
          const s = toMinutes(i.start);
          const e = toMinutes(i.end || i.start);
          const overnight = e < s;
          const isNow = today && (overnight ? nowMin >= s || nowMin < e : nowMin >= s && nowMin < e);
          const endText = i.end && i.end !== i.start
            ? `<span class="to">to ${formatTime(i.end)}${overnight ? ' <em>next day</em>' : ''}</span>`
            : '';
          return `
            <li class="slot${isNow ? ' now' : ''}${overnight ? ' overnight' : ''}">
              <div class="time">
                <span class="from">${formatTime(i.start)}</span>
                ${endText}
              </div>
              <div class="spine" aria-hidden="true"><span class="dot"></span></div>
              <article class="task">
                <h2>${esc(i.title)}${slotLengthText(i)}</h2>
                ${notesHTML(i, checkedNotes)}
                ${i.deadline ? `<p class="deadline-tag">Deadline: ${esc(formatDayShort(parseDateKey(i.deadline)))}</p>` : ''}
                ${STATUS_TAG[i.status] || ''}
              </article>
            </li>`;
        })
        .join('')}
    </ol>`;
}

/** A time slot is an item whose name contains the word "slot". Its length goes in brackets: "Slot (2 hours)". */
function slotLengthText(item) {
  if (!/\bslot\b/i.test(item.title || '') || !item.end || item.end === item.start) return '';
  let mins = toMinutes(item.end) - toMinutes(item.start);
  if (mins <= 0) mins += 24 * 60; // runs past midnight
  if (mins < 60) return ` (${mins} ${mins === 1 ? 'Min' : 'Mins'})`;
  const hours = mins / 60;
  const text = Number.isInteger(hours) ? String(hours) : hours.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return ` (${text} ${hours === 1 ? 'Hr' : 'Hrs'})`;
}

/* ---------- Auth & day actions ---------- */

/** Ticks or unticks a day priority on the viewed date. It is saved, so every signed-in device shows it. */
function setPriorityChecked(text, done) {
  if (!state.user) return;
  setPriorityDone(state.user.uid, dateKey(state.viewDate), text, done).catch(fail);
}

/** Ticks or unticks one task note on the viewed date. Saved, like the priorities. */
function setNoteChecked(key, done) {
  if (!state.user) return;
  setNoteDone(state.user.uid, dateKey(state.viewDate), key, done).catch(fail);
}

async function signIn() {
  try {
    await signInWithGoogle();
  } catch (err) {
    if (!['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(err.code)) fail(err);
  }
}

function setViewDate(d) {
  if (state.edit && !confirm('Discard your unsaved edits to this day?')) return;
  state.edit = null;
  state.addPriorities = null; // a half-typed day priority belongs to the day it was typed for
  state.viewDate = startOfDay(d);
  subscribeDay();
  render();
}


/* ---------- Voice ---------- */

/**
 * Listens until the user taps stop. Browsers end recognition on their own after a pause,
 * so this restarts it and keeps everything said so far.
 * Returns { stop() }. onDone receives the full transcript once listening has ended.
 */
function startListening({ onLive, onDone }) {
  let committed = ''; // text from finished recognition sessions
  let interim = ''; // text still being recognised in the current session
  let stopRequested = false;
  let rec = null;

  const current = () => `${committed} ${interim}`.replace(/\s+/g, ' ').trim();

  const finish = () => {
    // Report the result first, so the UI reads the cleared recogniser when it re-renders.
    onDone(current());
    setListening(false);
  };

  const launch = () => {
    rec = new SpeechAPI();
    rec.lang = navigator.language || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (e) => {
      interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) committed += ` ${r[0].transcript}`;
        else interim += r[0].transcript;
      }
      onLive?.(current());
    };

    rec.onerror = (e) => {
      if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) {
        stopRequested = true;
        toast('Microphone is blocked. Allow microphone access for this site and try again.');
      } else if (!['no-speech', 'aborted'].includes(e.error)) {
        toast(`Voice input stopped: ${e.error}`);
      }
    };

    rec.onend = () => {
      committed = current();
      interim = '';
      if (stopRequested) return finish();
      try {
        launch();
        rec.start();
      } catch {
        finish();
      }
    };
  };

  launch();
  rec.start();
  setListening(true);

  return {
    stop() {
      stopRequested = true;
      try {
        rec.stop();
      } catch {
        finish();
      }
    },
  };
}

function setListening(on) {
  listeningBar.hidden = !on;
  if (state.draft) {
    state.draft.listening = on;
    renderReview();
  }
  if (captureDialog.open) renderCapture();
}

/* ---------- Add dialog: speak or type, then build the schedule ---------- */

/** Speak or type changes for the schedule being edited. Only available inside the editor. */
function openCapture() {
  if (!state.user) return toast('Sign in with Google first.');
  if (!state.edit || !currentDraft()) return toast('Open Edit schedule first.');
  state.capture = { text: '' };
  renderCapture();
  if (!captureDialog.open) captureDialog.showModal();
}

function renderCapture() {
  const c = state.capture;
  if (!c) return;
  const listening = Boolean(state.recognizer);
  captureDialog.innerHTML = `
    <div class="review capture">
      <header>
        <h2>Speak or type your changes</h2>
        <p class="muted">Say or type the tasks to change, then tap <strong>Apply to schedule</strong>. A task at the same start time is replaced; others are added. Save when you are happy. For example: <em>“7 to 8 gym, 4 to 5 pm review”</em>.</p>
      </header>
      <textarea id="cap-text" rows="6" spellcheck="false" placeholder="Speak or type your changes, or paste the schedule from an AI.">${esc(c.text)}</textarea>
      <div id="cap-preview">${previewHTML()}</div>
      <details class="ai-help">
        <summary>Ask an AI for this format<button type="button" class="icon-btn small" data-action="capture-copy-ai" aria-label="Copy instructions" title="Copy instructions">${COPY_ICON}</button></summary>
        <p class="muted">Copy these instructions, give them to an AI with your request, then paste its answer above.</p>
        <pre>${esc(aiInstructions(new Date()))}</pre>
      </details>
      <div class="capture-row">
        <button class="ghost${listening ? ' recording' : ''}" data-action="capture-mic" aria-pressed="${listening}">
          ${MIC_ICON}<span>${listening ? 'Stop listening' : 'Speak'}</span>
        </button>
        <span class="spacer"></span>
        <button class="ghost" data-action="capture-cancel">Cancel</button>
        <button class="primary" data-action="capture-build">Apply to schedule</button>
      </div>
    </div>`;
}

function toggleCaptureMic() {
  if (state.recognizer) {
    state.recognizer.stop();
    return;
  }
  if (!SpeechAPI) return toast('Voice input needs Chrome, Edge or Safari. Type your schedule instead.');
  state.recognizer = startListening({
    onLive: (text) => {
      state.capture.text = text;
      state.capture.plan = null; // spoken text changed, so any earlier check no longer applies
      const ta = captureDialog.querySelector('#cap-text');
      if (ta) ta.value = text;
      renderPreview();
    },
    onDone: (text) => {
      state.recognizer = null;
      if (text) state.capture.text = text;
      if (captureDialog.open) renderCapture();
    },
  });
}

function buildFromCapture() {
  const typed = captureDialog.querySelector('#cap-text')?.value ?? state.capture?.text ?? '';
  const text = typed.trim();
  if (state.recognizer) state.recognizer.stop();
  if (!text) return toast('Type or speak your changes first.');
  if (looksStructured(text)) {
    // Pasted or typed schedule: check it and show what would be saved. Nothing is saved yet.
    state.capture.text = text;
    state.capture.plan = parseStructured(text, new Date());
    renderPreview();
    return;
  }
  captureDialog.close();
  applyToEditor(text);
}

/** What the checked schedule will do, or the lines that stop it from saving. */
function previewHTML() {
  const p = state.capture?.plan;
  if (!p) return '';
  const notes = [
    ...p.errors.map((m) => ['error', m]),
    ...p.warnings.map((m) => ['warn', m]),
  ];
  const list = notes.length
    ? `<ul class="notes">${notes.map(([type, msg]) => `<li class="${type}">${esc(msg)}</li>`).join('')}</ul>`
    : '';
  if (p.errors.length) {
    return `${list}<p class="muted plan-note">Nothing was saved. Fix the lines above, then tap Apply to schedule again.</p>`;
  }
  const lines = describeWrites(p.writes).map((l) => `<li>${esc(l)}</li>`).join('');
  return `
    ${list}
    <div class="plan">
      <p class="eyebrow">This will save</p>
      <ul class="plan-list">${lines}</ul>
      <p class="muted plan-note">${p.taskCount} ${p.taskCount === 1 ? 'task' : 'tasks'} for each. Nothing is saved until you tap Save to schedule.</p>
      <button class="primary" data-action="capture-save">Save to schedule</button>
    </div>`;
}

function renderPreview() {
  const box = captureDialog.querySelector('#cap-preview');
  if (box) box.innerHTML = previewHTML();
}

/** Saves the checked schedule. Only possible when the check found no errors. */
async function saveCheckedSchedule() {
  const p = state.capture?.plan;
  if (!p || p.errors.length || state.busy) return;
  if (!state.user) return toast('Sign in first.');
  state.busy = true;
  try {
    const uid = state.user.uid;
    for (const w of p.writes) {
      // Applying a pasted schedule changes only the tasks. Day priorities are never written here.
      if (w.type === 'day') {
        await saveDayFull(uid, w.date, w.items);
      } else {
        // A new weekly version keeps the priorities that are in force from its start date.
        for (const dow of w.dows) {
          await saveWeekdayVersion(uid, dow, w.from, w.items, weekdayPriorities(dow, parseDateKey(w.from)));
        }
      }
    }
    captureDialog.close();
    state.edit = null;
    render();
    toast(`Saved ${p.taskCount} ${p.taskCount === 1 ? 'task' : 'tasks'} to your schedule.`);
  } catch (err) {
    fail(err);
  } finally {
    state.busy = false;
  }
}

async function copyAiInstructions() {
  try {
    await navigator.clipboard.writeText(aiInstructions(new Date()));
    toast('Copied. Give it to your AI, then paste its answer here.');
  } catch {
    toast('Could not copy. Open "Ask an AI for this format" and copy the text.');
  }
}

/** Puts the spoken or typed tasks into the schedule open in the editor. Nothing is saved until Save schedules. */
function applyToEditor(text) {
  const d = currentDraft();
  if (!d) return toast('Open Edit schedule first.');
  const { items, warnings } = parseSpeech(text, { today: new Date(), viewDate: state.viewDate });
  const changes = items.map(pickChange);
  if (!changes.length) return toast(warnings[0] || "I didn't catch any tasks. Try again.");
  d.items = applyChanges(d.items, changes);
  render();
  toast(`Applied ${changes.length} ${changes.length === 1 ? 'change' : 'changes'}. Check them, then tap Save Schedules.`);
}

function respeak() {
  if (!SpeechAPI) return toast('Voice input is not supported here. Type in the box instead.');
  if (state.recognizer) {
    state.recognizer.stop();
    return;
  }
  state.recognizer = startListening({
    onLive: (text) => {
      state.draft.transcript = text;
      const ta = dialog.querySelector('#rv-text');
      if (ta) ta.value = text;
    },
    onDone: (text) => {
      state.recognizer = null;
      if (!state.draft) return;
      if (!text) return toast("I didn't catch anything. Try again.");
      state.draft.transcript = text;
      reparseDraft();
    },
  });
}

/* ---------- Review dialog ("Is this what you want?") ---------- */

/** Modes that change a standard schedule (every weekday or every weekend day), not one date. */
const isStandardMode = (mode) => ['standard', 'saturday', 'sunday'].includes(mode);

/** A date as it is now: its schedule and priorities, with its specific-day changes on top of its weekday. */
async function currentDay(date) {
  const dayDoc = date === dateKey(state.viewDate) && state.dayDoc !== undefined
    ? state.dayDoc
    : await loadDay(state.user.uid, date);
  const day = parseDateKey(date);
  return resolveDay(baseFor(day), dayDoc, basePriorities(day), state.todayTag);
}

const toRow = ({ op, start, end, title, description, deadline }) => ({ op, start, end, title, description, deadline });

/** Works out the review table from the text. "Keep that day, except ..." starts from the day's current schedule. */
async function draftFromText(transcript) {
  const parsed = parseSpeech(transcript, { today: new Date(), viewDate: state.viewDate });
  if (parsed.modify) {
    const date = parsed.date || dateKey(state.viewDate);
    const merged = applyChanges((await currentDay(date)).items, parsed.items);
    return {
      mode: 'day-full',
      date,
      rows: merged.map((i) => ({ op: 'set', ...i })),
      warnings: parsed.warnings,
    };
  }
  return {
    mode: parsed.scope === 'day' ? 'day-patch' : 'standard',
    date: parsed.date || dateKey(state.viewDate),
    rows: parsed.items.map(toRow),
    warnings: parsed.warnings,
  };
}

async function openReview(transcript) {
  try {
    const built = await draftFromText(transcript);
    state.draft = { transcript, listening: false, showErrors: false, ...built };
  } catch (err) {
    return fail(err);
  }
  renderReview();
  if (!dialog.open) dialog.showModal();
}

async function reparseDraft() {
  if (!state.draft) return;
  try {
    Object.assign(state.draft, await draftFromText(state.draft.transcript), { showErrors: false });
  } catch (err) {
    return fail(err);
  }
  renderReview();
}

/** Rows that will actually be saved, plus any problems that block saving. */
function validate(d) {
  const errors = [];
  const items = [];
  if (!isStandardMode(d.mode) && !/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) {
    errors.push('Pick a valid day.');
  } else if (!isStandardMode(d.mode) && d.date < todayKey()) {
    errors.push(PAST_DAY_MESSAGE);
  }
  d.rows.forEach((r, i) => {
    const n = i + 1;
    if (!isValidHHMM(r.start)) {
      errors.push(`Task ${n}: set a start time.`);
      return;
    }
    if (r.op === 'remove') {
      if (isStandardMode(d.mode)) {
        errors.push(`Task ${n}: removing a task only works for one day. Choose "Only change these times" or "Replace the whole day".`);
      } else if (d.mode === 'day-patch') {
        items.push({ op: 'remove', start: r.start, end: r.end || r.start, title: r.title, description: '' });
      }
      return;
    }
    if (!(r.title || '').trim()) errors.push(`Task ${n}: give it a name.`);
    // A blank end time means a start-only task (the end equals the start).
    // An end earlier than the start is an overnight task (e.g. 11 pm to 7 am), which is allowed.
    const end = r.end || r.start;
    if (!isValidHHMM(end)) errors.push(`Task ${n}: set a valid end time.`);
    items.push({ op: 'set', start: r.start, end, title: r.title, description: r.description, deadline: r.deadline });
  });
  return { errors, items };
}

/** What the day (or the standard schedule) will look like after saving, for overlap warnings. */
function previewItems(d) {
  const { items } = validate({ ...d, showErrors: false });
  const setRows = items.filter((r) => r.op === 'set');
  if (isStandardMode(d.mode)) return setRows.map(pickItem);
  const sameDay = state.dayDoc && d.date === dateKey(state.viewDate);
  const merged = mergeDayDoc(sameDay ? state.dayDoc : null, d.mode, items);
  return merged.mode === 'full' ? merged.items : applyChanges(baseFor(parseDateKey(d.date)), merged.changes);
}

function warningsHTML(d) {
  const notes = [];
  d.warnings.forEach((w) => notes.push(['info', w]));
  findOverlaps(previewItems(d)).forEach(([a, b]) => {
    notes.push(['warn', `"${a.title}" and "${b.title}" overlap around ${formatTime(b.start)}.`]);
  });
  if (d.showErrors) validate(d).errors.forEach((e) => notes.push(['error', e]));
  if (!notes.length) return '';
  return `<ul class="notes">${notes.map(([type, msg]) => `<li class="${type}">${esc(msg)}</li>`).join('')}</ul>`;
}

function radio(value, label, current) {
  return `<label class="radio"><input type="radio" name="mode" value="${value}" ${current === value ? 'checked' : ''} /> ${label}</label>`;
}

function rowHTML(r, i) {
  return `
    <div class="row${r.op === 'remove' ? ' is-remove' : ''}">
      <span class="row-num" aria-hidden="true">${i + 1}</span>
      <select data-idx="${i}" data-field="op" aria-label="Task ${i + 1} type">
        <option value="set" ${r.op !== 'remove' ? 'selected' : ''}>Set</option>
        <option value="remove" ${r.op === 'remove' ? 'selected' : ''}>Remove</option>
      </select>
      <input type="time" data-idx="${i}" data-field="start" value="${esc(r.start)}" aria-label="Task ${i + 1} start" />
      <input type="time" data-idx="${i}" data-field="end" value="${r.end && r.end !== r.start ? esc(r.end) : ''}" aria-label="Task ${i + 1} end (leave blank for start only)" title="Leave blank for a start-only task" />
      <input type="text" data-idx="${i}" data-field="title" value="${esc(r.title)}" placeholder="Task" aria-label="Task ${i + 1} name" />
      <textarea rows="2" data-idx="${i}" data-field="description" placeholder="Notes (optional). Put each bullet on its own line." aria-label="Task ${i + 1} notes">${esc(r.description)}</textarea>
      <button class="icon-btn small" data-action="rv-del" data-idx="${i}" aria-label="Delete task ${i + 1}">✕</button>
    </div>`;
}

function renderReview() {
  const d = state.draft;
  if (!d) return;
  const isDay = !isStandardMode(d.mode);
  const dayLabel = isDay ? formatDayLong(parseDateKey(d.date)) : '';
  dialog.innerHTML = `
    <div class="review">
      <header>
        <h2>Is this what you want?</h2>
        <p class="muted">Check the tasks, edit anything, re-speak, or submit.</p>
      </header>
      ${d.listening ? `<div class="live-banner"><span class="pulse" aria-hidden="true"></span> Listening… tap 🎙 Re-speak again to stop.</div>` : ''}
      <label class="field">
        <span>What I heard</span>
        <textarea id="rv-text" rows="2" spellcheck="false">${esc(d.transcript)}</textarea>
      </label>
      <div class="toolbar">
        <button class="ghost small" data-action="rv-reparse">Rebuild the table from the text</button>
      </div>
      <fieldset class="apply">
        <legend>Apply as</legend>
        ${radio('standard', 'Monday to Friday', d.mode)}
        ${radio('saturday', 'Saturday', d.mode)}
        ${radio('sunday', 'Sunday', d.mode)}
        ${radio('day-patch', 'Only change these times on one day', d.mode)}
        ${radio('day-full', 'Replace the whole day', d.mode)}
      </fieldset>
      ${isDay ? `
        <label class="field inline">
          <span>Day</span>
          <input type="date" id="rv-date" value="${esc(d.date)}" aria-label="Day" />
          <small class="muted">${esc(dayLabel)}</small>
        </label>` : ''}
      <div class="rows">
        <div class="row head" aria-hidden="true"><span>#</span><span>Type</span><span>Start</span><span>End</span><span>Task</span><span>Notes</span><span></span></div>
        ${d.rows.map((r, i) => rowHTML(r, i)).join('') || '<p class="muted">No tasks yet. Add one below.</p>'}
      </div>
      <button class="ghost small" data-action="rv-add">+ Add a task</button>
      <div id="rv-warnings">${warningsHTML(d)}</div>
      <footer>
        <button class="ghost" data-action="rv-speak">🎙 Re-speak</button>
        <span class="spacer"></span>
        <button class="ghost" data-action="rv-cancel">Cancel</button>
        <button class="primary" data-action="rv-submit">Submit</button>
      </footer>
    </div>`;
}

function refreshWarnings() {
  const box = dialog.querySelector('#rv-warnings');
  if (box && state.draft) box.innerHTML = warningsHTML(state.draft);
}

/** Saves one schedule for each of the given weekdays, from today on. Their priorities stay as they are. */
const saveWeekdays = (uid, days, items) => Promise.all(
  days.map((dow) => saveWeekdayVersion(uid, dow, todayKey(), items, weekdayPriorities(dow))),
);

async function submitDraft() {
  const d = state.draft;
  if (!d || state.busy) return;
  d.showErrors = true;
  const { errors, items } = validate(d);
  if (errors.length) {
    renderReview();
    return;
  }
  if (!state.user) return toast('Sign in first.');

  state.busy = true;
  try {
    const uid = state.user.uid;
    const standardItems = sortItems(items.map(pickItem));
    if (d.mode === 'standard') {
      await saveWeekdays(uid, WEEKDAY_GROUPS.weekdays.days, standardItems);
    } else if (d.mode === 'saturday') {
      await saveWeekdays(uid, [6], standardItems);
    } else if (d.mode === 'sunday') {
      await saveWeekdays(uid, [0], standardItems);
    } else {
      await saveDayChanges(uid, d.date, d.mode, items);
    }
    dialog.close();
    state.draft = null;
    if (d.mode === 'standard') {
      toast('Monday to Friday schedule saved. It applies to every weekday without a custom change.');
    } else if (isStandardMode(d.mode)) {
      toast(`${d.mode === 'saturday' ? 'Saturday' : 'Sunday'} schedule saved. It applies to every ${d.mode} without a custom change.`);
    } else {
      const target = parseDateKey(d.date);
      if (dateKey(target) !== dateKey(state.viewDate)) setViewDate(target);
      toast(`Saved for ${formatDayLong(target)}.`);
    }
  } catch (err) {
    fail(err);
  } finally {
    state.busy = false;
  }
}

/* ---------- Event wiring ---------- */

/* Phone menu: the top bar's edit, add and account buttons move into it on small screens. */
function setMenu(open) {
  menuPanel.hidden = !open;
  menuBtn.setAttribute('aria-expanded', String(open));
}

const handlers = {
  signin: () => signIn(),
  signout: () => {
    setMenu(false);
    return signOutUser().then(() => toast('Signed out.')).catch(fail);
  },
  'menu-toggle': () => setMenu(menuPanel.hidden),
  'menu-edit': () => {
    setMenu(false);
    toggleEdit();
  },
  prev: () => setViewDate(addDays(state.viewDate, -1)),
  next: () => setViewDate(addDays(state.viewDate, 1)),
  today: () => setViewDate(new Date()),
  'rv-reparse': () => reparseDraft(),
  'rv-add': () => {
    state.draft.rows.push({ op: 'set', start: '09:00', end: '10:00', title: '', description: '' });
    renderReview();
  },
  'rv-del': (el) => {
    state.draft.rows.splice(Number(el.dataset.idx), 1);
    renderReview();
  },
  'edit-save': () => toggleEdit(),
  'edit-discard': () => discardEdit(),
  'edit-add': (el) => {
    currentDraft()?.items.push({ start: '09:00', end: '10:00', title: '', description: '' });
    render();
  },
  'edit-del': (el) => {
    currentDraft()?.items.splice(Number(el.dataset.idx), 1);
    render();
  },
  'today-prio-open': () => {
    // Only what was added from this pop-up for this date. The day's own priorities (Edit Schedules) are not shown here.
    const extras = state.dayDoc?.extras ? state.dayDoc.extras.split('\n') : [];
    state.addPriorities = { rows: extras.map((t) => ({ t })), text: '' };
    render();
    app.querySelector('[data-today-prio]')?.focus();
  },
  'today-prio-cancel': () => {
    state.addPriorities = null;
    render();
  },
  'today-row-del': (el) => {
    if (!state.addPriorities) return;
    state.addPriorities.rows.splice(Number(el.dataset.ridx), 1);
    render();
  },
  'today-prio-add': async () => {
    const p = state.addPriorities;
    if (!state.user || !p) return;
    // The edited rows, plus anything still typed in the box, are this date's extras. The day's own priorities are untouched.
    const extras = pickPriorities([...p.rows.map((r) => r.t), p.text].join('\n'));
    try {
      await saveDayExtras(state.user.uid, dateKey(state.viewDate), extras);
      state.addPriorities = null;
      render();
      toast('Saved for this day.');
    } catch (err) {
      fail(err);
    }
  },
  'subtask-add': (el) => {
    const item = currentDraft()?.items[Number(el.dataset.idx)];
    if (!item) return;
    const lines = item.description ? item.description.split('\n') : [];
    lines.push('');
    // An empty string would show no row at all, so a single empty row is kept as a space (blank notes are dropped on save).
    item.description = lines.join('\n') || ' ';
    render();
    focusNote(Number(el.dataset.idx), lines.length - 1);
  },
  'note-del': (el) => {
    const item = currentDraft()?.items[Number(el.dataset.nidx)];
    if (!item) return;
    const lines = (item.description ?? '').split('\n');
    lines.splice(Number(el.dataset.nline), 1);
    item.description = lines.join('\n');
    render();
  },
  'prio-add': () => addPriorityLine(''),
  'prio-rule': () => addPriorityLine(PRIORITY_RULE),
  'prio-extras': () => addPriorityLine(EXTRAS_MARK),
  'box-tag-edit': (el) => {
    state.boxTagEdit = Number(el.dataset.box);
    render();
    app.querySelector('[data-box-tag]')?.select();
  },
  'prio-del': (el) => {
    const d = currentDraft();
    if (!d) return;
    const lines = (d.priorities ?? '').split('\n');
    lines.splice(Number(el.dataset.pidx), 1);
    d.priorities = lines.join('\n');
    render();
  },
  'edit-clear-deadline': (el) => {
    const item = currentDraft()?.items[Number(el.dataset.idx)];
    if (item) delete item.deadline;
    render();
  },
  'edit-kind': (el) => editorPicked('kind', el.dataset.value),
  'edit-speak': () => openCapture(),
  'rv-speak': () => respeak(),
  'capture-mic': () => toggleCaptureMic(),
  'capture-build': () => buildFromCapture(),
  'capture-cancel': () => captureDialog.close(),
  'capture-save': () => saveCheckedSchedule(),
  'capture-copy-ai': (el, e) => {
    e.preventDefault(); // the button sits inside the summary, so keep it from also opening or closing the details
    copyAiInstructions();
  },
  'rv-cancel': () => dialog.close(),
  'rv-submit': () => submitDraft(),
};

document.addEventListener('click', (e) => {
  if (!menuEl.contains(e.target)) setMenu(false);
  const el = e.target.closest('[data-action]');
  if (!el) return;
  handlers[el.dataset.action]?.(el, e);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.addPriorities !== null) {
    state.addPriorities = null;
    render();
  }
  if (e.key === 'Escape' && !menuPanel.hidden) {
    setMenu(false);
    menuBtn.focus();
  }
});

dialog.addEventListener('input', (e) => {
  const t = e.target;
  if (!state.draft) return;
  if (t.id === 'rv-text') {
    state.draft.transcript = t.value;
    return;
  }
  if (t.dataset.field) {
    setItemField(state.draft.rows[Number(t.dataset.idx)], t.dataset.field, t.value);
    refreshWarnings();
  }
});

dialog.addEventListener('change', (e) => {
  const t = e.target;
  if (!state.draft) return;
  if (t.name === 'mode') {
    state.draft.mode = t.value;
    renderReview();
  } else if (t.id === 'rv-date') {
    state.draft.date = t.value;
    renderReview();
  } else if (t.dataset.field === 'op') {
    state.draft.rows[Number(t.dataset.idx)].op = t.value;
    renderReview();
  }
});

dialog.addEventListener('close', () => {
  if (state.recognizer) state.recognizer.stop();
  state.draft = null;
});

captureDialog.addEventListener('input', (e) => {
  if (e.target.id !== 'cap-text' || !state.capture) return;
  state.capture.text = e.target.value;
  // Text changed after the check: the preview no longer matches it, so drop it.
  if (state.capture.plan) {
    state.capture.plan = null;
    renderPreview();
  }
});
captureDialog.addEventListener('close', () => {
  if (state.recognizer) state.recognizer.stop();
  state.capture = null;
});

// Editor fields live inside #app, which is re-rendered; one listener on it survives re-renders.
app.addEventListener('input', (e) => {
  const t = e.target;
  if (!state.edit || (!t.dataset.f && t.dataset.prio === undefined)) return;
  const d = currentDraft();
  if (!d) return;
  if (t.dataset.prio !== undefined) {
    const lines = (d.priorities ?? '').split('\n');
    lines[Number(t.dataset.prio)] = t.value;
    d.priorities = lines.join('\n');
    return;
  }
  if (t.dataset.f) setItemField(d.items[Number(t.dataset.idx)], t.dataset.f, t.value);
});

/** Sets a field; for a start-only task (end equal to start) the end follows the start. */
function setItemField(item, field, value) {
  if (field === 'start') {
    const startOnly = !item.end || item.end === item.start;
    item.start = value;
    if (startOnly) item.end = value;
    return;
  }
  item[field] = value;
}

/** Enter in the "+" pop-up's box adds what is typed to its place in the list, and the box is cleared for the next one. */
app.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  if (e.target.dataset.todayPrio === undefined || !state.addPriorities) return;
  e.preventDefault();
  const p = state.addPriorities;
  const fresh = pickPriorities(p.text).split('\n').filter(Boolean);
  if (!fresh.length) return;
  p.rows.push(...fresh.map((t) => ({ t })));
  p.text = '';
  render();
  app.querySelector('[data-today-prio]')?.focus();
});

/** Drags a row in the "+" pop-up by its grip. */
function startTodayDrag(e, grip) {
  startLineDrag(e, grip, grip.closest('.today-rows'), '.today-row',
    () => state.addPriorities?.rows ?? null,
    (lines) => { if (state.addPriorities) state.addPriorities.rows = lines; });
}

/* A click in a circle around a box's tag opens that tag only; it never ticks the item under it. */
const TAG_CLICK_RADIUS = 22; // px beyond the tag's own edge
let tagClickReplay = false;

/** The box tag nearest to a point, if the point is inside its circle. */
function boxTagNear(x, y) {
  let best = null;
  let bestDistance = Infinity;
  app.querySelectorAll('.priorities-card .box-tag-btn').forEach((tag) => {
    const r = tag.getBoundingClientRect();
    const distance = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2));
    const reach = Math.max(r.width, r.height) / 2 + TAG_CLICK_RADIUS;
    if (distance <= reach && distance < bestDistance) {
      best = tag;
      bestDistance = distance;
    }
  });
  return best;
}

app.addEventListener('click', (e) => {
  // Not while the "+" pop-up is open: its own buttons (delete, save) must get their clicks.
  if (tagClickReplay || state.addPriorities !== null || e.target.closest('.box-tag-btn, .today-modal')) return;
  const tag = boxTagNear(e.clientX, e.clientY);
  if (!tag) return;
  // Stop the click here, so the checkbox row under the tag is not toggled, then replay it on the tag alone.
  e.preventDefault();
  e.stopPropagation();
  tagClickReplay = true;
  try {
    tag.click();
  } finally {
    tagClickReplay = false;
  }
}, true);

app.addEventListener('pointerdown', (e) => {
  const todayGrip = e.target.closest('.today-rows [data-grip]');
  if (todayGrip) return startTodayDrag(e, todayGrip);
  if (!state.edit) return;
  const grip = e.target.closest('[data-grip]');
  if (grip) startPriorityDrag(e, grip);
  const noteGrip = e.target.closest('[data-ngrip]');
  if (noteGrip) startNoteDrag(e, noteGrip);
});

/* Task notes in the editor: one line per row. */
const isNoteInput = (t) => t.dataset.noteIdx !== undefined;
const noteItem = (t) => currentDraft()?.items[Number(t.dataset.noteIdx)];

app.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset.todayPrio !== undefined) {
    if (state.addPriorities) state.addPriorities.text = t.value; // kept in state, so a redraw does not lose it
    return;
  }
  if (t.dataset.todayRow !== undefined) {
    if (state.addPriorities) state.addPriorities.rows[Number(t.dataset.todayRow)].t = t.value;
    return;
  }
  if (!state.edit || !isNoteInput(t)) return;
  const item = noteItem(t);
  if (!item) return;
  const lines = item.description ? item.description.split('\n') : [];
  lines[Number(t.dataset.noteLine)] = t.value;
  item.description = lines.join('\n');
});

app.addEventListener('keydown', (e) => {
  const t = e.target;
  if (!state.edit || !isNoteInput(t)) return;
  const item = noteItem(t);
  if (!item) return;
  const i = Number(t.dataset.noteIdx);
  const j = Number(t.dataset.noteLine);
  const lines = (item.description ?? '').split('\n');
  if (e.key === 'Enter') {
    // A new line below, ready for typing.
    e.preventDefault();
    while (lines.length <= j) lines.push('');
    lines.splice(j + 1, 0, '');
    item.description = lines.join('\n');
    render();
    focusNote(i, j + 1);
  } else if (e.key === 'Backspace' && t.value === '' && j < lines.length && lines.length > 1) {
    // Backspace on an empty line removes it and moves back to the line above.
    e.preventDefault();
    lines.splice(j, 1);
    item.description = lines.join('\n');
    render();
    focusNote(i, Math.max(0, j - 1));
  }
});

app.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.action === 'edit-date') editorPicked('date', t.value);
  if (t.dataset.action === 'edit-when') setDraftOption({ when: t.value });
  if (t.dataset.action === 'edit-pick') setDraftOption({ [t.dataset.field]: t.value });
  if (t.dataset.f === 'deadline') render(); // shows or hides the "Clear deadline" button
  if (t.dataset.boxTag !== undefined) saveBoxTag(Number(t.dataset.boxTag), t.value);
  if (t.dataset.done !== undefined) setPriorityChecked(t.dataset.done, t.checked);
  if (t.dataset.note !== undefined) setNoteChecked(t.dataset.note, t.checked);
});

// Enter finishes a box tag. Leaving the tag box without a change closes it.
app.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.dataset?.boxTag !== undefined) e.target.blur();
});
app.addEventListener('focusout', (e) => {
  if (e.target.dataset?.boxTag !== undefined && state.boxTagEdit !== undefined) {
    state.boxTagEdit = undefined;
    render();
  }
});

/**
 * Saves the tag of one middle box. It changes the weekly list, so every day that uses that list shows it.
 * A day with its own priorities keeps its own list, so the tag is saved there instead.
 */
async function saveBoxTag(k, label) {
  state.boxTagEdit = undefined;
  const date = state.viewDate;
  const key = dateKey(date);
  try {
    // The box is found by its content in the saved text, because the shown text can move boxes (the "+" extras).
    const shown = resolveDay(baseFor(date), state.dayDoc, basePriorities(date), state.todayTag).priorities;
    if (isTodayBox(shown, k)) {
      // The "+" box tag is one setting for every day, so it is saved for the account.
      await saveTodayTag(state.user.uid, cleanTag(label));
    } else if (isSecondBox(shown, k)) {
      // The second box's tag is one setting for every day, so it is saved for the account.
      await saveSecondTag(state.user.uid, cleanTag(label));
    } else if (state.dayDoc?.priorities !== undefined) {
      const at = savedBoxIndex(shown, state.dayDoc.priorities, k);
      if (at < 0) toast("This box's tag can't be saved.");
      else await saveDayPriorities(state.user.uid, key, setSegmentLabel(state.dayDoc.priorities, at, label));
    } else {
      const v = versionFor(state.versions || [], date.getDay(), key);
      const at = v ? savedBoxIndex(shown, v.priorities ?? '', k) : -1;
      if (at < 0) toast("This box's tag can't be saved.");
      else await saveWeekdayVersion(state.user.uid, date.getDay(), v.from, v.items, setSegmentLabel(v.priorities ?? '', at, label));
    }
  } catch (err) {
    fail(err);
  }
  render();
}

/* ---------- Helpers ---------- */

let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 4000);
}

function fail(err) {
  console.error(err);
  const code = err?.code || '';
  let msg = err?.message || 'Something went wrong.';
  if (code === 'auth/unauthorized-domain') {
    msg = 'This domain is not allowed for sign-in. Add it in Firebase → Authentication → Settings → Authorized domains.';
  } else if (code === 'auth/popup-blocked') {
    msg = 'Your browser blocked the sign-in popup. Allow popups for this site and try again.';
  } else if (code === 'permission-denied' || code.endsWith('permission-denied')) {
    msg = 'Firestore blocked that request. Check your security rules and that you are signed in.';
  } else if (code === 'unavailable') {
    msg = "You're offline. Changes will sync when you reconnect.";
  }
  toast(msg);
}
