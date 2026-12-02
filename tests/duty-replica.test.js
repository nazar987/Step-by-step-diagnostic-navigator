import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../public/duty-replica.js';

const { create, restore, edit, merge, resolve, view } = globalThis.DutyReplica;
const firstDay = '2026-12-01';
const secondDay = '2026-12-02';
const thirdDay = '2026-12-03';
const employeeId = 'sample-1';
const employee = (id = employeeId, name = 'Сотрудник 1') => ({
  id, name, locality: '', street: '', address: '', mobile: '', phone: ''
});
const initialState = () => ({
  version: 1,
  employees: [employee()],
  shifts: { [employeeId]: { [firstDay]: 'Х' } }
});

function change(replica, update) {
  const { state } = view(replica);
  update(state);
  return edit(replica, state);
}

test('Different offline shift edits merge with no conflict and retries do not change the replica', () => {
  const first = create(initialState(), 'first');
  const second = create(initialState(), 'second');
  assert.equal(merge(first, second), first);
  assert.equal(edit(first, view(first).state), first);

  const editedFirst = change(first, state => { state.shifts[employeeId][firstDay] = 'В'; });
  const editedSecond = change(second, state => { state.shifts[employeeId][secondDay] = 'О'; });
  const syncedFirst = merge(editedFirst, editedSecond);
  const syncedSecond = merge(editedSecond, editedFirst);

  assert.deepEqual(view(syncedFirst), view(syncedSecond));
  assert.deepEqual(view(syncedFirst).state.shifts[employeeId], { [firstDay]: 'В', [secondDay]: 'О' });
  assert.deepEqual(view(syncedFirst).conflicts, []);
  assert.equal(merge(syncedFirst, editedSecond), syncedFirst);
  assert.equal(merge(syncedFirst, syncedSecond), syncedFirst);
  assert.equal(restore(JSON.parse(JSON.stringify(syncedFirst))).actor, 'first');
  assert.deepEqual(view(restore(JSON.parse(JSON.stringify(syncedFirst)))), view(syncedFirst));
});

test('Concurrent deletion and reassignment of the same shift surface both choices', () => {
  const first = create(initialState(), 'first');
  const second = create(initialState(), 'second');
  const deleted = change(first, state => { delete state.shifts[employeeId][firstDay]; });
  const assigned = change(second, state => { state.shifts[employeeId][firstDay] = 'У'; });
  const disputed = merge(deleted, assigned);
  const key = 'shift/' + employeeId + '/' + firstDay;

  assert.deepEqual(view(disputed), view(merge(assigned, deleted)));
  assert.deepEqual(view(disputed).conflicts, [
    { key, type: 'shift', employeeId, date: firstDay, values: ['У', null], authors: [['second'], ['first']] }
  ]);
  assert.equal(resolve(disputed, key, 'О'), disputed);
  const settled = resolve(disputed, key, null);
  assert.equal(settled.records[key][0].author, 'first');
  assert.equal(merge(settled, assigned), settled);
  const other = merge(assigned, settled);
  assert.deepEqual(view(other), view(settled));
  assert.deepEqual(view(other).conflicts, []);
  assert.equal(view(other).state.shifts[employeeId]?.[firstDay], undefined);
});

test('Legacy differences are retained and concurrent identical edits are one visible choice', () => {
  const legacy = initialState();
  legacy.shifts[employeeId][firstDay] = 'В';
  const first = create(initialState(), 'first');
  const second = create(legacy, 'second');
  const disputed = merge(first, second);
  const key = 'shift/' + employeeId + '/' + firstDay;
  assert.deepEqual(new Set(view(disputed).conflicts[0].values), new Set(['Х', 'В']));
  assert.deepEqual(view(disputed).conflicts[0].authors, [[], []]);
  assert.equal(merge(resolve(disputed, key, 'В'), second).records[key].length, 1);

  const setStudyLeave = replica => change(replica, state => { state.shifts[employeeId][firstDay] = 'У'; });
  const agreed = merge(setStudyLeave(first), setStudyLeave(second));
  assert.equal(view(agreed).state.shifts[employeeId][firstDay], 'У');
  assert.deepEqual(view(agreed).conflicts, []);
});

