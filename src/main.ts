import { filterSchedule, formatCalendarDate, submissionDeadline } from './csconfs/schedule-data.js';
import { initAnalysis, refreshAnalysis, setAnalysisTarget } from './analysis.js';
import { hideComparison, initComparison, isComparing, renderComparison, resolveComparison } from './comparison.js';
import { filterByYears, getConferenceAreaMap, loadData, publicationMatchesConferenceSet, schoolAliases } from './data.js';
import { createFilterBar } from './filters.js';
import { calculateDiscoveryInsights, calculateSubfieldDiscoveries } from './metrics.js';
import { renderDeferredContent, renderProfessorCard as renderProfessorCardView, renderSchoolCard as renderSchoolCardView } from './search-cards.js';
import { createSearchControls, focusSearchOnLoad, renderSearchExamples as renderExampleChips, sample, updateSearchUrl } from './search-controls.js';
import type { SearchExample } from './search-controls.js';
import { parseKeywordQuery } from './search-keywords.js';
import { clearSearchSections, createDblpAuthorSearch, filterSearchRecords, findMatchingArea, findMatchingConference, initSearchResults, searchAreaPeople, searchProfessorByAffiliation, searchProfessors, searchSchools, showDefaultRankings } from './search-results.js';
import { SITE_NAME, updatePageMeta } from './seo.js';
import { areaLabels, cleanName, countryFlagEmoji, escapeHtml, getConferenceLabel, getInstitutionShortName } from './shared.js';
import { rankSuggestions } from './suggestion-box.js';
import { initTooltipPositioning } from './tooltip-position.js';
import type { AnalysisTarget } from './analysis.js';
import type { FilterController } from './filters.js';
import type { CardContext } from './search-cards.js';
import type { KeywordSpec } from './search-keywords.js';
import type { SuggestionGroups, SuggestionItem } from './suggestion-box.js';
import type { ConferenceRecord, FilteredData, FilteredProfessor, FilteredSchool, NsfDataset, RawData } from './types.js';

const MAIN_KEYWORD_SPECS: KeywordSpec[] = [
  { key: 'school', aliases: ['university', 'univ'], example: 'school: MIT', description: 'Search only universities/schools' },
  { key: 'prof', aliases: ['professor', 'person', 'faculty'], example: 'prof: Hinton', description: 'Search only professors' },
  { key: 'area', aliases: ['topic', 'conf'], example: 'area: security', description: 'Search only a research area or conference' }
];

let rawData: RawData | null = null;
let appData: FilteredData = { professors: {}, schools: {} };
let priorAppData: FilteredData = { professors: {}, schools: {} };
let priorAppDataDirty = true;
let analysisInitialized = false;
let filters: FilterController = null!;
let selectedAnalysisTarget: AnalysisTarget | null = null;
let nsfData: NsfDataset | null = null;
let conferenceSchedule: ConferenceRecord[] = [];
// Discoveries' cards (and the NSF fetch they need) are dead weight on every
// plain Search visit, so they're loaded as a separate chunk only when the
// page was actually reached via the Discoveries nav link, not statically
// imported here.
let discoveriesApi: typeof import('./discoveries.js') | null = null;
let searchDebounce: ReturnType<typeof setTimeout> | undefined;
let applyingHistory = false;

function clearSearchDebounce() {
  if (searchDebounce) clearTimeout(searchDebounce);
  searchDebounce = undefined;
}

function getCardContext(): CardContext & { confSet: string } {
  return {
    appData,
    rawData: rawData!,
    historyMap: filters.historyMap,
    aliasMap: filters.aliasMap,
    historicalMode: filters.historical,
    startYear: filters.startYear,
    endYear: filters.endYear,
    confSet: filters.confSet,
    showRankings: filters.rankings,
    currentQuery: document.querySelector<HTMLInputElement>('#main-search')?.value.toLowerCase().trim() || ''
  };
}

const searchDBLPAuthors = createDblpAuthorSearch(getCardContext);

function renderProfessorCard(professor: FilteredProfessor, options: Partial<CardContext> = {}) {
  return renderProfessorCardView(professor, { ...getCardContext(), ...options });
}

function renderSchoolCard(school: FilteredSchool, filterArea: string | null = null, options: Partial<CardContext> = {}) {
  return renderSchoolCardView(school, filterArea, { ...getCardContext(), ...options });
}

const params = new URLSearchParams(window.location.search);
const isDiscoveries = params.get('view') === 'discoveries';

