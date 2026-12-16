import { resultActions } from '../result-actions.js';
import { countryFlag, escapeHtml, safeExternalUrl } from '../shared.js';
import { calendarDateStatus, conferenceAreas, conferenceTags, deadlineStatus, formatCalendarDate, formatDeadlineTime, isUpcoming } from './schedule-data.js';
import { areaLabels } from '../shared.js';
import { parsePlace } from './place.js';
import { favoriteToggleButton } from '../favorites.js';
import type { ConferenceGroup, ConferenceRecord } from '../types.js';

const UNCONFIRMED_TIME_TITLE = 'Cutoff time not recorded, so this assumes Anywhere on Earth (the latest possible). Check the CFP: many deadlines close earlier.';

// Submission-type dates carry their cutoff time; "AoE?" flags one the record has not confirmed.
function deadlineLabel(raw: string | null | undefined, time: string | null | undefined, instant: number | null) {
  const date = formatCalendarDate(raw);
  if (!date || instant === null) return escapeHtml(date);
  const shown = formatDeadlineTime(time);
  if (!shown) return `${escapeHtml(date)} <span class="schedule-deadline-time is-unconfirmed" title="${escapeHtml(UNCONFIRMED_TIME_TITLE)}">AoE?</span>`;
  const local = new Date(instant).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return `${escapeHtml(date)} <span class="schedule-deadline-time" title="${escapeHtml(`Closes ${local} your time`)}">${escapeHtml(shown)}</span>`;
}

function renderCycle(conf: ConferenceRecord, now: number, showLabel: boolean) {
  const status = deadlineStatus(conf.deadline, now, conf.deadlineTime);
  const abstractTime = conf.abstractDeadlineTime ?? conf.deadlineTime;
  const dates = ([
    ['Abstract', conf.abstractDeadline, abstractTime, true],
    ['Submission', conf.deadline, conf.deadlineTime, true],
    ['Rebuttal', conf.rebuttalDate, null, false],
    ['Notification', conf.notificationDate, null, false]
  ] as const)
    .map(([label, raw, time, timed]) => {
      const dateStatus = timed ? deadlineStatus(raw, now, time) : calendarDateStatus(raw, now);
      return [label, timed ? deadlineLabel(raw, time, dateStatus.instant) : escapeHtml(formatCalendarDate(raw)), dateStatus] as const;
    })
    .filter(([, value]) => value);
  return `<div class="schedule-cycle">
    ${showLabel && conf.note ? `<strong class="schedule-cycle-label">${escapeHtml(conf.note)}</strong>` : ''}
    <span class="schedule-countdown ${status.className}">${escapeHtml(status.text)}</span>
    ${dates.length ? `<dl class="schedule-dates">${dates.map(([label, value, dateStatus]) =>
      `<div${dateStatus.className === 'is-passed' ? ' class="is-passed"' : ''}><dt>${label}</dt><dd>${value}${dateStatus.instant !== null
        ? ` <span class="schedule-countdown schedule-date-remaining ${dateStatus.className}">${escapeHtml(dateStatus.text)}</span>`
        : ''}</dd></div>`).join('')}</dl>` : '<p class="schedule-tbd">Submission timeline TBD</p>'}
  </div>`;
}

function eventDate(conf: ConferenceRecord) {
  if (!conf.date) return '';
  return formatCalendarDate(conf.date) || String(conf.date);
}

