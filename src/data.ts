import Papa from 'papaparse';
import { decodeAffiliationHistory } from './affiliation-history-format.js';
import { getConferenceAreaMap, numAreas, publicationMatchesConferenceSet, topLevelAreas } from './data/conference-sets.js';
import type {
  AffiliationHistory,
  AffiliationSegment,
  AreaStats,
  CsrankingsFacultyRow,
  CountryRow,
  DblpAliasRow,
  FilteredData,
  FilteredProfessor,
  FilteredSchool,
  HonorRow,
  InstitutionRow,
  ManualAffiliationRow,
  NameChangeRow,
  Publication,
  PublicationRow,
  Professor,
  RawData,
  School,
  SchoolAliasMap
} from './types.js';

export { conferenceAliases, schoolAliases } from './data/institution-aliases.js';
export { CONFERENCE_SET_IDS, coreAMap, coreAStarMap, getConferenceAreaMap, nextTier, normalizeConferenceSet, parentMap, publicationMatchesConferenceSet } from './data/conference-sets.js';

// Default to the last complete publication year: the current year is only partly indexed, so including it made
// every growth/momentum comparison against full prior years look like a decline. Users can still select it.
export const DEFAULT_END_YEAR = new Date().getFullYear() - 1;
export const DEFAULT_START_YEAR = DEFAULT_END_YEAR - 10;

let affiliationDataPromise: Promise<{historyMap: AffiliationHistory, aliasMap: SchoolAliasMap}> | null = null;


let dataPromise: Promise<RawData> | null = null;

export function loadData(): Promise<RawData> {
  if (!dataPromise) {
    dataPromise = loadDataFromSources().catch(error => {
      dataPromise = null;
      throw error;
    });
  }
  return dataPromise;
}

const CSRANKINGS_MIRROR_BASE = '/csrankings';
const CSRANKINGS_UPSTREAM_BASE = 'https://raw.githubusercontent.com/emeryberger/CSrankings/gh-pages';

async function fetchCsrankingsCsv<T>(
  filename: string,
  options: { dropMalformedRows?: boolean, requiredColumns?: string[] } = {}
): Promise<T[]> {
  // Prefer the same-origin mirror shipped with the site (reuses HTTP/2 connection, avoids
  // raw.githubusercontent.com drops/blocks on mobile); fall back seamlessly to upstream in dev/e2e.
  if (typeof window !== 'undefined') {
    try {
      const mirrorUrl = `${CSRANKINGS_MIRROR_BASE}/${filename}`;
      const response = await fetch(mirrorUrl);
      const contentType = response.headers.get('content-type') || '';
      if (response.ok && !contentType.includes('text/html')) {
        return await parseCsvText<T>(await response.text(), mirrorUrl, options);
      }
    } catch {
      // Fall through to upstream.
    }
  }
  return fetchCsv<T>(`${CSRANKINGS_UPSTREAM_BASE}/${filename}`, options);
}