function updateNavActive() {
  const searchLink = document.getElementById('nav-search');
  const discoveriesLink = document.getElementById('nav-discoveries');
  searchLink?.classList.toggle('active', !isDiscoveries);
  discoveriesLink?.classList.toggle('active', isDiscoveries);
  if (isDiscoveries) {
    searchLink?.removeAttribute('aria-current');
    discoveriesLink?.setAttribute('aria-current', 'page');
  } else {
    discoveriesLink?.removeAttribute('aria-current');
    searchLink?.setAttribute('aria-current', 'page');
  }
}

async function init() {
  updateNavActive();

  // Kick off the fetch immediately (in parallel with filter-bar setup and
  // loadData() below) so awaiting it later costs nothing extra - only its
  // own network/parse time, not a serialized extra round trip.
  const discoveriesModulePromise = isDiscoveries ? import('./discoveries.js') : null;

  filters = createFilterBar('#filter-bar', {
    label: 'Search filters',
    // Per-faculty ordering only means something for the ranking lists this page
    // shows, so it is opted into here rather than offered on every page.
    fields: ['region', 'years', 'rankings', 'history', 'percapita', 'confSet'],
    params,
    onChange: () => {
      refreshData();
      updateURL();
    }
  });

  initComparison({
    get appData() { return appData; },
    get priorAppData() { return getPriorAppData(); },
    resolveTarget: resolveAnalysisTarget
  });
  let cachedSearchKey = '';
  let cachedSearchBase: FilteredData | null = null;
  let cachedSearchData: FilteredData = appData;
  initSearchResults({
    get appData() {
      const query = document.querySelector<HTMLInputElement>('#main-search')?.value || '';
      const key = `${query}\0${filters.confSet}\0${filters.historical}`;
      if (cachedSearchBase === appData && cachedSearchKey === key) return cachedSearchData;
      cachedSearchBase = appData;
      cachedSearchKey = key;
      cachedSearchData = filterSearchRecords(appData, parseKeywordQuery(query, MAIN_KEYWORD_SPECS).filters, filters.confSet, { historyMap: filters.historyMap, aliasMap: filters.aliasMap });
      return cachedSearchData;
    },
    get filters() { return filters; },
    renderProfessorCard,
    renderSchoolCard,
    displayIntegratedAnalysis,
    updateURL,
    hideComparison
  });
  setupSearch();
  initTooltipPositioning();

  try {
    const schedulePromise: Promise<ConferenceRecord[]> = fetch(new URL('../csconfs/data/conferences.json', import.meta.url))
      .then(response => response.ok ? response.json() as Promise<ConferenceRecord[]> : [] as ConferenceRecord[])
      .catch((error): ConferenceRecord[] => {
        console.warn('Conference schedule examples could not be loaded:', error);
        return [];
      });

    if (isDiscoveries) {
      discoveriesApi = await discoveriesModulePromise!;
      discoveriesApi.setupCardSharing(filters);
      const [loadedData, loadedNsfData, loadedSchedule] = await Promise.all([loadData(), discoveriesApi.fetchDiscoveriesNsfData(), schedulePromise]);
      rawData = loadedData;
      nsfData = loadedNsfData;
      conferenceSchedule = loadedSchedule;
    } else {
      const [loadedData, loadedSchedule] = await Promise.all([loadData(), schedulePromise]);
      rawData = loadedData;
      conferenceSchedule = loadedSchedule;
    }
    await filters.ready();

    appData = filters.apply(rawData);
    priorAppDataDirty = true;

    const searchInput = document.querySelector<HTMLInputElement>('#main-search')!;
    searchInput.placeholder = "Search professors, universities, areas (e.g., graphics), or conferences (e.g., PLDI)";
    searchInput.disabled = false;

    if (isDiscoveries) {
      ensureAnalysisInit();
      renderSearchExamples();
      applyQueryFromLocation();
      if (!new URLSearchParams(location.search).has('q')) discoveriesApi?.scrollToHashDiscovery();
    } else {
      // Unlock search and render the initial view before running the second full-dataset
      // pass (priorAppData / discovery examples) and analysis setup on mobile.
      applyQueryFromLocation();
      const deferWork = () => {
        ensureAnalysisInit();
        renderSearchExamples();
      };
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(deferWork, { timeout: 300 });
      } else {
        setTimeout(deferWork, 0);
      }
    }

    focusSearchOnLoad(searchInput);
  } catch (err) {
    console.error('Failed to load data:', err);
    const main = document.querySelector('main');
    if (main) {
      const detail = err instanceof Error ? err.message : String(err);
      main.innerHTML = `<div class="load-error">
        <p>Error loading data. This usually means a network request to CSRankings' GitHub-hosted data was blocked or interrupted - check that an ad blocker or privacy extension isn't blocking raw.githubusercontent.com, then retry.</p>
        <p><button type="button" id="load-error-retry">Try again</button></p>
        <p class="load-error-detail">${escapeHtml(detail)}</p>
      </div>`;
      document.getElementById('load-error-retry')?.addEventListener('click', () => window.location.reload());
    }
  }
}

