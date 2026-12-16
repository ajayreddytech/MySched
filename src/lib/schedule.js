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

/** A separator line, with or without a tag after it ("---" or "---Lunch"). */
export const isRule = (l) => /^-{3,}/.test(l);

/** The tag on a separator line ("---Lunch" gives "Lunch"), or '' when it has none. */
export const ruleLabel = (l) => l.replace(/^-+/, '').trim();

/**
 * The boxes of a priorities text, in the order they show: each box is the text between separator lines.
 * Markers are not items. Each box lists its formatted item lines and its first one is its identity.
 */
function boxesOf(text) {
  const boxes = [{ today: false, label: '', lines: [] }];
  for (const l of String(text ?? '').split('\n')) {
    if (!l) continue;
    if (isRule(l)) boxes.push({ today: false, label: ruleLabel(l), lines: [] });
    else if (l === TODAY_MARK) boxes[boxes.length - 1].today = true;
    else if (l !== EXTRAS_MARK) boxes[boxes.length - 1].lines.push(l);
  }
  return boxes.map((b, idx) => ({
    idx,
    today: b.today,
    label: b.label,
    lines: formatNotes(b.lines.join('\n')).split('\n').filter(Boolean),
  }));
}

/**
 * Finds the box in the saved text that is shown as box k of the displayed text, and returns its index in the saved text
 * (-1 when there is none, e.g. the "+" box). Boxes are matched by their first item and by which one of those they are,
 * because the display can move the "+" extras box and so shift the box numbers.
 */
export function savedBoxIndex(displayText, savedText, k) {
  const shown = boxesOf(displayText);
  const target = shown.find((b) => b.idx === k);
  if (!target || target.today || !target.lines.length) return -1;
  const first = target.lines[0];
  const occurrence = shown.filter((b) => !b.today && b.idx < k && b.lines[0] === first).length;
  const saved = boxesOf(savedText).filter((b) => b.lines.length && b.lines[0] === first);
  return saved[occurrence]?.idx ?? -1;
}

/**
 * Sets the tag of segment i (the text between separator lines; 0 = before the first one) by writing it on
 * the separator line before that segment. An empty label removes the tag. Segment 0 gets a new separator line.
 */
/** A box tag as it is stored: one line, no leading dashes, at most 20 characters, first letter capitalised. '' removes it. */
export function cleanTag(label) {
  const typed = String(label ?? '').replace(/[\r\n]+/g, ' ').replace(/^-+/, '').trim().slice(0, 20);
  return typed.charAt(0).toUpperCase() + typed.slice(1);
}

export function setSegmentLabel(priorities, i, label) {
  const clean = cleanTag(label);
  const text = clean ? `${PRIORITY_RULE}${clean}` : PRIORITY_RULE;
  const lines = String(priorities ?? '').split('\n');
  // Segment i is the text after the i-th separator line (segment 0 is the text before the first one).
  if (i === 0) {
    // Segment 0 has no separator line before it, so a tag adds one at the top; an empty tag adds nothing.
    if (clean) lines.unshift(text);
    return lines.join('\n');
  }
  let seen = 0;
  for (let n = 0; n < lines.length; n += 1) {
    if (isRule(lines[n])) {
      seen += 1;
      if (seen === i) {
        lines[n] = text;
        break;
      }
    }
  }
  return lines.join('\n');
}

/** A line in the editor that marks where the "+" priorities box goes. It is never shown itself. */
export const EXTRAS_MARK = '+++';
/** Put on the line just before the "+" extras, so the schedule page can tag their box "Today". Never shown itself. */
export const TODAY_MARK = '+++today';

/**
 * The day's own priority lines with the "+" extras as their own box, at the marker line.
 * With no marker, the extras box goes at the end. Each break line ends a box on the schedule page.
 * label: the tag of the extras box (its break line carries it), or '' for the default "Today's".
 */
export function placeExtras(own, extras, label = '') {
  const at = own.indexOf(EXTRAS_MARK);
  let before = (at >= 0 ? own.slice(0, at) : own).filter((l) => l !== EXTRAS_MARK);
  const after = at >= 0 ? own.slice(at + 1).filter((l) => l !== EXTRAS_MARK) : [];
  if (!extras.length) return [...before, ...after];
  // The box after the "+" box keeps the tag of the separator line just before the marker. That line moves to
  // after the "+" box, so the tag shows on the box it belongs to (and saving that tag writes to the same line).
  let closing = PRIORITY_RULE;
  const lastRule = before.findLastIndex((l) => isRule(l));
  if (lastRule >= 0 && after.length && !isRule(after[0])) {
    closing = before[lastRule];
    before = before.map((l, i) => (i === lastRule ? PRIORITY_RULE : l));
  }
  const tag = cleanTag(label);
  return [...before, tag ? `${PRIORITY_RULE}${tag}` : PRIORITY_RULE, TODAY_MARK, ...extras, closing, ...after];
}

/** True when box k of the displayed text is the "+" extras box. */
export function isTodayBox(displayText, k) {
  return boxesOf(displayText).some((b) => b.idx === k && b.today);
}

/** The tag the second box of a day shows when none is set. */
export const SECOND_BOX_TAG = 'Sankalpas';

/** True when box k of the displayed text is the day's second box (the "+" box does not count). */
export function isSecondBox(displayText, k) {
  const fixed = boxesOf(displayText).filter((b) => !b.today && b.lines.length);
  return fixed[1]?.idx === k;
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
    .map((l) => {
      if (isRule(l)) return ruleLabel(l) ? `${PRIORITY_RULE}${ruleLabel(l)}` : PRIORITY_RULE;
      if (l === EXTRAS_MARK) return EXTRAS_MARK;
      return `• ${l.replace(/^[-*•]\s*/, '').trim()}`;
    })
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
export function resolveDay(standard, dayDoc, basePriorities = '', todayLabel = '') {
  const base = sortItems(standard.map(pickItem));
  // The day's own priorities, with the "+" extras between the two separator lines.
  const lines = (s) => String(s ?? '').split('\n').filter(Boolean);
  const priorities = placeExtras(lines(dayDoc?.priorities ?? basePriorities), lines(dayDoc?.extras), todayLabel).join('\n');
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
