import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  analyzeSeries,
  applyResearchResults,
  failureKind,
  invokeResearchAgent,
  parseChangedPaths,
  parseOptions,
  proposalValidationError,
  projectedEditionDeadline,
  projectedNextDeadline,
  selectDueSeries,
} from '../../scripts/csconfs-maintain.mjs';

function record(overrides = {}) {
  return {
    name: 'PLDI',
    venueKeys: ['pldi'],
    year: 2027,
    description: 'Programming Language Design and Implementation',
    link: 'https://pldi27.sigplan.org/',
    seriesLink: 'https://www.sigplan.org/Conferences/PLDI/',
    date: 'June 5–11, 2027',
    place: 'Atlanta, GA, USA',
    abstractDeadline: '2026-11-05',
    deadline: '2026-11-12',
    rebuttalDate: null,
    notificationDate: '2027-02-10',
    note: null,
    generalChair: null,
    programChair: 'Example Chair',
    acceptanceRate: null,
    submissions: null,
    estimated: false,
    verified: true,
    ...overrides,
  };
}

function result(records, overrides = {}) {
  return {
    status: 'complete',
    series: 'PLDI',
    summary: 'Checked the official CFP.',
    checkedUrls: ['https://pldi27.sigplan.org/track/pldi-2027-pldi'],
    proposals: [{
      action: 'update',
      year: 2027,
      records,
      recordsJson: JSON.stringify(records),
      sources: [{
        field: 'deadline',
        url: 'https://pldi27.sigplan.org/track/pldi-2027-pldi',
        evidence: 'The official CFP lists the submission deadline.',
      }],
    }],
    ...overrides,
  };
}

test('CS Confs maintenance options support bounded weekly runs and provider choice', () => {
  const options = parseOptions(['run', '--limit', '4', '--total', '12', '--agent', 'claude', '--no-push']);
  assert.equal(options.limit, 4);
  assert.equal(options.total, 12);
  assert.equal(options.agent, 'claude');
  assert.equal(options.push, false);
  assert.throws(() => parseOptions(['run', '--all', '--total', '12']), /cannot be combined/);
});

test('series analysis prioritizes missing deadlines and suspicious edition URLs', () => {
  const analysis = analyzeSeries('PLDI', [record({
    link: 'https://2026.pldi.example/',
    deadline: null,
    verified: false,
  })], null, { now: Date.parse('2026-09-01T00:00:00Z') });
  assert.equal(analysis.priority, 0);
  assert.ok(analysis.reasons.some((reason) => reason.includes('missing or TBD')));
  assert.ok(analysis.reasons.some((reason) => reason.includes('edition link names 2026')));
});

test('weekly selection honors NOT FOUND deferrals but --all overrides them', () => {
  const conferences = [record(), record({ name: 'POPL', venueKeys: ['popl'], description: 'Principles of Programming Languages' })];
  const checks = {
    version: 1,
    series: {
      PLDI: { lastCheckedAt: '2026-08-31T00:00:00Z', deferredUntil: '2026-09-20T00:00:00Z' },
      POPL: { lastCheckedAt: '2026-08-31T00:00:00Z', deferredUntil: null },
    },
  };
  const normal = selectDueSeries(conferences, checks, { now: Date.parse('2026-09-01T00:00:00Z'), limit: 10 });
  assert.deepEqual(normal.map((item) => item.name), []);
  const all = selectDueSeries(conferences, checks, { now: Date.parse('2026-09-01T00:00:00Z'), limit: 10, all: true });
  assert.deepEqual(all.map((item) => item.name).sort(), ['PLDI', 'POPL']);
});

test('selection waits a week after an incomplete check, even when deferredUntil is null', () => {
  const conferences = [record({ verified: false })];
  const checks = { version: 1, series: { PLDI: { lastCheckedAt: '2026-08-28T00:00:00Z', outcome: 'incomplete', deferredUntil: null } } };
  assert.deepEqual(selectDueSeries(conferences, checks, { now: Date.parse('2026-09-01T00:00:00Z') }).map((item) => item.name), []);
  assert.deepEqual(selectDueSeries(conferences, checks, { now: Date.parse('2026-09-05T00:00:00Z') }).map((item) => item.name), ['PLDI']);
});