test('Conflict attribution groups contributors and survives exchanges with legacy replicas', () => {
  const key = 'shift/' + employeeId + '/' + firstDay;
  const first = change(create(initialState(), 'first'), state => { state.shifts[employeeId][firstDay] = 'В'; });
  const second = change(create(initialState(), 'second'), state => { state.shifts[employeeId][firstDay] = 'В'; });
  const third = change(create(initialState(), 'third'), state => { state.shifts[employeeId][firstDay] = 'У'; });
  const legacyThird = JSON.parse(JSON.stringify(third));
  delete legacyThird.records[key][0].author;
  const disputed = merge(merge(first, second), legacyThird);
  assert.deepEqual(view(disputed).conflicts[0].values, ['В', 'У']);
  assert.deepEqual(view(disputed).conflicts[0].authors, [['first', 'second'], ['third']]);

  const resolved = resolve(disputed, key, 'В');
  const legacyEcho = JSON.parse(JSON.stringify(resolved));
  delete legacyEcho.records[key][0].author;
  const unknown = restore(legacyEcho);
  assert.equal(unknown.records[key][0].author, undefined);
  assert.equal(merge(resolved, legacyEcho), resolved);
  const enriched = merge(unknown, resolved);
  assert.equal(enriched.records[key][0].author, 'first');
  assert.equal(enriched.records[key].length, 1);
});

test('Contact fields merge independently and deleting a profile clears its remembered shifts', () => {
  const first = create(initialState(), 'first');
  const second = create(initialState(), 'second');
  const withMobile = change(first, state => { state.employees[0].mobile = '123'; });
  const withPhone = change(second, state => { state.employees[0].phone = '456'; });
  const synced = merge(withMobile, withPhone);
  assert.deepEqual(view(synced).state.employees, [{ ...employee(), mobile: '123', phone: '456' }]);
  assert.deepEqual(view(synced).conflicts, []);

  const addedShift = change(withPhone, state => { state.shifts[employeeId][thirdDay] = 'Х'; });
  const deletion = change(synced, state => {
    state.employees = [];
    delete state.shifts[employeeId];
  });
  const afterDeletion = merge(deletion, addedShift);
  assert.deepEqual(view(afterDeletion).state.employees, []);
  assert.deepEqual(Object.keys(view(afterDeletion).state.shifts), []);

  const restoredProfile = change(afterDeletion, state => { state.employees.push(employee()); });
  assert.deepEqual(view(restoredProfile).state.employees, [employee()]);
  assert.deepEqual(Object.keys(view(restoredProfile).state.shifts), []);
  assert.equal(merge(restoredProfile, addedShift), restoredProfile);
});

test('New profiles append after existing profiles and both devices converge on the same roster order', () => {
  const first = create(initialState(), 'first');
  const second = create(initialState(), 'second');
  const editedFirst = change(first, state => { state.employees.push(employee('e-one', 'Первый')); });
  const editedSecond = change(second, state => { state.employees.push(employee('e-two', 'Второй')); });
  const syncedFirst = merge(editedFirst, editedSecond);
  const syncedSecond = merge(editedSecond, editedFirst);
  assert.deepEqual(view(syncedFirst), view(syncedSecond));
  assert.deepEqual(view(syncedFirst).state.employees.map(({ id }) => id), [employeeId, 'e-one', 'e-two']);
});

test('Malformed remote edits are rejected without changing the saved replica', () => {
  const local = create(initialState(), 'first');
  const valid = create(initialState(), 'second');
  const invalidDate = JSON.parse(JSON.stringify(valid));
  invalidDate.records['shift/' + employeeId + '/2026-02-29'] = [{ clock: {}, value: 'Х' }];
  const invalidActor = JSON.parse(JSON.stringify(valid));
  invalidActor.records['shift/' + employeeId + '/' + firstDay][0].clock =
    JSON.parse('{"__proto__":1}');
  const invalidCode = JSON.parse(JSON.stringify(valid));
  invalidCode.records['shift/' + employeeId + '/' + firstDay][0].value = 'other';
  const invalidAuthor = JSON.parse(JSON.stringify(valid));
  invalidAuthor.records['shift/' + employeeId + '/' + firstDay][0].author = 'first';
  const before = JSON.stringify(local);
  assert.throws(() => merge(local, invalidDate), /Invalid replica record key/);
  assert.throws(() => merge(local, invalidActor), /Invalid replica revision/);
  assert.throws(() => merge(local, invalidCode), /Invalid replica value/);
  assert.throws(() => merge(local, invalidAuthor), /Invalid replica author/);
  assert.equal(JSON.stringify(local), before);
});