function toggleCard(card: Element | null) {
  renderDeferredContent(card);
  card?.classList.toggle('collapsed');
}

function saveExpandedCards() {
  const expandedCards = new Set<string>();
  document.querySelectorAll('.card:not(.collapsed)').forEach(card => {
    const nameAttr = card.getAttribute('data-name');
    if (nameAttr) {
      expandedCards.add(nameAttr);
    } else {
      const header = card.querySelector('.card-header h2, .card-header h3');
      if (header) {
        const fullText = header.textContent.trim();
        const nameOnly = (fullText.split('#')[0] || '').trim();
        expandedCards.add(nameOnly);
      }
    }
  });
  return expandedCards;
}

function restoreExpandedCards(expandedCards: Set<string>) {
  document.querySelectorAll<HTMLElement>('.card').forEach(card => {
    const nameAttr = card.getAttribute('data-name');
    const header = card.querySelector('.card-header h2, .card-header h3');

    let shouldExpand = false;
    if (nameAttr && expandedCards.has(nameAttr)) {
      shouldExpand = true;
    } else if (header) {
      const fullText = header.textContent.trim();
      const nameOnly = (fullText.split('#')[0] || '').trim();
      if (expandedCards.has(nameOnly)) {
        shouldExpand = true;
      }
    }

    if (shouldExpand) {
      renderDeferredContent(card);
      card.classList.add('no-transition');
      card.classList.remove('collapsed');
      card.offsetHeight;
      card.classList.remove('no-transition');
    }
  });
}

function updateURL(options?: { push?: boolean }) {
  if (options?.push) clearSearchDebounce();
  const params = filters.toParams();

  if (isDiscoveries) params.set('view', 'discoveries');
  const q = document.querySelector<HTMLInputElement>('#main-search')!.value;
  if (q) params.set('q', q);
  if (selectedAnalysisTarget) {
    params.set('target', selectedAnalysisTarget.name);
    params.set('targetType', selectedAnalysisTarget.type);
  }

  updateSearchUrl(params, q, { push: Boolean(options?.push) && !applyingHistory });
  updateSeoForCurrentView(q);
}

function applyQueryFromLocation() {
  if (!rawData) return;
  const searchParams = new URLSearchParams(location.search);
  const query = searchParams.get('q') || '';
  const input = document.querySelector<HTMLInputElement>('#main-search')!;
  input.value = query;
  document.body.classList.toggle('has-search-query', Boolean(query.trim()));
  if (!query.trim()) {
    showLandingState();
    updateSeoForCurrentView('');
    return;
  }
  const comparing = runQuery(query);
  const linkedTargetName = searchParams.get('target');
  const linkedTargetType = searchParams.get('targetType');
  const linkedTargetExists = Boolean(linkedTargetName) && (linkedTargetType === 'school'
    ? Boolean(rawData.schools[linkedTargetName!])
    : linkedTargetType === 'researcher' && Boolean(rawData.professors[linkedTargetName!]));
  if (linkedTargetExists && !comparing && linkedTargetName && (linkedTargetType === 'school' || linkedTargetType === 'researcher')) {
    displayIntegratedAnalysis({ type: linkedTargetType, name: linkedTargetName });
  }
  updateSeoForCurrentView(query);
}

// Keeps <title>/description/canonical honest about what's on screen, so a
// copied link previews the actual view rather than the generic homepage -
// every call site that reproduces the URL (updateURL) reproduces the title too.
function updateSeoForCurrentView(query: string | null | undefined) {
  const trimmed = (query || '').trim();
  if (!trimmed) {
    // The filter bar isn't disabled during the initial load, so this can in
    // principle fire before the lazy-loaded discoveries chunk resolves -
    // skip the meta update rather than reading off a still-null module.
    if (isDiscoveries && discoveriesApi) updatePageMeta(discoveriesApi.getDiscoveriesMeta(filters));
    else if (!isDiscoveries) updatePageMeta({ title: `${SITE_NAME} - Find the Right CS PhD Program and Advisor` });
    return;
  }
  if (isComparing()) {
    updatePageMeta({
      title: `${trimmed} - ${SITE_NAME}`,
      description: `Head-to-head comparison: ${trimmed}. Publication trends, research strengths, and rank breakdowns on CS Picks.`
    });
    return;
  }
  if (selectedAnalysisTarget) {
    const name = selectedAnalysisTarget.type === 'researcher' ? cleanName(selectedAnalysisTarget.name) : selectedAnalysisTarget.name;
    const kind = selectedAnalysisTarget.type === 'researcher' ? 'professor profile' : 'university research profile';
    updatePageMeta({
      title: `${name} - ${SITE_NAME}`,
      description: `${name} ${kind} on CS Picks: publication trends, research strengths, and rankings from open academic data.`
    });
    return;
  }
  updatePageMeta({
    title: `${trimmed} - ${SITE_NAME}`,
    description: `CS Picks results for "${trimmed}": universities, professors, and research areas from open academic data.`
  });
}

