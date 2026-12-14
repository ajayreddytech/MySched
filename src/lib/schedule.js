// Pure schedule logic: how a day's custom changes sit on top of the standard schedule.
//
// Standard schedule: an array of { start, end, title, description } (every day).
// Day priorities: the day's prime targets, one bullet per line ("• Finish report\n• Gym"), or ''.
// Day document (users/{uid}/days/{YYYY-MM-DD}) is one of:
//   { mode: 'patch', changes: [{ op: 'set' | 'remove', start, end, title, description }], priorities? }
//       -> the standard schedule with only these times changed.
//   { mode: 'full',  items: [{ start, end, title, description }], priorities? }
//       -> this whole day is replaced.
// A day without priorities uses its weekday's priorities.

import { toMinutes, isValidDateKey } from './time.js';
import { formatNotes, toTitleCase } from './text.js';

/** Weekday names, indexed by getDay() (0 = Sunday). */
export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Groups of weekdays that share one schedule. Each lists its days in the order used to pick the
 * schedule shown in the editor (the first day of the group).
 */
export const WEEKDAY_GROUPS = {
  all: { label: 'All days', days: [1, 2, 3, 4, 5, 6, 0] },
  weekdays: { label: 'Monday to Friday', days: [1, 2, 3, 4, 5] },
  weekends: { label: 'Saturday and Sunday', days: [6, 0] },
};

export function pickItem(i) {
  const item = {
    start: i.start,
    end: i.end || i.start,
    title: toTitleCase(i.title) || 'Untitled',
    // Notes are plain text, one line per note, starting at the first letter (no bullet marks).
    description: formatNotes(i.description).split('\n').map((l) => l.replace(/^•\s?/, '')).join('\n'),
  };
  // Optional deadline ("YYYY-MM-DD"). Only kept when set, so tasks without one stay as they were.
  if (isValidDateKey(i.deadline)) item.deadline = i.deadline;
  return item;
}

export function pickChange(c) {
  return { op: c.op === 'remove' ? 'remove' : 'set', ...pickItem(c) };
}

/** A line of three or more dashes in the priorities is a separator line, not a bullet. */
export const PRIORITY_RULE = '---';

/** Where the "+" priorities go: between the first two separator lines (before the second). With fewer than two, the end. */
export function zoneIndex(lines) {
  const rules = lines.flatMap((l, i) => (l === PRIORITY_RULE ? [i] : []));
  return rules.length >= 2 ? rules[1] : lines.length;
}

/** The day's own priority lines with the "+" extras placed between the two separator lines. */
export function placeExtras(own, extras) {
  if (!extras.length) {
    // No "+" priorities for this day: the two separator lines around the space are not shown.
    const rules = own.flatMap((l, i) => (l === PRIORITY_RULE ? [i] : []));
    return own.filter((_, i) => !rules.slice(0, 2).includes(i));
  }
  const i = zoneIndex(own);
  return [...own.slice(0, i), ...extras, ...own.slice(i)];
}

/**
 * Day priorities as typed or pasted: separated by semicolons or new lines, each becomes one bullet.
 * A "---" becomes a separator line at that spot.
 * Returns "• One\n---\n• Two", or '' when there are none.
 */
export function pickPriorities(raw) {
  const lines = String(raw ?? '')
    .split(/[;\n]/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/^-{3,}$/.test(l) ? PRIORITY_RULE : `• ${l.replace(/^[-*•]\s*/, '').trim()}`))
    .filter((l) => l !== '• ');
  return formatNotes(lines.join('\n'));
}

export function sortItems(items) {
  return [...items].sort(
    (a, b) => toMinutes(a.start) - toMinutes(b.start) || toMinutes(a.end) - toMinutes(b.end),
  );
}

/** Applies changes to a list. A change is matched to an existing item by its start time. */
export function applyChanges(base, changes) {
  const items = base.map(pickItem);
  for (const c of changes) {
    const idx = items.findIndex((i) => i.start === c.start);
    if (c.op === 'remove') {
      if (idx >= 0) items.splice(idx, 1);
      continue;
    }
    const item = pickItem(c);
    if (idx >= 0) items[idx] = item;
    else items.push(item);
  }
  return sortItems(items);
}