async function loadDataFromSources(): Promise<RawData> {
  const optionalCsv = <T>(filename: string): Promise<T[]> => fetchCsrankingsCsv<T>(filename, { dropMalformedRows: true }).catch(error => {
    console.warn(`Optional CSRankings metadata unavailable: ${filename}`, error);
    return [] as T[];
  });
  const [csrankings, authorInfo, institutions, turingWinners, acmFellows, countries, dblpAliases, nameChanges] = await Promise.all([
    fetchCsrankingsCsv<CsrankingsFacultyRow>('csrankings.csv', { requiredColumns: ['name', 'affiliation'] }),
    fetchCsrankingsCsv<PublicationRow>('generated-author-info.csv', { requiredColumns: ['name', 'area', 'year', 'count', 'adjustedcount'] }),
    fetchCsrankingsCsv<InstitutionRow>('institutions.csv', { requiredColumns: ['institution', 'region', 'countryabbrv'] }),
    optionalCsv<HonorRow>('turing.csv'),
    optionalCsv<HonorRow>('acm-fellows.csv'),
    optionalCsv<CountryRow>('countries.csv'),
    optionalCsv<DblpAliasRow>('dblp-aliases.csv'),
    optionalCsv<NameChangeRow>('name-changes.csv')
  ]);

  const professors: Record<string, Professor> = {};
  const schools: Record<string, School> = {};
  const turingByName = new Map<string, number>();
  const acmFellowByName = new Map<string, number>();
  const countryByCode = new Map<string, string>();
  turingWinners.forEach(row => { if (row.name?.trim()) turingByName.set(row.name.trim(), Number(row.year)); });
  acmFellows.forEach(row => { if (row.name?.trim()) acmFellowByName.set(row.name.trim(), Number(row.year)); });
  countries.forEach(row => {
    if (row.alpha_2?.trim() && row.name?.trim()) countryByCode.set(row.alpha_2.trim().toLowerCase(), row.name.trim());
  });

  // turing.csv/acm-fellows.csv list plain names, but CSRankings' roster
  // appends a disambiguation number ("Vipin Kumar 0001") to names that
  // collide with someone else in the roster. Strip it and retry, but only
  // when exactly one roster entry shares that base name — an award can't be
  // safely credited to either of two people with the same name.
  const rosterNamesByBase = new Map<string, Set<string>>();
  csrankings.forEach(row => {
    if (!row.name) return;
    const name = row.name.trim();
    const base = name.replace(/\s+\d{4}$/, '');
    if (!rosterNamesByBase.has(base)) rosterNamesByBase.set(base, new Set());
    rosterNamesByBase.get(base)!.add(name);
  });
  const lookupHonor = (honorMap: Map<string, number>, name: string) => {
    if (honorMap.has(name)) return honorMap.get(name);
    const base = name.replace(/\s+\d{4}$/, '');
    if (base === name || !honorMap.has(base)) return null;
    return rosterNamesByBase.get(base)?.size === 1 ? honorMap.get(base) : null;
  };

  const normalizeOrcid = (raw?: string) => {
    const orcid = raw?.trim() || '';
    return /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/i.test(orcid) && orcid !== '0000-0000-0000-0000' ? orcid : null;
  };

  csrankings.forEach(row => {
    if (row.name?.trim() && row.affiliation?.trim()) {
      const name = row.name.trim();
      const affiliation = row.affiliation.trim();
      professors[name] = {
        name: name,
        affiliation,
        homepage: row.homepage,
        scholarid: row.scholarid,
        orcid: normalizeOrcid(row.orcid),
        aliases: [],
        unitNotes: [],
        turingAwardYear: lookupHonor(turingByName, name) || null,
        acmFellowYear: lookupHonor(acmFellowByName, name) || null,
        pubs: []
      };

      if (!schools[affiliation]) {
        schools[affiliation] = {
          name: affiliation,
          areas: {},
          region: null,
          country: null
        };
      }
    }
  });

  let invalidPublicationRows = 0;
  authorInfo.forEach(row => {
    const annotatedName = row.name?.trim();
    const year = Number.parseInt(row.year || '', 10);
    const count = Number.parseFloat(row.count || '');
    const adjustedcount = Number.parseFloat(row.adjustedcount || '');
    if (!annotatedName || !row.area?.trim() || !Number.isFinite(year)
      || !Number.isFinite(count) || !Number.isFinite(adjustedcount)) {
      invalidPublicationRows++;
      return;
    }
    const noteMatch = annotatedName.match(/^(.*?)\s+\[([^\]]+)\]$/);
    const name = noteMatch ? noteMatch[1]!.trim() : annotatedName;
    const professor = professors[name];
    if (professor) {
      const unitNote = noteMatch?.[2];
      if (unitNote && !professor.unitNotes.includes(unitNote)) {
        professor.unitNotes.push(unitNote);
      }

      professor.pubs.push({
        area: row.area.trim(),
        year,
        count,
        adjustedcount
      });
    }
  });
  if (invalidPublicationRows) {
    console.warn(`Ignored ${invalidPublicationRows} malformed CSRankings publication row(s).`);
  }

  institutions.forEach(row => {
    const name = row.institution?.trim();
    if (!name) return;
    if (schools[name]) {
      const countryCode = row.countryabbrv?.trim().toLowerCase();
      schools[name].region = row.region || null;
      schools[name].country = row.countryabbrv || null;
      schools[name].countryName = (countryCode ? countryByCode.get(countryCode) : undefined) || row.countryabbrv;
      schools[name].homepage = row.homepage || null;
    }
  });

  const attachAlias = (alias?: string, canonical?: string) => {
    const canonicalName = canonical?.trim();
    const professor = canonicalName ? professors[canonicalName] : undefined;
    const normalizedAlias = alias?.trim();
    if (professor && normalizedAlias && normalizedAlias !== professor.name && !professor.aliases.includes(normalizedAlias)) {
      professor.aliases.push(normalizedAlias);
    }
  };
  dblpAliases.forEach(row => attachAlias(row.alias, row.name));
  nameChanges.forEach(row => {
    attachAlias(row.old_name, row.new_name);
    const canonicalName = row.new_name?.trim();
    const professor = canonicalName ? professors[canonicalName] : undefined;
    const orcid = normalizeOrcid(row.orcid);
    if (professor && !professor.orcid && orcid) {
      professor.orcid = orcid;
    }
  });

  // Deliberately not deleting professors whose `pubs` ended up empty here:
  // ~13,600 of the ~34,600 roster members have zero CSRankings-tracked
  // publications, and roughly a third of those *do* have CORE-only-venue
  // publications (see loadCoreExtraPubs below), which are merged in at query
  // time by collectFilteredData rather than here. Deleting eagerly would
  // remove those entries before the merge ever gets a chance to run.
  // collectFilteredData's own `inRange.length === 0` check already excludes
  // anyone with no publications matching a given query, so this is
  // behaviorally identical to the old eager delete for every other view.

  return { professors, schools };
}

