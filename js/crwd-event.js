/*
 * js/crwd-event.js — the event (show) modal on the calendar.
 *
 * Top to bottom: title · date, time and venue (left) with price, ticket button and venue-site
 * link (right) · performers with their genres · footer (hype, comments, ⋮) · comments (when
 * opened). Past shows get an "Add to History" button where the ticket button goes.
 *
 * Built from the same pieces as the Board's post modal (js/crwd-post.js): the .boardModal…
 * classes come from board.css, and only what's specific to shows is in crwd-event.css.
 *
 * Load after crwd-social.js and before the page script:
 *   … crwd-ui.js → crwd-social.js → crwd-event.js → events.js
 *
 *   CrwdEvent.open({
 *     event, venue,                      // from events.json
 *     acts,                              // acts.json (or a promise of it): links, genres, who's excluded
 *     genreMeta,                         // genres.json
 *     showComments,                      // true: open with the comments already showing
 *     getStats(id) → { hypes, comments, hyped } or undefined (then they're loaded here),
 *     onStatsChange(id, stats),          // e.g. update the tile's buttons
 *     history: {                         // past shows only
 *       has(event) → promise of true/false,
 *       toggle(event) → promise of true (added), false (removed) or null (nothing changed)
 *     },
 *     shareTitle, shareUrl,              // what Share Event sends or copies
 *     onClose()
 *   })
 *   CrwdEvent.refresh()  — redraw the open show's buttons (e.g. after signing in or out)
 *   CrwdEvent.close()
 *   CrwdEvent.isOpen()
 */
