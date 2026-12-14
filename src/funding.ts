import { buildFundingIndex, formatFunding, fundingFacultyNameMatches, fundingMatches, fundingSchoolNameMatches, loadNsfDataset, NSF_KEYWORD_SPECS, renderFundingFacultyCard, renderFundingSchoolCard, resolveFundingSchoolName } from './nsf.js';
import { parseComparisonQuery } from './comparison.js';
import { compareNumber, renderComparisonNotice, renderScoreboard } from './compare-view.js';
import { createFilterBar } from './filters.js';
import { renderInfiniteLists } from './search-results.js';
import { cleanName, escapeHtml, getInstitutionShortName } from './shared.js';
import { rankSuggestions } from './suggestion-box.js';
import { initTooltipPositioning } from './tooltip-position.js';
import { matchesKeyword, parseKeywordQuery } from './search-keywords.js';
import { createSearchControls, focusSearchOnLoad, renderSearchExamples as renderExampleChips, sample, updateSearchUrl } from './search-controls.js';
import { SITE_NAME, updatePageMeta } from './seo.js';
import type { FilterController } from './filters.js';
import type { SuggestionGroups, SuggestionItem } from './suggestion-box.js';
import type { FundingFaculty, FundingIndex, FundingSchool, NsfDataset } from './types.js';

const params = new URLSearchParams(window.location.search);
const currentYear = new Date().getFullYear();
const SUGGESTION_LIMITS = { schools: 12, faculty: 25, programs: 8 };
let filters: FilterController = null!;
let dataset: NsfDataset = null!;
let index: FundingIndex = null!;
let fullYearIndex: FundingIndex | null = null;
let suggestionItems: Record<'schools' | 'faculty' | 'programs', SuggestionItem[]> | null = null;
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const NSF_MIN_YEAR = 1989;
const NSF_MAX_YEAR = currentYear + 1;

function getFullYearIndex() {
  if (!fullYearIndex && dataset) fullYearIndex = buildFundingIndex(dataset, NSF_MIN_YEAR, NSF_MAX_YEAR);
  return fullYearIndex;
}

function widenToAllYears() {
  const start = document.getElementById('start-year') as HTMLSelectElement | null;
  const end = document.getElementById('end-year') as HTMLSelectElement | null;
  if (!start || !end) return;
  start.value = String(NSF_MIN_YEAR);
  end.value = String(NSF_MAX_YEAR);
  start.dispatchEvent(new Event('change'));
}

type FundingTarget =
  | { type: 'school', name: string, record: FundingSchool }
  | { type: 'faculty', name: string, record: FundingFaculty };

function setupYears() {
  filters = createFilterBar('#filter-bar', {
    label: 'Funding filters',
    fields: ['years'],
    years: { min: 1989, max: currentYear + 1 },
    prefix: 'NSF CS awards during',
    prefixId: 'funding-award-count',
    className: 'funding-filters',
    params,
    onChange: rebuild
  });
}

function updateUrl() {
  const next = filters.toParams();
  const query = document.querySelector<HTMLInputElement>('#funding-search')!.value.trim();
  if (query) next.set('q', query);
  updateSearchUrl(next, query);
  updateSeoForCurrentView(query);
}

function updateSeoForCurrentView(query: string) {
  if (!query) {
    updatePageMeta({ title: `${SITE_NAME} - NSF Funding Explorer` });
    return;
  }
  const isComparison = Boolean(parseComparisonQuery(query));
  updatePageMeta({
    title: `${query} - NSF Funding - ${SITE_NAME}`,
    description: isComparison
      ? `NSF funding comparison: ${query}. Award totals, growth, and matched faculty from official NSF Award Search data.`
      : `NSF funding results for "${query}" on CS Picks, built from official NSF Award Search data.`
  });
}

// "A vs B" compares two universities or two people, as on Search.
function resolveFundingTarget(name: string): FundingTarget | null {
  const wanted = cleanName(name).toLowerCase();
  const canonicalSchool = resolveFundingSchoolName(name).toLowerCase();
  const school = index.schools.find(record =>
    record.name.toLowerCase() === wanted
      || record.name.toLowerCase() === canonicalSchool
      || getInstitutionShortName(record.name).toLowerCase() === wanted
  );
  if (school) return { type: 'school', name: school.name, record: school };
  const person = index.faculty.find(record => cleanName(record.name).toLowerCase() === wanted);
  return person ? { type: 'faculty', name: cleanName(person.name), record: person } : null;
}

