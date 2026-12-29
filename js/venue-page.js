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
  document.getElementById('venueShowsCount').textContent = countLabel(events.length, 'upcoming show');
  document.getElementById('venueShowsBar').hidden = events.length === 0;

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

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// "1 upcoming show", "12 upcoming shows"
function countLabel(n, label) {
  return `${n.toLocaleString()} ${label}${n === 1 ? '' : 's'}`;
}

// ---------- Tabs: Shows, Posts, More ----------
const venueTabs = ['Shows', 'Posts', 'More'].map(name => ({
  name,
  tab: document.getElementById('venueTab' + name),
  panel: document.getElementById('venuePanel' + name)
}));

function selectTab(name) {
  venueTabs.forEach(t => {
    const on = t.name === name;
    t.tab.setAttribute('aria-selected', on ? 'true' : 'false');
    t.tab.tabIndex = on ? 0 : -1;
    t.panel.hidden = !on;
  });
  if (name === 'Posts') loadVenuePosts(); // loads the first time it's opened
}

venueTabs.forEach(t => {
  t.tab.addEventListener('click', () => selectTab(t.name));
  // Left/right arrows move between the tabs (wrapping around)
  t.tab.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const shown = venueTabs.filter(x => !x.tab.hidden);
    const next = shown[(shown.indexOf(t) + (e.key === 'ArrowRight' ? 1 : -1) + shown.length) % shown.length];
    selectTab(next.name);
    next.tab.focus();
  });
});

// ---------- "View on Map" modal ----------
// Google Maps only loads the first time it's opened, so visits that never open it don't count as map loads.
const MAPS_URL = 'https://maps.googleapis.com/maps/api/js?key=AIzaSyCS8ONBEUoe9Z3U7jjR3RKD_d-gYH4vIIs&callback=initMap&v=weekly&libraries=marker';
const mapModal = document.getElementById('venueMapModal');
const mapOpenButton = document.getElementById('venueMapOpen');
let mapStarted = false;

function openMapModal() {
  const address = document.getElementById('venueAddress').textContent.trim();
  document.getElementById('venueMapTitle').textContent = document.querySelector('#venueHero h1').textContent;
  document.getElementById('venueMapAddress').textContent = address;
  document.getElementById('venueDirections').href =
    'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(address);
  mapModal.hidden = false;
  document.body.classList.add('boardModalOpen');
  document.getElementById('venueMapTitle').focus({ preventScroll: true });
  loadMap();
}

function closeMapModal() {
  mapModal.hidden = true;
  document.body.classList.remove('boardModalOpen');
  mapOpenButton.focus({ preventScroll: true });
}

function loadMap() {
  if (mapStarted) return;
  mapStarted = true;
  document.getElementById('venueMap').replaceChildren();
  const script = document.createElement('script');
  script.src = MAPS_URL;
  script.async = true;
  script.onerror = () => {
    script.remove();
    mapFailed();
  };
  document.head.appendChild(script);
}

function mapFailed() {
  mapStarted = false; // opening the modal again retries
  document.getElementById('venueMap').replaceChildren(make('p', 'venueMapError', "The map couldn't load right now."));
}

// Google's loader calls this by name once its script has loaded (callback=initMap)
window.initMap = async function () {
  const mapEl = document.getElementById('venueMap');
  const position = { lat: parseFloat(mapEl.dataset.lat), lng: parseFloat(mapEl.dataset.lng) };
  try {
    const { Map } = await google.maps.importLibrary('maps');
    const { AdvancedMarkerElement } = await google.maps.importLibrary('marker');
    const map = new Map(mapEl, {
      center: position,
      zoom: 15,
      mapId: 'CRWDSRFR_VENUE_MAP',
      disableDefaultUI: true,
      zoomControl: true,
      gestureHandling: 'cooperative'
    });
    new AdvancedMarkerElement({ map, position, title: document.getElementById('venueMapTitle').textContent });
  } catch (e) {
    console.warn('venue-page.js: map failed', e);
    mapFailed();
  }
};

mapOpenButton.addEventListener('click', openMapModal);
mapModal.querySelector('.boardModalClose').addEventListener('click', closeMapModal);
mapModal.querySelector('.boardModalBackdrop').addEventListener('click', closeMapModal);
document.addEventListener('keydown', e => {
  if (mapModal.hidden) return;
  if (e.key === 'Escape') { closeMapModal(); return; }
  if (e.key !== 'Tab') return;
  // Keep Tab inside the modal: Close is first, Get Directions is last
  const first = mapModal.querySelector('.boardModalClose');
  const last = document.getElementById('venueDirections');
  const at = document.activeElement;
  if (e.shiftKey && (at === first || at.id === 'venueMapTitle')) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
});

