import { createFilterBar } from '../filters.js';
import { rankSuggestions } from '../suggestion-box.js';
import { initTooltipPositioning } from '../tooltip-position.js';
import { SITE_NAME, updatePageMeta } from '../seo.js';
import { createFavoritesStore, onFavoriteChange, onlyFavorites, prioritizeFavorites, wantsFavoritesOnly, wireFavoriteToggles } from '../favorites.js';
import { keywordValue, restoreKeywordQuery, setQueryKeyword } from '../search-keywords.js';
import { createSearchControls, focusSearchOnLoad, renderSearchExamples as renderExampleChips, sample, searchChoices, updateSearchUrl } from '../search-controls.js';
import { parsePlace } from './place.js';
import { areaLabels, CSCONFS_KEYWORD_SPECS, DEADLINE_MODES, effectiveDeadlineMode, filterSchedule, hasSearchTerms, isUpcoming, scheduleSuggestions } from './schedule-data.js';
import { LOCATION_REGIONS } from './place.js';
import { renderScheduleCard } from './schedule-render.js';
import type { DeadlineMode } from './schedule-data.js';
import type { FilterController } from '../filters.js';

import type { ConferenceRecord } from '../types.js';

const params = new URLSearchParams(location.search);
const currentYear = new Date().getFullYear();
const input = document.querySelector<HTMLInputElement>('#csconfs-search')!;
const results = document.getElementById('csconfs-results')!;
const status = document.getElementById('csconfs-status')!;
const favorites = createFavoritesStore('cspicks:csconfs-favorites');
let conferences: ConferenceRecord[] = [];
let filters: FilterController;
let earliestYear = currentYear;
let latestYear = currentYear + 1;
let customYears = params.has('start') || params.has('end');

const deadlineMode = () => effectiveDeadlineMode(input.value);

function updateUrl(searchingAllYears = false) {
  const next = filters.toParams();
  const query = input.value.trim();
  if (query) next.set('q', query);
  updateSearchUrl(next, query);
  updatePageMeta({
    title: query ? `${query} - CS Conference Schedule - ${SITE_NAME}` : `${SITE_NAME} - CS Conference Schedule`,
    description: query
      ? searchingAllYears
        ? `Conference dates and submission deadlines matching “${query}”.`
        : `Conference dates and submission deadlines matching “${query}” for ${filters.startYear}–${filters.endYear}.`
      : `Search computer science conference dates and submission deadlines for ${filters.startYear}–${filters.endYear}.`
  });
}

function render() {
  if (!conferences.length) return;
  const now = Date.now();
  const mode = deadlineMode();
  const searching = hasSearchTerms(input.value);
  const searchingAllYears = searching && !customYears;
  const favoritesOnly = wantsFavoritesOnly(input.value);
  const matched = filterSchedule(conferences, {
    startYear: searchingAllYears ? earliestYear : filters.startYear,
    endYear: searchingAllYears ? latestYear : filters.endYear,
    confSet: filters.confSet,
    query: input.value,
    deadline: mode,
    now
  });
  const favoriteIdOf = (group: typeof matched[number]) => `${group[0].name} ${group[0].year}`;
  const orderFavorites = (list: typeof matched) => favoritesOnly
    ? onlyFavorites(list, favoriteIdOf, favorites)
    : prioritizeFavorites(list, favoriteIdOf, favorites);
  const upcomingGroups = orderFavorites(matched.filter(group => isUpcoming(group, now)));
  const pastGroups = orderFavorites(matched.filter(group => !isUpcoming(group, now)));
  const total = upcomingGroups.length + pastGroups.length;
  const renderCard = (group: typeof matched[number]) => renderScheduleCard(group, now, favorites.isFavorite);
  results.innerHTML = upcomingGroups.length && pastGroups.length
    ? `${upcomingGroups.map(renderCard).join('')}<h3 class="csconfs-section-heading">Past conferences (${pastGroups.length})</h3>${pastGroups.map(renderCard).join('')}`
    : [...upcomingGroups, ...pastGroups].map(renderCard).join('');

  if (!total) {
    status.textContent = favoritesOnly
      ? 'No starred conferences match. Star a conference with the ☆ button, or clear “favorites: only” from search.'
      : searchingAllYears
        ? 'No conferences match this venue set and search terms.'
        : 'No conferences match these years, venue set, and search terms.';
  } else if (upcomingGroups.length && pastGroups.length) {
    status.textContent = `${total} matching conferences (${upcomingGroups.length} upcoming, ${pastGroups.length} past)`;
  } else {
    const suffix = mode === 'open' ? ' open-deadline'
      : mode === 'passed' ? ' past-deadline, still ahead'
      : pastGroups.length ? ' past' : ' upcoming';
    status.textContent = `${total} matching${suffix} conference${total === 1 ? '' : 's'}`;
  }
  if (mode === 'past' && !searchingAllYears && filters.startYear >= currentYear) {
    status.append(' (widen Conference years for earlier editions)');
  }
  const toggle = pastToggle(mode, searching, upcomingGroups.length, pastGroups.length);
  if (toggle) status.append(' · ', toggle);
  document.getElementById('csconfs-count')!.textContent = searchingAllYears
    ? `${total} conferences across all years · Limit to`
    : `${total} conferences during`;
  updateUrl(searchingAllYears);
}