// Search's empty-query landing browses every university and professor;
// Discoveries uses the same shell but shows the insight-card grid where
// those lists would go instead.
function clearSearchFilterHint() {
  const hint = document.getElementById('search-filter-hint');
  if (hint) {
    hint.hidden = true;
    hint.textContent = '';
  }
}

function showLandingState() {
  clearSearchFilterHint();
  if (isDiscoveries) {
    displayIntegratedAnalysis(null);
    hideComparison();
    clearSearchSections();
    document.getElementById('discovery-stats')!.hidden = false;
    if (discoveriesApi && rawData && nsfData) discoveriesApi.renderDiscoveries(rawData, filters, nsfData);
  } else {
    showDefaultRankings();
  }
}

// A real search (or comparison, or clicking into a card's analysis) replaces
// the Discoveries landing grid the same way it replaces Search's default
// rankings - this just also needs to hide the card grid first.
function hideDiscoveryCards() {
  if (isDiscoveries) document.getElementById('discovery-stats')!.hidden = true;
}

function refreshData() {
  if (!rawData) return;

  const expandedCards = saveExpandedCards();

  appData = filters.apply(rawData);
  priorAppDataDirty = true;
  renderSearchExamples();

  // Re-run current search
  const query = document.querySelector<HTMLInputElement>('#main-search')!.value;
  if (query.length >= 2) {
    runQuery(query);
  } else {
    showLandingState();
  }

  if (analysisInitialized) refreshAnalysis();

  // Restore expanded state immediately
  requestAnimationFrame(() => {
    restoreExpandedCards(expandedCards);
  });
}

function getPriorAppData(): FilteredData {
  if (priorAppDataDirty && rawData) {
    priorAppData = filters.applyPrior(rawData);
    priorAppDataDirty = false;
  }
  return priorAppData;
}

function ensureAnalysisInit() {
  if (analysisInitialized || !rawData) return;
  analysisInitialized = true;
  initAnalysis(rawData, filters);
}

function setupSearch() {
  const mainSearch = document.querySelector<HTMLInputElement>('#main-search')!;

  createSearchSuggestionBox({
    input: mainSearch,
    listbox: document.getElementById('universal-suggestions')!,
    specs: MAIN_KEYWORD_SPECS, example: 'school: MIT',
    usage: 'Combine keywords to narrow universities, professors, and research areas. Quote values with spaces; commas mean either value.',
    examples: document.getElementById('search-example-items'),
    onQuery: query => {
      clearSearchDebounce();
      document.body.classList.toggle('has-search-query', Boolean(query.trim()));
      displayIntegratedAnalysis(null);
      if (query.trim()) runQuery(query); else showLandingState();
      updateURL({ push: true });
    },
    onInput: rawQuery => {
      clearSearchDebounce();
      displayIntegratedAnalysis(null);
      updateURL();
      document.body.classList.toggle('has-search-query', Boolean(rawQuery.trim()));
      if (rawQuery.length < 2) { showLandingState(); return; }
      searchDebounce = setTimeout(() => { runQuery(rawQuery); updateURL(); }, 300);
    },
    getContext: () => ({ appData: rawData ? appData : null, confSet: filters.confSet }),
    onSelect: (item, comparePrefix) => {
      clearSearchDebounce();
      mainSearch.value = `${comparePrefix}${item.label}`;

      if (comparePrefix) {
        document.body.classList.add('has-search-query');
        runQuery(mainSearch.value, { includeDblp: false });
        updateURL({ push: true });
        return;
      }

      hideDiscoveryCards();
      const query = (item.value || item.label).toLowerCase();
      searchProfessors(query);
      searchSchools(query);
      searchAreaPeople(query);
      document.getElementById('dblp-results')!.innerHTML = '';
      displayIntegratedAnalysis(item.target || null);
      updateURL({ push: true });
    }
  });

  window.addEventListener('popstate', () => {
    if (!rawData) return;
    clearSearchDebounce();
    applyingHistory = true;
    try {
      applyQueryFromLocation();
      updateURL();
    } finally {
      applyingHistory = false;
    }
  });

  document.querySelector('main')?.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const searchAction = target.closest<HTMLElement>('[data-action="search-query"]');
    if (searchAction?.dataset.query) setSearchQuery(searchAction.dataset.query);
    const professorAction = target.closest<HTMLElement>('[data-action="professor-at-school"]');
    if (professorAction?.dataset.professorName && professorAction.dataset.affiliation) {
      searchProfessorByAffiliation(professorAction.dataset.professorName, professorAction.dataset.affiliation);
    }
    const cardAction = target.closest<HTMLElement>('[data-action="open-target"]');
    if (cardAction) {
      toggleCard(cardAction.closest('.card'));
      const { targetType, targetName } = cardAction.dataset;
      if ((targetType === 'school' || targetType === 'researcher') && targetName) {
        showIntegratedAnalysis(targetType, targetName);
      }
    }
    const toggleAction = target.closest<HTMLElement>('[data-action="toggle-card"]');
    if (toggleAction) toggleCard(toggleAction.closest('.card'));
    const papersAction = target.closest<HTMLElement>('[data-action="toggle-papers"]');
    if (papersAction) {
      const list = papersAction.nextElementSibling;
      list?.classList.toggle('visible');
      papersAction.textContent = list?.classList.contains('visible') ? '▼ Hide Papers' : '▶ Show Papers';
    }
  });
}