// ---------- Hype button in the hero: same look and behavior as a profile's ----------
// Loads once accounts are ready, and again if someone signs in or out, so "Hyped" always
// matches whoever is signed in.
const venueHype = {
  button: document.getElementById('venueHype'),
  hyped: false,
  count: 0,
  busy: false,
  ready: null // promise of the latest load
};

function renderVenueHype() {
  const name = document.querySelector('#venueHero h1').textContent;
  document.getElementById('venueHypeLabel').textContent = venueHype.hyped ? 'Hyped' : 'Hype';
  document.getElementById('venueHypeCount').textContent = venueHype.count.toLocaleString();
  venueHype.button.classList.toggle('isActive', venueHype.hyped);
  venueHype.button.setAttribute('aria-pressed', venueHype.hyped ? 'true' : 'false');
  venueHype.button.setAttribute('aria-label', (venueHype.hyped ? 'Stop hyping ' : 'Hype ') + name);
}

function loadVenueHype() {
  const load = CrwdSocial.loadStats('venue', [venueId]).then(all => {
    if (venueHype.ready !== load) return; // someone signed in or out meanwhile
    venueHype.hyped = !!all[venueId].hyped;
    venueHype.count = Number(all[venueId].hypes) || 0;
    renderVenueHype();
  }).catch(e => console.warn('venue-page.js: could not load hypes', e));
  venueHype.ready = load;
}

async function toggleVenueHype() {
  if (!CrwdUI.requireSignIn() || venueHype.busy) return;
  venueHype.busy = true;
  await venueHype.ready; // clicked before we knew whether it's already hyped
  const was = venueHype.hyped;
  const set = hyped => {
    venueHype.count = Math.max(0, venueHype.count + (hyped ? 1 : -1));
    venueHype.hyped = hyped;
    renderVenueHype();
  };
  set(!was);

  const table = CrwdCore.sb.from('item_hypes');
  const { error } = await (was
    ? table.delete().eq('user_id', CrwdCore.user.id).eq('kind', 'venue').eq('item_id', venueId)
    : table.insert({ kind: 'venue', item_id: venueId }));
  venueHype.busy = false;

  if (error && error.code !== '23505') { // 23505 = already hyped, which is the state we wanted
    set(was);
    alert(CrwdCore.friendlyError(error).message);
  }
}

venueHype.button.addEventListener('click', toggleVenueHype);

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

// ---------- Posts tab: Board posts tagged with this venue ----------
// Same cards as a profile's Posts tab (js/profile.js), and the same post modal (js/crwd-post.js).
const POSTS_PER_PAGE = 20;
const POST_TYPE_LABEL = { shot: 'Shot', gallery: 'Gallery', discussion: 'Discussion' };
const postsBox = document.getElementById('venuePosts');
const postsMore = document.getElementById('venuePostsMore');
let postsReady = null;    // promise, set the first time the tab opens
let venuePosts = [];      // Board items, newest first
let postStats = {};       // post id → { hypes, comments, hyped }
let postsSort = 'recent'; // 'recent' | 'hyped' | 'commented' (always All Time)
let postsShown = POSTS_PER_PAGE;

function loadVenuePosts() {
  if (!postsReady) postsReady = fetchVenuePosts();
  return postsReady;
}

async function fetchVenuePosts() {
  postsMessage('Loading posts…');
  try {
    await CrwdCore.ready; // so "already hyped" reflects whoever is signed in
    venuePosts = await BoardMedia.fetchBoardMedia(venueId);
    if (venuePosts.length) postStats = await CrwdSocial.loadStats('post', venuePosts.map(p => p.id));
  } catch (e) {
    console.warn('venue-page.js: could not load Board posts', e);
    postsMessage("Posts couldn't load right now.");
    postsReady = null; // opening the tab again retries
    return;
  }
  if (!venuePosts.length) { postsMessage('No Board posts are tagged with this venue yet.'); return; }
  document.getElementById('venuePostsCount').textContent = countLabel(venuePosts.length, 'tagged post');
  document.getElementById('venuePostsSortWrap').hidden = venuePosts.length < 2; // nothing to sort
  renderPosts();
}

function postsMessage(text) {
  postsBox.replaceChildren(make('p', 'profileEmpty', text));
}

function statsFor(id) {
  return postStats[id] || { hypes: 0, comments: 0, hyped: false };
}

// Ties go to the newest post, like the Board's own sort
function sortedPosts() {
  const newest = (a, b) => new Date(b.createdAt) - new Date(a.createdAt);
  const field = { hyped: 'hypes', commented: 'comments' }[postsSort];
  return venuePosts.slice().sort((a, b) =>
    (field ? statsFor(b.id)[field] - statsFor(a.id)[field] : 0) || newest(a, b));
}