// raw.githubusercontent.com is a CDN edge, so a single dropped connection or
// slow byte-stream shouldn't take down the whole page load - retry transient
// failures (network errors, 429, 5xx) before giving up. 4xx other than 429
// means the URL itself is wrong, so retrying won't help.
async function fetchWithRetry(url: string, attempts = 3): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url);
      const retryableStatus = response.status >= 500 || response.status === 429;
      if (response.ok || !retryableStatus || attempt >= attempts) return response;
    } catch (error) {
      if (attempt >= attempts) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 400 * 2 ** (attempt - 1)));
  }
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetchWithRetry(url);
  if (!response.ok) throw new Error(`Failed to fetch JSON (${response.status}) from ${url}`);
  return response.json();
}

function parseSchoolAliasMap(value: unknown): SchoolAliasMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !Object.values(value).every(alias => alias === null || typeof alias === 'string')) {
    throw new Error('Invalid school alias dataset');
  }
  return value as SchoolAliasMap;
}

// Historical Mode and CORE A/A* files ship with the site (public/), so they always match the deployed decoder.
export function loadAffiliationData() {
  if (!affiliationDataPromise) {
    affiliationDataPromise = Promise.all([
      fetchJson('/professor_history_openalex.json'),
      fetchJson('/school-aliases.json'),
      fetchCsv<ManualAffiliationRow>('/manual_affiliations.csv')
    ])
      .then(([history, aliases, manual]) => ({
        historyMap: mergeAffiliationHistory(decodeAffiliationHistory(history), manual),
        aliasMap: parseSchoolAliasMap(aliases)
      }))
      .catch(error => {
        affiliationDataPromise = null;
        throw error;
      });
  }

  return affiliationDataPromise;
}