function discoveryExampleItems() {
  const examples: SearchExample[] = [];
  const prior = getPriorAppData();
  const insights = calculateDiscoveryInsights(appData, prior);
  const subfields = calculateSubfieldDiscoveries(appData, prior);
  const short = (name: string) => getInstitutionShortName(name);
  const discoveryHref = (cardId: string) => {
    const params = filters.toParams();
    params.set('view', 'discoveries');
    return `index.html?${params.toString()}#${cardId}`;
  };
  const add = (label: string, cardId: string, title: string) => examples.push({ label, href: discoveryHref(cardId), title });

  sample(insights.rankClimbers, 1).forEach(item => {
    add(`${short(item.name)} rose ${item.metrics.rankDelta} spots`, 'discovery-biggest-rank-gains', 'View this rank-gain discovery');
  });
  sample(insights.momentum, 1).forEach(item => {
    add(`${short(item.name)} grew ${item.metrics.growth.toFixed(0)}%`, 'discovery-fastest-growing-output', 'View this growth discovery');
  });
  sample(insights.areaBreakouts, 1).forEach(item => {
    const area = areaLabels[item.area] || item.area;
    add(`${area} is rising at ${short(item.name)}`, 'discovery-fastest-growing-research-areas', 'View this research-area discovery');
  });
  sample(subfields.growth, 1).forEach(item => {
    const area = areaLabels[item.area] || item.area;
    add(`${area} grew ${item.growth.toFixed(0)}%`, 'discovery-fastest-growing-subfields', 'View this subfield discovery');
  });
  return examples;
}

function findAreaQuery(query: string) {
  const normalized = query.trim().toLowerCase();
  const compact = normalized.replace(/[^a-z0-9]/g, '');
  return Object.entries(areaLabels).find(([key, label]) => {
    const labelCompact = label.toLowerCase().replace(/[^a-z0-9]/g, '');
    const words = normalized.split(/[^a-z0-9]+/).filter(word => word.length >= 4);
    return compact === key || labelCompact.includes(compact) || compact.includes(labelCompact)
      || words.some(word => label.toLowerCase().includes(word));
  })?.[0] || null;
}

function deadlineExampleItems(query: string) {
  if (!query.trim() || conferenceSchedule.length === 0) return [];
  const areaQuery = findAreaQuery(query);
  const scheduleQuery = areaQuery || query;
  const groups = filterSchedule(conferenceSchedule, {
    startYear: new Date().getFullYear(),
    endYear: new Date().getFullYear() + 1,
    confSet: filters.confSet,
    query: scheduleQuery,
    upcomingOnly: true
  });
  const deadlines = groups.map(group => {
    const deadline = group
      .map(conference => ({ conference, instant: submissionDeadline(conference) }))
      .filter((item): item is { conference: ConferenceRecord, instant: number } => item.instant !== null && item.instant >= Date.now())
      .sort((a, b) => a.instant - b.instant)[0];
    return deadline ? { group, deadline } : null;
  }).filter((item): item is NonNullable<typeof item> => Boolean(item));

  return sample(deadlines, 2).map(({ group, deadline }) => {
    const name = group[0]!.name;
    const label = `${name} deadline ${formatCalendarDate(deadline.conference.deadline)}`;
    const targetQuery = areaQuery ? (areaLabels[areaQuery] || areaQuery) : name;
    return {
      label,
      href: `csconfs.html?q=${encodeURIComponent(targetQuery)}`,
      title: `View ${name} deadlines in CS Confs`
    };
  });
}

