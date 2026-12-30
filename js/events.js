let allData = null;
let eventsById = new Map(); // event id → event, for the hype/comment buttons
let actsReady = null; // promise of acts.json, for the event modal's performers (null inside if it didn't load)
let allVenues = null; // keyed by venue id — loaded from venues.json for type/area filtering
let currentDateStr = toLocalDateStr(new Date());
let currentSearch = '';
let searchTimer = null; // waits for a pause in typing before searching
let calendarViewMode = 'day'; // 'day' | 'week' | 'month'
let calendarSortMethod = 'venue-name'; // 'venue-name' | 'show-title' | 'show-time' | 'hype-count'
let historySortMethod = 'time-desc'; // Show History's own sort: 'time-desc' | 'time-asc' | 'hype-count'
let calendarShowGenres = true; // whether genre chips render on event tiles
let filterMode = 'include'; // 'include' | 'exclude' — applies to the chip filters (venue name/type/area, genre), not Show Time or Price

// Show History: the same page, listing the last HISTORY_DAYS days of shows (newest first)
// instead of the calendar. Lives at /?history so Back, refresh and links work.
const HISTORY_DAYS = 14; // same as the fetch script keeps in events.json
let historyMode = new URLSearchParams(window.location.search).has('history');

// Selected filter values. Names are stored as venue ids (unambiguous),
// types and areas as their raw string values.
const selectedVenueIds = new Set();
const selectedTypes = new Set();
const selectedAreas = new Set();
const selectedGenres = new Set();

// Show Time filter: off until a qualifier is picked
let timeQualifier = ''; // '' (off) | 'before' | 'after' | 'exact'
let timeValue = null;   // 'HH:MM', set once a qualifier is picked

// Price filter: the slider's stops, in dollars. Uneven on purpose: most listed prices are under $50,
// so the low end gets the finer steps. The first stop is "Free or Check", the last has no upper
// limit ("$100+"). Add, remove or change stops here and the slider follows.
const PRICE_STOPS = [0, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100];
const PRICE_LAST = PRICE_STOPS.length - 1;
let priceLow = 0;           // positions in PRICE_STOPS
let priceHigh = PRICE_LAST;
let hideUnlistedPrices = false; // the "Hide shows without a listed price" checkbox

const expandedGroups = { name: false, type: false, area: false, genre: false };

// Set when the calendar is opened with a link to one show (/?show=<event id>),
// e.g. from a profile's Hyped list. Cleared once that show has been revealed.
let focusEventId = new URLSearchParams(window.location.search).get('show');

const FILTER_STORAGE_KEY = 'crwdsrfr_calendar_filters';
const CALENDAR_SETTINGS_KEY = 'crwdsrfr_calendar_settings';

// Persists view mode + sort method to localStorage, same pattern as filters.
function saveCalendarSettingsToStorage() {
  try {
    const payload = {
      viewMode: calendarViewMode,
      sortMethod: calendarSortMethod,
      historySort: historySortMethod,
      showGenres: calendarShowGenres,
    };
    localStorage.setItem(CALENDAR_SETTINGS_KEY, JSON.stringify(payload));
  } catch (e) {
    // localStorage unavailable — settings simply won't persist this session
  }
}

// Reads previously saved view mode + sort method back in. Falls back to
// the defaults ('day' / 'venue-name') if nothing's stored or values are invalid.
function loadCalendarSettingsFromStorage() {
  try {
    const raw = localStorage.getItem(CALENDAR_SETTINGS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (['day', 'week', 'month'].includes(parsed.viewMode)) {
      calendarViewMode = parsed.viewMode;
    }
    if (['venue-name', 'show-title', 'show-time', 'hype-count'].includes(parsed.sortMethod)) {
      calendarSortMethod = parsed.sortMethod;
    }
    if (['time-desc', 'time-asc', 'hype-count'].includes(parsed.historySort)) {
      historySortMethod = parsed.historySort;
    }
    if (typeof parsed.showGenres === 'boolean') {
      calendarShowGenres = parsed.showGenres;
    }
  } catch (e) {
    // Corrupt or missing data — just start with defaults
  }
}

// Purely a CSS toggle — genre chips are always rendered into the DOM by
// renderVenueCards, this just shows/hides them instantly via a body class
// without needing to re-render any event tiles.
function applyGenreVisibility() {
  document.body.classList.toggle('hide-genres', !calendarShowGenres);
}

// Persists selected filters to localStorage so they survive tab close /
// revisit. Fails silently if storage is unavailable (private browsing,
// disabled storage, quota issues, etc) — filters just won't persist.
function saveFiltersToStorage() {
  try {
    const payload = {
      venueIds: [...selectedVenueIds],
      types: [...selectedTypes],
      areas: [...selectedAreas],
      genres: [...selectedGenres],
      filterMode: filterMode,
      timeQualifier: timeQualifier,
      timeValue: timeValue,
      // Saved in dollars (null = that end isn't set), so changing PRICE_STOPS later can't shift a saved range
      priceLow: priceLow > 0 ? PRICE_STOPS[priceLow] : null,
      priceHigh: priceHigh < PRICE_LAST ? PRICE_STOPS[priceHigh] : null,
      hideUnlistedPrices: hideUnlistedPrices,
    };
    localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(payload));
  } catch (e) {
    // localStorage unavailable — filters simply won't persist this session
  }
}

