import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveDay, mergeDayDoc, findOverlaps, scheduleVersionFor, pickPriorities, versionFor, savedBoxIndex, setSegmentLabel, isSecondBox } from '../src/lib/schedule.js';

const standard = [
  { start: '09:00', end: '10:00', title: 'Gym', description: '' },
  { start: '10:00', end: '11:00', title: 'Coding', description: '' },
];

test('no day document means the standard schedule, unchanged', () => {
  const r = resolveDay(standard, null);
  assert.equal(r.custom, false);
  assert.deepEqual(r.items.map((i) => i.status), ['standard', 'standard']);
});

test('a patch changes only the touched times and keeps the rest of standard', () => {
  const dayDoc = {
    mode: 'patch',
    changes: [
      { op: 'set', start: '10:00', end: '11:30', title: 'Coding', description: 'deep work' },
      { op: 'set', start: '12:00', end: '13:00', title: 'Lunch', description: '' },
    ],
  };
  const r = resolveDay(standard, dayDoc);
  assert.deepEqual(
    r.items.map((i) => [i.start, i.end, i.status]),
    [['09:00', '10:00', 'standard'], ['10:00', '11:30', 'changed'], ['12:00', '13:00', 'new']],
  );
});

test('a remove patch drops that standard slot only', () => {
  const dayDoc = { mode: 'patch', changes: [{ op: 'remove', start: '09:00', end: '09:00', title: '', description: '' }] };
  const r = resolveDay(standard, dayDoc);
  assert.deepEqual(r.items.map((i) => i.title), ['Coding']);
});

test('a full day document replaces the whole day', () => {
  const dayDoc = { mode: 'full', items: [{ start: '13:00', end: '14:00', title: 'Hike', description: '' }] };
  const r = resolveDay(standard, dayDoc);
  assert.equal(r.custom, true);
  assert.deepEqual(r.items.map((i) => i.title), ['Hike']);
});

test('merging a new patch keeps earlier changes and replaces the same start time', () => {
  const existing = { mode: 'patch', changes: [{ op: 'set', start: '10:00', end: '11:00', title: 'A', description: '' }] };
  const merged = mergeDayDoc(existing, 'day-patch', [
    { op: 'set', start: '10:00', end: '12:00', title: 'B', description: '' },
    { op: 'remove', start: '09:00', end: '09:00', title: '', description: '' },
  ]);
  assert.equal(merged.mode, 'patch');
  assert.deepEqual(
    merged.changes.map((c) => [c.start, c.title, c.op]),
    [['10:00', 'B', 'set'], ['09:00', 'Untitled', 'remove']],
  );
});

test('merging a patch into a full day edits that day\'s items', () => {
  const existing = { mode: 'full', items: [{ start: '09:00', end: '10:00', title: 'Old', description: '' }] };
  const merged = mergeDayDoc(existing, 'day-patch', [{ op: 'set', start: '09:00', end: '10:30', title: 'New', description: '' }]);
  assert.equal(merged.mode, 'full');
  assert.deepEqual(merged.items.map((i) => [i.title, i.end]), [['New', '10:30']]);
});

test('"day-full" stores only the tasks submitted', () => {
  const merged = mergeDayDoc(null, 'day-full', [
    { op: 'set', start: '08:00', end: '09:00', title: 'Walk', description: '' },
    { op: 'remove', start: '10:00', end: '10:00', title: 'X', description: '' },
  ]);
  assert.deepEqual(merged, { mode: 'full', items: [{ start: '08:00', end: '09:00', title: 'Walk', description: '' }] });
});

test('overlapping tasks are reported', () => {
  const pairs = findOverlaps([
    { start: '09:00', end: '10:00', title: 'A' },
    { start: '09:30', end: '10:30', title: 'B' },
    { start: '11:00', end: '12:00', title: 'C' },
  ]);
  assert.deepEqual(pairs.map(([a, b]) => [a.title, b.title]), [['A', 'B']]);
});

test('a weekday uses the latest version that starts on or before the day', () => {
  const versions = [
    { dow: 1, from: '2026-11-01', items: [{ start: '08:00', title: 'Old' }] },
    { dow: 1, from: '2026-11-20', items: [{ start: '09:00', title: 'New' }] },
    { dow: 2, from: '2026-11-01', items: [{ start: '07:00', title: 'Tuesday' }] },
  ];
  assert.equal(scheduleVersionFor(versions, 1, '2026-11-19')[0].title, 'Old');
  assert.equal(scheduleVersionFor(versions, 1, '2026-11-20')[0].title, 'New');
  assert.equal(scheduleVersionFor(versions, 1, '2026-12-01')[0].title, 'New');
  assert.equal(scheduleVersionFor(versions, 2, '2026-11-20')[0].title, 'Tuesday');
  assert.equal(scheduleVersionFor(versions, 3, '2026-11-20'), null);
  assert.equal(scheduleVersionFor(versions, 1, '2026-10-31'), null);
});