function renderSearchExamples() {
  const fixedContainer = document.getElementById('search-example-fixed');
  const container = document.getElementById('search-example-items');
  if (!container || !fixedContainer || !rawData || !appData) return;

  // One randomized example of each kind of query the search box accepts, so
  // the row demonstrates the whole vocabulary and stays fresh on every reload.
  const schools = Object.values(appData.schools).filter(school => school.name);
  const asSchool = (school: FilteredSchool) => ({ label: getInstitutionShortName(school.name), query: school.name });
  const rankedProfessors = Object.values(appData.professors)
    .filter(professor => professor.totalAdjusted > 0);
  const asProfessor = (professor: FilteredProfessor) => ({ label: cleanName(professor.name), query: professor.name });

  const pair = (items: SearchExample[]): SearchExample[] => {
    const [a, b] = sample(items, 2);
    return a && b ? [{ label: `${a.label} vs ${b.label}`, query: `${a.query} vs ${b.query}` }] : [];
  };
  // Prefer schools with a short name so a comparison chip stays on one line.
  const abbreviated = schools.map(asSchool).filter(entry => entry.label !== entry.query);

  const familiarConferences = ['pldi', 'nips', 'icml', 'cvpr', 'sigcomm', 'sosp', 'chi', 'sigmod', 'fse', 'icse']
    .filter(area => publicationMatchesConferenceSet({ area }, filters.confSet))
    .map(area => { const label = getConferenceLabel(area); return { label, query: label }; });
  const areaItems = Object.values(areaLabels).map(label => ({ label, query: label }));

  const examples: SearchExample[] = [
    ...sample(areaItems, 1),
    ...sample(schools, 1).map(asSchool),
    ...sample(rankedProfessors, 1).map(asProfessor),
    ...sample(familiarConferences, 1),
    ...pair(areaItems),
    ...pair(abbreviated.length >= 2 ? abbreviated : schools.map(asSchool)),
    ...pair(rankedProfessors.map(asProfessor)),
    ...pair(familiarConferences)
  ];

  const query = document.querySelector<HTMLInputElement>('#main-search')?.value.trim() || '';
  const contextualItems: SearchExample[] = [
    ...sample(discoveryExampleItems(), 2),
    ...(query.length >= 2 ? deadlineExampleItems(query) : [])
  ];

  fixedContainer.innerHTML = '<span class="examples-label">Try:</span>';
  renderExampleChips(container, [...contextualItems, ...examples].filter((item, index, all) => {
    const key = item.href || item.query;
    return all.findIndex(other => (other.href || other.query) === key) === index;
  }));
}

function resolveAnalysisTarget(query: string): AnalysisTarget | null {
  const normalized = query.trim().toLowerCase();
  if (!normalized || !appData) return null;

  const canonicalSchool = schoolAliases[normalized] || normalized;
  const school = Object.values(appData.schools).find(candidate =>
    candidate.name.toLowerCase() === canonicalSchool.toLowerCase()
  );
  if (school) return { type: 'school', name: school.name };

  const exactResearchers = Object.values(appData.professors).filter(professor =>
    professor.name.toLowerCase() === normalized
      || cleanName(professor.name).toLowerCase() === normalized
      || (professor.aliases || []).some(alias => alias.toLowerCase() === normalized || cleanName(alias).toLowerCase() === normalized)
  );
  return exactResearchers.length === 1
    ? { type: 'researcher', name: exactResearchers[0]!.name }
    : null;
}

function displayIntegratedAnalysis(target: AnalysisTarget | null) {
  if (target) ensureAnalysisInit();
  selectedAnalysisTarget = target ? { type: target.type, name: target.name } : null;
  document.body.classList.toggle('has-analysis-target', Boolean(target));
  if (analysisInitialized) setAnalysisTarget(selectedAnalysisTarget);
}

function updateIntegratedAnalysis(query: string) {
  displayIntegratedAnalysis(resolveAnalysisTarget(query));
}







