// acts.js
// Data layer + grid/jump-nav/modal rendering for /acts/ — the acts directory page.
//
// Data sources:
//   /data/acts.json   — object keyed by slug, each act:
//     { name, aliases[], genres[], links[{label,value}], exclude ('yes'|'no'), about[], aboutSource }
//     about and aboutSource are optional and work like the ones in venues.json. Acts with
//     an about get a More tab in their modal (formatting: see buildAbout)
//   /data/events.json — { venues: {id: venue}, events: [...] } (same shape events.js consumes)
//   /data/genres.json — { [genre]: { label, color } } (same file events.js consumes, for
//     genreLabel()/genreColor() parity with the calendar's chip colors)
//   Board posts — via window.BoardMedia (exposed by board.js, loaded before this
//     file on this page). board.js no-ops its own grid/modal rendering when #boardGrid isn't
//     present, so loading it here only exposes fetchBoardMedia/getCoverMedia/etc.
//
// Acts with exclude: "yes" are catch-all/generic entries (booking placeholders like
// "Event" or "Comedy") and are never listed here.
//
// Matching acts to shows: events only have free-text performers[].name / title, and
// performers[] is often empty, so an act matches a show when its name or one of its aliases
// is a listed performer or appears as a whole word in the title (case-insensitive). Short
// names (<=3 chars) have to be the entire title, to avoid noisy false positives.
//
// Matching acts to Board posts is by tag only (the post's act_ids), never by names in a
// title or caption.