test('selection reserves half the batch for never-checked series', () => {
  const names = ['A1', 'A2', 'A3', 'A4', 'N1', 'N2', 'N3'];
  // A* series were checked 17 days ago (past the recheck interval) but still have unverified editions (priority 10); N* were never checked
  // and are otherwise fine (priority 30), so plain priority order would pick only A* series.
  const conferences = names.map((name) => record({ name, venueKeys: [name.toLowerCase()], description: name, verified: !name.startsWith('A') }));
  const checks = { version: 1, series: Object.fromEntries(names.filter((name) => name.startsWith('A'))
    .map((name) => [name, { lastCheckedAt: '2026-08-15T00:00:00Z', outcome: 'complete', deferredUntil: null }])) };
  const picked = selectDueSeries(conferences, checks, { now: Date.parse('2026-09-01T00:00:00Z'), limit: 4 });
  assert.deepEqual(picked.map((item) => item.name), ['A1', 'A2', 'N1', 'N2']);
});

test('an incomplete research result is deferred for 7 days', () => {
  const research = { status: 'incomplete', summary: 'conflicting dates', checkedUrls: [], proposals: [] };
  const { checks } = applyResearchResults([record()], { version: 1, series: {} }, [{ name: 'PLDI', research }], '2026-09-01T12:00:00.000Z');
  assert.equal(checks.series.PLDI.deferredUntil, '2026-09-08T12:00:00.000Z');
});

test('proposal validation accepts a sourced complete-edition deadline correction', () => {
  const before = [record()];
  const after = [record({ deadline: '2026-11-13' })];
  assert.equal(proposalValidationError(result(after), 'PLDI', before, { currentYear: 2026 }), null);
});

test('proposal validation checks deadline cutoff times: sourced, well-formed, never erased', () => {
  const timed = record({ deadlineTime: '17:59-05:00' });
  const sourced = (records) => result(records, { proposals: [{ ...result(records).proposals[0], sources: [
    ...result(records).proposals[0].sources,
    { field: 'deadlineTime', url: 'https://pldi27.sigplan.org/track/pldi-2027-pldi', evidence: 'Deadlines are 5:59 pm EST.' },
  ] }] });
  assert.equal(proposalValidationError(sourced([timed]), 'PLDI', [record()], { currentYear: 2026 }), null);
  assert.match(proposalValidationError(result([timed]), 'PLDI', [record()], { currentYear: 2026 }), /changed deadlineTime has no official source/);
  assert.match(proposalValidationError(sourced([record({ deadlineTime: '5:59 pm EST' })]), 'PLDI', [record()], { currentYear: 2026 }), /deadlineTime must be/);
  assert.match(proposalValidationError(sourced([record()]), 'PLDI', [timed], { currentYear: 2026 }), /cannot erase known deadlineTime/);
});

test('proposal validation rejects unsourced changes and erasing known dates', () => {
  const before = [record()];
  const unsourced = result([record({ place: 'New York, NY, USA' })]);
  assert.match(proposalValidationError(unsourced, 'PLDI', before, { currentYear: 2026 }), /changed place has no official source/);
  const erased = result([record({ deadline: null, verified: false })], {
    proposals: [{
      action: 'update', year: 2027, records: [record({ deadline: null, verified: false })], recordsJson: '[]',
      sources: [
        { field: 'deadline', url: 'https://pldi27.sigplan.org/', evidence: 'Deadline page.' },
        { field: 'verified', url: 'https://pldi27.sigplan.org/', evidence: 'Verification status.' },
      ],
    }],
  });
  assert.match(proposalValidationError(erased, 'PLDI', before, { currentYear: 2026 }), /cannot erase known deadline/);
});

