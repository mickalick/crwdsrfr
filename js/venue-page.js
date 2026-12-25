const venueId = document.body.dataset.venueId;

function toLocalDateStr(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatTime(t) {
  if (!t) return null;
  const [h, m] = t.split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 || 12;
  return `${hour}:${String(m).padStart(2, '0')} ${period}`;
}

// Makes scraped text safe to drop into an HTML template (same as events.js)
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

// Only lets http(s) links through (same as events.js). Returns '' for anything else.
function safeUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url, window.location.origin);
    return /^https?:$/.test(parsed.protocol) ? esc(parsed.href) : '';
  } catch (e) {
    return '';
  }
}

// Genre labels + colors come from data/genres.json — same source of truth
// (and same lookup pattern) as the main calendar in events.js. Falls back
// to titleCase()/hash color for any genre not yet added there, so a
// brand-new genre never breaks, it just won't have a custom look yet.
let genreMeta = {}; // populated from data/genres.json in loadVenueEvents

function titleCase(str) {
  return str
    .split('-')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function genreLabel(genre) {
  return genreMeta[genre]?.label || titleCase(genre);
}

function genreColor(genre) {
  if (genreMeta[genre]?.color) return genreMeta[genre].color;

  let hash = 0;
  for (let i = 0; i < genre.length; i++) {
    hash = (hash * 31 + genre.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  return `hsl(${hue}, 65%, 60%)`;
}

const dateOptions = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' };

function renderVenueEvents(events) {
  const container = document.getElementById('calendarCards');
  const calendarEnd = document.getElementById('calendarEnd');
  container.querySelectorAll('.venueCard').forEach(el => el.remove());

  if (events.length === 0) {
    document.getElementById('emptyState').style.display = 'block';
    document.getElementById('withResults').style.display = 'none';
    return;
  }
  document.getElementById('emptyState').style.display = 'none';
  document.getElementById('withResults').style.display = 'block';

  // Group by date — same idea as the main calendar grouping by venue,
  // just with the date standing in the .venue column instead.
  const grouped = {};
  events.forEach(e => {
    if (!grouped[e.date]) grouped[e.date] = [];
    grouped[e.date].push(e);
  });

  Object.entries(grouped).forEach(([dateStr, dateEvents]) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    const formatted = new Date(y, m - 1, d).toLocaleDateString('en-US', dateOptions);

    const eventsHtml = dateEvents.map(event => {
      const showTime = formatTime(event.time);
      const doorsTime = formatTime(event.doors);

      let timeDisplay = '';
      if (showTime && doorsTime) timeDisplay = `${showTime} (Doors ${doorsTime})`;
      else if (showTime) timeDisplay = showTime;
      else if (doorsTime) timeDisplay = `Doors ${doorsTime}`;
      else timeDisplay = 'Check Time';

      const ticketLink = safeUrl(event.ticketUrl);

      // No ticket URL: an invisible placeholder keeps the columns lined up
      const linkHtml = ticketLink
        ? `<div class="ticketLink"><a href="${ticketLink}" target="_blank"><span class="icon" id="opn"></span></a></div>`
        : '<div class="ticketLink isPlaceholder" aria-hidden="true"></div>';

      // Same markup/classes as the main calendar's genre chips, so the
      // existing .eventGenres / .genre-chip CSS in style.css applies here
      // with no changes needed. Unlike the main calendar, venue pages
      // don't check the "Display genre where available" setting — genres
      // always show here regardless of what a visitor set elsewhere.
      const genresHtml = (event.genres && event.genres.length > 0)
        ? `<div class="eventGenres">${event.genres.map(g => `
            <span class="genre-chip" style="--genre-color: ${esc(genreColor(g))}">${esc(genreLabel(g))}</span>
          `).join('')}</div>`
        : '';

      // Clicking the tile opens the event modal; the title is a button so that works from the
      // keyboard too. The link to the venue's own page is in the modal.
      return `
        <div class="event opensModal" data-event-id="${esc(event.id)}">
          <div class="eventInfo">
            <span class="eventName"><button type="button" class="eventNameButton" aria-haspopup="dialog">${esc(event.title)}</button></span>
            <span class="eventTime">${timeDisplay}</span>
            <span class="eventCost">${esc(event.price ?? 'Check Price')}</span>
            ${genresHtml}
          </div>
          ${linkHtml}
          <div class="eventSocial"></div>
        </div>`;
    }).join('');

    const cardHtml = `
      <div class="venueCard">
        <div class="venue">
          <h4>${formatted}</h4>
        </div>
        <div class="venueEvents">
          ${eventsHtml}
        </div>
      </div>`;

    container.insertBefore(
      document.createRange().createContextualFragment(cardHtml),
      calendarEnd
    );
  });
}

async function loadVenueEvents() {
  // Only the event modal needs this one, so the show list doesn't wait for it
  actsReady = fetch('/data/acts.json')
    .then(res => { if (!res.ok) throw new Error(`acts ${res.status}`); return res.json(); })
    .catch(e => { console.warn('venue-page.js: could not load acts', e); return null; });
  const [eventsRes, genresRes] = await Promise.all([
    fetch('/data/events.json'),
    fetch('/data/genres.json')
  ]);
  const allData = await eventsRes.json();

  try {
    genreMeta = await genresRes.json();
  } catch (e) {
    // Missing/invalid genres.json isn't fatal — genreLabel()/genreColor()
    // already fall back to titleCase()/hash color for every genre.
    genreMeta = {};
  }

  const todayStr = toLocalDateStr(new Date());
  const events = allData.events
    .filter(e => e.venueId === venueId && e.date >= todayStr)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (!a.time && !b.time) return 0;
      if (!a.time) return 1;
      if (!b.time) return -1;
      return a.time.localeCompare(b.time);
    });

  renderVenueEvents(events);
  venueEvents = events;
  venueInfo = allData.venues[venueId] || null;
  attachEventSocial();
  openLinkedShow();
}

