/**
 * Academic Jobs data engine: dataset loading, active/closed status, filtering, sorting,
 * per-school grouping, and autocomplete indexing.
 */
import { FAVORITES_KEYWORD_SPEC } from '../favorites.js';
import { PROGRESS_KEYWORD_SPEC } from '../progress.js';
import { addedWindowDays, isRecentlyAdded } from '../opportunity-card.js';
import type { CalendarEvent } from '../calendar.js';
import { matchesKeywordOptions, parseKeywordQuery } from '../search-keywords.js';
import { areaLabels } from '../shared.js';
import type { KeywordSpec } from '../search-keywords.js';
import type { Job, JobLevel, JobTrack, VisaSponsorship } from '../types.js';

let cachedJobs: Job[] | null = null;

const DAY = 86400000;
/** A posting with no deadline counts as active only while a crawl or submission has confirmed it this recently. */
const STALE_AFTER_DAYS = 90;

export const TRACK_LABELS: Record<JobTrack, string> = {
  'tenure-track': 'Tenure-track',
  teaching: 'Teaching track',
  research: 'Research track',
  postdoc: 'Postdoc',
  visiting: 'Visiting',
  leadership: 'Chair / Dean',
  industry: 'Industry / lab research',
  internship: 'PhD internship'
};

export type JobAudience = 'faculty' | 'postdoc' | 'phd' | 'industry';

export const JOB_AUDIENCE_LABELS: Record<JobAudience, string> = {
  faculty: 'Faculty',
  postdoc: 'Postdocs',
  phd: 'PhD students',
  industry: 'Industry & labs'
};

const AUDIENCE_TRACKS: Record<JobAudience, JobTrack[]> = {
  faculty: ['tenure-track', 'teaching', 'research', 'visiting', 'leadership'],
  postdoc: ['postdoc'],
  phd: ['internship'],
  industry: ['industry']
};

const AUDIENCE_ALIASES: Record<string, JobAudience> = {
  faculty: 'faculty', professor: 'faculty', academic: 'faculty',
  postdoc: 'postdoc', postdocs: 'postdoc', postdoctoral: 'postdoc',
  phd: 'phd', intern: 'phd', interns: 'phd', internship: 'phd', internships: 'phd', student: 'phd', students: 'phd',
  industry: 'industry', lab: 'industry', labs: 'industry'
};

export function jobAudience(job: Pick<Job, 'track'>): JobAudience {
  if (job.track === 'postdoc') return 'postdoc';
  if (job.track === 'internship') return 'phd';
  if (job.track === 'industry') return 'industry';
  return 'faculty';
}

export function jobAudienceMatches(job: Pick<Job, 'track'>, value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === 'all') return true;
  const resolved = AUDIENCE_ALIASES[normalized];
  if (resolved) return AUDIENCE_TRACKS[resolved].includes(job.track);
  const audience = jobAudience(job);
  return `${audience} ${JOB_AUDIENCE_LABELS[audience]}`.toLowerCase().includes(normalized);
}

/** Matching postings per audience choice, in display order. */
export function jobAudienceCounts(jobs: Job[]): Array<[JobAudience, number]> {
  const counts = new Map<JobAudience, number>();
  for (const job of jobs) {
    const audience = jobAudience(job);
    counts.set(audience, (counts.get(audience) ?? 0) + 1);
  }
  return (Object.keys(JOB_AUDIENCE_LABELS) as JobAudience[])
    .map(key => [key, counts.get(key) ?? 0]);
}

export const LEVEL_LABELS: Record<JobLevel, string> = {
  assistant: 'Assistant',
  associate: 'Associate',
  full: 'Full',
  open: 'Open rank'
};

/** Card and export wording for what a posting says about visa sponsorship. */
export const VISA_LABELS: Record<VisaSponsorship, string> = {
  yes: 'Visa sponsorship available',
  'case-by-case': 'Visa sponsorship case by case',
  no: 'Citizens or permanent residents only',
  'not-stated': 'Visa sponsorship not stated'
};