(function () {
	const ACTS_URL = '/data/acts.json';
	const EVENTS_URL = '/data/events.json';
	const GENRES_URL = '/data/genres.json';

	const JUMP_GROUPS = ['0-9', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')];

	// Display label for a group — used by both the jump nav chip and its
	// matching section heading so the two always stay in sync. The group
	// key itself stays "0-9" everywhere else (anchors, actsByGroup, etc).
	function groupLabel(group) {
		return group === '0-9' ? '#' : group;
	}
	const MEDIA_COLLAPSED_LIMIT = 8; // 2 rows × 4 columns before "Show All"
	const FILTER_STORAGE_KEY = 'crwdsrfr_acts_filters';

	let genreMeta = {}; // populated from data/genres.json, same as events.js

	// All non-excluded acts, keyed by slug, sorted — populated once by loadActs()
	// and never mutated afterward. Filtering/search work off this master map;
	// they only ever narrow which slugs get grouped/rendered, never the
	// act objects themselves (so the modal always has the full act to show,
	// even though its tile only renders when the act passes the current filter).
	let allActsBySlug = {};
	let allActSlugsSorted = [];

	// Hype counts above zero, keyed by act slug — filled by loadActHypeCounts()
	// once accounts are ready, and kept current when someone hypes in the modal.
	let actHypeCounts = {};

	// Sort options in the menu next to the "All Acts by…" heading (first one is the default)
	const SORT_LABELS = { az: 'A–Z', soonest: 'Next Show Date' };
	let selectedSort = 'az';
	let sortDropdown = null; // set up on DOMContentLoaded
	let loaded = false; // true once acts.json/events.json are in

	// slug -> date of the act's next show ('YYYY-MM-DD'), or null. Filled in lazily the
	// first time the Soonest sort needs it; events don't change during a visit.
	const nextShowDates = new Map();

	let currentSearch = '';
	let searchTimer = null; // waits for a pause in typing before searching
	const selectedGenres = new Set();
	let onlyLocal = false;
	let onlyUpcoming = false;
	const expandedGroups = { genre: false };

	// --- Filter persistence --------------------------------------------------
	// Selected filters persist across visits; the search term itself does not
	// — same split events.js/board.js use for their own filters vs. search.

	function saveFiltersToStorage() {
		try {
			localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify({ genres: [...selectedGenres], local: onlyLocal, upcoming: onlyUpcoming, sort: selectedSort }));
		} catch (e) {
			// localStorage unavailable — filters simply won't persist this session
		}
	}

	function loadFiltersFromStorage() {
		try {
			const raw = localStorage.getItem(FILTER_STORAGE_KEY);
			if (!raw) return;
			const parsed = JSON.parse(raw);
			(parsed.genres || []).forEach(g => selectedGenres.add(g));
			onlyLocal = Boolean(parsed.local);
			onlyUpcoming = Boolean(parsed.upcoming);
			if (Object.prototype.hasOwnProperty.call(SORT_LABELS, parsed.sort)) {
				selectedSort = parsed.sort;
			}
		} catch (e) {
			// Corrupt or missing data — just start with no filters
		}
	}

	function actMatchesGenreFilters(act) {
		if (selectedGenres.size === 0) return true;
		return (act.genres || []).some(g => selectedGenres.has(g));
	}

	function actMatchesLocalFilter(act) {
		if (!onlyLocal) return true;
		return String(act.local).toLowerCase() === 'yes';
	}

	// Uses the same act<->event matching as the modal's Shows tab, so a tile
	// only passes when the modal would show something there. Dates come from the
	// nextShowDates cache, which applyFilters() fills before this runs.
	function actMatchesUpcomingFilter(slug) {
		if (!onlyUpcoming) return true;
		return nextShowDate(slug) !== null;
	}

	function actMatchesSearch(act, term) {
		if (term === '') return true;
		const needle = term.toLowerCase();
		if (act.name.toLowerCase().includes(needle)) return true;
		return (act.aliases || []).some(a => a.toLowerCase().includes(needle));
	}

	// --- Genre label/color (mirrors events.js exactly, for chip parity) -----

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

	function genreChipsHtml(genres) {
		if (!genres || genres.length === 0) return '';
		return genres.map(g => `
			<span class="genre-chip" style="--genre-color: ${genreColor(g)}">${genreLabel(g)}</span>
		`).join('');
	}

	// --- Sorting / grouping --------------------------------------------------

	function sortableName(name) {
		return String(name || '').replace(/^the\s+/i, '');
	}

	// Strips diacritics so "Gemütlichkeit" / "Bräts" bucket under G / B rather
	// than falling through to the 0-9 catch-all.
	function stripDiacritics(str) {
		return String(str || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
	}

	function jumpGroupFor(name) {
		const first = stripDiacritics(sortableName(name)).trim().charAt(0).toUpperCase();
		return /^[A-Z]$/.test(first) ? first : '0-9';
	}

	// --- Act <-> event / board-media matching --------------------------------

	function normalize(str) {
		return String(str || '').trim().toLowerCase();
	}

	function escapeRegex(str) {
		return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}

	function actNeedles(act) {
		return [act.name, ...(act.aliases || [])]
			.map(normalize)
			.filter(Boolean);
	}

	function textMatchesNeedle(text, needle) {
		if (!text) return false;
		const normalizedText = normalize(text);
		if (needle.length <= 3) return normalizedText === needle;
		if (!normalizedText.includes(needle)) return false; // cheap check first; building a regex is slow
		return new RegExp(`\\b${escapeRegex(needle)}\\b`, 'i').test(text);
	}

	function actMatchesEvent(needles, event) {
		const performerNames = (event.performers || []).map(p => normalize(p.name));
		return needles.some(needle => {
			if (performerNames.includes(needle)) return true;
			return textMatchesNeedle(event.title, needle);
		});
	}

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

	function formatEventDate(dateStr) {
		const [y, m, d] = dateStr.split('-').map(Number);
		return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
	}

	// Today's and later events, soonest first. Built once and reused for every act;
	// events don't change during a visit.
	let upcomingEvents = null;
	function getUpcomingEvents() {
		if (!eventsData) return [];
		if (!upcomingEvents) {
			const todayStr = toLocalDateStr(new Date());
			upcomingEvents = eventsData.events
				.filter(e => e.date >= todayStr)
				.sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
		}
		return upcomingEvents;
	}

	function upcomingEventsForAct(act) {
		const needles = actNeedles(act);
		return getUpcomingEvents().filter(e => actMatchesEvent(needles, e));
	}

	function nextShowDate(slug) {
		if (!nextShowDates.has(slug)) {
			const needles = actNeedles(allActsBySlug[slug]);
			// Already in date order, so the first match is the next show
			const next = getUpcomingEvents().find(e => actMatchesEvent(needles, e));
			nextShowDates.set(slug, next ? next.date : null);
		}
		return nextShowDates.get(slug);
	}

	// Looks up every act's next show in short bursts, handing control back to the
	// browser in between so the page can still fade in, scroll and take clicks.
	// Stops early once isCurrent() is false; dates found so far stay cached.
	async function loadNextShowDates(isCurrent) {
		let burstStart = performance.now();
		for (const slug of allActSlugsSorted) {
			nextShowDate(slug);
			if (performance.now() - burstStart > 10) {
				await new Promise(resolve => setTimeout(resolve, 0));
				if (!isCurrent()) return;
				burstStart = performance.now();
			}
		}
	}

	// Group heading for the Soonest sort: "Sat, Dec 20" (year added when it isn't this year)
	function groupDateLabel(dateStr) {
		const [y, m, d] = dateStr.split('-').map(Number);
		const opts = { weekday: 'short', month: 'short', day: 'numeric' };
		if (y !== new Date().getFullYear()) opts.year = 'numeric';
		return new Date(y, m - 1, d).toLocaleDateString('en-US', opts);
	}

	// Every Board post tagged with this act, newest first
	async function taggedPostsForAct(slug) {
		if (!window.BoardMedia) return [];
		try {
			const posts = await window.BoardMedia.fetchBoardMedia();
			return posts.filter(post => post.actIds.includes(slug));
		} catch (e) {
			console.warn('acts.js: could not load Board posts', e);
			return [];
		}
	}

	// --- Rendering: jump nav --------------------------------------------------

	// groups: the A–Z list from groupFilteredActs()
	function renderJumpNav(groups) {
		const nav = document.getElementById('actsJumpNav');
		const present = new Set(groups.map(g => g.key));
		nav.innerHTML = JUMP_GROUPS.map(group => {
			const label = groupLabel(group);
			const hasActs = present.has(group);
			return hasActs
				? `<a class="jumpChip" href="#actsGroup-${encodeURIComponent(group)}">${label}</a>`
				: `<span class="jumpChip jumpChip-disabled" aria-disabled="true">${label}</span>`;
		}).join('');
	}

	// --- Rendering: act list ---------------------------------------------------

	function actTileHtml(slug, act) {
		return `
			<button type="button" class="actTile" data-slug="${slug}">
				<span class="actTileName">${act.name}</span>
				<span class="actGenres">${genreChipsHtml(act.genres)}</span>
				${tileHypesHtml(slug)}
			</button>`;
	}

	// Display-only hype count at the bottom of a tile; nothing at all at zero
	function tileHypesHtml(slug) {
		const n = actHypeCounts[slug] || 0;
		if (n === 0) return '';
		return `<span class="actTileHypes" aria-label="${n} hype${n === 1 ? '' : 's'}"><span class="icon iconHype" aria-hidden="true"></span>${n.toLocaleString()}</span>`;
	}

	// Updates the counts on tiles already on the page (all of them, or one act's)
	function refreshTileHypes(onlySlug) {
		const selector = onlySlug ? `.actTile[data-slug="${CSS.escape(onlySlug)}"]` : '.actTile';
		document.querySelectorAll(selector).forEach(tile => {
			tile.querySelector('.actTileHypes')?.remove();
			const html = tileHypesHtml(tile.dataset.slug);
			if (html) tile.insertAdjacentHTML('beforeend', html);
		});
	}

	function socialReady() {
		return !!(window.CrwdSocial && window.CrwdCore && CrwdCore.enabled);
	}

	async function loadActHypeCounts() {
		if (!socialReady()) return;
		actHypeCounts = await CrwdSocial.loadAllHypeCounts('act');
		refreshTileHypes();
	}

	// groups (from groupFilteredActs) hold only the slugs currently passing
	// search/filter; the act objects always come from the master allActsBySlug map.
	function renderActsList(groups) {
		const container = document.getElementById('actsList');
		container.innerHTML = '';

		groups.forEach(group => {
			const section = document.createElement('div');
			section.className = 'actsGroup';
			section.innerHTML = `
				<div class="actsAnchor" id="actsGroup-${encodeURIComponent(group.key)}"></div>
				<h2 class="dateSeparator">${group.label}</h2>
				<div class="actsGrid">
					${group.slugs.map(slug => actTileHtml(slug, allActsBySlug[slug])).join('')}
				</div>
				<p class="actsBackToTop"><a aria-label="Back to top of page" href="#top"><small>Back to Top</small></a></p>`;
			container.appendChild(section);
		});

		container.querySelectorAll('.actTile').forEach(tile => {
			tile.addEventListener('click', () => openActModal(allActsBySlug[tile.dataset.slug], tile.dataset.slug));
		});
	}

	// --- Search + filter application ------------------------------------------

	function updateSubHead() {
		const subHeadEl = document.getElementById('actsSubHead');
		const term = currentSearch.trim();
		const sortLabel = SORT_LABELS[selectedSort];
		subHeadEl.textContent = term === ''
			? `All Acts by ${sortLabel}:`
			: `All Acts including "${term}" by ${sortLabel}:`;
	}

	// The groups to render, in order: [{ key, label, slugs }]
	//   A–Z:     one group per letter (0-9 first), keyed like the jump nav
	//   Soonest: one group per next-show date, soonest first, then
	//            "No upcoming shows" last. Within every group acts stay A–Z,
	//            because `matching` keeps allActSlugsSorted's order.
	function groupFilteredActs() {
		const term = currentSearch.trim();
		const matching = allActSlugsSorted.filter(slug => {
			const act = allActsBySlug[slug];
			return actMatchesSearch(act, term)
				&& actMatchesGenreFilters(act)
				&& actMatchesLocalFilter(act)
				&& actMatchesUpcomingFilter(slug);
		});

		if (selectedSort === 'soonest') {
			const byDate = {};
			const noShows = [];
			matching.forEach(slug => {
				const date = nextShowDate(slug);
				if (date) (byDate[date] = byDate[date] || []).push(slug);
				else noShows.push(slug);
			});
			// 'YYYY-MM-DD' strings sort chronologically as plain text
			const groups = Object.keys(byDate).sort().map(date => ({ key: date, label: groupDateLabel(date), slugs: byDate[date] }));
			if (noShows.length) groups.push({ key: 'none', label: 'No upcoming shows', slugs: noShows });
			return groups;
		}

		const byLetter = {};
		matching.forEach(slug => {
			const g = jumpGroupFor(allActsBySlug[slug].name);
			(byLetter[g] = byLetter[g] || []).push(slug);
		});
		return JUMP_GROUPS.filter(g => byLetter[g]).map(g => ({ key: g, label: groupLabel(g), slugs: byLetter[g] }));
	}

	let filterRun = 0; // goes up with each applyFilters() call, so an older run knows to stop

	function applyFilters() {
		clearTimeout(searchTimer); // this run already covers any search still waiting
		const run = ++filterRun;
		const isCurrent = () => run === filterRun;
		updateSubHead();

		const container = document.getElementById('actsList');
		const emptyMsg = document.getElementById('actsEmpty');
		const loadingMsg = document.getElementById('actsLoading');

		// Swap the results out for the "Tuning up..." message right away —
		// synchronous with whatever triggered this (a checkbox's checked
		// state, a chip's active class, etc.) — so it's what's visible while
		// the filtering pass runs, not a frozen list.
		// stop(true, true) finishes any fade still running, so fades can't pile up.
		$(container).stop(true, true).hide();
		emptyMsg.hidden = true;
		loadingMsg.hidden = false;
		// The letter jump nav only makes sense for A–Z
		document.getElementById('actsJumpNav').hidden = selectedSort !== 'az';

		// Two nested rAFs wait for a real paint, so the loading message (and the
		// checkbox or chip that was clicked) shows before any filtering starts.
		requestAnimationFrame(() => {
			requestAnimationFrame(async () => {
				// The show-date sort and filter need every act's next show
				if (selectedSort === 'soonest' || onlyUpcoming) await loadNextShowDates(isCurrent);
				if (!isCurrent()) return; // a newer search, filter or sort has taken over

				const groups = groupFilteredActs();
				const totalMatches = groups.reduce((n, g) => n + g.slugs.length, 0);

				if (selectedSort === 'az') renderJumpNav(groups);
				renderActsList(groups);

				loadingMsg.hidden = true;
				emptyMsg.hidden = totalMatches > 0;
				$(container).fadeIn(150);
			});
		});
	}

	function resetSearch() {
		const input = document.getElementById('actsSearch');
		input.value = '';
		currentSearch = '';
		document.getElementById('actsSearchWrapper').classList.remove('hasValue');
		applyFilters();
		input.focus();
	}

	function refreshFilterUI() {
		saveFiltersToStorage();
		buildActsFilterChips();
		renderActiveFilters();
		applyFilters();
	}

	// --- Filter chips -----------------------------------------------------

	// Only offers chips for genres actually used by at least one (non-excluded)
	// act — same reasoning board.js uses for its own venue filter options.
	function buildActsFilterChips() {
		const genreWrap = document.getElementById('actsGenreFilters');
		const genres = [...new Set(Object.values(allActsBySlug).flatMap(a => a.genres || []))].sort();

		genreWrap.innerHTML = genres.map(g => `
			<button type="button" class="chip ${selectedGenres.has(g) ? 'active' : ''}" data-filter="genre" data-value="${g}" style="--genre-color: ${genreColor(g)}">${genreLabel(g)}</button>
		`).join('');

		genreWrap.querySelectorAll('.chip').forEach(chip => {
			chip.addEventListener('click', () => {
				const value = chip.dataset.value;
				if (selectedGenres.has(value)) selectedGenres.delete(value); else selectedGenres.add(value);
				refreshFilterUI();
			});
		});

		collapseChipRow(genreWrap, 'genre');
	}

	// Mirrors board.js's collapseChipRow exactly: collapses a chip row down to
	// two lines with a "Show All" toggle once it would otherwise wrap further,
	// re-measuring only once the panel has real layout (called after it's shown).
	function collapseChipRow(wrap, groupKey) {
		wrap.querySelectorAll('.chip-show-all').forEach(el => el.remove());
		const chips = [...wrap.querySelectorAll('.chip')];
		chips.forEach(c => (c.style.display = ''));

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
			chips.slice(lineThreeStart).forEach(c => (c.style.display = 'none'));
			toggleBtn.textContent = 'Show All';
			toggleBtn.addEventListener('click', () => {
				expandedGroups[groupKey] = true;
				collapseChipRow(wrap, groupKey);
			});
		}

		wrap.appendChild(toggleBtn);
	}

	function renderActiveFilters() {
		const wrapper = document.getElementById('actsActiveFiltersWrapper');
		const chipsWrap = document.getElementById('actsActiveFilters');

		if (selectedGenres.size === 0 && !onlyLocal && !onlyUpcoming) {
			wrapper.style.display = 'none';
			chipsWrap.innerHTML = '';
			return;
		}

		const genreChips = [...selectedGenres].map(g => `
			<button type="button" class="chip active-chip" data-value="${g}">${genreLabel(g)} <span class="chip-remove">&times;</span></button>
		`).join('');

		const localChip = onlyLocal
			? `<button type="button" class="chip active-chip" data-local="true">Local Only <span class="chip-remove">&times;</span></button>`
			: '';

		const upcomingChip = onlyUpcoming
			? `<button type="button" class="chip active-chip" data-upcoming="true">Upcoming Shows Only <span class="chip-remove">&times;</span></button>`
			: '';

		wrapper.style.display = 'flex';
		chipsWrap.innerHTML = genreChips + localChip + upcomingChip + `<button type="button" class="chip chip-reset" id="actsResetAllFilters">Reset</button>`;

		chipsWrap.querySelectorAll('.active-chip').forEach(chip => {
			chip.addEventListener('click', () => {
				if (chip.dataset.local) {
					onlyLocal = false;
					document.getElementById('actsLocalFilter').checked = false;
				} else if (chip.dataset.upcoming) {
					onlyUpcoming = false;
					document.getElementById('actsUpcomingFilter').checked = false;
				} else {
					selectedGenres.delete(chip.dataset.value);
				}
				refreshFilterUI();
			});
		});

		document.getElementById('actsResetAllFilters').addEventListener('click', () => {
			selectedGenres.clear();
			onlyLocal = false;
			onlyUpcoming = false;
			document.getElementById('actsLocalFilter').checked = false;
			document.getElementById('actsUpcomingFilter').checked = false;
			refreshFilterUI();
		});
	}

	// --- Modal -----------------------------------------------------------------

	const modal = document.getElementById('actModal');
	const modalTitle = document.getElementById('actModalTitle');
	const modalGenres = document.getElementById('actModalGenres');
	const modalLinks = document.getElementById('actModalLinks');
	const modalHype = document.getElementById('actModalHype');
	const modalDetails = document.getElementById('actModalDetails');
	const modalTabs = [...document.querySelectorAll('#actModalTabs [role="tab"]')];
	const modalMoreTab = document.getElementById('actModalTabMore');
	const modalAbout = document.getElementById('actModalAbout');
	const modalAboutSource = document.getElementById('actModalAboutSource');
	const modalContent = modal.querySelector('.actModalContent');
	const modalPostsPanel = document.getElementById('actModalPosts');
	const modalShowCount = document.getElementById('actModalShowCount');
	const modalEventsList = document.getElementById('actModalEvents');
	const modalMediaGrid = document.getElementById('actModalMedia');
	const modalMediaToggle = document.getElementById('actModalMediaToggle');
	let activeModalAct = null;
	let activeModalSlug = null;

	// Shows one tab's panel (its aria-controls) and hides the others
	function selectModalTab(selected) {
		modalTabs.forEach(tab => {
			const isSelected = tab === selected;
			tab.setAttribute('aria-selected', String(isSelected));
			tab.tabIndex = isSelected ? 0 : -1; // Tab reaches the current tab only; arrow keys move between them
			document.getElementById(tab.getAttribute('aria-controls')).hidden = !isSelected;
		});
	}

	// Runs change(), then glides the modal from its old height to its new one. The modal is
	// centered, so without this it jumps whenever its content gets taller or shorter.
	let heightAnimation = null;
	function animateModalHeight(change) {
		const from = modalContent.offsetHeight; // mid-glide, this is wherever it's got to
		if (heightAnimation) heightAnimation.cancel();
		change();
		const to = modalContent.offsetHeight;
		if (from === to || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

		// No scrollbar flashing up on the way to a height that doesn't need one
		const overflowY = modalContent.scrollHeight > modalContent.clientHeight ? 'auto' : 'hidden';
		heightAnimation = modalContent.animate(
			[{ height: from + 'px', overflowY }, { height: to + 'px', overflowY }],
			{ duration: 250, easing: 'ease' }
		);
	}

	// Switching tabs in an open modal: the height glides while the new panel fades in (acts.css)
	function switchModalTab(tab) {
		if (tab.getAttribute('aria-selected') === 'true') return;
		animateModalHeight(() => selectModalTab(tab));
	}

	modalTabs.forEach(tab => {
		tab.addEventListener('click', () => switchModalTab(tab));
		tab.addEventListener('keydown', (e) => {
			const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
			if (!step) return;
			e.preventDefault();
			const shown = modalTabs.filter(t => !t.hidden); // skips More when it's hidden
			const next = shown[(shown.indexOf(tab) + step + shown.length) % shown.length];
			switchModalTab(next);
			next.focus({ preventScroll: true });
		});
	});

	function setMediaExpanded(expanded) {
		modalMediaGrid.classList.toggle('expanded', expanded);
		modalMediaToggle.textContent = expanded ? 'Show Less' : 'Show All';
		modalMediaToggle.setAttribute('aria-expanded', String(expanded));
	}

	modalMediaToggle.addEventListener('click', () => {
		const expanding = !modalMediaGrid.classList.contains('expanded');
		setMediaExpanded(expanding);
		// On collapse, keep the toggle in view so the modal doesn't leave you scrolled into empty space
		if (!expanding) modalMediaToggle.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	});

	let eventsData = null;

	function linksHtml(links) {
		if (!links || links.length === 0) return '';
		return links.map(link => `
			<a class="actLink" href="${link.value}" target="_blank" rel="noopener">${link.label}</a>
		`).join('<span class="actLinkSep"> · </span>');
	}

	// The dark panel under the title. Each row hides when the act has nothing for it,
	// and the panel hides when no rows are left. New details get filled in here.
	function renderModalDetails(act) {
		modalLinks.innerHTML = linksHtml(act.links);

		const rows = [...modalDetails.querySelectorAll('.boardModalDetail')];
		rows.forEach(row => { row.hidden = row.querySelector('dd').textContent.trim() === ''; });
		modalDetails.hidden = rows.every(row => row.hidden);
	}

	// about lines → paragraphs and bullet lists, same rules as announcements (announcements.js):
	// **bold**, *emphasis* (teal), "- " starts a bullet, an empty line starts a new paragraph.
	// Built from text nodes, so any HTML in the file shows up as plain text.
	function buildAbout(about) {
		const box = document.createDocumentFragment();
		let block = null; // the <p> or <ul> being filled
		[].concat(about || []).join('\n').split('\n').forEach(line => {
			const text = line.trim();
			if (!text) { block = null; return; }
			const bullet = text.startsWith('- ');
			const tag = bullet ? 'UL' : 'P';
			if (!block || block.tagName !== tag) block = box.appendChild(document.createElement(tag));
			else if (!bullet) block.appendChild(document.createElement('br'));
			addFormattedText(bullet ? block.appendChild(document.createElement('li')) : block, bullet ? text.slice(2) : text);
		});
		return box;
	}

	function addFormattedText(node, text) {
		text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/).forEach(part => {
			const match = /^(\*\*?)([^*]+)\1$/.exec(part);
			if (!match) { node.append(part); return; }
			const styled = document.createElement(match[1] === '**' ? 'strong' : 'em');
			styled.textContent = match[2];
			node.appendChild(styled);
		});
	}

	// Fills the More tab, and shows it only for acts with an about in acts.json
	function renderModalAbout(act) {
		modalAbout.replaceChildren(buildAbout(act.about));
		modalMoreTab.hidden = modalAbout.childElementCount === 0;

		// "Source: grogshop.gs"
		let source = null;
		try { source = new URL(act.aboutSource); } catch (e) { /* none, or not a full address */ }
		modalAboutSource.hidden = !source;
		if (source) {
			modalAboutSource.href = source.href;
			modalAboutSource.textContent = 'Source: ' + source.hostname.replace(/^www\./, '');
		}
	}

	function eventItemHtml(event) {
		const venue = eventsData?.venues?.[event.venueId];
		const venueName = venue?.name || '';
		const venueHtml = venueName
			? `<a href="/venues/${escapeHtml(event.venueId)}/" target="_blank" rel="noopener">${escapeHtml(venueName)}</a>`
			: '';
		const timeDisplay = formatTime(event.time);
		// Opens the calendar on that show's date with its modal open (events.js reads ?show=).
		// The link to the venue's own page is in that modal.
		const titleHtml = `<a href="/?show=${encodeURIComponent(event.id)}" target="_blank" rel="noopener">${escapeHtml(event.title)}</a>`;

		// Details on the left; the show's hype button goes on the right (mountEventHypes)
		return `
			<li class="actModalEvent" data-event-id="${escapeHtml(event.id)}">
				<div class="actModalEventInfo">
					<span class="actModalEventTitle">${titleHtml}</span>
					<span class="actModalEventDate">${formatEventDate(event.date)}${timeDisplay ? ' · ' + timeDisplay : ''}</span>
					<span class="actModalEventVenue">at ${venueHtml}</span>
				</div>
			</li>`;
	}

	// Board titles and captions are written by members, and show details are scraped
	// from venue sites, so both are escaped before going into HTML
	function escapeHtml(str) {
		return String(str ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
	}

	// One tile per post: its cover image, or its title when it has none (discussions).
	// Opens the post on the Board (board.js reads /board/#<id>).
	function postTileHtml(post, isOverflow) {
		const cover = window.BoardMedia.getCoverMedia(post);
		const title = escapeHtml(post.title);
		const overflowClass = isOverflow ? ' isOverflow' : '';
		const link = `href="/board/#${encodeURIComponent(post.id)}" target="_blank" rel="noopener" title="${title}"`;

		if (!cover) {
			return `
				<a class="actModalMediaThumb isDiscussion${overflowClass}" ${link}>
					<span class="actModalMediaTitle">${title}</span>
					<span class="actModalMediaType">Discussion</span>
				</a>`;
		}

		// A video without a preview image is a black tile with the play icon
		return `
			<a class="actModalMediaThumb${overflowClass}" ${link} aria-label="${title}">
				${cover.thumbnail ? `<img src="${escapeHtml(cover.thumbnail)}" alt="" loading="lazy">` : ''}
				${cover.type === 'video' ? '<span class="actModalMediaPlay"></span>' : ''}
			</a>`;
	}

	// Hype button, top right of the modal. Loads this act's count and whether
	// you've hyped it, then keeps the tile's count in step with clicks.
	async function mountModalHype(act, slug) {
		modalHype.replaceChildren();
		if (!socialReady() || !slug) return;
		await CrwdCore.ready;
		const stats = (await CrwdSocial.loadStats('act', [slug]))[slug];
		if (activeModalAct !== act) return; // another act was opened meanwhile
		modalHype.replaceChildren(CrwdSocial.hypeButton({
			type: 'act',
			id: slug,
			hypes: stats.hypes,
			hyped: stats.hyped,
			large: true,
			onChange: state => {
				if (state.hypes > 0) actHypeCounts[slug] = state.hypes; else delete actHypeCounts[slug];
				refreshTileHypes(slug);
			}
		}));
	}

	// A hype button on each upcoming show, same as the calendar's (hype it without leaving the modal)
	async function mountEventHypes(act, events) {
		if (!socialReady() || !events.length) return;
		await CrwdCore.ready;
		const stats = await CrwdSocial.loadStats('event', events.map(e => e.id));
		if (activeModalAct !== act) return; // another act was opened meanwhile
		modalEventsList.querySelectorAll('.actModalEvent[data-event-id]').forEach(li => {
			const event = events.find(e => e.id === li.dataset.eventId);
			if (!event) return;
			const s = stats[event.id] || {};
			const wrap = document.createElement('div');
			wrap.className = 'actModalEventHype';
			wrap.appendChild(CrwdSocial.hypeButton({ type: 'event', id: event.id, hypes: s.hypes || 0, hyped: !!s.hyped }));
			li.appendChild(wrap);
		});
	}

	async function openActModal(act, slug) {
		if (!act) return;
		activeModalAct = act;
		activeModalSlug = slug;

		modalTitle.textContent = act.name;
		modalGenres.innerHTML = genreChipsHtml(act.genres);
		renderModalDetails(act);
		mountModalHype(act, slug);

		// Shows and Posts are always there, with a message when they're empty.
		// More only appears for acts with an "about" in acts.json.
		renderModalAbout(act);
		selectModalTab(modalTabs[0]); // every act opens on Shows

		const upcoming = upcomingEventsForAct(act);
		modalEventsList.innerHTML = upcoming.length > 0
			? upcoming.map(eventItemHtml).join('')
			: '<li class="actModalEmptyMsg">No upcoming shows.</li>';
		modalShowCount.textContent = `${upcoming.length} upcoming show${upcoming.length === 1 ? '' : 's'}`;
		modalShowCount.hidden = upcoming.length === 0; // the empty message already says it
		mountEventHypes(act, upcoming);

		// Posts load async — fill the Posts tab with a loading message first,
		// then fill it in once it resolves rather than delaying the whole
		// modal on it.
		modalMediaGrid.innerHTML = '<p class="actModalEmptyMsg">Loading posts…</p>';
		modalMediaToggle.hidden = true;
		setMediaExpanded(false);

		modal.hidden = false;
		document.body.classList.add('boardModalOpen');

		const posts = await taggedPostsForAct(slug);
		// Guard: if a different act's modal was opened while this one was loading, don't overwrite it
		if (activeModalAct !== act) return;

		const showPosts = () => {
			modalMediaGrid.innerHTML = posts.length > 0
				? posts.map((post, i) => postTileHtml(post, i >= MEDIA_COLLAPSED_LIMIT)).join('')
				: '<p class="actModalEmptyMsg">No posts yet.</p>';
			modalMediaToggle.hidden = posts.length <= MEDIA_COLLAPSED_LIMIT;
		};
		// Already on the Posts tab (slow connection): the modal grows, so glide that too
		if (modalPostsPanel.hidden) showPosts(); else animateModalHeight(showPosts);
	}

	function closeActModal() {
		modal.hidden = true;
		document.body.classList.remove('boardModalOpen');
		// Drop a /acts/#slug link's hash so a refresh doesn't reopen it
		if (activeModalSlug && decodeURIComponent(window.location.hash.slice(1)) === activeModalSlug) {
			history.replaceState(null, '', window.location.pathname + window.location.search);
		}
	}

	// /acts/#<slug> (e.g. from a profile's Hyped list) opens that act's modal
	function openActFromHash() {
		let slug = '';
		try { slug = decodeURIComponent(window.location.hash.slice(1)); } catch (e) { return; }
		if (slug && allActsBySlug[slug]) openActModal(allActsBySlug[slug], slug);
	}

	modal.addEventListener('click', (e) => {
		if (e.target.closest('[data-actclose]')) closeActModal();
	});

	document.addEventListener('keydown', (e) => {
		// Leave the act modal open when Escape is closing the sign-in modal on top of it
		if (document.documentElement.classList.contains('crwdModalOpen')) return;
		if (!modal.hidden && e.key === 'Escape') closeActModal();
	});

	// --- Init --------------------------------------------------------------

	async function loadActs() {
		const loadingMsg = document.getElementById('actsLoading');
		const emptyMsg = document.getElementById('actsEmpty');

		try {
			const [actsRes, eventsRes, genresRes] = await Promise.all([
				fetch(ACTS_URL, { cache: 'no-store' }),
				fetch(EVENTS_URL, { cache: 'no-store' }),
				fetch(GENRES_URL, { cache: 'no-store' }),
			]);

			const actsData = await actsRes.json();
			eventsData = await eventsRes.json();
			try {
				genreMeta = await genresRes.json();
			} catch (e) {
				genreMeta = {};
			}

			allActsBySlug = {};
			allActSlugsSorted = Object.entries(actsData)
				.filter(([, act]) => String(act.exclude).toLowerCase() !== 'yes')
				.sort(([, a], [, b]) => sortableName(a.name).localeCompare(sortableName(b.name)))
				.map(([slug, act]) => {
					allActsBySlug[slug] = act;
					return slug;
				});

			loadingMsg.hidden = true;

			if (allActSlugsSorted.length === 0) {
				emptyMsg.hidden = false;
				return;
			}

			loadFiltersFromStorage();
			loaded = true;
			if (sortDropdown) sortDropdown.mark(); // tick the saved sort in the menu
			document.getElementById('actsLocalFilter').checked = onlyLocal;
			document.getElementById('actsUpcomingFilter').checked = onlyUpcoming;
			buildActsFilterChips();
			renderActiveFilters();
			applyFilters();
			openActFromHash();
			loadActHypeCounts();

			// Signing in or out changes whether you've hyped the open act
			if (socialReady()) {
				CrwdCore.onChange(() => {
					if (!modal.hidden && activeModalAct) mountModalHype(activeModalAct, activeModalSlug);
				});
			}
		} catch (err) {
			console.error('acts.js: failed to load acts', err);
			loadingMsg.textContent = "Couldn't load the acts list — try refreshing.";
		}
	}

	// --- Search + filter toggle wiring --------------------------------------

	document.addEventListener('DOMContentLoaded', function () {
		const searchInput = document.getElementById('actsSearch');
		const searchWrapper = document.getElementById('actsSearchWrapper');

		searchInput.addEventListener('input', function () {
			currentSearch = this.value;
			searchWrapper.classList.toggle('hasValue', currentSearch.trim() !== '');
			clearTimeout(searchTimer);
			searchTimer = setTimeout(applyFilters, 150);
		});

		searchInput.addEventListener('keydown', function (e) {
			if (e.key === 'Enter') {
				e.preventDefault();
				this.blur(); // dismisses the mobile keyboard
			}
		});

		document.getElementById('actsSearchGo').addEventListener('click', () => applyFilters());
		document.getElementById('actsSearchReset').addEventListener('click', resetSearch);

		document.getElementById('actsFilterToggle').addEventListener('click', function () {
			const panel = document.getElementById('actsFilters');
			const isOpen = panel.style.display !== 'none';
			panel.style.display = isOpen ? 'none' : 'flex';
			this.classList.toggle('active', !isOpen);
			if (!isOpen) buildActsFilterChips(); // re-measure now that the panel has real layout
		});

		document.getElementById('actsLocalFilter').addEventListener('change', function () {
			onlyLocal = this.checked;
			refreshFilterUI();
		});

		document.getElementById('actsUpcomingFilter').addEventListener('change', function () {
			onlyUpcoming = this.checked;
			refreshFilterUI();
		});

		// Sort menu next to the heading — the same yellow pop-up as the Board's (board.js)
		const sortWrap = document.getElementById('actsSort');
		const sortButton = document.getElementById('actsSortButton');
		const sortMenu = document.getElementById('actsSortMenu');
		if (window.BoardMedia?.dropdownMenu && sortWrap && sortButton && sortMenu) {
			sortDropdown = window.BoardMedia.dropdownMenu(sortWrap, sortButton, sortMenu, 'sort', () => selectedSort, (value) => {
				selectedSort = value;
				saveFiltersToStorage();
				if (loaded) applyFilters();
			});
		}

		// The site-wide smooth-scroll handler in <head> binds directly to
		// `$("a")` at DOMContentLoaded — it only catches links that already
		// exist in the DOM at that moment. The jump nav chips and each
		// group's "Back to Top" link are injected later by applyFilters(),
		// so they'd otherwise fall back to an instant native anchor jump.
		// This delegates the exact same animation from a static ancestor
		// (#actsContent/#actsSpace, both present at load time) so it still
		// catches those links no matter when they're added or re-rendered.
		$('#actsContent, #actsSpace').on('click', '#actsJumpNav a, .actsBackToTop a', function (event) {
			event.preventDefault();
			const hash = this.hash;
			$('html, body').animate({
				scrollTop: $(hash).offset().top
			}, 650, function () {
				window.location.hash = hash;
			});
		});

		loadActs();
	});
})();