/** One-click toggle between upcoming and past/all views, adapting cleanly when a search already includes past editions. */
function pastToggle(mode: DeadlineMode, searching: boolean, upcomingCount: number, pastCount: number) {
  if (searching) {
    if (mode === 'all') {
      if (!upcomingCount || !pastCount) return null;
      return deadlineButton('Upcoming only', ['upcoming']);
    }
    if (mode === 'past') return deadlineButton('Show upcoming conferences', ['upcoming']);
    return deadlineButton('Include past conferences', []);
  }
  const showingPast = mode === 'past' || mode === 'all';
  return deadlineButton(showingPast ? 'Show upcoming conferences' : 'Show past conferences', showingPast ? [] : ['past']);
}

function deadlineButton(label: string, values: string[]) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'csconfs-past-toggle';
  button.textContent = label;
  button.addEventListener('click', () => {
    input.value = setQueryKeyword(input.value, 'deadline', values, CSCONFS_KEYWORD_SPECS);
    render();
    renderExamples();
  });
  return button;
}

function buildSuggestions() {
  return createSearchControls({
    input,
    listbox: document.getElementById('universal-suggestions')!,
    specs: CSCONFS_KEYWORD_SPECS, example: 'area: security loc: europe',
    examples: document.getElementById('csconfs-examples'), onQuery: () => render(),
    getKeywordSources: () => {
      const places = conferences.map(conf => parsePlace(conf.place)).filter(place => place != null);
      return {
        area: searchChoices(areaLabels),
        loc: searchChoices([...new Set([...LOCATION_REGIONS, 'united states', ...places.flatMap(place => place.display.split(/,\s*/))])]),
        deadline: searchChoices(DEADLINE_MODES), verified: searchChoices(['yes', 'no']), favorites: searchChoices(['only'])
      };
    },
    emptyText: 'No matching conference or research area',
    getGroups: query => {
      const confItems = scheduleSuggestions(
        conferences,
        customYears ? filters.startYear : earliestYear,
        customYears ? filters.endYear : latestYear,
        filters.confSet
      );
      const areaItems = scheduleSuggestions(conferences, filters.startYear, filters.endYear, filters.confSet);
      return [
        ['Conferences', rankSuggestions(confItems.conferences, query, 10)],
        ['Research areas', rankSuggestions(areaItems.areas, query, 8)]
      ];
    },
    onSelect: item => {
      input.value = item.value || item.label;
      render();
    }
  });
}

function renderExamples() {
  if (!conferences.length || !filters) return;
  const eligibleGroups = filterSchedule(conferences, {
    startYear: filters.startYear,
    endYear: filters.endYear,
    confSet: filters.confSet,
    query: '',
    deadline: deadlineMode(),
  });
  const items = scheduleSuggestions(eligibleGroups.flat(), filters.startYear, filters.endYear, filters.confSet);
  // Show both query types, shuffled together just like Search's fresh sample.
  const examples = sample([
    ...sample(items.conferences, 2),
    ...sample(items.areas, 2)
  ], 4);
  renderExampleChips(document.getElementById('csconfs-examples')!, examples.map(item => item.detail.startsWith('Research area') ? `area: ${keywordValue(item.label)}` : item.label));
}

async function init() {
  try {
    const response = await fetch(new URL('../../csconfs/data/conferences.json', import.meta.url));
    if (!response.ok) throw new Error(`Conference data request failed (${response.status})`);
    conferences = await response.json();

    earliestYear = conferences.reduce((min, conf) => Math.min(min, conf.year), currentYear);
    latestYear = conferences.reduce((max, conf) => Math.max(max, conf.year), currentYear + 1);
    filters = createFilterBar('#filter-bar', {
      label: 'Conference schedule filters',
      fields: ['years', 'confSet'],
      years: { min: earliestYear, max: latestYear },
      defaults: { startYear: currentYear, endYear: currentYear + 1, confSet: 'all-union' },
      persist: { years: false, confSet: false },
      prefix: 'Conference years',
      prefixId: 'csconfs-count',
      className: 'csconfs-filters',
      params,
      onChange: () => {
        render();
        renderExamples();
      }
    });
    for (const id of ['#start-year', '#end-year']) {
      filters.element.querySelector(id)?.addEventListener('change', () => { customYears = true; }, { capture: true });
    }
    input.value = restoreKeywordQuery(params, { loc: 'loc', deadline: 'deadline', favorites: 'favorites' });
    if (params.get('upcoming') === 'false' && !params.has('deadline')) input.value += ' deadline: all';
    wireFavoriteToggles(results, favorites);
    onFavoriteChange(results, render);
    initTooltipPositioning();

    buildSuggestions();
    input.disabled = false;
    input.placeholder = 'Search conferences or research areas (e.g., PLDI or Security)';
    renderExamples();
    render();
    focusSearchOnLoad(input);


  } catch (error) {
    console.error('Failed to load conference schedules:', error);
    status.textContent = 'Conference schedule data could not be loaded. Please try again.';
    status.classList.add('load-error');
  }
}

init();