function renderFundingComparison(parsed: NonNullable<ReturnType<typeof parseComparisonQuery>>) {
  const section = byId('funding-comparison');
  const summary = byId('funding-comparison-summary');
  section.hidden = false;
  byId('funding-comparison-title').textContent = `${parsed.left} vs ${parsed.right}`;
  document.body.classList.remove('showing-rankings');
  ['funding-school-results', 'funding-faculty-results'].forEach(id => {
    byId(id).innerHTML = '';
  });

  const a = resolveFundingTarget(parsed.left);
  const b = resolveFundingTarget(parsed.right);
  if (!a || !b) {
    const missing = a ? parsed.right : parsed.left;
    renderComparisonNotice(summary, 'No match found',
      `Could not match "${missing}" to a university or professor with matched NSF awards in this year range.`);
    return;
  }
  if (a.type !== b.type) {
    renderComparisonNotice(summary, 'Mixed comparison',
      'Compare two universities or two professors — not one of each.');
    return;
  }
  if (a.name === b.name) {
    renderComparisonNotice(summary, 'Identical selection',
      'Pick two different targets to generate a head-to-head comparison.');
    return;
  }

  const money = (value: unknown) => formatFunding(Number(value) || 0);
  const aRecord = a.record as FundingSchool & FundingFaculty;
  const bRecord = b.record as FundingSchool & FundingFaculty;
  const rows = a.type === 'school'
    ? [
      { label: 'NSF awards', help: 'Distinct NSF awards matched to current CSRankings faculty at this university within the selected award years.', a: aRecord.awards.length, b: bRecord.awards.length },
      { label: 'Intended funding attributed', help: 'Sum of intended award amounts fractionally attributed to matched faculty. Each award is divided equally among its listed investigators before matched shares are assigned to universities.', a: aRecord.attributedAmount, b: bRecord.attributedAmount, format: money },
      { label: 'CS faculty with awards', help: 'Distinct current CSRankings faculty matched to at least one included NSF award.', a: aRecord.faculty.length, b: bRecord.faculty.length },
      {
        label: 'Average per matched faculty',
        help: 'Attributed intended funding divided by the number of matched CS faculty with awards. Faculty without a matched award are not included in the denominator.',
        a: aRecord.attributedAmount / Math.max(1, aRecord.faculty.length),
        b: bRecord.attributedAmount / Math.max(1, bRecord.faculty.length),
        format: money
      }
    ]
    : [
      { label: 'University', help: 'The investigator’s current CSRankings affiliation used for conservative award matching.', a: aRecord.affiliation || '—', b: bRecord.affiliation || '—', format: (value: unknown) => String(value) },
      { label: 'NSF awards', help: 'Distinct NSF awards matched to this faculty member within the selected award years.', a: aRecord.awards.length, b: bRecord.awards.length },
      { label: 'Intended share', help: 'The faculty member’s fractional share of intended award amounts, dividing each award equally among all listed investigators.', a: aRecord.attributedAmount, b: bRecord.attributedAmount, format: money },
      { label: 'Full project value', help: 'Sum of the complete intended values of matched projects before fractional attribution. This can include portions belonging to other investigators or institutions.', a: aRecord.totalAwardAmount, b: bRecord.totalAwardAmount, format: money }
    ];

  summary.innerHTML = renderScoreboard(escapeHtml(a.name), escapeHtml(b.name), rows.map(row => ({ format: compareNumber, ...row })))
    + `<div class="results-grid comparison-cards">
        ${([a, b] as FundingTarget[]).map(side => (side.type === 'school'
          ? renderFundingSchoolCard(side.record, { collapsible: false })
          : renderFundingFacultyCard(side.record, { collapsible: false }))).join('')}
      </div>`;
}

function hideFundingComparison() {
  const section = document.getElementById('funding-comparison');
  if (!section || section.hidden) return;
  section.hidden = true;
  byId('funding-comparison-summary').innerHTML = '';
}

