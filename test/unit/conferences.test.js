import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { abstractDeadline, aoeDeadline, calendarDateStatus, conferenceStart, deadlineInstant, deadlineStatus, effectiveDeadlineMode, filterSchedule, formatCalendarDate, formatDeadlineTime, groupConferences, scheduleSuggestions, submissionDeadline } from '../../src/csconfs/schedule-data.js';
import { renderScheduleCard } from '../../src/csconfs/schedule-render.js';
import { buildSubmissionContent, conferenceSubmission } from '../../src/submission.js';
test('conference schedules group cycles and filter by conference year, venue set, and area', () => {
  const conferences = [
    { name: 'VLDB', year: 2027, venueKeys: ['vldb'], deadline: '2026-09-01', date: 'August 2027', description: 'Databases', note: 'Cycle 1' },
    { name: 'VLDB', year: 2027, venueKeys: ['vldb'], deadline: '2026-10-01', date: 'August 2027', description: 'Databases', note: 'Cycle 2' },
    { name: 'PLDI', year: 2027, venueKeys: ['pldi'], deadline: '2026-11-10', date: 'June 2027', description: 'Programming language design' },
    { name: 'Old', year: 2026, venueKeys: ['pldi'], deadline: '2025-01-01', date: 'January 2026' }
  ];
  const now = Date.UTC(2026, 7, 19);
  assert.equal(groupConferences(conferences).length, 3);
  assert.deepEqual(filterSchedule(conferences, {
    startYear: 2026, endYear: 2027, confSet: 'csrankings-default', query: 'databases', upcomingOnly: true, now
  }).map(group => [group[0].name, group.length]), [['VLDB', 2]]);
  assert.deepEqual(filterSchedule(conferences, {
    startYear: 2027, endYear: 2027, confSet: 'csrankings-default', query: 'Programming Languages', upcomingOnly: true, now
  }).map(group => group[0].name), ['PLDI']);
  assert.equal(filterSchedule(conferences, {
    startYear: 2026, endYear: 2026, confSet: 'csrankings-default', query: '', upcomingOnly: true, now
  }).length, 0);
});

test('deadline: past lists conferences already held, most recent first', () => {
  const conferences = [
    { name: 'Older', year: 2026, venueKeys: ['pldi'], deadline: '2025-09-01', date: 'February 2026' },
    { name: 'Recent', year: 2026, venueKeys: ['pldi'], deadline: '2025-12-01', date: 'June 2026' },
    { name: 'Ahead', year: 2026, venueKeys: ['pldi'], deadline: '2026-03-01', date: 'October 2026' }
  ];
  const now = Date.UTC(2026, 7, 19);
  const names = (query) => filterSchedule(conferences, { startYear: 2026, endYear: 2026, confSet: 'all-union', query, now }).map(group => group[0].name);
  assert.deepEqual(names('deadline: past'), ['Recent', 'Older']);
  assert.deepEqual(names(''), ['Ahead']);
  assert.deepEqual(names('deadline: all'), ['Ahead', 'Recent', 'Older']);
});

test('free-text searches include past editions (newest first) and match years, while browsing stays upcoming', () => {
  const conferences = [
    { name: 'PLDI', year: 2027, venueKeys: ['pldi'], deadline: '2026-11-12', date: 'June 5–11, 2027' },
    { name: 'PLDI', year: 2026, venueKeys: ['pldi'], deadline: '2025-11-13', date: 'June 15–19, 2026' },
    { name: 'PLDI', year: 2024, venueKeys: ['pldi'], deadline: '2023-11-16', date: 'June 24, 2024' },
    { name: 'PLDI', year: 2025, venueKeys: ['pldi'], deadline: '2024-11-14', date: 'June 16, 2025' }
  ];
  const now = Date.UTC(2026, 7, 19);
  assert.equal(effectiveDeadlineMode(''), 'upcoming');
  assert.equal(effectiveDeadlineMode('area: security loc: europe'), 'upcoming');
  assert.equal(effectiveDeadlineMode('PLDI'), 'all');
  assert.equal(effectiveDeadlineMode('PLDI deadline: upcoming'), 'upcoming');

  assert.deepEqual(
    filterSchedule(conferences, { startYear: 2020, endYear: 2028, query: 'PLDI', now }).map(g => g[0].year),
    [2027, 2026, 2025, 2024]
  );
  assert.deepEqual(
    filterSchedule(conferences, { startYear: 2020, endYear: 2028, query: 'PLDI 2025', now }).map(g => g[0].year),
    [2025]
  );
  assert.deepEqual(
    filterSchedule(conferences, { startYear: 2020, endYear: 2028, query: 'PLDI deadline: upcoming', now }).map(g => g[0].year),
    [2027]
  );

  assert.match(renderScheduleCard([conferences[1]], now), /schedule-card is-past/);
  assert.match(renderScheduleCard([conferences[1]], now), /schedule-past[^>]*>Past</);
  assert.doesNotMatch(renderScheduleCard([conferences[0]], now), /schedule-card is-past/);
});