// Reads previously saved filters back into the selected sets. Called once,
// before the first chip render, so stored filters show as active on load.
// Any ids/values no longer valid (e.g. a venue was removed from venues.json)
// are harmless — they simply won't match anything once venueMatchesFilters
// runs against the current allVenues, and get pruned next time filters change.
function loadFiltersFromStorage() {
  try {
    const raw = localStorage.getItem(FILTER_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    (parsed.venueIds || []).forEach(id => selectedVenueIds.add(id));
    (parsed.types || []).forEach(t => selectedTypes.add(t));
    (parsed.areas || []).forEach(a => selectedAreas.add(a));
    (parsed.genres || []).forEach(g => selectedGenres.add(g));
    if (parsed.filterMode === 'include' || parsed.filterMode === 'exclude') {
      filterMode = parsed.filterMode;
    }
    if (['before', 'after', 'exact'].includes(parsed.timeQualifier) && /^\d\d:\d\d$/.test(parsed.timeValue)) {
      timeQualifier = parsed.timeQualifier;
      timeValue = parsed.timeValue;
    }
    const low = PRICE_STOPS.indexOf(parsed.priceLow);
    const high = PRICE_STOPS.indexOf(parsed.priceHigh);
    priceLow = low === -1 ? 0 : low; // a stop that no longer exists goes back to the end
    priceHigh = high === -1 ? PRICE_LAST : high;
    hideUnlistedPrices = parsed.hideUnlistedPrices === true;
  } catch (e) {
    // Corrupt or missing data — just start with no filters
  }
}

const TYPE_LABELS = {
  "music-hall": "Music Hall",
  "club": "Club",
  "theater": "Theater",
  "arena": "Arena",
  "bar": "Bar",
  "outdoor": "Outdoor",
  "brewery": "Brewery",
  "jazz-bar": "Jazz Bar",
  "comedy-club": "Comedy Club",
  "diy": "DIY",
  "festival": "Festival",
  "other": "Other"
};

// Genre labels + colors are the single source of truth in data/genres.json
// (fetched in loadEvents, below) rather than hardcoded here — edit that
// file to change how a genre displays or looks, no code changes needed.
let genreMeta = {}; // populated from data/genres.json — { [genre]: { label, color } }

function titleCase(str) {
  return str
    .split('-')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

// Looks up the label set in data/genres.json first; falls back to
// titleCase() for any genre not yet added there, so a brand-new genre
// never breaks — it just won't have a custom label until you add one.
function genreLabel(genre) {
  return genreMeta[genre]?.label || titleCase(genre);
}

// Looks up the color set in data/genres.json first; falls back to a
// deterministic hash so any genre not yet added there still gets a
// stable color (just not one you chose) rather than no color at all.
function genreColor(genre) {
  if (genreMeta[genre]?.color) return genreMeta[genre].color;

  let hash = 0;
  for (let i = 0; i < genre.length; i++) {
    hash = (hash * 31 + genre.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  return `hsl(${hue}, 65%, 60%)`;
}

function toLocalDateStr(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Today, as YYYY-MM-DD in local time (fresh each call, in case the page stays open past midnight)
function todayStr() {
  return toLocalDateStr(new Date());
}

// First day Show History covers
function historyStartStr() {
  const d = new Date();
  d.setDate(d.getDate() - HISTORY_DAYS);
  return toLocalDateStr(d);
}

function getWeekDates(startDateStr) {
  const [y, m, d] = startDateStr.split('-').map(Number);
  const start = new Date(y, m - 1, d); // local date, not UTC — avoids the off-by-one issues toLocalDateStr already guards against
  const dates = [];
  for (let i = 0; i < 7; i++) {
    const dt = new Date(start);
    dt.setDate(start.getDate() + i);
    dates.push(toLocalDateStr(dt));
  }
  return dates;
}

// The same day n months later (or earlier). A day the target month doesn't have
// lands on its last day: Jan 31 + 1 month = Feb 28, not Mar 3.
function addMonths(date, n) {
  const target = new Date(date.getFullYear(), date.getMonth() + n, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(date.getDate(), lastDay));
  return target;
}

// Month view: like Week, starts on the selected date and runs one month
// (Nov 15 → Dec 14)
function getMonthDates(startDateStr) {
  const [y, m, d] = startDateStr.split('-').map(Number);
  const start = new Date(y, m - 1, d); // local date, not UTC
  const end = addMonths(start, 1);
  const dates = [];
  for (const dt = new Date(start); dt < end; dt.setDate(dt.getDate() + 1)) {
    dates.push(toLocalDateStr(dt));
  }
  return dates;
}

// The days the current view covers (not Show History)
function viewDates() {
  if (calendarViewMode === 'week') return getWeekDates(currentDateStr);
  if (calendarViewMode === 'month') return getMonthDates(currentDateStr);
  return [currentDateStr];
}

// The date header: "Sat, Oct 31, 2026" (the first day shown, in every view)
function updateCurrentLabel() {
  const [y, m, d] = currentDateStr.split('-').map(Number);
  document.querySelector('#current h3').textContent = new Date(y, m - 1, d).toLocaleDateString('en-US', options);
}

function formatTime(t) {
  if (!t) return null;
  const [h, m] = t.split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 || 12;
  return `${hour}:${String(m).padStart(2, '0')} ${period}`;
}

// Makes scraped text safe to drop into an HTML template
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

// Only lets http(s) links through (blocks javascript: links). Returns '' for anything else.
function safeUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url, window.location.origin);
    return /^https?:$/.test(parsed.protocol) ? esc(parsed.href) : '';
  } catch (e) {
    return '';
  }
}

function sortableName(name) {
  return name.replace(/^the\s+/i, '');
}

function updateSubHead() {
  const subHeadSpan = document.querySelector('.subHead span');
  const term = currentSearch.trim();

  if (historyMode) {
    subHeadSpan.textContent = term === ''
      ? 'Past Two Weeks of Shows:'
      : `Past Two Weeks of Shows including "${term}":`;
  } else if (calendarViewMode === 'week') {
    subHeadSpan.textContent = term === ''
      ? 'All shows for week of:'
      : `All shows including "${term}" for week of:`;
  } else if (calendarViewMode === 'month') {
    subHeadSpan.textContent = term === ''
      ? 'All shows for Month of:'
      : `All shows including "${term}" for Month of:`;
  } else {
    subHeadSpan.textContent = term === ''
      ? 'All shows for:'
      : `All shows including "${term}" for:`;
  }
}

let matchingDates = new Set();

function updateMatchingDates() {
  matchingDates = new Set();
  if (!allData) return;

  const term = currentSearch.toLowerCase().trim();
  const filtersActive = hasActiveVenueFilters();
  const genreFiltersActive = hasActiveGenreFilters();
  if (term === '' && !filtersActive && !genreFiltersActive && !hasActiveTimeFilter() && !hasActivePriceFilter() && !hideUnlistedPrices) return; // nothing active = no dots, default calendar view

  const today = todayStr();
  allData.events.forEach(event => {
    if (event.date < today) return; // past days can't be picked

    const venue = allData.venues[event.venueId];

    let matchesSearch = true;
    if (term !== '') {
      const matchesTitle = event.title.toLowerCase().includes(term);
      const matchesVenue = venue?.name.toLowerCase().includes(term);
      const matchesPerformer = event.performers?.some(p =>
        p.name.toLowerCase().includes(term)
      );
      matchesSearch = matchesTitle || matchesVenue || matchesPerformer;
    }

    const matchesVenueFilter = !filtersActive || venueMatchesFilters(allVenues?.[event.venueId]);
    const matchesGenreFilter = eventMatchesGenreFilters(event);

    if (matchesSearch && matchesVenueFilter && matchesGenreFilter && eventMatchesTimeFilter(event) && eventMatchesPriceFilter(event)) {
      matchingDates.add(event.date);
    }
  });
}

function hasActiveVenueFilters() {
  return selectedVenueIds.size > 0 || selectedTypes.size > 0 || selectedAreas.size > 0;
}

// Name > Type > Area, but "priority" here just means each category is
// checked in that order — a venue matches if it satisfies ANY selected
// filter across all three categories (union, not intersection). e.g.
// selecting one venue name plus an area shows that venue AND every
// venue in that area, not just venues that match both.
//
// In exclude mode this same "matches any" result gets negated below —
// an unrecognized venue (no venue data) is never a raw match either way,
// so it's simply never affected by a venue-based filter in either mode.
function venueMatchesFilters(venue) {
  const matchesAny = !!venue && (
    selectedVenueIds.has(venue.id) ||
    selectedTypes.has(venue.type) ||
    selectedAreas.has(venue.area)
  );
  return filterMode === 'exclude' ? !matchesAny : matchesAny;
}

// Genre lives on the event itself (not the venue), so it's checked as its
// own filter dimension: an event must match AT LEAST ONE selected genre
// (union within genres), and that result is ANDed against the venue-based
// filters above — e.g. selecting "Jazz" + "Grog Shop" shows only jazz
// shows AT Grog Shop, not all jazz shows everywhere plus all Grog Shop shows
// (in include mode — in exclude mode it hides jazz shows AND Grog Shop shows,
// since De Morgan's law turns "AND of two matches" into "OR of two negated
// matches" once every category is negated the same way).
function hasActiveGenreFilters() {
  return selectedGenres.size > 0;
}

function eventMatchesGenreFilters(event) {
  if (selectedGenres.size === 0) return true;
  const genres = event.genres || [];
  const matchesAny = genres.some(g => selectedGenres.has(g));
  return filterMode === 'exclude' ? !matchesAny : matchesAny;
}

// ---------- Show Time + Price filters ----------
// Both narrow whatever the chip filters leave. Include/Exclude doesn't flip them: "before/after"
// and the two slider handles already cover both directions, and this way "hide metal, after 8 PM" works.

function hasActiveTimeFilter() {
  return timeQualifier !== '';
}

// Times are 'HH:MM' (24-hour), so comparing them as text puts them in order.
// A show with no start time can't be checked, so it's hidden while this filter is on.
function eventMatchesTimeFilter(event) {
  if (!hasActiveTimeFilter()) return true;
  if (!event.time) return false;
  if (timeQualifier === 'before') return event.time <= timeValue;
  if (timeQualifier === 'after') return event.time >= timeValue;
  return event.time === timeValue;
}

// The next full hour (from 11 PM on, that's midnight)
function defaultTimeValue() {
  const hour = (new Date().getHours() + 1) % 24;
  return `${String(hour).padStart(2, '0')}:00`;
}

function hasActivePriceFilter() {
  return priceLow > 0 || priceHigh < PRICE_LAST;
}

// Venues write prices their own way, so this takes every dollar amount in the text and
// uses the lowest and highest: "$15 Advance, $20 Day of Show" is 15 to 20, "from $5.00" is 5.
// Cents are dropped, so $20.06 counts as $20. No amount at all (null, "Free", "No Cover",
// "Toy or Cash Donation") is 0, the slider's "Free or Check" end.
function eventPriceRange(event) {
  const text = event.price || '';
  const amounts = [...text.matchAll(/\$\s*(\d[\d,]*)/g)].map(m => Number(m[1].replace(/,/g, '')));
  // Pay what you can / no one turned away / "Free before 9, $10 after": can cost nothing
  if (amounts.length === 0 || /\b(free|no cover|pwyc|notaflof)\b/i.test(text)) amounts.push(0);
  return { low: Math.min(...amounts), high: Math.max(...amounts) };
}

// Matches when any of the show's prices falls inside the slider's range. The checkbox works on its
// own or with the slider: it hides shows that say "Check Price" (Free, No Cover etc. are listed prices).
function eventMatchesPriceFilter(event) {
  if (hideUnlistedPrices && !(event.price || '').trim()) return false;
  if (!hasActivePriceFilter()) return true;
  const { low, high } = eventPriceRange(event);
  const max = priceHigh === PRICE_LAST ? Infinity : PRICE_STOPS[priceHigh];
  return high >= PRICE_STOPS[priceLow] && low <= max;
}

function timeFilterLabel() {
  const words = { before: 'Before or by', after: 'At or after', exact: 'Exactly at' };
  return `${words[timeQualifier]} ${formatTime(timeValue)}`;
}

function priceStopLabel(i) {
  if (i === 0) return hideUnlistedPrices ? 'Free' : 'Free or Check'; // "Check" shows are hidden by the checkbox
  return '$' + PRICE_STOPS[i] + (i === PRICE_LAST ? '+' : '');
}

function priceFilterLabel() {
  if (!hasActivePriceFilter()) return 'Any price';
  if (priceLow === priceHigh) return priceStopLabel(priceLow) + (priceLow === 0 ? ' only' : ''); // both handles at one end
  return `${priceStopLabel(priceLow)} to ${priceStopLabel(priceHigh)}`;
}

function clearTimeFilter() {
  timeQualifier = '';
  timeValue = null;
}

function clearPriceFilter() {
  priceLow = 0;
  priceHigh = PRICE_LAST;
}

// Every half hour, plus any other start time a show has (9:15, 9:45...), so
// "Exactly at" can reach every show
function buildTimeOptions() {
  const times = new Set((allData?.events ?? []).map(e => e.time).filter(Boolean));
  for (let h = 0; h < 24; h++) {
    const hh = String(h).padStart(2, '0');
    times.add(`${hh}:00`).add(`${hh}:30`);
  }
  if (timeValue) times.add(timeValue); // a saved time stays pickable even if no show has it any more
  document.getElementById('timeFilterValue').innerHTML = [...times].sort()
    .map(t => `<option value="${esc(t)}">${esc(formatTime(t))}</option>`).join('');
}

// Puts the Show Time fields and the price slider in step with the values above
function syncTimeAndPriceUI() {
  const timeSelect = document.getElementById('timeFilterValue');
  document.getElementById('timeFilterQualifier').value = timeQualifier;
  timeSelect.disabled = !hasActiveTimeFilter();
  timeSelect.value = timeValue || defaultTimeValue();

  const low = document.getElementById('priceLow');
  const high = document.getElementById('priceHigh');
  low.max = high.max = PRICE_LAST;
  low.value = priceLow;
  high.value = priceHigh;
  low.setAttribute('aria-valuetext', priceStopLabel(priceLow));
  high.setAttribute('aria-valuetext', priceStopLabel(priceHigh));
  low.style.zIndex = priceLow === PRICE_LAST ? 2 : ''; // both at the top end: keep the one that can still move on top
  const fill = document.getElementById('priceFill');
  fill.style.left = (priceLow / PRICE_LAST * 100) + '%';
  fill.style.right = (100 - priceHigh / PRICE_LAST * 100) + '%';
  document.getElementById('priceText').textContent = priceFilterLabel();
  document.getElementById('hideUnlistedPrices').checked = hideUnlistedPrices;
}

// Hype/comment counts for the shows being rendered. Only fetched before rendering
// when sorting by Most Hyped (the order depends on them); otherwise the buttons
// load their counts after the cards appear.
let currentStats = null;
let renderRun = 0;

function socialReady() {
  return !!(window.CrwdSocial && window.CrwdCore && CrwdCore.enabled);
}

async function applyFilters() {
  updateSubHead();

  if (!allData) return;

  let filtered;
  if (historyMode) {
    const today = todayStr(), start = historyStartStr();
    filtered = allData.events.filter(e => e.date < today && e.date >= start);
  } else {
    const dateSet = new Set(viewDates());
    filtered = allData.events.filter(e => dateSet.has(e.date));
  }

  if (currentSearch.trim() !== '') {
    const term = currentSearch.toLowerCase().trim();
    filtered = filtered.filter(event => {
      const venue = allData.venues[event.venueId];
      const matchesTitle = event.title.toLowerCase().includes(term);
      const matchesVenue = venue?.name.toLowerCase().includes(term);
      const matchesPerformer = event.performers?.some(p =>
        p.name.toLowerCase().includes(term)
      );
      return matchesTitle || matchesVenue || matchesPerformer;
    });
  }

  if (hasActiveVenueFilters()) {
    filtered = filtered.filter(event => venueMatchesFilters(allVenues?.[event.venueId]));
  }

  if (hasActiveGenreFilters()) {
    filtered = filtered.filter(event => eventMatchesGenreFilters(event));
  }

  filtered = filtered.filter(event => eventMatchesTimeFilter(event) && eventMatchesPriceFilter(event));

  // A linked show always appears, even if a saved filter would hide it
  if (focusEventId && !filtered.some(e => e.id === focusEventId)) {
    const linked = allData.events.find(e => e.id === focusEventId);
    const shown = historyMode
      ? (linked && linked.date < todayStr())
      : (linked && viewDates().includes(linked.date));
    if (shown) filtered.push(linked);
  }

  // Most Hyped needs the counts first. A newer date/filter change cancels this one.
  const run = ++renderRun;
  currentStats = null;
  const sortByHype = (historyMode ? historySortMethod : calendarSortMethod) === 'hype-count';
  if (sortByHype && socialReady()) {
    await CrwdCore.ready;
    const stats = await CrwdSocial.loadStats('event', [...new Set(filtered.map(e => e.id))]);
    if (run !== renderRun) return;
    currentStats = stats;
  }

  renderEvents(filtered);
}

function resetSearch() {
  const input = document.getElementById('search');
  input.value = '';
  currentSearch = '';
  clearTimeout(searchTimer);
  document.getElementById('searchWrapper').classList.remove('hasValue');
  updateMatchingDates();
  datePickerFp.redraw();
  applyFilters();
  input.focus();
}

function renderVenueCards(events, container, beforeNode) {
  // Show Title and Show Time sorting give each show its own tile, even when
  // a venue has multiple shows that day — only the default Venue Name sort
  // groups them into a single card the way the calendar has always worked.
  const splitPerShow = calendarSortMethod === 'show-title' || calendarSortMethod === 'show-time' || calendarSortMethod === 'hype-count';

  let groups;
  if (splitPerShow) {
    groups = events.map(event => ({ venueId: event.venueId, events: [event] }));
  } else {
    const grouped = {};
    events.forEach(event => {
      if (!grouped[event.venueId]) grouped[event.venueId] = [];
      grouped[event.venueId].push(event);
    });
    groups = Object.entries(grouped).map(([venueId, venueEvents]) => ({ venueId, events: venueEvents }));
  }

  const groupSortKey = (group) => {
    if (calendarSortMethod === 'show-title') {
      const titles = group.events.map(e => e.title).sort((a, b) => a.localeCompare(b));
      return titles[0] ?? '';
    }
    if (calendarSortMethod === 'show-time') {
      const times = group.events.map(e => e.time).filter(Boolean).sort();
      return times[0] ?? '99:99'; // events with no time sort to the end
    }
    return sortableName(allData.venues[group.venueId]?.name ?? '');
  };

  // Most Hyped: highest count first; ties go to the earlier show, then A-Z
  const hypesOf = (group) => currentStats?.[group.events[0].id]?.hypes ?? 0;
  const compareGroups = (a, b) => {
    if (calendarSortMethod === 'hype-count') {
      const diff = hypesOf(b) - hypesOf(a);
      if (diff !== 0) return diff;
      const time = (a.events[0].time || '99:99').localeCompare(b.events[0].time || '99:99');
      return time !== 0 ? time : a.events[0].title.localeCompare(b.events[0].title);
    }
    return String(groupSortKey(a)).localeCompare(String(groupSortKey(b)));
  };

  groups
    .sort(compareGroups)
    .forEach(({ venueId, events: venueEvents }) => {
      const venue = allData.venues[venueId];
      if (!venue) return;

      const sortedEvents = [...venueEvents].sort((a, b) => {
        if (!a.time && !b.time) return 0;
        if (!a.time) return 1;
        if (!b.time) return -1;
        return a.time.localeCompare(b.time);
      });

      const eventsHtml = sortedEvents.map(event => eventHtml(event)).join('');
      container.insertBefore(
        document.createRange().createContextualFragment(venueCardHtml(venueId, venue, eventsHtml)),
        beforeNode
      );
    });

  return groups.length > 0;
}

function venueCardHtml(venueId, venue, eventsHtml) {
  return `
        <div class="venueCard">
          <div class="venue">
            <h4><a href="/venues/${esc(venueId)}/">${esc(venue.name)}</a></h4>
          </div>
          <div class="venueEvents">
            ${eventsHtml}
          </div>
        </div>`;
}

// One show's row. Clicking it opens the event modal (the title is a button so that works from
// the keyboard too); the link to the venue's own page is in the modal.
// The ticket link sits beside the price. In Show History there's no ticket link, and an
// "Add to my Show History" button takes the hype button's place.
function eventHtml(event) {
  const showTime = formatTime(event.time);
  const doorsTime = formatTime(event.doors);

  let timeDisplay = '';
  if (showTime && doorsTime) timeDisplay = `${showTime} (Doors ${doorsTime})`;
  else if (showTime) timeDisplay = showTime;
  else if (doorsTime) timeDisplay = `Doors ${doorsTime}`;
  else timeDisplay = 'Check Time';

  const ticketLink = safeUrl(event.ticketUrl);

  // Ticket icon, right after the price. Nothing at all when there's no ticket URL.
  // The second icon (external) stays hidden until hover, then slides out to the right.
  const ticketHtml = (ticketLink && !historyMode)
    ? `<a class="eventTicket" href="${ticketLink}" target="_blank" rel="noopener" aria-label="Tickets (opens in a new tab)">Tickets<span class="icon" id="ext" aria-hidden="true"></span></a>`
    : '';

  // Show History only: the + button takes the hype button's spot, above comments
  const historyAddHtml = historyMode
    ? `<div class="crwdReactions"><button type="button" class="historyAddButton" aria-pressed="false" aria-label="Add to my Show History" title="Add to my Show History"></button></div>`
    : '';

  // Rendered as its own full-width row below the name/time/price line
  // (not inline with them) so it only adds height to the event tile —
  // it never affects the width or alignment of the existing content.
  const genresHtml = (event.genres && event.genres.length > 0)
    ? `<div class="eventGenres">${event.genres.map(g => `
        <span class="genre-chip" style="--genre-color: ${esc(genreColor(g))}">${esc(genreLabel(g))}</span>
      `).join('')}</div>`
    : '';

  // Empty slot for the hype + comment buttons; attachEventSocial() fills it
  return `
    <div class="event opensModal" data-event-id="${esc(event.id)}">
      <div class="eventInfo">
        <span class="eventName"><button type="button" class="eventNameButton" aria-haspopup="dialog">${esc(event.title)}</button></span>
        <span class="eventTime">${timeDisplay}</span>
        <span class="eventCost">${esc(event.price ?? 'Check Price')}${ticketHtml}</span>
        ${genresHtml}
      </div>
      <div class="eventSocial">${historyAddHtml}</div>
    </div>`;
}

// Show History, one day's shows. By show time (Recent First: latest first; Oldest First:
// earliest first), a card holds one venue's shows only when they started at the same time.
// Hype Count: one card per show, most hyped first (ties: the later show, then A-Z).
function renderHistoryCards(events, container, beforeNode) {
  const asc = historySortMethod === 'time-asc';
  const byTime = (a, b) => {
    if (!a.time && !b.time) return a.title.localeCompare(b.title);
    if (!a.time) return 1; // no time listed: end of the day's list
    if (!b.time) return -1;
    return (asc ? a.time.localeCompare(b.time) : b.time.localeCompare(a.time)) || a.title.localeCompare(b.title);
  };
  const cards = [];
  if (historySortMethod === 'hype-count') {
    const hypesOf = e => currentStats?.[e.id]?.hypes ?? 0;
    [...events]
      .sort((a, b) => (hypesOf(b) - hypesOf(a)) || byTime(a, b))
      .forEach(event => cards.push({ venueId: event.venueId, events: [event] }));
  } else {
    [...events].sort(byTime).forEach(event => {
      const last = cards[cards.length - 1];
      if (last && last.venueId === event.venueId && last.time === (event.time || null)) last.events.push(event);
      else cards.push({ venueId: event.venueId, time: event.time || null, events: [event] });
    });
  }
  let any = false;
  cards.forEach(card => {
    const venue = allData.venues[card.venueId];
    if (!venue) return;
    any = true;
    container.insertBefore(
      document.createRange().createContextualFragment(venueCardHtml(card.venueId, venue, card.events.map(e => eventHtml(e)).join(''))),
      beforeNode
    );
  });
  return any;
}

function renderDateSeparator(dateStr, container, beforeNode) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const formatted = new Date(y, m - 1, d).toLocaleDateString('en-US', options);
  container.insertBefore(
    document.createRange().createContextualFragment(`<h2 class="dateSeparator">${formatted}</h2>`),
    beforeNode
  );
}

// "12 shows": at the top of the list in Day view, under each date in Week, Month and Past
function renderResultsCount(count, container, beforeNode) {
  const el = document.createElement('p');
  el.className = 'resultsCount';
  el.textContent = `${count} ${count === 1 ? 'show' : 'shows'}`;
  container.insertBefore(el, beforeNode);
}

function renderEvents(events) {
  events = events.filter(e => allData.venues[e.venueId]); // no venue = no card, so don't count it either
  const container = document.getElementById('calendarCards');

  // stop(true) drops any fades still waiting, so only the newest results are drawn
  $(container).stop(true).fadeTo(150, 0, function() {
    container.querySelectorAll('.venueCard, .dateSeparator, .resultsCount').forEach(el => el.remove());
    document.getElementById('emptyState').style.display = 'none';
    document.getElementById('withResults').style.display = 'block';

    const calendarEnd = document.getElementById('calendarEnd');
    let anyRendered = false;

    if (historyMode) {
      // Newest day first (Oldest First: oldest day first)
      const days = [...new Set(events.map(e => e.date))].sort();
      if (historySortMethod !== 'time-asc') days.reverse();
      days.forEach(dateStr => {
        const dayEvents = events.filter(e => e.date === dateStr);
        renderDateSeparator(dateStr, container, calendarEnd);
        renderResultsCount(dayEvents.length, container, calendarEnd);
        if (renderHistoryCards(dayEvents, container, calendarEnd)) anyRendered = true;
      });
    } else if (calendarViewMode === 'week' || calendarViewMode === 'month') {
      viewDates().forEach(dateStr => {
        const dayEvents = events.filter(e => e.date === dateStr);
        if (dayEvents.length === 0) return;
        anyRendered = true;
        renderDateSeparator(dateStr, container, calendarEnd);
        renderResultsCount(dayEvents.length, container, calendarEnd);
        renderVenueCards(dayEvents, container, calendarEnd);
      });
    } else {
      if (events.length > 0) renderResultsCount(events.length, container, calendarEnd);
      anyRendered = renderVenueCards(events, container, calendarEnd);
    }

    if (!anyRendered) {
      document.getElementById('emptyState').style.display = 'block';
      document.getElementById('withResults').style.display = 'none';
    }

    $(container).fadeTo(150, 1);
    revealFocusedEvent();
    attachEventSocial();
    if (historyMode) refreshHistoryButtons();
  });
}

// ---------- Hype + comment buttons (js/crwd-social.js) ----------
// Fills each rendered show's .eventSocial slot. Counts for every show on screen
// load in one batch; a newer render (date/filter change) cancels an older one.
let socialRun = 0;
const showStats = new Map();   // event id → { hypes, comments, hyped }, shared with the event modal
const tileButtons = new Map(); // event id → that tile's { hype, comment } buttons

async function attachEventSocial() {
  if (!window.CrwdSocial || !window.CrwdCore || !CrwdCore.enabled) return;
  const slots = [...document.querySelectorAll('#calendarCards .eventSocial')];
  if (slots.length === 0) return;
  const run = ++socialRun;

  await CrwdCore.ready; // so "already hyped" reflects whoever is signed in
  const ids = [...new Set(slots.map(slot => slot.closest('.event').dataset.eventId))];
  // Reuse the counts Most Hyped already fetched, when they cover these shows
  const stats = (currentStats && ids.every(id => currentStats[id]))
    ? currentStats
    : await CrwdSocial.loadStats('event', ids);
  if (run !== socialRun) return;

  tileButtons.clear();
  slots.forEach(slot => {
    if (!slot.isConnected) return;
    const id = slot.closest('.event').dataset.eventId;
    const s = stats[id];
    showStats.set(id, s);
    const hype = CrwdSocial.hypeButton({
      type: 'event',
      id: id,
      hypes: s.hypes,
      hyped: s.hyped,
      onChange: state => showStats.set(id, { ...showStats.get(id), hypes: state.hypes, hyped: state.hyped })
    });
    // Comments live in the event modal: this opens it with them showing
    const comment = CrwdSocial.commentButton({
      count: s.comments,
      label: 'show comments',
      onClick: () => openEventModal(id, { showComments: true })
    });
    tileButtons.set(id, { hype, comment });
    const wrap = document.createElement('div');
    wrap.className = 'crwdReactions';
    // Past shows: the tile's + button stays, in place of hype (the event modal still has hype)
    wrap.append(slot.querySelector('.historyAddButton') || hype, comment);
    slot.replaceChildren(wrap);
  });
}

// ---------- Event modal (js/crwd-event.js) ----------

// Opens a show's modal. The address bar shows its link (/?show=<id>) while it's open.
function openEventModal(id, { showComments = false, onClose } = {}) {
  const event = eventsById.get(id);
  if (!event || !window.CrwdEvent) return;
  setShowInUrl(id);
  CrwdEvent.open({
    event: event,
    venue: allData.venues[event.venueId],
    acts: actsReady,
    genreMeta: genreMeta,
    showComments: showComments,
    getStats: eventId => showStats.get(eventId),
    // Hyped or commented in the modal: keep the tile behind it in step
    onStatsChange: (eventId, next) => {
      showStats.set(eventId, next);
      const buttons = tileButtons.get(eventId);
      if (!buttons) return;
      buttons.hype.setState({ hypes: next.hypes, hyped: next.hyped });
      buttons.comment.setCount(next.comments);
    },
    history: {
      has: async show => { await ensureMyHistory(); return inMyHistory(show.id); },
      toggle: toggleShowHistory
    },
    shareTitle: eventContext(event),
    shareUrl: window.location.origin + '/?show=' + encodeURIComponent(id),
    onClose: () => {
      setShowInUrl(null);
      if (onClose) onClose();
    }
  });
}

// Keeps the address bar in step with what's on screen: ?history, ?date= (any day after
// today) or ?show= (a show's modal is open). Pass null when no show is open.
function setShowInUrl(id) {
  const query = [
    historyMode ? 'history' : '',
    // A show link already knows its own date, so it doesn't need both
    !historyMode && !id && currentDateStr > todayStr() ? 'date=' + currentDateStr : '',
    id ? 'show=' + encodeURIComponent(id) : ''
  ].filter(Boolean).join('&');
  history.replaceState(history.state, '', window.location.pathname + (query ? '?' + query : ''));
}

// Anywhere on a show opens it, except its own links and buttons (tickets, hype, comments, +)
document.getElementById('calendarCards').addEventListener('click', function (e) {
  const tile = e.target.closest('.event');
  if (!tile) return;
  const control = e.target.closest('a, button');
  if (control && !control.classList.contains('eventNameButton')) return;
  openEventModal(tile.dataset.eventId);
});

// ---------- "Add to my Show History" (Show History view) ----------
// Adds the show to the Show History list on your profile (profiles.about.history), or takes it
// back off. Entries added here carry the show's id (event_id) so the button knows they're there.
let myHistory = null;      // your about.history, once loaded (null: signed out / not loaded)
let myHistoryFor = null;   // whose list that is
const HISTORY_MAX = 500;   // same limit as the profile's Show History

async function loadMyHistory() {
  const user = window.CrwdCore && CrwdCore.enabled ? CrwdCore.user : null;
  if (!user) { myHistory = null; myHistoryFor = null; return null; }
  const { data, error } = await CrwdCore.sb.from('profiles').select('about').eq('id', user.id).single();
  if (error) { console.warn('[calendar] show history', error); return myHistory; }
  myHistory = Array.isArray(data?.about?.history) ? data.about.history : [];
  myHistoryFor = user.id;
  return myHistory;
}

function inMyHistory(eventId) {
  return !!myHistory && myHistory.some(h => h && h.event_id === eventId);
}

function setHistoryButton(btn, added) {
  btn.setAttribute('aria-pressed', added ? 'true' : 'false');
  const label = added ? 'Remove from my Show History' : 'Add to my Show History';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.classList.toggle('isAdded', added);
}

// Loads your list if it isn't in yet, or if someone else has signed in since
async function ensureMyHistory() {
  if (!window.CrwdCore || !CrwdCore.enabled) return;
  await CrwdCore.ready;
  if (CrwdCore.user && myHistoryFor !== CrwdCore.user.id) await loadMyHistory();
  if (!CrwdCore.user) { myHistory = null; myHistoryFor = null; }
}

async function refreshHistoryButtons() {
  const buttons = [...document.querySelectorAll('#calendarCards .historyAddButton')];
  if (!buttons.length) return;
  await ensureMyHistory();
  buttons.forEach(btn => setHistoryButton(btn, inMyHistory(btn.closest('.event').dataset.eventId)));
}

// What gets saved: the acts (or the show title), the venue and the date, same shape as an entry
// typed in on the profile, plus the show's id
function historyEntryFor(event) {
  const names = (event.performers || []).map(p => p && p.name).filter(Boolean);
  const acts = (names.length ? names.join(', ') : event.title).trim().slice(0, 200);
  const entry = { acts: acts || 'Show', date: event.date, event_id: event.id };
  const venue = (allData.venues[event.venueId]?.name || '').trim().slice(0, 80);
  if (venue) entry.venue = venue;
  return entry;
}

// Used by the + button on a past show's tile and by the event modal's Add to History button.
// Resolves to true (added), false (taken off) or null (nothing changed).
async function toggleShowHistory(event) {
  if (!window.CrwdUI || !CrwdUI.requireSignIn()) return null; // signed out: opens Sign In
  try {
    // Read the latest list first, so edits made elsewhere (another tab, Edit Profile) aren't lost
    const { data, error } = await CrwdCore.sb.from('profiles').select('about').eq('id', CrwdCore.user.id).single();
    if (error) throw error;
    const about = Object.assign({}, data?.about || {});
    let list = Array.isArray(about.history) ? about.history.slice() : [];
    const adding = !list.some(h => h && h.event_id === event.id);
    if (adding) {
      if (list.length >= HISTORY_MAX) { alert('Your Show History is full (' + HISTORY_MAX + ' shows). Remove some on your profile to add more.'); return null; }
      list.push(historyEntryFor(event));
    } else {
      list = list.filter(h => !(h && h.event_id === event.id));
    }
    if (list.length) about.history = list; else delete about.history;
    await CrwdCore.updateProfile({ about: about });
    myHistory = list;
    myHistoryFor = CrwdCore.user.id;
    // The same show can't appear twice, but keep every copy of the button in step anyway
    document.querySelectorAll(`.event[data-event-id="${CSS.escape(event.id)}"] .historyAddButton`).forEach(b => setHistoryButton(b, adding));
    return adding;
  } catch (e) {
    alert((e && e.message) || 'That couldn\'t be saved. Please try again.');
    return null;
  }
}

document.getElementById('calendarCards').addEventListener('click', async function (e) {
  const btn = e.target.closest('.historyAddButton');
  const event = btn && eventsById.get(btn.closest('.event').dataset.eventId);
  if (!event || btn.disabled) return;
  btn.disabled = true;
  await toggleShowHistory(event);
  btn.disabled = false;
});

// ---------- Switching between the calendar and Show History ----------
// push: add a browser history entry (a click). render: redraw the list now (loadEvents draws it itself).
function setHistoryMode(on, push, render) {
  historyMode = on;
  document.body.classList.toggle('isHistory', on);
  const upcoming = document.getElementById('historyToggleUpcoming');
  const past = document.getElementById('historyTogglePast');
  upcoming.classList.toggle('active', !on);
  past.classList.toggle('active', on);
  if (on) { past.setAttribute('aria-current', 'page'); upcoming.removeAttribute('aria-current'); }
  else { upcoming.setAttribute('aria-current', 'page'); past.removeAttribute('aria-current'); }
  document.getElementById('historyIntro').hidden = !on;
  // Close the View menu: its options change between the two (style.css swaps them)
  document.getElementById('calendarSettings').classList.remove('open');
  document.getElementById('calendarSettingsToggle').classList.remove('open');
  if (push) history.pushState({ history: on }, '', on ? '/?history' : '/');
  if (push) setShowInUrl(null); // back to Upcoming: put the date it's on in the link again
  if (render !== false) applyFilters();
}

document.getElementById('historyToggle').addEventListener('click', function (e) {
  const btn = e.target.closest('.toggle-button');
  if (!btn) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; // new tab: let the link work
  e.preventDefault();
  const on = btn.id === 'historyTogglePast';
  if (on !== historyMode) setHistoryMode(on, true); // clicking the active side does nothing
});

// Back / Forward between the two
window.addEventListener('popstate', function () {
  const on = new URLSearchParams(window.location.search).has('history');
  if (on !== historyMode) setHistoryMode(on, false);
  if (window.CrwdEvent) CrwdEvent.close(); // the show it was open on may not be in this view
  setShowInUrl(null); // the date may have changed since that link was saved
});

// "OSEES … · Beachland Ballroom · Sun, Oct 19"
function eventContext(event) {
  const [y, m, d] = event.date.split('-').map(Number);
  const day = new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return [event.title, allData.venues[event.venueId]?.name, day].filter(Boolean).join(' · ');
}

// /?show=<event id>: open the calendar on that show's date
function jumpToLinkedShow() {
  if (!focusEventId) return;
  const linked = allData.events.find(e => e.id === focusEventId);
  if (!linked) { focusEventId = null; return; } // no longer listed: just open today
  // A show that's already happened (e.g. from a profile's Hyped list) opens in Show History
  if (linked.date < todayStr()) {
    if (!historyMode) setHistoryMode(true, false, false); // loadEvents draws it next
    return;
  }
  const [y, m, d] = linked.date.split('-').map(Number); // local date, never via UTC
  const date = new Date(y, m - 1, d);
  datePickerFp.setDate(date, false);
  currentDateStr = linked.date;
  updateCurrentLabel();
  updateNavArrows();
}

// /?date=YYYY-MM-DD: open the calendar on that day. Past or invalid dates open today.
function jumpToLinkedDate() {
  const linked = new URLSearchParams(window.location.search).get('date');
  if (linked === null || focusEventId || historyMode) return; // a show link or Past wins
  const [y, m, d] = linked.split('-').map(Number); // local date, never via UTC
  const date = new Date(y, m - 1, d);
  // Comparing it back catches junk and impossible dates like Feb 31
  if (toLocalDateStr(date) === linked && linked >= todayStr()) {
    datePickerFp.setDate(date, false);
    currentDateStr = linked;
    updateCurrentLabel();
    updateNavArrows();
  }
  setShowInUrl(null); // clears a date that couldn't be used
}

// (For a show link) scroll to the show and open its modal. The yellow highlight waits until the modal
// closes, to point out where that show is on the calendar.
function revealFocusedEvent() {
  if (!focusEventId) return;
  const id = focusEventId;
  const el = document.querySelector(`.event[data-event-id="${CSS.escape(id)}"]`);
  focusEventId = null;
  if (!el) { setShowInUrl(null); return; } // so a refresh or a later date change behaves normally
  el.scrollIntoView({ block: 'center' });
  openEventModal(id, {
    onClose: () => {
      if (!el.isConnected) return;
      el.classList.add('isLinked');
      clearLinkedHighlight(el);
    }
  });
}

// The yellow highlight goes away after its two pulses, or as soon as the mouse moves over the show
function clearLinkedHighlight(el) {
  let timer;
  const clear = () => {
    el.classList.remove('isLinked');
    el.removeEventListener('animationend', onEnd);
    el.removeEventListener('pointermove', onMove);
    clearTimeout(timer);
  };
  const onEnd = e => { if (e.target === el && e.animationName === 'eventLinkedPulse') clear(); };
  // Only real movement: the scroll can slide the show under a mouse that isn't moving
  const onMove = e => { if (e.movementX || e.movementY) clear(); };
  el.addEventListener('animationend', onEnd);
  el.addEventListener('pointermove', onMove);
  timer = setTimeout(clear, 2600); // backup (reduced motion has no animation, so no animationend)
}

function collapseChipRow(wrap, groupKey) {
  wrap.querySelectorAll('.chip-show-all').forEach(el => el.remove());
  const chips = [...wrap.querySelectorAll('.chip')];
  chips.forEach(c => c.style.display = '');

  if (chips.length === 0) return;

  const lineOneTop = chips[0].offsetTop;
  const lineTwoStart = chips.findIndex(c => c.offsetTop !== lineOneTop);
  if (lineTwoStart === -1) return; // everything fits on line 1

  const lineTwoTop = chips[lineTwoStart].offsetTop;
  const lineThreeStart = chips.findIndex((c, i) => i >= lineTwoStart && c.offsetTop !== lineTwoTop);
  if (lineThreeStart === -1) return; // everything fits within 2 lines

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'chip chip-show-all';

  if (expandedGroups[groupKey]) {
    toggleBtn.textContent = 'Show Less';
    toggleBtn.addEventListener('click', () => {
      expandedGroups[groupKey] = false;
      collapseChipRow(wrap, groupKey);
    });
  } else {
    chips.slice(lineThreeStart).forEach(c => c.style.display = 'none');
    toggleBtn.textContent = `Show All`;
    toggleBtn.addEventListener('click', () => {
      expandedGroups[groupKey] = true;
      collapseChipRow(wrap, groupKey);
    });
  }

  wrap.appendChild(toggleBtn);
}

function refreshFilterUI() {
  saveFiltersToStorage();
  buildCalendarFilterChips();
  syncTimeAndPriceUI();
  renderActiveFilters();
  updateMatchingDates();
  datePickerFp.redraw();
  applyFilters();
}

function renderActiveFilters() {
  const wrapper = document.getElementById('activeFiltersWrapper');
  const chipsWrap = document.getElementById('activeFilters');
  const prefix = filterMode === 'exclude' ? 'Not ' : '';
  const active = [];

  selectedVenueIds.forEach(id => {
    active.push({ group: 'name', value: id, label: prefix + (allVenues?.[id]?.name ?? id) });
  });
  selectedTypes.forEach(t => {
    active.push({ group: 'type', value: t, label: prefix + (TYPE_LABELS[t] || t) });
  });
  selectedAreas.forEach(a => {
    active.push({ group: 'area', value: a, label: prefix + a });
  });
  selectedGenres.forEach(g => {
    active.push({ group: 'genre', value: g, label: prefix + genreLabel(g) });
  });
  if (hasActiveTimeFilter()) active.push({ group: 'time', value: '', label: timeFilterLabel() });
  if (hasActivePriceFilter()) active.push({ group: 'price', value: '', label: priceFilterLabel() });
  if (hideUnlistedPrices) active.push({ group: 'unlisted', value: '', label: 'Listed prices only' });

  if (active.length === 0) {
    wrapper.style.display = 'none';
    chipsWrap.innerHTML = '';
    return;
  }

  wrapper.style.display = 'flex';
  chipsWrap.innerHTML = active.map(f => `
    <button type="button" class="chip active-chip" data-group="${f.group}" data-value="${f.value}">${f.label} <span class="chip-remove">&times;</span></button>
  `).join('') + `<button type="button" class="chip chip-reset" id="resetAllFilters">Reset</button>`;

  chipsWrap.querySelectorAll('.active-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const { group, value } = chip.dataset;
      if (group === 'time') {
        clearTimeFilter();
      } else if (group === 'price') {
        clearPriceFilter();
      } else if (group === 'unlisted') {
        hideUnlistedPrices = false;
      } else {
        const set = group === 'name' ? selectedVenueIds : group === 'type' ? selectedTypes : group === 'area' ? selectedAreas : selectedGenres;
        set.delete(value);
      }
      refreshFilterUI();
    });
  });

  document.getElementById('resetAllFilters').addEventListener('click', () => {
    selectedVenueIds.clear();
    selectedTypes.clear();
    selectedAreas.clear();
    selectedGenres.clear();
    clearTimeFilter();
    clearPriceFilter();
    hideUnlistedPrices = false;
    refreshFilterUI();
  });
}