function render(query = '') {
  const { filters: keywordFilters, rest } = parseKeywordQuery(query, NSF_KEYWORD_SPECS);
  const normalized = rest.trim();
  const comparison = parseComparisonQuery(normalized);
  if (comparison && !Object.keys(keywordFilters).length) {
    byId('funding-status').textContent = '';
    renderFundingComparison(comparison);
    updateUrl();
    return;
  }
  hideFundingComparison();
  const awardProgramText = (awards: { program?: string, division?: string, directorate?: string }[]) =>
    awards.map(award => `${award.program || ''} ${award.division || ''} ${award.directorate || ''}`).join(' ');
  const institutionText = (name: string) => {
    const shortName = getInstitutionShortName(name);
    return shortName !== name ? `${name} ${shortName}` : name;
  };
  const filterIndex = (source: FundingIndex) => ({
    schools: (normalized ? source.schools.filter(record => fundingSchoolNameMatches(record, normalized)) : source.schools)
      .filter(record => matchesKeyword(keywordFilters.institution, institutionText(record.name)))
      .filter(record => matchesKeyword(keywordFilters.program, awardProgramText(record.awards))),
    faculty: (normalized ? [
      ...source.faculty.filter(record => fundingFacultyNameMatches(record, normalized)),
      ...source.faculty.filter(record => !fundingFacultyNameMatches(record, normalized) && fundingMatches(record, normalized))
    ] : source.faculty)
      .filter(record => matchesKeyword(keywordFilters.pi, record.name))
      .filter(record => matchesKeyword(keywordFilters.institution, institutionText(record.affiliation || '')))
      .filter(record => matchesKeyword(keywordFilters.program, awardProgramText(record.awards)))
  });
  const { schools, faculty } = filterIndex(index);
  const schoolContainer = byId('funding-school-results');
  const facultyContainer = byId('funding-faculty-results');
  byId('funding-award-count').textContent = `${index.awards.length.toLocaleString()} NSF CS awards during`;
  // Universities left, people right, both growing on scroll — as on Search.
  document.body.classList.toggle('showing-rankings', !normalized);
  // The record you searched for opens; the rest stay as names.
  const canonicalTarget = normalized ? resolveFundingSchoolName(normalized).toLowerCase() : '';
  const isTarget = (value: string) => Boolean(normalized) && (
    cleanName(String(value)).toLowerCase() === cleanName(normalized).toLowerCase()
      || value.toLowerCase() === canonicalTarget
      || getInstitutionShortName(value).toLowerCase() === normalized.toLowerCase()
  );
  // Viewing one university: the people under it are its faculty, shown in full.
  const underOneSchool = schools.length === 1 && isTarget(schools[0]!.name);
  renderInfiniteLists([
    { container: schoolContainer, items: schools, renderItem: school => renderFundingSchoolCard(school, { expanded: isTarget(school.name) }) },
    { container: facultyContainer, items: faculty, renderItem: record => renderFundingFacultyCard(record, { expanded: isTarget(record.name), collapsible: !underOneSchool }) }
  ]);

  const status = byId('funding-status');
  const hasAnyFilter = Boolean(normalized || Object.keys(keywordFilters).length);
  if (hasAnyFilter && !schools.length && !faculty.length) {
    const canWiden = filters.startYear > NSF_MIN_YEAR || filters.endYear < NSF_MAX_YEAR;
    const allYears = canWiden ? getFullYearIndex() : null;
    const wider = allYears ? filterIndex(allYears) : null;
    const widerCount = wider ? wider.schools.length + wider.faculty.length : 0;
    status.textContent = widerCount
      ? `No matched funding records for “${query.trim()}” in ${filters.startYear}–${filters.endYear} — found ${widerCount} across ${NSF_MIN_YEAR}–${NSF_MAX_YEAR}.`
      : `No matched funding records found for “${query.trim()}” in this year range.`;
    if (widerCount) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter-rescue-btn';
      btn.textContent = `Search all years (${NSF_MIN_YEAR}–${NSF_MAX_YEAR})`;
      btn.addEventListener('click', widenToAllYears);
      status.append(' ', btn);
    }
  } else {
    status.textContent = '';
  }
  updateUrl();
}