/** Visa filter choices: the posting's stated policy, plus `unknown` for postings nobody has read for it yet. */
export const VISA_FILTER_LABELS: Record<VisaSponsorship | 'unknown', string> = {
  yes: 'Sponsorship available',
  'case-by-case': '⚖️ Sponsorship case by case',
  no: 'Citizens or permanent residents only',
  'not-stated': '❔ Not stated on posting',
  unknown: '⏳ Not checked yet'
};

/** `visa:` keyword values; `possible` keeps every posting that does not rule sponsorship out. */
const VISA_KEYWORD_VALUES: Record<string, string[]> = {
  yes: ['yes'], available: ['yes'], sponsor: ['yes'],
  case: ['case-by-case'], 'case-by-case': ['case-by-case'], maybe: ['case-by-case'],
  no: ['no'], none: ['no'],
  'not-stated': ['not-stated'], unstated: ['not-stated'],
  unknown: ['unknown'], unchecked: ['unknown'],
  possible: ['yes', 'case-by-case', 'not-stated', 'unknown']
};

const visaKey = (job: Job) => job.visaSponsorship ?? 'unknown';

type DepartmentKind = 'cs' | 'information' | 'ece' | 'data' | 'lab' | 'other';

export const DEPARTMENT_LABELS: Record<DepartmentKind, string> = {
  cs: 'Computer Science / Computing',
  information: 'Information school (IST, iSchool)',
  ece: 'Electrical & Computer Engineering',
  data: 'Data Science / Statistics',
  lab: 'Industry / national lab',
  other: 'Other / college-wide'
};

/** A lab posting's unit is the lab itself; a school posting's comes from its department text. */
export function jobUnitKind(job: Pick<Job, 'department' | 'lab'>): DepartmentKind {
  return job.lab ? 'lab' : departmentKind(job.department);
}

/**
 * Classifies a posting's unit from its department text. Many non-CS units hire CS PhDs, so the page lets
 * people include or isolate them. EE-named units win first ("Electrical Engineering and Computer Science"
 * is ECE-style); CS/computing names win over "information" ("School of Computing and Information").
 */
export function departmentKind(department: string): Exclude<DepartmentKind, 'lab'> {
  const text = department.toLowerCase();
  if (/electrical|\beecs\b|\bece\b|\becec\b/.test(text)) return 'ece';
  if (/computer (and information )?(science|engineering)|computing|\bcs\b|\bcse\b/.test(text)) return 'cs';
  if (/information|informatics|ischool|\bist\b/.test(text)) return 'information';
  if (/data science|analytics|statistic/.test(text)) return 'data';
  return 'other';
}

export const JOBS_KEYWORD_SPECS: KeywordSpec[] = [
  { key: 'school', aliases: ['university', 'employer', 'lab'], example: 'school: stanford', description: 'University or lab the position is at' },
  { key: 'area', aliases: ['topic'], example: 'area: security', description: 'Research area the position targets (postings open to all areas match any area)' },
  { key: 'loc', aliases: ['state', 'location'], example: 'loc: texas', description: 'City, province or region, or US state' },
  { key: 'country', aliases: ['nation'], example: 'country: us', description: 'Country (e.g. US, Canada, UK, Germany)' },
  { key: 'track', example: 'track: teaching', description: 'tenure-track, teaching, research, postdoc, visiting, leadership, industry, or internship' },
  { key: 'audience', aliases: ['who'], example: 'audience: postdoc', description: 'Who the position is for: faculty, postdoc, phd (internships), or industry' },
  { key: 'level', aliases: ['rank'], example: 'level: assistant', description: 'assistant, associate, full, or open rank' },
  { key: 'dept', aliases: ['department', 'unit'], example: 'dept: information', description: 'Hiring unit: cs, information (IST/iSchool), ece, data, lab (industry/national labs), or other' },
  { key: 'visa', aliases: ['sponsorship'], example: 'visa: possible', description: 'What the posting says about visa sponsorship: yes, case, no, not-stated, unknown (not checked yet), or possible (anything but no)' },
  { key: 'status', example: 'status: closed', description: '"active" (default when browsing), "closed" (older postings), or "all" (default when searching)' },
  { key: 'deadline', aliases: ['closing'], example: 'deadline: soon', description: 'soon (next 30 days), week (next 7 days), rolling, or none (no deadline listed)' },
  { key: 'added', aliases: ['new'], example: 'added: week', description: 'Added to CS Picks recently: week, month, or a number of days' },
  PROGRESS_KEYWORD_SPEC,
  FAVORITES_KEYWORD_SPEC
];