function buildCalendarFilterChips() {
  if (!allVenues) return;
  const venues = Object.values(allVenues);

  const nameWrap = document.getElementById('calendarVenueFilters');
  const typeWrap = document.getElementById('calendarTypeFilters');
  const areaWrap = document.getElementById('calendarAreaFilters');
  const genreWrap = document.getElementById('calendarGenreFilters');

  const sortedVenues = [...venues].sort((a, b) =>
    sortableName(a.name).localeCompare(sortableName(b.name))
  );
  nameWrap.innerHTML = sortedVenues.map(v => `
    <button type="button" class="chip ${selectedVenueIds.has(v.id) ? 'active' : ''}" data-filter="name" data-value="${v.id}">${v.name}</button>
  `).join('');

  const types = [...new Set(venues.map(v => v.type))].sort();
  typeWrap.innerHTML = types.map(t => `
    <button type="button" class="chip ${selectedTypes.has(t) ? 'active' : ''}" data-filter="type" data-value="${t}">${TYPE_LABELS[t] || t}</button>
  `).join('');

  const areas = [...new Set(venues.map(v => v.area))].sort();
  areaWrap.innerHTML = areas.map(a => `
    <button type="button" class="chip ${selectedAreas.has(a) ? 'active' : ''}" data-filter="area" data-value="${a}">${a}</button>
  `).join('');

  // Genres live on events, not venues, so this list comes from whatever
  // distinct genre values are currently loaded in allData.events rather
  // than from allVenues like the other three chip rows.
  const genres = [...new Set((allData?.events ?? []).flatMap(e => e.genres ?? []))].sort();
  genreWrap.innerHTML = genres.map(g => `
    <button type="button" class="chip ${selectedGenres.has(g) ? 'active' : ''}" data-filter="genre" data-value="${g}" style="--genre-color: ${genreColor(g)}">${genreLabel(g)}</button>
  `).join('');

  [nameWrap, typeWrap, areaWrap, genreWrap].forEach(wrap => {
    wrap.querySelectorAll('.chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const { filter, value } = chip.dataset;
        const set = filter === 'name' ? selectedVenueIds : filter === 'type' ? selectedTypes : filter === 'area' ? selectedAreas : selectedGenres;
        if (set.has(value)) set.delete(value); else set.add(value);
        refreshFilterUI();
      });
    });
  });

  collapseChipRow(nameWrap, 'name');
  collapseChipRow(typeWrap, 'type');
  collapseChipRow(areaWrap, 'area');
  collapseChipRow(genreWrap, 'genre');
}

