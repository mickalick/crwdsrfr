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
	const TREATMENTS = {
		'winter-lights': { className: 'trtLights', draw: drawLights },
		'winter-snow': { className: 'trtSnow', draw: drawSnow }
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
			const active = data.treatments.filter(function (t) {
				return Object.hasOwn(TREATMENTS, t.id) && isRunning(t, day);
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
})();
