/*
 * js/motion.js — the open/close and resize animation shared by every accordion, tab set and
 * filter panel on the site. Change DURATION or EASING here and it changes everywhere.
 *
 * Loaded by nav.js, so pages don't need their own <script> tag.
 *
 *   CrwdMotion.slide(panel, opening, prepare)
 *     Accordions and filter panels: opens (true) or closes (false) one element using its `hidden`
 *     attribute. prepare() is optional: runs once the panel is showing, before it's measured
 *     (for content that needs real layout, like the calendar's filter chips).
 *     While it's closing, `hidden` stays false until the end, so don't use panel.hidden to work out
 *     whether it's open. Use the button's aria-expanded or active class.
 *
 *   CrwdMotion.resize(box, change)
 *     Tabs, or content that loads in: runs change(), then glides the box from its old height to
 *     its new one while the new content fades in. `box` is the element around all of the tab panels.
 *     Give it `display: flow-root` so margins inside it can't poke out and cause a jump.
 *     In a modal, the box should be the last thing in it.
 *
 * Calling either one partway through picks up from wherever the animation has got to. No heights are
 * left behind afterward, so content can keep growing or wrapping normally. With reduced motion on,
 * everything changes instantly.
 */
(function () {
	'use strict';

	const DURATION = 250; // ms
	const EASING = 'ease';

	// Everything that takes up vertical space, so nothing jumps at the start or end
	const EDGES = ['paddingTop', 'paddingBottom', 'marginTop', 'marginBottom', 'borderTopWidth', 'borderBottomWidth'];
	const CLOSED = { height: '0px', opacity: 0 };
	EDGES.forEach(function (edge) { CLOSED[edge] = '0px'; });

	const running = new WeakMap(); // element → its animation, while there is one

	function heightOf(node) { return node.getBoundingClientRect().height + 'px'; }

	// How the element looks right now, including partway through an animation
	function snapshot(node) {
		const now = window.getComputedStyle(node);
		const look = { height: heightOf(node), opacity: now.opacity };
		EDGES.forEach(function (edge) { look[edge] = now[edge]; });
		return look;
	}

	function stop(node) {
		const motion = running.get(node);
		if (motion) motion.cancel();
		running.delete(node);
	}

	// Not with reduced motion, and not while it's off screen (e.g. its modal was closed)
	function canAnimate(node) {
		return !window.matchMedia('(prefers-reduced-motion: reduce)').matches && node.getClientRects().length > 0;
	}

	// element.animate() rather than CSS transitions: it isn't affected by style.css's
	// `* { transition: all }`, and it clears itself when it's done
	function play(node, from, to, onDone) {
		const clip = { overflow: 'hidden' }; // only while it's moving
		const motion = node.animate(
			[Object.assign({}, from, clip), Object.assign({}, to, clip)],
			{ duration: DURATION, easing: EASING }
		);
		running.set(node, motion);
		motion.onfinish = function () {
			running.delete(node);
			if (onDone) onDone();
		};
	}

	function slide(panel, opening, prepare) {
		const from = panel.hidden ? CLOSED : snapshot(panel);
		if (!running.has(panel) && panel.hidden === !opening) return; // already there
		stop(panel);

		panel.hidden = false; // when closing, it stays until the glide is over
		if (opening && prepare) prepare();
		if (!canAnimate(panel)) { panel.hidden = !opening; return; }

		play(panel, from, opening ? snapshot(panel) : CLOSED, function () { panel.hidden = !opening; });
	}

	// The scrolling element around a box (e.g. a modal), or null when it's just the page
	function scrollerOf(node) {
		for (let n = node.parentElement; n && n !== document.body; n = n.parentElement) {
			if (/auto|scroll/.test(window.getComputedStyle(n).overflowY)) return n;
		}
		return null;
	}

	function resize(box, change) {
		const scroller = scrollerOf(box);
		const visible = function () { return scroller ? scroller.getBoundingClientRect().height : 0; };
		let from = parseFloat(heightOf(box));
		const wasVisible = visible();
		stop(box);
		change();
		if (!canAnimate(box)) return;
		let to = parseFloat(heightOf(box));

		// A modal stops growing at its max height, and anything taller scrolls. Glide only the part that
		// shows; otherwise most of the time goes on height below the edge, and what you see snaps.
		if (scroller) {
			const shown = visible() - wasVisible;
			if (to > from) to = Math.min(to, from + Math.max(0, shown));
			else from = Math.min(from, to - Math.min(0, shown));
		}
		play(box, { height: from + 'px', opacity: 0 }, { height: to + 'px', opacity: 1 });
	}

	window.CrwdMotion = { slide: slide, resize: resize };
})();