// Venues sometimes post "Closed" as an event. True for "Closed" on its own, or anything with
// "closed for" in it ("Hoff's Closed For Private Event"). "Behind Closed Doors" is left alone.
function isClosedNotice(event) {
  return /^\s*closed[\s!.]*$|\bclosed for\b/i.test(event.title || '');
}

// Shown when the show data can't load, so an outage doesn't look like an empty calendar
function showLoadError() {
  const msg = document.getElementById('emptyState');
  msg.textContent = 'Couldn\'t load shows right now. Try refreshing the page.';
  msg.style.display = 'block';
  document.getElementById('withResults').style.display = 'none';
}

async function loadEvents() {
  // Only the event modal needs this one, so the calendar doesn't wait for it
  actsReady = fetch('/data/acts.json')
    .then(res => { if (!res.ok) throw new Error(`acts ${res.status}`); return res.json(); })
    .catch(e => { console.warn('[calendar] could not load acts', e); return null; });
  let genresRes;
  try {
    const [eventsRes, venuesRes, genres] = await Promise.all([
      fetch('/data/events.json'),
      fetch('/data/venues.json'),
      fetch('/data/genres.json').catch(() => null), // optional, see below
    ]);
    if (!eventsRes.ok || !venuesRes.ok) throw new Error(`events ${eventsRes.status}, venues ${venuesRes.status}`);
    const data = await eventsRes.json();
    const venuesList = await venuesRes.json();
    data.events = data.events.filter(e => !isClosedNotice(e)); // not shows, so they never reach the calendar
    eventsById = new Map(data.events.map(e => [e.id, e]));
    allVenues = Object.fromEntries(venuesList.map(v => [v.id, v]));
    allData = data; // set last: everything else treats this as "the calendar is ready"
    genresRes = genres;
  } catch (e) {
    console.error('[calendar] could not load shows', e);
    showLoadError();
    return;
  }
  try {
    genreMeta = await genresRes.json();
  } catch (e) {
    // Missing/invalid genres.json isn't fatal — genreLabel()/genreColor()
    // already fall back to titleCase()/hash color for every genre.
    genreMeta = {};
  }
  loadFiltersFromStorage();
  document.getElementById('filterModeInclude').classList.toggle('active', filterMode === 'include');
  document.getElementById('filterModeExclude').classList.toggle('active', filterMode === 'exclude');
  buildCalendarFilterChips();
  buildTimeOptions();
  syncTimeAndPriceUI();
  renderActiveFilters();
  updateMatchingDates();
  datePickerFp.redraw();
  jumpToLinkedShow();
  jumpToLinkedDate();
  updateNavArrows();
  applyFilters();
}