/** Days until the posting's deadline (end of day AoE), or null when it has none. */
export function daysUntilDeadline(job: Job, now = Date.now()) {
  const deadline = deadlineInstant(job.deadline);
  return deadline === null ? null : Math.ceil((deadline - now) / DAY);
}

function deadlineKeywordMatches(job: Job, value: string, now: number) {
  if (value === 'rolling') return Boolean(job.rolling);
  if (value === 'none') return !job.deadline;
  if (value === 'soon' || value === 'week') {
    const days = daysUntilDeadline(job, now);
    return !job.rolling && days !== null && days >= 0 && days <= (value === 'week' ? 7 : 30);
  }
  return false;
}

/** Calendar events for a posting: its deadline (or priority date) and when review begins, if still ahead. */
export function jobCalendarEvents(job: Job, now = Date.now()): CalendarEvent[] {
  const page = `https://cspicks.roars.dev/jobs.html?q=${encodeURIComponent(job.id)}&status=all#${encodeURIComponent(job.id)}`;
  const description = [`${job.title}, ${job.department}, ${job.school}`, `Official posting: ${job.url}`, `CS Picks: ${page}`,
    'Deadlines are end of day Anywhere on Earth. Confirm on the official posting.'].join('\n');
  const today = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const upcoming = (day: unknown) => { const start = dayStart(day); return start !== null && start >= today; };
  const events: CalendarEvent[] = [];
  if (job.reviewBegins && upcoming(job.reviewBegins) && job.reviewBegins !== job.deadline) {
    events.push({ uid: `job-${job.id}-review`, date: job.reviewBegins, title: `Review begins: ${job.title} (${job.school})`, description, url: job.url });
  }
  if (job.deadline && upcoming(job.deadline)) {
    events.push({ uid: `job-${job.id}-deadline`, date: job.deadline, title: `${job.rolling ? 'Priority date' : 'Deadline'}: ${job.title} (${job.school})`, description, url: job.url });
  }
  return events;
}

export type StatusFilter = 'active' | 'closed' | 'all';
const STATUS_VALUES: StatusFilter[] = ['active', 'closed', 'all'];

/** True when the search box contains free-text terms (not empty or keyword-only filters). */
export function hasJobSearchTerms(query: string) {
  return parseKeywordQuery(query, JOBS_KEYWORD_SPECS).rest.trim().length > 0;
}

/** Explicit `status:` wins; otherwise free-text searches include closed postings (`all`) while browsing shows `active`. */
export function effectiveJobStatus(query: string): StatusFilter {
  const typed = parseKeywordQuery(query, JOBS_KEYWORD_SPECS).filters.status?.[0] as StatusFilter | undefined;
  if (typed && STATUS_VALUES.includes(typed)) return typed;
  return hasJobSearchTerms(query) ? 'all' : 'active';
}
export type JobSort = 'deadline' | 'posted' | 'added' | 'school';
export const JOB_SORTS: JobSort[] = ['deadline', 'posted', 'added', 'school'];

/** [year, month, day] for a real calendar date written YYYY-MM-DD; null otherwise (so 2026-13-45 is rejected). */
function dayParts(value: unknown): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const parts: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return date.getUTCMonth() === parts[1] - 1 && date.getUTCDate() === parts[2] ? parts : null;
}

/** End of the deadline day, Anywhere on Earth. */
function deadlineInstant(value: unknown) {
  const parts = dayParts(value);
  return parts ? Date.UTC(parts[0], parts[1] - 1, parts[2] + 1, 11, 59, 59, 999) : null;
}

function dayStart(value: unknown) {
  const parts = dayParts(value);
  return parts ? Date.UTC(parts[0], parts[1] - 1, parts[2]) : null;
}

