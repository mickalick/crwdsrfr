/*
 * js/spotlight.js — SRF Spotlight: the community's song of the week (home page hero)
 *
 *   • The card: same click-to-play card as a profile's Anthem (js/anthem.js). Once it's playing,
 *     nothing here touches it again, so only the listener (or leaving the page) can stop it.
 *   • The modal: what the Spotlight is, with tabs for voting (members), suggesting a song (anyone)
 *     and past Spotlights. Admins run it all from the Admin page's Spotlight tab (js/admin.js).
 *
 * Needs, loaded first: crwd-core.js, crwd-ui.js, anthem.js.
 * Database side: the three spotlight migrations. Every rule is enforced there, not here.
 * If the database has no song yet or can't be reached, the card uses data/spotlight.json instead.
 *
 * Anything people typed goes in with textContent, never innerHTML.
 */
(function () {
	'use strict';

	const NAME = 'The SRF Spotlight';
	const LOAD_TIMEOUT = 3000; // ms to wait on the database before using spotlight.json
	const REOPEN_MS = 15 * 60 * 1000; // signed in within this long of trying to vote: reopen the modal

	// YouTube and SoundCloud start on the first click and play the whole song.
	// Spotify and Apple Music need a second click, and usually only play a 30-second preview.
	// (The database has the same rule: spotlight_key() in the migrations.)
	const PROVIDERS = ['youtube', 'soundcloud', 'spotify', 'apple'];

	const core = window.CrwdCore;
	const ui = window.CrwdUI;
	const box = document.getElementById('spotlight');
	const cardEl = document.getElementById('spotlightCard');
	const infoBtn = document.getElementById('spotlightInfo');
	if (!box || !cardEl || !infoBtn) return;

	const online = !!(core && core.enabled && ui);

	// ---------------------------------------------------------------------
	// The card
	// ---------------------------------------------------------------------

	function playable(url) {
		const embed = anthemEmbed(url || '');
		return !!embed && PROVIDERS.includes(embed.provider);
	}

	function drawCard(song) {
		if (cardEl.querySelector('iframe')) return; // already playing: leave it alone
		const ok = !!song && playable(song.url);
		box.hidden = !ok && !online; // no song and no voting: nothing to show here
		cardEl.hidden = !ok;
		if (!ok) return;
		renderAnthemCard(cardEl, song.url, [song.title, song.artist].filter(Boolean).join(' — '), NAME);
	}

	async function songFromDatabase() {
		if (!online) return null;
		const timeout = new Promise(resolve => setTimeout(() => resolve({ data: null }), LOAD_TIMEOUT));
		const { data, error } = await Promise.race([core.sb.rpc('spotlight_current'), timeout]);
		if (error) console.warn('[spotlight] could not load the song', error);
		return (data && data[0]) || null;
	}

	async function songFromFile() {
		try {
			const res = await fetch('/data/spotlight.json');
			return res.ok ? await res.json() : null;
		} catch (e) {
			return null;
		}
	}

	async function loadCard() {
		let song = null;
		try { song = await songFromDatabase(); } catch (e) { console.warn('[spotlight]', e); }
		drawCard(song || await songFromFile());
	}

	// ---------------------------------------------------------------------
	// The modal
	// ---------------------------------------------------------------------

	let reopenBy = 0; // set when a signed-out person tries to vote

	function openModal() {
		ui.openDialog(buildModal, { size: 'wide', centered: true });
	}

	// Database calls: returns the data, or throws an Error whose message can be shown as-is
	async function call(name, args) {
		const { data, error } = await core.sb.rpc(name, args);
		if (error) throw core.friendlyError(error);
		return data;
	}

	const TABS = [['vote', 'Vote'], ['suggest', 'Suggest'], ['past', 'Past Spotlights']];

	function buildModal(body, kit) {
		const el = kit.el;

		const heading = kit.title('SRF <em>Spotlight</em>');
		heading.tabIndex = -1; // focus starts here, so phones don't open the keyboard
		heading.setAttribute('data-autofocus', '');
		body.append(
			heading,
			el('p', 'crwdModalText', 'Every week we feature a song at the top of the calendar, with help from the CRWD SRFR community. Vote for the next spotlight, or make a suggestion - new spotlights are picked every Monday.')
		);

		// ---- Tabs (arrow keys move between them, like the Admin page's) ----
		const bar = el('div', 'spotlightTabs');
		bar.setAttribute('role', 'tablist');
		bar.setAttribute('aria-label', 'Spotlight sections');
		body.appendChild(bar);
		const panelBox = el('div', 'spotlightPanels'); // around all three, so its height can glide between them
		body.appendChild(panelBox);
		const tabs = {}, panels = {};
		let current = null;

		function showTab(name) {
			TABS.forEach(([key]) => {
				const on = key === name;
				tabs[key].setAttribute('aria-selected', on ? 'true' : 'false');
				tabs[key].tabIndex = on ? 0 : -1;
				panels[key].hidden = !on;
			});
			current = name;
		}

		function selectTab(name, focus) {
			if (name !== current) window.CrwdMotion.resize(panelBox, () => showTab(name));
			if (focus) tabs[name].focus();
		}

		// For songs that finish loading: glides if their tab is the one showing
		function fill(panel, change) {
			if (panel.hidden) change();
			else window.CrwdMotion.resize(panelBox, change);
		}

		TABS.forEach(([key, label], i) => {
			const tab = tabs[key] = el('button', 'spotlightTab', label);
			tab.type = 'button';
			tab.id = 'spotlightTab-' + key;
			tab.setAttribute('role', 'tab');
			tab.setAttribute('aria-controls', 'spotlightPanel-' + key);
			tab.addEventListener('click', () => selectTab(key));
			tab.addEventListener('keydown', e => {
				const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
				if (!step) return;
				e.preventDefault();
				selectTab(TABS[(i + step + TABS.length) % TABS.length][0], true);
			});
			bar.appendChild(tab);

			const panel = panels[key] = el('div', 'spotlightPanel');
			panel.id = 'spotlightPanel-' + key;
			panel.setAttribute('role', 'tabpanel');
			panel.setAttribute('aria-labelledby', tab.id);
			panelBox.appendChild(panel);
		});

		showTab('vote'); // no animation for the first one
		buildVote(panels.vote, kit, fill, () => selectTab('suggest', true));
		buildSuggest(panels.suggest, kit);
		buildPast(panels.past, kit, fill);
	}

	// Song title (opens the link in a new tab, so people can listen first) + the lines under it
	function songText(el, song, details) {
		const text = el('div', 'spotlightSongText');
		const title = el('a', 'spotlightSongTitle', song.title);
		if (playable(song.url)) { // only ever YouTube / SoundCloud links
			title.href = song.url;
			title.target = '_blank';
			title.rel = 'noopener';
			title.setAttribute('aria-label', 'Listen to ' + song.title + ' by ' + song.artist + ' (opens in a new tab)');
		}
		text.append(title, el('span', 'spotlightSongArtist', song.artist));
		if (details) text.appendChild(el('span', 'spotlightNote', details));
		return text;
	}

	// ---- Vote ----
	// Remembered on this device, like the comments' Newest / Oldest
	const SORT_KEY = 'crwd-spotlight-sort';
	const SORT_LABELS = { hyped: 'Most Hyped', newest: 'Newest' };

	function savedSort() {
		try { return localStorage.getItem(SORT_KEY) === 'newest' ? 'newest' : 'hyped'; } catch (e) { return 'hyped'; }
	}

	function saveSort(sort) {
		try { localStorage.setItem(SORT_KEY, sort); } catch (e) { /* storage blocked: just this time */ }
	}

	async function buildVote(panel, kit, fill, goSuggest) {
		const el = kit.el;
		const error = kit.errorBox();
		const list = el('ul', 'spotlightList');
		list.appendChild(el('li', 'spotlightNote', 'Loading songs…'));

		// "12 songs to vote on" + the sort button. The button is the same as the comments' one:
		// its label is the current order, and pressing it switches to the other.
		const head = el('div', 'spotlightVoteHead');
		head.hidden = true; // until there are songs
		const count = el('span', 'spotlightNote');
		const sorter = el('button', 'crwdCommentsSort');
		sorter.type = 'button';
		const sorterLabel = el('span');
		const sorterIcon = el('span', 'icon iconSort');
		sorterIcon.setAttribute('aria-hidden', 'true');
		sorter.append(sorterLabel, sorterIcon);
		head.append(count, sorter);
		panel.append(head, error, list);

		let songs;
		try {
			songs = await call('spotlight_ballot');
		} catch (e) {
			list.replaceChildren(el('li', 'spotlightNote', 'Voting isn\'t available right now. Please try again later.'));
			return;
		}
		if (!songs.length) {
			const go = el('button', 'crwdLinkButton', 'Suggest the first one');
			go.type = 'button';
			go.addEventListener('click', goSuggest);
			const li = el('li', 'spotlightNote', 'No songs to vote on yet. ');
			li.appendChild(go);
			list.replaceChildren(li);
			return;
		}

		// One row per song, made once. Sorting only moves them, and voting doesn't: a song
		// never jumps away from under the button you just pressed.
		const rows = new Map(songs.map(song => {
			const row = el('li', 'spotlightSong');
			row.append(songText(el, song), voteButton(el, song, msg => kit.showError(error, msg)));
			return [song, row];
		}));
		const added = song => new Date(song.added_at || 0).getTime();
		const orders = {
			hyped: (a, b) => b.votes - a.votes || added(a) - added(b), // ties: the one that's waited longest
			newest: (a, b) => added(b) - added(a)
		};
		let sort = savedSort();

		function drawSort() {
			sorterLabel.textContent = SORT_LABELS[sort];
			sorter.setAttribute('aria-label', 'Current sort: ' + SORT_LABELS[sort] + ', select to switch');
			list.replaceChildren(...[...songs].sort(orders[sort]).map(song => rows.get(song)));
		}

		sorter.addEventListener('click', () => {
			sort = sort === 'hyped' ? 'newest' : 'hyped';
			saveSort(sort);
			drawSort();
		});
		count.textContent = songs.length + (songs.length === 1 ? ' song' : ' songs') + ' to vote on';
		fill(panel, () => {
			head.hidden = false;
			drawSort();
		});
	}

	// Same look and behavior as the hype button (hypeButton in js/crwd-social.js): one click votes, another
	// takes it back. The count changes right away, and goes back if the vote couldn't be saved.
	function voteButton(el, song, showError) {
		const btn = el('button', 'crwdChip crwdChipHype');
		btn.type = 'button';
		const count = el('span', 'crwdChipCount');
		btn.append(el('span', 'icon iconHype'), count);
		let busy = false;

		function draw() {
			count.textContent = song.votes > 0 ? song.votes : '';
			btn.classList.toggle('isEmpty', !(song.votes > 0));
			btn.classList.toggle('isActive', song.voted);
			btn.setAttribute('aria-pressed', song.voted ? 'true' : 'false');
			btn.setAttribute('aria-label', (song.voted ? 'Remove your vote for ' : 'Vote for ') + song.title + ' (' + song.votes + (song.votes === 1 ? ' vote)' : ' votes)'));
		}

		btn.addEventListener('click', async () => {
			if (!core.user) reopenBy = Date.now() + REOPEN_MS; // come back here after signing in
			if (!ui.requireSignIn() || busy) return;
			busy = true;
			showError('');
			const was = { votes: song.votes, voted: song.voted };
			song.voted = !was.voted;
			song.votes += was.voted ? -1 : 1;
			draw();
			btn.classList.toggle('isPopping', song.voted);
			try {
				song.votes = await call('vote_spotlight_song', { p_song: song.id, p_voting: song.voted }); // the real count
			} catch (e) {
				Object.assign(song, was);
				showError(e.message);
			}
			busy = false;
			draw();
		});
		btn.addEventListener('animationend', () => btn.classList.remove('isPopping'));
		draw();
		return btn;
	}

	// ---- Suggest ----
	function buildSuggest(panel, kit) {
		const el = kit.el;
		panel.append(
			el('p', 'crwdModalText', 'All songs are welcome - but we tend to favor local acts or those with an upcoming show.'),
			el('p', 'crwdModalText', 'No account needed. We check each song before it goes up for voting.')
		);
		const form = el('form', 'crwdForm');
		form.noValidate = true;
		const title = kit.field({ label: 'Song', name: 'spotlight-title', maxLength: 100, autocomplete: 'off' });
		const artist = kit.field({ label: 'Artist', name: 'spotlight-artist', maxLength: 100, autocomplete: 'off' });
		const link = kit.field({ label: 'Link', name: 'spotlight-link', type: 'url', maxLength: 300, autocomplete: 'off', hint: 'YouTube, SoundCloud, Spotify or Apple Music. Spotify and Apple Music only play a 30-second clip unless signed in, so we prefer YouTube or SoundCloud links.' });
		const error = kit.errorBox();
		const sent = el('p', 'crwdNotice', 'Thanks! We\'ll give it a quick check, then put it up for voting.');
		sent.setAttribute('role', 'status');
		const send = kit.submitButton('Send');
		form.append(title.wrap, artist.wrap, link.wrap, error, send);
		panel.appendChild(form);

		form.addEventListener('submit', async e => {
			e.preventDefault();
			sent.remove();
			const song = {
				p_title: title.input.value.trim(),
				p_artist: artist.input.value.trim(),
				p_url: link.input.value.trim()
			};
			if (!song.p_title || !song.p_artist) {
				kit.showError(error, 'Add the song and the artist.');
				(song.p_title ? artist : title).input.focus();
				return;
			}
			if (!playable(song.p_url)) {
				kit.showError(error, 'Add a link to a song on YouTube, SoundCloud, Spotify or Apple Music.');
				link.input.focus();
				return;
			}
			kit.showError(error, '');
			kit.setBusy(send, true, 'Sending…');
			try {
				await call('suggest_spotlight_song', song);
				form.reset();
				form.insertBefore(sent, send);
			} catch (ex) {
				kit.showError(error, ex.message);
			}
			kit.setBusy(send, false, 'Send');
		});
	}

	// ---- Past Spotlights ----
	// Grouped by year, newest first. The latest year starts open.
	async function buildPast(panel, kit, fill) {
		const el = kit.el;
		const note = el('p', 'spotlightNote', 'Loading songs…');
		panel.appendChild(note);

		let songs;
		try {
			songs = await call('spotlight_past');
		} catch (e) {
			note.textContent = 'Past Spotlights couldn\'t load right now.';
			return;
		}
		if (!songs.length) {
			note.textContent = 'Nothing here yet. Once a new song takes over, the last one moves here.';
			return;
		}

		const years = new Map(); // year → its songs, in the order they came (newest first)
		songs.forEach(song => {
			const year = new Date(song.featured_at).getFullYear();
			if (!years.has(year)) years.set(year, []);
			years.get(year).push(song);
		});
		fill(panel, () => panel.replaceChildren(...[...years].map(([year, group], i) => yearGroup(el, year, group, i === 0))));
	}

	function yearGroup(el, year, songs, open) {
		const wrap = el('div', 'spotlightYear');
		const heading = el('h3', 'spotlightYearHeading');
		const toggle = el('button', 'spotlightYearToggle', String(year));
		toggle.type = 'button';
		const chevron = el('span', 'spotlightYearChevron');
		chevron.setAttribute('aria-hidden', 'true');
		toggle.appendChild(chevron);
		heading.appendChild(toggle);

		const list = el('ul', 'spotlightList');
		list.id = 'spotlightYear-' + year;
		toggle.setAttribute('aria-controls', list.id);
		songs.forEach(song => {
			const row = el('li', 'spotlightSong');
			const day = new Date(song.featured_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
			row.appendChild(songText(el, song, day + (song.votes > 0 ? ' · ' + song.votes + (song.votes === 1 ? ' vote' : ' votes') : '')));
			list.appendChild(row);
		});

		toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
		list.hidden = !open;
		toggle.addEventListener('click', () => {
			const opening = toggle.getAttribute('aria-expanded') !== 'true';
			toggle.setAttribute('aria-expanded', opening ? 'true' : 'false');
			window.CrwdMotion.slide(list, opening);
		});

		wrap.append(heading, list);
		return wrap;
	}

	// ---------------------------------------------------------------------
	// Start
	// ---------------------------------------------------------------------

	if (online) {
		infoBtn.hidden = false;
		infoBtn.addEventListener('click', openModal);
		// Signed in after trying to vote: bring the modal back
		core.onChange(state => {
			if (!state.user || Date.now() > reopenBy) return;
			reopenBy = 0;
			if (!core.needsUsername()) openModal(); // (that one shows its own "pick a username" modal)
		});
	}
	loadCard();
})();