const options = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' };
const today = new Date();

// Past days aren't on the calendar any more (they're in Show History): Back stops at today
function updateNavArrows() {
  const prev = document.getElementById('prevArrow');
  const atToday = currentDateStr <= todayStr();
  prev.classList.toggle('isDisabled', atToday);
  prev.setAttribute('aria-disabled', atToday ? 'true' : 'false');
}

function setDate(date) {
  // Never before today (e.g. a week back from 3 days out lands on today)
  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (date < todayMidnight) date = todayMidnight;
  document.getElementById('datePicker')._flatpickr.setDate(date, false);
  currentDateStr = toLocalDateStr(date);
  updateCurrentLabel();
  updateNavArrows();
  setShowInUrl(null);
  applyFilters();
}

document.querySelector('#current h3').textContent = today.toLocaleDateString('en-US', options);

let lastAutoClose = 0;

// Opens the date picker to the right of the calendar icon, lined up with its top.
// Not enough room on the right (phones): it drops below the icon instead, like before.
function placeBesideSelector(fp) {
  const anchor = document.getElementById('currentSelector');
  const cal = fp.calendarContainer;
  const box = anchor.getBoundingClientRect();
  const gap = 8;
  const width = cal.offsetWidth || 308; // flatpickr's default width, in case it isn't measured yet
  const fitsRight = box.right + gap + width <= document.documentElement.clientWidth - gap;
  const left = fitsRight ? box.right + gap : Math.max(gap, box.left);
  const top = fitsRight ? box.top : box.bottom + gap;
  cal.style.left = (left + window.scrollX) + 'px';
  cal.style.top = (top + window.scrollY) + 'px';
  cal.style.right = 'auto';
}

