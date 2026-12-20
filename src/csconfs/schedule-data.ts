import { getConferenceAreaMap, publicationMatchesConferenceSet } from '../data.js';
import { areaLabels as sharedAreaLabels } from '../shared.js';
import { matchesKeyword, matchesKeywordOptions, parseKeywordQuery } from '../search-keywords.js';
import { locationMatches } from './place.js';
import { FAVORITES_KEYWORD_SPEC } from '../favorites.js';
import type { KeywordSpec } from '../search-keywords.js';
import type { ConferenceSetId } from '../data/conference-sets.js';
import type { ConferenceGroup, ConferenceRecord } from '../types.js';

export const areaLabels: Record<string, string> = { ...sharedAreaLabels, act: 'Algorithms & Theory' };

export const CSCONFS_KEYWORD_SPECS: KeywordSpec[] = [
  { key: 'loc', aliases: ['location', 'country'], example: 'loc: europe', description: 'Country, US state, region (Europe, Asia, …) or city the conference is held in' },
  { key: 'area', aliases: ['topic'], example: 'area: security', description: 'Research area the conference covers' },
  { key: 'deadline', example: 'deadline: passed', description: '"upcoming" (default when browsing), "open" (deadline still ahead), "passed" (deadline over, conference still ahead), "past" (conference already held), or "all" (default when searching)' },
  { key: 'verified', aliases: ['status'], example: 'verified: yes', description: '"yes" for reviewed listings, "no" for unverified/estimated ones' },
  FAVORITES_KEYWORD_SPEC
];

const DAY = 86400000;
const CALENDAR_DATE_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function calendarParts(value: unknown): [number, number, number] | null {
  if (!value || String(value).toUpperCase() === 'TBD') return null;
  const text = String(value).trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) {
    const year = Number(iso[1]!);
    const month = Number(iso[2]!);
    const day = Number(iso[3]!);
    const check = new Date(Date.UTC(year, month - 1, day));
    return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
      ? [year, month, day]
      : null;
  }
  // Event ranges are display text, not single instants. Native Date parsing
  // famously reads "January 10-16, 2027" as January 10, 2016.
  if (/\b\d{1,2}\s*[-–—]\s*\d{1,2}\b/.test(text)) return null;
  const parsed = new Date(text);
  if (!Number.isNaN(parsed.getTime())) return [parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate()];
  return null;
}

/**
 * A deadline's cutoff time as the CFP states it: `"AoE"` (Anywhere on Earth, UTC-12), or a 24-hour wall-clock time
 * with its UTC offset, `"17:59-05:00"` / `"23:59Z"`. Records without one are read as AoE, the latest possible
 * cutoff, so a missing time can make a deadline look open for up to a day after it closed (OSDI '27 closed at
 * 17:59 EST); TASKS/conferences.md asks for the time on every verified edition.
 */
export const DEADLINE_TIME_PATTERN = /^(?:AoE|([01]\d|2[0-3]):([0-5]\d)(Z|[+-](?:0\d|1[0-4]):[0-5]\d))$/;

/** The last millisecond a deadline is open: the stated minute in its own offset, or 23:59:59 AoE when none is given. */
export function deadlineInstant(value: unknown, time?: string | null) {
  const parts = calendarParts(value);
  if (!parts) return null;
  const match = time ? DEADLINE_TIME_PATTERN.exec(time) : null;
  if (!match?.[1]) return Date.UTC(parts[0], parts[1] - 1, parts[2] + 1, 11, 59, 59, 999);
  const offset = match[3]!;
  const offsetMinutes = offset === 'Z' ? 0
    : (offset[0] === '-' ? -1 : 1) * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
  return Date.UTC(parts[0], parts[1] - 1, parts[2], Number(match[1]), Number(match[2]), 59, 999) - offsetMinutes * 60000;
}

export function aoeDeadline(value: unknown) {
  return deadlineInstant(value, null);
}

/** The main submission deadline of one cycle, honoring its recorded cutoff time. */
export function submissionDeadline(conf: ConferenceRecord) {
  return deadlineInstant(conf.deadline, conf.deadlineTime);
}

/** The abstract deadline of one cycle; it shares the submission cutoff time unless it has its own. */
export function abstractDeadline(conf: ConferenceRecord) {
  return deadlineInstant(conf.abstractDeadline, conf.abstractDeadlineTime ?? conf.deadlineTime);
}