// The autocomplete rows only change when the year range does, so they are built
// with the index rather than on every keystroke.
function setIndex() {
  index = buildFundingIndex(dataset, filters.startYear, filters.endYear);
  const awardCount = (count: number) => `${count} NSF ${count === 1 ? 'award' : 'awards'}`;
  const programs = new Map<string, number>();
  index.awards.forEach(award => {
    if (award.program) programs.set(award.program, (programs.get(award.program) || 0) + 1);
  });
  suggestionItems = {
    schools: index.schools.map(school => {
      const shortName = getInstitutionShortName(school.name);
      return {
        label: school.name,
        detail: `${awardCount(school.awards.length)} · ${formatFunding(school.attributedAmount)}`,
        searchTerms: shortName === school.name ? '' : shortName
      };
    }),
    faculty: index.faculty.map(record => ({
      label: cleanName(record.name),
      detail: `${record.affiliation || 'Professor'} · ${awardCount(record.awards.length)}`
    })),
    programs: [...programs.entries()]
      .sort(([, a], [, b]) => b - a)
      .map(([program, count]) => ({ label: program, detail: `NSF program · ${awardCount(count)}` }))
  };
}

function setupSuggestions(input: HTMLInputElement) {
  return createSearchControls({
    input,
    listbox: byId('universal-suggestions'),
    specs: NSF_KEYWORD_SPECS, example: 'institution: MIT program: CAREER',
    examples: byId('funding-examples'), onQuery: query => render(query),
    getKeywordSources: () => ({ institution: suggestionItems?.schools || [], pi: suggestionItems?.faculty || [], program: suggestionItems?.programs || [] }),
    emptyText: 'No matching NSF funding record',
    getGroups: (query, { comparing }) => {
      if (!suggestionItems) return null;
      const groups: SuggestionGroups = [
        ['Universities', rankSuggestions(suggestionItems.schools, query, SUGGESTION_LIMITS.schools)],
        ['Professors', rankSuggestions(suggestionItems.faculty, query, SUGGESTION_LIMITS.faculty)]
      ];
      // Only universities and people can be compared, so "A vs …" drops programs.
      if (comparing) return groups;
      return [...groups, ['NSF programs', rankSuggestions(suggestionItems.programs, query, SUGGESTION_LIMITS.programs)]];
    },
    onSelect: (item, comparePrefix) => {
      input.value = `${comparePrefix}${item.label}`;
      render(input.value);
    }
  });
}

function rebuild() {
  if (!dataset) return;
  setIndex();
  render(document.querySelector<HTMLInputElement>('#funding-search')!.value);
}

function renderExamples() {
  const examples = byId('funding-examples');
  // Random picks among the 25 best-funded, so the chips change on every load but always find awards.
  // The "A vs B" chip uses schools with a short name so it stays one line, as on Search.
  const abbreviated = sample(index.schools.slice(0, 25)
    .map(school => ({ label: getInstitutionShortName(school.name), query: school.name }))
    .filter(entry => entry.label !== entry.query), 2);
  const program = sample(['CAREER', 'CNS', 'CCF', 'IIS', 'OAC', 'CRII'], 1)[0]!;
  renderExampleChips(examples, [
    ...sample(index.schools.slice(0, 25), 1).map(record => ({ label: getInstitutionShortName(record.name), query: record.name })),
    ...sample(index.faculty.slice(0, 25), 1).map(record => ({ label: cleanName(record.name), query: record.name })),
    { label: `program: ${program}`, query: `program: ${program}` },
    ...(abbreviated.length === 2 ? [{ label: `${abbreviated[0]!.label} vs ${abbreviated[1]!.label}`, query: `${abbreviated[0]!.query} vs ${abbreviated[1]!.query}` }] : [])
  ]);
}

async function init() {
  initTooltipPositioning();
  setupYears();
  dataset = await loadNsfDataset();
  setIndex();
  const input = document.querySelector<HTMLInputElement>('#funding-search')!;
  input.disabled = false;
  input.placeholder = 'Search university, professor, award, or NSF program';
  input.value = params.get('q') || '';
  renderExamples();
  render(input.value);
  setupSuggestions(input);
  focusSearchOnLoad(input);
  // Clicking a card searches for that university or professor, the way
  // clicking a Search result opens that target.
  document.querySelector('.funding-results-container')?.addEventListener('click', event => {
    const header = event.target instanceof Element
      ? event.target.closest('[data-action="open-funding-target"]')
      : null;
    const name = header?.closest<HTMLElement>('.card')?.dataset.name;
    if (!name || input.value.trim().toLowerCase() === name.toLowerCase()) return;
    input.value = name;
    render(input.value);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

init().catch(error => {
  console.error(error);
  byId('funding-status').textContent = 'NSF funding data could not be loaded.';
});
