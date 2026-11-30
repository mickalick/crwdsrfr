// drops.js
// Data layer + tile/modal rendering for the Drops page (/drops/).
//
// Data source: data/drops.json, an array of:
//   { id, title, body: [paragraph, …], startDate ('YYYY-MM-DD'), endDate ('YYYY-MM-DD'),
//     ctaUrl, media: [{ src, type: 'photo'|'video', caption?, thumb?, cover? }] }
//
// Media `src` / `thumb` are filenames inside /drops/media/ (e.g. "fall-tee.jpg" or
// "thumbs/fall-tee-promo.jpg"). Anything starting with "/" or "http" is used as-is.
//
// Each drop is sorted into one of three sections by the visitor's local date:
//   Current  — startDate <= today <= endDate   (soonest ending first, "n Days Left" badge)
//   Upcoming — today < startDate               (soonest starting first, "Starts in n Days" badge)
//   Past     — today > endDate                 (most recently ended first, no badge)
// endDate is inclusive: a drop stays current through the whole of its last day.
//
// Clicking a tile opens a modal laid out like the Board's post modal (js/crwd-post.js),
// using the same boardModal* classes: title · dates · CTA · body · gallery · CTA.
// No prev/next. /drops/#<id> opens that drop directly.

(function () {
	'use strict';

	const DROPS_URL = '/data/drops.json';
	const MEDIA_BASE = '/drops/media/';
	const DAY_MS = 24 * 60 * 60 * 1000;
	const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

	// CTA button text per status. Only 'current' is a live link; the others render disabled.
	const CTA_LABELS = {
		current: 'Join the Drop',
		upcoming: 'Dropping Soon',
		past: 'Missed This One :('
	};

	function el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text != null) node.textContent = text;
		return node;
	}

	// --- Date helpers -------------------------------------------------------
	// Dates are plain "YYYY-MM-DD" strings, compared as strings (ISO dates sort correctly).
	// Never hand them to `new Date(str)` — that parses as UTC and can shift the day.

	function pad(n) {
		return String(n).padStart(2, '0');
	}

	function parseDateParts(dateStr) {
		const parts = String(dateStr).split('-');
		if (parts.length !== 3) return null;
		const [year, month, day] = parts.map(Number);
		if (!year || !month || month < 1 || month > 12 || !day || day > 31) return null;
		return { year, month, day };
	}

	// Today in the visitor's own timezone, as "YYYY-MM-DD"
	function todayStr() {
		const d = new Date();
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	}

	// Whole days from one date string to another. Date.UTC on both sides means
	// daylight-saving changes can't turn a day into 23 or 25 hours.
	function daysBetween(fromStr, toStr) {
		const a = parseDateParts(fromStr);
		const b = parseDateParts(toStr);
		return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS);
	}

	function formatDateDisplay(dateStr) {
		const p = parseDateParts(dateStr);
		if (!p) return dateStr;
		return `${MONTH_ABBR[p.month - 1]} ${p.day}, ${p.year}`;
	}

	// --- Status, badge, date line ---------------------------------------------

	function statusFor(drop, today) {
		if (today < drop.startDate) return 'upcoming';
		if (today > drop.endDate) return 'past';
		return 'current';
	}

	// { text, kind } or null (past drops have no badge)
	function badgeFor(drop, today) {
		if (drop.status === 'current') {
			const n = daysBetween(today, drop.endDate);
			const text = n === 0 ? 'Ends Today' : n === 1 ? '1 Day Left' : `${n} Days Left`;
			return { text, kind: n <= 2 ? 'isUrgent' : 'isCurrent' };
		}
		if (drop.status === 'upcoming') {
			const n = daysBetween(today, drop.startDate);
			const text = n === 1 ? 'Starts Tomorrow' : `Starts in ${n} Days`;
			return { text, kind: 'isUpcoming' };
		}
		return null;
	}

	function dateLine(drop) {
		if (drop.status === 'upcoming') return `Starts ${formatDateDisplay(drop.startDate)}`;
		if (drop.status === 'past') return `Ended ${formatDateDisplay(drop.endDate)}`;
		return `Ends ${formatDateDisplay(drop.endDate)}`;
	}

	function badgeEl(badge) {
		return el('span', 'dropsBadge ' + badge.kind, badge.text);
	}

	// --- Media ----------------------------------------------------------------

	function mediaUrl(src) {
		if (!src) return '';
		if (/^(https?:)?\/\//.test(src) || src.charAt(0) === '/') return src;
		return MEDIA_BASE + src;
	}

	function prepareMedia(entry) {
		if (!entry || !entry.src) return null;
		const isVideo = entry.type === 'video';
		const url = mediaUrl(entry.src);
		return {
			type: isVideo ? 'video' : 'photo',
			url: url,
			thumbnail: entry.thumb ? mediaUrl(entry.thumb) : (isVideo ? '' : url),
			caption: entry.caption || null,
			cover: entry.cover === true
		};
	}

	// The media entry marked cover: true, else the first one
	function getCover(drop) {
		return drop.media.find((m) => m.cover) || drop.media[0] || null;
	}

	// --- Validation + normalizing ----------------------------------------------

	function toDrop(raw) {
		if (!raw || typeof raw !== 'object') return null;
		if (!raw.id || !raw.title) {
			console.warn('drops.js: skipping drop missing id or title', raw);
			return null;
		}
		if (!parseDateParts(raw.startDate) || !parseDateParts(raw.endDate)) {
			console.warn('drops.js: skipping drop with missing/invalid startDate or endDate', raw);
			return null;
		}
		if (raw.endDate < raw.startDate) {
			console.warn('drops.js: skipping drop whose endDate is before its startDate', raw);
			return null;
		}

		// Body is an array of paragraphs; a plain string (split on blank lines) also works
		const body = Array.isArray(raw.body)
			? raw.body.filter((p) => typeof p === 'string' && p.trim() !== '')
			: String(raw.body || '').split(/\n{2,}/).filter((p) => p.trim() !== '');

		return {
			id: String(raw.id),
			title: raw.title,
			body: body,
			startDate: raw.startDate,
			endDate: raw.endDate,
			ctaUrl: raw.ctaUrl || null,
			media: (Array.isArray(raw.media) ? raw.media : []).map(prepareMedia).filter(Boolean)
		};
	}

	function fetchDrops() {
		return fetch(DROPS_URL, { cache: 'no-store' })
			.then((res) => {
				if (!res.ok) throw new Error(`Failed to load ${DROPS_URL}: ${res.status}`);
				return res.json();
			})
			.then((data) => {
				const seen = new Set();
				return (Array.isArray(data) ? data : []).map(toDrop).filter((drop) => {
					if (!drop) return false;
					if (seen.has(drop.id)) {
						console.warn('drops.js: skipping duplicate drop id', drop.id);
						return false;
					}
					seen.add(drop.id);
					return true;
				});
			});
	}

	// Splits drops into the three sections, each already in display order.
	// Ties fall back to title so the order never jumps between visits.
	function sectionDrops(drops, today) {
		const byTitle = (a, b) => a.title.localeCompare(b.title);
		const sections = { current: [], upcoming: [], past: [] };

		drops.forEach((drop) => {
			drop.status = statusFor(drop, today);
			drop.badge = badgeFor(drop, today);
			sections[drop.status].push(drop);
		});

		sections.current.sort((a, b) => a.endDate.localeCompare(b.endDate) || byTitle(a, b));
		sections.upcoming.sort((a, b) => a.startDate.localeCompare(b.startDate) || byTitle(a, b));
		sections.past.sort((a, b) => b.endDate.localeCompare(a.endDate) || byTitle(a, b));
		return sections;
	}

	// --- Page elements --------------------------------------------------------

	const currentGrid = document.getElementById('dropsCurrentGrid');
	if (!currentGrid) return; // Not on the Drops page.

	const upcomingGrid = document.getElementById('dropsUpcomingGrid');
	const pastGrid = document.getElementById('dropsPastGrid');
	const upcomingSection = document.getElementById('dropsUpcoming');
	const pastSection = document.getElementById('dropsPast');
	const currentEmpty = document.getElementById('dropsCurrentEmpty');
	const loadingMsg = document.getElementById('dropsLoading');

	let drops = [];

	// --- Tiles ------------------------------------------------------------------

	// Thumbnail, title, then the date line (+ badge for current/upcoming).
	// The whole tile is one button: nothing inside it needs to be its own link.
	function buildTile(drop) {
		const tile = el('button', 'dropsTile is' + drop.status.charAt(0).toUpperCase() + drop.status.slice(1));
		tile.type = 'button';
		tile.setAttribute('aria-label', `${drop.title}, ${dateLine(drop)}${drop.badge ? ', ' + drop.badge.text : ''}`);

		const thumbWrap = el('span', 'dropsTileThumb');
		const cover = getCover(drop);
		if (cover && cover.thumbnail) {
			const img = el('img');
			img.src = cover.thumbnail;
			img.alt = '';
			img.loading = 'lazy';
			thumbWrap.appendChild(img);
		} else {
			thumbWrap.classList.add('dropsTileThumb-empty');
		}
		if (cover && cover.type === 'video') {
			const playIcon = el('span', 'dropsTilePlayIcon');
			playIcon.setAttribute('aria-hidden', 'true');
			thumbWrap.appendChild(playIcon);
		}
		tile.appendChild(thumbWrap);

		const info = el('span', 'dropsTileInfo');
		info.appendChild(el('span', 'dropsTileTitle', drop.title));
		const meta = el('span', 'dropsTileMeta');
		meta.appendChild(el('span', 'dropsTileDate', dateLine(drop)));
		if (drop.badge) meta.appendChild(badgeEl(drop.badge));
		info.appendChild(meta);
		tile.appendChild(info);

		tile.addEventListener('click', () => openModal(drop, tile));
		return tile;
	}

	function fillGrid(grid, list) {
		grid.replaceChildren(...list.map(buildTile));
	}

	function render() {
		const sections = sectionDrops(drops, todayStr());

		fillGrid(currentGrid, sections.current);
		fillGrid(upcomingGrid, sections.upcoming);
		fillGrid(pastGrid, sections.past);

		// Current always shows (with a message when it's empty); the others hide when empty
		currentEmpty.hidden = sections.current.length > 0;
		upcomingSection.hidden = sections.upcoming.length === 0;
		pastSection.hidden = sections.past.length === 0;
	}

	// --- Modal (layout mirrors js/crwd-post.js; styled by the boardModal* rules in drops.css) --

	let modal = null; // built on first open
	const els = {};
	let lastTrigger = null; // the tile that opened the modal, to hand focus back on close

	function build() {
		modal = el('div', 'boardModal dropsModal');
		modal.id = 'dropModal';
		modal.hidden = true;
		modal.innerHTML = `
			<div class="boardModalBackdrop" data-dropclose></div>
			<div class="boardModalContent" role="dialog" aria-modal="true" aria-labelledby="dropModalTitle">
				<button type="button" class="boardModalClose" data-el="close" data-dropclose aria-label="Close"><span class="boardIconClose"></span></button>
				<div class="boardModalHero" data-el="hero" hidden></div>
				<!-- A div, not <header>: the page's scroll script restyles every <header> -->
				<div class="boardModalHead">
					<h2 id="dropModalTitle" data-el="title"></h2>
					<p class="dropsModalDates" data-el="dates"></p>
				</div>
				<div class="dropsModalCta" data-el="ctaTop"></div>
				<div class="boardModalBody" data-el="body"></div>
				<div class="dropsModalCta dropsModalFooter" data-el="ctaBottom"></div>
			</div>`;
		modal.querySelectorAll('[data-el]').forEach((node) => { els[node.dataset.el] = node; });
		els.scroller = modal.querySelector('.boardModalContent');
		document.body.appendChild(modal);

		modal.addEventListener('click', (e) => {
			if (e.target.closest('[data-dropclose]')) closeModal();
		});

		document.addEventListener('keydown', (e) => {
			if (modal.hidden) return;
			// The sign-in dialog (from the nav) sits on top: let it handle its own Escape
			if (document.documentElement.classList.contains('crwdModalOpen')) return;
			if (e.key === 'Escape') closeModal();
		});
	}

	function buildMediaEl(m) {
		if (m.type === 'video') {
			const video = el('video');
			video.src = m.url;
			if (m.thumbnail) video.poster = m.thumbnail;
			video.controls = true;
			video.playsInline = true;
			video.preload = 'metadata';
			video.volume = 0.5;
			return video;
		}
		const img = el('img');
		img.src = m.url;
		img.alt = m.caption || '';
		img.loading = 'lazy';
		return img;
	}

	// Live link for current drops; a disabled button with placeholder text for
	// upcoming/past. Returns null for a current drop with no ctaUrl (CTA rows hide).
	function ctaEl(drop) {
		if (drop.status === 'current') {
			if (!drop.ctaUrl) return null;
			const link = el('a', 'dropsCta', CTA_LABELS.current);
			link.href = drop.ctaUrl;
			link.target = '_blank';
			link.rel = 'noopener';
			return link;
		}
		const button = el('button', 'dropsCta isDisabled', CTA_LABELS[drop.status]);
		button.type = 'button';
		button.disabled = true;
		return button;
	}

	function fillCta(slot, drop) {
		const cta = ctaEl(drop);
		slot.replaceChildren();
		slot.hidden = !cta;
		if (cta) slot.appendChild(cta);
	}

	function setHash(hash) {
		try {
			history.replaceState(null, '', location.pathname + location.search + (hash || ''));
		} catch (e) {
			// history API unavailable in some embedding contexts — non-fatal
		}
	}

	function renderModal(drop) {
		// Cover photo at the top, like the Board's hero. It's left out of the gallery
		// below so the same image doesn't show twice.
		const cover = getCover(drop);
		els.hero.replaceChildren();
		els.hero.hidden = !cover;
		if (cover) els.hero.appendChild(buildMediaEl(cover));

		els.title.textContent = drop.title;

		els.dates.replaceChildren(el('span', null, dateLine(drop)));
		if (drop.badge) els.dates.appendChild(badgeEl(drop.badge));

		fillCta(els.ctaTop, drop);
		fillCta(els.ctaBottom, drop);

		els.body.replaceChildren();
		if (drop.body.length) {
			const text = el('div', 'boardModalText');
			drop.body.forEach((para) => text.appendChild(el('p', null, para)));
			els.body.appendChild(text);
		}
		drop.media.filter((m) => m !== cover).forEach((m) => {
			const figure = el('figure', 'boardModalFigure');
			figure.appendChild(buildMediaEl(m));
			if (m.caption) figure.appendChild(el('figcaption', 'boardModalStreamCaption', m.caption));
			els.body.appendChild(figure);
		});

		els.scroller.scrollTop = 0;
	}

	function openModal(drop, trigger) {
		if (!modal) build();
		lastTrigger = trigger || null;
		renderModal(drop);
		setHash('#' + encodeURIComponent(drop.id));
		modal.hidden = false;
		document.body.classList.add('boardModalOpen');
		els.close.focus({ preventScroll: true });
	}

	function closeModal() {
		if (!modal || modal.hidden) return;
		modal.querySelectorAll('video').forEach((v) => v.pause());
		modal.hidden = true;
		document.body.classList.remove('boardModalOpen');
		els.hero.replaceChildren();
		els.body.replaceChildren();
		setHash('');
		if (lastTrigger) lastTrigger.focus({ preventScroll: true });
		lastTrigger = null;
	}

	// Deep-linking: /drops/#<id> opens that drop. Anything else (e.g. "#top") is ignored.
	function openFromHash() {
		const hash = window.location.hash;
		if (!hash || hash.length <= 1) return;
		let id;
		try { id = decodeURIComponent(hash.slice(1)); } catch (e) { return; }
		const drop = drops.find((d) => d.id === id);
		if (drop) openModal(drop, null);
	}

	// --- Init -------------------------------------------------------------------

	function load() {
		loadingMsg.hidden = false;
		fetchDrops()
			.then((list) => {
				drops = list;
				loadingMsg.hidden = true;
				render();
				openFromHash();
			})
			.catch((err) => {
				console.warn('drops.js: could not load drops', err);
				loadingMsg.hidden = true;
				currentEmpty.hidden = false;
				currentEmpty.textContent = 'Could not load drops right now — try again later.';
			});
	}

	document.addEventListener('DOMContentLoaded', load);
})();