/**
 * The dated weekday version in force on a date (key 'YYYY-MM-DD') for one weekday (0 = Sunday).
 * versions: [{ dow, from: 'YYYY-MM-DD', items, priorities }]. The latest version starting on or before the date wins,
 * so changes saved on one day apply from that day on and never rewrite earlier days.
 * Returns null when no version applies yet.
 */
export function versionFor(versions, dow, key) {
  let best = null;
  for (const v of versions) {
    if (v.dow === dow && v.from <= key && (!best || v.from > best.from)) best = v;
  }
  return best;
}

/** The schedule items in force on a date for one weekday, or null when no version applies yet. */
export function scheduleVersionFor(versions, dow, key) {
  const v = versionFor(versions, dow, key);
  return v ? v.items : null;
}

/**
 * The schedule to show for one day, with a status on each item for display.
 * basePriorities: the weekday's priorities, used when the day has none of its own.
 */
export function resolveDay(standard, dayDoc, basePriorities = '') {
  const base = sortItems(standard.map(pickItem));
  // The day's own priorities, with the "+" extras between the two separator lines.
  const lines = (s) => String(s ?? '').split('\n').filter(Boolean);
  const priorities = placeExtras(lines(dayDoc?.priorities ?? basePriorities), lines(dayDoc?.extras)).join('\n');
  if (!dayDoc) {
    return { custom: false, priorities, items: base.map((i) => ({ ...i, status: 'standard' })) };
  }
  if (dayDoc.mode === 'full') {
    return {
      custom: true,
      priorities,
      items: sortItems((dayDoc.items || []).map(pickItem)).map((i) => ({ ...i, status: 'custom' })),
    };
  }
  const standardStarts = new Set(base.map((i) => i.start));
  const touched = new Set((dayDoc.changes || []).filter((c) => c.op !== 'remove').map((c) => c.start));
  const items = applyChanges(base, dayDoc.changes || []).map((i) => ({
    ...i,
    status: !touched.has(i.start) ? 'standard' : standardStarts.has(i.start) ? 'changed' : 'new',
  }));
  return { custom: true, priorities, items };
}

/**
 * Builds the new day document from what the user just submitted.
 * mode: 'day-patch' (change only these times) or 'day-full' (replace the whole day).
 * The day's priorities are kept as they were.
 */
export function mergeDayDoc(existing, mode, rows) {
  // The day's own priorities and its extras are kept as they were.
  const keep = {};
  if (existing?.priorities !== undefined) keep.priorities = existing.priorities;
  if (existing?.extras !== undefined) keep.extras = existing.extras;
  if (mode === 'day-full') {
    return {
      mode: 'full',
      items: sortItems(rows.filter((r) => r.op !== 'remove').map(pickItem)),
      ...keep,
    };
  }
  const changes = rows.map(pickChange);
  if (existing?.mode === 'full') {
    return { mode: 'full', items: applyChanges(existing.items || [], changes), ...keep };
  }
  // Keep earlier changes for this day; a new change at the same start time replaces the old one.
  const byStart = new Map((existing?.changes || []).map((c) => [c.start, c]));
  for (const c of changes) byStart.set(c.start, c);
  return { mode: 'patch', changes: [...byStart.values()], ...keep };
}

/**
 * End of an item within its start day, in minutes. An overnight item (end earlier on the clock
 * than its start, such as 11 pm to 7 am) runs to midnight on the day it starts.
 */
export function endWithinDay(item) {
  const start = toMinutes(item.start);
  const end = toMinutes(item.end || item.start);
  return end < start ? 1440 : end;
}

/** Pairs of items whose times overlap on the same day. */
export function findOverlaps(items) {
  const s = sortItems(items);
  const pairs = [];
  for (let i = 1; i < s.length; i++) {
    if (toMinutes(s[i].start) < endWithinDay(s[i - 1])) pairs.push([s[i - 1], s[i]]);
  }
  return pairs;
}
