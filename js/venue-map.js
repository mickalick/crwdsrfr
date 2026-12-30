// venue-map.js
// Venues index page: search + filters (Type, Area) over a List view or a Map view.
//
// Data: /data/venues.json (the same file fetch-events.js reads).
// Behavior mirrors the Board (board.js) so the two pages feel the same:
//   - search matches venue name or area, and resets each visit
//   - Type/Area chips union together (a venue matches ANY selected chip)
//   - selected filters persist to localStorage
//   - the List/Map choice persists to localStorage
//
// The Google Maps script is only loaded the first time Map view is shown, so
// visitors who stay in List view never load it (and a map never gets built
// inside a hidden container, which renders badly).

(function () {
	const VENUES_URL = '/data/venues.json';
	const FILTER_STORAGE_KEY = 'crwdsrfr_venue_filters';
	const VIEW_STORAGE_KEY = 'crwdsrfr_venue_view';
	const MAPS_SRC = 'https://maps.googleapis.com/maps/api/js?key=AIzaSyCS8ONBEUoe9Z3U7jjR3RKD_d-gYH4vIIs&callback=crwdVenueMapReady&v=weekly&libraries=marker';
	const DEFAULT_CENTER = { lat: 41.4993, lng: -81.6944 };
	const DEFAULT_ZOOM = 9;
	const SELECTED_ZOOM = 14;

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

	// --- Elements -------------------------------------------------------------

	const searchInput = document.getElementById('venueSearch');
	const searchWrapper = document.getElementById('venueSearchWrapper');
	const filterToggle = document.getElementById('venueFilterToggle');
	const filterPanel = document.getElementById('venueFilters');
	const subHeadEl = document.getElementById('venueSubHead');
	const viewToggle = document.getElementById('venueViewToggle');
	const resultsEl = document.getElementById('venueResults');
	const listEl = document.getElementById('venueIndexList');
	const emptyMsg = document.getElementById('venueEmpty');
	const mapWrap = document.getElementById('venueMap');
	const mapEl = document.getElementById('map');

	if (!listEl) return;

	// --- State ----------------------------------------------------------------

	let venues = [];
	let filteredVenues = [];
	let loaded = false;
	let currentSearch = '';
	let searchTimer = null; // waits for a pause in typing before searching
	const selectedTypes = new Set();
	const selectedAreas = new Set();
	const expandedGroups = { type: false, area: false };
	let selectedView = 'list'; // 'list' | 'map'

	// Map state (all null until Map view is first opened)
	let map = null;
	let infoWindow = null;
	let mapReady = null; // promise while the map is being built
	const markers = {};
	let activeVenueId = null;
	let panAnimationId = null;
	let currentCenter = null; // our own source of truth while animating, avoids querying a lagging map

	// --- Helpers --------------------------------------------------------------

	// Venue names like "Rock & Roll Hall of Fame" go into innerHTML
	function esc(str) {
		return String(str == null ? '' : str)
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
	}

	// Ignore a leading "The " when alphabetizing, so "The Agora" sorts under A
	function sortableName(name) {
		return String(name || '').replace(/^the\s+/i, '');
	}

	function typeLabel(type) {
		return TYPE_LABELS[type] || type || '';
	}

	function venueUrl(venue) {
		return `/venues/${encodeURIComponent(venue.id)}/`;
	}

	function hasCoords(venue) {
		return typeof venue.lat === 'number' && typeof venue.lng === 'number';
	}

	// --- Filter persistence ---------------------------------------------------

	function saveFiltersToStorage() {
		try {
			localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify({
				types: [...selectedTypes],
				areas: [...selectedAreas]
			}));
		} catch (e) {
			// localStorage unavailable — filters simply won't persist
		}
	}

	function loadFiltersFromStorage() {
		try {
			const parsed = JSON.parse(localStorage.getItem(FILTER_STORAGE_KEY) || '{}');
			(parsed.types || []).forEach((t) => selectedTypes.add(t));
			(parsed.areas || []).forEach((a) => selectedAreas.add(a));
		} catch (e) {
			// Corrupt data — start with no filters
		}
	}

	// --- Search + filter application ------------------------------------------

	// Union across Type and Area, same rule as the Board / calendar
	function venueMatchesFilters(venue) {
		if (selectedTypes.size === 0 && selectedAreas.size === 0) return true;
		return selectedTypes.has(venue.type) || selectedAreas.has(venue.area);
	}

	function venueMatchesSearch(venue, term) {
		if (!term) return true;
		return String(venue.name || '').toLowerCase().includes(term)
			|| String(venue.area || '').toLowerCase().includes(term);
	}

	function updateSubHead() {
		const term = currentSearch.trim();
		const count = filteredVenues.length;
		subHeadEl.textContent = term === ''
			? `All Venues (${count}):`
			: `All Venues including "${term}" (${count}):`;
	}

	function applyFilters(fade) {
		clearTimeout(searchTimer); // this run already covers any search still waiting
		const term = currentSearch.trim().toLowerCase();
		filteredVenues = venues
			.filter((v) => venueMatchesSearch(v, term) && venueMatchesFilters(v))
			.sort((a, b) => sortableName(a.name).localeCompare(sortableName(b.name)));

		updateSubHead();
		applyMapFilter();

		// Same quick fade as the Board grid when the list is what's showing
		if (fade !== false && selectedView === 'list') {
			// stop(true) drops any fades still waiting, so only the newest results are drawn.
			// applyView() is in case the one dropped was a List/Map switch.
			$(resultsEl).stop(true).fadeTo(150, 0, function () {
				try { applyView(); renderList(); } finally { $(resultsEl).fadeTo(150, 1); }
			});
		} else {
			renderList();
		}
	}

	function refreshFilterUI() {
		saveFiltersToStorage();
		buildFilterChips();
		renderActiveFilters();
		applyFilters();
	}

	function resetSearch() {
		searchInput.value = '';
		currentSearch = '';
		searchWrapper.classList.remove('hasValue');
		applyFilters();
		searchInput.focus();
	}

	// --- List view ------------------------------------------------------------

	function renderList() {
		emptyMsg.hidden = filteredVenues.length > 0;
		listEl.innerHTML = filteredVenues.map((v) => `
			<li class="venueRow">
				<div class="venueRowInfo">
					<a class="venueRowName" href="${venueUrl(v)}">${esc(v.name)}</a>
					<span class="venueRowMeta">${esc(v.area)} | ${esc(typeLabel(v.type))}</span>
				</div>
				${socialOn ? `<div class="venueRowHype" data-venue-id="${esc(v.id)}"></div>` : ''}
			</li>
		`).join('');
		fillHypeSlots();
	}

	// --- Hype buttons (js/crwd-social.js) ----------------------------------------
	// Same hype as the venue page's button (type 'venue'), so counts match.
	// Counts for every venue load in one batch; the list is rebuilt on each
	// search/filter change, so each button is made fresh from `hypeStats`.

	const socialOn = !!(window.CrwdSocial && window.CrwdCore && window.CrwdCore.enabled);
	let hypeStats = null; // venue id → { hypes, hyped } once loaded
	let hypeRun = 0;

	function fillHypeSlots() {
		if (!socialOn || !hypeStats) return; // slots hold their space until counts arrive
		listEl.querySelectorAll('.venueRowHype').forEach((slot) => {
			const id = slot.dataset.venueId;
			const s = hypeStats[id] || { hypes: 0, hyped: false };
			slot.replaceChildren(CrwdSocial.hypeButton({
				type: 'venue',
				id: id,
				hypes: s.hypes,
				hyped: s.hyped,
				onChange: (next) => { hypeStats[id] = next; } // keeps it right after a re-render
			}));
		});
	}

	// Runs once venues load, and again on sign-in/out ("already hyped" is per person)
	async function loadHypes() {
		if (!socialOn || !loaded) return;
		const run = ++hypeRun;
		await CrwdCore.ready;
		const stats = await CrwdSocial.loadStats('venue', venues.map((v) => v.id));
		if (run !== hypeRun) return; // a newer load started meanwhile
		hypeStats = stats;
		fillHypeSlots();
	}

	if (socialOn) {
		listEl.classList.add('socialOn');
		CrwdCore.onChange(() => loadHypes());
	}

	// --- Filter chips (Type, Area) --------------------------------------------

	function buildFilterChips() {
		const typeWrap = document.getElementById('venueTypeFilters');
		const areaWrap = document.getElementById('venueAreaFilters');

		const types = [...new Set(venues.map((v) => v.type).filter(Boolean))]
			.sort((a, b) => typeLabel(a).localeCompare(typeLabel(b)));
		typeWrap.innerHTML = types.map((t) => `
			<button type="button" class="chip ${selectedTypes.has(t) ? 'active' : ''}" data-filter="type" data-value="${esc(t)}">${esc(typeLabel(t))}</button>
		`).join('');

		const areas = [...new Set(venues.map((v) => v.area).filter(Boolean))].sort();
		areaWrap.innerHTML = areas.map((a) => `
			<button type="button" class="chip ${selectedAreas.has(a) ? 'active' : ''}" data-filter="area" data-value="${esc(a)}">${esc(a)}</button>
		`).join('');

		[typeWrap, areaWrap].forEach((wrap) => {
			wrap.querySelectorAll('.chip').forEach((chip) => {
				chip.addEventListener('click', () => {
					const set = chip.dataset.filter === 'type' ? selectedTypes : selectedAreas;
					const value = chip.dataset.value;
					if (set.has(value)) set.delete(value); else set.add(value);
					refreshFilterUI();
				});
			});
		});

		collapseChipRow(typeWrap, 'type');
		collapseChipRow(areaWrap, 'area');
	}

	// Same "show two lines, then Show All" behavior as the Board's filter rows
	function collapseChipRow(wrap, groupKey) {
		wrap.querySelectorAll('.chip-show-all').forEach((node) => node.remove());
		const chips = [...wrap.querySelectorAll('.chip')];
		chips.forEach((c) => (c.style.display = ''));
		if (chips.length === 0) return;

		const lineOneTop = chips[0].offsetTop;
		const lineTwoStart = chips.findIndex((c) => c.offsetTop !== lineOneTop);
		if (lineTwoStart === -1) return;

		const lineTwoTop = chips[lineTwoStart].offsetTop;
		const lineThreeStart = chips.findIndex((c, i) => i >= lineTwoStart && c.offsetTop !== lineTwoTop);
		if (lineThreeStart === -1) return;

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
			chips.slice(lineThreeStart).forEach((c) => (c.style.display = 'none'));
			toggleBtn.textContent = 'Show All';
			toggleBtn.addEventListener('click', () => {
				expandedGroups[groupKey] = true;
				collapseChipRow(wrap, groupKey);
			});
		}

		wrap.appendChild(toggleBtn);
	}

	function renderActiveFilters() {
		const wrapper = document.getElementById('venueActiveFiltersWrapper');
		const chipsWrap = document.getElementById('venueActiveFilters');
		const active = [];

		selectedTypes.forEach((t) => active.push({ group: 'type', value: t, label: typeLabel(t) }));
		selectedAreas.forEach((a) => active.push({ group: 'area', value: a, label: a }));

		if (active.length === 0) {
			wrapper.style.display = 'none';
			chipsWrap.innerHTML = '';
			return;
		}

		wrapper.style.display = 'flex';
		chipsWrap.innerHTML = active.map((f) => `
			<button type="button" class="chip active-chip" data-group="${f.group}" data-value="${esc(f.value)}">${esc(f.label)} <span class="chip-remove">&times;</span></button>
		`).join('') + `<button type="button" class="chip chip-reset" id="venueResetAllFilters">Reset</button>`;

		chipsWrap.querySelectorAll('.active-chip').forEach((chip) => {
			chip.addEventListener('click', () => {
				const set = chip.dataset.group === 'type' ? selectedTypes : selectedAreas;
				set.delete(chip.dataset.value);
				refreshFilterUI();
			});
		});

		document.getElementById('venueResetAllFilters').addEventListener('click', () => {
			selectedTypes.clear();
			selectedAreas.clear();
			refreshFilterUI();
		});
	}

	// --- List / Map toggle ----------------------------------------------------

	try { if (localStorage.getItem(VIEW_STORAGE_KEY) === 'map') selectedView = 'map'; } catch (e) {}

	function applyView() {
		const isMap = selectedView === 'map';
		listEl.hidden = isMap;
		mapWrap.hidden = !isMap;

		viewToggle.querySelectorAll('[data-view]').forEach((btn) => {
			const on = btn.dataset.view === selectedView;
			btn.classList.toggle('active', on);
			btn.setAttribute('aria-pressed', on ? 'true' : 'false');
		});

		if (isMap) {
			ensureMap();
		} else if (activeVenueId) {
			deselectVenue(false); // don't leave an info window open behind the list
		}
	}

	viewToggle.addEventListener('click', (e) => {
		const btn = e.target.closest('[data-view]');
		if (!btn || btn.dataset.view === selectedView) return;
		selectedView = btn.dataset.view;
		try { localStorage.setItem(VIEW_STORAGE_KEY, selectedView); } catch (err) {}
		$(resultsEl).fadeTo(150, 0, function () {
			applyView();
			$(resultsEl).fadeTo(150, 1);
		});
	});

	// --- Map view ---------------------------------------------------------------

	function loadMapsApi() {
		return new Promise((resolve, reject) => {
			if (window.google && google.maps && google.maps.importLibrary) { resolve(); return; }
			window.crwdVenueMapReady = resolve; // Google's loader calls this by name
			const script = document.createElement('script');
			script.src = MAPS_SRC;
			script.async = true;
			script.onerror = () => reject(new Error('Google Maps failed to load'));
			document.head.appendChild(script);
		});
	}

	function ensureMap() {
		if (mapReady) return mapReady;
		mapReady = (async () => {
			await loadMapsApi();
			const [{ Map }, { AdvancedMarkerElement }] = await Promise.all([
				google.maps.importLibrary('maps'),
				google.maps.importLibrary('marker')
			]);

			map = new Map(mapEl, {
				center: DEFAULT_CENTER,
				zoom: DEFAULT_ZOOM,
				mapId: 'CRWDSRFR_VENUE_MAP',
				disableDefaultUI: true,
				zoomControl: true,
				gestureHandling: 'cooperative',
				isFractionalZoomEnabled: false
			});

			infoWindow = new google.maps.InfoWindow({
				disableAutoPan: true // we pan ourselves in selectVenue; letting both run causes competing animations
			});
			infoWindow.addListener('closeclick', () => deselectVenue(false));

			venues.filter(hasCoords).forEach((v) => {
				const marker = new AdvancedMarkerElement({
					map,
					position: { lat: v.lat, lng: v.lng },
					content: buildPinElement(false),
					title: v.name
				});
				marker.addListener('click', () => selectVenue(v.id));
				markers[v.id] = marker;
			});

			applyMapFilter();
		})().catch((err) => {
			console.warn('venue-map.js: could not load the map', err);
			mapReady = null; // let the next toggle try again
			mapEl.innerHTML = '<p class="venueMapError">Couldn\'t load the map right now — try again later.</p>';
		});
		return mapReady;
	}

	function buildPinElement(selected) {
		const wrap = document.createElement('div');
		wrap.className = `pin-anchor ${selected ? 'selected' : ''}`;
		const pin = document.createElement('div');
		pin.className = 'pin';
		const inner = document.createElement('div');
		inner.className = 'dot-inner';
		pin.appendChild(inner);
		wrap.appendChild(pin);
		return wrap;
	}

	function setPinSelected(id, selected) {
		if (id && markers[id]) markers[id].content = buildPinElement(selected);
	}

	// Hides pins that don't match the current search/filters
	function applyMapFilter() {
		if (!map) return;
		const visibleIds = new Set(filteredVenues.map((v) => v.id));
		Object.entries(markers).forEach(([id, marker]) => {
			marker.map = visibleIds.has(id) ? map : null;
		});
		if (activeVenueId && !visibleIds.has(activeVenueId)) deselectVenue(false);
	}

	function deselectVenue(resetView) {
		if (!map) return;
		setPinSelected(activeVenueId, false);
		activeVenueId = null;
		infoWindow.close();
		if (resetView) {
			smoothPanTo(DEFAULT_CENTER);
			map.setZoom(DEFAULT_ZOOM);
		}
	}

	function smoothPanTo(target, duration = 450) {
		const wasAnimating = panAnimationId !== null;
		if (panAnimationId) {
			cancelAnimationFrame(panAnimationId);
			panAnimationId = null;
		}

		const c = map.getCenter();
		const start = wasAnimating && currentCenter ? currentCenter : { lat: c.lat(), lng: c.lng() };
		const dLat = target.lat - start.lat;
		const dLng = target.lng - start.lng;
		const startTime = performance.now();

		function step(now) {
			const t = Math.min((now - startTime) / duration, 1);
			const eased = 1 - Math.pow(1 - t, 3);
			currentCenter = { lat: start.lat + dLat * eased, lng: start.lng + dLng * eased };
			map.setCenter(currentCenter);
			panAnimationId = t < 1 ? requestAnimationFrame(step) : null;
		}
		panAnimationId = requestAnimationFrame(step);
	}

	// Clicking the selected pin again deselects it and zooms back out
	function selectVenue(id) {
		if (id === activeVenueId) {
			deselectVenue(true);
			return;
		}

		const venue = venues.find((v) => v.id === id);
		if (!venue) return;

		infoWindow.close(); // force a clean rebind to the new anchor
		setPinSelected(activeVenueId, false);
		activeVenueId = id;
		setPinSelected(id, true);

		infoWindow.setContent(`
			<div class="iw">
				<div class="iw-title">${esc(venue.name)}</div>
				<div class="iw-meta">${esc(venue.address)}</div>
				<div class="iw-links iw-meta">
					${venue.url ? `<a href="${esc(venue.url)}" target="_blank" rel="noopener">Visit Site<span class="icon" id="ext"></span></a>` : ''}
					<a href="${venueUrl(venue)}">View Upcoming Shows</a>
				</div>
			</div>
		`);

		infoWindow.open({ anchor: markers[id], map });
		if (map.getZoom() !== SELECTED_ZOOM) map.setZoom(SELECTED_ZOOM);
		smoothPanTo({ lat: venue.lat, lng: venue.lng });
	}

	// --- On Our Radar modal ---------------------------------------------------

	const radarButton = document.getElementById('venueRadarButton');
	const radarModal = document.getElementById('radarModal');
	let radarReturnFocus = null;

	function openRadar() {
		radarReturnFocus = document.activeElement;
		radarModal.hidden = false;
		document.body.classList.add('boardModalOpen');
		radarModal.querySelector('.boardModalClose').focus();
	}

	function closeRadar() {
		if (radarModal.hidden) return;
		radarModal.hidden = true;
		document.body.classList.remove('boardModalOpen');
		if (radarReturnFocus) radarReturnFocus.focus();
	}

	if (radarButton && radarModal) {
		radarButton.addEventListener('click', openRadar);
		radarModal.querySelectorAll('[data-close]').forEach((node) => node.addEventListener('click', closeRadar));
		document.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') closeRadar();
		});
	}

	// --- Search + filter toggle wiring ------------------------------------------

	searchInput.addEventListener('input', function () {
		currentSearch = this.value;
		searchWrapper.classList.toggle('hasValue', currentSearch.trim() !== '');
		clearTimeout(searchTimer);
		searchTimer = setTimeout(() => { if (loaded) applyFilters(); }, 150);
	});

	searchInput.addEventListener('keydown', function (e) {
		if (e.key === 'Enter') {
			e.preventDefault();
			this.blur(); // dismisses the mobile keyboard
		}
	});

	document.getElementById('venueSearchGo').addEventListener('click', () => { if (loaded) applyFilters(); });
	document.getElementById('venueSearchReset').addEventListener('click', resetSearch);

	filterToggle.addEventListener('click', function () {
		const opening = !this.classList.contains('active');
		this.classList.toggle('active', opening);
		// js/motion.js. The chips are re-measured once the panel has real layout, before it glides open.
		window.CrwdMotion.slide(filterPanel, opening, loaded ? buildFilterChips : null);
	});

	// --- Init -------------------------------------------------------------------

	fetch(VENUES_URL, { cache: 'no-store' })
		.then((res) => {
			if (!res.ok) throw new Error(`Failed to load ${VENUES_URL}: ${res.status}`);
			return res.json();
		})
		.then((data) => {
			venues = Array.isArray(data) ? data : [];
			loaded = true;
			loadFiltersFromStorage();
			buildFilterChips();
			renderActiveFilters();
			applyFilters(false);
			applyView();
			loadHypes();
		})
		.catch((err) => {
			console.warn('venue-map.js: could not load venues', err);
			emptyMsg.hidden = false;
			emptyMsg.textContent = 'Could not load venues right now — try again later.';
		});
})();