async function initMap() {
  const mapEl = document.getElementById('venueMap');
  if (!mapEl) return;

  const lat = parseFloat(mapEl.dataset.lat);
  const lng = parseFloat(mapEl.dataset.lng);
  const name = mapEl.dataset.name;

  const { Map } = await google.maps.importLibrary("maps");
  const { AdvancedMarkerElement } = await google.maps.importLibrary("marker");

  const map = new Map(mapEl, {
    center: { lat, lng },
    zoom: 15,
    mapId: "CRWDSRFR_VENUE_MAP",
    disableDefaultUI: true,
    zoomControl: true,
    gestureHandling: 'cooperative'
  });

  new AdvancedMarkerElement({ map, position: { lat, lng }, title: name });
}

// Hype button under "Visit Site" (js/crwd-social.js). Same button and behavior
// as the act modal's. Runs once accounts are ready, and again if someone signs
// in or out, so "already hyped" always matches whoever is signed in.
async function mountVenueHype() {
  const slot = document.getElementById('venueHype');
  if (!slot || !venueId) return;
  const stats = (await CrwdSocial.loadStats('venue', [venueId]))[venueId];
  slot.replaceChildren(CrwdSocial.hypeButton({
    type: 'venue',
    id: venueId,
    hypes: stats.hypes,
    hyped: stats.hyped,
    large: true
  }));
}

// ---------- Hype + comment buttons on each show (same as the calendar) ----------
// Fills each show's .eventSocial slot; counts for every show load in one batch.
let venueEvents = [];
let venueInfo = null;          // this venue's entry in events.json
let actsReady = null;          // promise of acts.json, for the event modal's performers (null inside if it didn't load)
let socialRun = 0;
const showStats = new Map();   // event id → { hypes, comments, hyped }, shared with the event modal
const tileButtons = new Map(); // event id → that tile's { hype, comment } buttons

async function attachEventSocial() {
  if (!(window.CrwdSocial && window.CrwdCore && CrwdCore.enabled)) return;
  const slots = [...document.querySelectorAll('#calendarCards .eventSocial')];
  if (slots.length === 0) return;
  const run = ++socialRun;

  await CrwdCore.ready; // so "already hyped" reflects whoever is signed in
  const ids = [...new Set(slots.map(slot => slot.closest('.event').dataset.eventId))];
  const stats = await CrwdSocial.loadStats('event', ids);
  if (run !== socialRun) return;

  tileButtons.clear();
  slots.forEach(slot => {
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
      onClick: () => openEventModal(id, true)
    });
    tileButtons.set(id, { hype, comment });
    const wrap = document.createElement('div');
    wrap.className = 'crwdReactions';
    wrap.append(hype, comment);
    slot.replaceChildren(wrap);
  });
}

// ---------- Event modal (js/crwd-event.js, the same one the calendar opens) ----------

// The address bar gets ?show=<id> while it's open, so Back from an act's page reopens it.
// Share Event gives out the calendar's link, which keeps working after the show has passed.
function openEventModal(id, showComments = false) {
  const event = venueEvents.find(e => e.id === id);
  if (!event || !window.CrwdEvent) return;
  setShowInUrl(id);
  CrwdEvent.open({
    event: event,
    venue: venueInfo,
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
    shareTitle: eventContext(event),
    shareUrl: window.location.origin + '/?show=' + encodeURIComponent(id),
    onClose: () => setShowInUrl(null)
  });
}