const datePickerFp = flatpickr('#datePicker', {
  defaultDate: today,
  minDate: 'today', // past days are greyed out; they live in Show History now
  positionElement: document.getElementById('currentSelector'),
  position: placeBesideSelector,
  disableMobile: true,
  clickOpens: false,
  onDayCreate: function(dObj, dStr, fp, dayElem) {
    const dateStr = toLocalDateStr(dayElem.dateObj);
    if (matchingDates.has(dateStr)) {
      dayElem.classList.add('has-results');
    }
  },
  onClose: function() {
    lastAutoClose = Date.now();
  },
  onChange: function(selectedDates) {
    if (!allData || selectedDates.length === 0) return;
    currentDateStr = toLocalDateStr(selectedDates[0]);
    updateCurrentLabel();
    updateNavArrows();
    setShowInUrl(null);
    applyFilters();
  }
});

loadCalendarSettingsFromStorage();
document.getElementById('calendarToggleDay').classList.toggle('active', calendarViewMode === 'day');
document.getElementById('calendarToggleWeek').classList.toggle('active', calendarViewMode === 'week');
document.getElementById('calendarToggleMonth').classList.toggle('active', calendarViewMode === 'month');
document.getElementById('calendarSortMethod').value = calendarSortMethod;
document.getElementById('historySortMethod').value = historySortMethod;
document.getElementById('calendarShowGenres').checked = calendarShowGenres;
applyGenreVisibility();
setHistoryMode(historyMode, false); // opened at /?history: show that view from the start