/** "Aug 17, 2027"; a start date given only to the month or year (as many postings state it) prints as "Aug 2027" / "2027". */
export function formatDay(value: unknown) {
  const parts = dayParts(value);
  if (parts) {
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
      .format(new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])));
  }
  const partial = /^(\d{4})(?:-(\d{2}))?$/.exec(String(value ?? '').trim());
  if (!partial) return '';
  if (!partial[2]) return partial[1]!;
  return new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(Number(partial[1]), Number(partial[2]) - 1, 1)));
}

/**
 * Active means still applicable: not marked closed, and either its deadline has not passed
 * or (with no deadline) it was confirmed live within STALE_AFTER_DAYS.
 */
export function isActive(job: Job, now = Date.now()) {
  const closedAt = dayStart(job.closedAt);
  if (closedAt !== null && closedAt <= now) return false;
  const deadline = deadlineInstant(job.deadline);
  if (deadline !== null && !job.rolling) return deadline >= now;
  const seen = dayStart(job.lastSeenAt);
  return seen !== null && now - seen <= STALE_AFTER_DAYS * DAY;
}

export function deadlineLabel(job: Job, now = Date.now()) {
  const deadline = deadlineInstant(job.deadline);
  if (!isActive(job, now)) return { text: deadline !== null ? `Closed ${formatDay(job.deadline)}` : 'Closed', className: 'is-passed' };
  if (deadline === null) return { text: job.rolling ? 'Rolling review' : 'No deadline listed', className: '' };
  const days = Math.ceil((deadline - now) / DAY);
  const when = formatDay(job.deadline);
  const prefix = job.rolling ? 'Priority date ' : '';
  if (job.rolling && deadline < now) return { text: `Rolling review · priority date ${when} passed`, className: '' };
  if (deadline - now < DAY) return { text: `${prefix}${when} · closes today (AoE)`, className: 'is-urgent' };
  const left = `in ${days} day${days === 1 ? '' : 's'}`;
  return { text: `${prefix}${when} · ${left}`, className: days <= 7 ? 'is-urgent' : days <= 30 ? 'is-soon' : '' };
}

const TRACKS = Object.keys(TRACK_LABELS);
/** `sourcePost`: an https link to the social post that led us to the record. */
export function isSourcePostUrl(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('https://')) return false;
  try { new URL(value); return true; } catch { return false; }
}
const LEVELS = Object.keys(LEVEL_LABELS);
const isoOrNull = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && dayParts(value) !== null);
/** Start dates may be as precise as the posting: YYYY, YYYY-MM, or YYYY-MM-DD. */
const startOrNull = (value: unknown) => isoOrNull(value)
  || (typeof value === 'string' && /^\d{4}(-(0[1-9]|1[0-2]))?$/.test(value));
/** Every field a posting may carry (src/types.d.ts Job); anything else is a typo, e.g. `areasAny` for `anyArea`. */
const JOB_FIELDS = new Set(['id', 'school', 'lab', 'department', 'title', 'track', 'level', 'areas', 'anyArea', 'country', 'state',
  'city', 'deadline', 'rolling', 'reviewBegins', 'startDate', 'postedDate', 'lastSeenAt', 'closedAt', 'visaSponsorship', 'url',
  'summary', 'source', 'sourcePost', 'verified', 'addedAt']);

