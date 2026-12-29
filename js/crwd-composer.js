/* =====================================================================
   js/crwd-composer.js — the New Post form (profile page + Board)

   CrwdComposer.open({
     destination: 'board' | 'profile',   // which "Post to" choice starts selected
     onPosted: function (row) { … }      // after the post is saved (it starts as pending)
   });

   CrwdComposer.actPicker(opts), .venuePicker(opts) → the Acts and Venue fields on their own
   (the profile's Add Shows modal uses them)

   Needs: crwd-core.js, crwd-ui.js (the modal), board.js (BoardMedia: acts + venues lists).
   Styles: css/crwd-composer.css

   Photos and videos are prepared in the browser before anything uploads:
   - Photos are resized (longest side PHOTO_MAX px) and saved as WebP (JPEG on
     browsers that can't make WebP), plus a small thumbnail for tiles.
   - Videos up to VIDEO_MAX_SECONDS and VIDEO_MAX_MB are added right away; a still
     frame for the thumbnail follows in the background. When Post is pressed they're
     checked and re-saved as MP4s every browser plays (see "Converting videos other
     browsers can't play").
   - A video over VIDEO_MAX_MB gets a "Shrink it" button: it's re-saved on the
     device as a 1080p MP4 (Mediabunny + WebCodecs, loaded only when needed).
     Browsers without WebCodecs get the old "too big" message instead.
   Nothing uploads until "Post" is pressed, so closing the form leaves nothing behind.
   ===================================================================== */

