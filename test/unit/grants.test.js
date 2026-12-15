import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { filterGrants, grantAudienceCounts, grantDeadlinePresentation, grantsSuggestions, parseGrants } from '../../src/grants/grants-data.js';

test('grants parser rejects malformed external data', () => {
  assert.throws(() => parseGrants({}), /Invalid grants dataset/);
  assert.throws(() => parseGrants([{ id: 'incomplete' }]), /Invalid grants dataset/);
  assert.throws(() => parseGrants([{
    id: 'bad-estimate', name: 'Example', shortName: 'Example', sponsor: 'Example', sponsorCategory: 'Government',
    targetAudience: ['Faculty'], whoFor: 'Faculty', deadline: 'Annual', deadlineMonth: 1, amount: '$1',
    summary: 'Example', eligibility: [], topics: [], url: 'https://example.com', estimated: 'yes'
  }]), /Invalid grants dataset/);
});

test('grants dataset contains required schema fields and is non-empty', async () => {
  const fileContent = await fs.readFile(new URL('../../public/grants.json', import.meta.url), 'utf8');
  const grants = JSON.parse(fileContent);

  assert.ok(Array.isArray(grants));
  assert.ok(grants.length >= 40, `Expected at least 40 grants, found ${grants.length}`);

  const requiredFields = ['id', 'name', 'sponsor', 'sponsorCategory', 'targetAudience', 'whoFor', 'deadline', 'summary', 'url'];
  const ids = new Set();

  for (const grant of grants) {
    for (const field of requiredFields) {
      assert.ok(grant[field] !== undefined && grant[field] !== null && grant[field] !== '',
        `Grant missing field "${field}": ${JSON.stringify(grant)}`);
    }
    assert.ok(!ids.has(grant.id), `Duplicate grant ID "${grant.id}"`);
    ids.add(grant.id);
    assert.ok(Array.isArray(grant.targetAudience) && grant.targetAudience.length > 0,
      `Grant ${grant.id} targetAudience should be a non-empty array`);
    if (grant.locations !== undefined) {
      assert.ok(Array.isArray(grant.locations) && grant.locations.length > 0,
        `Grant ${grant.id} locations should be a non-empty array when provided`);
    }
    if (grant.status !== undefined) {
      assert.equal(grant.status, 'historical', `Grant ${grant.id} has unsupported status`);
    }
    if (grant.lastVerifiedAt !== undefined) {
      assert.match(grant.lastVerifiedAt, /^\d{4}-\d{2}-\d{2}$/, `Grant ${grant.id} lastVerifiedAt should be YYYY-MM-DD`);
    }
  }
});

// Behavior tests read a frozen snapshot (test/fixtures/grants.json) so routine data edits can't break them;
// the schema test above is the one that checks the live file.
test('grants filtering separates current and historical programs', async () => {
  const fileContent = await fs.readFile(new URL('../fixtures/grants.json', import.meta.url), 'utf8');
  const grants = JSON.parse(fileContent);

  const historical = filterGrants(grants, { status: 'historical' });
  assert.ok(historical.length >= 6);
  assert.ok(historical.every(g => g.status === 'historical'));
  assert.ok(historical.some(g => g.id === 'google-faculty-research-awards'));

  const current = filterGrants(grants, { status: 'current' });
  assert.ok(current.length > historical.length);
  assert.ok(current.every(g => g.status !== 'historical'));

  const facebookHistory = filterGrants(grants, { query: 'historical Facebook faculty' });
  assert.ok(facebookHistory.some(g => g.id === 'meta-research-awards'));
});

test('annual past deadlines project to the next cycle and retain a sortable deadline month', async () => {
  const fileContent = await fs.readFile(new URL('../fixtures/grants.json', import.meta.url), 'utf8');
  const grants = JSON.parse(fileContent);
  const cnrFellows = grants.find(g => g.id === 'onr-cnr-fellows');

  assert.equal(cnrFellows.deadlineMonth, 7);
  assert.match(cnrFellows.deadline, /^July 3, 2026/);
  assert.deepEqual(
    grantDeadlinePresentation(cnrFellows, new Date('2026-09-14T12:00:00Z')),
    { text: 'Estimated July 3, 2027 (inaugural nomination deadline; ONR says the program will be offered annually)', estimated: true }
  );
  assert.ok(filterGrants(grants, { deadlineFilter: '7' }).some(g => g.id === 'onr-cnr-fellows'));
});

test('grants filtering filters by audience and sponsor category', async () => {
  const fileContent = await fs.readFile(new URL('../fixtures/grants.json', import.meta.url), 'utf8');
  const grants = JSON.parse(fileContent);

  // Filter by Faculty
  const facultyGrants = filterGrants(grants, { audience: 'faculty' });
  assert.ok(facultyGrants.length > 0);
  assert.ok(facultyGrants.every(g => (g.targetAudience || []).some(a => a.toLowerCase().includes('faculty'))));

  // Filter by PhD Students
  const phdGrants = filterGrants(grants, { audience: 'phd' });
  assert.ok(phdGrants.length > 0);
  assert.ok(phdGrants.every(g => (g.targetAudience || []).some(a => a.toLowerCase().includes('phd'))));

  // Filter by Industry sponsor
  const industryGrants = filterGrants(grants, { sponsorCategory: 'industry' });
  assert.ok(industryGrants.length > 0);
  assert.ok(industryGrants.every(g => g.sponsorCategory.toLowerCase().includes('industry')));

  // Filter by Government sponsor
  const govGrants = filterGrants(grants, { sponsorCategory: 'government' });
  assert.ok(govGrants.length > 0);
  assert.ok(govGrants.every(g => g.sponsorCategory.toLowerCase().includes('government')));
});