/** "17:59 UTC−5", "23:59 UTC", "AoE", or null when the record states no cutoff time. */
export function formatDeadlineTime(time?: string | null) {
  if (time === 'AoE') return 'AoE';
  const match = time ? DEADLINE_TIME_PATTERN.exec(time) : null;
  if (!match?.[1]) return null;
  const offset = match[3]!;
  if (offset === 'Z') return `${match[1]}:${match[2]} UTC`;
  const hours = Number(offset.slice(1, 3));
  const minutes = offset.slice(4, 6);
  return `${match[1]}:${match[2]} UTC${offset[0] === '-' ? '\u2212' : '+'}${hours}${minutes === '00' ? '' : `:${minutes}`}`;
}

export function conferenceStart(value: unknown, fallbackYear: number) {
  if (!value) return null;
  const text = String(value).trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return Date.UTC(Number(iso[1]!), Number(iso[2]!) - 1, Number(iso[3]!));
  const monthNames = 'january february march april may june july august september october november december';
  const match = text.toLowerCase().match(new RegExp(`\\b(${monthNames.split(' ').join('|')}|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\\.?\\b`, 'i'));
  if (!match) return null;
  const month = monthNames.split(' ').findIndex(name => name.startsWith(match[1]!.slice(0, 3).toLowerCase()));
  const yearMatch = text.match(/\b(20\d{2})\b/);
  const withoutYear = text.replace(/\b20\d{2}\b/g, '');
  const dayMatch = withoutYear.match(/\b([1-9]|[12][0-9]|3[01])\b/);
  return Date.UTC(Number(yearMatch?.[1] || fallbackYear), month, Number(dayMatch?.[1] || 1));
}

export function formatCalendarDate(value: unknown): string {
  // A rebuttal period is stored as "YYYY-MM-DD–YYYY-MM-DD" (en dash).
  const range = /^(\d{4}-\d{2}-\d{2})–(\d{4}-\d{2}-\d{2})$/.exec(String(value ?? '').trim());
  if (range) return `${formatCalendarDate(range[1])} – ${formatCalendarDate(range[2])}`;
  const parts = calendarParts(value);
  if (!parts) return value && String(value).toUpperCase() !== 'TBD' ? String(value) : '';
  return CALENDAR_DATE_FORMAT.format(new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])));
}

export function deadlineStatus(value: unknown, now = Date.now(), time?: string | null) {
  const instant = deadlineInstant(value, time);
  if (instant === null) return { text: 'TBD', className: 'is-tbd', instant: null };
  if (instant < now) return { text: 'Passed', className: 'is-passed', instant };
  // Inside the last two days, count hours: "1 day left" used to cover anything up to 24 hours.
  const hours = Math.floor((instant - now) / 3600000);
  if (hours < 1) return { text: `in ${Math.max(1, Math.floor((instant - now) / 60000))} min`, className: 'is-urgent', instant };
  if (hours < 48) return { text: `in ${hours} hour${hours === 1 ? '' : 's'}`, className: 'is-urgent', instant };
  const days = Math.ceil((instant - now) / DAY);
  return {
    text: `in ${days} day${days === 1 ? '' : 's'}`,
    className: days <= 7 ? 'is-urgent' : days <= 30 ? 'is-soon' : '',
    instant
  };
}

/**
 * Day-level status for calendar milestones without a submission cutoff (rebuttal, notification).
 * Compares against the viewer's local calendar day so "Dec 16" shows "Today" on Dec 16 instead of
 * counting hours to 23:59 AoE.
 */
export function calendarDateStatus(value: unknown, now = Date.now()) {
  const text = String(value ?? '').trim();
  const range = /^(\d{4}-\d{2}-\d{2})–(\d{4}-\d{2}-\d{2})$/.exec(text);
  const startParts = calendarParts(range ? range[1] : value);
  if (!startParts) return { text: 'TBD', className: 'is-tbd', instant: null };
  const endParts = range ? calendarParts(range[2]) : null;
  const startDay = Date.UTC(startParts[0], startParts[1] - 1, startParts[2]);
  const endDay = endParts ? Date.UTC(endParts[0], endParts[1] - 1, endParts[2]) : startDay;
  const local = new Date(now);
  const today = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate());
  if (today > endDay) return { text: 'Passed', className: 'is-passed', instant: endDay };
  if (today >= startDay) return { text: endDay > startDay ? 'Now' : 'Today', className: 'is-urgent', instant: startDay };
  const days = Math.round((startDay - today) / DAY);
  return {
    text: `in ${days} day${days === 1 ? '' : 's'}`,
    className: days <= 7 ? 'is-urgent' : days <= 30 ? 'is-soon' : '',
    instant: startDay
  };
}

export function conferenceAreas(conf: ConferenceRecord) {
  if (conf.other) return conf.area ? [conf.area] : [];
  const map = getConferenceAreaMap('all-union');
  return [...new Set(conf.venueKeys.map(key => map[key]).filter((area): area is string => Boolean(area)))];
}

interface ConferenceTag { label: string; kind: 'csrankings' | 'core-astar' | 'core-a'; title: string }