let coreExtraPubsPromise: Promise<Map<string, Publication[]>> | null = null;

/**
 * Lazily fetches `public/core-extra-author-info.csv` (`scripts/build-core-extra-pubs.mjs`'s
 * output: publications in CORE A/A* venues CSRankings itself doesn't track, for
 * the existing roster only) and groups it by name. Only loaded when the reader
 * actually selects the `core`/`core-a` conference set — see `filterByYears`'s
 * `corePubsMap` parameter for how it's merged in.
 */
export function loadCoreExtraPubs(): Promise<Map<string, Publication[]>> {
  if (!coreExtraPubsPromise) {
    coreExtraPubsPromise = fetchCsv<PublicationRow>('/core-extra-author-info.csv')
      .then(rows => {
        const byName = new Map<string, Publication[]>();
        let invalidRows = 0;
        for (const row of rows) {
          const name = row.name?.trim();
          const year = Number.parseInt(row.year || '', 10);
          const count = Number.parseFloat(row.count || '');
          const adjustedcount = Number.parseFloat(row.adjustedcount || '');
          if (!name || !row.area?.trim() || !Number.isFinite(year)
            || !Number.isFinite(count) || !Number.isFinite(adjustedcount)) {
            invalidRows++;
            continue;
          }
          const pubs = byName.get(name) || [];
          pubs.push({ area: row.area.trim(), year, count, adjustedcount });
          byName.set(name, pubs);
        }
        if (invalidRows) {
          console.warn(`Ignored ${invalidRows} malformed CORE-extra publication row(s).`);
        }
        return byName;
      })
      .catch(error => {
        coreExtraPubsPromise = null;
        throw error;
      });
  }

  return coreExtraPubsPromise;
}

// build-openalex-history.mjs resolves each professor by searching OpenAlex for
// their name and taking the single top-relevance result, with no check that
// the match's own affiliations have anything to do with this person - for
// anyone whose name collides with a more prominent, unrelated researcher in
// OpenAlex's far larger cross-discipline index (common names especially), that
// silently attaches a real but wrong person's entire career. The signature of
// that failure is a history sprawling across many more institutions than one
// career plausibly has, with the professor's own current CSRankings
// affiliation nowhere in it. When both hold, the history is not trusted at
// all, and every publication falls back to the current affiliation instead -
// the same safe behavior as having no history on record. A merely sparse or
// stale history (few institutions, just missing recent coverage) still gets
// the benefit of the doubt and is used as-is.
const IMPLAUSIBLE_HISTORY_INSTITUTION_COUNT = 8;

function resolveAliasSchool(school: string, aliasMap: SchoolAliasMap | null): string | null {
  return aliasMap && Object.hasOwn(aliasMap, school) ? (aliasMap[school] ?? null) : school;
}

function isImplausibleHistory(history: AffiliationSegment[], currentAffiliation: string, aliasMap: SchoolAliasMap | null) {
  const resolved = new Set(history.map(segment => resolveAliasSchool(segment.school, aliasMap)).filter((s): s is string => Boolean(s)));
  return resolved.size >= IMPLAUSIBLE_HISTORY_INSTITUTION_COUNT && !resolved.has(currentAffiliation);
}

export function getPublicationSchools(
  professor: Professor,
  publication: Publication,
  historyMap: AffiliationHistory | null = null,
  aliasMap: SchoolAliasMap | null = null
): string[] {
  const fallback = [professor.affiliation];
  const history = historyMap?.[professor.name];

  // Falling back to a professor's current school is only safe when no
  // historical record exists for that professor. OpenAlex histories can be
  // sparse; treating an uncovered old year as the current affiliation silently
  // moves old publications to the professor's present-day institution.
  if (!history || history.length === 0) return fallback;
  if (isImplausibleHistory(history, professor.affiliation, aliasMap)) return fallback;

  return getSchoolsFromHistory(history, publication.year, aliasMap);
}