function renderPosts() {
  closePostMenu();
  const list = sortedPosts();
  postsBox.replaceChildren(...list.slice(0, postsShown).map(postCard));
  postsMore.hidden = list.length <= postsShown;
}

function postCard(post) {
  const card = make('article', 'profilePost');
  card.id = 'post-' + post.id;

  const head = make('div', 'profilePostHead');
  if (post.author && post.author.username) {
    const author = make('a', 'profilePostUser', '@' + post.author.username);
    author.href = CrwdCore.profileUrl(post.author.username);
    if (post.author.max_badge && window.CrwdUI && CrwdUI.maxBadge) author.appendChild(CrwdUI.maxBadge());
    head.appendChild(author);
  }
  const where = make('span', 'profilePostWhere');
  const time = make('time', 'profilePostDate',
    new Date(post.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }));
  time.dateTime = post.createdAt;
  where.append(time, postMenu(post));
  head.appendChild(where);
  card.appendChild(head);

  // Title opens the full post; so does clicking anywhere else on the card
  const title = make('button', 'profilePostTitle', post.title);
  title.type = 'button';
  card.appendChild(title);
  if (post.opener) card.appendChild(make('p', 'profilePostBody', post.opener));

  // A post with a cover shows just the cover; otherwise up to 4 of its photos/videos
  const media = post.media || [];
  const pictures = (post.hero ? [post.hero] : media)
    .map(m => m.thumbnail || (m.type === 'video' ? null : m.url))
    .filter(Boolean)
    .slice(0, 4);
  if (pictures.length) {
    const grid = make('div', 'profilePostMedia');
    grid.dataset.count = String(pictures.length);
    pictures.forEach(src => {
      const img = make('img');
      img.src = src;
      img.alt = '';
      img.loading = 'lazy';
      grid.appendChild(img);
    });
    if (media.length > 1) {
      const stack = make('span', 'boardTileStackBadge'); // more than one shot (board.css)
      stack.setAttribute('aria-hidden', 'true');
      grid.appendChild(stack);
    }
    card.appendChild(grid);
  }

  card.appendChild(make('div', 'profilePostFoot'));
  renderPostFoot(card, post);

  card.addEventListener('click', e => {
    if (!e.target.closest('a, .profilePostMore')) openPost(post); // the ⋮ menu does its own thing
  });
  return card;
}

// Post type on the left; hype + comment counts on the right (display only: open the post to use them)
function renderPostFoot(card, post) {
  const counts = make('span', 'profilePostCounts');
  const s = statsFor(post.id);
  [[s.hypes, 'iconHype', 'hype'], [s.comments, 'iconComment', 'comment']].forEach(([n, iconClass, word]) => {
    if (!(n > 0)) return;
    const badge = make('span', 'profilePostCount');
    badge.setAttribute('aria-label', `${n} ${word}${n === 1 ? '' : 's'}`);
    const icon = make('span', 'icon ' + iconClass);
    icon.setAttribute('aria-hidden', 'true');
    badge.append(icon, Number(n).toLocaleString());
    counts.appendChild(badge);
  });
  card.querySelector('.profilePostFoot')
    .replaceChildren(make('span', 'profilePostType', POST_TYPE_LABEL[post.postType] || 'Post'), counts);
}

// ---------- Post ⋮ menu: Share, plus Report on other people's posts (same as the post modal's) ----------
let openMenu = null; // { button, menu } of the menu that's open, if any

function postMenu(post) {
  const wrap = make('div', 'profilePostMore');
  const button = make('button', 'profilePostMoreButton');
  button.type = 'button';
  button.setAttribute('aria-label', 'Post options');
  button.setAttribute('aria-haspopup', 'true');
  button.setAttribute('aria-expanded', 'false');
  button.appendChild(make('span', 'icon iconKebab'));
  const menu = make('ul', 'profileMoreMenu profilePostMenu');
  menu.hidden = true;

  const item = (label, onClick, danger) => {
    const li = make('li');
    const b = make('button', 'profileMoreItem' + (danger ? ' isDanger' : ''), label);
    b.type = 'button';
    b.addEventListener('click', () => { closePostMenu(); onClick(); });
    li.appendChild(b);
    menu.appendChild(li);
  };
  item('Share Post', () => sharePost(post, button));
  const mine = CrwdCore.user && CrwdCore.user.id === post.authorId;
  if (!mine) {
    // Opens the report form, or sign-in first when signed out
    item('Report Post', () => CrwdSocial.openReport({
      type: 'post', id: post.id, who: post.author ? '@' + post.author.username : null
    }), true);
  }

  button.addEventListener('click', e => {
    const wasOpen = openMenu && openMenu.menu === menu;
    closePostMenu();
    if (wasOpen) return;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    button.classList.add('open');
    openMenu = { button, menu };
    if (e.detail === 0) menu.querySelector('button').focus({ preventScroll: true }); // keyboard users
  });
  wrap.append(button, menu);
  return wrap;
}