/** Names of the fields that make `value` an invalid Job; empty when it is valid. */
export function jobProblems(value: unknown): string[] {
  if (!value || typeof value !== 'object') return ['not an object'];
  const job = value as Record<string, unknown>;
  const country = typeof job.country === 'string' ? job.country.toUpperCase() : 'US';
  const isUS = country === 'US';
  const checks: [string, boolean][] = [
    ['id', typeof job.id === 'string'],
    ['school', typeof job.school === 'string'],
    ['lab', job.lab === undefined || (typeof job.lab === 'string' && job.lab.length > 0)],
    ['department', typeof job.department === 'string'],
    ['title', typeof job.title === 'string'],
    ['track', typeof job.track === 'string' && TRACKS.includes(job.track)],
    ['level', job.level === undefined || job.level === null || (typeof job.level === 'string' && LEVELS.includes(job.level))],
    ['areas', Array.isArray(job.areas) && job.areas.every(area => typeof area === 'string')],
    ['anyArea', job.anyArea === undefined || typeof job.anyArea === 'boolean'],
    ['country', job.country === undefined || typeof job.country === 'string'],
    ['state', typeof job.state === 'string' && (isUS ? job.state in US_STATES : true)],
    ['url', typeof job.url === 'string'],
    ['lastSeenAt', typeof job.lastSeenAt === 'string' && dayParts(job.lastSeenAt) !== null],
    ['deadline', isoOrNull(job.deadline)],
    ['closedAt', isoOrNull(job.closedAt)],
    ['postedDate', isoOrNull(job.postedDate)],
    ['addedAt', isoOrNull(job.addedAt)],
    ['reviewBegins', isoOrNull(job.reviewBegins)],
    ['startDate', startOrNull(job.startDate)],
    ['visaSponsorship', job.visaSponsorship === undefined || (typeof job.visaSponsorship === 'string' && job.visaSponsorship in VISA_LABELS)],
    ['source', job.source === 'crawl' || job.source === 'submission'],
    ['sourcePost', job.sourcePost === undefined || isSourcePostUrl(job.sourcePost)]
  ];
  const unknown = Object.keys(job).filter(key => !JOB_FIELDS.has(key)).map(key => `unknown field ${key}`);
  return [...checks.filter(([, ok]) => !ok).map(([field]) => field), ...unknown];
}