// Adds ?show= to the address bar, or takes it off (null)
function setShowInUrl(id) {
  history.replaceState(history.state, '', window.location.pathname + (id ? '?show=' + encodeURIComponent(id) : ''));
}

// Page loaded with ?show=<id>: open that show, or just tidy the address if it isn't listed any more
function openLinkedShow() {
  const id = new URLSearchParams(window.location.search).get('show');
  if (!id) return;
  const tile = document.querySelector(`.event[data-event-id="${CSS.escape(id)}"]`);
  if (!tile) { setShowInUrl(null); return; }
  tile.scrollIntoView({ block: 'center' });
  openEventModal(id);
}

// Anywhere on a show opens it, except its own links and buttons (tickets, hype, comments)
document.getElementById('calendarCards').addEventListener('click', function (e) {
  const tile = e.target.closest('.event');
  if (!tile) return;
  const control = e.target.closest('a, button');
  if (control && !control.classList.contains('eventNameButton')) return;
  openEventModal(tile.dataset.eventId);
});

// "OSEES … · Beachland Ballroom · Sun, Oct 19"
function eventContext(event) {
  const [y, m, d] = event.date.split('-').map(Number);
  const day = new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return [event.title, venueInfo?.name, day].filter(Boolean).join(' · ');
}

if (window.CrwdSocial && window.CrwdCore && CrwdCore.enabled) {
  document.body.classList.add('socialOn'); // holds the buttons' space while counts load
  // Signing in or out changes what you've hyped: refresh both the venue's button and the shows'
  CrwdCore.onChange(() => {
    mountVenueHype();
    showStats.clear(); // its "already hyped" flags belong to the previous user
    attachEventSocial();
    if (window.CrwdEvent) CrwdEvent.refresh();
  });
}

// ---------- From the Board (js/board.js) ----------
// One row of Board posts tagged with this venue, newest first: one thumbnail per post,
// linked to that post on the Board. The rest sit behind "X more on the Board". Links open in a new tab.
const boardRowNarrow = window.matchMedia('(max-width: 774px)'); // same breakpoint as .venueBoardGrid in style.css

// The post's cover, or its first shot with a preview image if the cover has none
// (a video, usually). null = nothing to show (discussions).
function boardThumbFor(post) {
  const cover = BoardMedia.getCoverMedia(post);
  if (!cover || cover.thumbnail) return cover;
  return BoardMedia.mediaUnitsForItem(post).find(unit => unit.thumbnail) || cover;
}

// Titles are written by members, so this sets text/attributes instead of building HTML
function boardThumbLink({ post, thumb }) {
  const link = document.createElement('a');
  link.className = 'venueBoardThumb';
  link.href = `/board/#${encodeURIComponent(post.id)}`;
  link.target = '_blank';
  link.rel = 'noopener';
  link.title = post.title;
  link.setAttribute('aria-label', post.title);
  if (thumb.thumbnail) {
    const img = document.createElement('img');
    img.src = thumb.thumbnail;
    img.alt = '';
    img.loading = 'lazy';
    link.appendChild(img);
  }
  if (thumb.type === 'video') {
    const play = document.createElement('span');
    play.className = 'venueBoardPlay';
    link.appendChild(play);
  }
  return link;
}

async function loadVenueBoard() {
  const grid = document.getElementById('venueBoardGrid');
  const msg = document.getElementById('venueBoardMsg');
  const more = document.getElementById('venueBoardMore');
  if (!grid || !msg || !more) return;

  let shots;
  try {
    const posts = await BoardMedia.fetchBoardMedia(venueId);
    shots = posts.map(post => ({ post, thumb: boardThumbFor(post) })).filter(shot => shot.thumb);
  } catch (e) {
    console.warn('venue-page.js: could not load Board posts', e);
    msg.textContent = "Couldn't load shots right now.";
    return;
  }

  if (shots.length === 0) {
    msg.textContent = 'Nothing tagged yet';
    return;
  }

  function render() {
    const perRow = boardRowNarrow.matches ? 4 : 6;
    const left = shots.length - perRow;
    grid.replaceChildren(...shots.slice(0, perRow).map(boardThumbLink));
    more.hidden = left <= 0;
    more.textContent = `${left} more on the Board`;
  }

  more.href = `/board/?venue=${encodeURIComponent(venueId)}`;
  msg.hidden = true;
  grid.hidden = false;
  render();
  boardRowNarrow.addEventListener('change', render); // the row holds fewer on small screens
}

// Google's loader calls this by name once the API script finishes loading —
// same convention venue-map.js already uses.
window.initMap = initMap;

loadVenueEvents();
loadVenueBoard();