function getSchoolsFromHistory(history: AffiliationSegment[], year: number, aliasMap: SchoolAliasMap | null): string[] {
  const schools: string[] = [];
  for (const segment of history) {
    if (year < segment.start || year > segment.end) continue;
    const school = resolveAliasSchool(segment.school, aliasMap);
    if (school && !schools.includes(school)) schools.push(school);
  }
  return schools;
}


function makeRegionTest(schools: Record<string, School>, region: string) {
  return (schoolName: string) => {
    const school = schools[schoolName];
    if (!school) return region === 'world';
    if (region === 'world') return true;
    // CSRankings files a country per school and a continent per region, so the
    // two country-level options must match on country, not region.
    if (region === 'us') return school.country === 'us';
    if (region === 'canada') return school.country === 'ca';
    return school.region === region;  // continents
  };
}

function emptySchool(name: string, source?: School): FilteredSchool {
  return {
    name,
    region: source?.region ?? null,
    country: source?.country ?? null,
    countryName: source?.countryName,
    homepage: source?.homepage,
    areas: {},
    areaAdjustedCounts: {},
    facultyAdjustedCounts: {},
    facultyCounts: {},
    totalCount: 0,
    totalAdjusted: 0
  };
}

// Stage 1: keep the publications inside the year range, conference set, and
// region, crediting each one to its school(s) as it goes.
function collectFilteredData(
  { professors, schools }: RawData,
  startYear: number,
  endYear: number,
  isInRegion: (school: string) => boolean,
  historyMap: AffiliationHistory | null,
  aliasMap: SchoolAliasMap | null,
  confSet: string,
  corePubsMap: Map<string, Publication[]> | null = null
): { filteredProfs: Record<string, FilteredProfessor>, filteredSchools: Record<string, FilteredSchool> } {
  const confMap = getConferenceAreaMap(confSet);
  const filteredProfs: Record<string, FilteredProfessor> = {};
  const filteredSchools: Record<string, FilteredSchool> = {};
  // The extra dataset only covers CORE-only venues, so it's only relevant
  // when the reader actually selected one of those conference sets.
  const includeCoreExtras = corePubsMap
    && (confSet === 'core' || confSet === 'core-a-only' || confSet === 'core-a');

  for (const [name, prof] of Object.entries(professors)) {
    if (!historyMap && !isInRegion(prof.affiliation)) continue;

    const allPubs = includeCoreExtras && corePubsMap.has(name)
      ? [...prof.pubs, ...corePubsMap.get(name)!]
      : prof.pubs;
    const inRange = allPubs.filter(pub =>
      pub.year >= startYear && pub.year <= endYear && publicationMatchesConferenceSet(pub, confSet));
    if (inRange.length === 0) continue;

    const areaStats: Record<string, AreaStats> = {};
    const credited: Publication[] = [];
    const history = historyMap?.[name];
    const useFallbackSchool = !history || history.length === 0 || isImplausibleHistory(history, prof.affiliation, aliasMap);
    const fallbackSchools = useFallbackSchool && isInRegion(prof.affiliation) ? [prof.affiliation] : [];

    inRange.forEach(pub => {
      const pubSchools = useFallbackSchool
        ? fallbackSchools
        : getSchoolsFromHistory(history, pub.year, aliasMap).filter(isInRegion);
      // A professor's regional totals should contain only publications credited
      // to a school in the selected region.
      if (pubSchools.length === 0) return;
      credited.push(pub);

      const area = confMap[pub.area] || pub.area;
      if (!areaStats[area]) areaStats[area] = { count: 0, adjusted: 0 };
      areaStats[area].count += pub.count;
      areaStats[area].adjusted += pub.adjustedcount;

      pubSchools.forEach(schoolName => {
        const school = filteredSchools[schoolName]
          || (filteredSchools[schoolName] = emptySchool(schoolName, schools[schoolName]));

        school.totalCount += pub.count;
        school.totalAdjusted += pub.adjustedcount;

        const schoolArea = school.areas[area] || (school.areas[area] = { count: 0, adjusted: 0, faculty: [], facultyStats: {} });
        schoolArea.count += pub.count;
        schoolArea.adjusted += pub.adjustedcount;

        // Per-area, per-person totals have to be accumulated here: in historical
        // mode a professor's own area stats span every school they published
        // from, so they cannot be re-derived for one school after the fact.
        let areaFaculty = schoolArea.facultyStats[name];
        if (!areaFaculty) {
          schoolArea.faculty.push(name);
          areaFaculty = schoolArea.facultyStats[name] = { count: 0, adjusted: 0 };
        }
        areaFaculty.count += pub.count;
        areaFaculty.adjusted += pub.adjustedcount;

        school.areaAdjustedCounts[area] = (school.areaAdjustedCounts[area] || 0) + pub.adjustedcount;
        school.facultyAdjustedCounts[name] = (school.facultyAdjustedCounts[name] || 0) + pub.adjustedcount;
        school.facultyCounts[name] = (school.facultyCounts[name] || 0) + pub.count;
      });
    });

    if (credited.length === 0) continue;
    const totalCount = credited.reduce((sum, pub) => sum + pub.count, 0);
    filteredProfs[name] = {
      ...prof,
      pubs: credited,
      areas: areaStats,
      totalCount,
      totalAdjusted: credited.reduce((sum, pub) => sum + pub.adjustedcount, 0),
      totalPapers: Math.ceil(totalCount)
    };
  }

  return { filteredProfs, filteredSchools };
}

