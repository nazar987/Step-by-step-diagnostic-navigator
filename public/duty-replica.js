(function () {
  'use strict';

  const fields = ['name', 'locality', 'street', 'address', 'mobile', 'phone'];
  const shiftCodes = new Set(['Х', 'В', 'О', 'У', 'б/с']);
  const identifier = /^[a-z0-9-]{1,60}$/;
  const MAX_CLOCK_ENTRIES = 64;

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function isIdentifier(value) {
    return typeof value === 'string' && identifier.test(value);
  }

  function validDate(value) {
    const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!parts) return false;
    const [, year, month, day] = parts.map(Number);
    return year >= 1900 && month >= 1 && month <= 12 && day >= 1 &&
      day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  function describeKey(key) {
    const parts = /^(employee|shift)\/([a-z0-9-]{1,60})\/([^/]+)$/.exec(key);
    if (!parts) throw new Error('Invalid replica record key');
    const [, type, employeeId, member] = parts;
    if (type === 'shift' && validDate(member)) return { type, employeeId, date: member };
    if (type === 'employee' && (member === 'order' || fields.includes(member))) {
      return { type, employeeId, field: member };
    }
    throw new Error('Invalid replica record key');
  }

  function validEmployeeValue(field, value) {
    if (field === 'order') return Number.isSafeInteger(value) && value >= 0;
    if (typeof value !== 'string' || value.trim() !== value) return false;
    const limit = field === 'mobile' || field === 'phone' ? 60 : 120;
    return value.length <= limit && (field !== 'name' || value.length > 0);
  }

  function validateValue(record, value) {
    if (value === null) return;
    const valid = record.type === 'shift' ? shiftCodes.has(value) : validEmployeeValue(record.field, value);
    if (!valid) throw new Error('Invalid replica value');
  }

  function compare(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function normalizeClock(clock) {
    if (!isObject(clock)) throw new Error('Invalid replica revision');
    const actors = Object.keys(clock).sort();
    if (actors.length > MAX_CLOCK_ENTRIES) throw new Error('Replica clock exceeds its supported size');
    const normalized = Object.create(null);
    for (const actor of actors) {
      const count = clock[actor];
      if (!identifier.test(actor) || !Number.isSafeInteger(count) || count < 1) {
        throw new Error('Invalid replica revision');
      }
      normalized[actor] = count;
    }
    return normalized;
  }

  // A revision supersedes a candidate only if it includes everything that
  // candidate had observed and at least one later edit.
  function supersedes(candidate, other) {
    for (const [actor, count] of Object.entries(other)) {
      if ((candidate[actor] ?? 0) < count) return false;
    }
    return Object.entries(candidate).some(([actor, count]) => count > (other[actor] ?? 0));
  }

  function combine(versions) {
    const distinct = new Map(versions.map(version => [JSON.stringify(version), version]));
    const revisions = [...distinct.values()];
    const withAuthor = new Set(revisions
      .filter(version => version.author !== undefined)
      .map(version => JSON.stringify([version.clock, version.value])));
    const live = [...distinct].filter(([, version]) => {
      // Older peers can echo the same causal revision without its author.
      if (version.author === undefined && withAuthor.has(JSON.stringify([version.clock, version.value]))) {
        return false;
      }
      return !revisions.some(other => supersedes(other.clock, version.clock));
    });
    live.sort(([leftKey, left], [rightKey, right]) =>
      Number(left.value === null) - Number(right.value === null) ||
      compare(JSON.stringify(left.value), JSON.stringify(right.value)) || compare(leftKey, rightKey));
    if (live.length > MAX_CLOCK_ENTRIES) throw new Error('Replica record has too many revisions');
    return live.map(([, version]) => version);
  }

  function restoreRevision(record, version) {
    if (!isObject(version)) throw new Error('Invalid replica revision');
    validateValue(record, version.value);
    const clock = normalizeClock(version.clock);
    const restored = { clock, value: version.value };
    if (Object.hasOwn(version, 'author')) {
      if (!isIdentifier(version.author) || !Object.hasOwn(clock, version.author)) {
        throw new Error('Invalid replica author');
      }
      restored.author = version.author;
    } else {
      const actors = Object.keys(clock);
      if (actors.length === 1) restored.author = actors[0];
    }
    return restored;
  }

  function restore(document) {
    if (!isObject(document) || document.version !== 1 || !isIdentifier(document.actor) || !isObject(document.records)) {
      throw new Error('Invalid schedule replica');
    }
    const records = Object.create(null);
    for (const [key, versions] of Object.entries(document.records)) {
      const record = describeKey(key);
      if (!Array.isArray(versions) || !versions.length || versions.length > MAX_CLOCK_ENTRIES) {
        throw new Error('Invalid replica revisions');
      }
      records[key] = combine(versions.map(version => restoreRevision(record, version)));
    }
    return { version: 1, actor: document.actor, records };
  }

  function flattenEmployees(roster, data) {
    const employees = new Set();
    for (const employee of roster) {
      if (!isObject(employee) || !isIdentifier(employee.id) || employees.has(employee.id)) {
        throw new Error('Invalid employee');
      }
      employees.add(employee.id);
      for (const field of fields) {
        const value = employee[field];
        if (typeof value !== 'string') throw new Error('Invalid employee field');
        validateValue({ type: 'employee', field }, value);
        data.set('employee/' + employee.id + '/' + field, value);
      }
    }
    return employees;
  }

  function flatten(state) {
    if (!isObject(state) || state.version !== 1 || !Array.isArray(state.employees) ||
        !isObject(state.shifts)) throw new Error('Invalid schedule');
    const data = new Map();
    const employees = flattenEmployees(state.employees, data);
    for (const [id, row] of Object.entries(state.shifts)) {
      if (!employees.has(id) || !isObject(row)) throw new Error('Invalid shift row');
      for (const [date, code] of Object.entries(row)) {
        if (!validDate(date) || !shiftCodes.has(code)) throw new Error('Invalid shift');
        data.set('shift/' + id + '/' + date, code);
      }
    }
    return data;
  }

  function create(state, actor = globalThis.crypto.randomUUID()) {
    if (!isIdentifier(actor)) throw new Error('Invalid replica actor');
    const data = flatten(state);
    state.employees.forEach(({ id }, index) => data.set('employee/' + id + '/order', index));
    const records = Object.create(null);
    // With no edit history yet, identical values share a common revision. A
    // migrated value that differs is retained alongside the other candidate.
    for (const [key, value] of data) records[key] = [{ clock: Object.create(null), value }];
    return { version: 1, actor, records };
  }

  function view(replica) {
    const roster = new Map();
    const marks = [];
    const conflicts = [];
    for (const key of Object.keys(replica.records).sort()) {
      const record = describeKey(key);
      const { type, employeeId, field, date } = record;
      const versions = replica.records[key];
      const values = [...new Set(versions.map(version => version.value))];
      const [value] = values;
      if (values.length > 1 && field !== 'order') {
        const authors = values.map(choice => [...new Set(versions
          .filter(version => version.value === choice && version.author !== undefined)
          .map(version => version.author))].sort());
        conflicts.push({ key, ...record, values, authors });
      }
      if (value === null) continue;
      if (type === 'shift') {
        marks.push([employeeId, date, value]);
      } else {
        if (!roster.has(employeeId)) {
          roster.set(employeeId, { order: Number.MAX_SAFE_INTEGER, employee: {
            id: employeeId, name: '', locality: '', street: '', address: '', mobile: '', phone: ''
          } });
        }
        const item = roster.get(employeeId);
        if (field === 'order') item.order = value;
        else item.employee[field] = value;
      }
    }
    const employees = [...roster.values()]
      .filter(item => item.employee.name)
      .sort((a, b) => a.order - b.order || compare(a.employee.id, b.employee.id))
      .map(item => item.employee);
    const shifts = Object.create(null);
    const employeeIds = new Set(employees.map(employee => employee.id));
    for (const [id, date, code] of marks) {
      if (employeeIds.has(id)) (shifts[id] ||= {})[date] = code;
    }
    return { state: { version: 1, employees, shifts }, conflicts };
  }

  function nextRevision(replica, key, value) {
    const clock = Object.create(null);
    for (const version of replica.records[key] ?? []) {
      for (const [actor, count] of Object.entries(version.clock)) {
        clock[actor] = Math.max(clock[actor] ?? 0, count);
      }
    }
    clock[replica.actor] = (clock[replica.actor] ?? 0) + 1;
    return [{ clock: normalizeClock(clock), value, author: replica.actor }];
  }

  function changedValues(previous, next) {
    const changes = new Map();
    const keys = new Set([...previous.keys(), ...next.keys()]);
    for (const key of keys) {
      const value = next.get(key) ?? null;
      if (value !== (previous.get(key) ?? null)) changes.set(key, value);
    }
    return changes;
  }

  function updateRosterChanges(changes, records, { previous, next, values }) {
    const previousIds = new Set(previous.map(employee => employee.id));
    const nextIds = new Set(next.map(employee => employee.id));
    const added = [...nextIds].filter(id => !previousIds.has(id));
    const addedIds = new Set(added);
    const removed = new Set([...previousIds].filter(id => !nextIds.has(id)));
    let order = -1;
    for (const [key, versions] of Object.entries(records)) {
      const { employeeId, field, type } = describeKey(key);
      if (field === 'order' && versions[0].value !== null) order = Math.max(order, versions[0].value);
      const obsoleteShift = type === 'shift' && addedIds.has(employeeId) && !values.has(key);
      if ((removed.has(employeeId) || obsoleteShift) && versions.some(version => version.value !== null)) {
        changes.set(key, null);
      }
    }
    for (const id of added) changes.set('employee/' + id + '/order', ++order);
  }

  function edit(replica, nextState) {
    const previous = view(replica).state;
    const before = flatten(previous);
    const after = flatten(nextState);
    const changes = changedValues(before, after);
    updateRosterChanges(changes, replica.records, {
      previous: previous.employees, next: nextState.employees, values: after,
    });
    if (!changes.size) return replica;
    const records = { ...replica.records };
    for (const [key, value] of changes) records[key] = nextRevision(replica, key, value);
    return { ...replica, records };
  }

  function merge(replica, document) {
    const remote = restore(document);
    let records = replica.records;
    for (const [key, incoming] of Object.entries(remote.records)) {
      const local = replica.records[key] ?? [];
      const combined = combine([...local, ...incoming]);
      if (JSON.stringify(combined) === JSON.stringify(local)) continue;
      if (records === replica.records) records = { ...records };
      records[key] = combined;
    }
    return records === replica.records ? replica : { ...replica, records };
  }

  function resolve(replica, key, value) {
    const record = describeKey(key);
    validateValue(record, value);
    const values = new Set((replica.records[key] ?? []).map(version => version.value));
    if (values.size < 2 || !values.has(value)) return replica;
    if (record.type === 'employee' && record.field === 'name' && value === null) {
      const state = view(replica).state;
      state.employees = state.employees.filter(employee => employee.id !== record.employeeId);
      delete state.shifts[record.employeeId];
      return edit(replica, state);
    }
    return { ...replica, records: { ...replica.records, [key]: nextRevision(replica, key, value) } };
  }

  globalThis.DutyReplica = Object.freeze({ create, restore, edit, merge, resolve, view });
}());