export function renderScheduleCard(group: ConferenceGroup, now = Date.now(), isFavorite: (id: string) => boolean = () => false) {
  const main = group[0];
  const favoriteId = `${main.name} ${main.year}`;
  const href = safeExternalUrl(main.link || main.seriesLink);
  const areas = conferenceAreas(main).map(area => areaLabels[area] || area.toUpperCase());
  const tags = conferenceTags(main);
  const multiplePeople = (value: string) => /,|&|\band\b/i.test(value);
  const place = parsePlace(main.place);
  const extras = [
    eventDate(main),
    place ? place.display : '',
    main.generalChair ? `General chair${multiplePeople(main.generalChair) ? 's' : ''}: ${main.generalChair}` : '',
    main.programChair ? `Program chair${multiplePeople(main.programChair) ? 's' : ''}: ${main.programChair}` : '',
    Number.isFinite(main.acceptanceRate)
      ? `Acceptance: ${main.acceptanceRate!.toFixed(2)}%${main.submissions ? ` of ${main.submissions.toLocaleString()} submissions` : ''}`
      : ''
  ].filter(Boolean);
  const cycleOrder = (conf: ConferenceRecord): [number, number] => {
    const status = deadlineStatus(conf.deadline, now, conf.deadlineTime);
    if (status.instant !== null && status.instant >= now) return [0, status.instant];
    if (status.instant === null) return [1, 0];
    return [2, -status.instant];
  };
  const cycles = [...group].sort((a, b) => {
    const [priorityA, timeA] = cycleOrder(a);
    const [priorityB, timeB] = cycleOrder(b);
    return priorityA - priorityB || timeA - timeB;
  });
  const renderedCycles = cycles.length <= 2
    ? cycles.map(conf => renderCycle(conf, now, cycles.length > 1)).join('')
    : `${renderCycle(cycles[0]!, now, true)}<details class="schedule-more-cycles"><summary>Show all ${cycles.length} submission cycles</summary>${cycles.slice(1).map(conf => renderCycle(conf, now, true)).join('')}</details>`;

  const past = !isUpcoming(group, now);
  return `<article class="card schedule-card${past ? ' is-past' : ''}" data-name="${escapeHtml(favoriteId)}">
    <div class="schedule-card-main">
      <div class="schedule-card-title-row">
        ${place?.countryCode ? countryFlag(place.countryCode, place.display) : ''}
        <h2>${href === '#'
          ? `${escapeHtml(main.name)} ${main.year}`
          : `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(main.name)} ${main.year}</a>`}</h2>
        ${favoriteToggleButton(favoriteId, isFavorite(favoriteId))}
      </div>
      ${past || tags.length || areas.length || main.other || main.estimated ? `<p class="schedule-tags">
        ${past ? '<span class="schedule-tag schedule-past" title="This conference edition has already been held">Past</span>' : ''}
        ${tags.map(tag => `<span class="schedule-tag schedule-tag-${tag.kind}" title="${escapeHtml(tag.title)}">${escapeHtml(tag.label)}</span>`).join('')}
        ${areas.map(area => `<span class="schedule-tag schedule-tag-area">${escapeHtml(area)}</span>`).join('')}
        ${main.other ? '<span class="schedule-tag schedule-other" title="Curated venue outside the CSRankings and CORE A/A* sets">Other venue</span>' : ''}
        ${main.estimated ? '<span class="schedule-tag schedule-estimated" title="Projected from an earlier timeline; confirm on the conference website">Estimated</span>' : ''}
      </p>` : ''}
      ${main.description ? `<p class="schedule-description">${escapeHtml(main.description)}</p>` : ''}
      ${extras.map(line => `<p class="schedule-extra">${escapeHtml(line)}</p>`).join('')}

    </div>
    <div class="schedule-card-cycles">${renderedCycles}</div>
    <div class="result-card-footer">${resultActions(favoriteId, `
        ${main.seriesLink && safeExternalUrl(main.seriesLink) !== href ? `<a href="${escapeHtml(safeExternalUrl(main.seriesLink))}" target="_blank" rel="noopener noreferrer">Conference series</a>` : ''}
        <a href="submit.html?type=conference&name=${encodeURIComponent(main.name)}&year=${main.year}">Suggest update</a>
      `, `csconfs.html?q=${encodeURIComponent(main.name)}&start=${main.year}&end=${main.year}&deadline=all`)}</div>
  </article>`;
}