/**
 * CSRankings' geometric mean over every top-level area, rounded the way the
 * upstream ranking rounds it. Exported so that anything recomputing a
 * hypothetical score — the fragility analysis, the simulator — uses this exact
 * formula rather than a second copy that could drift from it.
 */
export function scoreFromAreaCounts(areaAdjustedCounts: Record<string, number>) {
  return Math.round(10.0 * geometricMeanScore(areaAdjustedCounts)) / 10.0;
}

/**
 * The same geometric mean before the one-decimal rounding. Rounding collapses
 * small differences into ties, so anything that has to *compare* hypothetical
 * scores — which departure costs a department the most — must compare these,
 * and round only the value it reports.
 */
export function geometricMeanScore(areaAdjustedCounts: Record<string, number>) {
  const product = topLevelAreas.reduce((score, area) =>
    score * ((areaAdjustedCounts?.[area] || 0) + 1.0), 1.0);
  return Math.pow(product, 1 / numAreas);
}

// Stage 2: CSRankings' geometric mean over every top-level area.
function scoreSchools(schoolList: FilteredSchool[]) {
  schoolList.forEach(school => {
    school.score = scoreFromAreaCounts(school.areaAdjustedCounts);
  });
}

// Stage 3: standard competition ranking overall and within each area.
/**
 * Standard competition ranking: equal values share a rank and the next value
 * skips ahead, so ties never invent an ordering the data does not support.
 */
export function assignCompetitionRanks<T>(items: T[], valueOf: (item: T) => number): Array<T & { rank: number }> {
  const ordered = [...items].sort((a, b) => valueOf(b) - valueOf(a));
  let rank = 0;
  let previousValue: number | null = null;
  ordered.forEach((item, index) => {
    const value = valueOf(item);
    if (value !== previousValue) rank = index + 1;
    (item as T & { rank: number }).rank = rank;
    previousValue = value;
  });
  return ordered as Array<T & { rank: number }>;
}