test('conference schedule date handling preserves calendar dates and uses AoE', () => {
  assert.equal(aoeDeadline('2026-09-01'), Date.UTC(2026, 8, 2, 11, 59, 59, 999));
  assert.equal(conferenceStart('July 7–9, 2027', 2027), Date.UTC(2027, 6, 7));
  assert.equal(conferenceStart('10–14 May, 2028', 2028), Date.UTC(2028, 4, 10));
  assert.equal(formatCalendarDate('January 10-16, 2027'), 'January 10-16, 2027');
  assert.equal(deadlineStatus('TBD', Date.UTC(2026, 0, 1)).text, 'TBD');
  assert.equal(deadlineStatus('2026-01-01', Date.UTC(2026, 0, 3)).text, 'Passed');
});

test('a recorded cutoff time overrides the AoE default (OSDI 27 closed 17:59 EST)', () => {
  const osdi = { name: 'OSDI', year: 2027, venueKeys: ['osdi'], abstractDeadline: '2026-12-01', deadline: '2026-12-08', deadlineTime: '17:59-05:00', date: 'July 7–9, 2027' };
  assert.equal(abstractDeadline(osdi), Date.UTC(2026, 11, 1, 22, 59, 59, 999));
  assert.equal(submissionDeadline(osdi), Date.UTC(2026, 11, 8, 22, 59, 59, 999));
  assert.equal(deadlineInstant('2026-12-01', 'AoE'), aoeDeadline('2026-12-01'));
  assert.equal(deadlineInstant('2026-12-01', null), aoeDeadline('2026-12-01'));
  assert.equal(deadlineInstant('2026-12-01', '23:59Z'), Date.UTC(2026, 11, 1, 23, 59, 59, 999));
  assert.equal(deadlineInstant('2026-12-01', '23:59+05:30'), Date.UTC(2026, 11, 1, 18, 29, 59, 999));
  assert.equal(abstractDeadline({ ...osdi, abstractDeadlineTime: 'AoE' }), aoeDeadline('2026-12-01'));
  assert.equal(formatDeadlineTime('17:59-05:00'), '17:59 UTC\u22125');
  assert.equal(formatDeadlineTime('23:59+05:30'), '23:59 UTC+5:30');
  assert.equal(formatDeadlineTime('23:59Z'), '23:59 UTC');
  assert.equal(formatDeadlineTime(null), null);

  // 23:30 UTC on Dec 1: past the real cutoff, though still Dec 1 everywhere west of UTC and open under AoE.
  const afterCutoff = Date.UTC(2026, 11, 1, 23, 30);
  assert.equal(deadlineStatus('2026-12-01', afterCutoff).className, 'is-urgent');
  assert.equal(deadlineStatus(osdi.abstractDeadline, afterCutoff, osdi.deadlineTime).text, 'Passed');
  const card = renderScheduleCard([osdi], afterCutoff);
  assert.match(card, /<div class="is-passed"><dt>Abstract<\/dt>/);
  assert.match(card, /17:59 UTC\u22125/);
  assert.doesNotMatch(card, /AoE\?/);
  assert.match(renderScheduleCard([{ ...osdi, deadlineTime: undefined }], afterCutoff), /AoE\?/);
});

test('deadline countdown counts hours in the last two days', () => {
  const deadline = Date.UTC(2026, 11, 1, 22, 59, 59, 999);
  assert.equal(deadlineStatus('2026-12-01', deadline - 5 * 3600000, '17:59-05:00').text, 'in 5 hours');
  assert.equal(deadlineStatus('2026-12-01', deadline - 20 * 60000, '17:59-05:00').text, 'in 20 min');
  assert.equal(deadlineStatus('2026-12-01', deadline - 47 * 3600000, '17:59-05:00').text, 'in 47 hours');
  assert.equal(deadlineStatus('2026-12-01', deadline - 3 * 86400000, '17:59-05:00').text, 'in 3 days');
});