// Ranking-membership badges: CSRankings (default or next-tier) and CORE A*/A.
export function conferenceTags(conf: ConferenceRecord): ConferenceTag[] {
  if (conf.other) return [];
  const tags: ConferenceTag[] = [];
  const has = (set: ConferenceSetId) => conf.venueKeys.some(area => publicationMatchesConferenceSet({ area }, set));
  if (has('csrankings-default')) tags.push({ label: 'CSRankings', kind: 'csrankings', title: 'Counted in the default CSRankings ranking' });
  else if (has('csrankings')) tags.push({ label: 'CSRankings (next tier)', kind: 'csrankings', title: 'Tracked by CSRankings as a next-tier venue; not counted in the default ranking' });
  if (has('core')) tags.push({ label: 'CORE A*', kind: 'core-astar', title: 'Rated A* in the CORE conference ranking' });
  else if (has('core-a-only')) tags.push({ label: 'CORE A', kind: 'core-a', title: 'Rated A in the CORE conference ranking' });
  return tags;
}

// Curated "other venues" carry no CSRankings/CORE key, so only the unrestricted
// All (Union) set shows them; every ranking-derived set ignores them.
function matchesConferenceSet(conf: ConferenceRecord, confSet: ConferenceSetId) {
  if (conf.other) return confSet === 'all-union';
  return conf.venueKeys.some(area => publicationMatchesConferenceSet({ area }, confSet));
}