test('proposal validation preserves existing cycles and historical statistics', () => {
  const cycleOne = record({ note: 'Cycle 1/2', acceptanceRate: 24.5, submissions: 800 });
  const cycleTwo = record({ note: 'Cycle 2/2', deadline: '2027-01-12', abstractDeadline: '2027-01-05', notificationDate: '2027-04-10', acceptanceRate: 24.5, submissions: 800 });
  const removedCycle = result([cycleOne]);
  assert.match(proposalValidationError(removedCycle, 'PLDI', [cycleOne, cycleTwo], { currentYear: 2026 }), /cannot remove an existing submission cycle/);

  const changedStatistics = result([record({ acceptanceRate: 99 })]);
  assert.match(proposalValidationError(changedStatistics, 'PLDI', [record()], { currentYear: 2026 }), /cannot change historical acceptanceRate/);
});

test('proposal validation rejects impossible date ordering and unsupported new editions', () => {
  const before = [record()];
  const temporal = result([record({ notificationDate: '2026-10-01' })], {
    proposals: [{
      action: 'update', year: 2027, records: [record({ notificationDate: '2026-10-01' })], recordsJson: '[]',
      sources: [{ field: 'notificationDate', url: 'https://pldi27.sigplan.org/', evidence: 'Notification date.' }],
    }],
  });
  assert.match(proposalValidationError(temporal, 'PLDI', before, { currentYear: 2026 }), /notification precedes submission deadline/);

  const added = record({ year: 2028, link: 'https://pldi28.sigplan.org/', date: 'June 2028', deadline: '2027-11-10', notificationDate: '2028-02-01' });
  const addition = result([added], {
    proposals: [{
      action: 'add', year: 2028, records: [added], recordsJson: JSON.stringify([added]),
      sources: [{ field: 'deadline', url: added.link, evidence: 'Deadline.' }],
    }],
  });
  assert.match(proposalValidationError(addition, 'PLDI', before, { currentYear: 2026 }), /needs an official edition source/);
});

test('applying research updates an edition atomically and records evidence', () => {
  const before = [record(), record({ year: 2026, link: 'https://pldi26.sigplan.org/', date: 'June 2026', deadline: '2025-11-10', notificationDate: '2026-02-01' })];
  const research = result([record({ deadline: '2026-11-13' })]);
  const applied = applyResearchResults(before, { version: 1, series: {} }, [{ name: 'PLDI', research }], '2026-09-01T12:00:00.000Z');
  assert.equal(applied.conferences.find((entry) => entry.year === 2027).deadline, '2026-11-13');
  assert.equal(applied.conferences.find((entry) => entry.year === 2026).deadline, '2025-11-10');
  assert.equal(applied.checks.series.PLDI.outcome, 'complete');
  assert.equal(applied.checks.series.PLDI.proposals[0].sources[0].field, 'deadline');
});