test('grants filtering performs text query search across name, sponsor, topics and summary', async () => {
  const fileContent = await fs.readFile(new URL('../fixtures/grants.json', import.meta.url), 'utf8');
  const grants = JSON.parse(fileContent);

  const nsfMatches = filterGrants(grants, { query: 'NSF' });
  assert.ok(nsfMatches.length >= 3);
  assert.ok(nsfMatches.some(g => g.id === 'nsf-career'));

  const googleMatches = filterGrants(grants, { query: 'Google' });
  assert.ok(googleMatches.length >= 2);
  assert.ok(googleMatches.some(g => g.id === 'google-phd-fellowship'));

  const darpaMatches = filterGrants(grants, { query: 'DARPA' });
  assert.ok(darpaMatches.length >= 2);
  assert.ok(darpaMatches.some(g => g.id === 'darpa-yfa'));

  const virginiaMatches = filterGrants(grants, { query: 'Virginia' });
  assert.ok(virginiaMatches.length >= 6);
  assert.ok(virginiaMatches.some(g => g.id === 'cci-cyber-as-a-service'));
  assert.ok(virginiaMatches.some(g => g.id === 'vipc-higher-education-proof-of-concept'));

  const stateMatches = filterGrants(grants, { query: 'Wyoming EPSCoR' });
  assert.ok(stateMatches.some(g => g.id === 'nsf-epscor-research-fellows'));

  const spaceGrantMatches = filterGrants(grants, { query: 'California Space Grant' });
  assert.ok(spaceGrantMatches.some(g => g.id === 'nasa-space-grant-consortia'));
});

test('grants suggestions extract awards, sponsors, topics, and audiences', async () => {
  const fileContent = await fs.readFile(new URL('../fixtures/grants.json', import.meta.url), 'utf8');
  const grants = JSON.parse(fileContent);

  const suggestions = grantsSuggestions(grants);
  assert.ok(Array.isArray(suggestions.awards) && suggestions.awards.length > 0);
  assert.ok(Array.isArray(suggestions.sponsors) && suggestions.sponsors.length > 0);
  assert.ok(Array.isArray(suggestions.topics) && suggestions.topics.length > 0);
  assert.ok(Array.isArray(suggestions.audiences) && suggestions.audiences.length > 0);

  assert.ok(suggestions.sponsors.some(s => s.label.includes('NSF') || s.label.includes('Google') || s.label.includes('DARPA')));
});

test('keywords replace audience, category, topic, deadline, and status dropdowns', async () => {
  const grants = JSON.parse(await fs.readFile(new URL('../fixtures/grants.json', import.meta.url), 'utf8'));
  const ids = list => list.map(grant => grant.id);
  for (const [query, filters] of [
    ['audience: students', { audience: 'students' }],
    ['audience: phd category: industry', { audience: 'phd', sponsorCategory: 'industry' }],
    ['category: foundation', { sponsorCategory: 'foundation' }],
    ['category: society', { sponsorCategory: 'society' }],
    ['deadline: rolling', { deadlineFilter: 'rolling' }],
    ['deadline: fixed', { deadlineFilter: 'fixed' }],
    ['deadline: 7', { deadlineFilter: '7' }],
    ['status: historical', { status: 'historical' }],
    ['status: all', {}]
  ]) assert.deepEqual(ids(filterGrants(grants, { query })), ids(filterGrants(grants, filters)), query);
  assert.ok(filterGrants(grants, { query: 'sponsor: NSF audience: faculty' }).length > 0);
  assert.ok(filterGrants(grants, { query: 'audience: faculty,phd' }).length > filterGrants(grants, { query: 'audience: faculty' }).length);
});

test('plain-text search matches sponsor category and audience without requiring keywords', async () => {
  const grants = JSON.parse(await fs.readFile(new URL('../fixtures/grants.json', import.meta.url), 'utf8'));
  const byCategory = filterGrants(grants, { sponsorCategory: 'industry' });
  const byPlainIndustry = filterGrants(grants, { query: 'industry' });
  assert.ok(byCategory.every(g => byPlainIndustry.some(m => m.id === g.id)), 'plain "industry" should find every industry-category award');
  const byPostdoc = filterGrants(grants, { audience: 'postdoc' });
  const byPlainPostdoc = filterGrants(grants, { query: 'postdoc' });
  assert.ok(byPostdoc.every(g => byPlainPostdoc.some(m => m.id === g.id)), 'plain "postdoc" should find every postdoc-audience award');
});

test('grant audience counts and masters filter work cleanly', async () => {
  const grants = JSON.parse(await fs.readFile(new URL('../fixtures/grants.json', import.meta.url), 'utf8'));
  const counts = Object.fromEntries(grantAudienceCounts(grants));
  assert.equal(counts.faculty, filterGrants(grants, { audience: 'faculty' }).length);
  assert.equal(counts.phd, filterGrants(grants, { audience: 'phd' }).length);
  assert.equal(counts.postdoc, filterGrants(grants, { audience: 'postdoc' }).length);
  assert.equal(counts.masters, filterGrants(grants, { audience: 'masters' }).length);
  assert.equal(counts.undergrad, filterGrants(grants, { audience: 'undergrad' }).length);
  assert.ok(counts.masters > 0, 'masters should match Master\'s Students');
});
