/*
 * js/announcements.js — site announcements: the modal (opened from the menu drawer) and the
 * optional banner at the top of every page.
 *
 * Loaded by nav.js, so pages don't need their own <script> tag. Content comes from
 * /data/announcements.json. Styles are at the end of /css/crwd-ui.css; the drawer button is in
 * nav.js / nav.css. The modal itself is CrwdUI.openDialog (crwd-ui.js).
 *
 * Each announcement:
 *   id       required, unique, never reused or changed: dismissed banners are remembered by it
 *   start    optional, "YYYY-MM-DD": first day it appears (Cleveland time)
 *   end      optional, "YYYY-MM-DD": last day it appears
 *   date     the date shown and sorted by; can be left out if there's a start. The newest three
 *            that are currently running are shown
 *   title    required (also the banner's text)
 *   message  optional: text, or a list of lines: ["First line", "- bullet", "- bullet"]
 *            **bold**, *emphasis* (teal), "- " starts a bullet, an empty line starts a new paragraph
 *   link     optional: { "label": "Learn more", "url": "/drops/" or "https://…" }
 *   banner   optional: true shows it as a banner until the visitor opens or dismisses it
 *
 * The menu's announcements button gets a "new" dot while any of the announcements showing hasn't
 * been seen in this browser. Opening the modal (from the menu or the banner) clears it.
 *
 * Exposes window.CrwdAnnouncements.open()
 */