// Runs a query through either the comparison view or the regular search
// sections. Returns true when the query was handled as a comparison.
function runQuery(query: string, { includeDblp = true }: { includeDblp?: boolean } = {}) {
  hideDiscoveryCards();
  // Fresh suggestions for each search rather than the set drawn at page load.
  renderSearchExamples();
  const { filters: keywordFilters, rest } = parseKeywordQuery(query, MAIN_KEYWORD_SPECS);
  const scope = keywordFilters.school ? 'school' : keywordFilters.prof ? 'prof' : keywordFilters.area ? 'area' : null;
  const values = scope ? keywordFilters[scope]! : [];
  const singleValue = values.length === 1 && !values[0]!.includes(',') ? values[0]! : '';
  const effective = scope ? (rest || singleValue) : rest;
  const comparison = resolveComparison(effective);
  if (comparison) {
    clearSearchFilterHint();
    clearSearchSections();
    displayIntegratedAnalysis(null);
    renderComparison(comparison);
    return true;
  }

  hideComparison();
  document.body.classList.remove('showing-rankings');
  const normalized = effective.toLowerCase();
  if (!scope || scope === 'school' || Object.keys(keywordFilters).length > 1 || scope === 'area') searchSchools(Object.keys(keywordFilters).length > 1 ? rest : normalized);
  else { document.getElementById('school-results')!.innerHTML = ''; document.getElementById('conference-results')!.innerHTML = ''; }
  if (!scope || scope === 'prof' || Object.keys(keywordFilters).length > 1) searchProfessors(scope === 'prof' ? (rest || singleValue) : rest);
  else document.getElementById('prof-results')!.innerHTML = '';
  if (!scope || (scope === 'area' && singleValue)) searchAreaPeople(normalized);
  else if (scope === 'area') { document.getElementById('area-people-results')!.innerHTML = ''; searchProfessors(rest); }
  else document.getElementById('area-people-results')!.innerHTML = '';
  if (includeDblp && !scope) searchDBLPAuthors(normalized);
  else document.getElementById('dblp-results')!.innerHTML = '';
  updateIntegratedAnalysis(Object.keys(keywordFilters).length > 1 ? '' : normalized);
  updateSearchFilterHint(normalized, Boolean(Object.keys(keywordFilters).length));
  return false;
}

function countDirectSearchMatches(data: FilteredData, query: string) {
  const effectiveQuery = (schoolAliases[query] || query).toLowerCase();
  const schoolTokens = effectiveQuery.split(/\s+/).filter(Boolean);
  const rawTokens = query.split(/\s+/).filter(Boolean);
  const schools = Object.values(data.schools).filter(s => {
    if (!s.name) return false;
    const name = s.name.toLowerCase();
    return schoolTokens.every(token => name.includes(token)) || rawTokens.every(token => name.includes(token));
  }).length;
  const professors = Object.values(data.professors).filter(p => {
    const names = [p.name, ...(p.aliases || [])].join(' ').toLowerCase();
    return rawTokens.every(token => names.includes(token));
  }).length;
  return schools + professors;
}

/** When hidden Dataset settings (e.g. default USA region or 10-year window) hide every match, offer a 1-click rescue. */
function updateSearchFilterHint(query: string, hasKeywords: boolean) {
  clearSearchFilterHint();
  const hint = document.getElementById('search-filter-hint');
  if (!hint || !rawData || !query || hasKeywords) return;
  if (findMatchingConference(query) || findMatchingArea(schoolAliases[query] || query) || countDirectSearchMatches(appData, query) > 0) return;

  const regionSelect = document.getElementById('region-select') as HTMLSelectElement | null;
  const startSelect = document.getElementById('start-year') as HTMLSelectElement | null;
  const regionLabel = regionSelect?.selectedOptions[0]?.textContent || filters.region.toUpperCase();
  const showRescue = (message: string, buttonLabel: string, onClick: () => void) => {
    hint.textContent = message;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'filter-rescue-btn';
    button.textContent = buttonLabel;
    button.addEventListener('click', onClick);
    hint.append(' ', button);
    hint.hidden = false;
  };

  if (filters.region !== 'world') {
    const worldCount = countDirectSearchMatches(
      filterByYears(rawData, filters.startYear, filters.endYear, 'world', filters.historyMap, filters.aliasMap, filters.confSet, filters.corePubsMap),
      query
    );
    if (worldCount > 0) {
      showRescue(
        `No matches in ${regionLabel} — found ${worldCount} ${worldCount === 1 ? 'match' : 'matches'} worldwide.`,
        'Switch to World',
        () => {
          if (!regionSelect) return;
          regionSelect.value = 'world';
          regionSelect.dispatchEvent(new Event('change'));
        }
      );
      return;
    }
  }

  const earliestYear = Number(startSelect?.options[0]?.value || 1970);
  if (filters.startYear > earliestYear) {
    const allYearsCount = countDirectSearchMatches(
      filterByYears(rawData, earliestYear, filters.endYear, filters.region, filters.historyMap, filters.aliasMap, filters.confSet, filters.corePubsMap),
      query
    );
    if (allYearsCount > 0) {
      showRescue(
        `No matches in ${filters.startYear}–${filters.endYear} — found ${allYearsCount} across ${earliestYear}–${filters.endYear}.`,
        `Search all years (${earliestYear}–${filters.endYear})`,
        () => {
          if (!startSelect) return;
          startSelect.value = String(earliestYear);
          startSelect.dispatchEvent(new Event('change'));
        }
      );
      return;
    }
    if (filters.region !== 'world') {
      const allWorldCount = countDirectSearchMatches(
        filterByYears(rawData, earliestYear, filters.endYear, 'world', filters.historyMap, filters.aliasMap, filters.confSet, filters.corePubsMap),
        query
      );
      if (allWorldCount > 0) {
        showRescue(
          `No matches in ${regionLabel} (${filters.startYear}–${filters.endYear}) — found ${allWorldCount} worldwide across ${earliestYear}–${filters.endYear}.`,
          'Switch to World & all years',
          () => {
            if (regionSelect) regionSelect.value = 'world';
            if (startSelect) startSelect.value = String(earliestYear);
            (regionSelect || startSelect)?.dispatchEvent(new Event('change'));
          }
        );
      }
    }
  }
}