test('fake-agent adapter returns checkpointable structured research without tokens', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'csconfs-agent-'));
  const previous = process.env.CSCONFS_MAINTENANCE_FAKE_AGENT_DIR;
  try {
    const fake = result([record()]);
    await writeFile(join(directory, 'pldi.json'), `${JSON.stringify(fake)}\n`);
    process.env.CSCONFS_MAINTENANCE_FAKE_AGENT_DIR = directory;
    assert.deepEqual(await invokeResearchAgent('codex', { name: 'PLDI', jobId: 'test', reasons: [] }, [record()]), fake);
  } finally {
    if (previous === undefined) delete process.env.CSCONFS_MAINTENANCE_FAKE_AGENT_DIR;
    else process.env.CSCONFS_MAINTENANCE_FAKE_AGENT_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test('agent failure and Git status helpers recognize resumable conditions', () => {
  assert.equal(failureKind({ stdout: 'You have hit your weekly token limit', stderr: '' }), 'rate');
  assert.equal(failureKind({ stdout: '', stderr: 'not logged in' }), 'auth');
  assert.deepEqual(parseChangedPaths(' M csconfs/data/conferences.json\nR  old -> new\n'), [
    'csconfs/data/conferences.json',
    'new',
  ]);
});

test('proposal validation accepts other venues with empty venueKeys and keeps their marking', () => {
  const other = overrides => record({ name: 'NFM', venueKeys: [], other: true, area: 'soft', ...overrides });
  const before = [other()];
  assert.equal(proposalValidationError(result([other({ deadline: '2026-11-13' })], { series: 'NFM' }), 'NFM', before, { currentYear: 2026 }), null);
  assert.match(proposalValidationError(result([other({ area: 'plan' })], { series: 'NFM' }), 'NFM', before, { currentYear: 2026 }), /other-venue marking changed/);
  assert.match(proposalValidationError(result([record({ venueKeys: [] })]), 'PLDI', [record()], { currentYear: 2026 }), /needs venueKeys/);
  assert.match(proposalValidationError(result([other({ area: undefined })], { series: 'NFM' }), 'NFM', before, { currentYear: 2026 }), /need an area/);
});

test('a complete check still waits the minimum recheck interval when its gap persists', () => {
  // CHES-style: the edition is verified but has no conference-wide deadline, so it always looks like a gap.
  const conferences = [record({ deadline: null, abstractDeadline: null })];
  const checks = { version: 1, series: { PLDI: { lastCheckedAt: '2026-08-28T00:00:00Z', outcome: 'complete', deferredUntil: null } } };
  assert.deepEqual(selectDueSeries(conferences, checks, { now: Date.parse('2026-09-01T00:00:00Z') }).map((item) => item.name), []);
  assert.deepEqual(selectDueSeries(conferences, checks, { now: Date.parse('2026-09-08T00:00:00Z') }).map((item) => item.name), ['PLDI']);
});

test('series whose previous call closed around now rank first, ahead of other discovery gaps', () => {
  const now = Date.parse('2026-11-02T00:00:00Z');
  const conferences = [
    // MSR-like: last deadline late October 2025, no 2027 edition yet: its next call is likely open now.
    record({ name: 'MSR', venueKeys: ['msr'], description: 'MSR', year: 2026, abstractDeadline: null, deadline: '2025-10-30', notificationDate: null }),
    // FOCS-like: last deadline in April: discovery gap, but not urgent.
    record({ name: 'FOCS', venueKeys: ['focs'], description: 'FOCS', year: 2026, abstractDeadline: null, deadline: '2026-04-03', notificationDate: null }),
    record({ name: 'ALENEX', venueKeys: ['alenex'], description: 'ALENEX', year: 2026, abstractDeadline: null, deadline: '2025-08-01', notificationDate: null })
  ];
  assert.deepEqual(projectedNextDeadline([conferences[0]], now), { from: '2025-10-30', date: '2026-10-30' });
  const picked = selectDueSeries(conferences, { version: 1, series: {} }, { now, limit: 3 });
  assert.deepEqual(picked.map((item) => item.name), ['MSR', 'ALENEX', 'FOCS']);
  assert.match(picked[0].reasons.join('; '), /suggests the next call closes around 2026-10-30/);
});

test('a missing deadline that previous cycles put months away is not urgent', () => {
  const now = Date.parse('2026-11-02T00:00:00Z');
  const tacas = [
    record({ name: 'TACAS', venueKeys: ['tacas'], description: 'TACAS', year: 2027, abstractDeadline: null, deadline: '2026-10-16', notificationDate: null }),
    record({ name: 'TACAS', venueKeys: ['tacas'], description: 'TACAS', year: 2028, abstractDeadline: null, deadline: null, notificationDate: null, verified: false, estimated: true })
  ];
  assert.equal(projectedEditionDeadline(tacas, 2028), '2027-10-16');
  const soon = [
    record({ name: 'ATC', venueKeys: ['atc'], description: 'ATC', year: 2026, abstractDeadline: null, deadline: '2026-01-13', notificationDate: null }),
    record({ name: 'ATC', venueKeys: ['atc'], description: 'ATC', year: 2027, abstractDeadline: null, deadline: null, notificationDate: null, verified: false, estimated: true })
  ];
  const picked = selectDueSeries([...tacas, ...soon], { version: 1, series: {} }, { now, limit: 2 });
  assert.deepEqual(picked.map((item) => item.name), ['ATC', 'TACAS']);
  assert.ok(picked[0].priority < picked[1].priority);
  assert.match(picked[1].reasons.join('; '), /about 2027-10-16; not urgent/);
});