export function groupConferences(conferences: ConferenceRecord[]) {
  const grouped = new Map<string, ConferenceRecord[]>();
  for (const conf of conferences) {
    const key = `${conf.name}\u0000${conf.year}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(conf);
  }
  return [...grouped.values()] as ConferenceGroup[];
}

export type DeadlineMode = 'upcoming' | 'open' | 'passed' | 'past' | 'all';
export const DEADLINE_MODES: DeadlineMode[] = ['upcoming', 'open', 'passed', 'past', 'all'];

function hasOpenDeadline(group: ConferenceGroup, now: number) {
  return group.some(conf => {
    const deadline = submissionDeadline(conf);
    return deadline !== null && deadline >= now;
  });
}

// Main-track deadline is over (at least one known, none still ahead) but the conference itself
// has not started yet: too late to submit, still worth planning to attend.
function isPassedButAhead(group: ConferenceGroup, now: number) {
  if (hasOpenDeadline(group, now) || !group.some(conf => submissionDeadline(conf) !== null)) return false;
  const event = conferenceStart(group[0].date, group[0].year);
  return event !== null && event >= now;
}

function matchesDeadline(group: ConferenceGroup, mode: DeadlineMode, now: number) {
  if (mode === 'all') return true;
  if (mode === 'open') return hasOpenDeadline(group, now);
  if (mode === 'passed') return isPassedButAhead(group, now);
  if (mode === 'past') return !isUpcoming(group, now);
  return isUpcoming(group, now);
}

export function isUpcoming(group: ConferenceGroup, now = Date.now()) {
  if (group.some(conf => {
    const deadline = submissionDeadline(conf);
    return deadline !== null && deadline >= now;
  })) return true;
  const event = conferenceStart(group[0].date, group[0].year);
  if (event !== null && event >= now) return true;
  return group[0].year > new Date(now).getUTCFullYear();
}

/** True when the search box contains free-text terms (not empty or keyword-only filters). */
export function hasSearchTerms(query: string) {
  return parseKeywordQuery(query, CSCONFS_KEYWORD_SPECS).rest.trim().length > 0;
}

/** Explicit `deadline:` wins; otherwise free-text searches include past editions (`all`) while browsing shows `upcoming`. */
export function effectiveDeadlineMode(query: string): DeadlineMode {
  const typed = parseKeywordQuery(query, CSCONFS_KEYWORD_SPECS).filters.deadline?.[0] as DeadlineMode | undefined;
  if (typed && DEADLINE_MODES.includes(typed)) return typed;
  return hasSearchTerms(query) ? 'all' : 'upcoming';
}

function nextDeadline(group: ConferenceGroup, now: number) {
  return Math.min(...group.map(conf => submissionDeadline(conf))
    .filter((value): value is number => value !== null && value >= now));
}

function scheduleSortKey(group: ConferenceGroup, now: number) {
  const deadline = nextDeadline(group, now);
  if (Number.isFinite(deadline)) return deadline;
  const event = conferenceStart(group[0].date, group[0].year);
  // Dated conferences without a future submission deadline follow open deadlines;
  // undated future-year conferences come after those, and concluded ones stay at the end.
  if (event !== null && event >= now) return 1e16 + event;
  if (isUpcoming(group, now)) return 2e16 + Date.UTC(group[0].year, 0, 1);
  return Infinity;
}

function searchText(group: ConferenceGroup) {
  const conf = group[0];
  const areas = conferenceAreas(conf).map(area => `${area} ${areaLabels[area] || ''}`);
  return [conf.name, String(conf.year), conf.description, conf.place, ...conf.venueKeys, ...areas].filter(Boolean).join(' ').toLowerCase();
}

function matchesLocation(group: ConferenceGroup, values: string[] | undefined) {
  if (!values || !values.length) return true;
  return matchesKeywordOptions(values, value => locationMatches(group[0].place, value));
}

function matchesArea(group: ConferenceGroup, values: string[] | undefined) {
  if (!values || !values.length) return true;
  const areas = conferenceAreas(group[0]);
  const haystack = areas.map(area => `${area} ${areaLabels[area] || ''}`).join(' ');
  return matchesKeyword(values, haystack);
}

function matchesVerified(group: ConferenceGroup, values: string[] | undefined) {
  if (!values || !values.length) return true;
  return matchesKeywordOptions(values, value => ['yes', 'true', 'verified', 'y'].includes(value) === Boolean(group[0].verified));
}

export function filterSchedule(conferences: ConferenceRecord[], {
  startYear,
  endYear,
  confSet = 'all-union',
  query = '',
  upcomingOnly,
  deadline,
  location = '',
  now = Date.now()
}: { startYear: number, endYear: number, confSet?: ConferenceSetId, query?: string, upcomingOnly?: boolean, deadline?: DeadlineMode, location?: string, now?: number }) {
  const { filters, rest } = parseKeywordQuery(query, CSCONFS_KEYWORD_SPECS);
  const terms = rest.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const typedMode = filters.deadline?.[0] as DeadlineMode | undefined;
  const mode: DeadlineMode = typedMode && DEADLINE_MODES.includes(typedMode)
    ? typedMode
    : deadline ?? (upcomingOnly !== undefined ? (upcomingOnly ? 'upcoming' : 'all') : (terms.length ? 'all' : 'upcoming'));
  return groupConferences(conferences)
    .filter(group => group[0].year >= startYear && group[0].year <= endYear)
    .filter(group => matchesConferenceSet(group[0], confSet))
    .filter(group => {
      if (!terms.length) return true;
      const text = searchText(group);
      return terms.every(term => text.includes(term));
    })
    .filter(group => matchesLocation(group, [...(filters.loc || []), ...(location ? [location] : [])]))
    .filter(group => matchesArea(group, filters.area))
    .filter(group => matchesVerified(group, filters.verified))
    .filter(group => filters.deadline?.length
      ? matchesKeywordOptions(filters.deadline, value => DEADLINE_MODES.includes(value as DeadlineMode) && matchesDeadline(group, value as DeadlineMode, now))
      : matchesDeadline(group, mode, now))
    .sort((a, b) => {
      const deadlineA = scheduleSortKey(a, now);
      const deadlineB = scheduleSortKey(b, now);
      if (deadlineA !== deadlineB) return deadlineA - deadlineB;
      // Past/concluded conferences read like an archive: most recently held first.
      if (!Number.isFinite(deadlineA)) {
        const heldA = conferenceStart(a[0].date, a[0].year) ?? Date.UTC(a[0].year, 0, 1);
        const heldB = conferenceStart(b[0].date, b[0].year) ?? Date.UTC(b[0].year, 0, 1);
        return heldB - heldA || a[0].name.localeCompare(b[0].name);
      }
      const eventA = conferenceStart(a[0].date, a[0].year) ?? Infinity;
      const eventB = conferenceStart(b[0].date, b[0].year) ?? Infinity;
      return eventA - eventB || a[0].name.localeCompare(b[0].name);
    });
}

export function scheduleSuggestions(conferences: ConferenceRecord[], startYear: number, endYear: number, confSet: ConferenceSetId) {
  const eligible = conferences.filter(conf => conf.year >= startYear && conf.year <= endYear
    && matchesConferenceSet(conf, confSet));
  const names = [...new Set(eligible.map(conf => conf.name))].sort();
  const areaCounts = new Map<string, number>();
  groupConferences(eligible).forEach(group => {
    conferenceAreas(group[0]).forEach(area => areaCounts.set(area, (areaCounts.get(area) || 0) + 1));
  });
  return {
    conferences: names.map(label => ({ label, detail: 'Conference' })),
    areas: [...areaCounts.entries()].map(([area, count]) => ({
      label: areaLabels[area] || area.toUpperCase(),
      detail: `Research area · ${count} conference${count === 1 ? '' : 's'}`,
      searchTerms: area
    })).sort((a, b) => a.label.localeCompare(b.label))
  };
}