function showIntegratedAnalysis(type: AnalysisTarget['type'], name: string) {
  hideDiscoveryCards();
  const input = document.querySelector<HTMLInputElement>('#main-search')!;
  input.value = type === 'researcher' ? cleanName(name) : name;
  document.body.classList.add('has-search-query');
  hideComparison();
  const query = name.toLowerCase();
  searchProfessors(query);
  searchSchools(query);
  searchAreaPeople(query);
  document.getElementById('dblp-results')!.innerHTML = '';
  displayIntegratedAnalysis({ type, name });
  updateURL({ push: true });
}


function setSearchQuery(query: string) {
  const input = document.querySelector<HTMLInputElement>('#main-search')!;
  input.value = query;
  clearSearchDebounce();
  document.body.classList.toggle('has-search-query', Boolean(query.trim()));
  displayIntegratedAnalysis(null);
  if (query.trim()) runQuery(query); else showLandingState();
  updateURL({ push: true });
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
init();

// Search autocomplete: suggestion sources and grouping for the main search box.
type Context = { appData: FilteredData | null; confSet: string };
function searchSources({ appData, confSet }: Context): Record<string, SuggestionItem[]> {
  if (!appData) return { school: [], prof: [], area: [], conferences: [] };
  const aliases = new Map<string, string[]>();
  Object.entries(schoolAliases).forEach(([alias, school]) => aliases.set(school, [...(aliases.get(school) || []), alias]));
  return {
    school: Object.values(appData.schools).map(school => ({
      kind: 'school', label: school.name, value: school.name, flag: countryFlagEmoji(school.country),
      detail: Number.isFinite(school.rank) ? `University · #${school.rank}` : 'University',
      searchTerms: (aliases.get(school.name) || []).join(' '), target: { type: 'school', name: school.name }
    })),
    prof: Object.values(appData.professors).map(professor => ({
      kind: 'researcher', label: cleanName(professor.name), value: professor.name,
      detail: professor.affiliation || 'Professor', searchTerms: (professor.aliases || []).join(' '),
      target: { type: 'researcher', name: professor.name }
    })),
    area: Object.entries(areaLabels).map(([key, label]) => ({ kind: 'area', label, value: label, detail: 'Research area', searchTerms: key })),
    conferences: Object.keys(getConferenceAreaMap(confSet)).filter(key => publicationMatchesConferenceSet({ area: key }, confSet))
      .map(key => ({ kind: 'conference', label: getConferenceLabel(key), value: key, detail: 'Conference' }))
  };
}

function createSearchSuggestionBox(options: Omit<Parameters<typeof createSearchControls>[0], 'getGroups' | 'getKeywordSources'> & {
  getContext: () => Context;
}) {
  return createSearchControls({
    ...options,
    emptyText: 'No matching university, professor, area, or conference',
    getKeywordSources: () => {
      const sources = searchSources(options.getContext());
      return { ...sources, area: [...sources.area!, ...sources.conferences!] };
    },
    getGroups: (query, { comparing }) => {
      const sources = searchSources(options.getContext());
      const groups: SuggestionGroups = [
        ['Universities', rankSuggestions(sources.school!, query, 12)],
        ['Professors', rankSuggestions(sources.prof!, query, 25)]
      ];
      if (comparing) return groups;
      return [...groups, ['Research areas', rankSuggestions(sources.area!, query, 8)], ['Conferences', rankSuggestions(sources.conferences!, query, 8)]];
    }
  });
}