(function () {
	'use strict';

	// --- Limits + compression settings (photo/thumb numbers match scripts/process-media.js) ---
	const MAX_MEDIA = 10;
	const PHOTO_MAX = 1600;           // longest side of an uploaded photo, px (PHOTO_MAX_DIMENSION)
	const PHOTO_QUALITY = 0.80;       // PHOTO_QUALITY 80
	const THUMB_MAX = 500;            // longest side of a tile thumbnail / video poster, px (THUMB_MAX_DIMENSION)
	const THUMB_QUALITY = 0.72;       // THUMB_QUALITY 72
	const VIDEO_MAX_SECONDS = 60;
	const VIDEO_MAX_MB = 200;         // same as the post-media bucket limit (and the project's upload limit)
	const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
	// Shrinking videos that are over VIDEO_MAX_MB (see shrinkVideo)
	const MEDIABUNNY_URL = 'https://cdn.jsdelivr.net/npm/mediabunny@1.65.2/+esm'; // pin to an exact version before launch
	const SHRINK_SHORT_SIDE = 1080;   // 1080p: the shorter side, so portrait phone clips work too
	const SHRINK_MAX_BITRATE = 5e6;   // 5 Mbps: 60 s ≈ 38 MB
	const SHRINK_MIN_BITRATE = 1.5e6;
	const SHRINK_AUDIO_ROOM = 192e3;  // bits/s kept free for the sound track
	// Converting videos other browsers can't play (see prepareAnyVideo)
	const SAFE_AVC_PROFILES = ['42', '4d', '58', '64']; // H.264 Baseline, Main, Extended, High: 8-bit, plays everywhere
	const INSPECT_TIMEOUT_MS = 20000; // reading a video's details (incl. loading the tools) takes longer → treated as unreadable
	const CONVERT_STALL_MS = 30000;   // a conversion with no progress for this long is stopped (it uploads for review)
	const LIMITS = { title: 120, text: 4000, caption: 1000, acts: 10, actName: 80, venueName: 80 };

	const core = window.CrwdCore;
	const ui = window.CrwdUI;

	function el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text != null) node.textContent = text;
		return node;
	}

	function button(className, label, ariaLabel) {
		const b = el('button', className, label);
		b.type = 'button';
		if (ariaLabel) b.setAttribute('aria-label', ariaLabel);
		return b;
	}

	// Adds a muted "(required)" after a field's label
	function markRequired(wrap) {
		const label = wrap.querySelector('.crwdLabel');
		if (!label) return;
		const tag = el('span', 'composerRequired', '(required)');
		tag.setAttribute('aria-hidden', 'true'); // screen readers already announce the input as required
		label.append(' ', tag);
	}

	function formatSize(bytes) {
		return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
	}

	// ------------------------------------------------------------------
	// Media preparation
	// ------------------------------------------------------------------

	function loadImage(file) {
		return new Promise(function (resolve, reject) {
			const url = URL.createObjectURL(file);
			const img = new Image();
			img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
			img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('couldn\'t be opened. Try a JPG, PNG or WebP.')); };
			img.src = url;
		});
	}

	// Draws a picture (img or video frame) at most `max` px on its longest side
	function encode(source, srcW, srcH, max, quality) {
		const scale = Math.min(1, max / Math.max(srcW, srcH));
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(srcW * scale));
		canvas.height = Math.max(1, Math.round(srcH * scale));
		canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
		function toBlob(type) { return new Promise(function (r) { canvas.toBlob(r, type, quality); }); }
		return toBlob('image/webp').then(function (blob) {
			// Older Safari can't make WebP and quietly hands back a PNG: use JPEG instead
			return blob && blob.type === 'image/webp' ? blob : toBlob('image/jpeg');
		}).then(function (blob) {
			if (!blob) throw new Error('couldn\'t be prepared. Try a different photo.');
			return blob;
		});
	}

	async function preparePhoto(file) {
		const img = await loadImage(file);
		const w = img.naturalWidth, h = img.naturalHeight;
		const blob = await encode(img, w, h, PHOTO_MAX, PHOTO_QUALITY);
		const thumb = await encode(img, w, h, THUMB_MAX, THUMB_QUALITY);
		return { type: 'photo', blob: blob, thumb: thumb };
	}

	function waitFor(target, okEvent, timeoutMs) {
		return new Promise(function (resolve, reject) {
			const timer = setTimeout(function () { done(); reject(new Error('timeout')); }, timeoutMs);
			function ok() { done(); resolve(); }
			function bad() { done(); reject(new Error('error')); }
			function done() {
				clearTimeout(timer);
				target.removeEventListener(okEvent, ok);
				target.removeEventListener('error', bad);
			}
			target.addEventListener(okEvent, ok);
			target.addEventListener('error', bad);
		});
	}

	const UNPLAYABLE = 'can\'t be played in this browser, so others may not be able to play it either. Try exporting it as an MP4 (H.264).';

	async function prepareVideo(file) {
		if (!VIDEO_TYPES[file.type]) throw new Error('isn\'t a video type we take. Use MP4, WebM or MOV.');
		if (file.size > VIDEO_MAX_MB * 1024 * 1024) throw new Error('is ' + formatSize(file.size) + '. Videos can be up to ' + VIDEO_MAX_MB + ' MB.');

		const url = URL.createObjectURL(file);
		const video = document.createElement('video');
		video.muted = true;
		video.playsInline = true;
		video.setAttribute('playsinline', ''); // older iPhone Safari reads the attribute, not the property
		video.preload = 'auto';
		// On the page (invisible), since iPhone Safari won't load frames for a video that isn't
		video.className = 'composerProbeVideo';
		document.body.appendChild(video);
		video.src = url;
		try {
			// Step 1: the video's details (size + length). iPhone Safari stops here for a video
			// that isn't playing, so this (not a frame) is the "can it be played at all?" check.
			try {
				await waitFor(video, 'loadedmetadata', 15000);
			} catch (e) {
				throw new Error(UNPLAYABLE);
			}
			// No picture size = the browser can't decode the picture (e.g. HEVC in a browser without it)
			if (!video.videoWidth || !video.videoHeight) throw new Error(UNPLAYABLE);
			if (video.duration > VIDEO_MAX_SECONDS + 0.5) {
				throw new Error('is ' + Math.round(video.duration) + ' seconds long. Videos can be up to ' + VIDEO_MAX_SECONDS + ' seconds.');
			}

			// Step 2: a still a moment in, for the poster (so it isn't a black fade-in)
			const hasFrame = await stillFrame(video);
			const thumb = hasFrame
				? await encode(video, video.videoWidth, video.videoHeight, THUMB_MAX, THUMB_QUALITY)
				: await blankPoster(video.videoWidth, video.videoHeight); // e.g. iPhone in Low Power Mode
			return { type: 'video', blob: file, thumb: thumb, duration: video.duration, blankThumb: !hasFrame };
		} finally {
			video.removeAttribute('src');
			video.load();
			video.remove();
			URL.revokeObjectURL(url);
		}
	}

	// Seeks to ~1s and waits for that frame. iPhone Safari often won't load frames until the video
	// plays, so if seeking alone doesn't do it, it plays (muted, invisibly) for a moment and pauses.
	// Resolves true once a frame is ready to draw.
	async function stillFrame(video) {
		const HAVE_CURRENT_DATA = 2;
		video.currentTime = Math.min(1, (video.duration || 0) / 2);
		await waitFor(video, 'seeked', 4000).catch(function () {});
		if (video.readyState >= HAVE_CURRENT_DATA) return true;
		try {
			const playing = waitFor(video, 'timeupdate', 6000);
			await video.play();
			await playing;
		} catch (e) {
			// play() refused (Low Power Mode) or nothing came in time
		}
		video.pause();
		return video.readyState >= HAVE_CURRENT_DATA;
	}

	// Plain dark poster in the video's shape, used when no frame could be grabbed
	function blankPoster(w, h) {
		const scale = Math.min(1, THUMB_MAX / Math.max(w, h));
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(w * scale));
		canvas.height = Math.max(1, Math.round(h * scale));
		const ctx = canvas.getContext('2d');
		ctx.fillStyle = '#1A1A1A';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		return encode(canvas, canvas.width, canvas.height, THUMB_MAX, THUMB_QUALITY);
	}

	// ------------------------------------------------------------------
	// Shrinking big videos (only loads when someone presses "Shrink it")
	// ------------------------------------------------------------------

	function isTooBig(file) {
		return /^video\//.test(file.type) && file.size > VIDEO_MAX_MB * 1024 * 1024;
	}

	// WebCodecs does the actual work; without it there's nothing to shrink with
	function canShrink() {
		return typeof window.VideoEncoder === 'function' && typeof window.VideoDecoder === 'function';
	}

	// Rejects if `promise` hasn't settled within ms, so a stuck step can't freeze the form
	function withTimeout(promise, ms, what) {
		let timer;
		return Promise.race([
			promise,
			new Promise(function (resolve, reject) {
				timer = setTimeout(function () { reject(new Error(what + ' took too long')); }, ms);
			})
		]).finally(function () { clearTimeout(timer); });
	}

	let mediabunny = null;
	function loadMediabunny() {
		if (!mediabunny) {
			mediabunny = import(MEDIABUNNY_URL).catch(function (e) {
				mediabunny = null; // let a later try load it again
				throw e;
			});
		}
		return mediabunny;
	}

	// Video length from the file's details alone (no frames needed). NaN if the browser can't tell.
	async function probeDuration(file) {
		const url = URL.createObjectURL(file);
		const video = document.createElement('video');
		video.muted = true;
		video.playsInline = true;
		video.setAttribute('playsinline', '');
		video.preload = 'metadata';
		video.className = 'composerProbeVideo';
		document.body.appendChild(video);
		video.src = url;
		try {
			await waitFor(video, 'loadedmetadata', 8000);
			return video.duration;
		} catch (e) {
			return NaN;
		} finally {
			video.removeAttribute('src');
			video.load();
			video.remove();
			URL.revokeObjectURL(url);
		}
	}

	function shrinkError(text) {
		const e = new Error(text);
		e.shrink = true;
		return e;
	}

	// Re-saves a video as a 1080p H.264 MP4 that fits VIDEO_MAX_MB.
	// job: { onProgress(0..1), cancel (set here), canceled (set by the caller) }
	// Resolves with a new File, or rejects (err.canceled when job.cancel() was used).
	async function shrinkVideo(file, job) {
		let mb;
		try {
			mb = await loadMediabunny();
		} catch (e) {
			throw shrinkError('couldn\'t be shrunk: the video tools didn\'t load. Check your connection and try again.');
		}
		if (job.canceled) throw Object.assign(new Error('canceled'), { canceled: true });

		let wakeLock = null; // keeps a phone screen on (it would pause the work)
		try { wakeLock = navigator.wakeLock ? await navigator.wakeLock.request('screen') : null; } catch (e) {}

		const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(file) });
		try {
			const track = await input.getPrimaryVideoTrack();
			if (!track) throw new Error(UNPLAYABLE);
			const seconds = await input.computeDuration();
			if (seconds > VIDEO_MAX_SECONDS + 0.5) {
				throw new Error('is ' + Math.round(seconds) + ' seconds long. Videos can be up to ' + VIDEO_MAX_SECONDS + ' seconds.');
			}

			// Size: shorter side at most SHRINK_SHORT_SIDE, even numbers (H.264 needs them)
			const w = track.displayWidth, h = track.displayHeight; // already turned upright
			const scale = Math.min(1, SHRINK_SHORT_SIDE / Math.min(w, h));
			function even(n) { return Math.max(2, Math.round(n / 2) * 2); }
			const width = even(w * scale), height = even(h * scale);

			// Bitrate: whatever fits the limit for this length (85% of it, for headroom), capped
			const fits = VIDEO_MAX_MB * 1024 * 1024 * 8 * 0.85 / Math.max(1, seconds) - SHRINK_AUDIO_ROOM;
			const bitrate = Math.max(SHRINK_MIN_BITRATE, Math.min(SHRINK_MAX_BITRATE, fits));

			// H.264 plays everywhere; if this browser can't make it, let Mediabunny pick what it can
			const avc = await mb.canEncodeVideo('avc', { width: width, height: height, bitrate: bitrate }).catch(function () { return false; });

			const output = new mb.Output({
				format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), // plays before it's fully downloaded
				target: new mb.BufferTarget()
			});
			const conversion = await mb.Conversion.init({
				input: input,
				output: output,
				video: { width: width, height: height, fit: 'contain', bitrate: bitrate, codec: avc ? 'avc' : undefined, forceTranscode: true },
				// no audio options: the sound is copied as-is when it can be, re-encoded only if it must
				tags: {} // no metadata: iPhones record where a video was filmed
			});
			if (!conversion.isValid) throw shrinkError('couldn\'t be shrunk in this browser. Try a shorter clip, or record at 1080p.');

			// Never post it silently: if the sound track couldn't come along, stop
			const hadAudio = (await input.getAudioTracks()).length > 0;
			const keptAudio = (conversion.utilizedTracks || []).some(function (t) { return t.type === 'audio'; });
			if (hadAudio && !keptAudio) throw shrinkError('couldn\'t be shrunk with its sound in this browser. Try a shorter clip, or record at 1080p.');

			if (job.canceled) throw Object.assign(new Error('canceled'), { canceled: true });
			job.cancel = function () { job.canceled = true; conversion.cancel(); };
			conversion.onProgress = function (p) { if (job.onProgress) job.onProgress(p); };
			try {
				await conversion.execute();
			} catch (e) {
				if (job.canceled) throw Object.assign(new Error('canceled'), { canceled: true });
				throw e;
			}

			const out = new File([output.target.buffer], file.name.replace(/\.[^.]+$/, '') + '.mp4', { type: 'video/mp4' });
			if (out.size > VIDEO_MAX_MB * 1024 * 1024) {
				throw shrinkError('is still ' + formatSize(out.size) + ' after shrinking. Try a shorter clip.');
			}
			return out;
		} catch (e) {
			if (e.canceled || e.shrink || e.message === UNPLAYABLE || /^is \d+ seconds/.test(e.message)) throw e;
			console.warn('[composer] shrink failed', e);
			throw shrinkError('couldn\'t be shrunk in this browser. Try a shorter clip, or record at 1080p.');
		} finally {
			job.cancel = null;
			if (input.dispose) input.dispose();
			if (wakeLock) wakeLock.release().catch(function () {});
		}
	}

	// ------------------------------------------------------------------
	// Converting videos other browsers can't play
	// iPhones record HEVC (and HDR) .mov files: they play on phones but not in
	// desktop Chrome/Firefox. When Post is pressed, every video is checked and:
	//   - H.264 (.mp4 or .mov) → repackaged as a clean MP4: fast, nothing re-encoded,
	//     and its metadata (like where it was filmed) is left out. Firefox won't take .mov.
	//   - anything else → re-encoded here as a 1080p H.264 MP4
	//   - this browser can't convert it → uploads as it is, marked `convert: true`
	//     so it's converted before the post is approved
	// ------------------------------------------------------------------

	// Track details, from the newer async methods when the loaded Mediabunny has them
	function trackDetail(track, method, getter) {
		return typeof track[method] === 'function' ? track[method]() : Promise.resolve(track[getter]);
	}

	function evenPx(n) { return Math.max(2, Math.round(n / 2) * 2); } // H.264 needs even sizes

	// What's inside a video, read from the file itself (nothing is played or decoded).
	// Resolves null when the video tools didn't load or the file couldn't be read.
	async function inspectVideo(file) {
		let mb;
		try { mb = await loadMediabunny(); } catch (e) { return null; }
		const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(file) });
		try {
			const track = await input.getPrimaryVideoTrack();
			if (!track) return null;
			const codec = await trackDetail(track, 'getCodec', 'codec');
			const params = (await track.getCodecParameterString().catch(function () { return null; })) || '';
			// avc1.64001f → profile "64" (High). 10-bit and 4:2:2/4:4:4 profiles aren't in the safe list.
			const profile = codec === 'avc' ? (params.split('.')[1] || '').slice(0, 2).toLowerCase() : '';
			const hdr = typeof track.hasHighDynamicRange === 'function'
				? await track.hasHighDynamicRange().catch(function () { return false; })
				: false;
			return {
				seconds: await input.computeDuration(),
				width: await trackDetail(track, 'getDisplayWidth', 'displayWidth'),   // already turned upright
				height: await trackDetail(track, 'getDisplayHeight', 'displayHeight'),
				safe: codec === 'avc' && SAFE_AVC_PROFILES.indexOf(profile) !== -1 && !hdr
			};
		} catch (e) {
			console.warn('[composer] couldn\'t read video details', e);
			return null;
		} finally {
			if (input.dispose) input.dispose();
		}
	}

	// Re-saves a video as an MP4 every browser plays. A safe H.264 video is only repackaged;
	// anything else is re-encoded as H.264, shorter side at most SHRINK_SHORT_SIDE.
	// job: { onProgress(0..1), cancel (set here), canceled (set by the caller) }
	// Resolves with a new File, or rejects (err.canceled when job.cancel() was used).
	async function convertVideo(file, info, job) {
		const mb = await loadMediabunny();
		if (job.canceled) throw Object.assign(new Error('canceled'), { canceled: true });

		let wakeLock = null; // keeps a phone screen on (it would pause the work)
		try { wakeLock = navigator.wakeLock ? await navigator.wakeLock.request('screen') : null; } catch (e) {}

		const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(file) });
		try {
			let video; // left out = the picture is copied as it is
			if (!info.safe) {
				const scale = Math.min(1, SHRINK_SHORT_SIDE / Math.min(info.width, info.height));
				const width = evenPx(info.width * scale), height = evenPx(info.height * scale);
				// ~2.5 bits per pixel: 1080p → the 5 Mbps cap (60 s ≈ 38 MB), 720p → ~2.3 Mbps
				const bitrate = Math.max(SHRINK_MIN_BITRATE, Math.min(SHRINK_MAX_BITRATE, width * height * 2.5));
				// Only H.264 fixes the problem; without an H.264 encoder, leave it for review
				const avc = await mb.canEncodeVideo('avc', { width: width, height: height, bitrate: bitrate }).catch(function () { return false; });
				if (!avc) throw new Error('no H.264 encoder');
				video = { width: width, height: height, fit: 'contain', bitrate: bitrate, codec: 'avc', forceTranscode: true };
			}

			const output = new mb.Output({
				format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), // plays before it's fully downloaded
				target: new mb.BufferTarget()
			});
			const conversion = await mb.Conversion.init({
				input: input,
				output: output,
				video: video,
				audio: { codec: 'aac' }, // iPhone sound is already AAC, so it's copied, not re-encoded
				tags: {}                 // no metadata: iPhones record where a video was filmed
			});
			if (!conversion.isValid) throw new Error('conversion not possible here');

			// Never post it silently: if the sound track couldn't come along, stop
			const hadAudio = (await input.getAudioTracks()).length > 0;
			const keptAudio = (conversion.utilizedTracks || []).some(function (t) { return t.type === 'audio'; });
			if (hadAudio && !keptAudio) throw new Error('sound couldn\'t be kept');

			if (job.canceled) throw Object.assign(new Error('canceled'), { canceled: true });
			job.cancel = function () { job.canceled = true; conversion.cancel(); };
			conversion.onProgress = function (p) { if (job.onProgress) job.onProgress(p); };
			try {
				await conversion.execute();
			} catch (e) {
				if (job.canceled) throw Object.assign(new Error('canceled'), { canceled: true });
				throw e;
			}
			return new File([output.target.buffer], file.name.replace(/\.[^.]+$/, '') + '.mp4', { type: 'video/mp4' });
		} finally {
			job.cancel = null;
			if (input.dispose) input.dispose();
			if (wakeLock) wakeLock.release().catch(function () {});
		}
	}

	// Every video under VIDEO_MAX_MB comes through here when it's added, and only the quick
	// checks happen: the list never waits on a video. A real poster (and the length check)
	// comes in the background (fillPreview in the form). Reading what's inside and converting
	// happen when Post is pressed (convertPending in the form).
	async function prepareAnyVideo(file) {
		if (!VIDEO_TYPES[file.type]) throw new Error('isn\'t a video type we take. Use MP4, WebM or MOV.');
		loadMediabunny().catch(function () {}); // start downloading the video tools now, so they're ready by Post
		return { type: 'video', blob: file, thumb: await blankPoster(THUMB_MAX, THUMB_MAX), blankThumb: true, needsCheck: true };
	}

	// ------------------------------------------------------------------
	// Resumable uploads for big files (TUS, Supabase's /upload/resumable)
	// Sends 6 MB pieces; if the connection drops, it asks Supabase how much
	// arrived and carries on from there instead of starting over.
	// Same protocol as tus-js-client, without the extra download.
	// ------------------------------------------------------------------

	const TUS_CHUNK = 6 * 1024 * 1024;                  // Supabase requires exactly 6 MB pieces
	const TUS_RETRY_MS = [0, 1000, 3000, 5000, 10000, 20000]; // waits between retries after a dropped connection

	// Videos (and anything else over one piece) go resumable on the real site
	function useResumable(blob) {
		if (!core.STORAGE_URL) return false;                                   // older crwd-core.js
		if (window.CrwdMock && !window.CrwdMock.resumableUploads) return false; // mock data: plain upload
		return blob.size > TUS_CHUNK;
	}

	function base64(text) {
		return btoa(unescape(encodeURIComponent(text)));
	}

	function sleep(ms) {
		return new Promise(function (resolve) { setTimeout(resolve, ms); });
	}

	// One request. XHR (not fetch) because it reports upload progress.
	function tusRequest(method, url, headers, body, onSent) {
		return new Promise(function (resolve, reject) {
			const xhr = new XMLHttpRequest();
			xhr.open(method, url);
			Object.keys(headers).forEach(function (k) { xhr.setRequestHeader(k, headers[k]); });
			if (onSent && xhr.upload) xhr.upload.onprogress = function (e) { onSent(e.loaded); };
			xhr.onload = function () { resolve(xhr); };
			xhr.onerror = xhr.ontimeout = function () {
				reject(Object.assign(new Error('A file couldn\'t upload. Check your connection and try again.'), { retry: true }));
			};
			xhr.send(body || null);
		});
	}

	// Turns a reply into an error when it isn't the expected status
	function tusCheck(xhr, expected) {
		if (xhr.status === expected) return;
		let message = 'A file couldn\'t upload. Check your connection and try again.';
		if (xhr.status === 413) message = 'A video is over the ' + VIDEO_MAX_MB + ' MB limit.';
		else if (xhr.status === 401 || xhr.status === 403) message = 'Your sign-in ran out. Sign in again, then post.';
		const err = new Error(message);
		err.retry = xhr.status === 0 || xhr.status === 409 || xhr.status === 423 || xhr.status >= 500;
		err.status = xhr.status;
		throw err;
	}

	// Uploads blob to bucket/path. onProgress(0..1) as bytes go out.
	async function uploadResumable(bucket, path, blob, onProgress) {
		const { data } = await core.sb.auth.getSession();
		const token = data && data.session && data.session.access_token;
		if (!token) throw new Error('Your sign-in ran out. Sign in again, then post.');
		const endpoint = core.STORAGE_URL + '/storage/v1/upload/resumable';
		const base = { 'Tus-Resumable': '1.0.0', authorization: 'Bearer ' + token, apikey: core.SUPABASE_KEY };
		const meta = { bucketName: bucket, objectName: path, contentType: blob.type, cacheControl: '3600' };

		let tries = 0;
		async function retrying(step) {
			for (;;) {
				try {
					return await step();
				} catch (e) {
					if (!e.retry || tries >= TUS_RETRY_MS.length) throw e;
					await sleep(TUS_RETRY_MS[tries++]);
				}
			}
		}

		// 1. Start the upload: Supabase answers with its address
		const created = await retrying(async function () {
			const xhr = await tusRequest('POST', endpoint, Object.assign({
				'Upload-Length': String(blob.size),
				'Upload-Metadata': Object.keys(meta).map(function (k) { return k + ' ' + base64(meta[k]); }).join(',')
			}, base));
			tusCheck(xhr, 201);
			return xhr;
		});
		const location = created.getResponseHeader('Location');
		if (!location) throw new Error('A file couldn\'t upload. Check your connection and try again.');
		const url = new URL(location, endpoint).href;

		// 2. Send it in pieces. After a failure, ask how much arrived (HEAD) before sending more.
		let offset = 0;
		let resync = false;
		while (offset < blob.size) {
			offset = await retrying(async function () {
				if (resync) {
					const head = await tusRequest('HEAD', url, base);
					tusCheck(head, 200);
					offset = Number(head.getResponseHeader('Upload-Offset')) || 0;
					resync = false;
					if (offset >= blob.size) return offset;
				}
				const start = offset;
				const piece = blob.slice(start, Math.min(start + TUS_CHUNK, blob.size));
				try {
					const xhr = await tusRequest('PATCH', url, Object.assign({
						'Upload-Offset': String(start),
						'Content-Type': 'application/offset+octet-stream'
					}, base), piece, function (sent) {
						if (onProgress) onProgress(Math.min(1, (start + sent) / blob.size));
					});
					tusCheck(xhr, 204);
					tries = 0; // a piece got through: a later hiccup gets the full set of retries again
					const next = Number(xhr.getResponseHeader('Upload-Offset'));
					return next > start ? next : start + piece.size;
				} catch (e) {
					if (e.retry) resync = true;
					throw e;
				}
			});
			if (onProgress) onProgress(offset / blob.size);
		}
	}

	function prepare(file) {
		if (/^video\//.test(file.type)) return prepareAnyVideo(file);
		if (/^image\//.test(file.type) || !file.type) return preparePhoto(file);
		return Promise.reject(new Error('isn\'t a photo or video.'));
	}

	function extFor(blob) {
		if (VIDEO_TYPES[blob.type]) return VIDEO_TYPES[blob.type];
		return blob.type === 'image/webp' ? 'webp' : 'jpg';
	}

	// ------------------------------------------------------------------
	// Acts field: search the Acts page's list or add a name that isn't on it; each one becomes a
	// pill (with a ✕) under the hint. Shared with the Add Shows modal (profile.js).
	//   opts: { actsList: BoardMedia.fetchActsList()'s, label: 'Acts', onChange() }
	//   → { wrap, tags: [{ id: acts.json key or null, name }], commit(), clear(), focus() }
	// ------------------------------------------------------------------

	function actPicker(opts) {
		const acts = (opts.actsList || []).map(function (a) {
			const aliases = (Array.isArray(a.aliases) ? a.aliases : []).map(function (x) { return String(x).toLowerCase(); });
			return { id: a.slug, name: a.name || a.slug, aliases: aliases, search: [a.name || a.slug].concat(aliases).join(' ').toLowerCase() };
		}).sort(function (a, b) { return a.name.localeCompare(b.name); });
		const actTags = [];      // { id, name } — id is null for acts not on the Acts page
		const wrap = el('div', 'crwdField composerActs');
		const label = el('label', 'crwdLabel', opts.label || 'Acts');
		label.htmlFor = 'composerActInput';
		const chips = el('ul', 'composerActChips');
		chips.setAttribute('aria-label', 'Tagged acts');
		const box = el('div', 'composerCombo');
		const input = document.createElement('input');
		input.type = 'text';
		input.id = 'composerActInput';
		input.autocomplete = 'off';
		input.placeholder = 'Search or add an act';
		input.setAttribute('role', 'combobox');
		input.setAttribute('aria-autocomplete', 'list');
		input.setAttribute('aria-expanded', 'false');
		input.setAttribute('aria-controls', 'composerActOptions');
		const list = el('ul', 'composerComboList');
		list.id = 'composerActOptions';
		list.setAttribute('role', 'listbox');
		list.hidden = true;
		box.append(input, list);
		const hint = el('span', 'crwdHint', 'Up to ' + LIMITS.acts + '. Choose from the Acts list, or add an Act name.');
		wrap.append(label, box, hint, chips);

		let matches = [];        // [{ act }] from the Acts page, or [{ name }] to add as typed
		let active = -1;

		function tagKey(t) { return t.id || 'name:' + t.name.toLowerCase(); }

		function renderChips() {
			chips.replaceChildren();
			actTags.forEach(function (t) {
				const li = el('li', 'composerActChip');
				li.appendChild(el('span', null, t.name));
				const x = button('composerChipRemove', null, 'Remove ' + t.name);
				x.appendChild(el('span', 'composerRemove'));
				x.addEventListener('click', function () {
					actTags.splice(actTags.indexOf(t), 1);
					renderChips();
					input.focus();
				});
				li.appendChild(x);
				chips.appendChild(li);
			});
			chips.hidden = actTags.length === 0;
			const full = actTags.length >= LIMITS.acts;
			input.disabled = full;
			input.placeholder = full ? 'That\'s the most acts you can add' : 'Search or add an act';
			if (opts.onChange) opts.onChange();
		}

		function close() {
			list.hidden = true;
			input.setAttribute('aria-expanded', 'false');
			input.removeAttribute('aria-activedescendant');
			active = -1;
		}

		function highlight(i) {
			active = i;
			list.querySelectorAll('[role=option]').forEach(function (o, j) {
				o.classList.toggle('isActive', j === i);
				o.setAttribute('aria-selected', j === i ? 'true' : 'false');
			});
			if (i >= 0) {
				const o = list.querySelectorAll('[role=option]')[i];
				input.setAttribute('aria-activedescendant', o.id);
				o.scrollIntoView({ block: 'nearest' });
			} else {
				input.removeAttribute('aria-activedescendant');
			}
		}

		// The act on the Acts page this exact name (or alias) belongs to, if any
		function knownAct(name) {
			const q = name.trim().toLowerCase();
			return acts.find(function (a) { return a.name.toLowerCase() === q || a.aliases.indexOf(q) !== -1; }) || null;
		}

		function search() {
			const typed = input.value.trim().replace(/\s+/g, ' ');
			const q = typed.toLowerCase();
			if (!q) { close(); return; }
			const taken = actTags.map(tagKey);
			const starts = [], contains = [];
			acts.forEach(function (a) {
				if (taken.indexOf(a.id) !== -1) return;
				if (a.name.toLowerCase().indexOf(q) === 0) starts.push(a);
				else if (a.search.indexOf(q) !== -1) contains.push(a);
			});
			matches = starts.concat(contains).slice(0, 8).map(function (a) { return { act: a }; });
			// Not on the Acts page (or not spelled the same): offer to add it as typed
			if (!knownAct(typed) && taken.indexOf('name:' + q) === -1) matches.push({ name: typed.slice(0, LIMITS.actName) });

			list.replaceChildren();
			matches.forEach(function (m, i) {
				const o = el('li', 'composerComboOption' + (m.act ? '' : ' isNew'));
				if (m.act) o.textContent = m.act.name;
				else o.append('Add ', el('strong', null, '"' + m.name + '"'));
				o.id = 'composerActOption' + i;
				o.setAttribute('role', 'option');
				o.setAttribute('aria-selected', 'false');
				// mousedown, not click: keeps focus in the input
				o.addEventListener('mousedown', function (e) { e.preventDefault(); pick(m); });
				list.appendChild(o);
			});
			if (!matches.length) list.appendChild(el('li', 'composerComboEmpty', 'Already tagged'));
			list.hidden = false;
			input.setAttribute('aria-expanded', 'true');
			highlight(matches.length ? 0 : -1);
		}

		function pick(m) {
			if (actTags.length < LIMITS.acts) {
				const tag = m.act ? { id: m.act.id, name: m.act.name } : { id: null, name: m.name };
				if (actTags.map(tagKey).indexOf(tagKey(tag)) === -1) actTags.push(tag);
			}
			input.value = '';
			close();
			renderChips();
			if (!input.disabled) input.focus();
		}

		// Text left in the box when the form is submitted still counts as a tag
		function commit() {
			const typed = input.value.trim().replace(/\s+/g, ' ');
			if (!typed) return;
			const act = knownAct(typed);
			pick(act ? { act: act } : { name: typed.slice(0, LIMITS.actName) });
		}

		input.addEventListener('input', search);
		input.addEventListener('blur', function () { setTimeout(close, 100); });
		input.addEventListener('keydown', function (e) {
			if (e.key === 'Enter') {
				e.preventDefault(); // never submits the form from here
				if (!list.hidden && matches[active]) pick(matches[active]);
				else commit();
				return;
			}
			if (list.hidden) {
				if (e.key === 'ArrowDown' && input.value.trim()) { search(); e.preventDefault(); }
				return;
			}
			if (e.key === 'ArrowDown') { e.preventDefault(); if (matches.length) highlight((active + 1) % matches.length); }
			else if (e.key === 'ArrowUp') { e.preventDefault(); if (matches.length) highlight((active - 1 + matches.length) % matches.length); }
			else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } // close the list, not the whole form
		});

		renderChips();
		return {
			wrap: wrap,
			tags: actTags,
			commit: commit,
			clear: function () { actTags.length = 0; input.value = ''; close(); renderChips(); },
			focus: function () { input.focus(); }
		};
	}

	// ------------------------------------------------------------------
	// Venue field: one venue, picked from the site's list or typed in. Opening it shows every venue and
	// typing narrows them; whatever's left in the box counts, whether or not it's on the list.
	// Shared with the Add Shows modal (profile.js).
	//   opts: { venueLookup: BoardMedia.fetchVenueLookup()'s }
	//   → { wrap, input, value(), clear() }   value(): null, or { id: venues.json id or null, name }
	// ------------------------------------------------------------------

	function venuePicker(opts) {
		const lookup = opts.venueLookup || {};
		const noThe = function (n) { return String(n).trim().replace(/\s+/g, ' ').replace(/^the\s+/i, ''); };
		const venues = Object.keys(lookup).map(function (id) { return { id: id, name: lookup[id].name || id }; })
			.sort(function (a, b) { return noThe(a.name).localeCompare(noThe(b.name)); });

		const wrap = el('div', 'crwdField composerVenue');
		const label = el('label', 'crwdLabel', 'Venue');
		label.htmlFor = 'composerVenueInput';
		const box = el('div', 'composerCombo');
		const input = document.createElement('input');
		input.type = 'text';
		input.id = 'composerVenueInput';
		input.name = 'venue';
		input.autocomplete = 'off';
		input.maxLength = LIMITS.venueName;
		input.placeholder = 'Search or add a venue';
		input.setAttribute('role', 'combobox');
		input.setAttribute('aria-autocomplete', 'list');
		input.setAttribute('aria-expanded', 'false');
		input.setAttribute('aria-controls', 'composerVenueOptions');
		const list = el('ul', 'composerComboList');
		list.id = 'composerVenueOptions';
		list.setAttribute('role', 'listbox');
		list.setAttribute('aria-label', 'Venues');
		list.hidden = true;
		box.append(input, list);
		wrap.append(label, box);

		let matches = []; // names to put in the box
		let active = -1;

		// The listed venue this exact name belongs to, if any ("Grog Shop" = "The Grog Shop")
		function known(name) {
			const q = noThe(name).toLowerCase();
			return venues.find(function (v) { return noThe(v.name).toLowerCase() === q; }) || null;
		}

		function typedText() { return input.value.trim().replace(/\s+/g, ' '); }

		function value() {
			const typed = typedText();
			if (!typed) return null;
			const v = known(typed);
			return v ? { id: v.id, name: v.name } : { id: null, name: typed };
		}

		function close() {
			list.hidden = true;
			input.setAttribute('aria-expanded', 'false');
			input.removeAttribute('aria-activedescendant');
			active = -1;
		}

		function highlight(i) {
			active = i;
			Array.from(list.children).forEach(function (o, j) {
				o.classList.toggle('isActive', j === i);
				o.setAttribute('aria-selected', j === i ? 'true' : 'false');
			});
			if (i < 0) { input.removeAttribute('aria-activedescendant'); return; }
			input.setAttribute('aria-activedescendant', list.children[i].id);
			list.children[i].scrollIntoView({ block: 'nearest' });
		}

		// narrow: only the venues matching what's typed, plus "Add …" when it isn't one of them
		function open(narrow) {
			const typed = narrow ? typedText() : '';
			const q = typed.toLowerCase();
			const starts = [], contains = [];
			venues.forEach(function (v) {
				const name = v.name.toLowerCase();
				if (!q || name.indexOf(q) === 0 || noThe(name).indexOf(q) === 0) starts.push(v.name);
				else if (name.indexOf(q) !== -1) contains.push(v.name);
			});
			matches = starts.concat(contains);
			const custom = q && !known(typed);
			if (custom) matches.push(typed);

			list.replaceChildren();
			matches.forEach(function (name, i) {
				const isNew = custom && i === matches.length - 1;
				const o = el('li', 'composerComboOption' + (isNew ? ' isNew' : ''));
				if (isNew) o.append('Add ', el('strong', null, '"' + name + '"'));
				else o.textContent = name;
				o.id = 'composerVenueOption' + i;
				o.setAttribute('role', 'option');
				o.setAttribute('aria-selected', 'false');
				o.addEventListener('click', function () { pick(name); });
				list.appendChild(o);
			});
			list.hidden = !matches.length;
			input.setAttribute('aria-expanded', matches.length ? 'true' : 'false');
			list.scrollTop = 0;
			highlight(q && matches.length ? 0 : -1);
			if (matches.length) list.scrollIntoView({ block: 'nearest' }); // it can open past the bottom of the modal
		}

		function pick(name) {
			input.value = name;
			close();
		}

		list.addEventListener('mousedown', function (e) { e.preventDefault(); }); // keeps focus in the input
		input.addEventListener('focus', function () { open(false); });
		input.addEventListener('click', function () { if (list.hidden) open(false); });
		input.addEventListener('input', function () { open(true); });
		input.addEventListener('blur', function () { setTimeout(function () { if (document.activeElement !== input) close(); }, 150); });
		input.addEventListener('keydown', function (e) {
			if (e.key === 'Enter') {
				e.preventDefault(); // never submits the form from here
				if (list.hidden) return;
				if (active > -1) { pick(matches[active]); e.stopImmediatePropagation(); } // just picks (Add Shows also listens for Enter)
				else close();
			} else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				e.preventDefault();
				if (list.hidden) open(false);
				if (!matches.length) return;
				const step = e.key === 'ArrowDown' ? 1 : -1;
				highlight(active < 0 && step < 0 ? matches.length - 1 : (active + step + matches.length) % matches.length);
			} else if (e.key === 'Escape' && !list.hidden) {
				e.preventDefault();
				e.stopPropagation(); // close the list, not the whole form
				close();
			}
		});

		return { wrap: wrap, input: input, value: value, clear: function () { input.value = ''; close(); } };
	}

	// ------------------------------------------------------------------
	// The form
	// ------------------------------------------------------------------

	let open_ = false;

	async function open(opts) {
		opts = opts || {};
		if (!core || !core.enabled || !ui) return;
		if (!ui.requireSignIn()) return;

		// Acts + venues for the Tags section (board.js keeps these cached per page load)
		const BM = window.BoardMedia;
		const [actsList, venueLookup] = BM
			? await Promise.all([BM.fetchActsList(), BM.fetchVenueLookup()])
			: [[], {}];
		open_ = true;
		const media = [];        // { id, file, status: 'working'|'ready', prepared, previewUrl, caption }
		let busy = false;
		let posted = false;
		let nextId = 1;
		let confirmBox = null;
		let guard = null;        // set once the form is built; decides whether Escape / ✕ may close it

		ui.openDialog(function (body, kit) {
			// Start on the title, not in the Title field, so phones don't pop the keyboard up on open
			const heading = kit.title('Create New <em>Post</em>');
			heading.tabIndex = -1;
			heading.setAttribute('data-autofocus', '');
			body.appendChild(heading);
			const form = el('form', 'crwdForm composerForm');
			form.noValidate = true;

			// --- Post to: Board / Profile Only
			const dest = el('fieldset', 'composerDestination');
			dest.appendChild(el('legend', 'crwdLabel', 'Post to'));
			const destGroup = el('div', 'composerSegmented');
			const destHint = el('span', 'crwdHint');
			[['board', 'Board'], ['profile', 'Profile Only']].forEach(function (pair) {
				const label = el('label', 'composerSegment');
				const radio = document.createElement('input');
				radio.type = 'radio';
				radio.name = 'destination';
				radio.value = pair[0];
				radio.checked = (opts.destination === 'board' ? 'board' : 'profile') === pair[0];
				label.append(radio, el('span', null, pair[1]));
				destGroup.appendChild(label);
			});
			function destination() { return destGroup.querySelector('input[name=destination]:checked').value; }
			function updateDestHint() {
				destHint.textContent = destination() === 'board'
					? 'Displays on the Board and your profile once approved.'
					: 'Displays only on your profile once approved.';
			}
			destGroup.addEventListener('change', updateDestHint);
			updateDestHint();
			dest.append(destGroup, destHint);

			// --- Title
			const title = kit.field({ label: 'Title', name: 'title', maxLength: LIMITS.title,
				placeholder: 'What\'s the post about?' });
			title.input.required = true;
			markRequired(title.wrap);
			addCounter(title.wrap, title.input, LIMITS.title);

			// --- Opening
			const opener = optionalText(kit, { label: 'Opening', name: 'opener', hint: 'Displays above your shots.' });

			// --- Shots (photos + videos)
			const mediaWrap = el('div', 'crwdField composerMedia');
			const mediaLabel = el('span', 'crwdLabel', 'Shots');
			mediaLabel.id = 'composerMediaLabel';
			const mediaList = el('ol', 'composerMediaList');
			mediaList.setAttribute('aria-labelledby', 'composerMediaLabel');
			const addLabel = el('label', 'crwdSmallButton composerAddMedia');
			const addText = el('span', null, 'Add Shots');
			const fileInput = document.createElement('input');
			fileInput.type = 'file';
			fileInput.multiple = true;
			fileInput.accept = 'image/*,video/mp4,video/webm,video/quicktime';
			addLabel.append(addText, fileInput);
			const mediaHint = el('span', 'crwdHint', 'Up to ' + MAX_MEDIA + ' photos or videos. Videos can be up to '
				+ VIDEO_MAX_SECONDS + ' seconds and ' + VIDEO_MAX_MB + ' MB' + (canShrink() ? ' (bigger ones can be shrunk).' : '.'));
			const dragHelp = el('span', 'composerSrOnly', 'Drag to reorder, or use the up and down arrow keys.');
			dragHelp.id = 'composerDragHelp';
			const dragStatus = el('span', 'composerSrOnly');
			dragStatus.setAttribute('role', 'status');
			const mediaNote = el('p', 'composerMediaNote');
			mediaNote.setAttribute('role', 'status');
			mediaNote.hidden = true;
			// Limits hint, then the Add button + its note, all above the shots, so the list grows downward from them
			mediaWrap.append(mediaLabel, mediaHint, addLabel, mediaNote, mediaList, dragHelp, dragStatus);

			// --- Cover shot: its own section once there's at least one shot.
			// Shown at the top of the post and on its thumbnail; the checkbox decides whether
			// it also appears again among the other shots (hero.repeat).
			let coverId = null;      // media id (stays put when items are reordered)
			const coverWrap = el('div', 'crwdField composerCover');
			const coverLabel = el('label', 'crwdLabel', 'Cover Shot');
			coverLabel.htmlFor = 'composerCoverSelect';
			const coverHint = el('span', 'crwdHint', 'Choose a "Cover" shot to display at the top of your post and on its thumbnail.');
			const coverSelect = document.createElement('select');
			coverSelect.id = 'composerCoverSelect';
			coverSelect.className = 'composerSelect';
			const repeatLabel = el('label', 'composerCoverPick composerCoverRepeat');
			const repeat = document.createElement('input');
			repeat.type = 'checkbox';
			repeat.checked = false;
			repeatLabel.append(repeat, el('span', null, 'Repeat cover shot in post'));
			coverWrap.append(coverLabel, coverHint, coverSelect, repeatLabel);
			coverWrap.hidden = true;

			coverSelect.addEventListener('change', function () {
				coverId = coverSelect.value ? Number(coverSelect.value) : null;
				repeat.disabled = busy || coverId == null;
				keepFocus(function () { renderMedia(); }); // moves the "Cover" badge
			});

			// The dropdown follows the shots: "No Cover Shot", then "Shot 1 · Photo", … in their order
			function renderCoverOptions() {
				coverWrap.hidden = media.length === 0;
				if (!media.some(function (m) { return m.id === coverId; })) coverId = null;
				coverSelect.replaceChildren(new Option('No Cover Shot', ''));
				media.forEach(function (m, i) {
					coverSelect.appendChild(new Option('Shot ' + (i + 1) + ' · ' + (isVideo(m) ? 'Video' : 'Photo'), String(m.id)));
				});
				coverSelect.value = coverId == null ? '' : String(coverId);
				coverSelect.disabled = busy;
				repeat.disabled = busy || coverId == null;
			}

			// --- Closing
			const closer = optionalText(kit, { label: 'Closing', name: 'closer', hint: 'Displays below your shots.' });

			// --- Tags: acts, show date, venue
			const tagsHead = el('h3', 'crwdSection', 'Tags');
			const tagsHint = el('p', 'crwdHint composerTagsHint', 'Tag any details for what this post is about.');
			const actsField = actPicker({ actsList: actsList });
			const actTags = actsField.tags; // live list: { id, name }, id is null for acts not on the Acts page
			const venueField = venuePicker({ venueLookup: venueLookup });
			// opts.venueId: start with this venue tagged (venue pages)
			const startVenue = (opts.venueId && venueLookup[opts.venueId] && venueLookup[opts.venueId].name) || '';
			venueField.input.value = startVenue;
			const date = kit.field({ label: 'Show date', name: 'show_date', type: 'date' });
			date.input.classList.add('composerDate');
			const tagRow = el('div', 'crwdFieldRow composerTagRow');
			tagRow.append(date.wrap, venueField.wrap);

			const note = el('p', 'crwdHint composerReviewNote', 'All posts are reviewed before going live.');
			const err = kit.errorBox();
			const submit = kit.submitButton('Create Post');
			form.append(note, dest, title.wrap, opener.wrap, mediaWrap, coverWrap, closer.wrap, tagsHead, tagsHint, actsField.wrap, tagRow, err, submit);
			body.appendChild(form);

			// ---------- media list ----------

			function setMediaNote(text) {
				mediaNote.textContent = text || '';
				mediaNote.hidden = !text;
			}

			function renderMedia(focusId, focusAction) {
				if (sorting) { sorting.rerender = true; return; } // runs when the drag ends
				renderCoverOptions();
				mediaList.replaceChildren();
				media.forEach(function (m, i) {
					const li = el('li', 'composerMediaItem' + (m.status === 'working' ? ' isWorking' : '') + (m.id === coverId ? ' isCover' : ''));
					li.dataset.id = m.id;

					// No real still (the device couldn't make one): just a black box
					const blank = !!(m.prepared && m.prepared.blankThumb);
					const preview = el('div', 'composerMediaPreview' + (blank ? ' isBlank' : ''));
					if (m.previewUrl && !blank) {
						const img = el('img');
						img.src = m.previewUrl;
						img.alt = '';
						preview.appendChild(img);
					}
					if (m.status === 'working') preview.appendChild(el('span', 'composerMediaWorking', 'Preparing…'));
					if (m.status === 'shrinking') preview.appendChild(el('span', 'composerMediaWorking', 'Shrinking…'));
					if (m.status === 'converting') preview.appendChild(el('span', 'composerMediaWorking', 'Converting…'));
					if (m.status === 'checking') preview.appendChild(el('span', 'composerMediaWorking', 'Checking…'));
					if (m.status === 'ready' && m.previewing) preview.appendChild(el('span', 'composerMediaWorking', 'Loading preview…'));
					if (m.status === 'big') preview.appendChild(el('span', 'composerMediaWorking isStill', 'Too big'));
					if (isVideo(m) && m.status !== 'working') {
						// The whole tile picture opens the video player
						const play = button('composerMediaPlayButton', null, 'Play shot ' + (i + 1));
						play.dataset.action = 'play';
						play.appendChild(el('span', 'composerMediaPlay'));
						preview.appendChild(play);
					}
					if (m.id === coverId) {
						const badge = el('span', 'composerMediaCover', 'Cover');
						badge.setAttribute('aria-hidden', 'true'); // the Cover Shot dropdown already says so
						preview.appendChild(badge);
					}

					const main = el('div', 'composerMediaMain');
					const meta = el('div', 'composerMediaMeta');
					const kind = 'Shot';
					meta.appendChild(el('span', 'composerMediaKind', kind + ' ' + (i + 1)));
					if (m.prepared) {
						meta.appendChild(el('span', 'composerMediaSize', (m.prepared.type === 'video' ? 'Video · ' : 'Photo · ') + formatSize(m.prepared.blob.size)
							+ (m.shrunkFrom ? ' (shrunk from ' + formatSize(m.shrunkFrom) + ')' : '')));
					} else if (m.status === 'big' || m.status === 'shrinking' || m.status === 'converting') {
						meta.appendChild(el('span', 'composerMediaSize', 'Video · ' + formatSize(m.file.size)));
					}
					main.appendChild(meta);
					if (m.status === 'big' || m.status === 'shrinking') main.appendChild(shrinkBox(m, kind.toLowerCase() + ' ' + (i + 1)));
					if (m.status === 'converting') main.appendChild(convertBox(m, kind.toLowerCase() + ' ' + (i + 1)));

					const caption = document.createElement('textarea');
					caption.className = 'composerCaption';
					caption.rows = 2;
					caption.maxLength = LIMITS.caption;
					caption.placeholder = 'Caption';
					caption.setAttribute('aria-label', 'Caption for ' + kind.toLowerCase() + ' ' + (i + 1));
					caption.value = m.caption;
					caption.addEventListener('input', function () { m.caption = caption.value; });
					main.appendChild(caption);

					const tools = el('div', 'composerMediaTools');
					// Drag handle (mouse + touch); arrow keys move it too. Only shown when there's something to reorder.
					const handle = button('composerMediaTool composerDragHandle', null, 'Move ' + kind.toLowerCase() + ' ' + (i + 1));
					handle.appendChild(el('span', 'composerGrip'));
					handle.setAttribute('aria-describedby', 'composerDragHelp');
					handle.dataset.action = 'drag';
					handle.hidden = media.length < 2;
					handle.disabled = busy;
					const remove = button('composerMediaTool isDanger', null, 'Remove ' + kind.toLowerCase() + ' ' + (i + 1));
					remove.appendChild(el('span', 'composerRemove'));
					remove.dataset.action = 'remove';
					tools.append(handle, remove);

					li.append(preview, main, tools);
					mediaList.appendChild(li);
				});
				mediaList.hidden = media.length === 0;
				const full = media.length >= MAX_MEDIA;
				addLabel.classList.toggle('isDisabled', full || busy);
				fileInput.disabled = full || busy;
				addText.textContent = media.length ? 'Add More' : 'Add Shots';

				// Keep the keyboard where it was after a move/remove
				if (focusId != null) {
					const li = mediaList.querySelector('[data-id="' + focusId + '"]');
					const usable = ':not(:disabled):not([hidden])';
					let target = li && li.querySelector('[data-action="' + focusAction + '"]' + usable);
					if (!target && li) target = li.querySelector('[data-action]' + usable);
					if (!target) target = mediaList.querySelector('[data-action]' + usable) || fileInput;
					target.focus();
				}
			}

			mediaList.addEventListener('click', function (e) {
				const b = e.target.closest('[data-action]');
				if (!b || busy) return;
				const id = Number(b.closest('.composerMediaItem').dataset.id);
				const i = media.findIndex(function (m) { return m.id === id; });
				if (i === -1) return;
				const action = b.dataset.action;
				if (action === 'play') openPlayer(media[i]);
				else if (action === 'shrink' && media[i].status === 'big') { setMediaNote(''); startShrink(media[i]); }
				else if (action === 'cancel' && media[i].status === 'shrinking') {
					const m = media[i];
					if (m.job.cancel) m.job.cancel();
					else m.job.canceled = true; // still loading the tools; stops before it starts
				}
				else if (action === 'remove') {
					const gone = media.splice(i, 1)[0];
					gone.removed = true;
					if (gone.job && gone.job.cancel) gone.job.cancel();
					if (gone.previewUrl) URL.revokeObjectURL(gone.previewUrl);
					const neighbor = media[i] || media[i - 1];
					renderMedia(neighbor ? neighbor.id : null, 'remove');
					setMediaNote('');
				}
			});

			// ---------- reordering: drag the handle, or arrow keys on it ----------

			let sorting = null; // the drag in progress

			function announce(text) {
				dragStatus.textContent = '';
				setTimeout(function () { dragStatus.textContent = text; }, 50); // re-announce the same words too
			}

			function movedTo(id) {
				const i = media.findIndex(function (m) { return m.id === id; });
				announce('Shot moved to position ' + (i + 1) + ' of ' + media.length + '.');
			}

			mediaList.addEventListener('keydown', function (e) {
				const handle = e.target.closest('.composerDragHandle');
				if (!handle || busy || sorting || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
				e.preventDefault();
				const id = Number(handle.closest('.composerMediaItem').dataset.id);
				const i = media.findIndex(function (m) { return m.id === id; });
				const to = e.key === 'ArrowUp' ? i - 1 : i + 1;
				if (to < 0 || to >= media.length) return;
				media.splice(to, 0, media.splice(i, 1)[0]);
				renderMedia(id, 'drag');
				movedTo(id);
			});

			// The nearest box that scrolls (the modal), so dragging near its edge can scroll it
			function scrollBox(node) {
				for (let n = node.parentElement; n && n !== document.body; n = n.parentElement) {
					const y = getComputedStyle(n).overflowY;
					if ((y === 'auto' || y === 'scroll') && n.scrollHeight > n.clientHeight) return n;
				}
				return document.scrollingElement || document.documentElement;
			}

			mediaList.addEventListener('pointerdown', function (e) {
				const handle = e.target.closest('.composerDragHandle');
				if (!handle || busy || sorting || e.button > 0) return;
				e.preventDefault(); // no text selection / page scroll while dragging
				handle.focus({ preventScroll: true });
				const li = handle.closest('.composerMediaItem');
				const box = scrollBox(mediaList);
				sorting = { li: li, handle: handle, id: Number(li.dataset.id), pointerId: e.pointerId,
					startY: e.clientY, y: e.clientY, box: box, startScroll: box.scrollTop, frame: 0, rerender: false };
				try { handle.setPointerCapture(e.pointerId); } catch (ex) {}
				li.classList.add('isDragging');
				mediaList.classList.add('isSorting');
				sorting.frame = requestAnimationFrame(edgeScroll);
			});

			mediaList.addEventListener('pointermove', function (e) {
				if (!sorting || e.pointerId !== sorting.pointerId) return;
				sorting.y = e.clientY;
				follow();
			});
			mediaList.addEventListener('pointerup', function (e) { if (sorting && e.pointerId === sorting.pointerId) endDrag(true); });
			mediaList.addEventListener('pointercancel', function (e) { if (sorting && e.pointerId === sorting.pointerId) endDrag(false); });
			mediaList.addEventListener('lostpointercapture', function (e) { if (sorting && e.pointerId === sorting.pointerId) endDrag(true); });

			// Keeps the dragged tile under the pointer, and swaps it past any neighbor whose middle it crosses
			function follow() {
				const d = sorting, li = d.li;
				function offset() { return d.y - d.startY + (d.box.scrollTop - d.startScroll); }
				function middle(n) { return n.offsetTop + n.offsetHeight / 2; }
				for (let guard = 0; guard < MAX_MEDIA; guard++) {
					const mid = li.offsetTop + offset() + li.offsetHeight / 2;
					const next = li.nextElementSibling, prev = li.previousElementSibling;
					let other = null;
					if (next && mid > middle(next)) other = next;
					else if (prev && mid < middle(prev)) other = prev;
					if (!other) break;
					const before = li.offsetTop, otherBefore = other.offsetTop;
					// Always move the neighbor, never the dragged tile: moving it would drop the pointer capture
					if (other === next) mediaList.insertBefore(next, li); else mediaList.insertBefore(prev, li.nextSibling);
					d.startY += li.offsetTop - before; // the tile's slot moved; keep it under the pointer
					// slide the neighbor into its new spot instead of jumping
					other.style.transition = 'none';
					other.style.transform = 'translateY(' + (otherBefore - other.offsetTop) + 'px)';
					other.getBoundingClientRect();
					other.style.transition = '';
					other.style.transform = '';
				}
				li.style.transform = 'translateY(' + offset() + 'px)';
			}

			// Scrolls the modal while the pointer is held near its top or bottom edge
			function edgeScroll() {
				if (!sorting) return;
				const d = sorting;
				const page = d.box === document.scrollingElement || d.box === document.documentElement;
				const r = page ? { top: 0, bottom: window.innerHeight } : d.box.getBoundingClientRect();
				const zone = 56;
				let step = 0;
				if (d.y < r.top + zone) step = -Math.ceil((r.top + zone - d.y) / 4);
				else if (d.y > r.bottom - zone) step = Math.ceil((d.y - (r.bottom - zone)) / 4);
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
				mediaList.classList.remove('isSorting');
				const order = Array.from(mediaList.children).map(function (li) { return Number(li.dataset.id); });
				const before = media.map(function (m) { return m.id; }).join();
				// (a shot added during the drag isn't on screen yet: it goes last, as usual)
				function slot(m) { const i = order.indexOf(m.id); return i === -1 ? Infinity : i; }
				if (keep) media.sort(function (a, b) { return slot(a) - slot(b); });
				renderMedia(d.id, 'drag'); // fresh tiles in the saved order (a cancel puts them back)
				if (keep && media.map(function (m) { return m.id; }).join() !== before) movedTo(d.id);
			}

			// One at a time, so a phone isn't decoding ten big photos at once
			let queue = Promise.resolve();
			fileInput.addEventListener('change', function () {
				const files = Array.from(fileInput.files || []);
				fileInput.value = '';
				if (!files.length) return;
				const room = MAX_MEDIA - media.length;
				const taking = files.slice(0, room);
				const problems = [];
				if (files.length > room) problems.push('Only ' + MAX_MEDIA + ' shots per post — ' + (files.length - room) + ' left out.');

				taking.forEach(function (file) {
					const m = { id: nextId++, file: file, status: 'working', prepared: null, previewUrl: null, caption: '' };
					media.push(m);
					track(m, problems, isTooBig(file) ? function () { return checkBig(m); } : function () { return prepare(file); });
					m.ready.then(function () { if (m.prepared && m.prepared.needsCheck) fillPreview(m); });
				});
				renderMedia();
				setMediaNote(problems.join(' '));
			});

			// Runs one file's work in the queue. work() resolves with the prepared media,
			// or with nothing when the file is left waiting (a big video before "Shrink it").
			function track(m, problems, work) {
				m.ready = queue = queue.then(function () {
					if (m.removed) return;
					return work().then(function (prepared) {
						if (!prepared) return;
						m.prepared = prepared;
						m.status = 'ready';
						m.previewUrl = URL.createObjectURL(prepared.thumb);
					}).catch(function (ex) { // (also catches a slip in the lines above, so it can't stall the queue)
						if (m.removed) return;
						if (ex.canceled) { m.status = 'big'; return; } // back to the "Shrink it" offer
						const i = media.indexOf(m);
						if (i !== -1) media.splice(i, 1);
						problems.push('"' + m.file.name + '" ' + ex.message);
					}).then(function () {
						if (!open_) return;
						keepFocus(function () { renderMedia(); });
						setMediaNote(problems.join(' '));
					}).catch(function (e) {
						console.error('[composer] a shot couldn\'t be shown', e); // never leave the queue stuck
					});
				});
			}

			// A video over the size limit: too long → no; can't shrink here → the old message;
			// otherwise it waits in the list with a "Shrink it" button.
			async function checkBig(m) {
				const tooBig = 'is ' + formatSize(m.file.size) + '. Videos can be up to ' + VIDEO_MAX_MB + ' MB';
				if (!VIDEO_TYPES[m.file.type]) throw new Error('isn\'t a video type we take. Use MP4, WebM or MOV.');
				if (!canShrink()) throw new Error(tooBig + ', and this browser can\'t shrink it. Try a shorter clip, or record at 1080p.');
				const seconds = await probeDuration(m.file);
				if (seconds > VIDEO_MAX_SECONDS + 0.5) {
					throw new Error('is ' + Math.round(seconds) + ' seconds long. Videos can be up to ' + VIDEO_MAX_SECONDS + ' seconds.');
				}
				m.status = 'big';
				return null;
			}

			// On Post: checks each video, one at a time, and converts it when it needs it
			// (onProgress(i, n, null) while checking, then (i, n, 0..1) while converting).
			// One that can't be converted here uploads as it is, marked for conversion before approval.
			// Throws (with a message for the form) for a video that's too long. Done ones stay done
			// if the upload is retried.
			async function convertPending(onProgress) {
				const todo = media.filter(function (m) { return m.prepared && m.prepared.needsCheck; });
				for (let i = 0; i < todo.length; i++) {
					const m = todo[i], prep = m.prepared;

					// 1. What's inside (fast once the tools are loaded)
					m.status = 'checking';
					onProgress(i, todo.length, null);
					renderMedia();
					const info = await withTimeout(inspectVideo(prep.blob), INSPECT_TIMEOUT_MS, 'reading the video')
						.catch(function (e) { console.warn('[composer]', e); return null; });
					if (info && info.seconds > VIDEO_MAX_SECONDS + 0.5) {
						m.status = 'ready';
						renderMedia();
						throw new Error('"' + m.file.name + '" is ' + Math.round(info.seconds) + ' seconds long. Videos can be up to '
							+ VIDEO_MAX_SECONDS + ' seconds. Remove it, then post.');
					}
					if (info && prep.blankThumb) prep.thumb = await blankPoster(info.width, info.height); // the plain poster, in the video's shape

					// 2. Convert it, if this browser can (repackaging needs no encoder; re-encoding needs WebCodecs)
					if (!info || !(info.safe || canShrink())) {
						prep.convert = true;   // couldn't read it, or can't re-encode here: converted before approval
					} else {
						m.status = 'converting';
						m.progress = 0;
						let lastProgress = Date.now();
						let watchdog = null;
						m.job = { onProgress: function (p) { lastProgress = Date.now(); m.progress = p; showShrinkProgress(m); onProgress(i, todo.length, p); } };
						onProgress(i, todo.length, 0);
						renderMedia();
						try {
							// Stops a conversion that stops moving (no progress for CONVERT_STALL_MS)
							const work = convertVideo(prep.blob, info, m.job);
							work.catch(function () {}); // (if the watchdog wins, this one's later failure is expected)
							const stalled = new Promise(function (resolve, reject) {
								watchdog = setInterval(function () {
									if (Date.now() - lastProgress < CONVERT_STALL_MS) return;
									if (m.job && m.job.cancel) m.job.cancel();
									reject(new Error('conversion stalled'));
								}, 2000);
							});
							const out = await Promise.race([work, stalled]);
							if (out.size > VIDEO_MAX_MB * 1024 * 1024) throw new Error('still too big');
							if (prep.blankThumb) {
								// Now it plays here: swap the plain poster for a real one
								const again = await prepareVideo(out).catch(function () { return null; });
								if (again && !again.blankThumb) {
									prep.thumb = again.thumb;
									prep.blankThumb = false;
									if (m.previewUrl) URL.revokeObjectURL(m.previewUrl);
									m.previewUrl = URL.createObjectURL(prep.thumb);
								}
							}
							prep.blob = out;
						} catch (e) {
							console.warn('[composer] conversion failed, uploading as is for review', e);
							prep.convert = true;
						} finally {
							clearInterval(watchdog);
						}
					}
					prep.needsCheck = false;
					m.status = 'ready';
					m.job = null;
					renderMedia();
				}
			}

			// A real poster for a video tile, in the background, one video at a time. Photos and
			// the rest of the form never wait on it; if it can't be made, the plain one stays.
			// Also catches a video that's too long, before Post.
			let previewQueue = Promise.resolve();
			function fillPreview(m) {
				previewQueue = previewQueue.then(function () {
					const prep = m.prepared;
					if (m.removed || busy || !prep || !prep.blankThumb || !prep.needsCheck) return;
					m.previewing = true;
					keepFocus(function () { renderMedia(); });
					return prepareVideo(prep.blob).then(function (p) {
						if (m.removed || m.prepared !== prep || !prep.needsCheck) return; // posting already took over
						if (p.blankThumb) return; // no still here either: it stays a black box
						prep.thumb = p.thumb;
						prep.blankThumb = false;
						if (m.previewUrl) URL.revokeObjectURL(m.previewUrl);
						m.previewUrl = URL.createObjectURL(prep.thumb);
					}, function (e) {
						if (m.removed || busy || !/^is \d+ seconds/.test(e.message)) return; // can't play here: Post sorts it out
						const i = media.indexOf(m);
						if (i !== -1) media.splice(i, 1);
						m.removed = true;
						if (m.previewUrl) URL.revokeObjectURL(m.previewUrl);
						setMediaNote('"' + m.file.name + '" ' + e.message);
					}).finally(function () {
						m.previewing = false;
						if (open_) keepFocus(function () { renderMedia(); });
					});
				}).catch(function (e) {
					console.warn('[composer] video preview failed', e);
				});
			}

			// ---------- watching an added video ----------
			// Opens over the form (like "Discard post?"): the form underneath is inert until it closes.
			// Escape, the ✕ or a click outside the video closes it, and focus goes back to the tile.

			function isVideo(m) {
				return m.prepared ? m.prepared.type === 'video' : /^video\//.test(m.file.type);
			}

			let player = null;

			function openPlayer(m) {
				closePlayer();
				const modalRoot = body.closest('.crwdModal') || document.body;
				const panel = body.closest('.crwdModalPanel');
				const url = URL.createObjectURL((m.prepared && m.prepared.blob) || m.file);
				const n = media.indexOf(m) + 1;

				const layer = el('div', 'composerConfirmLayer composerPlayerLayer');
				const dialog = el('div', 'composerConfirm composerPlayer');
				dialog.setAttribute('role', 'dialog');
				dialog.setAttribute('aria-modal', 'true');
				dialog.setAttribute('aria-label', 'Shot ' + n + ' video');
				const close = button('composerConfirmClose', null, 'Close video');
				close.appendChild(el('span', 'crwdIconClose'));
				const video = document.createElement('video');
				video.className = 'composerPlayerVideo';
				video.controls = true;
				video.playsInline = true;
				video.setAttribute('playsinline', '');
				video.preload = 'metadata';
				const note = el('p', 'composerPlayerNote', 'This video can\'t be played in this browser.');
				note.hidden = true;
				function cantPlay() { video.hidden = true; note.hidden = false; }
				video.addEventListener('error', cantPlay);
				video.addEventListener('loadedmetadata', function () { if (!video.videoWidth) cantPlay(); }); // sound only = the picture can't be shown here
				video.src = url;
				dialog.append(close, video, note);
				layer.appendChild(dialog);

				close.addEventListener('click', closePlayer);
				layer.addEventListener('click', function (e) { if (e.target === layer) closePlayer(); });
				// Keys stay in here: Escape closes, Tab moves between the ✕ and the video
				layer.addEventListener('keydown', function (e) {
					if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePlayer(); return; }
					if (e.key !== 'Tab') return;
					e.stopPropagation();
					e.preventDefault();
					const stops = video.hidden ? [close] : [close, video];
					const at = stops.indexOf(document.activeElement);
					stops[(at + (e.shiftKey ? stops.length - 1 : 1)) % stops.length].focus();
				});

				if (panel) panel.inert = true;
				modalRoot.appendChild(layer);
				close.focus();
				player = { layer: layer, video: video, url: url, panel: panel, id: m.id };
			}

			function closePlayer() {
				if (!player) return;
				const p = player;
				player = null;
				p.video.pause();
				p.video.removeAttribute('src');
				p.video.load();
				p.layer.remove();
				URL.revokeObjectURL(p.url);
				if (p.panel) p.panel.inert = false;
				const back = mediaList.querySelector('[data-id="' + p.id + '"] [data-action="play"]');
				if (back) back.focus({ preventScroll: true });
			}

			// Under a video being converted (on Post): its progress
			function convertBox(m, name) {
				const box = el('div', 'composerShrink');
				const pct = Math.round((m.progress || 0) * 100);
				box.appendChild(el('p', 'composerShrinkText', 'Converting for all browsers… ' + pct + '%'));
				const bar = el('div', 'composerShrinkBar');
				bar.setAttribute('role', 'progressbar');
				bar.setAttribute('aria-label', 'Converting ' + name);
				bar.setAttribute('aria-valuemin', '0');
				bar.setAttribute('aria-valuemax', '100');
				bar.setAttribute('aria-valuenow', String(pct));
				const fill = el('span', 'composerShrinkFill');
				fill.style.width = pct + '%';
				bar.appendChild(fill);
				box.append(bar, el('p', 'crwdHint composerShrinkHint', 'Keep this page open while it works.'));
				return box;
			}

			function startShrink(m) {
				m.status = 'shrinking';
				m.progress = 0;
				m.job = { onProgress: function (p) { m.progress = p; showShrinkProgress(m); } };
				renderMedia(m.id, 'cancel');
				track(m, [], function () {
					return shrinkVideo(m.file, m.job).then(function (small) {
						m.shrunkFrom = m.file.size;
						return prepareVideo(small);
					});
				});
			}

			// Under a too-big video: the offer to shrink it, then its progress
			function shrinkBox(m, name) {
				const box = el('div', 'composerShrink');
				if (m.status === 'big') {
					box.appendChild(el('p', 'composerShrinkText', 'Over the ' + VIDEO_MAX_MB + ' MB limit. Shrink it to 1080p here? It stays on your device until you post.'));
					const go = button('crwdSmallButton composerShrinkButton', 'Shrink It', 'Shrink ' + name);
					go.dataset.action = 'shrink';
					go.disabled = busy;
					box.appendChild(go);
				} else {
					const pct = Math.round((m.progress || 0) * 100);
					box.appendChild(el('p', 'composerShrinkText', 'Shrinking… ' + pct + '%'));
					const bar = el('div', 'composerShrinkBar');
					bar.setAttribute('role', 'progressbar');
					bar.setAttribute('aria-label', 'Shrinking ' + name);
					bar.setAttribute('aria-valuemin', '0');
					bar.setAttribute('aria-valuemax', '100');
					bar.setAttribute('aria-valuenow', String(pct));
					const fill = el('span', 'composerShrinkFill');
					fill.style.width = pct + '%';
					bar.appendChild(fill);
					const stop = button('crwdLinkButton composerShrinkCancel', 'Cancel', 'Stop shrinking ' + name);
					stop.dataset.action = 'cancel';
					box.append(bar, el('p', 'crwdHint composerShrinkHint', 'Keep this page open while it works.'), stop);
				}
				return box;
			}

			// Progress updates touch only the bar, so typing in a caption isn't interrupted
			function showShrinkProgress(m) {
				const li = mediaList.querySelector('[data-id="' + m.id + '"]');
				if (!li) return;
				const pct = Math.round(m.progress * 100);
				const bar = li.querySelector('.composerShrinkBar');
				const fill = li.querySelector('.composerShrinkFill');
				const text = li.querySelector('.composerShrinkText');
				if (bar) bar.setAttribute('aria-valuenow', String(pct));
				if (fill) fill.style.width = pct + '%';
				if (text) text.textContent = (m.status === 'converting' ? 'Converting for all browsers… ' : 'Shrinking… ') + pct + '%';
			}

			// Re-rendering the list replaces its buttons; put focus back on the same spot if it was in there
			function keepFocus(fn) {
				const active = document.activeElement;
				const li = active && active.closest && active.closest('.composerMediaItem');
				const spot = li ? { id: li.dataset.id, action: active.dataset.action, caption: active.classList.contains('composerCaption'), pos: active.selectionStart } : null;
				fn();
				if (!spot) return;
				const again = mediaList.querySelector('[data-id="' + spot.id + '"]');
				if (!again) return;
				// (a button that's gone, like Cancel after shrinking ends, hands focus to the tile's first button)
				const target = spot.caption ? again.querySelector('.composerCaption')
					: again.querySelector('[data-action="' + spot.action + '"]:not(:disabled):not([hidden])') || again.querySelector('[data-action]:not(:disabled):not([hidden])');
				if (target) {
					target.focus();
					if (spot.caption && spot.pos != null) target.setSelectionRange(spot.pos, spot.pos);
				}
			}

			renderMedia();

			// ---------- leaving with unsaved work ----------

			function hasWork() {
				return !!(title.input.value.trim() || opener.input.value.trim() || closer.input.value.trim()
					|| media.length || actTags.length || venueField.input.value.trim() !== startVenue || date.input.value);
			}

			// "Discard post?" sits on its own overlay above the whole post form, centered on
			// the screen. While it's up, the form underneath can't be clicked, tabbed into or
			// read by screen readers (inert), so the only choices are the dialog's own.
			let confirmReturnFocus = null;

			function hideConfirm(restoreFocus) {
				if (!confirmBox) return;
				confirmBox.remove();
				confirmBox = null;
				const panel = body.closest('.crwdModalPanel');
				if (panel) panel.inert = false;
				if (restoreFocus) {
					const back = confirmReturnFocus && document.contains(confirmReturnFocus) ? confirmReturnFocus : title.input;
					back.focus({ preventScroll: true });
				}
				confirmReturnFocus = null;
			}

			function showConfirm() {
				if (confirmBox) { hideConfirm(true); return; }
				const modalRoot = body.closest('.crwdModal') || document.body;
				const panel = body.closest('.crwdModalPanel');
				confirmReturnFocus = document.activeElement;

				confirmBox = el('div', 'composerConfirmLayer'); // the overlay (clicks on it do nothing)
				const dialog = el('div', 'composerConfirm');
				dialog.setAttribute('role', 'alertdialog');
				dialog.setAttribute('aria-modal', 'true');
				dialog.setAttribute('aria-labelledby', 'composerConfirmTitle');
				dialog.setAttribute('aria-describedby', 'composerConfirmText');

				const close = button('composerConfirmClose', null, 'Close and keep editing');
				close.appendChild(el('span', 'crwdIconClose'));
				const heading = el('h3', 'composerConfirmTitle', 'Discard post?');
				heading.id = 'composerConfirmTitle';
				const text = el('p', null, 'What you\'ve written and added will be lost.');
				text.id = 'composerConfirmText';
				const keep = button('crwdSmallButton', 'Keep editing');
				const discard = button('crwdSmallButton isDanger', 'Discard');
				close.addEventListener('click', function () { hideConfirm(true); });   // back to the form, nothing changed
				keep.addEventListener('click', function () { hideConfirm(true); });
				discard.addEventListener('click', function () { hideConfirm(false); cleanup(); kit.close(); });
				const row = el('div', 'composerConfirmActions');
				row.append(keep, discard);
				dialog.append(close, heading, text, row);
				confirmBox.appendChild(dialog);

				// Keys stay in here: Escape = close (keep editing), Tab cycles the three buttons.
				// stopPropagation keeps the account modal's own Escape/Tab handling out of it.
				confirmBox.addEventListener('keydown', function (e) {
					if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideConfirm(true); return; }
					if (e.key !== 'Tab') return;
					e.stopPropagation();
					const stops = [close, keep, discard];
					const at = stops.indexOf(document.activeElement);
					const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at === stops.length - 1 ? 0 : at + 1);
					e.preventDefault();
					stops[next].focus();
				});

				if (panel) panel.inert = true;
				modalRoot.appendChild(confirmBox);
				keep.focus();
			}

			guard = function () {
				if (player) { closePlayer(); return false; } // the video player closes first
				if (busy) return false;               // mid-upload: stay put
				if (posted || !hasWork()) { cleanup(); return true; }
				showConfirm();
				return false;
			};

			// Once they start fixing things, an old "add a title" message shouldn't hang around
			form.addEventListener('input', function () { if (!busy) kit.showError(err, ''); });
			fileInput.addEventListener('change', function () { kit.showError(err, ''); });

			// ---------- posting ----------

			form.addEventListener('submit', async function (e) {
				e.preventDefault();
				if (busy) return;
				kit.showError(err, '');

				actsField.commit();
				const t = title.input.value.trim();
				const o = opener.input.value.trim();
				const c = closer.input.value.trim();
				if (!t) { kit.showError(err, 'Give your post a title.'); title.input.focus(); return; }
				const hadMedia = media.length > 0; // only the title is required, but added shots shouldn't vanish unnoticed (below)

				// A too-big video has to be shrunk (or removed) first
				function waitingToShrink() {
					const waiting = media.find(function (m) { return m.status === 'big'; });
					if (!waiting) return false;
					kit.showError(err, 'Shrink or remove the video that\'s over ' + VIDEO_MAX_MB + ' MB first.');
					const go = mediaList.querySelector('[data-id="' + waiting.id + '"] [data-action="shrink"]');
					if (go) go.focus();
					return true;
				}
				if (waitingToShrink()) return;

				closePlayer();
				busy = true;
				kit.setBusy(submit, true, 'Preparing…');
				form.classList.add('isBusy');
				renderMedia();

				// Wait for anything still being prepared
				await Promise.all(media.map(function (m) { return m.ready; }));
				if (media.some(function (m) { return m.status === 'big'; })) { // turned out too big while waiting
					busy = false; form.classList.remove('isBusy'); renderMedia();
					kit.setBusy(submit, false, 'Create Post');
					waitingToShrink();
					return;
				}
				if (hadMedia && !media.length) { // every added file turned out unusable: say so instead of posting without them
					busy = false; form.classList.remove('isBusy'); renderMedia();
					kit.setBusy(submit, false, 'Create Post');
					kit.showError(err, 'None of those files could be used. Add a different shot, or press Create Post again to post without one.');
					return;
				}

				const uid = core.user.id;
				const folder = uid + '/' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
				const uploaded = [];
				const bucket = core.sb.storage.from('post-media');
				async function put(path, blob, onProgress) {
					if (useResumable(blob)) {
						await uploadResumable('post-media', path, blob, onProgress);
					} else {
						const { error } = await bucket.upload(path, blob, { contentType: blob.type, upsert: false });
						if (error) throw new Error(error.statusCode === '413' || error.statusCode === 413
							? 'A video is over the ' + VIDEO_MAX_MB + ' MB limit.'
							: 'A file couldn\'t upload. Check your connection and try again.');
					}
					uploaded.push(path);
					return path;
				}

				try {
					// Videos other browsers can't play are converted now (progress on the button + the tile)
					let shownConvert = '';
					await convertPending(function (i, n, p) {
						const which = n > 1 ? ' ' + (i + 1) + ' of ' + n : '';
						const text = p == null ? 'Checking video' + which + '…' : 'Converting video' + which + '… ' + Math.floor(p * 100) + '%';
						if (text !== shownConvert) { shownConvert = text; kit.setBusy(submit, true, text); }
					});

					const items = [];
					let cover = null;
					for (let i = 0; i < media.length; i++) {
						const label = 'Uploading ' + (i + 1) + ' of ' + media.length;
						kit.setBusy(submit, true, label + '…');
						const m = media[i];
						const n = String(i + 1).padStart(2, '0');
						// Big files report progress: "Uploading 2 of 3… 42%"
						let shown = -1;
						function progress(p) {
							const pct = Math.floor(p * 100);
							if (pct === shown) return;
							shown = pct;
							kit.setBusy(submit, true, label + '… ' + pct + '%');
						}
						const entry = { src: await put(folder + '/' + n + '.' + extFor(m.prepared.blob), m.prepared.blob, progress), type: m.prepared.type };
						entry.thumb = await put(folder + '/' + n + '-thumb.' + extFor(m.prepared.thumb), m.prepared.thumb);
						if (m.caption.trim()) entry.caption = m.caption.trim();
						if (m.prepared.convert) entry.convert = true; // couldn't be converted in this browser: do it before approving
						items.push(entry);
						if (m.id === coverId) cover = { src: entry.src, type: entry.type, thumb: entry.thumb };
					}

					kit.setBusy(submit, true, 'Posting…');
					const venue = venueField.value();
					const row = {
						destination: destination(),
						post_type: items.length === 0 ? 'discussion' : items.length === 1 ? 'shot' : 'gallery',
						title: t,
						opener: o || null,
						media: items,
						// same files as that item; nothing extra uploads. repeat: also shown among the other shots
						hero: cover ? Object.assign(cover, { repeat: repeat.checked }) : null,
						closer: c || null,
						venue_id: venue ? venue.id : null,
						show_date: date.input.value || null, // already YYYY-MM-DD; never goes through Date
						act_ids: actTags.filter(function (t) { return t.id; }).map(function (t) { return t.id; }),
						act_names: actTags.filter(function (t) { return !t.id; }).map(function (t) { return t.name; })
					};
					if (venue && !venue.id) row.venue_name = venue.name; // typed in, not on the site's list
					const { data, error } = await core.sb.from('posts').insert(row).select().single();
					if (error) throw new Error(error.message && /too_many_media/.test(error.message)
						? 'Posts can have up to ' + MAX_MEDIA + ' shots.'
						: 'Your post couldn\'t be saved. Please try again.');

					posted = true;
					busy = false;
					cleanup();
					showDone(body, kit, row.destination);
					if (typeof opts.onPosted === 'function') opts.onPosted(data);
				} catch (ex) {
					// Don't leave half a post's files behind
					if (uploaded.length) bucket.remove(uploaded);
					busy = false;
					form.classList.remove('isBusy');
					renderMedia();
					kit.setBusy(submit, false, 'Create Post');
					kit.showError(err, ex.message);
				}
			});
		}, { size: 'wide', beforeClose: function () { return guard ? guard() : true; } });

		function cleanup() {
			open_ = false;
			media.forEach(function (m) {
				m.removed = true;
				if (m.job && m.job.cancel) m.job.cancel(); // stop shrinking a video nobody will post
				if (m.previewUrl) URL.revokeObjectURL(m.previewUrl);
			});
		}
	}

	function showDone(body, kit, destination) {
		body.replaceChildren();
		body.appendChild(kit.title('Thanks for <em>posting</em>'));
		const p = el('p', 'crwdNotice', destination === 'board'
			? 'Your post is waiting for review. Once approved it\'ll show on the Board and your profile.'
			: 'Your post is waiting for review. Once approved it\'ll show on your profile.');
		const actions = el('div', 'composerDoneActions');
		const done = button('crwdButton', 'Done');
		done.addEventListener('click', function () { kit.close(); });
		actions.appendChild(done);
		if (!/^\/u\//.test(window.location.pathname) && core.profile && core.profile.username) {
			const link = el('a', 'crwdLinkButton', 'See it on your profile');
			link.href = '/u/?' + encodeURIComponent(core.profile.username);
			actions.appendChild(link);
		}
		body.append(p, actions);
		done.focus();
	}

	// ------------------------------------------------------------------
	// Small form helpers (same look as Edit Profile)
	// ------------------------------------------------------------------

	function addCounter(wrap, input, max) {
		const counter = el('span', 'crwdCounter');
		function update() {
			counter.textContent = input.value.length + ' / ' + max;
		}
		input.addEventListener('input', update);
		update();
		wrap.insertBefore(counter, wrap.querySelector('.crwdHint'));
	}

	// Opening / Closing, laid out like Shots: the label (always), then either the hint and an
	// "Add …" button, or the text box (the hint becomes its placeholder) with "Remove …" under it.
	// Remove clears the text and folds it back to the button.
	function optionalText(kit, opts) {
		const wrap = el('div', 'crwdField composerOptionalText');
		const label = el('label', 'crwdLabel', opts.label);
		label.htmlFor = 'composer' + opts.label + 'Text';
		const hint = el('span', 'crwdHint', opts.hint);
		const add = button('crwdSmallButton composerAddText', 'Add ' + opts.label);
		const input = document.createElement('textarea');
		input.id = label.htmlFor;
		input.name = opts.name;
		input.maxLength = LIMITS.text;
		input.rows = 3;
		input.placeholder = opts.hint;
		const counter = el('span', 'crwdCounter');
		function count() { counter.textContent = input.value.length + ' / ' + LIMITS.text; }
		input.addEventListener('input', count);
		const remove = button('crwdLinkButton composerRemoveText', 'Remove ' + opts.label);
		wrap.append(label, hint, add, input, counter, remove);

		function show(on, focus) {
			hint.hidden = on;
			add.hidden = on;
			input.hidden = !on;
			counter.hidden = !on;
			remove.hidden = !on;
			if (!on && input.value) {
				input.value = '';
				input.dispatchEvent(new Event('input', { bubbles: true })); // resets the counter
			}
			if (focus) (on ? input : add).focus();
		}
		add.addEventListener('click', function () { show(true, true); });
		remove.addEventListener('click', function () { show(false, true); });
		count();
		show(false);
		return {
			wrap: wrap,
			input: input
		};
	}

	window.CrwdComposer = { open: open, actPicker: actPicker, venuePicker: venuePicker, MAX_MEDIA: MAX_MEDIA };
})();