/** One line per invalid record, e.g. `latech-ai-2026: lastSeenAt`. */
export function jobsDatasetProblems(payload: unknown): string[] {
  if (!Array.isArray(payload)) return ['dataset is not an array'];
  return payload.flatMap((value, index) => {
    const fields = jobProblems(value);
    const id = (value as { id?: unknown } | null)?.id;
    return fields.length ? [`${typeof id === 'string' ? id : `record #${index}`}: ${fields.join(', ')}`] : [];
  });
}

export function parseJobs(payload: unknown): Job[] {
  const problems = jobsDatasetProblems(payload);
  if (problems.length) throw new Error(`Invalid jobs dataset (bad or missing fields):\n${problems.join('\n')}`);
  return payload as Job[];
}

export async function loadJobsData(): Promise<Job[]> {
  if (cachedJobs) return cachedJobs;
  const response = await fetch('/jobs.json');
  if (!response.ok) throw new Error(`Failed to load jobs data (${response.status})`);
  cachedJobs = parseJobs(await response.json());
  return cachedJobs;
}

/** One filter's chosen values: a list matches any of them; 'all', undefined, or an empty list means no constraint. */
export type FilterChoice = string | string[];

export interface JobFilters {
  query?: string;
  audience?: FilterChoice;
  track?: FilterChoice;
  dept?: FilterChoice;
  level?: FilterChoice;
  area?: FilterChoice;
  state?: FilterChoice;
  country?: FilterChoice;
  /** A `CONTINENT_LABELS` key; `world` or unset means everywhere. */
  continent?: string;
  /** `VISA_FILTER_LABELS` keys. */
  visa?: FilterChoice;
  status?: StatusFilter;
  sortBy?: JobSort;
  now?: number;
}

export function filterValues(choice: FilterChoice | undefined): string[] {
  return (Array.isArray(choice) ? choice : [choice ?? 'all']).filter(value => value && value !== 'all');
}

function searchText(job: Job) {
  const countryCode = (job.country || 'US').toUpperCase();
  const countryName = countryDisplayName(countryCode);
  const countryExtras = countryCode === 'GB' ? 'uk united kingdom' : countryCode === 'US' ? 'usa united states' : '';
  const continent = jobContinent(job);
  const continentName = continent ? CONTINENT_LABELS[continent]?.replace(/^[^\p{L}]+/u, '') || '' : '';
  const unitKind = jobUnitKind(job);
  return [
    job.id, job.school, job.department, unitKind, DEPARTMENT_LABELS[unitKind], job.title, job.city, job.state, US_STATES[job.state],
    countryCode, countryName, countryExtras, continentName,
    TRACK_LABELS[job.track], job.level ? LEVEL_LABELS[job.level] : '', job.summary, job.anyArea ? 'all areas any area open' : '',
    job.visaSponsorship && job.visaSponsorship !== 'not-stated' ? VISA_LABELS[job.visaSponsorship] : '',
    ...job.areas.map(area => `${area} ${areaLabels[area] || ''}`)
  ].filter(Boolean).join(' ').toLowerCase();
}

function stateMatches(job: Job, value: string) {
  const code = resolveState(value);
  if (code) return job.state === code;
  const country = (job.country || 'US').toLowerCase();
  const val = value.toLowerCase();
  if (country === val || (val === 'usa' && country === 'us') || (val === 'united states' && country === 'us')) return true;
  return `${job.city || ''} ${US_STATES[job.state] || job.state} ${job.country || ''}`.toLowerCase().includes(val);
}

function sortKey(job: Job, sortBy: JobSort, now: number) {
  if (sortBy === 'deadline') {
    if (!isActive(job, now)) return 3e15 - (deadlineInstant(job.deadline) ?? dayStart(job.lastSeenAt) ?? 0);
    const deadline = deadlineInstant(job.deadline);
    return deadline !== null && !job.rolling ? deadline : 1e15 + (deadline ?? 0);
  }
  if (sortBy === 'added') return -(dayStart(job.addedAt) ?? 0);
  // Newest first; a posting without a posted date counts from when CS Picks first listed it.
  return -(dayStart(job.postedDate) ?? dayStart(job.addedAt) ?? dayStart(job.lastSeenAt) ?? 0);
}

/** `ignoreState` lets the state map count jobs per state without the state filter hiding the others. */
export function filterJobs(jobs: Job[], filters: JobFilters = {}, ignoreState = false) {
  const { query = '', status = 'active', sortBy = 'deadline', now = Date.now() } = filters;
  const audiences = filterValues(filters.audience);
  const tracks = filterValues(filters.track);
  const depts = filterValues(filters.dept);
  const levels = filterValues(filters.level);
  const areas = filterValues(filters.area);
  const states = filterValues(filters.state);
  const countries = filterValues(filters.country);
  const visas = filterValues(filters.visa);
  const { filters: keywords, rest } = parseKeywordQuery(query, JOBS_KEYWORD_SPECS);
  const terms = rest.trim().toLowerCase().split(/\s+/).filter(Boolean);

  const results = jobs.filter(job => {
    const active = isActive(job, now);
    if (keywords.status?.length) {
      if (!matchesKeywordOptions(keywords.status, value => value === 'all' || value === (active ? 'active' : 'closed'))) return false;
    } else {
      if (status === 'active' && !active) return false;
      if (status === 'closed' && active) return false;
    }
    if (audiences.length && !audiences.some(value => jobAudienceMatches(job, value))) return false;
    if (tracks.length && !tracks.includes(job.track)) return false;
    if (levels.length && !levels.includes(job.level ?? '')) return false;
    if (depts.length && !depts.includes(jobUnitKind(job))) return false;
    if (keywords.dept) {
      const kind = jobUnitKind(job);
      // Short values ("cs", "ece") match the unit kind only; longer ones also match the posting's department text.
      if (!matchesKeywordOptions(keywords.dept, value => value === kind || (value.length > 3 && `${DEPARTMENT_LABELS[kind]} ${job.department}`.toLowerCase().includes(value)))) return false;
    }
    // A posting open to all areas matches every area; one that names none matches none.
    if (areas.length && !job.anyArea && !areas.some(key => job.areas.includes(key))) return false;
    if (!ignoreState && states.length && !states.includes(job.state)) return false;
    if (countries.length && !countries.map(c => c.toUpperCase()).includes((job.country || 'US').toUpperCase())) return false;
    if (filters.continent && filters.continent !== 'world' && jobContinent(job) !== filters.continent) return false;
    if (visas.length && !visas.includes(visaKey(job))) return false;
    if (keywords.visa && !matchesKeywordOptions(keywords.visa, value => (VISA_KEYWORD_VALUES[value] ?? []).includes(visaKey(job)))) return false;
    if (!matchesKeywordOptions(keywords.school, value => job.school.toLowerCase().includes(value))) return false;
    if (keywords.area && !job.anyArea && !matchesKeywordOptions(keywords.area, value => job.areas.some(key => `${key} ${areaLabels[key] || ''}`.toLowerCase().includes(value)))) return false;
    if (!matchesKeywordOptions(keywords.track, value => `${job.track} ${TRACK_LABELS[job.track]}`.toLowerCase().includes(value))) return false;
    if (!matchesKeywordOptions(keywords.audience, value => jobAudienceMatches(job, value))) return false;
    if (!matchesKeywordOptions(keywords.level, value => Boolean(job.level && `${job.level} ${LEVEL_LABELS[job.level]}`.toLowerCase().includes(value)))) return false;
    if (!ignoreState && !matchesKeywordOptions(keywords.loc, value => stateMatches(job, value))) return false;
    if (keywords.country && !matchesKeywordOptions(keywords.country, value => countryMatches(job.country || 'US', value))) return false;
    if (keywords.deadline && !matchesKeywordOptions(keywords.deadline, value => deadlineKeywordMatches(job, value, now))) return false;
    if (keywords.added && !matchesKeywordOptions(keywords.added, value => {
      const window = addedWindowDays(value);
      return window !== null && isRecentlyAdded(job.addedAt, now, window);
    })) return false;
    if (!terms.length) return true;
    const text = searchText(job);
    return terms.every(term => text.includes(term));
  });

  if (sortBy === 'school') return results.sort((a, b) => a.school.localeCompare(b.school) || a.title.localeCompare(b.title));
  return results.sort((a, b) =>
    sortKey(a, sortBy, now) - sortKey(b, sortBy, now) || a.school.localeCompare(b.school) || a.title.localeCompare(b.title));
}

/** Continent choices for the location dropdown, labeled like VietProfs'. */
export const CONTINENT_LABELS: Record<string, string> = {
  'north-america': '🌎 North America',
  'south-america': '🌎 South America',
  europe: '🌍 Europe',
  asia: '🌏 Asia',
  australasia: '🌏 Australasia',
  africa: '🌍 Africa'
};

// ISO 3166-1 alpha-2 codes, as in jobs.json; the Middle East counts as Asia, as on VietProfs.
const CONTINENT_COUNTRIES: Record<string, string> = {
  'north-america': 'US CA MX',
  'south-america': 'BR AR CL CO PE UY',
  europe: 'GB IE FR DE NL BE LU CH AT IT ES PT DK SE NO FI IS EE LV LT PL CZ SK HU RO BG GR CY MT SI HR RS TR RU UA',
  asia: 'CN HK MO TW JP KR SG MY TH VN PH ID IN PK BD LK NP IL AE QA SA JO LB IR KW OM BH',
  australasia: 'AU NZ',
  africa: 'ZA EG MA NG KE TN GH ET'
};
const CONTINENT_BY_COUNTRY = new Map(Object.entries(CONTINENT_COUNTRIES)
  .flatMap(([continent, codes]) => codes.split(' ').map(code => [code, continent] as const)));

export function jobContinent(job: Job): string | undefined {
  return CONTINENT_BY_COUNTRY.get((job.country || 'US').toUpperCase());
}

/** Postings per continent, most first; continents with none are left out. */
export function continentCounts(jobs: Job[]): Array<[continent: string, count: number]> {
  const counts = new Map<string, number>();
  for (const job of jobs) {
    const continent = jobContinent(job);
    if (continent) counts.set(continent, (counts.get(continent) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const COUNTRY_DISPLAY = typeof Intl !== 'undefined' && Intl.DisplayNames
  ? new Intl.DisplayNames(['en'], { type: 'region' })
  : null;
const COUNTRY_ALIASES: Record<string, string> = { usa: 'US', 'united states': 'US', uk: 'GB', 'united kingdom': 'GB' };

function countryDisplayName(code: string) {
  const upper = code.toUpperCase();
  try { return COUNTRY_DISPLAY?.of(upper) || upper; } catch { return upper; }
}

function countryMatches(jobCountry: string, queryValue: string) {
  const code = jobCountry.toUpperCase();
  const normalized = queryValue.trim().toLowerCase();
  if (!normalized) return false;
  if (COUNTRY_ALIASES[normalized]) return code === COUNTRY_ALIASES[normalized];
  if (code.toLowerCase() === normalized) return true;
  return countryDisplayName(code).toLowerCase().includes(normalized);
}

export function stateCounts(jobs: Job[]) {
  const counts: Record<string, number> = {};
  jobs.forEach(job => {
    if (job.state && job.state in US_STATES) counts[job.state] = (counts[job.state] || 0) + 1;
  });
  return counts;
}

export interface SchoolJobs { school: string; state: string; jobs: Job[] }

/** Group an already sorted list by school, keeping schools in order of their first posting. */
export function groupBySchool(jobs: Job[]): SchoolJobs[] {
  const groups = new Map<string, SchoolJobs>();
  jobs.forEach(job => {
    if (!groups.has(job.school)) groups.set(job.school, { school: job.school, state: job.state, jobs: [] });
    groups.get(job.school)!.jobs.push(job);
  });
  return [...groups.values()];
}

export function jobsSuggestions(jobs: Job[]) {
  const schools = new Map<string, number>();
  const areas = new Map<string, number>();
  const states = new Map<string, number>();
  const countries = new Map<string, number>();
  jobs.forEach(job => {
    schools.set(job.school, (schools.get(job.school) || 0) + 1);
    job.areas.forEach(area => areas.set(area, (areas.get(area) || 0) + 1));
    if (job.state) states.set(job.state, (states.get(job.state) || 0) + 1);
    const country = (job.country || 'US').toUpperCase();
    countries.set(country, (countries.get(country) || 0) + 1);
  });
  const plural = (count: number) => `${count} position${count === 1 ? '' : 's'}`;
  return {
    schools: [...schools].map(([label, count]) => ({ label, detail: plural(count), searchTerms: label })).sort((a, b) => a.label.localeCompare(b.label)),
    areas: [...areas].map(([key, count]) => ({ label: areaLabels[key] || key, detail: `Research area · ${plural(count)}`, searchTerms: key })).sort((a, b) => a.label.localeCompare(b.label)),
    states: [...states].map(([code, count]) => ({ label: US_STATES[code] || code, detail: `${US_STATES[code] ? 'State' : 'Region'} · ${plural(count)}`, searchTerms: `${code} ${US_STATES[code] || ''}`.trim() })).sort((a, b) => a.label.localeCompare(b.label)),
    countries: [...countries].map(([code, count]) => {
      const name = countryDisplayName(code);
      return { value: code, label: name, detail: `Country · ${plural(count)}`, searchTerms: `${code} ${name}`.trim() };
    }).sort((a, b) => a.label.localeCompare(b.label)),
    tracks: (Object.keys(TRACK_LABELS) as JobTrack[]).map(key => ({ label: TRACK_LABELS[key], detail: 'Position type', searchTerms: key }))
  };
}

export const US_STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii',
  ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
  OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming'
};

// Tile-grid map: one square per state, laid out roughly like the country (12 columns).
// Rows are listed west to east; "." is an empty cell.
export const STATE_TILE_ROWS = [
  'AK . . . . . . . . . . ME',
  '. . . . . . WI . . . VT NH',
  'WA ID MT ND MN IL MI . NY . MA .',
  'OR NV WY SD IA IN OH PA NJ CT RI .',
  'CA UT CO NE MO KY WV VA MD DE . .',
  '. AZ NM KS AR TN NC SC DC . . .',
  '. . OK LA MS AL GA . . . . .',
  'HI . TX . . . . FL . . . .'
].map(row => row.split(' '));

/** Resolve a typed code or full state name ("ca", "California") to its USPS code. */
export function resolveState(value: string) {
  const text = value.trim();
  const upper = text.toUpperCase();
  if (US_STATES[upper]) return upper;
  const lower = text.toLowerCase();
  return Object.keys(US_STATES).find(code => US_STATES[code]!.toLowerCase() === lower) || null;
}