(function () {
	'use strict';

	let modal = null; // built on first open
	let els = {};
	let opts = null; // the open show's options; also how slow requests notice another show was opened
	let returnFocusTo = null;
	let commentButton = null;
	let commentsView = null; // the comments panel, while it's open
	let jumpPending = false; // opened straight to the comments, and they haven't finished loading
	let footerRun = 0; // goes up with each renderFooter(), so an older one still loading knows to stop

	function el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text != null) node.textContent = text;
		return node;
	}

	function socialReady() {
		return !!(window.CrwdSocial && window.CrwdCore && window.CrwdCore.enabled);
	}

	// ---------- Formatting ----------

	function todayStr() {
		const d = new Date();
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	}

	function isPast(event) {
		return event.date < todayStr();
	}

	// "Sat, Dec 26" (year added when it isn't this year). Local date, never via UTC.
	function formatDate(dateStr) {
		const [y, m, d] = dateStr.split('-').map(Number);
		const format = { weekday: 'short', month: 'short', day: 'numeric' };
		if (y !== new Date().getFullYear()) format.year = 'numeric';
		return new Date(y, m - 1, d).toLocaleDateString('en-US', format);
	}

	function formatTime(t) {
		if (!t) return '';
		const [h, m] = t.split(':').map(Number);
		return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
	}

	// Same wording as the calendar tile. Past shows skip "Check Time": it's too late to check.
	function timeText(event) {
		const show = formatTime(event.time);
		const doors = formatTime(event.doors);
		if (show && doors) return `${show} (Doors ${doors})`;
		if (show) return show;
		if (doors) return `Doors ${doors}`;
		return isPast(event) ? '' : 'Check Time';
	}

	// Only lets http(s) links through (blocks javascript: links). Returns '' for anything else.
	function safeUrl(url) {
		if (!url) return '';
		try {
			const parsed = new URL(url, window.location.origin);
			return /^https?:$/.test(parsed.protocol) ? parsed.href : '';
		} catch (e) {
			return '';
		}
	}

	function genreChip(genre) {
		const meta = (opts.genreMeta || {})[genre] || {};
		const label = meta.label || genre.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
		let color = meta.color;
		if (!color) {
			let hash = 0;
			for (let i = 0; i < genre.length; i++) hash = (hash * 31 + genre.charCodeAt(i)) >>> 0;
			color = `hsl(${hash % 360}, 65%, 60%)`;
		}
		const chip = el('span', 'genre-chip', label);
		chip.style.setProperty('--genre-color', color);
		return chip;
	}

	// ---------- Performers ----------

	function normalize(str) {
		return String(str || '').trim().toLowerCase();
	}

	// name or alias → { slug, act }. Real names go in first, so one act's alias can't
	// take over another act's own name.
	const indexes = new WeakMap(); // acts.json → its index, built once
	function actIndex(acts) {
		if (indexes.has(acts)) return indexes.get(acts);
		const index = new Map();
		const add = (name, entry) => {
			const key = normalize(name);
			if (key && !index.has(key)) index.set(key, entry);
		};
		const entries = Object.entries(acts).map(([slug, act]) => ({ slug, act }));
		entries.forEach((entry) => add(entry.act.name, entry));
		entries.forEach((entry) => (entry.act.aliases || []).forEach((alias) => add(alias, entry)));
		indexes.set(acts, index);
		return index;
	}

	// Is this name or alias in the show's title, as whole words? Same rule as the Acts page (acts.js):
	// names of 3 letters or fewer have to be the entire title, to avoid false matches.
	function titleHas(title, needle) {
		const text = normalize(title);
		if (needle.length <= 3) return text === needle;
		if (!text.includes(needle)) return false; // cheap check first; building a regex is slow
		return new RegExp(`\\b${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(title);
	}

	// The show's acts that are on the Acts page, as [{ name, slug, genres }]: its listed performers,
	// then any act named in its title ("Jam Night! Hosted by Joshua Donato"). Anyone acts.json
	// doesn't know, or that's excluded from the Acts page, is left out.
	function performersFor(event, acts) {
		const index = actIndex(acts);
		const seen = new Set();
		const list = [];
		const add = (match) => {
			if (!match || String(match.act.exclude).toLowerCase() === 'yes') return;
			if (seen.has(match.slug)) return; // the same act listed twice
			seen.add(match.slug);
			list.push({ name: match.act.name, slug: match.slug, genres: match.act.genres || [] });
		};
		(event.performers || []).forEach((performer) => add(index.get(normalize(performer && performer.name))));
		index.forEach((match, needle) => { if (titleHas(event.title, needle)) add(match); });
		return list;
	}

	async function renderPerformers() {
		const current = opts;
		els.performers.hidden = true;
		els.performerList.replaceChildren();
		els.genres.hidden = true;
		els.genres.replaceChildren();

		const acts = await current.acts;
		// Another show was opened meanwhile, or acts.json didn't load (so there's no telling who's excluded)
		if (opts !== current || !acts) return;

		const list = performersFor(current.event, acts);
		list.forEach((performer) => {
			const li = el('li', 'boardModalAct');
			const name = el('a', 'eventModalPerformer', performer.name);
			name.href = '/acts/#' + encodeURIComponent(performer.slug);
			li.appendChild(name);
			if (performer.genres.length) {
				const chips = el('span', 'boardModalGenres');
				performer.genres.forEach((g) => chips.appendChild(genreChip(g)));
				li.appendChild(chips);
			}
			els.performerList.appendChild(li);
		});
		els.performers.hidden = list.length === 0;

		// Nobody to list (e.g. a karaoke night): the show's own genres go under the date
		// instead, so the modal never shows less than the tile did
		const genres = current.event.genres || [];
		if (!list.length && genres.length) {
			genres.forEach((g) => els.genres.appendChild(genreChip(g)));
			els.genres.hidden = false;
		}
	}

	// ---------- Markup ----------

	function build() {
		modal = el('div', 'boardModal eventModal');
		modal.id = 'eventModal';
		modal.hidden = true;
		// Divs, not <header>/<footer>: the site's scripts and styles restyle those everywhere
		modal.innerHTML = `
			<div class="boardModalBackdrop" data-eventclose></div>
			<div class="boardModalContent eventModalContent" role="dialog" aria-modal="true" aria-labelledby="eventModalTitle" tabindex="-1">
				<button type="button" class="boardModalClose" data-eventclose aria-label="Close"><span class="boardIconClose"></span></button>
				<div class="eventModalHead">
					<div class="eventModalHeadText">
						<h2 id="eventModalTitle" data-el="title"></h2>
						<p class="eventModalMeta">
							<span data-el="when"></span>
							<span data-el="where">at <a data-el="venue"></a></span>
						</p>
						<div class="boardModalGenres eventModalGenres" data-el="genres" hidden></div>
					</div>
					<div class="eventModalSide">
						<span class="eventModalPrice" data-el="price"></span>
						<a class="eventModalButton" data-el="ticket" target="_blank" rel="noopener" hidden><span class="icon iconTicket" aria-hidden="true"></span>Get Tickets</a>
						<button type="button" class="eventModalButton eventModalHistory" data-el="history" hidden><span class="eventModalPlus" aria-hidden="true"></span><span data-el="historyLabel"></span></button>
						<a class="eventModalSite" data-el="site" target="_blank" rel="noopener" hidden>More Info<span class="icon iconExternal" aria-hidden="true"></span></a>
					</div>
				</div>
				<section class="boardModalShow" data-el="performers" aria-labelledby="eventModalPerformersTitle" hidden>
					<h3 class="boardModalShowTitle" id="eventModalPerformersTitle">Acts</h3>
					<ul class="boardModalActs" data-el="performerList"></ul>
				</section>
				<div class="boardModalFooter">
					<div class="boardModalActions">
						<span data-el="hype"></span>
						<span data-el="commentSlot"></span>
					</div>
					<div class="boardModalMore">
						<button type="button" class="boardModalMoreButton" data-el="moreButton" aria-label="Event options" aria-haspopup="true" aria-expanded="false" aria-controls="eventModalMenu">
							<span class="icon iconKebab" aria-hidden="true"></span>
						</button>
						<ul id="eventModalMenu" class="boardModalMoreMenu" data-el="menu" hidden>
							<li><button type="button" class="boardModalMoreItem" data-el="share">Share Event</button></li>
						</ul>
						<span class="boardModalNote" role="status" data-el="note" hidden></span>
					</div>
				</div>
				<div class="boardModalComments" id="eventModalComments" data-el="comments" hidden></div>
			</div>`;
		modal.querySelectorAll('[data-el]').forEach((node) => { els[node.dataset.el] = node; });
		els.scroller = modal.querySelector('.boardModalContent');
		document.body.appendChild(modal);
		wire();
	}

	// ---------- Rendering ----------

	function setLink(link, url) {
		link.hidden = !url;
		if (url) link.href = url; else link.removeAttribute('href');
	}

	function render() {
		const { event, venue } = opts;
		const past = isPast(event);

		els.title.textContent = event.title;
		els.when.textContent = [formatDate(event.date), timeText(event)].filter(Boolean).join(' · ');
		els.where.hidden = !(venue && venue.name);
		els.venue.textContent = (venue && venue.name) || '';
		els.venue.href = '/venues/' + encodeURIComponent(event.venueId) + '/';

		els.price.textContent = event.price || (past ? '' : 'Check Price');
		els.price.hidden = !els.price.textContent;
		setLink(els.ticket, past ? '' : safeUrl(event.ticketUrl));
		setLink(els.site, safeUrl(event.eventUrl) || safeUrl(venue && venue.eventsUrl));

		renderPerformers();
		closeComments();
		closeMenu();
		els.note.hidden = true;
		refresh();
	}

	// ---------- Add to History (past shows) ----------

	function setHistoryButton(added) {
		els.historyLabel.textContent = added ? 'Added to History' : 'Add to History';
		els.history.title = added ? 'Remove from my Show History' : 'Add to my Show History';
		els.history.classList.toggle('isAdded', added);
		els.history.setAttribute('aria-pressed', added ? 'true' : 'false');
	}

	async function renderHistory() {
		const current = opts;
		els.history.hidden = !(isPast(current.event) && current.history && socialReady());
		if (els.history.hidden) return;
		setHistoryButton(false);
		const added = await current.history.has(current.event);
		if (opts === current) setHistoryButton(added);
	}

	async function toggleHistory() {
		const current = opts;
		els.history.disabled = true;
		try {
			const added = await current.history.toggle(current.event);
			if (opts === current && added !== null) setHistoryButton(added);
		} finally {
			els.history.disabled = false;
		}
	}

	// ---------- Footer: hype + comments ----------

	function statsNow() {
		return opts.getStats(opts.event.id) || { hypes: 0, comments: 0, hyped: false };
	}

	async function renderFooter() {
		const current = opts;
		const id = current.event.id;
		const run = ++footerRun;
		if (!socialReady()) return;

		// Opened from a link, or right after signing in: the counts may not be in yet
		if (!current.getStats(id)) {
			await window.CrwdCore.ready;
			const loaded = await window.CrwdSocial.loadStats('event', [id]);
			if (opts !== current || run !== footerRun) return;
			current.onStatsChange(id, loaded[id] || { hypes: 0, comments: 0, hyped: false });
		}

		const s = statsNow();
		els.hype.replaceChildren(window.CrwdSocial.hypeButton({
			type: 'event',
			id: id,
			hypes: s.hypes,
			hyped: s.hyped,
			// Uses `current`, not `opts`: the modal may be closed before the hype finishes saving
			onChange: (state) => current.onStatsChange(id, {
				...(current.getStats(id) || { comments: 0 }), hypes: state.hypes, hyped: state.hyped
			})
		}));
		commentButton = window.CrwdSocial.commentButton({
			count: s.comments,
			label: 'show comments',
			onClick: () => {
				if (!els.comments.hidden) { closeComments(); return; }
				openComments();
				els.comments.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
			}
		});
		commentButton.setAttribute('aria-controls', 'eventModalComments');
		els.commentSlot.replaceChildren(commentButton);
		markCommentButton();
	}

	function markCommentButton() {
		if (!commentButton) return;
		const open = !els.comments.hidden;
		commentButton.setAttribute('aria-expanded', open ? 'true' : 'false');
		commentButton.classList.toggle('isOpen', open);
	}

	// Comments open underneath the footer, inside the modal (same as Board posts)
	function openComments() {
		if (!els.comments.hidden || !socialReady()) return;
		const current = opts;
		const id = current.event.id;
		els.comments.hidden = false;
		commentsView = window.CrwdSocial.commentsPanel(els.comments, {
			type: 'event',
			id: id,
			count: statsNow().comments, // shown in "Comments (n)" right away
			onCountChange: (n) => {
				current.onStatsChange(id, { ...(current.getStats(id) || { hypes: 0, hyped: false }), comments: n });
				if (opts !== current) return; // closed, or moved to another show, while they loaded
				if (commentButton) commentButton.setCount(n);
				// First page is in: the modal is tall enough now to scroll the comments right to the top
				if (jumpPending) {
					jumpPending = false;
					els.comments.scrollIntoView({ block: 'start', behavior: 'smooth' });
				}
			}
		});
		markCommentButton();
	}

	function closeComments() {
		jumpPending = false;
		els.comments.hidden = true;
		els.comments.replaceChildren();
		commentsView = null;
		markCommentButton();
	}

	// ---------- Open / close ----------

	function open(options) {
		if (!modal) build();
		if (modal.hidden) returnFocusTo = document.activeElement;
		opts = options;
		// The last show's buttons go right away, in case this one's counts take a moment
		commentButton = null;
		els.hype.replaceChildren();
		els.commentSlot.replaceChildren();
		render();
		modal.hidden = false;
		document.body.classList.add('boardModalOpen');
		els.scroller.scrollTop = 0;
		els.scroller.focus({ preventScroll: true });

		// From a tile's comment button: straight to the comments
		if (options.showComments && socialReady()) {
			jumpPending = true;
			openComments();
			els.comments.scrollIntoView({ block: 'start' });
			if (commentsView && commentsView.heading) commentsView.heading.focus({ preventScroll: true });
		}
	}

	function close() {
		if (!modal || modal.hidden) return;
		modal.hidden = true;
		document.body.classList.remove('boardModalOpen');
		closeMenu();
		closeComments();
		const done = opts.onClose;
		opts = null;
		// Back to whatever opened it, unless the calendar was redrawn meanwhile
		if (returnFocusTo && returnFocusTo.isConnected) returnFocusTo.focus({ preventScroll: true });
		returnFocusTo = null;
		if (done) done();
	}

	// Buttons that depend on who's signed in
	function refresh() {
		if (!opts) return;
		renderHistory();
		renderFooter();
	}

	// ---------- Menu (⋮): Share Event ----------

	function openMenu(focusFirst) {
		els.menu.hidden = false;
		els.moreButton.setAttribute('aria-expanded', 'true');
		els.moreButton.classList.add('open');
		if (focusFirst) els.share.focus({ preventScroll: true });
	}

	function closeMenu(returnFocus) {
		if (els.menu.hidden) return;
		els.menu.hidden = true;
		els.moreButton.setAttribute('aria-expanded', 'false');
		els.moreButton.classList.remove('open');
		if (returnFocus) els.moreButton.focus({ preventScroll: true });
	}

	let noteTimer = null;
	function flashNote(text) {
		clearTimeout(noteTimer);
		els.note.textContent = text;
		els.note.hidden = false;
		noteTimer = setTimeout(() => { els.note.hidden = true; }, 1800);
	}

	// Phones get the system share sheet; everything else copies the link
	async function share() {
		const { shareUrl, shareTitle, event } = opts;
		if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
			try { await navigator.share({ title: shareTitle || event.title, url: shareUrl }); } catch (e) { /* closed the sheet */ }
			return;
		}
		try {
			await navigator.clipboard.writeText(shareUrl);
			flashNote('Link copied');
		} catch (e) {
			flashNote("Copy the link from your browser's address bar");
		}
	}

	// ---------- Events ----------

	function wire() {
		modal.addEventListener('click', (e) => {
			if (e.target.closest('[data-eventclose]')) close();
		});

		els.history.addEventListener('click', toggleHistory);

		els.moreButton.addEventListener('click', (e) => {
			if (els.menu.hidden) openMenu(e.detail === 0); else closeMenu(); // detail 0 = opened from the keyboard
		});
		els.share.addEventListener('click', () => { closeMenu(); share(); });
		document.addEventListener('click', (e) => {
			if (!els.menu.hidden && !e.target.closest('.boardModalMore')) closeMenu();
		});

		// Capture phase so this runs before the sign-in dialog's own Escape handler closes it
		window.addEventListener('keydown', (e) => {
			if (modal.hidden || e.key !== 'Escape') return;
			// The sign-in / report dialog sits on top: let it handle its own keys
			if (document.documentElement.classList.contains('crwdModalOpen')) return;
			if (!els.menu.hidden) closeMenu(true); else close();
		}, true);
	}

	window.CrwdEvent = {
		open: open,
		close: close,
		refresh: refresh,
		isOpen: function () { return !!(modal && !modal.hidden); }
	};
})();