function closePostMenu(returnFocus = false) {
  if (!openMenu) return;
  const { button, menu } = openMenu;
  openMenu = null;
  menu.hidden = true;
  button.setAttribute('aria-expanded', 'false');
  button.classList.remove('open');
  if (returnFocus) button.focus({ preventScroll: true });
}

document.addEventListener('click', e => {
  if (openMenu && !openMenu.button.parentNode.contains(e.target)) closePostMenu();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closePostMenu(true);
});

// Shared links go to the Board, where the post always lives
function postLink(post) {
  return window.location.origin + '/board/#' + encodeURIComponent(post.id);
}

// Phones get the system share sheet; everything else copies the link
async function sharePost(post, button) {
  const url = postLink(post);
  if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: post.title, url }); } catch (e) { /* closed the sheet */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
  } catch (e) {
    window.prompt('Copy this link:', url);
    return;
  }
  const note = make('span', 'profilePostNote', 'Link copied');
  note.setAttribute('role', 'status');
  button.parentNode.appendChild(note);
  setTimeout(() => note.classList.add('isLeaving'), 1400);
  setTimeout(() => note.remove(), 1800);
}

async function openPost(post) {
  if (!window.CrwdPost) return;
  const [venueLookup, actsList, genres] = await Promise.all([
    BoardMedia.fetchVenueLookup(), BoardMedia.fetchActsList(), BoardMedia.fetchGenreMeta()
  ]);
  const list = sortedPosts(); // previous/next follow the order on the page
  CrwdPost.open({
    items: list.map(item => BoardMedia.withActs(item, actsList)),
    index: Math.max(0, list.indexOf(post)),
    context: { venueLookup, genreMeta: genres },
    getStats: statsFor,
    onStatsChange: (id, next) => {
      postStats[id] = next;
      const card = document.getElementById('post-' + id);
      if (card) renderPostFoot(card, venuePosts.find(p => p.id === id));
    },
    hashFor: item => '#post-' + item.id,
    shareUrl: postLink
  });
}

// Signed in or out: which posts you've hyped changes
async function refreshPostStats() {
  if (!venuePosts.length) return;
  postStats = await CrwdSocial.loadStats('post', venuePosts.map(p => p.id));
  renderPosts();
  if (window.CrwdPost && CrwdPost.refresh) CrwdPost.refresh();
}

// Signed out, the form opens sign-in instead. New posts wait for approval, so the list doesn't change.
document.getElementById('venueNewPost').addEventListener('click', () => {
  CrwdComposer.open({ destination: 'board', venueId: venueId });
});

document.getElementById('venuePostsSort').addEventListener('change', e => {
  postsSort = e.target.value;
  postsShown = POSTS_PER_PAGE;
  renderPosts();
});

postsMore.addEventListener('click', () => {
  const firstNew = postsShown;
  postsShown += POSTS_PER_PAGE;
  renderPosts();
  postsBox.children[firstNew].querySelector('.profilePostTitle').focus({ preventScroll: true });
});

// Page loaded with #post-<id> (e.g. Back from someone's profile): reopen that post
async function openLinkedPost() {
  const m = /^#post-([\w-]+)$/.exec(window.location.hash);
  if (!m) return;
  selectTab('Posts');
  await loadVenuePosts();
  const post = venuePosts.find(p => p.id === m[1]);
  if (post) openPost(post);
}

// The browser may restore an earlier sort choice on refresh; start from Most Recent every time
document.getElementById('venuePostsSort').value = postsSort;

// ---------- Accounts: last, because it uses everything above ----------
if (window.CrwdSocial && window.CrwdCore && CrwdCore.enabled) {
  document.body.classList.add('socialOn'); // holds the buttons' space while counts load
  venueHype.button.hidden = false;
  document.getElementById('venueNewPost').hidden = !window.CrwdComposer;
  // Signing in or out changes what you've hyped: refresh both the venue's button and the shows'
  CrwdCore.onChange(() => {
    loadVenueHype();
    showStats.clear(); // its "already hyped" flags belong to the previous user
    attachEventSocial();
    if (window.CrwdEvent) CrwdEvent.refresh();
    refreshPostStats();
  });
} else {
  document.getElementById('venueHypesStat').hidden = true; // accounts are off: no hypes to show
}

loadVenueEvents();
openLinkedPost();