test('calendar milestones (notification, rebuttal) use local day status rather than AoE hours', () => {
  const localDay = (y, m, d, h = 0, min = 10) => new Date(y, m - 1, d, h, min).getTime();
  assert.equal(calendarDateStatus('2026-12-16', localDay(2026, 12, 16, 0, 10)).text, 'Today');
  assert.equal(calendarDateStatus('2026-12-16', localDay(2026, 12, 15, 23, 50)).text, 'in 1 day');
  assert.equal(calendarDateStatus('2026-12-16', localDay(2026, 12, 17, 0, 5)).text, 'Passed');
  assert.equal(calendarDateStatus('TBD', localDay(2026, 12, 16)).text, 'TBD');

  assert.equal(calendarDateStatus('2026-11-05–2026-11-18', localDay(2026, 11, 1)).text, 'in 4 days');
  assert.equal(calendarDateStatus('2026-11-05–2026-11-18', localDay(2026, 11, 10)).text, 'Now');
  assert.equal(calendarDateStatus('2026-11-05–2026-11-18', localDay(2026, 11, 19)).text, 'Passed');

  const iclr = {
    name: 'ICLR', year: 2027, venueKeys: ['iclr'],
    deadline: '2026-09-25', rebuttalDate: '2026-11-05–2026-11-18', notificationDate: '2026-12-16'
  };
  const onDec16 = renderScheduleCard([iclr], localDay(2026, 12, 16, 0, 10));
  assert.match(onDec16, /<dt>Notification<\/dt><dd>Dec 16, 2026 <span[^>]*>Today<\/span><\/dd>/);
  assert.doesNotMatch(onDec16, /in 30 hours/);
  const duringRebuttal = renderScheduleCard([iclr], localDay(2026, 11, 10, 12, 0));
  assert.match(duringRebuttal, /<dt>Rebuttal<\/dt><dd>Nov 5, 2026 – Nov 18, 2026 <span[^>]*>Now<\/span><\/dd>/);
});

test('conference schedule suggestions include compound venue aliases', () => {
  const suggestions = scheduleSuggestions([
    { name: 'UbiComp / ISWC', year: 2027, venueKeys: ['ubicomp', 'iswc'] },
    { name: 'SIGCSE TS', year: 2027, venueKeys: ['sigcse'] }
  ], 2027, 2027, 'all-union');
  assert.deepEqual(suggestions.conferences.map(item => item.label), ['SIGCSE TS', 'UbiComp / ISWC']);
  assert.ok(suggestions.areas.some(item => item.label === 'HCI'));
});

test('conference schedule cards preserve chair metadata safely', () => {
  const html = renderScheduleCard([{
    name: 'Example', year: 2027, venueKeys: ['pldi'], link: 'https://example.test',
    generalChair: 'Alice & Bob', programChair: '<script>alert(1)</script>', deadline: 'TBD'
  }], Date.UTC(2026, 0, 1));
  assert.match(html, /General chairs: Alice &amp; Bob/);
  assert.match(html, /Program chair: &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
});

test('local conference data preserves retired metadata and calendar dates', () => {
  const conferences = JSON.parse(fs.readFileSync(new URL('../../csconfs/data/conferences.json', import.meta.url), 'utf8'));
  assert.ok(conferences.length >= 1029);
  assert.ok(conferences.filter(conf => conf.generalChair).length >= 688);
  const icde = conferences.find(conf => conf.name === 'ICDE' && conf.year === 2025 && conf.note === 'Cycle 1/2');
  assert.equal(icde.deadline, '2024-08-02');
  assert.equal(icde.generalChair, 'Xiaofang Zhou, Qing Li');
});

test('conference submissions produce reviewable email and GitHub issue links', () => {
  const submission = {
    type: 'correction',
    target: { name: 'PLDI', year: 2027, note: null },
    sourceUrl: 'https://example.test/pldi-2027',
    entry: { name: 'PLDI', year: 2027, venueKeys: ['pldi'], deadline: '2026-11-08' }
  };
  const content = buildSubmissionContent(submission);
  assert.match(content, /Type: correction/);
  assert.match(content, /Target:\nName: PLDI\n\nYear: 2027/);
  assert.match(content, /Venue keys: pldi/);
  assert.match(content, /Deadline: 2026-11-08/);

  const email = new URL(conferenceSubmission.buildEmailUrl('PLDI 2027', content));
  assert.equal(email.protocol, 'mailto:');
  assert.equal(email.pathname, 'root@roars.dev');
  assert.match(email.searchParams.get('subject'), /PLDI 2027/);
  assert.match(email.searchParams.get('body'), /example\.test\/pldi-2027/);

  const issue = new URL(conferenceSubmission.buildGithubIssueUrl('PLDI 2027', content));
  assert.equal(issue.origin + issue.pathname, 'https://github.com/dynaroars/cspicks/issues/new');
  assert.match(issue.searchParams.get('title'), /PLDI 2027/);
  assert.ok(issue.searchParams.get('body').includes(content));
  assert.doesNotMatch(issue.searchParams.get('body'), /```/);
});