(function () {
	'use strict';

	const DATA_URL = '/data/announcements.json';
	const DISMISSED_KEY = 'crwd-dismissed-announcements'; // ids of banners dismissed in this browser
	const SEEN_KEY = 'crwd-seen-announcements';           // ids that were showing when the modal was last opened
	const MAX_SHOWN = 3;

	function el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text != null) node.textContent = text;
		return node;
	}

	// ---------- data ----------

	// Today in Cleveland as "YYYY-MM-DD", wherever the visitor is (Swedish dates use that format)
	function today() {
		return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/New_York' });
	}

	// Between start and end, counting both days. A missing one means no limit on that side.
	function isRunning(a, day) {
		return (!a.start || day >= a.start) && (!a.end || day <= a.end);
	}

	function shownDate(a) { return a.date || a.start; }

	// Newest three that are running (the banner comes from these too). Same date: whichever is listed first in the file wins.
	// null means the file couldn't be loaded.
	const loaded = fetch(DATA_URL)
		.then(function (res) {
			if (!res.ok) throw new Error('HTTP ' + res.status);
			return res.json();
		})
		.then(function (data) {
			const day = today();
			return data.announcements
				.filter(function (a) { return a.id && a.title && shownDate(a) && isRunning(a, day); })
				.sort(function (a, b) { return shownDate(b).localeCompare(shownDate(a)); })
				.slice(0, MAX_SHOWN);
		})
		.catch(function (e) {
			console.warn('[crwd] announcements failed to load', e);
			return null;
		});

	// Split by hand: new Date('2026-12-22') is UTC, which is the day before in Cleveland
	function formatDate(ymd) {
		const p = ymd.split('-').map(Number);
		return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
	}

	// ---------- modal ----------

	// openId: which one starts expanded (the banner's); otherwise the newest
	async function open(openId) {
		const items = await loaded;
		if (!window.CrwdUI) return;
		window.CrwdUI.openDialog(function (body, kit) {
			const title = kit.title('Site <em>announcements</em>');
			title.tabIndex = -1; // focus starts on the heading, like the sign-in views
			title.setAttribute('data-autofocus', '');
			body.appendChild(title);

			if (!items || !items.length) {
				body.appendChild(el('p', 'crwdModalText', items
					? 'Nothing to announce right now. Check back soon.'
					: 'Couldn\'t load announcements. Try again in a moment.'));
				return;
			}

			markSeen(items); // in here, so it only counts if the modal really opened

			const expanded = items.some(function (a) { return a.id === openId; }) ? openId : items[0].id;
			const list = el('div', 'annList');
			items.forEach(function (a, i) { list.appendChild(buildItem(a, i, a.id === expanded)); });
			body.appendChild(list);
		}, { size: 'wide', centered: true });
	}

	// Real buttons rather than <details>: the modal's Tab handling only knows about links, buttons and fields
	function buildItem(a, index, isOpen) {
		const item = el('section', 'annItem');
		const heading = el('h3', 'annHeading');
		const toggle = el('button', 'annToggle');
		const panel = el('div', 'annPanel');
		toggle.type = 'button';
		panel.id = 'annPanel-' + index;
		toggle.setAttribute('aria-controls', panel.id);

		const text = el('span', 'annToggleText');
		text.append(el('span', 'annTitle', a.title), el('span', 'annDate', formatDate(shownDate(a))));
		const arrow = el('span', 'annArrow');
		arrow.setAttribute('aria-hidden', 'true');
		toggle.append(text, arrow);

		if (a.message) panel.appendChild(buildMessage(a.message));
		const link = buildLink(a.link);
		if (link) panel.appendChild(link);

		function setOpen(on) {
			toggle.setAttribute('aria-expanded', on ? 'true' : 'false');
			panel.hidden = !on;
		}

		// Glides the panel open or closed. The modal is centered, so it grows and shrinks smoothly
		// along with it. Clicking again partway turns around from wherever the panel has got to.
		let motion = null;
		function slide(opening) {
			const now = window.getComputedStyle(panel);
			const from = panel.hidden
				? { height: '0px', paddingBottom: '0px', opacity: 0 }
				: { height: panel.offsetHeight + 'px', paddingBottom: now.paddingBottom, opacity: now.opacity };
			if (motion) motion.cancel();
			motion = null;

			setOpen(opening);
			if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

			panel.hidden = false; // when closing, it stays until the glide is over
			const to = opening
				? { height: panel.offsetHeight + 'px', paddingBottom: window.getComputedStyle(panel).paddingBottom, opacity: 1 }
				: { height: '0px', paddingBottom: '0px', opacity: 0 };
			from.overflow = to.overflow = 'hidden';
			motion = panel.animate([from, to], { duration: 250, easing: 'ease' });
			motion.onfinish = function () {
				motion = null;
				panel.hidden = !opening;
			};
		}

		toggle.addEventListener('click', function () { slide(toggle.getAttribute('aria-expanded') !== 'true'); });
		setOpen(isOpen);

		heading.appendChild(toggle);
		item.append(heading, panel);
		return item;
	}

	// Lines → paragraphs and bullet lists. Built from text nodes, never innerHTML, so any HTML
	// in the file shows up as plain text.
	function buildMessage(message) {
		const box = el('div', 'annMessage');
		let block = null; // the <p> or <ul> being filled
		[].concat(message).join('\n').split('\n').forEach(function (line) {
			const text = line.trim();
			if (!text) { block = null; return; }
			const bullet = text.startsWith('- ');
			const tag = bullet ? 'UL' : 'P';
			if (!block || block.tagName !== tag) block = box.appendChild(el(tag));
			else if (!bullet) block.appendChild(el('br'));
			addText(bullet ? block.appendChild(el('li')) : block, bullet ? text.slice(2) : text);
		});
		return box;
	}

	// **bold** and *emphasis*
	function addText(node, text) {
		text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/).forEach(function (part) {
			if (/^\*\*[^*]+\*\*$/.test(part)) node.appendChild(el('strong', null, part.slice(2, -2)));
			else if (/^\*[^*]+\*$/.test(part)) node.appendChild(el('em', null, part.slice(1, -1)));
			else node.append(part);
		});
	}

	function buildLink(link) {
		if (!link || !link.url) return null;
		const a = el('a', 'annLink', link.label || 'Learn more');
		a.href = link.url;
		if (a.origin !== window.location.origin) { // other sites open in a new tab
			a.target = '_blank';
			a.rel = 'noopener';
		}
		return a;
	}

	// ---------- "new" dot on the menu's announcements button ----------

	function seenIds() {
		try { return JSON.parse(window.localStorage.getItem(SEEN_KEY)) || []; } catch (e) { return []; }
	}

	function setDot(on) {
		const btn = document.getElementById('menuAnnouncements');
		if (!btn) return;
		btn.classList.toggle('hasUnread', on); // shows .crwdUnreadDot (nav.css)
		btn.setAttribute('aria-label', on ? 'Announcements (new)' : 'Announcements');
	}

	function refreshDot() {
		loaded.then(function (items) {
			const seen = seenIds();
			setDot((items || []).some(function (a) { return seen.indexOf(a.id) === -1; }));
		});
	}

	function markSeen(items) {
		const seen = seenIds();
		const fresh = items.map(function (a) { return a.id; }).filter(function (id) { return seen.indexOf(id) === -1; });
		try { window.localStorage.setItem(SEEN_KEY, JSON.stringify(seen.concat(fresh).slice(-50))); } catch (e) { /* storage blocked: cleared for this page only */ }
		setDot(false);
	}

	refreshDot();
	// Back button can restore a page from before the announcements were opened
	window.addEventListener('pageshow', function (e) { if (e.persisted) refreshDot(); });

	// ---------- banner ----------

	function dismissedIds() {
		try { return JSON.parse(window.localStorage.getItem(DISMISSED_KEY)) || []; } catch (e) { return []; }
	}

	function dismiss(ids) {
		const all = dismissedIds().concat(ids).slice(-50);
		try { window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(all)); } catch (e) { /* storage blocked: gone for this page only */ }
	}

	loaded.then(function (items) {
		const flagged = (items || []).filter(function (a) { return a.banner === true; });
		// One banner at most: the newest. Once it's dismissed, an older one doesn't take its place.
		if (flagged.length && dismissedIds().indexOf(flagged[0].id) === -1) showBanner(flagged);
	});

	function showBanner(flagged) {
		const a = flagged[0];
		const banner = el('div', 'annBanner');
		banner.setAttribute('role', 'region');
		banner.setAttribute('aria-label', 'Announcement');

		const openBtn = el('button', 'annBannerOpen');
		openBtn.type = 'button';
		const icon = el('span', 'annBannerIcon');
		icon.setAttribute('aria-hidden', 'true');
		openBtn.append(icon, el('span', 'annBannerText', a.title));
		openBtn.addEventListener('click', function () {
			dismissBanner(); // opening it counts as seen
			open(a.id);
		});

		const closeBtn = el('button', 'annBannerClose');
		closeBtn.type = 'button';
		closeBtn.setAttribute('aria-label', 'Dismiss announcement');
		closeBtn.appendChild(el('span', 'annBannerCloseIcon'));

		banner.append(openBtn, closeBtn);
		document.body.prepend(banner); // in the normal page flow, so everything else moves down

		// The site header is position: fixed, so the banner can't push it. While any of the banner is
		// on screen the header is pinned just below it and scrolls with the page; after that it goes
		// back to being fixed at the top. (Swapping a class, not moving it on every scroll event,
		// keeps this smooth on phones.)
		const menuBtn = document.getElementById('menuButton');
		const header = menuBtn && menuBtn.closest('header');
		let height = 0;

		function place() {
			if (header) header.classList.toggle('isBelowBanner', window.scrollY < height);
		}
		function measure() {
			height = banner.offsetHeight; // changes when the text wraps
			if (header) header.style.setProperty('--annBannerHeight', height + 'px');
			place();
		}
		function remove() {
			sizeWatcher.disconnect();
			window.removeEventListener('scroll', place);
			window.removeEventListener('pageshow', onPageShow);
			banner.remove();
			// hasBanner stays: without it the global `* { transition: all }` slides the header up late
			if (header) header.classList.remove('isBelowBanner');
		}
		// Back button can restore a page from before the banner was dismissed
		function onPageShow(e) {
			if (e.persisted && dismissedIds().indexOf(a.id) !== -1) remove();
		}

		if (header) header.classList.add('hasBanner');
		const sizeWatcher = new ResizeObserver(measure);
		sizeWatcher.observe(banner);
		measure();
		window.addEventListener('scroll', place, { passive: true });
		window.addEventListener('pageshow', onPageShow);

		function dismissBanner() {
			dismiss(flagged.map(function (f) { return f.id; }));
			remove();
			if (menuBtn) menuBtn.focus({ preventScroll: true }); // the button they were on is gone
		}
		closeBtn.addEventListener('click', dismissBanner);
	}

	window.CrwdAnnouncements = { open: function () { return open(); } };
})();