function rankSchools(schoolList: FilteredSchool[]) {
  schoolList.sort((a, b) => (b.score || 0) - (a.score || 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  let rank = 0;
  let previousScore: number | null = null;
  schoolList.forEach((school, index) => {
    const score = school.score ?? 0;
    if (score !== previousScore) rank = index + 1;
    school.rank = rank;
    previousScore = score;
  });

  topLevelAreas.forEach(area => {
    const areaValue = (school: FilteredSchool) => school.areas[area]?.adjusted || 0;
    const ranked = schoolList.filter(school => areaValue(school) > 0)
      .sort((a, b) => areaValue(b) - areaValue(a));

    let areaRank = 0;
    let previousValue: number | null = null;
    ranked.forEach((school, index) => {
      const value = areaValue(school);
      if (value !== previousValue) areaRank = index + 1;
      if (!school.areaRanks) school.areaRanks = {};
      school.areaRanks[area] = areaRank;
      previousValue = value;
    });
  });
}

/**
 * The query behind every view: filter publications by year, venue, and region
 * (optionally re-crediting them to historical affiliations), then aggregate and
 * rank schools. Returns `{ professors, schools }` keyed by name.
 */
export function filterByYears(
  data: RawData,
  startYear = DEFAULT_START_YEAR,
  endYear = DEFAULT_END_YEAR,
  region = 'us',
  historyMap: AffiliationHistory | null = null,
  aliasMap: SchoolAliasMap | null = null,
  confSet = 'all-union',
  corePubsMap: Map<string, Publication[]> | null = null
): FilteredData {
  const history = historyMap && Object.keys(historyMap).length > 0 ? historyMap : null;
  const isInRegion = makeRegionTest(data.schools, region);
  const { filteredProfs, filteredSchools } = collectFilteredData(
    data, startYear, endYear, isInRegion, history, aliasMap, confSet, corePubsMap);

  const schoolList = Object.values(filteredSchools).filter(school => school.name);
  scoreSchools(schoolList);
  rankSchools(schoolList);
  // People are ranked by adjusted count over the same selection, so a person's
  // rank means the same thing as a university's.
  assignCompetitionRanks(Object.values(filteredProfs), professor => professor.totalAdjusted);

  return { professors: filteredProfs, schools: filteredSchools };
}

// Required inputs reject on any parse error. Optional upstream metadata passes
// dropMalformedRows so one stray quote (e.g. a quoted nickname in
// dblp-aliases.csv) costs that row, not the whole file.
interface CsvWorkerResponse {
  id: number;
  data?: unknown[];
  errors?: Papa.ParseError[];
  fields?: string[];
  error?: string;
}

let csvWorker: Worker | null = null;
let csvWorkerUnavailable = false;
let csvWorkerNextId = 1;
const csvWorkerPending = new Map<number, { resolve: (res: CsvWorkerResponse) => void; reject: (err: Error) => void }>();

function getCsvWorker(): Worker | null {
  if (csvWorkerUnavailable || typeof Worker === 'undefined') return null;
  if (!csvWorker) {
    try {
      csvWorker = new Worker(new URL('./csv-worker.ts', import.meta.url), { type: 'module' });
      csvWorker.onmessage = (event: MessageEvent<CsvWorkerResponse>) => {
        const pending = csvWorkerPending.get(event.data.id);
        if (!pending) return;
        csvWorkerPending.delete(event.data.id);
        if (event.data.error) pending.reject(new Error(event.data.error));
        else pending.resolve(event.data);
      };
      csvWorker.onerror = () => {
        csvWorkerUnavailable = true;
        csvWorker?.terminate();
        csvWorker = null;
        for (const pending of csvWorkerPending.values()) {
          pending.reject(new Error('CSV worker failed'));
        }
        csvWorkerPending.clear();
      };
    } catch {
      csvWorkerUnavailable = true;
      return null;
    }
  }
  return csvWorker;
}

function finalizeCsvResults<T>(
  url: string,
  data: T[],
  errors: Papa.ParseError[] | undefined,
  fields: string[] | undefined,
  { dropMalformedRows = false, requiredColumns = [] }: { dropMalformedRows?: boolean, requiredColumns?: string[] }
): T[] {
  // A renamed upstream column would otherwise drop every row silently and leave the page empty.
  const missing = requiredColumns.filter(column => !fields?.includes(column));
  if (missing.length) {
    throw new Error(`CSV from ${url} is missing column(s): ${missing.join(', ')}`);
  }
  if (errors?.length) {
    if (!dropMalformedRows) {
      throw new Error(`Failed to parse CSV from ${url}: ${errors[0]!.message}`);
    }
    const badRows = new Set(errors.map(error => error.row));
    console.warn(`Dropped ${badRows.size} malformed row(s) from ${url}: ${errors[0]!.message}`);
    return data.filter((_, index) => !badRows.has(index));
  }
  return data;
}

async function parseCsvText<T = Record<string, string>>(
  text: string,
  url: string,
  options: { dropMalformedRows?: boolean, requiredColumns?: string[] } = {}
): Promise<T[]> {
  const worker = getCsvWorker();
  if (worker) {
    try {
      const id = csvWorkerNextId++;
      const res = await new Promise<CsvWorkerResponse>((resolve, reject) => {
        csvWorkerPending.set(id, { resolve, reject });
        worker.postMessage({ id, text });
      });
      return finalizeCsvResults<T>(url, (res.data || []) as T[], res.errors, res.fields, options);
    } catch (error) {
      if (error instanceof Error && (error.message.startsWith('CSV from ') || error.message.startsWith('Failed to parse CSV'))) {
        throw error;
      }
      // Worker failed to run; fall back to main-thread parse.
    }
  }
  return new Promise((resolve, reject) => {
    Papa.parse<T>(text, {
      header: true,
      skipEmptyLines: true,
      comments: "#",
      complete: (results) => {
        try {
          resolve(finalizeCsvResults<T>(url, results.data, results.errors, results.meta.fields, options));
        } catch (err) {
          reject(err);
        }
      },
      error: reject
    });
  });
}

export async function fetchCsv<T = Record<string, string>>(
  url: string,
  options: { dropMalformedRows?: boolean, requiredColumns?: string[] } = {}
): Promise<T[]> {
  const response = await fetchWithRetry(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch CSV (${response.status}) from ${url}`);
  }
  const text = await response.text();
  return parseCsvText<T>(text, url, options);
}

// Discards 1-year affiliations if the professor has a longer (2+ year)
// overlapping affiliation during that same period.
function filterSabbaticals(affiliations: AffiliationSegment[]) {
  if (!affiliations || affiliations.length <= 1) return affiliations;

  return affiliations.filter(aff => {
    const duration = aff.end - aff.start + 1;
    if (duration > 1) return true;

    const overlapsLonger = affiliations.some(other => {
      if (other === aff) return false;
      const otherDuration = other.end - other.start + 1;
      const overlaps = aff.start >= other.start && aff.end <= other.end;
      return overlaps && otherDuration >= 2;
    });

    return !overlapsLonger;
  });
}

function mergeAffiliationHistory(
  historyMap: AffiliationHistory | null,
  manualList: ManualAffiliationRow[]
): AffiliationHistory {
  if (!historyMap) historyMap = {};

  const filtered: AffiliationHistory = {};
  for (const name in historyMap) {
    const affiliations = historyMap[name];
    if (affiliations) filtered[name] = filterSabbaticals(affiliations);
  }

  if (!manualList || manualList.length === 0) return filtered;

  const merged = { ...filtered };

  // Group manual entries by name
  const manualGroups: AffiliationHistory = {};
  manualList.forEach(item => {
    if (!item.name || !item.school) return;
    const name = item.name.trim();
    if (!manualGroups[name]) manualGroups[name] = [];
    manualGroups[name].push({
      school: item.school.trim(),
      start: parseInt(item.start || '', 10) || 1970,
      end: parseInt(item.end || '', 10) || new Date().getFullYear()
    });
  });

  // Apply manual overrides
  for (const name in manualGroups) {
    merged[name] = manualGroups[name]!;
  }

  return merged;
}
