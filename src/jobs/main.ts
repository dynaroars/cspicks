/**
 * Academic Jobs page controller: search, filters, US state map, position/school views.
 */
import { CONTINENT_LABELS, DEPARTMENT_LABELS, effectiveJobStatus, hasJobSearchTerms, isActive, JOB_AUDIENCE_LABELS, JOBS_KEYWORD_SPECS, JOB_SORTS, LEVEL_LABELS, jobAudienceCounts, jobCalendarEvents, STATE_TILE_ROWS, TRACK_LABELS, US_STATES, VISA_FILTER_LABELS, continentCounts, filterJobs, groupBySchool, jobsSuggestions, loadJobsData, resolveState, stateCounts } from './jobs-data.js';
import { filterLabs, loadLabsData, renderLabs } from './labs.js';
import type { Lab } from './labs.js';
import { exportFileName, jobsToMarkdown, renderJobCard, renderSchoolCard, renderStateMap } from './jobs-render.js';
import { downloadMarkdown, scrollToHashCard, wireFavoritesActions } from '../opportunity-card.js';
import { rankSuggestions } from '../suggestion-box.js';
import { initTooltipPositioning } from '../tooltip-position.js';
import { SITE_NAME, updatePageMeta } from '../seo.js';
import { areaLabels } from '../shared.js';
import { createFavoritesStore, onFavoriteChange, onlyFavorites, prioritizeFavorites, wantsFavoritesOnly, wireFavoriteToggles } from '../favorites.js';
import { keywordValue, parseKeywordQuery, restoreKeywordQuery, setQueryKeyword } from '../search-keywords.js';
import type { JobFilters, JobSort, StatusFilter } from './jobs-data.js';
import type { Job } from '../types.js';
import { downloadCalendar } from '../calendar.js';
import { createProgressStore, filterByProgress, PROGRESS_SEARCH_CHOICES, wireProgressPickers } from '../progress.js';
import { createSearchControls, focusSearchOnLoad, renderSearchExamples, sample, searchChoices, updateSearchUrl } from '../search-controls.js';

const params = new URLSearchParams(window.location.search);
const input = document.querySelector<HTMLInputElement>('#jobs-search')!;
const results = document.getElementById('jobs-results')!;
const statusText = document.getElementById('jobs-status')!;
const countElement = document.getElementById('jobs-count')!;
const mapElement = document.getElementById('jobs-map')!;
const favorites = createFavoritesStore('cspicks:jobs-favorites');
const progress = createProgressStore('cspicks:jobs-progress');
const select = (id: string) => document.getElementById(id) as HTMLSelectElement;
const mapClear = document.querySelector<HTMLButtonElement>('#clear-map-states')!;
const labsDetails = document.querySelector<HTMLDetailsElement>('#labs-details')!;
const labsList = document.getElementById('labs-list')!;
const labsCount = document.getElementById('labs-count')!;

let allJobs: Job[] = [];
let allLabs: Lab[] = [];
let suggestions: ReturnType<typeof createSearchControls>;
// The continent and audience options are built from the data, so URL values wait here until they exist.
let continent = 'world';
let audience = 'all';


function state() {
  return {
    query: input.value.trim(),
    sortBy: select('sort-select').value as JobSort,
    view: select('view-select').value,
    continent,
    audience
  };
}

function updateUrl(current: ReturnType<typeof state>) {
  const next = new URLSearchParams();
  const defaults = { sortBy: 'deadline', view: 'position', continent: 'world', audience: 'all' };
  const names: Record<string, string> = { sortBy: 'sort' };
  if (current.query) next.set('q', current.query);
  (Object.keys(defaults) as Array<keyof typeof defaults>).forEach(key => {
    if (current[key] !== defaults[key]) next.set(names[key] || key, current[key]);
  });
  updateSearchUrl(next, current.query);
  updatePageMeta({
    title: current.query ? `${current.query} - Jobs - ${SITE_NAME}` : `${SITE_NAME} - Jobs`,
    description: current.query
      ? `Academic computer science positions matching “${current.query}” worldwide.`
      : 'Open computer science faculty, teaching, research, and postdoc positions worldwide, plus industry and national-lab research jobs and PhD internships, by school, lab, area, country, and continent.'
  });
}