loadEvents();

// Signing in or out changes which shows are "already hyped": refresh the buttons
if (socialReady()) {
  document.body.classList.add('socialOn');
  CrwdCore.onChange(() => {
    currentStats = null; // its "already hyped" flags belong to the previous user
    showStats.clear();
    attachEventSocial();
    if (window.CrwdEvent) CrwdEvent.refresh();
    if (historyMode) refreshHistoryButtons(); // whose Show History it is may have changed
  });
} else {
  // Accounts unavailable (e.g. Supabase didn't load): no counts to sort by
  document.querySelectorAll('#calendarSortMethod option[value="hype-count"], #historySortMethod option[value="hype-count"]').forEach(o => o.remove());
  if (calendarSortMethod === 'hype-count') calendarSortMethod = 'venue-name';
  if (historySortMethod === 'hype-count') historySortMethod = 'time-desc';
  document.getElementById('calendarSortMethod').value = calendarSortMethod;
  document.getElementById('historySortMethod').value = historySortMethod;
}

document.getElementById('search').addEventListener('input', function() {
  currentSearch = this.value;
  document.getElementById('searchWrapper').classList.toggle('hasValue', currentSearch.trim() !== '');
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    updateMatchingDates();
    datePickerFp.redraw();
    applyFilters();
  }, 150);
});