test('a deadline is kept when it is a valid date and dropped when empty', async () => {
  const { pickItem } = await import('../src/lib/schedule.js');
  const base = { start: '09:00', end: '10:00', title: 'Report', description: '' };
  assert.equal(pickItem({ ...base, deadline: '2026-11-25' }).deadline, '2026-11-25');
  assert.equal('deadline' in pickItem({ ...base, deadline: '' }), false);
  assert.equal('deadline' in pickItem(base), false);
  assert.equal('deadline' in pickItem({ ...base, deadline: 'soon' }), false);
});

test('priorities: semicolons and new lines both become bullet lines', () => {
  assert.equal(pickPriorities('Finish report; Call Sam;\nGym'), '• Finish Report\n• Call Sam\n• Gym');
  assert.equal(pickPriorities('• one\n- two'), '• One\n• Two');
  assert.equal(pickPriorities('   '), '');
});

test('a day without its own priorities uses its weekday priorities', () => {
  assert.equal(resolveDay(standard, null, '• Gym').priorities, '• Gym');
  assert.equal(resolveDay(standard, { mode: 'patch', changes: [] }, '• Gym').priorities, '• Gym');
});

test('a day with its own priorities keeps them, even when empty', () => {
  assert.equal(resolveDay(standard, { mode: 'full', items: [], priorities: '• Rest' }, '• Gym').priorities, '• Rest');
  assert.equal(resolveDay(standard, { mode: 'full', items: [], priorities: '' }, '• Gym').priorities, '');
});

test('merging changes keeps the day priorities', () => {
  const existing = { mode: 'patch', changes: [], priorities: '• Rest' };
  assert.equal(mergeDayDoc(existing, 'day-patch', []).priorities, '• Rest');
  assert.equal(mergeDayDoc(existing, 'day-full', []).priorities, '• Rest');
  assert.equal(mergeDayDoc({ mode: 'full', items: [], priorities: '• A' }, 'day-patch', []).priorities, '• A');
  assert.equal('priorities' in mergeDayDoc(null, 'day-patch', []), false);
});

test('the dated version in force also gives its priorities', () => {
  const versions = [
    { dow: 1, from: '2026-11-01', items: [], priorities: '• Old' },
    { dow: 1, from: '2026-11-20', items: [], priorities: '• New' },
  ];
  assert.equal(versionFor(versions, 1, '2026-11-19').priorities, '• Old');
  assert.equal(versionFor(versions, 1, '2026-11-25').priorities, '• New');
  assert.equal(versionFor(versions, 2, '2026-11-25'), null);
});

test('a line of dashes in the priorities is a separator line where it is written', () => {
  assert.equal(pickPriorities('Finish report; ---; Call Sam\n----\nGym'), '• Finish Report\n---\n• Call Sam\n---\n• Gym');
  assert.equal(pickPriorities('---'), '---');
});

test('the "+" extras box takes its saved tag, and shows "Today" by default', () => {
  const tagged = resolveDay(standard, { mode: 'patch', changes: [], extras: '• Call Sam' }, '• Gym', 'urgent');
  assert.match(tagged.priorities, /^• Gym\n---Urgent\n\+\+\+today\n• Call Sam\n---$/);
  const untagged = resolveDay(standard, { mode: 'patch', changes: [], extras: '• Call Sam' }, '• Gym');
  assert.match(untagged.priorities, /^• Gym\n---\n\+\+\+today\n• Call Sam\n---$/);
});

test('a tag on the box after the "+" box shows there, and saving it again changes that same box', () => {
  // The separator before the "+" marker belongs to the box after the "+" box (here: Evening).
  const saved = '• Gym\n---Hjg\n+++\n• Gist News\n• Deep Sleep';
  const shown = resolveDay([], { priorities: saved, extras: '• Call Sam' }, '', 'Kjh').priorities;
  assert.equal(shown, '• Gym\n---\n---Kjh\n+++today\n• Call Sam\n---Hjg\n• Gist News\n• Deep Sleep');
  // Saving the Evening box writes the line that the schedule page shows as its tag.
  const at = savedBoxIndex(shown, saved, 3);
  const written = setSegmentLabel(saved, at, 'Dinner');
  const after = resolveDay([], { priorities: written, extras: '• Call Sam' }, '', 'Kjh').priorities;
  assert.ok(after.includes('---Dinner\n• Gist News'));
});

test('the second box is the second box that is not the "+" box', () => {
  const text = '---Morning\n• Gym\n---\n• Report\n---Evening\n• Walk\n+++\n• Call Sam';
  const shown = resolveDay([], { priorities: text.replace('+++\n', '') }, '', '').priorities;
  // Boxes: 1 Morning (Gym), 2 Report, 3 Evening (Walk), and the "+" box is not a fixed box
  assert.equal(isSecondBox(shown, 2), true);
  assert.equal(isSecondBox(shown, 1), false);
  assert.equal(isSecondBox(shown, 3), false);
});
