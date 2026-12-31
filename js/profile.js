/*
 * js/profile.js — the /u/ profile page (crwdsrfr.com/u/?username)
 *
 * Needs (loaded before this file): crwd-core.js, nav.js, crwd-ui.js, anthem.js.
 *
 * Reads everything public from the `public_profiles` view, which already applies
 * each person's show/hide settings and blocks. The edit dialog works from the
 * signed-in owner's full row (CrwdCore.profile).
 *
 * Anything a user typed is inserted with textContent, never innerHTML.
 */
(function () {
	'use strict';

	const core = window.CrwdCore;
	const ui = window.CrwdUI;

	const DATA = { events: '/data/events.json', acts: '/data/acts.json', venues: '/data/venues.json' };
	const LIMITS = { displayName: 40, status: 140, area: 40, linkLabel: 40, links: 3, message: 2000, reportDetails: 1000,
		// More + History tabs (the database checks the same limits)
		artist: 80, prompts: 5, prompt: 100, answer: 500, history: 500, historyActs: 200 };

	// Preset prompts, in the order the Edit Profile dropdown lists them. Each can be added once; the titles can't be edited.
	// Saved in about.prompts as { type, prompt: title, answer }. Don't change a type once it's live: saved prompts use it.
	// (The title can change: it's always read from here.) top5's answer is one artist per line; a blank line keeps that rank empty.
	const PRESETS = [
		{ type: 'bwf', title: 'Best, Worst, First Shows', placeholder: 'Your best show, your worst show, and your first show!' },
		{ type: 'top5', title: 'Top 5 Artists' },
		{ type: 'bucket', title: 'Bucket List Shows', placeholder: 'Who do you still need to see live?' },
		{ type: 'repeat', title: 'Currently on Repeat', placeholder: 'What can\'t you stop listening to?' }
	];
	const CUSTOM = 'custom'; // "Custom Prompt": you write the title too, and can add as many as fit
	const REPORT_REASONS = [
		['spam', 'Spam or fake account'],
		['harassment', 'Harassment or bullying'],
		['hate', 'Hate speech'],
		['impersonation', 'Pretending to be someone else'],
		['inappropriate', 'Inappropriate content'],
		['other', 'Something else']
	];

	const $ = function (id) { return document.getElementById(id); };
	const els = {
		state: $('profileState'), stateText: $('profileStateText'), stateActions: $('profileStateActions'),
		hero: $('profileHero'), content: $('profileContent'),
		avatar: $('profileAvatar'), displayName: $('profileDisplayName'), username: $('profileUsername'),
		edit: $('profileEdit'), hype: $('profileHype'), hypeLabel: $('profileHypeLabel'), newPost: $('profileNewPost'),
		more: $('profileMore'), moreButton: $('profileMoreButton'), moreMenu: $('profileMoreMenu'),
		anthem: $('profileAnthem'), blurb: $('profileBlurb'), stats: $('profileStats'), links: $('profileLinks'),
		tabPosts: $('profileTabPosts'), tabHyped: $('profileTabHyped'), tabHistory: $('profileTabHistory'), tabMore: $('profileTabMore'),
		panelPosts: $('profilePanelPosts'), panelHyped: $('profilePanelHyped'), panelHistory: $('profilePanelHistory'), panelMore: $('profilePanelMore'),
		posts: $('profilePosts'), hyped: $('profileHyped'), historyTab: $('profileHistoryTab'), historyBar: $('profileHistoryBar'), historyCount: $('profileHistoryCount'), addShows: $('profileAddShows'), moreTab: $('profileMoreTab')
	};

	// Current page state
	let viewed = null;        // row from public_profiles
	let isOwner = false;
	let following = false;
	let followBusy = false;
	let posts = null;         // loaded once per profile
	let hypes = null;         // loaded the first time the Hyped tab opens
	let postsFilter = 'all';  // 'all' | 'board' | 'profile'
	let hypedFilter = 'event';// 'event' | 'act' | 'venue' | 'srfr' (SRFRs: owner only)
	let historyOpen = {};     // History years opened/closed by hand: { '2025': true }; the rest use the default
	let loadedForUser;        // which signed-in user the page was rendered for
	const jsonCache = {};

	// ------------------------------------------------------------------
	// Small helpers
	// ------------------------------------------------------------------

	function el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text != null) node.textContent = text;
		return node;
	}

	function at(username) {
		return '@' + username;
	}

	// The username in the URL: /u/?kevin (anything after & is ignored)
	function usernameFromUrl() {
		const raw = window.location.search.replace(/^\?/, '').split('&')[0];
		try { return decodeURIComponent(raw).trim().toLowerCase(); } catch (e) { return ''; }
	}

	function publicUrl(bucket, path) {
		return path ? core.sb.storage.from(bucket).getPublicUrl(path).data.publicUrl : null;
	}

	function loadJson(key) {
		if (!jsonCache[key]) {
			jsonCache[key] = fetch(DATA[key]).then(function (res) {
				if (!res.ok) throw new Error(DATA[key] + ' ' + res.status);
				return res.json();
			}).catch(function (err) {
				console.warn('[profile] could not load', DATA[key], err);
				delete jsonCache[key]; // let a later attempt retry
				return null;
			});
		}
		return jsonCache[key];
	}

	// 'YYYY-MM-DD' → { weekday: 'Sat', month: 'Oct', day: 31, label: 'Sat, Oct 31, 2026' }
	// Split the string directly; never round-trip calendar dates through UTC.
	function showDate(dateStr) {
		const parts = String(dateStr || '').split('-').map(Number);
		if (parts.length !== 3 || !parts[1]) return null;
		const d = new Date(parts[0], parts[1] - 1, parts[2]);
		return {
			weekday: d.toLocaleDateString('en-US', { weekday: 'short' }),
			month: d.toLocaleDateString('en-US', { month: 'short' }),
			day: parts[2],
			label: d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
		};
	}

	// "20:00" → "8:00 PM" (same as the calendar's)
	function showTime(t) {
		if (!t) return null;
		const hm = String(t).split(':').map(Number);
		if (isNaN(hm[0])) return null;
		return (hm[0] % 12 || 12) + ':' + String(hm[1] || 0).padStart(2, '0') + ' ' + (hm[0] >= 12 ? 'PM' : 'AM');
	}

	function todayStr() {
		const d = new Date();
		return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
	}

	// Timestamps (created_at etc.) are real moments in time, so Date is right here
	function monthYear(iso) {
		return new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
	}

	function postDate(iso) {
		return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
	}

	// The Max badge from crwd-ui.js. If that file is an older copy without it, skip the badge
	// instead of stopping the page.
	function maxBadge() {
		return ui && typeof ui.maxBadge === 'function' ? ui.maxBadge() : document.createTextNode('');
	}

	function plural(n, word) {
		return n.toLocaleString() + ' ' + word + (n === 1 ? '' : 's');
	}

	// Opens or closes an accordion with the site's shared animation (js/motion.js). Returns true if it's opening.
	function slideToggle(toggle, panel) {
		const opening = toggle.getAttribute('aria-expanded') !== 'true';
		toggle.setAttribute('aria-expanded', opening ? 'true' : 'false');
		window.CrwdMotion.slide(panel, opening);
		return opening;
	}

	// ------------------------------------------------------------------
	// Page states (loading / not found / blocked / errors)
	// ------------------------------------------------------------------

	function showState(text, actions) {
		els.hero.hidden = true;
		els.content.hidden = true;
		els.state.hidden = false;
		els.stateText.textContent = text;
		els.stateActions.replaceChildren();
		(actions || []).forEach(function (a) {
			const b = el(a.href ? 'a' : 'button', 'profileButton', a.label);
			if (a.href) b.href = a.href; else { b.type = 'button'; b.addEventListener('click', a.onClick); }
			els.stateActions.appendChild(b);
		});
	}

	function showBlocked(entry) {
		document.title = 'Blocked | CRWD SRFR';
		showState('You blocked ' + at(entry.username) + '. You won\'t see each other\'s profiles, posts or comments.', [{
			label: 'Unblock',
			onClick: async function () {
				this.disabled = true;
				const { error } = await core.sb.from('blocks').delete().eq('blocked_id', entry.user_id);
				if (error) { this.disabled = false; alert(core.friendlyError(error).message); return; }
				load();
			}
		}]);
	}

	function showPrivate(row) {
		document.title = at(row.username) + ' | CRWD SRFR';
		const name = at(row.username);
		if (row.profile_visibility === 'members' && !core.user) {
			showState(name + ' only shares their profile with CRWD SRFR members. Sign in to see it.',
				[{ label: 'Sign In', onClick: function () { ui.openAuth('signin'); } }]);
		} else if (row.profile_visibility === 'connections') {
			showState(name + ' only shares their profile with people they\'re chatting with.');
		} else {
			showState(name + '\'s profile is private.');
		}
	}

	// ------------------------------------------------------------------
	// Loading
	// ------------------------------------------------------------------

	// quiet: refresh in place (after saving edits) without flashing the loading message
	async function load(quiet) {
		loadedForUser = core.user ? core.user.id : null;
		closeMoreMenu();
		posts = null;
		hypes = null;
		historyOpen = {};

		if (!core.enabled) {
			showState('Profiles are unavailable right now. Please try again in a bit.');
			return;
		}

		const username = usernameFromUrl();

		// /u/ with no name: signed-in people go to their own profile
		if (!username) {
			if (core.profile && !core.needsUsername()) { window.location.replace(core.profileUrl(core.profile.username)); return; }
			showState('Sign in to see your profile.', core.user ? [] : [{ label: 'Sign In', onClick: function () { ui.openAuth('signin'); } }]);
			return;
		}

		if (!quiet) showState('Loading profile…');
		const { data: row, error } = await core.sb.from('public_profiles').select('*').eq('username', username).maybeSingle();
		if (error) {
			console.error('[profile]', error);
			showState('We couldn\'t load this profile. Please try again in a bit.');
			return;
		}

		if (!row) {
			// Hidden because I blocked them? Offer Unblock instead of "not found".
			if (core.user) {
				const { data: blocked } = await core.sb.rpc('my_blocked_users');
				const entry = (blocked || []).find(function (b) { return b.username === username; });
				if (entry) { showBlocked(entry); return; }
			}
			document.title = 'Profile not found | CRWD SRFR';
			showState('We couldn\'t find ' + at(username) + '.', [{ label: 'Back to the Calendar', href: '/' }]);
			return;
		}

		viewed = row;
		isOwner = !!(core.user && core.user.id === row.id);

		// Hidden by their Profile Visibility setting (Settings → Privacy)
		if (!isOwner && row.profile_visible === false) { showPrivate(row); return; }

		following = false;
		if (core.user && !isOwner) {
			const { data } = await core.sb.from('follows').select('followee_id')
				.eq('follower_id', core.user.id).eq('followee_id', row.id).maybeSingle();
			following = !!data;
		}

		render();
		openWelcome();
	}

	// Just registered (crwd-ui.js sends new accounts to /u/?name&welcome): open Edit Profile with a welcome note.
	// The flag comes off the URL first, so a refresh or the back button doesn't open it again.
	function openWelcome() {
		if (!/&welcome(=|&|$)/.test(window.location.search)) return;
		history.replaceState(null, '', window.location.pathname + window.location.search.replace(/&welcome(=[^&]*)?/, '') + window.location.hash);
		if (isOwner) openEditDialog({ welcome: true });
	}

	// ------------------------------------------------------------------
	// Rendering
	// ------------------------------------------------------------------

	function render() {
		const v = viewed;
		document.title = at(v.username) + ' | CRWD SRFR';
		els.state.hidden = true;
		els.hero.hidden = false;
		els.content.hidden = false;

		// Hero background (pro only; the view returns null otherwise)
		const heroUrl = publicUrl('profile-heroes', v.hero_path);
		els.hero.classList.toggle('hasImage', !!heroUrl);
		els.hero.style.backgroundImage = heroUrl ? 'url("' + heroUrl.replace(/"/g, '%22') + '")' : '';

		// Avatar
		els.avatar.replaceChildren();
		const avatarUrl = core.avatarUrl(v.avatar_path);
		if (avatarUrl) {
			const img = el('img'); img.src = avatarUrl; img.alt = '';
			els.avatar.appendChild(img);
			els.avatar.classList.remove('isEmpty');
		} else {
			els.avatar.appendChild(el('span', 'icon profileAvatarIcon'));
			els.avatar.classList.add('isEmpty');
		}

		// Names: display name (if set and shown) on top, @username below.
		// Without one, the username becomes the headline.
		els.displayName.hidden = false;
		if (v.display_name) {
			els.displayName.textContent = v.display_name;
			els.username.textContent = at(v.username);
			els.username.hidden = false;
		} else {
			els.displayName.textContent = at(v.username);
			els.username.hidden = true;
		}
		// Max badge goes after the @username, wherever it is
		if (v.max_badge) (v.display_name ? els.username : els.displayName).appendChild(maxBadge());

		// Actions
		els.edit.hidden = !isOwner;
		els.newPost.hidden = !isOwner || !window.CrwdComposer;
		els.hype.hidden = isOwner;
		els.more.hidden = isOwner;
		renderMessageOption(v.accepts_requests !== false);
		renderHypeButton();

		// Anthem card (renderAnthemCard hides the box when there's no valid link)
		renderAnthemCard(els.anthem, v.anthem_url, v.anthem_title);
		els.hero.classList.toggle('hasAnthem', !els.anthem.hidden);

		renderAbout();
		renderHistoryTab();
		renderMoreTab();
		showTab('posts'); // no animation: the page is just loading
		loadPosts();
	}

	// Message stays in the menu, greyed out with a note, when they've turned message requests off
	// (Settings → Privacy). aria-disabled (not disabled) keeps it focusable and its hover text working.
	function renderMessageOption(allowed) {
		const b = els.moreMenu.querySelector('[data-action="message"]');
		const old = b.querySelector('.profileMoreNote');
		if (old) old.remove();
		b.classList.toggle('isDisabled', !allowed);
		if (allowed) {
			b.removeAttribute('aria-disabled');
			b.removeAttribute('aria-label');
			b.removeAttribute('title');
			b.removeAttribute('aria-describedby');
		} else {
			b.setAttribute('aria-disabled', 'true');
			b.setAttribute('aria-label', 'Message'); // the note is read as its description, not part of the name
			b.title = 'User does not allow message requests';
			const note = el('span', 'profileMoreNote', 'User does not allow message requests');
			note.id = 'profileMessageNote';
			b.appendChild(note);
			b.setAttribute('aria-describedby', note.id);
		}
	}

	function renderHypeButton() {
		els.hypeLabel.textContent = following ? 'Hyped' : 'Hype';
		els.hype.classList.toggle('isActive', following);
		els.hype.setAttribute('aria-pressed', following ? 'true' : 'false');
		els.hype.setAttribute('aria-label', (following ? 'Stop hyping ' : 'Hype ') + at(viewed.username));
	}

	function renderAbout() {
		const v = viewed;

		// Blurb (the "status" column; null when empty or hidden). Visitors see nothing when it's empty.
		els.blurb.classList.toggle('isEmpty', !v.status);
		els.blurb.textContent = v.status || (isOwner ? '*crickets*' : '');
		els.blurb.hidden = !v.status && !isOwner;

		// Facts: area, established, hype count
		els.stats.replaceChildren();
		function stat(label, value, note) {
			const row = el('div', 'profileStat');
			row.appendChild(el('dt', null, label));
			const dd = el('dd', null, value);
			if (note) dd.appendChild(el('span', 'profileStatNote', note));
			row.appendChild(dd);
			els.stats.appendChild(row);
		}
		if (v.area) stat('Area', v.area);
		if (v.joined_at) stat('Established', monthYear(v.joined_at));
		if (v.follower_count != null) {
			// Owners always get their count back; flag it when it's hidden from everyone else
			const hiddenForOthers = isOwner && core.profile && core.profile.show_follower_count === false;
			stat('Hypes', Number(v.follower_count).toLocaleString(), hiddenForOthers ? 'Only you can see this' : null);
		}
		els.stats.hidden = !els.stats.children.length;

		// Links
		els.links.replaceChildren();
		(Array.isArray(v.links) ? v.links : []).slice(0, LIMITS.links).forEach(function (link) {
			if (!link || !/^https:\/\//.test(link.url || '')) return;
			const li = el('li');
			const a = el('a', 'profileLink', link.label || link.url);
			a.href = link.url;
			a.target = '_blank';
			a.rel = 'noopener nofollow ugc';
			li.appendChild(a);
			els.links.appendChild(li);
		});
		els.links.hidden = !els.links.children.length;
	}

	// ------------------------------------------------------------------
	// History tab (shows they've been to) and More tab (prompts)
	// ------------------------------------------------------------------

	function presetFor(type) {
		return PRESETS.find(function (p) { return p.type === type; }) || null;
	}

	// A profile's prompts, in order: [{ type, prompt, answer }]. Works on public_profiles rows and your own full row.
	// Profiles saved before the More tab kept Bio, Best/Worst/First and Top 5 Artists in their own fields: those come
	// first, as prompts. They move over for good the next time that person saves Edit Profile.
	function profilePrompts(row) {
		const a = row.about && typeof row.about === 'object' ? row.about : {};
		const out = [];
		const has = function (type) { return out.some(function (p) { return p.type === type; }); };
		const add = function (type, prompt, answer) {
			const preset = presetFor(type);
			out.push({ type: preset ? type : CUSTOM, prompt: preset ? preset.title : prompt, answer: answer });
		};

		if (row.bio) add(CUSTOM, 'Bio', row.bio);
		if (a.bwf) add('bwf', null, String(a.bwf));
		const top = Array.isArray(a.top_artists) ? a.top_artists.map(function (n) { return String(n || '').trim(); }) : [];
		if (top.some(Boolean)) add('top5', null, top.join('\n'));

		(Array.isArray(a.prompts) ? a.prompts : []).forEach(function (p) {
			if (!p || !p.prompt || !p.answer) return;
			let type = p.type;
			if (!type) {
				// An older custom prompt with the same title as a preset becomes that preset.
				// (Not Top 5: free text doesn't always split into five names.)
				const title = String(p.prompt).trim().toLowerCase();
				const match = PRESETS.find(function (x) { return x.type !== 'top5' && x.title.toLowerCase() === title; });
				type = match ? match.type : CUSTOM;
			}
			if (type !== CUSTOM && has(type)) type = CUSTOM; // each preset only once
			add(type, String(p.prompt), String(p.answer));
		});
		return out;
	}

	// Show History, newest first; entries without a date go last (in the order they were added)
	function sortHistory(list) {
		return list.slice().sort(function (a, b) {
			if (a.date && b.date) return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
			return a.date ? -1 : b.date ? 1 : 0;
		});
	}

	// 'YYYY-MM-DD' → 'Oct 14, 2026' (split directly; never through UTC)
	function historyDate(dateStr) {
		const d = showDate(dateStr);
		if (!d) return '';
		const parts = String(dateStr).split('-').map(Number);
		return d.month + ' ' + parts[2] + ', ' + parts[0];
	}

	// A titled card on the More tab
	function tabBlock(box, title) {
		const section = el('section', 'profileAboutBlock');
		section.appendChild(el('h2', 'profileAboutHeading', title));
		box.appendChild(section);
		return section;
	}

	// "12 shows" + Add Shows (owner), then the shows grouped by year: one tile per show, like the Hyped tab's venues.
	// The owner's tiles have a ✕ instead of the hype button.
	function renderHistoryTab() {
		const v = viewed;
		const a = v.about && typeof v.about === 'object' ? v.about : {};
		const list = els.historyTab;
		const shows = sortHistory((Array.isArray(a.history) ? a.history : []).filter(function (h) { return h && h.acts; }));

		els.addShows.hidden = !isOwner || !(window.CrwdComposer && window.CrwdComposer.venuePicker);
		els.historyCount.textContent = shows.length ? plural(shows.length, 'show') : '';
		els.historyBar.hidden = !isOwner && !shows.length;

		// Sharing turned off in Edit Profile: the database leaves the shows out for everyone else
		const notShared = v.history_visible === false;
		if (!shows.length) {
			emptyMessage(list, isOwner ? 'You haven\'t added any shows yet. Use Add Shows to list the ones you\'ve been to.'
				: notShared ? at(v.username) + ' keeps their show history private.'
				: at(v.username) + ' hasn\'t added any shows yet.');
		} else {
			list.replaceChildren();
			// Already sorted newest first, so the years come out in order too, with undated shows last
			const years = new Map();
			shows.forEach(function (h) {
				const year = String(h.date || '').split('-')[0]; // split directly; never through UTC
				if (!years.has(year)) years.set(year, []);
				years.get(year).push(h);
			});
			let first = true;
			years.forEach(function (yearShows, year) {
				list.appendChild(historyYear(year, yearShows, first));
				first = false;
			});
		}
		if (isOwner && notShared) list.prepend(el('li', 'profileHypedPrivate', 'You are not currently sharing your show history.'));
	}

	// One year's shows under a heading that opens/closes them, like the Edit Profile sections.
	// Only the first (most recent) year starts open. A year opened or closed by hand stays that way
	// when the list is redrawn after adding or removing a show.
	function historyYear(year, shows, isFirst) {
		const key = year || 'undated';
		const li = el('li', 'profileHistoryYear');
		const heading = el('h2', 'profileHistoryYearHeading');
		const toggle = el('button', 'profileSectionToggle');
		toggle.type = 'button';
		toggle.setAttribute('aria-controls', 'profileHistoryYear-' + key);
		const chevron = el('span', 'profileSectionChevron');
		chevron.setAttribute('aria-hidden', 'true');
		toggle.append(el('span', null, year || 'No Date'), chevron);
		heading.appendChild(toggle);

		const tiles = el('ul', 'profileHyped profileHistoryYearShows');
		tiles.id = 'profileHistoryYear-' + key;
		shows.forEach(function (h) { tiles.appendChild(historyTile(h)); });

		const startOpen = key in historyOpen ? historyOpen[key] : isFirst;
		toggle.setAttribute('aria-expanded', startOpen ? 'true' : 'false');
		tiles.hidden = !startOpen;
		toggle.addEventListener('click', function () {
			historyOpen[key] = slideToggle(toggle, tiles);
		});

		li.append(heading, tiles);
		return li;
	}

	function historyTile(h) {
		const li = hypedRow({ title: h.acts, meta: [historyDate(h.date), h.venue].filter(Boolean).join(' · ') || null });
		li.classList.add('isShow');
		if (!isOwner) return li;
		li.classList.add('hasAction');
		const remove = removeButton('Remove ' + h.acts + (h.date ? ', ' + historyDate(h.date) : '') + ' from your history');
		remove.addEventListener('click', function () { openRemoveShowDialog(h, li); });
		li.appendChild(remove);
		return li;
	}

	function renderMoreTab() {
		const box = els.moreTab;
		box.replaceChildren();

		profilePrompts(viewed).forEach(function (p) {
			const section = tabBlock(box, p.prompt);
			if (p.type !== 'top5') { section.appendChild(el('p', 'profileAboutText', p.answer)); return; }
			// Ranks keep their numbers even when one is left blank
			const ol = el('ol', 'profileTopArtists');
			p.answer.split('\n').slice(0, 5).forEach(function (line, i) {
				const name = line.trim();
				if (!name) return;
				const li = el('li');
				li.value = i + 1;
				li.append(el('span', 'profileTopRank', String(i + 1)), el('span', null, name));
				ol.appendChild(li);
			});
			section.appendChild(ol);
		});

		if (!box.children.length) {
			emptyMessage(box, isOwner
				? 'You haven\'t added any prompts yet. Add your top 5 artists, bucket list shows, and more from Edit Profile.'
				: at(viewed.username) + ' hasn\'t added anything here yet.');
		}
	}

	// ------------------------------------------------------------------
	// Tabs + filters
	// ------------------------------------------------------------------

	const TABS = ['posts', 'hyped', 'history', 'more'];
	const TAB_PARTS = {
		posts: [els.tabPosts, els.panelPosts], hyped: [els.tabHyped, els.panelHyped],
		history: [els.tabHistory, els.panelHistory], more: [els.tabMore, els.panelMore]
	};
	function tabParts(name) { return TAB_PARTS[name]; }

	// One box around the four panels, so its height can glide from one tab's to the next (js/motion.js)
	const panelBox = el('div', 'profilePanels');
	els.panelPosts.before(panelBox);
	panelBox.append(els.panelPosts, els.panelHyped, els.panelHistory, els.panelMore);
	let currentTab = null;

	function showTab(name) {
		currentTab = name;
		TABS.forEach(function (t) {
			const parts = tabParts(t), on = t === name;
			parts[0].setAttribute('aria-selected', on ? 'true' : 'false');
			parts[0].tabIndex = on ? 0 : -1;
			parts[1].hidden = !on;
		});
		if (name === 'hyped' && hypes === null) loadHypes();
	}

	function selectTab(name) {
		if (name === currentTab) { showTab(name); return; } // already there (Hyped tries again if it didn't load)
		window.CrwdMotion.resize(panelBox, function () { showTab(name); });
	}

	function setFilter(group, attr, value) {
		group.querySelectorAll('.toggle-button').forEach(function (b) {
			const on = b.dataset[attr] === value;
			b.classList.toggle('active', on);
			b.setAttribute('aria-pressed', on ? 'true' : 'false');
		});
	}

	function emptyMessage(container, text) {
		container.replaceChildren(el(container.tagName === 'UL' ? 'li' : 'p', 'profileEmpty', text));
	}

	// ------------------------------------------------------------------
	// Posts tab
	// ------------------------------------------------------------------

	async function loadPosts() {
		const forProfile = viewed.id;
		emptyMessage(els.posts, 'Loading posts…');

		// Database rules decide what's visible: everyone sees approved board posts,
		// approved profile posts if the owner shows them, and owners see all of their own.
		const { data, error } = await core.sb.from('posts')
			.select('id, legacy_id, author_id, destination, post_type, title, opener, media, closer, hero, venue_id, venue_name, show_date, act_ids, act_names, credit, status, created_at')
			.eq('author_id', forProfile)
			.order('created_at', { ascending: false })
			.limit(60);
		if (!viewed || viewed.id !== forProfile) return; // navigated away meanwhile
		if (error) { console.error('[profile]', error); emptyMessage(els.posts, 'Posts couldn\'t load right now.'); return; }

		posts = data || [];
		// Hype + comment counts, and which ones I've hyped
		const stats = await window.CrwdSocial.loadStats('post', posts.map(function (p) { return p.id; }));
		if (!viewed || viewed.id !== forProfile) return;
		posts.forEach(function (p) { p.stats = stats[p.id]; });
		renderPosts();
	}

	function renderPosts() {
		if (posts === null) return;
		const list = posts.filter(function (p) { return postsFilter === 'all' || p.destination === postsFilter; });

		if (!list.length) {
			let msg;
			if (postsFilter === 'profile' && !isOwner && viewed.posts_visible === false) msg = at(viewed.username) + ' keeps their profile posts private.';
			else if (isOwner) msg = postsFilter === 'board' ? 'You haven\'t posted to the Board yet.' : postsFilter === 'profile' ? 'You haven\'t posted to your profile yet.' : 'You haven\'t posted anything yet.';
			else msg = at(viewed.username) + ' hasn\'t posted ' + (postsFilter === 'board' ? 'to the Board ' : postsFilter === 'profile' ? 'to their profile ' : '') + 'yet.';
			emptyMessage(els.posts, msg);
			return;
		}

		closePostMenu();
		els.posts.replaceChildren();
		list.forEach(function (p) { els.posts.appendChild(postCard(p)); });
		showLinkedPost();
	}

	// The posts currently listed (the All / Board / Profile filter applies)
	function listedPosts() {
		return (posts || []).filter(function (p) { return postsFilter === 'all' || p.destination === postsFilter; });
	}

	// ------------------------------------------------------------------
	// Full post in a modal — the same one the Board uses (js/crwd-post.js)
	// ------------------------------------------------------------------

	// Venues, acts and genres for the post's Show Details; loaded the first time a post opens
	let postContext = null;
	function loadPostContext() {
		if (!postContext) {
			const bm = window.BoardMedia;
			postContext = Promise.all([bm.fetchVenueLookup(), bm.fetchActsList(), bm.fetchGenreMeta()])
				.then(function (r) { return { venueLookup: r[0], actsList: r[1], genreMeta: r[2] }; });
		}
		return postContext;
	}

	async function openPost(p) {
		if (!window.CrwdPost || !window.BoardMedia) return;
		const ctx = await loadPostContext();
		const list = listedPosts();
		const author = { username: viewed.username, avatar_path: viewed.avatar_path, max_badge: viewed.max_badge };
		const items = list.map(function (row) {
			return window.BoardMedia.withActs(window.BoardMedia.toItem(row, author), ctx.actsList);
		});
		closePostMenu();
		window.CrwdPost.open({
			items: items,
			index: Math.max(0, list.indexOf(p)),
			context: { venueLookup: ctx.venueLookup, genreMeta: ctx.genreMeta },
			getStats: function (id) { const row = posts.find(function (x) { return x.id === id; }); return row && row.stats; },
			onStatsChange: function (id, next) {
				const row = posts.find(function (x) { return x.id === id; });
				if (!row) return;
				row.stats = next;
				const card = document.getElementById('post-' + id);
				if (card) renderPostFoot(card, row);
			},
			hashFor: function (item) { return '#post-' + item.id; },
			shareUrl: function (item) { return postLink(item); }
		});
	}

	// ------------------------------------------------------------------
	// Post kebab menu: Share / Delete (author) or Share / Report (everyone else)
	// ------------------------------------------------------------------

	let openPostMenu = null; // { button, menu } of the menu that's open, if any

	function postMenu(p) {
		const wrap = el('div', 'profilePostMore');
		const button = el('button', 'profilePostMoreButton');
		button.type = 'button';
		button.setAttribute('aria-label', 'Post options');
		button.setAttribute('aria-haspopup', 'true');
		button.setAttribute('aria-expanded', 'false');
		button.appendChild(el('span', 'icon iconKebab'));
		const menu = el('ul', 'profileMoreMenu profilePostMenu');
		menu.hidden = true;

		function item(label, onClick, danger) {
			const li = el('li');
			const b = el('button', 'profileMoreItem' + (danger ? ' isDanger' : ''), label);
			b.type = 'button';
			b.addEventListener('click', function () { closePostMenu(); onClick(); });
			li.appendChild(b);
			menu.appendChild(li);
		}
		// Only approved posts are visible to others, so only they get a link worth sharing
		if (p.status === 'approved') item('Share Post', function () { sharePost(p, button); });
		if (isOwner) item('Delete Post', function () { openDeletePostDialog(p); }, true);
		else item('Report Post', function () { if (ui.requireSignIn()) openReportDialog(p); }, true);

		button.addEventListener('click', function (e) {
			const wasOpen = openPostMenu && openPostMenu.menu === menu;
			closePostMenu();
			closeMoreMenu();
			if (wasOpen) return;
			menu.hidden = false;
			button.setAttribute('aria-expanded', 'true');
			button.classList.add('open');
			openPostMenu = { button: button, menu: menu };
			if (e.detail === 0) menu.querySelector('button').focus({ preventScroll: true }); // keyboard users
		});

		wrap.append(button, menu);
		return wrap;
	}

	function closePostMenu(returnFocus) {
		if (!openPostMenu) return;
		const m = openPostMenu;
		openPostMenu = null;
		m.menu.hidden = true;
		m.button.setAttribute('aria-expanded', 'false');
		m.button.classList.remove('open');
		if (returnFocus) m.button.focus({ preventScroll: true });
	}

	function postLink(p) {
		return window.location.origin + core.profileUrl(viewed.username) + '#post-' + p.id;
	}

	// Phones get the system share sheet; everything else copies the link
	async function sharePost(p, anchor) {
		const url = postLink(p);
		if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
			try { await navigator.share({ title: 'Post by ' + at(viewed.username) + ' on CRWD SRFR', url: url }); } catch (e) { /* closed the sheet */ }
			return;
		}
		let copied = false;
		try { await navigator.clipboard.writeText(url); copied = true; } catch (e) { /* not allowed */ }
		if (!copied) { window.prompt('Copy this link:', url); return; }
		flashNote(anchor, 'Link copied');
	}

	// Small "Link copied" bubble under a button
	function flashNote(anchor, text) {
		const note = el('span', 'profilePostNote', text);
		note.setAttribute('role', 'status');
		anchor.parentNode.appendChild(note);
		setTimeout(function () { note.classList.add('isLeaving'); }, 1400);
		setTimeout(function () { note.remove(); }, 1800);
	}

	function openDeletePostDialog(p) {
		ui.openDialog(function (body, kit) {
			body.appendChild(kit.title('Delete this <em>post</em>?'));
			body.appendChild(kit.el('p', 'crwdModalText', 'It will be removed from your profile' + (p.destination === 'board' ? ' and the Board' : '') + ', along with its hypes and comments. This can\'t be undone.'));
			const err = kit.errorBox();
			const btn = kit.el('button', 'crwdButton isDanger', 'Delete post');
			btn.type = 'button';
			const cancel = kit.el('p', 'crwdModalSwitch');
			const cancelBtn = kit.el('button', 'crwdLinkButton', 'Keep it');
			cancelBtn.type = 'button';
			cancelBtn.setAttribute('data-autofocus', ''); // the safe choice gets focus
			cancelBtn.addEventListener('click', kit.close);
			cancel.appendChild(cancelBtn);
			body.append(err, btn, cancel);

			btn.addEventListener('click', async function () {
				kit.showError(err, '');
				kit.setBusy(btn, true, 'Deleting…');
				const { error } = await core.sb.from('posts').delete().eq('id', p.id);
				if (error) { kit.setBusy(btn, false, 'Delete post'); kit.showError(err, core.friendlyError(error).message); return; }
				// Clean up the post's images (best effort; the post itself is already gone)
				// (only uploaded files: "/board/…" ones belong to the site)
				const files = (p.media || []).concat(p.hero ? [p.hero] : [])
					.flatMap(function (m) { return [m.src, m.thumb]; })
					.filter(function (src) { return src && src.charAt(0) !== '/'; });
				if (files.length) core.sb.storage.from('post-media').remove(files);
				posts = posts.filter(function (x) { return x.id !== p.id; });
				renderPosts();
				kit.close();
			});
		});
	}

	// A shared link (/u/?name#post-<id>) opens that post once it's on the page
	let linkedPostShown = false;
	function showLinkedPost() {
		if (linkedPostShown) return;
		const m = /^#post-([\w-]+)$/.exec(window.location.hash);
		if (!m) { linkedPostShown = true; return; }
		const card = document.getElementById('post-' + m[1]);
		if (!card) return;
		linkedPostShown = true;
		card.classList.add('isLinked');
		card.scrollIntoView({ block: 'center' });
		const p = posts.find(function (x) { return x.id === m[1]; });
		if (p) openPost(p);
	}

	// Post type on the card's bottom left, same wording as the Board's tiles
	const POST_TYPE_LABEL = { shot: 'Shot', gallery: 'Gallery', discussion: 'Discussion' };

	function postCard(p) {
		const card = el('article', 'profilePost');

		const head = el('div', 'profilePostHead');
		// Plain text: you're already on their profile
		const author = el('span', 'profilePostUser', at(viewed.username));
		if (viewed.max_badge) author.appendChild(maxBadge());
		head.appendChild(author);

		// Right side: date, where it was posted (icon), then the post's menu
		const where = el('span', 'profilePostWhere');
		const time = el('time', 'profilePostDate', postDate(p.created_at));
		time.dateTime = p.created_at;
		const onBoard = p.destination === 'board';
		const icon = el('span', 'icon profilePostPlace ' + (onBoard ? 'iconBoard' : 'iconProfile'));
		icon.setAttribute('role', 'img');
		icon.setAttribute('aria-label', onBoard ? 'Board Post' : 'Profile Post');
		icon.title = onBoard ? 'Board Post' : 'Profile Post';
		where.append(time, icon, postMenu(p));
		head.appendChild(where);
		card.id = 'post-' + p.id; // so a shared link can jump straight to it
		card.appendChild(head);

		// Title opens the full post; so does clicking anywhere else on the card
		const title = el('button', 'profilePostTitle', p.title);
		title.type = 'button';
		card.appendChild(title);
		if (p.opener) card.appendChild(el('p', 'profilePostBody', p.opener));

		// A post with a cover shows just the cover; otherwise up to 4 of its photos/videos
		const pictures = (p.hero ? [p.hero] : (p.media || []))
			.map(function (m) { return m.thumb || (m.type === 'video' ? null : m.src); })
			.filter(Boolean)
			.slice(0, 4);
		if (pictures.length) {
			const grid = el('div', 'profilePostMedia');
			grid.dataset.count = String(pictures.length);
			pictures.forEach(function (src) {
				const img = el('img');
				img.src = /^\/(?![\/\\])/.test(src) ? src : publicUrl('post-media', src); // "/board/…" = the site's own file
				img.alt = '';
				img.loading = 'lazy';
				grid.appendChild(img);
			});
			// More than one shot: the Board's stacked-squares badge, top right (board.css)
			if ((p.media || []).length > 1) {
				const stack = el('span', 'boardTileStackBadge');
				stack.setAttribute('aria-hidden', 'true');
				grid.appendChild(stack);
			}
			card.appendChild(grid);
		}

		card.appendChild(el('div', 'profilePostFoot'));
		renderPostFoot(card, p);

		card.addEventListener('click', function (e) {
			// The ⋮ menu does its own thing
			if (e.target.closest('a, .profilePostMore')) return;
			openPost(p);
		});
		return card;
	}

	// Bottom row: post type on the left; on the right, hype + comment counts (display
	// only, open the post to use them) or — for a post only its author can see — its review status
	function renderPostFoot(card, p) {
		const foot = card.querySelector('.profilePostFoot');
		foot.replaceChildren();
		foot.appendChild(el('span', 'profilePostType', POST_TYPE_LABEL[p.post_type] || 'Post'));
		const right = el('span', 'profilePostCounts');
		foot.appendChild(right);
		if (p.status === 'pending') { right.appendChild(el('span', 'profileBadge isPending', 'Pending review')); return; }
		if (p.status === 'rejected') { right.appendChild(el('span', 'profileBadge isRejected', 'Not approved')); return; }
		const s = p.stats || { hypes: 0, comments: 0 };
		[[s.hypes, 'iconHype', 'hype'], [s.comments, 'iconComment', 'comment']].forEach(function (c) {
			if (!(c[0] > 0)) return;
			const badge = el('span', 'profilePostCount');
			badge.setAttribute('aria-label', c[0] + ' ' + c[2] + (c[0] === 1 ? '' : 's'));
			const icon = el('span', 'icon ' + c[1]);
			icon.setAttribute('aria-hidden', 'true');
			badge.append(icon, Number(c[0]).toLocaleString());
			right.appendChild(badge);
		});
	}

	// ------------------------------------------------------------------
	// Hyped tab
	// ------------------------------------------------------------------

	async function loadHypes() {
		const forProfile = viewed.id;
		emptyMessage(els.hyped, 'Loading…');
		const { data, error } = await core.sb.rpc('get_profile_hypes', { profile_id: forProfile });
		if (!viewed || viewed.id !== forProfile) return;
		if (error) { console.error('[profile]', error); hypes = null; emptyMessage(els.hyped, 'Hypes couldn\'t load right now.'); return; }
		hypes = data || [];
		renderHyped(true);
	}

	// Which Hyped lists this visitor can see. Owners see all of them, plus SRFRs (the people they've hyped),
	// which is never shown to anyone else.
	function visibleHypeKinds() {
		if (isOwner) return ['event', 'venue', 'act', 'srfr'];
		const flags = { event: 'hyped_shows_visible', venue: 'hyped_venues_visible', act: 'hyped_acts_visible' };
		return ['event', 'venue', 'act'].filter(function (kind) { return viewed[flags[kind]] !== false; });
	}

	// firstLoad: glide from "Loading…" to the list. Switching the Shows / Venues / Acts filter stays instant.
	async function renderHyped(firstLoad) {
		if (hypes === null) return;
		const nouns = { event: 'shows', act: 'acts', venue: 'venues' };

		// Hidden lists lose their filter button; if the current one is hidden, jump to the first shown
		const kinds = visibleHypeKinds();
		const filter = els.panelHyped.querySelector('.profileFilter');
		filter.querySelectorAll('[data-hyped]').forEach(function (b) { b.hidden = kinds.indexOf(b.dataset.hyped) === -1; });
		filter.hidden = kinds.length === 0;
		if (!kinds.length) {
			emptyMessage(els.hyped, at(viewed.username) + ' keeps their hypes private.');
			return;
		}
		if (kinds.indexOf(hypedFilter) === -1) {
			hypedFilter = kinds[0];
			setFilter(filter, 'hyped', hypedFilter);
		}
		const kind = hypedFilter;
		if (kind === 'srfr') { renderHypedSrfrs(); return; }

		const ids = hypes.filter(function (h) { return h.kind === kind; }).map(function (h) { return h.item_id; });
		if (!ids.length) {
			emptyMessage(els.hyped, isOwner
				? 'You haven\'t hyped any ' + nouns[kind] + ' yet.'
				: at(viewed.username) + ' hasn\'t hyped any ' + nouns[kind] + ' yet.');
			addNotSharingNote(kind);
			return;
		}

		emptyMessage(els.hyped, 'Loading…');
		const items = kind === 'event' ? await hypedShows(ids) : kind === 'act' ? await hypedActs(ids) : await hypedVenues(ids);
		if (hypedFilter !== kind) return; // filter changed while loading

		// The site's shows/acts/venues file didn't load: the hypes are fine, so don't say there are none
		if (!items) {
			emptyMessage(els.hyped, 'Hyped ' + nouns[kind] + ' couldn\'t load right now. Try refreshing the page.');
			addNotSharingNote(kind);
			return;
		}

		// e.g. every hyped show has dropped off the calendar
		if (!items.length) {
			emptyMessage(els.hyped, isOwner
				? 'You haven\'t hyped any ' + nouns[kind] + ' yet.'
				: at(viewed.username) + ' hasn\'t hyped any ' + nouns[kind] + ' yet.');
			addNotSharingNote(kind);
			return;
		}

		const fill = function () {
			els.hyped.replaceChildren();
			items.forEach(function (item) { els.hyped.appendChild(item); });
			addNotSharingNote(kind);
		};
		if (firstLoad && !els.panelHyped.hidden) window.CrwdMotion.resize(panelBox, fill); else fill();
	}

	// Your own profile, a list you've turned off in Edit Profile (e.g. "Share acts you've hyped on your profile"):
	// you still see it (and can unhype from it), with a note at the top that nobody else does
	const SHARE_FLAGS = { event: 'show_hyped_shows', act: 'show_hyped_acts', venue: 'show_hyped_venues' };
	function addNotSharingNote(kind) {
		if (!isOwner || !core.profile || core.profile[SHARE_FLAGS[kind]] !== false) return;
		els.hyped.prepend(el('li', 'profileHypedPrivate', 'You are not currently sharing this list.'));
	}

	// SRFRs you've hyped: only ever shown to you, on your own profile
	async function renderHypedSrfrs() {
		const note = el('li', 'profileHypedPrivate', 'Only you see who you\'ve hyped - no one else can see this list, including the SRFRs on it.');
		els.hyped.replaceChildren(note, el('li', 'profileEmpty', 'Loading…'));

		const { data: follows, error } = await core.sb.from('follows').select('followee_id').eq('follower_id', core.user.id);
		if (hypedFilter !== 'srfr') return;
		if (error) { console.error('[profile]', error); els.hyped.replaceChildren(note, el('li', 'profileEmpty', 'Your hyped SRFRs couldn\'t load right now.')); return; }
		const ids = (follows || []).map(function (f) { return f.followee_id; });
		if (!ids.length) {
			els.hyped.replaceChildren(note, el('li', 'profileEmpty', 'You haven\'t hyped any SRFRs yet. Hype someone from their profile to see their posts and hypes in Waves on your Lineup.'));
			return;
		}

		const { data: people } = await core.sb.from('public_profiles').select('id, username, display_name, area').in('id', ids);
		if (hypedFilter !== 'srfr') return;
		const rows = (people || []).slice()
			.sort(function (a, b) { return String(a.username).localeCompare(String(b.username)); })
			.map(function (p) {
				const li = hypedRow({ title: at(p.username), meta: [p.display_name, p.area].filter(Boolean).join(' · ') || null, href: core.profileUrl(p.username) });
				return withSrfrHype(li, p);
			});
		// e.g. someone who has since blocked you or deleted their account
		const missing = ids.length - (people || []).length;
		if (missing > 0) rows.push(hypedRow({ title: plural(missing, 'SRFR') + ' no longer available', missing: true }));
		els.hyped.replaceChildren.apply(els.hyped, [note].concat(rows));
	}

	// Puts a hype button at the right end of a Hyped row
	function addRowButton(li, button) {
		li.classList.add('hasAction');
		const wrap = el('div', 'profileHypedHype');
		wrap.appendChild(button);
		li.appendChild(wrap);
		return li;
	}

	// Hype counts + whether you've hyped each one, for a Hyped list's buttons. {} if they can't load.
	async function hypedStats(kind, ids) {
		if (!window.CrwdSocial || !ids.length) return {};
		try { return await window.CrwdSocial.loadStats(kind, ids) || {}; } catch (e) { return {}; }
	}

	// Shows, venues and acts: the site's hype button with its count, same as the Lineup and the Acts modal.
	// Everyone gets one, lit when *you've* hyped it (not the person whose profile it is).
	// Unhyping from your own list leaves the card there until it's next drawn, so another click undoes it.
	function withHype(li, kind, id, stats) {
		if (!window.CrwdSocial) return li;
		const s = stats[id] || {};
		return addRowButton(li, window.CrwdSocial.hypeButton({
			type: kind, id: id, hypes: s.hypes || 0,
			hyped: isOwner ? s.hyped !== false : !!s.hyped, // your own list: hyped, even if the counts didn't load
			onChange: function (state) {
				if (!isOwner || !hypes) return; // a visitor's hype doesn't change this person's list
				hypes = hypes.filter(function (h) { return !(h.kind === kind && h.item_id === id); });
				if (state.hyped) hypes.push({ kind: kind, item_id: id });
			}
		}));
	}

	// SRFRs: same button and same click-to-toggle, but never a count
	function withSrfrHype(li, person) {
		const btn = el('button', 'crwdChip crwdChipHype profileHypeSrfr');
		btn.type = 'button';
		const icon = el('span', 'icon iconHype');
		icon.setAttribute('aria-hidden', 'true');
		btn.appendChild(icon);
		let hyped = true; // everyone on this list starts out hyped
		let busy = false;
		function draw() {
			btn.classList.toggle('isActive', hyped);
			btn.setAttribute('aria-pressed', hyped ? 'true' : 'false');
			btn.setAttribute('aria-label', 'Hype ' + at(person.username));
		}
		btn.addEventListener('click', async function () {
			if (busy) return;
			busy = true;
			const was = hyped;
			hyped = !was;
			draw();
			const { error } = was
				? await core.sb.from('follows').delete().eq('follower_id', core.user.id).eq('followee_id', person.id)
				: await core.sb.from('follows').insert({ followee_id: person.id });
			busy = false;
			if (error && error.code !== '23505') { // 23505 = already hyped, which is the state we wanted
				hyped = was;
				draw();
				alert(core.friendlyError(error).message);
			}
		});
		draw();
		return addRowButton(li, btn);
	}

	function hypedRow(opts) {
		const li = el('li', 'profileHypedItem' + (opts.date ? ' hasDate' : '') + (opts.past ? ' isPast' : '') + (opts.missing ? ' isMissing' : ''));
		const inner = el(opts.href ? 'a' : 'div', 'profileHypedLink');
		if (opts.href) {
			inner.href = opts.href;
			inner.target = '_blank'; // like the Lineup's and Acts modal's cards
			inner.rel = 'noopener';
		}
		if (opts.date) {
			const badge = el('span', 'profileHypedDate');
			badge.appendChild(el('span', 'profileHypedWeekday', opts.date.weekday));
			badge.appendChild(el('span', 'profileHypedMonth', opts.date.month));
			badge.appendChild(el('span', 'profileHypedDay', String(opts.date.day)));
			inner.appendChild(badge);
		}
		const text = el('span', 'profileHypedText');
		text.appendChild(el('span', 'profileHypedTitle', opts.title));
		if (opts.meta) text.appendChild(el('span', 'profileHypedMeta', opts.meta));
		inner.appendChild(text);
		li.appendChild(inner);
		return li;
	}

	// These three return null when the file they need couldn't load
	async function hypedShows(ids) {
		const data = await loadJson('events');
		if (!data) return null;
		const events = data.events || [];
		const venues = data.venues || {};
		const byId = {};
		events.forEach(function (e) { byId[e.id] = e; });
		const today = todayStr();

		const found = ids.map(function (id) { return byId[id]; }).filter(Boolean);
		// Upcoming soonest first, then past shows most recent first. Same-day shows go by time, like the Lineup and Acts modal.
		const when = function (e) { return e.date + ' ' + (e.time || ''); };
		const upcoming = found.filter(function (e) { return e.date >= today; }).sort(function (a, b) { return when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : 0; });
		const past = found.filter(function (e) { return e.date < today; }).sort(function (a, b) { return when(a) > when(b) ? -1 : when(a) < when(b) ? 1 : 0; });

		const stats = await hypedStats('event', found.map(function (e) { return e.id; }));

		function showRow(e) {
			const venue = venues[e.venueId];
			const d = showDate(e.date);
			return withHype(hypedRow({
				title: e.title,
				meta: [showTime(e.time), venue && venue.name && 'at ' + venue.name].filter(Boolean).join(' ') || null, // "8:00 PM at Grog Shop"
				date: d,
				href: '/?show=' + encodeURIComponent(e.id), // opens the calendar on that day, scrolled to the show
				past: e.date < today
			}), 'event', e.id, stats);
		}

		// Shows that have dropped off events.json aren't shown at all
		const rows = upcoming.map(showRow);
		if (past.length) rows.push(pastShowsAccordion(past.map(showRow)));
		return rows;
	}

	// Past shows, tucked into a closed "3 past shows" section at the end of the list
	function pastShowsAccordion(rows) {
		const li = el('li', 'profileHypedPast');
		const toggle = el('button', 'profileHypedPastToggle', plural(rows.length, 'past show'));
		toggle.type = 'button';
		toggle.setAttribute('aria-expanded', 'false');
		toggle.setAttribute('aria-controls', 'profileHypedPastList');
		const list = el('ul', 'profileHyped profileHypedPastList');
		list.id = 'profileHypedPastList';
		list.hidden = true;
		rows.forEach(function (row) { list.appendChild(row); });
		toggle.addEventListener('click', function () { slideToggle(toggle, list); });
		li.append(toggle, list);
		return li;
	}

	async function hypedActs(ids) {
		const data = await loadJson('acts');
		if (!data) return null;
		const list = Array.isArray(data) ? data : Object.keys(data).map(function (k) { return Object.assign({ id: k }, data[k]); });
		const byId = {};
		list.forEach(function (a) { byId[a.id || a.slug] = a; });

		const found = ids.map(function (id) { return byId[id]; }).filter(Boolean);
		const stats = await hypedStats('act', found.map(function (a) { return a.id || a.slug; }));
		const rows = found
			.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); })
			.map(function (a) {
				return withHype(hypedRow({ title: a.name, href: '/acts/#' + encodeURIComponent(a.id || a.slug) }), 'act', a.id || a.slug, stats);
			});
		const missing = ids.filter(function (id) { return !byId[id]; }).length;
		if (missing) rows.push(hypedRow({ title: plural(missing, 'act') + ' no longer listed', missing: true }));
		return rows;
	}

	async function hypedVenues(ids) {
		const data = await loadJson('venues');
		if (!data) return null;
		const byId = {};
		(Array.isArray(data) ? data : Object.values(data)).forEach(function (v) { byId[v.id] = v; });

		const found = ids.map(function (id) { return byId[id]; }).filter(Boolean);
		const stats = await hypedStats('venue', found.map(function (v) { return v.id; }));
		const rows = found
			.sort(function (a, b) { return String(a.name).replace(/^the\s+/i, '').localeCompare(String(b.name).replace(/^the\s+/i, '')); })
			.map(function (v) {
				return withHype(hypedRow({ title: v.name, meta: v.area || null, href: '/venues/' + encodeURIComponent(v.id) + '/' }), 'venue', v.id, stats);
			});
		const missing = ids.filter(function (id) { return !byId[id]; }).length;
		if (missing) rows.push(hypedRow({ title: plural(missing, 'venue') + ' no longer listed', missing: true }));
		return rows;
	}

	// ------------------------------------------------------------------
	// Hype (follow) button
	// ------------------------------------------------------------------

	async function toggleHype() {
		if (!ui.requireSignIn() || followBusy || !viewed) return;
		followBusy = true;
		const was = following;
		following = !was;
		if (viewed.follower_count != null) viewed.follower_count = Number(viewed.follower_count) + (following ? 1 : -1);
		renderHypeButton();
		renderAbout();

		const q = was
			? core.sb.from('follows').delete().eq('follower_id', core.user.id).eq('followee_id', viewed.id)
			: core.sb.from('follows').insert({ followee_id: viewed.id });
		const { error } = await q;
		followBusy = false;

		if (error && error.code !== '23505') { // 23505 = already hyped, which is the state we wanted
			following = was;
			if (viewed.follower_count != null) viewed.follower_count = Number(viewed.follower_count) + (was ? 1 : -1);
			renderHypeButton();
			renderAbout();
			alert(core.friendlyError(error).message);
		}
	}

	// ------------------------------------------------------------------
	// Kebab menu: Message, Block, Report
	// ------------------------------------------------------------------

	function openMoreMenu(focusFirst) {
		els.moreMenu.hidden = false;
		els.moreButton.setAttribute('aria-expanded', 'true');
		els.moreButton.classList.add('open');
		if (focusFirst) els.moreMenu.querySelector('button').focus({ preventScroll: true });
	}

	function closeMoreMenu(returnFocus) {
		if (els.moreMenu.hidden) return;
		els.moreMenu.hidden = true;
		els.moreButton.setAttribute('aria-expanded', 'false');
		els.moreButton.classList.remove('open');
		if (returnFocus) els.moreButton.focus({ preventScroll: true });
	}

	function runAction(action) {
		closeMoreMenu();
		if (!ui.requireSignIn() || !viewed) return;
		if (action === 'message') openMessageDialog();
		if (action === 'block') openBlockDialog();
		if (action === 'report') openReportDialog();
	}

	// A paragraph mixing static copy with the username, safely
	function textWithUser(kit, before, username, after) {
		const p = kit.el('p', 'crwdModalText', before);
		p.appendChild(kit.el('strong', null, at(username)));
		if (after) p.append(after);
		return p;
	}

	function textArea(kit, opts) {
		const wrap = kit.el('label', 'crwdField');
		wrap.appendChild(kit.el('span', 'crwdLabel', opts.label));
		const ta = document.createElement('textarea');
		ta.name = opts.name;
		ta.maxLength = opts.max;
		if (opts.placeholder) ta.placeholder = opts.placeholder;
		if (opts.value) ta.value = opts.value;
		wrap.appendChild(ta);
		const counter = kit.el('span', 'crwdCounter');
		function update() {
			counter.textContent = ta.value.length + ' / ' + opts.max;
			counter.dataset.state = ta.value.length > opts.max ? 'over' : '';
		}
		ta.addEventListener('input', update);
		update();
		wrap.appendChild(counter);
		return { wrap: wrap, input: ta };
	}

	function doneView(body, kit, titleHtml, noticeText, extra) {
		body.replaceChildren();
		body.appendChild(kit.title(titleHtml));
		body.appendChild(kit.el('p', 'crwdNotice', noticeText));
		if (extra) body.appendChild(extra);
		const close = kit.el('button', 'crwdButton', 'Done');
		close.type = 'button';
		close.style.marginTop = '20px';
		close.addEventListener('click', kit.close);
		body.appendChild(close);
		close.focus({ preventScroll: true });
	}

	function openMessageDialog() {
		const target = viewed;
		ui.openDialog(function (body, kit) {
			body.appendChild(kit.title('Send a <em>message</em>'));
			body.appendChild(textWithUser(kit, 'Your first message goes to ', target.username, ' as a request. You can keep chatting once they accept.'));
			const form = kit.el('form', 'crwdForm');
			form.noValidate = true;
			const msg = textArea(kit, { label: 'Message', name: 'message', max: LIMITS.message });
			const err = kit.errorBox();
			const btn = kit.submitButton('Send request');
			form.append(msg.wrap, err, btn);
			body.appendChild(form);

			form.addEventListener('submit', async function (e) {
				e.preventDefault();
				const text = msg.input.value.trim();
				if (!text) { kit.showError(err, 'Write a message first.'); msg.input.focus(); return; }
				kit.showError(err, '');
				kit.setBusy(btn, true, 'Sending…');
				const { data: convId, error } = await core.sb.rpc('start_conversation', { other_user: target.id, first_message: text });
				if (error) { kit.setBusy(btn, false, 'Send request'); kit.showError(err, core.friendlyError(error).message); return; }
				const link = kit.el('p', 'crwdModalSwitch');
				const a = kit.el('a', null, 'View conversation'); a.href = '/messages/?c=' + encodeURIComponent(convId);
				link.appendChild(a);
				doneView(body, kit, 'Request <em>sent</em>', 'Your message was sent successfully. You can keep chatting once ' + at(target.username) + ' accepts.', link);
			});
		});
	}

	function openBlockDialog() {
		const target = viewed;
		ui.openDialog(function (body, kit) {
			body.appendChild(kit.title('Block this <em>user</em>?'));
			body.appendChild(textWithUser(kit, 'You and ', target.username,
				' won\'t be able to see each other\'s profiles, posts or comments, or send each other messages. Any hypes between you are removed. They aren\'t notified.'));
			const err = kit.errorBox();
			const btn = kit.el('button', 'crwdButton', 'Block');
			btn.type = 'button';
			const cancel = kit.el('p', 'crwdModalSwitch');
			const cancelBtn = kit.el('button', 'crwdLinkButton', 'Cancel');
			cancelBtn.type = 'button';
			cancelBtn.addEventListener('click', kit.close);
			cancel.appendChild(cancelBtn);
			body.append(err, btn, cancel);

			btn.addEventListener('click', async function () {
				kit.setBusy(btn, true, 'Blocking…');
				const { error } = await core.sb.from('blocks').insert({ blocked_id: target.id });
				if (error && error.code !== '23505') { kit.setBusy(btn, false, 'Block'); kit.showError(err, core.friendlyError(error).message); return; }
				kit.close();
				showBlocked({ user_id: target.id, username: target.username });
			});
		});
	}

	// post: report that post instead of the person
	function openReportDialog(post) {
		const target = viewed;
		ui.openDialog(function (body, kit) {
			body.appendChild(kit.title(post ? 'Report this <em>post</em>' : 'Report this <em>user</em>'));
			body.appendChild(textWithUser(kit, 'Reports go to the CRWD SRFR team for review. ', target.username, ' won\'t see who reported them.'));

			const form = kit.el('form', 'crwdForm');
			form.noValidate = true;
			const choices = kit.el('fieldset', 'crwdChoices');
			const legend = kit.el('legend', 'crwdLabel', 'What\'s going on?');
			legend.style.marginBottom = '8px';
			choices.appendChild(legend);
			REPORT_REASONS.forEach(function (r) {
				const label = kit.el('label', 'crwdChoice');
				const input = document.createElement('input');
				input.type = 'radio';
				input.name = 'reason';
				input.value = r[0];
				label.append(input, r[1]);
				choices.appendChild(label);
			});
			const details = textArea(kit, { label: 'Anything else we should know? (optional)', name: 'details', max: LIMITS.reportDetails });
			const err = kit.errorBox();
			const btn = kit.submitButton('Send report');
			form.append(choices, details.wrap, err, btn);
			body.appendChild(form);

			form.addEventListener('submit', async function (e) {
				e.preventDefault();
				const picked = form.querySelector('input[name=reason]:checked');
				if (!picked) { kit.showError(err, 'Choose what\'s going on.'); return; }
				kit.showError(err, '');
				kit.setBusy(btn, true, 'Sending…');
				const { error } = await core.sb.from('reports').insert({
					target_type: post ? 'post' : 'user',
					target_id: post ? post.id : target.id,
					reason: picked.value,
					details: details.input.value.trim() || null
				});
				if (error) { kit.setBusy(btn, false, 'Send report'); kit.showError(err, core.friendlyError(error).message); return; }

				const also = kit.el('p', 'crwdModalSwitch');
				const blockBtn = kit.el('button', 'crwdLinkButton', 'Also block ' + at(target.username));
				blockBtn.type = 'button';
				blockBtn.addEventListener('click', openBlockDialog);
				also.appendChild(blockBtn);
				doneView(body, kit, 'Thanks for <em>reporting</em>', 'We\'ll take a look. Reports help keep CRWD SRFR a good place to be.', also);
			});
		});
	}

	// ------------------------------------------------------------------
	// Edit Profile
	// ------------------------------------------------------------------

	// Resizes an image file in the browser before upload, so big phone photos fit
	// the storage limits. square: center-crop to a square (avatars).
	function loadImage(file) {
		return new Promise(function (resolve, reject) {
			const url = URL.createObjectURL(file);
			const img = new Image();
			img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
			img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That file isn\'t an image we can use. Try a JPG, PNG or WebP.')); };
			img.src = url;
		});
	}

	async function resizeImage(file, opts) {
		const img = await loadImage(file);
		let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight, dw, dh;
		if (opts.square) {
			const side = Math.min(sw, sh);
			sx = (sw - side) / 2; sy = (sh - side) / 2; sw = sh = side;
			dw = dh = Math.min(opts.max, side);
		} else {
			const scale = Math.min(1, opts.max / sw);
			dw = Math.round(sw * scale); dh = Math.round(sh * scale);
		}
		const canvas = document.createElement('canvas');
		canvas.width = dw; canvas.height = dh;
		canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
		function toBlob(type) { return new Promise(function (r) { canvas.toBlob(r, type, 0.85); }); }
		let blob = await toBlob('image/webp');
		if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg'); // older Safari can't encode WebP
		return blob;
	}

	async function uploadImage(bucket, prefix, blob) {
		const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
		const path = core.user.id + '/' + prefix + '-' + Date.now() + '.' + ext; // new name each time, so caches never show the old one
		const { error } = await core.sb.storage.from(bucket).upload(path, blob, { contentType: blob.type, upsert: false });
		if (error) throw new Error('The image couldn\'t upload. Please try again.');
		return path;
	}

	// "Show … on my profile" checkbox
	function checkbox(kit, label, checked) {
		const wrap = kit.el('label', 'profileCheck');
		const input = document.createElement('input');
		input.type = 'checkbox';
		input.checked = checked !== false;
		wrap.append(input, kit.el('span', null, label));
		return { wrap: wrap, input: input };
	}

	// A setting that isn't built yet: shown, but can't be changed
	function comingSoonCheckbox(kit, label) {
		const box = checkbox(kit, label, false);
		box.input.disabled = true;
		box.wrap.classList.add('isComingSoon');
		box.wrap.append(kit.el('span', 'crwdProBadge', 'MAX'), kit.el('span', 'profileComingSoon', 'Coming soon'));
		return box;
	}

	function checkboxList(kit, boxes) {
		const list = kit.el('div', 'profileCheckList');
		boxes.forEach(function (b) { list.appendChild(b.wrap); });
		return list;
	}

	// Adds the yellow MAX badge after a field's label
	function markPro(kit, wrap) {
		wrap.querySelector('.crwdLabel').append(' ', kit.el('span', 'crwdProBadge', 'MAX'));
	}

	// Small ✕ button — same look as the New Post form's shot tools (crwd-composer.css)
	function removeButton(ariaLabel) {
		const b = el('button', 'composerMediaTool isDanger');
		b.type = 'button';
		b.dataset.action = 'remove';
		b.setAttribute('aria-label', ariaLabel);
		b.appendChild(el('span', 'composerRemove'));
		return b;
	}

	// Drag handle — the New Post form's (crwd-composer.css)
	function dragHandle(kit, ariaLabel) {
		const b = kit.el('button', 'composerMediaTool composerDragHandle');
		b.type = 'button';
		b.dataset.action = 'drag';
		b.setAttribute('aria-label', ariaLabel);
		b.appendChild(kit.el('span', 'composerGrip'));
		return b;
	}

	function addButton(kit, label) {
		const b = kit.el('button', 'crwdSmallButton profileAddButton', label);
		b.type = 'button';
		return b;
	}

	function setDisabled(button, off) {
		button.disabled = off;
		button.classList.toggle('isDisabled', off);
	}

	// Anthem: label + hint and an "Add Anthem" button, which swaps for the Link / Title / Artist fields.
	// Remove empties them and brings the button back (nothing is saved until Save). Starts open if they have one.
	function anthemEditor(kit, row) {
		const wrap = kit.el('div', 'crwdField profileAnthemEditor');
		wrap.append(kit.el('span', 'crwdLabel', 'Anthem'), kit.el('span', 'crwdHint', 'Add a song for visitors to play on your profile - supports links from Spotify, Youtube, SoundCloud, or Apple Music.'));
		const add = addButton(kit, 'Add Anthem');

		const fields = kit.el('div', 'profileAnthemFields');
		const parts = (row.anthem_title || '').split(/\s+[—–-]\s+/);
		const link = kit.field({ label: 'Link / URL', name: 'anthem_url', type: 'url', value: row.anthem_url || '',
			placeholder: 'Spotify, YouTube, SoundCloud or Apple Music' });
		const titleRow = kit.el('div', 'crwdFieldRow profileAnthemRow'); // Song + Artist, equal widths
		const song = kit.field({ label: 'Title', name: 'anthem_song', maxLength: 60, value: parts[0] || '' });
		const artist = kit.field({ label: 'Artist', name: 'anthem_artist', maxLength: 37, value: parts.slice(1).join(' — ') });
		titleRow.append(song.wrap, artist.wrap);
		const remove = kit.el('button', 'crwdLinkButton profileImageRemove', 'Remove Anthem'); // same as the profile picture's
		remove.type = 'button';
		remove.setAttribute('aria-label', 'Remove anthem');
		fields.append(link.wrap, titleRow, remove);
		wrap.append(add, fields);

		function show(open) {
			fields.hidden = !open;
			add.hidden = open;
		}
		add.addEventListener('click', function () { show(true); link.input.focus(); });
		remove.addEventListener('click', function () {
			link.input.value = song.input.value = artist.input.value = '';
			show(false);
			add.focus();
		});
		show(!!row.anthem_url);
		return { wrap: wrap, link: link.input, song: song.input, artist: artist.input };
	}

	// Links: "Links" label + hint, an "Add Link" button, then the added rows (Link + Label + ✕). Up to 3.
	function linksEditor(kit, existing) {
		const wrap = kit.el('div', 'crwdField profileLinkFields');
		wrap.append(kit.el('span', 'crwdLabel', 'Links'), kit.el('span', 'crwdHint', 'Add external links to your profile. Up to three.'));
		const list = kit.el('div', 'profileLinkRows');
		const add = addButton(kit, 'Add Link');
		wrap.append(add, list);
		const rows = [];

		function update() {
			setDisabled(add, rows.length >= LIMITS.links);
			rows.forEach(function (r, i) {
				r.urlLabel.textContent = 'Link ' + (i + 1);
				r.remove.setAttribute('aria-label', 'Remove link ' + (i + 1));
			});
		}

		function addRow(link, focus) {
			const row = kit.el('div', 'profileLinkRow');
			const url = kit.field({ label: 'Link', name: 'link_url', type: 'url', value: link.url || '', placeholder: 'https://...' });
			const label = kit.field({ label: 'Label', name: 'link_label', maxLength: LIMITS.linkLabel, value: link.label || '', placeholder: 'Title for Link' });
			const remove = removeButton('Remove link');
			row.append(url.wrap, label.wrap, remove);
			const r = { url: url.input, label: label.input, urlLabel: url.wrap.querySelector('.crwdLabel'), remove: remove };
			remove.addEventListener('click', function () {
				const i = rows.indexOf(r);
				rows.splice(i, 1);
				row.remove();
				update();
				const next = rows[i] || rows[i - 1];
				(next ? next.url : add).focus();
			});
			rows.push(r);
			list.appendChild(row);
			update();
			if (focus) url.input.focus();
		}

		(Array.isArray(existing) ? existing : []).slice(0, LIMITS.links).forEach(function (l) { addRow(l, false); });
		add.addEventListener('click', function () { if (rows.length < LIMITS.links) addRow({}, true); });
		update();
		return { wrap: wrap, rows: rows };
	}

	// Edit Profile section: the heading is a button that shows/hides the fields under it (like the Lineup page's).
	// Every section starts open. Adds the heading + body to the form and returns the body to put fields in.
	function formSection(kit, form, key, title) {
		const heading = kit.el('h3', 'crwdSection profileSection');
		const toggle = kit.el('button', 'profileSectionToggle');
		toggle.type = 'button';
		toggle.setAttribute('aria-expanded', 'true');
		toggle.setAttribute('aria-controls', 'profileSection-' + key);
		const chevron = kit.el('span', 'profileSectionChevron');
		chevron.setAttribute('aria-hidden', 'true');
		toggle.append(kit.el('span', null, title), chevron);
		heading.appendChild(toggle);
		const body = kit.el('div', 'profileSectionBody');
		body.id = 'profileSection-' + key;
		toggle.addEventListener('click', function () { slideToggle(toggle, body); });
		// The two share a block so the space between them is the body's own margin, which animates with it.
		// As separate items in the form, its gap would pop in and out all at once.
		const block = kit.el('div', 'profileSectionBlock');
		block.append(heading, body);
		form.appendChild(block);
		return body;
	}

	// Focus a field that needs fixing, opening its section first if it's closed
	function focusField(field) {
		const body = field.closest('.profileSectionBody');
		if (body && body.hidden) {
			// Straight open, no animation: the field has to be in its final place for the scroll to land on it
			body.previousElementSibling.querySelector('.profileSectionToggle').setAttribute('aria-expanded', 'true');
			body.hidden = false;
		}
		field.focus();
	}

	// Prompts: a dropdown of what can be added + "Add Prompt"; added ones are listed below and can be dragged into order or removed.
	// A preset leaves the dropdown while it's in the list. Custom Prompt always stays. Up to 5 in all.
	function promptsEditor(kit, existing) {
		const wrap = kit.el('div', 'crwdField profilePrompts');
		const label = kit.el('label', 'crwdLabel', 'Prompts');
		label.htmlFor = 'profilePromptPick';
		wrap.appendChild(label);
		wrap.appendChild(kit.el('span', 'crwdHint', 'Add up to ' + LIMITS.prompts + ' profile prompts to help others get to know you better. Choose from a preset, or write a custom prompt.'));

		const row = kit.el('div', 'profilePromptAdd');
		const pick = document.createElement('select');
		pick.id = 'profilePromptPick';
		const add = addButton(kit, 'Add Prompt');
		row.append(pick, add);
		const problem = kit.el('span', 'profileFieldProblem'); // "Select a prompt to add first."
		problem.setAttribute('role', 'alert');
		const count = kit.el('span', 'crwdHint profilePromptCount');
		count.setAttribute('role', 'status');

		const list = kit.el('ol', 'profilePromptList');
		const dragHelp = kit.el('span', 'composerSrOnly', 'Drag to reorder, or use the up and down arrow keys.');
		dragHelp.id = 'profilePromptDragHelp';
		const moved = kit.el('span', 'composerSrOnly'); // "Moved to position 2 of 4"
		moved.setAttribute('role', 'status');
		wrap.append(row, problem, count, list, dragHelp, moved);

		let nextId = 1;
		function newItem(type, prompt, answer) {
			const item = { id: nextId++, type: type, prompt: prompt, answer: answer };
			if (type === 'top5') {
				item.artists = answer.split('\n').slice(0, 5);
				while (item.artists.length < 5) item.artists.push('');
			}
			return item;
		}
		// Not cut to the limit: someone whose older Bio, Best/Worst/First and Top 5 put them over it
		// sees everything and chooses what to remove (Save asks them to)
		const items = existing.map(function (p) { return newItem(p.type, p.prompt, p.answer); });

		function updatePicker() {
			pick.replaceChildren(new Option('Select a Prompt', '')); // back to this after every add
			PRESETS.forEach(function (p) {
				if (!items.some(function (x) { return x.type === p.type; })) pick.appendChild(new Option(p.title, p.type));
			});
			pick.appendChild(new Option('Custom Prompt', CUSTOM));
			const full = items.length >= LIMITS.prompts;
			pick.disabled = full;
			setDisabled(add, full);
			const over = items.length - LIMITS.prompts;
			count.textContent = over > 0
				? 'You have ' + items.length + ' prompts. Remove ' + over + ' to save your profile.'
				: items.length ? items.length + ' of ' + LIMITS.prompts + ' added' : '';
			if (over > 0) count.dataset.state = 'bad'; else delete count.dataset.state;
		}

		function customFields(item, n) {
			const prompt = kit.field({ label: 'Prompt', name: 'prompt', maxLength: LIMITS.prompt, value: item.prompt, placeholder: 'Go-to spots, favorite venues, etc.' });
			prompt.input.addEventListener('input', function () { item.prompt = prompt.input.value; });
			const answer = answerField(item, 'Answer');
			answer.querySelector('textarea').setAttribute('aria-label', 'Answer to prompt ' + n);
			return [prompt.wrap, answer];
		}

		function answerField(item, title, placeholder) {
			const answer = textArea(kit, { label: title, name: 'answer', max: LIMITS.answer, value: item.answer, placeholder: placeholder });
			answer.input.rows = 2;
			answer.input.addEventListener('input', function () { item.answer = answer.input.value; });
			return answer.wrap;
		}

		function topFields(item, title) {
			const box = kit.el('div', 'crwdField profileTopFields');
			box.appendChild(kit.el('span', 'crwdLabel', title));
			const ol = kit.el('ol', 'profileTopInputs');
			item.artists.forEach(function (name, i) {
				const li = kit.el('li');
				const input = document.createElement('input');
				input.type = 'text';
				input.name = 'top_artist_' + (i + 1);
				input.maxLength = LIMITS.artist;
				input.value = name;
				input.setAttribute('aria-label', 'Number ' + (i + 1) + ' artist');
				input.addEventListener('input', function () { item.artists[i] = input.value; });
				li.append(kit.el('span', 'profileTopRank', String(i + 1)), input);
				ol.appendChild(li);
			});
			box.appendChild(ol);
			return box;
		}

		function render(focusId, focusAction) {
			list.replaceChildren();
			items.forEach(function (item, i) {
				const n = i + 1;
				const preset = presetFor(item.type);
				const li = kit.el('li', 'profilePromptItem' + (preset ? ' isPreset' : ''));
				li.dataset.id = item.id;
				const fields = kit.el('div', 'profilePromptFields');
				if (!preset) fields.append.apply(fields, customFields(item, n));
				else if (item.type === 'top5') fields.appendChild(topFields(item, preset.title));
				else fields.appendChild(answerField(item, preset.title, preset.placeholder));

				const name = preset ? preset.title : 'prompt ' + n;
				const tools = kit.el('div', 'composerMediaTools');
				// Drag handle (mouse + touch); arrow keys move it too. Only shown when there's something to reorder.
				const drag = dragHandle(kit, 'Move ' + name);
				drag.setAttribute('aria-describedby', dragHelp.id);
				drag.hidden = items.length < 2;
				tools.append(drag, removeButton('Remove ' + name));

				li.append(fields, tools);
				list.appendChild(li);
			});
			list.hidden = !items.length;
			problem.textContent = '';
			updatePicker();

			// Keep the keyboard on the same item after a move/remove/add ('field' = its first text box)
			if (focusId != null) {
				const li = list.querySelector('[data-id="' + focusId + '"]');
				const target = li && li.querySelector(focusAction === 'field' ? 'input, textarea' : '[data-action="' + focusAction + '"]');
				(target || add).focus();
			}
		}

		// ---------- reordering: drag the handle, or arrow keys on it (same as the New Post form's shots) ----------

		let sorting = null; // the drag in progress

		function movedTo(id) {
			const text = 'Prompt moved to position ' + (items.findIndex(function (x) { return x.id === id; }) + 1) + ' of ' + items.length + '.';
			moved.textContent = '';
			setTimeout(function () { moved.textContent = text; }, 50); // re-announce the same words too
		}

		list.addEventListener('keydown', function (e) {
			const handle = e.target.closest('.composerDragHandle');
			if (!handle || sorting || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
			e.preventDefault();
			const id = Number(handle.closest('.profilePromptItem').dataset.id);
			const i = items.findIndex(function (x) { return x.id === id; });
			const to = e.key === 'ArrowUp' ? i - 1 : i + 1;
			if (to < 0 || to >= items.length) return;
			items.splice(to, 0, items.splice(i, 1)[0]);
			render(id, 'drag');
			movedTo(id);
		});

		list.addEventListener('pointerdown', function (e) {
			const handle = e.target.closest('.composerDragHandle');
			const box = list.closest('.crwdModalPanel');
			if (!handle || !box || sorting || e.button > 0) return;
			e.preventDefault(); // no text selection / page scroll while dragging
			handle.focus({ preventScroll: true });
			const li = handle.closest('.profilePromptItem');
			sorting = { li: li, id: Number(li.dataset.id), pointerId: e.pointerId, startY: e.clientY, y: e.clientY,
				box: box, footer: box.querySelector('.profileEditFooter'), startScroll: box.scrollTop, frame: 0 };
			try { handle.setPointerCapture(e.pointerId); } catch (ex) { /* the pointer's already gone */ }
			li.classList.add('isDragging');
			list.classList.add('isSorting');
			window.addEventListener('keydown', dragKey, true);
			sorting.frame = requestAnimationFrame(edgeScroll);
		});

		list.addEventListener('pointermove', function (e) {
			if (!sorting || e.pointerId !== sorting.pointerId) return;
			sorting.y = e.clientY;
			follow();
		});
		list.addEventListener('pointerup', function (e) { if (sorting && e.pointerId === sorting.pointerId) endDrag(true); });
		list.addEventListener('pointercancel', function (e) { if (sorting && e.pointerId === sorting.pointerId) endDrag(false); });
		list.addEventListener('lostpointercapture', function (e) { if (sorting && e.pointerId === sorting.pointerId) endDrag(true); });

		// Escape puts the card back. Capture phase, so it doesn't also close Edit Profile
		function dragKey(e) {
			e.preventDefault();
			e.stopImmediatePropagation();
			if (e.key === 'Escape') endDrag(false);
		}

		// Keeps the dragged card under the pointer, and swaps it past any neighbor whose middle its edge crosses
		// (shots compare middle to middle, but these cards are much taller: that would take a very long drag)
		function follow() {
			const d = sorting, li = d.li;
			// The card's middle stays inside the list, so the window can't keep scrolling past the end
			function offset() {
				const mid = li.offsetTop + li.offsetHeight / 2;
				const by = d.y - d.startY + (d.box.scrollTop - d.startScroll);
				return Math.min(list.offsetTop + list.offsetHeight - mid, Math.max(list.offsetTop - mid, by));
			}
			function middle(n) { return n.offsetTop + n.offsetHeight / 2; }
			for (let guard = 0; guard < items.length; guard++) {
				const top = li.offsetTop + offset(), bottom = top + li.offsetHeight;
				const next = li.nextElementSibling, prev = li.previousElementSibling;
				let other = null;
				if (next && bottom > middle(next)) other = next;
				else if (prev && top < middle(prev)) other = prev;
				if (!other) break;
				const before = li.offsetTop, otherBefore = other.offsetTop;
				// Always move the neighbor, never the dragged card: moving it would drop the pointer capture
				if (other === next) list.insertBefore(next, li); else list.insertBefore(prev, li.nextSibling);
				d.startY += li.offsetTop - before; // the card's slot moved; keep it under the pointer
				// slide the neighbor into its new spot instead of jumping
				other.style.transition = 'none';
				other.style.transform = 'translateY(' + (otherBefore - other.offsetTop) + 'px)';
				other.getBoundingClientRect();
				other.style.transition = '';
				other.style.transform = '';
			}
			li.style.transform = 'translateY(' + offset() + 'px)';
		}

		// Scrolls the modal while the pointer is held near its top, or near the pinned Save button at the bottom
		function edgeScroll() {
			if (!sorting) return;
			const d = sorting;
			const top = d.box.getBoundingClientRect().top;
			const bottom = d.footer ? d.footer.getBoundingClientRect().top : d.box.getBoundingClientRect().bottom;
			const zone = 56;
			let step = 0;
			if (d.y < top + zone) step = -Math.ceil((top + zone - d.y) / 4);
			else if (d.y > bottom - zone) step = Math.ceil((d.y - (bottom - zone)) / 4);
			// Up only until the first card shows (the rest of Edit Profile is above it)
			if (step < 0 && list.getBoundingClientRect().top > top + zone) step = 0;
			if (step) {
				const was = d.box.scrollTop;
				d.box.scrollTop = was + step;
				if (d.box.scrollTop !== was) follow();
			}
			d.frame = requestAnimationFrame(edgeScroll);
		}

		function endDrag(keep) {
			const d = sorting;
			if (!d) return;
			sorting = null;
			cancelAnimationFrame(d.frame);
			window.removeEventListener('keydown', dragKey, true);
			list.classList.remove('isSorting');
			const order = Array.from(list.children).map(function (li) { return Number(li.dataset.id); });
			const before = items.map(function (x) { return x.id; }).join();
			if (keep) items.sort(function (a, b) { return order.indexOf(a.id) - order.indexOf(b.id); });
			render(d.id, 'drag'); // fresh cards in the saved order (a cancel puts them back)
			if (keep && order.join() !== before) movedTo(d.id);
		}

		list.addEventListener('click', function (e) {
			const b = e.target.closest('button[data-action]');
			if (!b) return;
			const id = Number(b.closest('.profilePromptItem').dataset.id);
			const i = items.findIndex(function (x) { return x.id === id; });
			if (b.dataset.action === 'remove') {
				items.splice(i, 1);
				const next = items[i] || items[i - 1];
				render(next ? next.id : null, 'remove');
				if (!next) add.focus();
			}
		});
		add.addEventListener('click', function () {
			if (items.length >= LIMITS.prompts) return;
			if (!pick.value) { problem.textContent = 'Select a prompt to add first.'; pick.focus(); return; }
			const item = newItem(pick.value, '', '');
			items.push(item);
			render(item.id, 'field');
		});

		pick.addEventListener('change', function () { problem.textContent = ''; });

		// What to save: { prompts }, or { error, field } when something needs fixing. Blank prompts are dropped.
		function collect() {
			const prompts = [];
			for (const item of items) {
				const preset = presetFor(item.type);
				let answer = item.answer.trim();
				if (item.type === 'top5') {
					const names = item.artists.map(function (n) { return n.trim(); });
					while (names.length && !names[names.length - 1]) names.pop(); // blanks in between keep their rank
					answer = names.join('\n');
				}
				const title = preset ? preset.title : item.prompt.trim();
				if (!answer && (preset || !title)) continue;
				if (!title || !answer) {
					return { error: 'Each custom prompt needs both a prompt and an answer.',
						field: list.querySelector('[data-id="' + item.id + '"] ' + (title ? 'textarea' : 'input')) };
				}
				prompts.push({ type: item.type, prompt: title, answer: answer });
			}
			const over = prompts.length - LIMITS.prompts;
			if (over > 0) {
				return { error: 'You can have up to ' + LIMITS.prompts + ' prompts. Remove ' + over + ' to save.',
					field: list.querySelector('button[data-action="remove"]') };
			}
			return { prompts: prompts };
		}

		render();
		return { wrap: wrap, collect: collect };
	}

	// Your About data as it is in the database right now, so a save here never undoes shows added
	// somewhere else in the meantime (another tab, the calendar)
	async function latestAbout() {
		const { data, error } = await core.sb.from('profiles').select('about').eq('id', core.user.id).maybeSingle();
		if (error || !data) {
			if (error) console.error('[profile]', error);
			throw new Error('We couldn\'t reach your profile. Please try again.');
		}
		return data.about && typeof data.about === 'object' ? data.about : {};
	}

	function savedShows(about) { return Array.isArray(about.history) ? about.history : []; }

	// Saves a new show list (everything else in About stays as it is) and redraws the History tab
	async function saveHistory(about, shows) {
		const next = Object.assign({}, about);
		if (shows.length) next.history = sortHistory(shows); else delete next.history;
		await core.updateProfile({ about: next });
		viewed.about = next;
		renderHistoryTab();
	}

	// "Add Shows" on the History tab
	async function openShowsDialog() {
		let about, actsList, venueLookup;
		els.addShows.disabled = true;
		// If the acts or venues list doesn't load, any name can still be typed in
		const bm = window.BoardMedia;
		const loadActs = bm ? bm.fetchActsList().catch(function () { return []; }) : [];
		const loadVenues = bm ? bm.fetchVenueLookup().catch(function () { return {}; }) : {};
		try { [about, actsList, venueLookup] = await Promise.all([latestAbout(), loadActs, loadVenues]); } catch (ex) { alert(ex.message); return; } finally { els.addShows.disabled = false; }

		ui.openDialog(function (body, kit) {
			// Start on the title, so phones don't pop the keyboard up on open
			const heading = kit.title('Add to <em>History</em>');
			heading.tabIndex = -1;
			heading.setAttribute('data-autofocus', '');
			body.appendChild(heading);
			const form = kit.el('form', 'crwdForm');
			form.noValidate = true;
			const editor = historyEditor(kit, savedShows(about).length, actsList, venueLookup);
			const err = kit.errorBox();
			const btn = kit.submitButton('Save');
			const footer = kit.el('div', 'profileEditFooter'); // pinned, like Edit Profile's
			footer.append(err, btn);
			form.append(editor.wrap, footer);
			body.appendChild(form);
			form.addEventListener('input', function () { kit.showError(err, ''); });

			form.addEventListener('submit', async function (e) {
				e.preventDefault();
				kit.showError(err, '');
				if (!editor.commit()) return; // a show typed in but not added yet still counts
				if (!editor.entries.length) { kit.showError(err, 'Add a show first.'); editor.focus(); return; }
				kit.setBusy(btn, true, 'Saving…');
				try {
					const latest = await latestAbout();
					const all = savedShows(latest).concat(editor.entries);
					if (all.length > LIMITS.history) throw new Error('Your history can hold up to ' + LIMITS.history + ' shows. Remove ' + (all.length - LIMITS.history) + ' to save.');
					await saveHistory(latest, all);
				} catch (ex) {
					kit.setBusy(btn, false, 'Save');
					kit.showError(err, ex.message);
					return;
				}
				kit.close();
			});
		}, { size: 'wide' });
	}

	// ✕ on a show's tile
	function openRemoveShowDialog(show, tile) {
		ui.openDialog(function (body, kit) {
			body.appendChild(kit.title('Are you sure?'));
			const text = kit.el('p', 'crwdModalText');
			const meta = [historyDate(show.date), show.venue].filter(Boolean).join(' · ');
			text.append(kit.el('strong', null, show.acts), (meta ? ' (' + meta + ')' : '') + ' will be removed from your show history. This cannot be undone.');
			body.appendChild(text);
			const err = kit.errorBox();
			const btn = kit.el('button', 'crwdButton isDanger', 'Remove show');
			btn.type = 'button';
			const cancel = kit.el('p', 'crwdModalSwitch');
			const cancelBtn = kit.el('button', 'crwdLinkButton', 'Keep it');
			cancelBtn.type = 'button';
			cancelBtn.setAttribute('data-autofocus', ''); // the safe choice gets focus
			cancelBtn.addEventListener('click', kit.close);
			cancel.appendChild(cancelBtn);
			body.append(err, btn, cancel);

			btn.addEventListener('click', async function () {
				kit.showError(err, '');
				kit.setBusy(btn, true, 'Removing…');
				const openShows = '.profileHistoryYearShows:not([hidden]) .isShow'; // tiles in closed years can't take focus
				const place = Array.from(els.historyTab.querySelectorAll(openShows)).indexOf(tile);
				try {
					const about = await latestAbout();
					const shows = savedShows(about).slice();
					const i = shows.findIndex(function (h) {
						return ['acts', 'date', 'venue', 'event_id'].every(function (k) { return (h[k] || '') === (show[k] || ''); });
					});
					if (i !== -1) shows.splice(i, 1); // (-1: already removed somewhere else; just catch up)
					await saveHistory(about, shows);
				} catch (ex) {
					kit.setBusy(btn, false, 'Remove show');
					kit.showError(err, ex.message);
					return;
				}
				kit.close();
				// Keep the keyboard in place: the ✕ that moved into this spot, else the one above, else Add Shows
				const left = els.historyTab.querySelectorAll(openShows + ' .composerMediaTool');
				(left[place] || left[place - 1] || els.addShows).focus();
			});
		});
	}

	// The Add Shows form: Act(s) / Date / Venue + "Add to History". Only the shows added while it's open are
	// listed underneath (newest first). already: how many are saved, for the limit.
	// Act(s) and Venue are the New Post form's fields; the act pills are saved as one line: "IDLES, Turnstile".
	function historyEditor(kit, already, actsList, venueLookup) {
		const wrap = kit.el('div', 'crwdField profileHistoryEditor');
		wrap.appendChild(kit.el('span', 'crwdHint', 'Add any shows you\'ve surfed to your profile -  it\'s ok if it wasn\'t on CRWD SRFR.'));

		const problem = kit.el('span', 'profileFieldProblem'); // "Add the act(s) first."
		problem.setAttribute('role', 'alert');

		const fields = kit.el('div', 'profileHistoryFields');
		const acts = window.CrwdComposer.actPicker({ label: 'Act(s)', actsList: actsList,
			onChange: function () { problem.textContent = ''; } });
		const date = kit.field({ label: 'Date', name: 'history_date', type: 'date' });
		date.input.classList.add('profileDateInput');
		const venue = window.CrwdComposer.venuePicker({ venueLookup: venueLookup });
		// Act(s) on its own line, then Date + Venue side by side
		acts.wrap.classList.add('profileHistoryActsField');
		fields.append(acts.wrap, date.wrap, venue.wrap);
		const add = addButton(kit, 'Add Show');
		const count = kit.el('span', 'crwdHint profileShowsCount'); // "2 new shows"
		count.setAttribute('role', 'status');
		const list = kit.el('ul', 'profileHistoryEditList');
		wrap.append(fields, add, problem, count, list);

		const entries = [];

		let tiles = new Map(); // entry → its tile, for focusing a newly added show

		function render() {
			list.replaceChildren();
			tiles = new Map();
			sortHistory(entries).forEach(function (h) {
				const li = kit.el('li', 'profileHistoryEditItem');
				li.tabIndex = -1; // focusable from code only (after it's added), not a Tab stop
				tiles.set(h, li);
				const text = kit.el('span', 'profileHistoryEditText');
				text.appendChild(kit.el('span', 'profileHistoryActs', h.acts));
				const meta = [historyDate(h.date), h.venue].filter(Boolean).join(' · ');
				if (meta) text.appendChild(kit.el('span', 'profileHistoryMeta', meta));
				const remove = removeButton('Remove ' + h.acts + (h.date ? ', ' + historyDate(h.date) : ''));
				remove.addEventListener('click', function () {
					const at = Array.from(list.children).indexOf(li); // its place in the (sorted) list
					entries.splice(entries.indexOf(h), 1);
					render();
					// Focus the tile that moved into its place, else the one above; the Act(s) field once the list is empty
					const next = list.children[at] || list.children[at - 1];
					if (next) next.focus();
					else acts.focus();
				});
				li.append(text, remove);
				list.appendChild(li);
			});
			list.hidden = !entries.length;
			setDisabled(add, already + entries.length >= LIMITS.history);
			count.textContent = entries.length ? plural(entries.length, 'new show') : '';
		}

		// Adds what's in the fields. Returns the new entry, true when the fields are empty (nothing to add),
		// or false (with a note) when it can't be added.
		function commit() {
			acts.commit(); // an act typed in but not made a pill yet still counts
			const a = acts.tags.map(function (t) { return t.name; }).join(', '), v = venue.value(), d = date.input.value;
			if (!a && !v && !d) return true;
			if (!a) { problem.textContent = 'Add the act(s) first.'; acts.focus(); return false; }
			if (a.length > LIMITS.historyActs) {
				problem.textContent = 'Those act names are too long to save as one show (up to ' + LIMITS.historyActs + ' characters in all). Remove one or more.';
				return false;
			}
			if (already + entries.length >= LIMITS.history) { problem.textContent = 'That\'s the most shows your history can hold.'; return false; }
			const e = { acts: a };
			if (v) e.venue = v.name; // spelled like the site's list when it's on it
			if (d) e.date = d; // already YYYY-MM-DD
			entries.push(e);
			acts.clear();
			venue.clear();
			date.input.value = '';
			problem.textContent = '';
			render();
			return e;
		}

		add.addEventListener('click', function () {
			const added = commit();
			if (added === true) { problem.textContent = 'Add the act(s) first.'; acts.focus(); return; } // nothing filled in
			// Focus the new show's tile (the list is sorted, so it may not be at the top)
			const tile = added && tiles.get(added);
			if (tile) {
				tile.focus({ preventScroll: true });
				tile.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
			}
		});
		acts.wrap.addEventListener('input', function () { problem.textContent = ''; });
		// Enter in these fields adds the show instead of saving the whole form (in Act(s) it adds the act)
		[date.input, venue.input].forEach(function (input) {
			input.addEventListener('keydown', function (e) {
				if (e.key !== 'Enter') return;
				e.preventDefault();
				add.click();
			});
		});
		render();
		return { wrap: wrap, entries: entries, commit: commit, focus: acts.focus };
	}

	function imagePicker(kit, opts) {
		// opts: { label, currentUrl, shape: 'circle' | 'wide', disabled, hint }
		// Label, then the thumbnail, then Upload/Change with Remove underneath it.
		// Profile pictures (circle) go through the cropper: after picking a file, or by tapping the picture.
		const circle = opts.shape !== 'wide';
		const wrap = kit.el('div', 'crwdField profileImagePicker');
		wrap.appendChild(kit.el('span', 'crwdLabel', opts.label));
		const preview = kit.el(circle ? 'button' : 'div', 'profileImagePreview is' + (circle ? 'Circle' : 'Wide'));
		if (circle) preview.type = 'button';
		const row = kit.el('div', 'profileImagePickerRow');
		const pick = kit.el('label', 'crwdSmallButton', opts.currentUrl ? 'Change' : 'Upload');
		const file = document.createElement('input');
		file.type = 'file';
		file.accept = 'image/jpeg,image/png,image/webp';
		file.disabled = !!opts.disabled;
		pick.appendChild(file);
		const remove = kit.el('button', 'crwdLinkButton profileImageRemove', 'Remove');
		remove.type = 'button';
		row.append(pick, remove);
		wrap.append(preview, row);
		if (opts.hint) wrap.appendChild(kit.el('span', 'crwdHint', opts.hint));
		if (opts.disabled) { pick.classList.add('isDisabled'); remove.hidden = true; }

		// file: what gets uploaded on Save. source + crop: the full picture and where it was cropped,
		// so adjusting again starts from the original rather than the already-cropped copy.
		const state = { file: null, removed: false, source: null, crop: null };
		let original = opts.currentUrl || null; // the saved picture, until it's changed or removed
		let hasImage = false;

		function show(url) {
			preview.replaceChildren();
			hasImage = !!url;
			if (url) { const img = kit.el('img'); img.src = url; img.alt = ''; preview.appendChild(img); }
			remove.hidden = !url || !!opts.disabled;
			pick.firstChild.textContent = url ? 'Change' : 'Upload';
			if (circle) {
				preview.setAttribute('aria-label', url ? 'Adjust how your profile picture fits the circle' : 'Upload a profile picture');
				preview.title = url ? 'Adjust picture' : 'Upload a picture';
			}
		}
		show(opts.currentUrl);

		// Opens the cropper; keeps the result only if they press Set Picture
		async function adjust(src, crop) {
			const result = await cropAvatar(src, crop, preview);
			if (!result) return false;
			state.file = result.blob;
			state.source = src;
			state.crop = result.crop;
			state.removed = false;
			show(URL.createObjectURL(result.blob));
			return true;
		}

		if (circle) {
			preview.addEventListener('click', function () {
				if (opts.disabled) return;
				if (!hasImage) { file.click(); return; }
				adjust(state.source || original, state.crop);
			});
		}

		file.addEventListener('change', function () {
			const f = file.files[0];
			if (!f) return;
			if (circle) {
				file.value = ''; // so picking the same file again still opens the cropper
				adjust(f, null); // Cancel leaves the current picture as it was
				return;
			}
			state.file = f;
			state.removed = false;
			show(URL.createObjectURL(f));
		});
		remove.addEventListener('click', function () {
			state.file = null;
			state.removed = true;
			state.source = state.crop = original = null;
			file.value = '';
			show(null);
			pick.querySelector('input').focus();
		});
		return { wrap: wrap, state: state };
	}

	// ------------------------------------------------------------------
	// Profile picture cropper: a small window above Edit Profile.
	// Drag to move; pinch, scroll or the slider to zoom; arrow keys and +/- work too.
	// src: a File/Blob or an image URL. start: the last crop ({ cx, cy, zoom }) to reopen at.
	// Resolves with { blob, crop } on Set Picture, or null on Cancel / Escape.
	// ------------------------------------------------------------------

	const CROP_OUT = 512;  // saved size (px), same as before
	const CROP_MAX_ZOOM = 4;

	function cropAvatar(src, start, returnFocus) {
		return new Promise(function (resolve) {
			const layer = el('div', 'profileCropper');
			const backdrop = el('div', 'profileCropperBackdrop');
			const panel = el('div', 'profileCropperPanel');
			panel.setAttribute('role', 'dialog');
			panel.setAttribute('aria-modal', 'true');
			panel.setAttribute('aria-labelledby', 'profileCropTitle');
			const title = el('h2', 'crwdModalTitle profileCropTitle');
			title.id = 'profileCropTitle';
			title.append('Adjust your ', el('em', null, 'picture'));
			const help = el('p', 'profileCropHelp', 'Drag to move it. Pinch, scroll or use the slider to zoom.');

			const stage = el('div', 'profileCropStage');
			stage.tabIndex = 0;
			stage.setAttribute('aria-label', 'Picture position. Arrow keys move it; plus and minus zoom.');
			const img = el('img', 'profileCropImg');
			img.alt = '';
			img.draggable = false;
			stage.append(img, el('div', 'profileCropRing'));

			const zoomRow = el('label', 'profileCropZoom');
			const zoomInput = el('input');
			zoomInput.type = 'range';
			zoomInput.min = '1';
			zoomInput.max = String(CROP_MAX_ZOOM);
			zoomInput.step = '0.01';
			zoomInput.value = '1';
			zoomRow.append(el('span', 'crwdLabel', 'Zoom'), zoomInput);

			const problem = el('p', 'profileCropProblem');
			problem.setAttribute('role', 'alert');
			const actions = el('div', 'profileCropActions');
			const cancel = el('button', 'crwdLinkButton profileCropCancel', 'Cancel');
			cancel.type = 'button';
			const done = el('button', 'crwdSmallButton profileCropDone', 'Set Picture');
			done.type = 'button';
			done.disabled = true;
			actions.append(cancel, done);

			panel.append(title, help, stage, zoomRow, problem, actions);
			layer.append(backdrop, panel);
			document.body.appendChild(layer);

			// --- position math (V = stage size; the image always covers the circle's square) ---
			let V = 0, w = 0, h = 0, zoom = 1, x = 0, y = 0;
			const scale = function () { return (V / Math.min(w, h)) * zoom; };
			function clamp() {
				const sc = scale();
				x = Math.min(0, Math.max(V - w * sc, x));
				y = Math.min(0, Math.max(V - h * sc, y));
			}
			function draw() {
				clamp();
				const sc = scale();
				img.style.width = (w * sc) + 'px';
				img.style.height = (h * sc) + 'px';
				img.style.transform = 'translate(' + x + 'px,' + y + 'px)';
				zoomInput.value = String(zoom);
			}
			// Zoom around a point in the stage (the middle by default), keeping that spot under it
			function setZoom(z, px, py) {
				if (px == null) { px = V / 2; py = V / 2; }
				const before = scale();
				zoom = Math.min(CROP_MAX_ZOOM, Math.max(1, z));
				const after = scale();
				x = px - (px - x) * (after / before);
				y = py - (py - y) * (after / before);
				draw();
			}

			// --- load the picture ---
			let objectUrl = null;
			if (src instanceof Blob) { objectUrl = URL.createObjectURL(src); img.src = objectUrl; }
			else { img.crossOrigin = 'anonymous'; img.src = src; } // the saved picture: needs CORS to export
			img.onload = function () {
				w = img.naturalWidth; h = img.naturalHeight;
				V = stage.clientWidth;
				zoom = start ? Math.min(CROP_MAX_ZOOM, Math.max(1, start.zoom)) : 1;
				const sc = scale();
				x = start ? V / 2 - start.cx * w * sc : (V - w * sc) / 2;
				y = start ? V / 2 - start.cy * h * sc : (V - h * sc) / 2;
				draw();
				done.disabled = false;
			};
			img.onerror = function () { problem.textContent = 'That picture couldn\'t be loaded. Try uploading it again.'; };

			// --- drag + pinch (pointer events cover mouse, touch and pen) ---
			const pointers = new Map();
			let pinch = null; // { dist, midX, midY } from the last move
			function local(e) { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
			function pinchInfo() {
				const [a, b] = Array.from(pointers.values());
				return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2 };
			}
			stage.addEventListener('pointerdown', function (e) {
				if (!w) return;
				stage.setPointerCapture(e.pointerId);
				pointers.set(e.pointerId, local(e));
				pinch = pointers.size === 2 ? pinchInfo() : null;
				stage.classList.add('isDragging');
			});
			stage.addEventListener('pointermove', function (e) {
				if (!pointers.has(e.pointerId)) return;
				const prev = pointers.get(e.pointerId);
				const now = local(e);
				pointers.set(e.pointerId, now);
				if (pointers.size === 1) {
					x += now.x - prev.x;
					y += now.y - prev.y;
					draw();
				} else if (pointers.size === 2 && pinch) {
					const next = pinchInfo();
					x += next.midX - pinch.midX;
					y += next.midY - pinch.midY;
					setZoom(zoom * (next.dist / pinch.dist), next.midX, next.midY);
					pinch = next;
				}
			});
			function lift(e) {
				pointers.delete(e.pointerId);
				pinch = pointers.size === 2 ? pinchInfo() : null;
				if (!pointers.size) stage.classList.remove('isDragging');
			}
			stage.addEventListener('pointerup', lift);
			stage.addEventListener('pointercancel', lift);
			stage.addEventListener('wheel', function (e) {
				if (!w) return;
				e.preventDefault();
				const p = local(e);
				setZoom(zoom * Math.exp(-e.deltaY * 0.0015), p.x, p.y);
			}, { passive: false });
			zoomInput.addEventListener('input', function () { if (w) setZoom(Number(zoomInput.value)); });
			stage.addEventListener('keydown', function (e) {
				if (!w) return;
				const step = e.shiftKey ? 40 : 10;
				const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
				if (moves[e.key]) { x += moves[e.key][0]; y += moves[e.key][1]; draw(); }
				else if (e.key === '+' || e.key === '=') setZoom(zoom * 1.1);
				else if (e.key === '-' || e.key === '_') setZoom(zoom / 1.1);
				else return;
				e.preventDefault();
			});

			// --- keys for the whole window: Escape cancels just this window, Tab stays inside it.
			// Capture phase + stopImmediatePropagation so Edit Profile (underneath) doesn't react too.
			function onKey(e) {
				if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(null); return; }
				if (e.key !== 'Tab') return;
				e.stopImmediatePropagation();
				const focusable = [stage, zoomInput, cancel, done].filter(function (n) { return !n.disabled; });
				const i = focusable.indexOf(document.activeElement);
				e.preventDefault();
				const next = i === -1 ? 0 : (i + (e.shiftKey ? -1 : 1) + focusable.length) % focusable.length;
				focusable[next].focus();
			}
			window.addEventListener('keydown', onKey, true);

			function finish(result) {
				window.removeEventListener('keydown', onKey, true);
				layer.remove();
				if (objectUrl) URL.revokeObjectURL(objectUrl);
				if (returnFocus && document.contains(returnFocus)) returnFocus.focus({ preventScroll: true });
				resolve(result);
			}

			cancel.addEventListener('click', function () { finish(null); });
			backdrop.addEventListener('click', function () { finish(null); });
			done.addEventListener('click', async function () {
				const sc = scale();
				const side = V / sc; // the circle's square, in the picture's own pixels
				const out = Math.max(1, Math.min(CROP_OUT, Math.round(side)));
				const canvas = document.createElement('canvas');
				canvas.width = canvas.height = out;
				try {
					canvas.getContext('2d').drawImage(img, -x / sc, -y / sc, side, side, 0, 0, out, out);
					const toBlob = function (type) { return new Promise(function (r) { canvas.toBlob(r, type, 0.9); }); };
					let blob = await toBlob('image/webp');
					if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg'); // older Safari can't encode WebP
					if (!blob) throw new Error('no blob');
					finish({ blob: blob, crop: { cx: (V / 2 - x) / sc / w, cy: (V / 2 - y) / sc / h, zoom: zoom } });
				} catch (err) {
					// e.g. the saved picture's server didn't allow it to be re-drawn (CORS)
					console.warn('[profile] crop failed', err);
					problem.textContent = 'This picture can\'t be adjusted here. Upload it again with Change to resize it.';
				}
			});

			title.tabIndex = -1;
			title.focus({ preventScroll: true });
		});
	}

	// Area suggestions under the Area field. (A <datalist> only opened on a second click on
	// desktop and barely shows on phones, so this is a small list of our own.)
	// Opens on tap/focus, narrows as you type; arrows + Enter pick, Escape closes; any text still works.
	// Same dropdown as the New Post form's Acts picker: it uses that one's classes (crwd-composer.css).
	function areaPicker(input, areas) {
		const box = el('div', 'composerCombo');
		input.replaceWith(box);
		const list = el('ul', 'composerComboList');
		list.id = 'profileAreaOptions';
		list.setAttribute('role', 'listbox');
		list.hidden = true;
		box.append(input, list);
		input.setAttribute('role', 'combobox');
		input.setAttribute('aria-autocomplete', 'list');
		input.setAttribute('aria-controls', list.id);
		input.setAttribute('aria-expanded', 'false');
		input.autocomplete = 'off';

		let options = [];
		let active = -1;

		// Typing narrows the list; opening it (tap / focus) shows every area, whatever's in the field
		function matches(narrow) {
			const q = input.value.trim().toLowerCase();
			if (!narrow || !q) return areas;
			return areas.filter(function (a) { return a.toLowerCase().indexOf(q) !== -1; });
		}

		function open(narrow) {
			options = matches(narrow === true);
			list.replaceChildren();
			options.forEach(function (a, i) {
				const li = el('li', 'composerComboOption', a);
				li.id = 'profileAreaOption-' + i;
				li.setAttribute('role', 'option');
				li.setAttribute('aria-selected', 'false');
				// Keep focus in the field while pressing (desktop); pick on click/tap (a scroll-drag isn't a tap)
				li.addEventListener('mousedown', function (e) { e.preventDefault(); });
				li.addEventListener('click', function (e) {
					e.preventDefault(); // the field sits in a <label>: don't let the click re-open the list
					pick(a);
				});
				list.appendChild(li);
			});
			active = -1;
			input.removeAttribute('aria-activedescendant');
			const show = options.length > 0;
			list.hidden = !show;
			input.setAttribute('aria-expanded', show ? 'true' : 'false');
		}

		function close() {
			list.hidden = true;
			input.setAttribute('aria-expanded', 'false');
			input.removeAttribute('aria-activedescendant');
			active = -1;
		}

		function pick(a) {
			input.value = a;
			input.dispatchEvent(new Event('input', { bubbles: true })); // so anything watching for changes sees it
			close();
		}

		function highlight(i) {
			const items = list.children;
			if (!items.length) return;
			active = (i + items.length) % items.length;
			Array.prototype.forEach.call(items, function (li, n) {
				li.classList.toggle('isActive', n === active);
				li.setAttribute('aria-selected', n === active ? 'true' : 'false');
			});
			input.setAttribute('aria-activedescendant', items[active].id);
			items[active].scrollIntoView({ block: 'nearest' });
		}

		input.addEventListener('focus', function () { open(); });
		input.addEventListener('click', function () { if (list.hidden) open(); });
		input.addEventListener('input', function (e) { if (e.isTrusted) open(true); });
		// A moment's grace: on phones the field can lose focus as an option is tapped
		input.addEventListener('blur', function () { setTimeout(function () { if (document.activeElement !== input) close(); }, 150); });
		input.addEventListener('keydown', function (e) {
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				e.preventDefault();
				if (list.hidden) open();
				highlight(active + (e.key === 'ArrowDown' ? 1 : -1));
			} else if (e.key === 'Enter' && !list.hidden && active > -1) {
				e.preventDefault(); // pick it, don't submit the form
				pick(options[active]);
			} else if (e.key === 'Escape' && !list.hidden) {
				e.stopPropagation(); // close the list, not Edit Profile
				close();
			}
		});
	}

	async function openEditDialog(opts) {
		opts = opts && opts.welcome ? opts : {}; // (a click passes an event here; only { welcome } counts)
		const me = core.profile;
		if (!me) return;
		const isPro = !!viewed.is_pro;

		// Area suggestions: the same areas as the calendar's Area filter
		const venues = await loadJson('venues');
		const areas = Array.from(new Set((Array.isArray(venues) ? venues : []).map(function (v) { return v.area; }).filter(Boolean))).sort();

		ui.openDialog(function (body, kit) {
			// Start on the title, not in Display Name, so phones don't pop the keyboard up on open
			const heading = kit.title('Edit <em>profile</em>');
			heading.tabIndex = -1;
			heading.setAttribute('data-autofocus', '');
			body.appendChild(heading);
			if (opts.welcome) {
				// Only right after registering
				const hello = kit.el('p', 'crwdNotice crwdWelcome', 'Welcome to the crowd, @' + me.username + '! Edit your profile details below, or close this to start exploring.');
				hello.setAttribute('role', 'status');
				body.appendChild(hello);
			}
			const form = kit.el('form', 'crwdForm');
			form.noValidate = true;

			const proOnly = isPro ? null : 'Available with Max.';

			// --- Cover (pictures, name, anthem)
			const coverSection = formSection(kit, form, 'cover', 'Cover');
			const avatar = imagePicker(kit, { label: 'Profile picture', currentUrl: core.avatarUrl(me.avatar_path), shape: 'circle' });
			const hero = imagePicker(kit, { label: 'Background Image', currentUrl: publicUrl('profile-heroes', me.hero_path), shape: 'wide',
				disabled: !isPro, hint: proOnly });
			markPro(kit, hero.wrap);
			// Profile picture + background image side by side
			const pictures = kit.el('div', 'profileImagePickers');
			pictures.append(avatar.wrap, hero.wrap);
			// Placeholder for a future Max setting (not saved yet)
			const customColors = comingSoonCheckbox(kit, 'Share my custom colors on my profile');
			const colorsList = checkboxList(kit, [customColors]);
			colorsList.appendChild(kit.el('span', 'crwdHint profileCheckHint', 'Shows the custom site colors from your Max settings to visitors on your profile.'));
			const dname = kit.field({ label: 'Display Name', name: 'display_name', maxLength: LIMITS.displayName,
				value: me.display_name || '', placeholder: 'Optional', hint: 'For your profile only - everywhere else uses @' + me.username + '.' });

			const anthem = anthemEditor(kit, me);
			coverSection.append(pictures, colorsList, dname.wrap, anthem.wrap);

			// --- About (the panel beside the tabs: blurb, area, joined, hype count, links)
			const aboutSection = formSection(kit, form, 'about', 'About');
			// Blurb (saved in the "status" column) — shows at the top of the panel beside the tabs
			// A text box, so line breaks can be typed
			const blurb = textArea(kit, { label: 'Blurb', name: 'status', max: LIMITS.status,
				value: me.status || '', placeholder: 'A little about yourself, a favorite quote, whatever you\'re feeling!' });

			const areaField = kit.field({ label: 'Area', name: 'area', maxLength: LIMITS.area,
				value: me.area || '', hint: 'Pick from our areas, or add your own.' });
			if (areas.length) areaPicker(areaField.input, areas);

			const linksField = linksEditor(kit, me.links);
			const linkRows = linksField.rows; // live list: rows come and go with Add Link / ✕

			const showArea = checkbox(kit, 'Share your Area on your profile', me.show_area);
			const showJoined = checkbox(kit, 'Share when you joined (Est. ' + monthYear(me.created_at) + ') on your profile', me.show_joined);
			const showCount = checkbox(kit, 'Share your hype count on your profile', me.show_follower_count);

			aboutSection.append(blurb.wrap, areaField.wrap, linksField.wrap, checkboxList(kit, [showArea, showJoined, showCount]));

			// --- Posts
			const postsSection = formSection(kit, form, 'posts', 'Posts');
			const showPosts = checkbox(kit, 'Share your post history on your profile', me.show_posts);
			const postsList = checkboxList(kit, [showPosts]);
			postsList.appendChild(kit.el('span', 'crwdHint profileCheckHint', 'Any approved Board posts will still show up there.'));
			postsSection.append(postsList);

			// --- Hypes
			const hypesSection = formSection(kit, form, 'hypes', 'Hypes');
			const showHypedShows = checkbox(kit, 'Share shows you\'ve hyped on your profile', me.show_hyped_shows);
			const showHypedVenues = checkbox(kit, 'Share venues you\'ve hyped on your profile', me.show_hyped_venues);
			const showHypedActs = checkbox(kit, 'Share acts you\'ve hyped on your profile', me.show_hyped_acts);
			hypesSection.append(checkboxList(kit, [showHypedShows, showHypedVenues, showHypedActs]));

			// --- History: only whether to share it (shows are added and removed on the History tab)
			// history_visible comes from public_profiles; without it (database not updated yet) the section is left out
			const showHistory = 'history_visible' in viewed
				? checkbox(kit, 'Share your show history on your profile', viewed.history_visible) : null;
			if (showHistory) formSection(kit, form, 'history', 'History').append(checkboxList(kit, [showHistory]));

			// --- More (the More tab: preset + custom prompts)
			const prompts = promptsEditor(kit, profilePrompts(me));
			formSection(kit, form, 'more', 'More').append(prompts.wrap);

			// Save (and any error) stay pinned to the bottom of the modal while the form scrolls
			const err = kit.errorBox();
			const btn = kit.submitButton('Save');
			const footer = kit.el('div', 'profileEditFooter');
			footer.append(err, btn);
			form.append(footer);
			body.appendChild(form);

			form.addEventListener('submit', async function (e) {
				e.preventDefault();
				kit.showError(err, '');

				const patch = {
					display_name: dname.input.value.trim() || null,
					status: blurb.input.value.trim() || null, // "Blurb" on the site
					bio: null, // now a prompt on the More tab (profilePrompts brings an older one along)
					area: areaField.input.value.trim() || null,
					show_area: showArea.input.checked,
					show_joined: showJoined.input.checked,
					show_follower_count: showCount.input.checked,
					show_posts: showPosts.input.checked,
					show_hyped_shows: showHypedShows.input.checked,
					show_hyped_acts: showHypedActs.input.checked,
					show_hyped_venues: showHypedVenues.input.checked
				};
				if (showHistory) patch.show_history = showHistory.input.checked;

				// Anthem + links (open to everyone)
				const link = anthem.link.value.trim();
				if (link && !anthemEmbed(link)) {
					kit.showError(err, 'That anthem link isn\'t one we can play. Use a song link from Spotify, YouTube, SoundCloud or Apple Music.');
					focusField(anthem.link);
					return;
				}
				const s = anthem.song.value.trim(), a = anthem.artist.value.trim();
				patch.anthem_url = link || null;
				patch.anthem_title = link ? ([s, a].filter(Boolean).join(' — ') || null) : null;

				const links = [];
				for (const r of linkRows) {
					const label = r.label.value.trim();
					let url = r.url.value.trim();
					if (!label && !url) continue;
					if (!label || !url) { kit.showError(err, 'Each link needs both a label and a URL.'); focusField(label ? r.url : r.label); return; }
					if (!/^[a-z]+:\/\//i.test(url)) url = 'https://' + url; // "instagram.com/me" → https://instagram.com/me
					let ok = false;
					try { ok = new URL(url).protocol === 'https:'; } catch (ex) { ok = false; }
					if (!ok) { kit.showError(err, 'Links need to be full https:// web addresses.'); focusField(r.url); return; }
					links.push({ label: label, url: url });
				}
				patch.links = links;

				// More tab: only what's filled in gets saved
				const aboutPatch = {};
				const more = prompts.collect();
				if (more.error) { kit.showError(err, more.error); focusField(more.field); return; }
				if (more.prompts.length) aboutPatch.prompts = more.prompts;
				patch.about = aboutPatch;

				kit.setBusy(btn, true, 'Saving…');
				const oldAvatar = me.avatar_path, oldHero = me.hero_path;
				try {
					const history = (await latestAbout()).history; // edited on the History tab: keep it as it is
					if (history) aboutPatch.history = history;
					if (avatar.state.file) {
						patch.avatar_path = await uploadImage('avatars', 'avatar', await resizeImage(avatar.state.file, { square: true, max: 512 }));
					} else if (avatar.state.removed) {
						patch.avatar_path = null;
					}
					if (isPro && hero.state.file) {
						patch.hero_path = await uploadImage('profile-heroes', 'hero', await resizeImage(hero.state.file, { max: 1920 }));
					} else if (isPro && hero.state.removed) {
						patch.hero_path = null;
					}

					await core.updateProfile(patch);
				} catch (ex) {
					kit.setBusy(btn, false, 'Save');
					kit.showError(err, ex.message);
					return;
				}

				// Clean up replaced images (best effort; a leftover file is harmless)
				if ('avatar_path' in patch && oldAvatar && oldAvatar !== patch.avatar_path) core.sb.storage.from('avatars').remove([oldAvatar]);
				if ('hero_path' in patch && oldHero && oldHero !== patch.hero_path) core.sb.storage.from('profile-heroes').remove([oldHero]);

				kit.close();
				load(true);
			});
		}, { size: 'wide' });
	}

	// ------------------------------------------------------------------
	// Wiring
	// ------------------------------------------------------------------

	els.edit.addEventListener('click', openEditDialog);
	els.newPost.addEventListener('click', function () {
		window.CrwdComposer.open({
			destination: 'profile',
			// The new post starts as pending: show everything so it's in the list
			onPosted: function () {
				postsFilter = 'all';
				setFilter(els.panelPosts.querySelector('.profileFilter'), 'posts', postsFilter);
				loadPosts();
			}
		});
	});
	els.addShows.addEventListener('click', openShowsDialog);
	els.hype.addEventListener('click', toggleHype);

	els.moreButton.addEventListener('click', function (e) {
		closePostMenu();
		if (els.moreMenu.hidden) openMoreMenu(e.detail === 0); else closeMoreMenu();
	});
	els.moreMenu.addEventListener('click', function (e) {
		const b = e.target.closest('[data-action]');
		if (b && b.getAttribute('aria-disabled') !== 'true') runAction(b.dataset.action);
	});
	document.addEventListener('click', function (e) {
		if (!els.more.contains(e.target)) closeMoreMenu();
		if (openPostMenu && !openPostMenu.button.parentNode.contains(e.target)) closePostMenu();
	});
	document.addEventListener('keydown', function (e) {
		if (e.key === 'Escape' && !els.moreMenu.hidden) closeMoreMenu(true);
		if (e.key === 'Escape' && openPostMenu) closePostMenu(true);
	});

	TABS.forEach(function (name, i) {
		const tab = tabParts(name)[0];
		tab.addEventListener('click', function () { selectTab(name); });
		// Left/right arrows move between the tabs (wrapping around)
		tab.addEventListener('keydown', function (e) {
			if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
			const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length];
			selectTab(next);
			tabParts(next)[0].focus();
		});
	});

	els.panelPosts.querySelector('.profileFilter').addEventListener('click', function (e) {
		const b = e.target.closest('[data-posts]');
		if (!b) return;
		postsFilter = b.dataset.posts;
		setFilter(this, 'posts', postsFilter);
		renderPosts();
	});
	els.panelHyped.querySelector('.profileFilter').addEventListener('click', function (e) {
		const b = e.target.closest('[data-hyped]');
		if (!b) return;
		hypedFilter = b.dataset.hyped;
		setFilter(this, 'hyped', hypedFilter);
		renderHyped();
	});

	if (!core || !core.enabled) {
		showState('Profiles are unavailable right now. Please try again in a bit.');
		return;
	}

	core.ready.then(load);
	// Signing in or out changes what this page should show (own profile, hype state)
	core.onChange(function (state) {
		const id = state.user ? state.user.id : null;
		if (loadedForUser !== undefined && id !== loadedForUser) load();
	});
})();