document.getElementById('search').addEventListener('keydown', function(e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    this.blur(); // dismisses the mobile keyboard
  }
});

document.addEventListener('DOMContentLoaded', function() {
  function toggleDatePicker(e) {
    e.preventDefault();
    e.stopPropagation();
    const fp = document.getElementById('datePicker')._flatpickr;

    if (fp.isOpen) {
      fp.close();
      return;
    }
    if (Date.now() - lastAutoClose < 300) return;

    fp.open();
  }

  const currentSelector = document.getElementById('currentSelector');
  currentSelector.addEventListener('mouseup', toggleDatePicker);
  currentSelector.addEventListener('touchend', toggleDatePicker);
  
  // A day, a week, or a month before/after. setDate keeps it from going before today.
  function stepDate(dir) {
    const current = document.getElementById('datePicker')._flatpickr.selectedDates[0];
    if (calendarViewMode === 'month') {
      setDate(addMonths(current, dir));
      return;
    }
    const step = calendarViewMode === 'week' ? 7 : 1;
    const next = new Date(current);
    next.setDate(next.getDate() + dir * step);
    setDate(next);
  }

  document.getElementById('prevArrow').addEventListener('click', function() {
    if (this.classList.contains('isDisabled')) return; // already on today
    stepDate(-1);
  });
  document.getElementById('nextArrow').addEventListener('click', () => stepDate(1));
  document.getElementById('calendarFilterToggle').addEventListener('click', function() {
    const panel = document.getElementById('calendarFilters');
    const opening = !this.classList.contains('active');
    this.classList.toggle('active', opening);
    // js/motion.js. The chips are re-measured once the panel has real layout, before it glides open.
    window.CrwdMotion.slide(panel, opening, buildCalendarFilterChips);
  });
  function setViewMode(mode) {
    calendarViewMode = mode;
    document.getElementById('calendarToggleDay').classList.toggle('active', mode === 'day');
    document.getElementById('calendarToggleWeek').classList.toggle('active', mode === 'week');
    document.getElementById('calendarToggleMonth').classList.toggle('active', mode === 'month');
    saveCalendarSettingsToStorage();
    applyFilters();
  }

  document.getElementById('calendarToggleDay').addEventListener('click', () => setViewMode('day'));
  document.getElementById('calendarToggleWeek').addEventListener('click', () => setViewMode('week'));
  document.getElementById('calendarToggleMonth').addEventListener('click', () => setViewMode('month'));

  function setFilterMode(mode) {
    filterMode = mode;
    document.getElementById('filterModeInclude').classList.toggle('active', mode === 'include');
    document.getElementById('filterModeExclude').classList.toggle('active', mode === 'exclude');
    refreshFilterUI(); // re-applies every filter category immediately
  }

  document.getElementById('filterModeInclude').addEventListener('click', () => setFilterMode('include'));
  document.getElementById('filterModeExclude').addEventListener('click', () => setFilterMode('exclude'));

  // Show Time: picking a qualifier turns the filter on and unlocks the time field
  document.getElementById('timeFilterQualifier').addEventListener('change', function() {
    timeQualifier = this.value;
    if (timeQualifier && !timeValue) timeValue = defaultTimeValue();
    refreshFilterUI();
  });
  document.getElementById('timeFilterValue').addEventListener('change', function() {
    timeValue = this.value;
    refreshFilterUI();
  });

  // Price: the text and bar follow the handle as it moves; the shows update when it's let go
  const priceLowInput = document.getElementById('priceLow');
  const priceHighInput = document.getElementById('priceHigh');
  priceLowInput.addEventListener('input', function() {
    priceLow = Math.min(Number(this.value), priceHigh); // handles can't cross
    // ...and only meet at the two ends ("Free or Check only", "$100+")
    if (priceLow === priceHigh && priceLow > 0 && priceLow < PRICE_LAST) priceLow--;
    syncTimeAndPriceUI();
  });
  priceHighInput.addEventListener('input', function() {
    priceHigh = Math.max(Number(this.value), priceLow);
    if (priceHigh === priceLow && priceHigh > 0 && priceHigh < PRICE_LAST) priceHigh++;
    syncTimeAndPriceUI();
  });
  priceLowInput.addEventListener('change', refreshFilterUI);
  priceHighInput.addEventListener('change', refreshFilterUI);
  document.getElementById('hideUnlistedPrices').addEventListener('change', function() {
    hideUnlistedPrices = this.checked;
    refreshFilterUI();
  });

  document.getElementById('calendarSortMethod').addEventListener('change', function() {
    calendarSortMethod = this.value;
    saveCalendarSettingsToStorage();
    applyFilters();
  });

  document.getElementById('historySortMethod').addEventListener('change', function() {
    historySortMethod = this.value;
    saveCalendarSettingsToStorage();
    applyFilters();
  });

  document.getElementById('calendarShowGenres').addEventListener('change', function() {
    calendarShowGenres = this.checked;
    saveCalendarSettingsToStorage();
    applyGenreVisibility();
  });
});
