/*
 * js/treatments.js — seasonal decorations for the hero (holiday lights, snow, ...).
 *
 * Only runs on pages that load it (for now, just index.html) and have a #hero.
 * What's on comes from /data/treatments.json. Styles are in /css/treatments.css.
 *
 * Each entry in the file:
 *   id       required: the name of a treatment in TREATMENTS below
 *   enabled  false turns it off, whatever the dates say
 *   start    optional, "YYYY-MM-DD": first day it appears (Cleveland time)
 *   end      optional, "YYYY-MM-DD": last day it appears
 *
 * To add one: write a draw function, list it in TREATMENTS, add its styles and a line in the JSON.
 */
(function () {
	'use strict';

	const DATA_URL = '/data/treatments.json';

	// Each one gets its own empty layer behind the hero's text. draw(layer, width, height) runs
	// once the hero is visible, and again whenever the hero changes size.
	// motionOnly: skipped entirely for visitors who have reduced motion turned on.
	const TREATMENTS = {
		'winter-lights': { className: 'trtLights', draw: drawLights },
		'winter-snow': { className: 'trtSnow', draw: drawSnow, motionOnly: true },
		'nye-fireworks': { className: 'trtFireworks', draw: drawFireworks, motionOnly: true }
	};

	const hero = document.getElementById('hero');
	if (!hero) return;

	// ---------- what's on ----------

	// Same date rules as announcements.js
	function today() {
		return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/New_York' });
	}

	function isRunning(t, day) {
		return t.enabled !== false && (!t.start || day >= t.start) && (!t.end || day <= t.end);
	}

	fetch(DATA_URL)
		.then(function (res) {
			if (!res.ok) throw new Error('HTTP ' + res.status);
			return res.json();
		})
		.then(function (data) {
			const day = today();
			const lessMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			const active = data.treatments.filter(function (t) {
				return Object.hasOwn(TREATMENTS, t.id) && isRunning(t, day) && !(lessMotion && TREATMENTS[t.id].motionOnly);
			});
			if (active.length) start(active);
		})
		.catch(function (e) {
			console.warn('[crwd] treatments failed to load', e); // the page is fine without them
		});

	function start(active) {
		const layers = active.map(function (t) {
			const layer = document.createElement('div');
			layer.className = 'trtLayer ' + TREATMENTS[t.id].className;
			layer.setAttribute('aria-hidden', 'true');
			hero.appendChild(layer);
			return { node: layer, draw: TREATMENTS[t.id].draw };
		});
		hero.classList.add('hasTreatments');

		// The page starts at display: none and fades in, so the hero has no size at first.
		// This fires when it gets one, then on every resize.
		new ResizeObserver(function () {
			const width = hero.offsetWidth;
			const height = hero.offsetHeight;
			if (!width) return;
			layers.forEach(function (l) { l.draw(l.node, width, height); });
		}).observe(hero);
	}

	// ---------- lights ----------

	const BULB_COLORS = ['#F9F976', '#62CBB8', '#FF6B5E', '#FFFFFF'];

	function drawLights(layer, width) {
		if (layer.dataset.width === String(width)) return; // only the height changed
		layer.dataset.width = width;

		const small = width < 600;
		// Always an even number of swags, so the wire is at its highest above the logo
		const swags = small ? 4 : Math.max(4, Math.round(width / 422) * 2);
		const perSwag = small ? 3 : 5;
		const sag = small ? 16 : 20;
		const swagWidth = width / swags;

		let wire = 'M0 1';
		const bulbs = [];
		for (let s = 0; s < swags; s++) {
			// A curve's control point is twice as deep as the curve itself
			wire += ' Q' + (s + 0.5) * swagWidth + ' ' + (1 + sag * 2) + ' ' + (s + 1) * swagWidth + ' 1';
			for (let i = 0; i < perSwag; i++) {
				const t = (i + 0.5) / perSwag; // how far along this swag, 0 to 1
				const n = bulbs.length;
				const color = BULB_COLORS[n % BULB_COLORS.length];
				const bulb = document.createElement('span');
				bulb.className = 'trtBulb';
				bulb.style.left = ((s + t) * swagWidth - 5) + 'px';
				bulb.style.top = (1 + 4 * sag * t * (1 - t)) + 'px';
				bulb.style.transform = 'rotate(' + (t - 0.5) * 16 + 'deg)';
				bulb.style.setProperty('--bulb', color);
				bulb.style.setProperty('--glow', color + '59'); // same color at 35%
				bulb.style.setProperty('--speed', (3 + (n % 3) * 0.7) + 's');
				bulb.style.setProperty('--delay', -((n * 1.3) % 4) + 's'); // negative: already mid-twinkle on load
				bulbs.push(bulb);
			}
		}

		const NS = 'http://www.w3.org/2000/svg';
		const svg = document.createElementNS(NS, 'svg');
		const path = document.createElementNS(NS, 'path');
		svg.setAttribute('width', width);
		svg.setAttribute('height', 60);
		path.setAttribute('d', wire);
		path.setAttribute('fill', 'none');
		path.setAttribute('stroke', '#0B1512');
		path.setAttribute('stroke-width', '2.5');
		svg.appendChild(path);

		layer.replaceChildren(svg, ...bulbs);
	}

	// ---------- snow ----------

	function drawSnow(layer, width, height) {
		layer.style.setProperty('--fall', (height + 20) + 'px'); // starts 10px above the hero, ends 10px below
		if (layer.childElementCount) return; // flakes are placed by percentage, so they fit any width

		const count = width < 600 ? 32 : Math.min(110, Math.round(width / 21));
		for (let i = 0; i < count; i++) {
			const flake = document.createElement('span');
			const size = 2 + Math.random() * 3;
			const speed = 9 + (5 - size) * 3 + Math.random() * 3; // smaller flakes look farther away, so they fall slower
			const rest = Math.random();
			flake.className = 'trtFlake';
			flake.style.left = (Math.random() * 100) + '%';
			flake.style.width = flake.style.height = size + 'px';
			flake.style.opacity = 0.35 + size * 0.1;
			flake.style.setProperty('--speed', speed + 's');
			flake.style.setProperty('--rest', rest);
			flake.style.setProperty('--delay', (-rest * speed) + 's'); // spread out from the first frame
			layer.appendChild(flake);
		}
	}

	// ---------- fireworks ----------

	// One firework at a time: a streak rises, then bursts into sparks that fade out.
	// The same 21 elements are reused every time, so nothing builds up while the page is open.
	const FIREWORK_COLORS = ['#F9F976', '#62CBB8', '#FF6B5E', '#FFFFFF'];
	const SPARKS = 20;

	// Each shape returns where spark i ends up: a direction, and a distance from 0 (center) to 1 (edge)
	const FIREWORK_SHAPES = {
		round: function (i) { // every other spark stops short, so the middle fills in
			return { angle: (i / SPARKS) * Math.PI * 2 + Math.random() * 0.25, reach: (i % 2 ? 0.35 : 0.8) + Math.random() * 0.25 };
		},
		star: function (i) { // five points: 10 corners, plus one spark halfway along each side
			const corner = function (n) {
				const angle = (n / 10) * Math.PI * 2 - Math.PI / 2;
				const reach = n % 2 ? 0.45 : 1.1;
				return { x: Math.cos(angle) * reach, y: Math.sin(angle) * reach };
			};
			const a = corner(Math.floor(i / 2));
			const b = corner(Math.floor(i / 2) + i % 2);
			const x = (a.x + b.x) / 2;
			const y = (a.y + b.y) / 2;
			return { angle: Math.atan2(y, x), reach: Math.hypot(x, y) };
		},
		rings: function (i) { // a ring of 13 around a white ring of 7
			return i < 13
				? { angle: (i / 13) * Math.PI * 2, reach: 1 }
				: { angle: ((i - 13) / 7) * Math.PI * 2, reach: 0.5, color: '#FFFFFF' };
		}
	};
	const SPECIAL_SHAPES = ['star', 'rings']; // take turns

	function drawFireworks(layer, width, height) {
		layer.fireworksSize = { width: width, height: height }; // read at each launch, so resizing just works
		if (layer.childElementCount) return;

		const rocket = document.createElement('span');
		const burst = document.createElement('span');
		rocket.className = 'trtRocket';
		burst.className = 'trtBurst';
		for (let i = 0; i < SPARKS; i++) burst.appendChild(document.createElement('span'));
		layer.append(rocket, burst);

		let launched = 0;
		let specials = 0;
		let nextSpecial = 5;
		let timer = null;
		let onScreen = false;
		let color = null;

		function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

		function launch() {
			timer = setTimeout(launch, 3000 + Math.random() * 1000); // every 3 to 4 seconds

			launched++;
			let shape = 'round';
			if (launched === nextSpecial) {
				shape = SPECIAL_SHAPES[specials++ % SPECIAL_SHAPES.length];
				nextSpecial += Math.random() < 0.5 ? 5 : 6;
			}

			const size = layer.fireworksSize;
			color = pick(FIREWORK_COLORS.filter(function (c) { return c !== color; })); // never the same twice in a row
			const radius = Math.min(100, size.width * 0.17) * (0.85 + Math.random() * 0.3);
			// Left half, then right half, so two in a row are never in the same spot
			const x = size.width * ((launched % 2 ? 0.1 : 0.55) + Math.random() * 0.35);
			const y = size.height * (0.25 + Math.random() * 0.2);

			layer.style.setProperty('--spark', color);
			rocket.style.left = burst.style.left = x + 'px';
			rocket.style.top = burst.style.top = y + 'px';

			// Only transform and opacity are animated: the two things phones can do cheaply
			rocket.animate([
				{ transform: 'translateY(' + (size.height - y) + 'px)', opacity: 0.9 },
				{ opacity: 0.9, offset: 0.8 },
				{ transform: 'translateY(0)', opacity: 0 }
			], { duration: 900, easing: 'ease-out' }).onfinish = function () { explode(shape, radius); };
		}

		function explode(shape, radius) {
			Array.from(burst.children).forEach(function (spark, i) {
				const end = FIREWORK_SHAPES[shape](i);
				const dx = Math.cos(end.angle) * end.reach * radius;
				const dy = Math.sin(end.angle) * end.reach * radius;
				spark.style.color = end.color || '';
				spark.animate([
					{ transform: 'translate(0, 0)', opacity: 1, easing: 'cubic-bezier(0.1, 0.7, 0.3, 1)' },
					{ transform: 'translate(' + dx + 'px, ' + dy + 'px)', opacity: 1, offset: 0.55, easing: 'ease-in' },
					{ transform: 'translate(' + dx + 'px, ' + (dy + 18) + 'px) scale(0.4)', opacity: 0 }
				], { duration: 1600 });
			});
		}

		// Stop launching when nobody can see it: hero scrolled away, or tab in the background
		function update() {
			const run = onScreen && !document.hidden;
			if (run && !timer) timer = setTimeout(launch, 1000);
			if (!run) { clearTimeout(timer); timer = null; }
		}
		new IntersectionObserver(function (entries) {
			onScreen = entries[entries.length - 1].isIntersecting;
			update();
		}).observe(layer);
		document.addEventListener('visibilitychange', update);
	}
})();