function render() {
  if (!allJobs.length && !statusText.dataset.loaded) return;
  const current = state();
  const now = Date.now();
  const searching = hasJobSearchTerms(current.query);
  const status = effectiveJobStatus(current.query);
  const filters: JobFilters = { ...current, status, now };
  const favoritesOnly = wantsFavoritesOnly(current.query);
  // Starred postings lead the list; "favorites only" hides the rest.
  const byFavorites = (list: Job[]) => filterByProgress(favoritesOnly ? onlyFavorites(list, job => job.id, favorites) : prioritizeFavorites(list, job => job.id, favorites), current.query, JOBS_KEYWORD_SPECS, job => job.id, progress);
  const matched = filterJobs(allJobs, filters);
  const activeJobs = byFavorites(matched.filter(job => isActive(job, now)));
  const closedJobs = byFavorites(matched.filter(job => !isActive(job, now)));
  const shown = current.view === 'school' ? byFavorites(matched) : [...activeJobs, ...closedJobs];
  renderContinentOptions(byFavorites(filterJobs(allJobs, { ...filters, continent: 'world' })));
  renderAudienceOptions(byFavorites(filterJobs(allJobs, { ...filters, audience: 'all' })));
  // The map ignores its own state filter so every state keeps a count.
  const counts = stateCounts(byFavorites(filterJobs(allJobs, filters, true)));
  const locations = parseKeywordQuery(current.query, JOBS_KEYWORD_SPECS).filters.loc || [];
  const selectedStates = locations.flatMap(value => value.split(',')).map(value => resolveState(value.trim())).filter((value): value is string => Boolean(value));
  mapElement.innerHTML = renderStateMap(STATE_TILE_ROWS, counts, selectedStates);
  mapClear.hidden = !selectedStates.length;
  mapClear.textContent = `Clear ${selectedStates.length === 1 ? US_STATES[selectedStates[0]!] : `${selectedStates.length} states`}`;

  if (!shown.length) {
    const worldCount = current.continent !== 'world'
      ? byFavorites(filterJobs(allJobs, { ...filters, continent: 'world' })).length
      : 0;
    const closedCount = !worldCount && status === 'active'
      ? byFavorites(filterJobs(allJobs, { ...filters, status: 'all' })).length
      : 0;
    const rescueActions = [
      worldCount ? `<button type="button" class="btn-secondary" id="search-jobs-worldwide">Search Worldwide (${worldCount} matching)</button>` : '',
      closedCount ? `<button type="button" class="btn-secondary" id="include-closed-jobs">Show ${closedCount} closed posting${closedCount === 1 ? '' : 's'}</button>` : '',
      allJobs.length ? '<button type="button" class="btn-secondary" id="reset-jobs-filters">Reset all filters</button>' : ''
    ].filter(Boolean).join(' ');
    results.innerHTML = `<div class="empty-state jobs-empty">
      <h3>${favoritesOnly ? 'No starred positions match' : allJobs.length ? 'No matching positions' : 'No postings yet'}</h3>
      <p>${favoritesOnly ? 'Star a posting with the ☆ button to keep it here, or clear “favorites: only” from search.' : allJobs.length
        ? worldCount
          ? `None in ${CONTINENT_LABELS[current.continent]?.replace(/^[^\p{L}]+/u, '') || current.continent}, but ${worldCount} match worldwide.`
          : closedCount
            ? `No active openings match, but ${closedCount} closed posting${closedCount === 1 ? '' : 's'} match.`
            : 'Try broadening your search, searching “status: all”, or clearing some filters.'
        : 'Postings are added as department hiring pages are crawled and as people submit them.'}
        You can also <a href="submit.html?type=job" rel="nofollow">submit a posting</a>.</p>
      ${rescueActions ? `<div class="empty-state-actions">${rescueActions}</div>` : ''}
    </div>`;
  } else if (current.view === 'school') {
    results.innerHTML = groupBySchool(shown).map(group => renderSchoolCard(group, favorites.isFavorite, now, progress.get)).join('');
  } else if (activeJobs.length && closedJobs.length) {
    results.innerHTML = `${activeJobs.map(job => renderJobCard(job, favorites.isFavorite, now, true, progress.get)).join('')}<h3 class="jobs-section-heading">Closed postings (${closedJobs.length})</h3>${closedJobs.map(job => renderJobCard(job, favorites.isFavorite, now, true, progress.get)).join('')}`;
  } else {
    results.innerHTML = shown.map(job => renderJobCard(job, favorites.isFavorite, now, true, progress.get)).join('');
  }

  const schools = new Set(shown.filter(job => !job.lab).map(job => job.school)).size;
  const labs = new Set(shown.filter(job => job.lab).map(job => job.lab)).size;
  const places = [schools ? `${schools} school${schools === 1 ? '' : 's'}` : '', labs ? `${labs} lab${labs === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  if (activeJobs.length && closedJobs.length) {
    statusText.textContent = `Showing ${shown.length} positions (${activeJobs.length} active, ${closedJobs.length} closed)${places ? ` at ${places}` : ''} of ${allJobs.length} listed`;
  } else {
    const label = status === 'active' ? 'active ' : status === 'closed' || closedJobs.length ? 'closed ' : '';
    statusText.textContent = `Showing ${shown.length} ${label}position${shown.length === 1 ? '' : 's'}${places ? ` at ${places}` : ''} of ${allJobs.length} listed`;
  }
  const toggle = jobStatusToggle(status, searching, activeJobs.length, closedJobs.length);
  if (toggle) statusText.append(' · ', toggle);
  countElement.textContent = `${shown.length} position${shown.length === 1 ? '' : 's'}`;
  renderLabsSection(current.query, current.audience, shown);
  updateUrl(current);
}

/** One-click toggle between active and closed/all postings, matching CS Confs' past toggle. */
function jobStatusToggle(status: StatusFilter, searching: boolean, activeCount: number, closedCount: number) {
  const makeButton = (label: string, values: string[]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'jobs-status-toggle';
    button.textContent = label;
    button.addEventListener('click', () => setFilter('status', values));
    return button;
  };
  if (searching) {
    if (status === 'all') return activeCount && closedCount ? makeButton('Active only', ['active']) : null;
    if (status === 'closed') return makeButton('Show active postings', ['active']);
    return makeButton('Include closed postings', []);
  }
  const showingClosed = status === 'closed' || status === 'all';
  return makeButton(showingClosed ? 'Show active postings' : 'Show closed postings', showingClosed ? [] : ['closed']);
}

/**
 * The lab directory follows the search box; it hides when the search is about postings only (track, level, …)
 * and opens itself when a search finds labs but no postings (e.g. "galois").
 */
function renderLabsSection(query: string, selectedAudience: string, shown: Job[]) {
  const labs = filterLabs(allLabs, query, selectedAudience);
  labsDetails.hidden = !labs.length;
  if (labs.length && !shown.length && query.trim()) labsDetails.open = true;
  const postings = new Map<string, number>();
  shown.forEach(job => { if (job.lab) postings.set(job.lab, (postings.get(job.lab) || 0) + 1); });
  labsCount.textContent = `(${labs.length}${labs.length === allLabs.length ? '' : ` of ${allLabs.length}`})`;
  labsList.innerHTML = renderLabs(labs, postings);
}

/** Only continents with matching postings are offered (plus the current choice, so it never vanishes). */
function renderContinentOptions(jobs: Job[]) {
  const counts = continentCounts(jobs);
  if (continent !== 'world' && !counts.some(([key]) => key === continent)) counts.push([continent, 0]);
  select('continent-select').innerHTML = [`<option value="world">🌐 World (${jobs.length})</option>`,
    ...counts.map(([key, count]) => `<option value="${key}">${CONTINENT_LABELS[key]} (${count})</option>`)].join('');
  select('continent-select').value = continent;
}

function renderAudienceOptions(jobs: Job[]) {
  const counts = jobAudienceCounts(jobs);
  select('audience-select').innerHTML = [
    `<option value="all">All audiences (${jobs.length})</option>`,
    ...counts.map(([key, count]) => `<option value="${key}">${JOB_AUDIENCE_LABELS[key]} (${count})</option>`)
  ].join('');
  select('audience-select').value = audience;
}

/** Four random keyword searches drawn from the active postings, so every chip finds something. */
function jobExamples() {
  const active = filterJobs(allJobs, { now: Date.now() });
  const pick = <T,>(values: T[]) => sample([...new Set(values)], 1);
  return sample([
    ...pick(active.map(job => `track: ${job.track}`)),
    ...pick(active.flatMap(job => job.areas).map(area => `area: ${keywordValue(areaLabels[area] || area)}`)),
    ...pick(active.filter(job => US_STATES[job.state]).map(job => `loc: ${keywordValue(US_STATES[job.state]!)}`)),
    ...pick(active.flatMap(job => job.level ? [`level: ${job.level}`] : [])),
    ...pick(active.map(job => job.school)),
    ...(filterJobs(active, { query: 'visa: possible', now: Date.now() }).length ? ['visa: possible'] : [])
  ], 4);
}

function setFilter(key: string, values: string[]) {
  input.value = setQueryKeyword(input.value, key, values, JOBS_KEYWORD_SPECS);
  render();
  suggestions.close();
}

function populateOptions() {
  const view = params.get('view');
  if (view === 'school') select('view-select').value = view;
  const requestedContinent = params.get('continent');
  if (requestedContinent && requestedContinent in CONTINENT_LABELS) continent = requestedContinent;
  const requestedAudience = params.get('audience');
  if (requestedAudience && requestedAudience in JOB_AUDIENCE_LABELS) audience = requestedAudience;
  const sort = params.get('sort');
  if (sort && (JOB_SORTS as string[]).includes(sort)) select('sort-select').value = sort;
  input.value = restoreKeywordQuery(params, { track: 'track', dept: 'dept', level: 'level', area: 'area', state: 'loc', visa: 'visa', status: 'status', favorites: 'favorites' });
}

function buildSuggestions() {
  const items = jobsSuggestions(allJobs);
  const keywordSources = {
    school: items.schools, area: Object.entries(areaLabels).map(([value, label]) => ({ value, label, detail: 'Research area' })),
    loc: items.states, country: items.countries, audience: searchChoices(JOB_AUDIENCE_LABELS), track: searchChoices(TRACK_LABELS), level: searchChoices(LEVEL_LABELS), dept: searchChoices(DEPARTMENT_LABELS), visa: searchChoices({ ...VISA_FILTER_LABELS, possible: 'Anything but no sponsorship' }),
    status: searchChoices({ active: 'Active postings', closed: 'Closed postings', all: 'All postings' }),
    favorites: searchChoices({ only: 'Starred postings only' }),
    deadline: searchChoices({ soon: 'Deadline in the next 30 days', week: 'Deadline in the next 7 days', rolling: 'Rolling review', none: 'No deadline listed' }),
    added: searchChoices({ week: 'Added in the last 7 days', month: 'Added in the last month' }),
    progress: searchChoices(PROGRESS_SEARCH_CHOICES)
  };
  return createSearchControls({
    input,
    listbox: document.getElementById('universal-suggestions')!,
    specs: JOBS_KEYWORD_SPECS, example: 'track: teaching loc: TX,VA level: assistant',
    examples: document.getElementById('jobs-examples'), onQuery: () => render(),
    getKeywordSources: () => keywordSources,
    emptyText: 'No matching school, area, state, or country',
    getGroups: query => [
      ['Schools', rankSuggestions(items.schools, query, 8)],
      ['Research areas', rankSuggestions(items.areas, query, 5)],
      ['States', rankSuggestions(items.states, query, 5)],
      ['Countries', rankSuggestions(items.countries.map(({ value: _code, ...rest }) => rest), query, 5)],
      ['Position types', rankSuggestions(items.tracks, query, 4)]
    ],
    onSelect: item => {
      input.value = item.value || item.label;
      render();
    }
  });
}

function setupEvents() {
  const resetFilters = () => {
    input.value = '';
    select('sort-select').value = 'deadline';
    select('view-select').value = 'position';
    continent = 'world';
    audience = 'all';
    render();
    input.focus();
  };
  ['sort-select', 'view-select']
    .forEach(id => select(id).addEventListener('change', render));
  select('continent-select').addEventListener('change', () => {
    continent = select('continent-select').value;
    render();
  });
  select('audience-select').addEventListener('change', () => {
    audience = select('audience-select').value;
    render();
  });

  // Map tiles add or remove a state, so several can be picked; chips on a card narrow to just that value.
  mapElement.addEventListener('click', event => {
    const tile = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-state]') : null;
    if (!tile) return;
    const locations = parseKeywordQuery(input.value, JOBS_KEYWORD_SPECS).filters.loc || [];
    const values = locations.flatMap(value => value.split(',')).map(value => resolveState(value.trim()) || value.trim());
    const code = tile.dataset.state!;
    setFilter('loc', values.includes(code) ? values.filter(value => value !== code) : [...values, code]);
  });

  mapClear.addEventListener('click', () => setFilter('loc', []));
  labsList.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    const school = target?.closest<HTMLElement>('[data-search-school]');
    if (school) {
      setFilter('school', [school.dataset.searchSchool!]);
      return window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    const area = target?.closest<HTMLElement>('[data-search-area]');
    if (area) setFilter('area', [area.dataset.searchArea!]);
  });
  wireProgressPickers(results, progress);

  results.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('#reset-jobs-filters')) return resetFilters();
    if (target.closest('#search-jobs-worldwide')) {
      continent = 'world';
      render();
      return;
    }
    if (target.closest('#include-closed-jobs')) return setFilter('status', ['all']);
    const calendar = target.closest<HTMLElement>('[data-calendar-job]');
    if (calendar) {
      const job = allJobs.find(item => item.id === calendar.dataset.calendarJob);
      if (job) downloadCalendar(`${job.id}.ics`, jobCalendarEvents(job), `${job.title} (${job.school})`);
      return;
    }
    const school = target.closest<HTMLElement>('[data-search-school]');
    if (school) {
      setFilter('school', [school.dataset.searchSchool!]);
      return window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    const area = target.closest<HTMLElement>('[data-search-area]');
    if (area) return setFilter('area', [area.dataset.searchArea!]);
    const locationButton = target.closest<HTMLElement>('[data-location]');
    if (locationButton) setFilter('loc', [locationButton.dataset.location!]);
  });

  renderSearchExamples(document.getElementById('jobs-examples')!, jobExamples());
}

async function init() {
  try {
    allJobs = await loadJobsData();
    statusText.dataset.loaded = 'true';
    populateOptions();
    suggestions = buildSuggestions();
    input.disabled = false;
    input.placeholder = 'Search jobs or use keywords: track: teaching loc: texas';
    const favoritesMenu = wireFavoritesActions({
      getItems: () => allJobs,
      getId: job => job.id,
      favorites,
      calendarEvents: job => jobCalendarEvents(job),
      calendarFileName: 'cspicks-starred-job-deadlines.ics',
      calendarTitle: 'CS Picks: starred job deadlines',
      exportNoun: 'positions',
      onExportMarkdown: starred => {
        const now = Date.now();
        const ordered = filterJobs(starred, { status: 'all', sortBy: state().sortBy, now });
        downloadMarkdown(exportFileName(now), jobsToMarkdown(ordered, { now, getProgress: progress.get }));
      }
    });
    wireFavoriteToggles(results, favorites);
    onFavoriteChange(results, () => { favoritesMenu.update(); render(); });
    favoritesMenu.update();
    initTooltipPositioning();
    setupEvents();
    render();
    focusSearchOnLoad(input);
    scrollToHashCard();
    loadLabsData().then(labs => { allLabs = labs; render(); })
      .catch(error => console.warn('Lab directory unavailable.', error));
  } catch (error) {
    console.error('Failed to load jobs data:', error);
    statusText.textContent = 'Jobs data could not be loaded. Please try again.';
    statusText.classList.add('load-error');
  }
}

init();
