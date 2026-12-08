(() => {
	const ACCENT = { r: 29, g: 185, b: 84 };
	const AUTO_ADVANCE_MS = 10000;
	const SESSION_GAP_SECONDS = 900;
	const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

	let section = null;
	let bannerSub = null;
	let overlay = null;
	let stage = null;
	let dotsWrap = null;
	let yearSelect = null;
	let prevButton = null;
	let nextButton = null;
	let exportButton = null;
	let statusLabel = null;

	let slides = [];
	let currentSlide = 0;
	let advanceTimer = null;
	let paused = false;
	let exporting = false;
	let selectedYearKey = null;
	let timersData = [];
	let songsData = [];
	let playlistRows = new Map();
	let tintCache = new Map();
	let keyboardBound = false;

	function makeElement(tag, className, text) {
		const element = document.createElement(tag);
		if (className) element.className = className;
		if (text != undefined) element.textContent = text;
		return element;
	}

	function humanDuration(totalSeconds) {
		const seconds = Math.max(0, Number(totalSeconds) || 0);
		const minutes = Math.round(seconds / 60);
		if (minutes < 60) return `${minutes} min`;
		const hours = Math.floor(minutes / 60);
		const rest = minutes % 60;
		if (!rest) return `${hours} hr`;
		return `${hours} hr ${rest} min`;
	}

	function roundHours(totalSeconds) {
		return Math.max(0, Math.round((Number(totalSeconds) || 0) / 3600));
	}

	function percentShare(value, total) {
		if (!total) return 0;
		return Math.round((value / total) * 100);
	}

	function thumbnailFileName(id, extension) {
		const prefixedId = String(id).startsWith("tarator-") ? String(id) : `tarator-${id}`;
		return `${prefixedId}.${extension}`.replace(/%20/g, " ");
	}

	function songThumbnailPath(songId, meta) {
		if (!songId || !meta || !meta.thumbnail_extension) return null;
		const filePath = path.join(thumbnailFolder, thumbnailFileName(songId, meta.thumbnail_extension));
		if (!fs.existsSync(filePath)) return null;
		return filePath;
	}

	function toFileUrl(filePath) {
		return `file://${filePath.replace(/\\/g, "/")}`;
	}

	function placeholderArtUrl() {
		return toFileUrl(path.join(appThumbnailFolder, "placeholder.jpg"));
	}

	function slideBackground(color) {
		const tint = color || ACCENT;
		const deep = { r: Math.round(tint.r * 0.32), g: Math.round(tint.g * 0.32), b: Math.round(tint.b * 0.32) };
		return `linear-gradient(168deg, rgba(${tint.r},${tint.g},${tint.b},0.9) 0%, rgba(${deep.r},${deep.g},${deep.b},0.75) 38%, #121212 92%)`;
	}

	async function dominantColor(songId, meta) {
		if (!songId) return null;
		if (tintCache.has(songId)) return tintCache.get(songId);
		let color = null;
		try {
			const filePath = songThumbnailPath(songId, meta);
			if (!filePath) throw new Error("no artwork");
			const extension = meta.thumbnail_extension.toLowerCase();
			const mime = extension == "png" ? "image/png" : extension == "svg" ? "image/svg+xml" : extension == "webp" ? "image/webp" : "image/jpeg";
			const objectUrl = URL.createObjectURL(new Blob([fs.readFileSync(filePath)], { type: mime }));
			const image = await new Promise((resolve, reject) => {
				const img = new Image();
				img.onload = () => resolve(img);
				img.onerror = reject;
				img.src = objectUrl;
			});
			const canvas = document.createElement("canvas");
			canvas.width = 32;
			canvas.height = 32;
			const context = canvas.getContext("2d");
			context.drawImage(image, 0, 0, 32, 32);
			URL.revokeObjectURL(objectUrl);
			const pixels = context.getImageData(0, 0, 32, 32).data;
			const buckets = new Map();
			for (let index = 0; index < pixels.length; index += 4) {
				const red = pixels[index];
				const green = pixels[index + 1];
				const blue = pixels[index + 2];
				const alpha = pixels[index + 3];
				if (alpha < 200) continue;
				const high = Math.max(red, green, blue);
				const low = Math.min(red, green, blue);
				if (high < 45 || low > 235 || high - low < 20) continue;
				const key = `${Math.round(red / 24)}-${Math.round(green / 24)}-${Math.round(blue / 24)}`;
				const bucket = buckets.get(key) || { red: 0, green: 0, blue: 0, count: 0 };
				bucket.red += red;
				bucket.green += green;
				bucket.blue += blue;
				bucket.count++;
				buckets.set(key, bucket);
			}
			let best = null;
			for (const bucket of buckets.values()) {
				if (!best || bucket.count > best.count) best = bucket;
			}
			if (best) {
				color = {
					r: Math.round(best.red / best.count),
					g: Math.round(best.green / best.count),
					b: Math.round(best.blue / best.count),
				};
			}
		} catch {
			color = null;
		}
		tintCache.set(songId, color);
		return color;
	}

	async function loadPlaylistRows() {
		const rows = new Map();
		try {
			const result = await callSqlite({
				db: "playlists",
				query: "SELECT id, name, thumbnail_extension FROM playlists",
				fetch: true,
			});
			for (const row of result) rows.set(row.id, row);
		} catch {}
		return rows;
	}

	function collectYears(timers) {
		const years = new Set();
		for (const timer of timers) {
			if (!timer.start_time) continue;
			years.add(new Date(timer.start_time * 1000).getFullYear());
		}
		return Array.from(years).sort((a, b) => b - a);
	}

	function collectRecap(yearKey) {
		const allTime = yearKey == "all";
		const year = allTime ? null : parseInt(yearKey, 10);
		const rangeStart = allTime ? null : Math.floor(new Date(year, 0, 1).getTime() / 1000);
		const rangeEnd = allTime ? null : Math.floor(new Date(year + 1, 0, 1).getTime() / 1000);

		const metaById = new Map();
		for (const song of songsData) metaById.set(song.song_id.replace("tarator-", ""), song);

		const firstListen = new Map();
		for (const timer of timersData) {
			if (!timer.start_time) continue;
			const existing = firstListen.get(timer.song_id);
			if (existing == undefined || timer.start_time < existing) firstListen.set(timer.song_id, timer.start_time);
		}

		const plays = [];
		for (const timer of timersData) {
			if (!timer.start_time || !timer.end_time || timer.end_time <= timer.start_time) continue;
			if (rangeStart != null && (timer.start_time < rangeStart || timer.start_time >= rangeEnd)) continue;
			const meta = metaById.get(timer.song_id);
			if (!meta) continue;
			plays.push({
				songId: timer.song_id,
				meta,
				duration: timer.end_time - timer.start_time,
				start: timer.start_time,
				end: timer.end_time,
				playlist: timer.playlist,
			});
		}

		const totals = {
			seconds: plays.reduce((sum, play) => sum + play.duration, 0),
			plays: plays.length,
			yearLabel: allTime ? "All time" : String(year),
		};

		const songMap = new Map();
		for (const play of plays) {
			const entry = songMap.get(play.songId) || { songId: play.songId, meta: play.meta, seconds: 0, plays: 0 };
			entry.seconds += play.duration;
			entry.plays++;
			songMap.set(play.songId, entry);
		}
		const topSongs = Array.from(songMap.values())
			.sort((a, b) => b.seconds - a.seconds || b.plays - a.plays)
			.slice(0, 5);

		const artistMap = new Map();
		for (const play of plays) {
			const label = play.meta.artist || "Unknown Artist";
			const key = normalizeText(label) || "unknown artist";
			const group = artistMap.get(key) || { label, seconds: 0, plays: 0, songs: new Map() };
			group.seconds += play.duration;
			group.plays++;
			const songEntry = group.songs.get(play.songId) || { songId: play.songId, meta: play.meta, seconds: 0 };
			songEntry.seconds += play.duration;
			group.songs.set(play.songId, songEntry);
			artistMap.set(key, group);
		}
		const topArtists = Array.from(artistMap.values())
			.sort((a, b) => b.seconds - a.seconds)
			.slice(0, 5)
			.map(group => {
				const bestSong = Array.from(group.songs.values()).sort((a, b) => b.seconds - a.seconds)[0] || null;
				return { label: group.label, seconds: group.seconds, plays: group.plays, song: bestSong };
			});

		function collectGroups(field, fallback) {
			const groups = new Map();
			for (const play of plays) {
				const label = play.meta[field] || fallback;
				const key = normalizeText(label) || normalizeText(fallback);
				const group = groups.get(key) || { label, seconds: 0, plays: 0 };
				group.seconds += play.duration;
				group.plays++;
				groups.set(key, group);
			}
			return Array.from(groups.values())
				.sort((a, b) => b.seconds - a.seconds)
				.slice(0, 5);
		}

		const topGenres = collectGroups("genre", "Unknown Genre");
		const topLanguages = collectGroups("language", "Unknown Language");

		const playlistMap = new Map();
		for (const play of plays) {
			if (!play.playlist) continue;
			const row = playlistRows.get(play.playlist);
			if (!row) continue;
			const entry = playlistMap.get(play.playlist) || { id: play.playlist, name: row.name || "Untitled playlist", ext: row.thumbnail_extension, seconds: 0, plays: 0 };
			entry.seconds += play.duration;
			entry.plays++;
			playlistMap.set(play.playlist, entry);
		}
		const topPlaylists = Array.from(playlistMap.values())
			.sort((a, b) => b.seconds - a.seconds)
			.slice(0, 5);

		let barTitle;
		let barLabels;
		let barValues;
		if (allTime) {
			barTitle = "Listening by year";
			const yearMap = new Map();
			for (const play of plays) {
				const playYear = new Date(play.start * 1000).getFullYear();
				yearMap.set(playYear, (yearMap.get(playYear) || 0) + play.duration);
			}
			const sortedYears = Array.from(yearMap.keys()).sort((a, b) => a - b);
			barLabels = sortedYears.map(value => String(value));
			barValues = sortedYears.map(value => yearMap.get(value));
		} else {
			barTitle = `Listening by month in ${year}`;
			barLabels = MONTH_LABELS;
			barValues = new Array(12).fill(0);
			for (const play of plays) {
				const month = new Date(play.start * 1000).getMonth();
				barValues[month] += play.duration;
			}
		}

		function firstListenInsideRange(timestamp) {
			if (timestamp == undefined) return false;
			if (rangeStart == null) return true;
			return timestamp >= rangeStart && timestamp < rangeEnd;
		}

		const discoverySongs = [];
		let discoveryCount = 0;
		if (allTime) {
			for (const song of songMap.values()) {
				if (firstListen.get(song.songId) == undefined) continue;
				discoveryCount++;
				discoverySongs.push({ ...song, first: firstListen.get(song.songId) });
			}
			discoverySongs.sort((a, b) => a.first - b.first);
		} else {
			for (const song of songMap.values()) {
				if (!firstListenInsideRange(firstListen.get(song.songId))) continue;
				discoveryCount++;
				discoverySongs.push({ ...song, first: firstListen.get(song.songId) });
			}
			discoverySongs.sort((a, b) => b.seconds - a.seconds);
		}
		const discoveries = discoverySongs.slice(0, 5);

		const orderedPlays = [...plays].sort((a, b) => a.start - b.start);
		let longestSession = 0;
		let sessionSeconds = 0;
		let sessionEnd = null;
		let sessionCount = 0;
		for (const play of orderedPlays) {
			if (sessionEnd == null || play.start - sessionEnd > SESSION_GAP_SECONDS) {
				sessionSeconds = 0;
				sessionCount++;
			}
			sessionSeconds += play.duration;
			if (sessionSeconds > longestSession) longestSession = sessionSeconds;
			sessionEnd = play.end;
		}

		const dayTimes = new Set();
		for (const play of orderedPlays) {
			const date = new Date(play.start * 1000);
			dayTimes.add(new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime());
		}
		const sortedDays = Array.from(dayTimes).sort((a, b) => a - b);
		let streak = 0;
		let longestStreak = 0;
		let previousDay = null;
		for (const day of sortedDays) {
			if (previousDay != null && Math.round((day - previousDay) / 86400000) == 1) streak++;
			else streak = 1;
			if (streak > longestStreak) longestStreak = streak;
			previousDay = day;
		}

		return {
			allTime,
			year,
			totals,
			topSongs,
			topArtists,
			artistCount: artistMap.size,
			topGenres,
			topLanguages,
			topPlaylists,
			barTitle,
			barLabels,
			barValues,
			discoveries,
			discoveryCount,
			longestSession,
			longestStreak,
			sessionCount,
		};
	}

	function addSlideHeader(slide, eyebrow, title, subtitle) {
		const header = makeElement("div", "revamped-slide-header");
		header.appendChild(makeElement("span", "revamped-slide-eyebrow", eyebrow));
		header.appendChild(makeElement("h2", "revamped-slide-title", title));
		if (subtitle) header.appendChild(makeElement("p", "revamped-slide-sub", subtitle));
		slide.appendChild(header);
		return header;
	}

	function buildArtElement(songId, meta, round) {
		const image = document.createElement("img");
		image.className = round ? "revamped-rank-art round" : "revamped-rank-art";
		const artworkPath = songThumbnailPath(songId, meta);
		image.src = artworkPath ? toFileUrl(artworkPath) : placeholderArtUrl();
		image.alt = meta?.song_name || "Artwork";
		return image;
	}

	function buildRankRow(index, songId, meta, title, subtitle, metaLines, round) {
		const row = makeElement("div", "revamped-rank-row");
		row.appendChild(makeElement("span", "revamped-rank-index", String(index + 1)));
		row.appendChild(buildArtElement(songId, meta, round));
		const text = makeElement("div", "revamped-rank-text");
		text.appendChild(makeElement("span", "revamped-rank-name", title));
		if (subtitle) text.appendChild(makeElement("span", "revamped-rank-sub", subtitle));
		row.appendChild(text);
		const metaWrap = makeElement("div", "revamped-rank-meta");
		for (const line of metaLines) metaWrap.appendChild(makeElement("span", "", line));
		row.appendChild(metaWrap);
		return row;
	}

	function buildRankSlide(data, eyebrow, title, subtitle, items, options) {
		const slide = newSlide(options.slug, options.tint);
		addSlideHeader(slide, eyebrow, title, subtitle);
		const list = makeElement("div", "revamped-rank-list");
		if (!items.length) {
			list.appendChild(makeElement("p", "revamped-empty", options.emptyText));
		} else {
			items.forEach((item, index) => list.appendChild(options.buildRow(item, index)));
		}
		slide.appendChild(list);
		return slide;
	}

	function newSlide(slug, tint) {
		const slide = makeElement("article", "revamped-slide");
		slide.dataset.slug = slug;
		slide.style.background = slideBackground(tint);
		return slide;
	}

	function buildIntroSlide(data, tint) {
		const slide = newSlide("intro", tint);
		addSlideHeader(slide, data.allTime ? "All time recap" : `Your ${data.totals.yearLabel} recap`, "Your year in sound", "Every listen, counted.");
		const hero = makeElement("div", "revamped-hero");
		const useHours = data.totals.seconds >= 3600;
		const heroValue = useHours ? Math.round(data.totals.seconds / 3600) : Math.max(0, Math.round(data.totals.seconds / 60));
		hero.appendChild(makeElement("span", "revamped-hero-number", heroValue.toLocaleString()));
		hero.appendChild(makeElement("span", "revamped-hero-caption", useHours ? (heroValue == 1 ? "hour of listening" : "hours of listening") : heroValue == 1 ? "minute of listening" : "minutes of listening"));
		const artistWord = data.artistCount == 1 ? "artist" : "artists";
		hero.appendChild(makeElement("span", "revamped-hero-detail", `${data.totals.plays.toLocaleString()} plays across ${data.artistCount.toLocaleString()} ${artistWord}`));
		slide.appendChild(hero);
		return slide;
	}

	function buildSongsSlide(data, tint) {
		return buildRankSlide(
			data,
			"Your top songs",
			"On repeat",
			`Your five most played tracks ${data.allTime ? "ever" : `in ${data.totals.yearLabel}`}.`,
			data.topSongs,
			{
				slug: "songs",
				tint,
				emptyText: "No songs were played in this period.",
				buildRow: (song, index) =>
					buildRankRow(index, song.songId, song.meta, song.meta.song_name || "Unknown song", song.meta.artist || "Unknown Artist", [
						`${song.plays.toLocaleString()} ${song.plays == 1 ? "play" : "plays"}`,
						humanDuration(song.seconds),
					]),
			}
		);
	}

	function buildArtistsSlide(data, tint) {
		return buildRankSlide(
			data,
			"Your top artists",
			"Most streamed artists",
			`The voices you kept coming back to ${data.allTime ? "overall" : `in ${data.totals.yearLabel}`}.`,
			data.topArtists,
			{
				slug: "artists",
				tint,
				emptyText: "No artist data for this period.",
				buildRow: (artist, index) =>
					buildRankRow(index, artist.song?.songId, artist.song?.meta, artist.label, `${artist.plays.toLocaleString()} ${artist.plays == 1 ? "play" : "plays"}`, [humanDuration(artist.seconds)], true),
			}
		);
	}

	function buildShareSlide(data, tint, options) {
		const slide = newSlide(options.slug, tint);
		addSlideHeader(slide, options.eyebrow, options.title, options.subtitle);
		const list = makeElement("div", "revamped-share-list");
		if (!options.items.length) {
			list.appendChild(makeElement("p", "revamped-empty", options.emptyText));
		}
		options.items.forEach((item, index) => {
			const row = makeElement("div", "revamped-share-row");
			row.appendChild(makeElement("span", "revamped-share-index", String(index + 1)));
			const text = makeElement("div", "revamped-share-text");
			text.appendChild(makeElement("span", "revamped-rank-name", item.label));
			text.appendChild(makeElement("span", "revamped-rank-sub", humanDuration(item.seconds)));
			row.appendChild(text);
			const barWrapper = makeElement("div", "revamped-share-bar-wrapper");
			const bar = makeElement("div", "revamped-share-bar");
			bar.style.width = `${Math.max(3, percentShare(item.seconds, data.totals.seconds))}%`;
			barWrapper.appendChild(bar);
			row.appendChild(barWrapper);
			row.appendChild(makeElement("span", "revamped-share-percent", `${percentShare(item.seconds, data.totals.seconds)}%`));
			list.appendChild(row);
		});
		slide.appendChild(list);
		return slide;
	}

	function buildPlaylistsSlide(data, tint) {
		const items = data.topPlaylists.map(playlist => ({
			label: playlist.name,
			seconds: playlist.seconds,
			plays: playlist.plays,
			id: playlist.id,
			ext: playlist.ext,
		}));
		const slide = newSlide("playlists", tint);
		addSlideHeader(slide, "Your playlists", "Playlist rotation", "Only plays that happened inside a playlist count.");
		const list = makeElement("div", "revamped-rank-list");
		if (!items.length) list.appendChild(makeElement("p", "revamped-empty", "No playlist listening in this period."));
		items.forEach((playlist, index) => {
			const row = makeElement("div", "revamped-rank-row");
			row.appendChild(makeElement("span", "revamped-rank-index", String(index + 1)));
			const art = document.createElement("img");
			art.className = "revamped-rank-art";
			const artPath = playlist.ext ? path.join(thumbnailFolder, thumbnailFileName(playlist.id, playlist.ext)) : null;
			art.src = artPath && fs.existsSync(artPath) ? toFileUrl(artPath) : placeholderArtUrl();
			art.alt = playlist.label;
			row.appendChild(art);
			const text = makeElement("div", "revamped-rank-text");
			text.appendChild(makeElement("span", "revamped-rank-name", playlist.label));
			text.appendChild(makeElement("span", "revamped-rank-sub", `${playlist.plays.toLocaleString()} ${playlist.plays == 1 ? "play" : "plays"}`));
			row.appendChild(text);
			const metaWrap = makeElement("div", "revamped-rank-meta");
			metaWrap.appendChild(makeElement("span", "", humanDuration(playlist.seconds)));
			metaWrap.appendChild(makeElement("span", "", `${percentShare(playlist.seconds, data.totals.seconds)}% of your time`));
			row.appendChild(metaWrap);
			list.appendChild(row);
		});
		slide.appendChild(list);
		return slide;
	}

	function buildBarsSlide(data, tint) {
		const slide = newSlide("months", tint);
		addSlideHeader(slide, "Listening over time", data.barTitle, data.allTime ? "Every year you have listened." : "What each month sounded like.");
		const maxValue = Math.max(...data.barValues, 0);
		const chart = makeElement("div", "revamped-bars");
		chart.style.gridTemplateColumns = `repeat(${Math.max(1, data.barValues.length)}, minmax(0, 1fr))`;
		data.barValues.forEach((value, index) => {
			const column = makeElement("div", "revamped-bar-col");
			const track = makeElement("div", "revamped-bar-track");
			const bar = makeElement("div", "revamped-bar");
			const ratio = maxValue ? value / maxValue : 0;
			bar.style.height = `${Math.max(2, Math.round(ratio * 100))}%`;
			bar.title = `${data.barLabels[index]}: ${humanDuration(value)}`;
			track.appendChild(bar);
			column.appendChild(track);
			column.appendChild(makeElement("span", "revamped-bar-label", data.barLabels[index]));
			chart.appendChild(column);
		});
		slide.appendChild(chart);
		return slide;
	}

	function buildDiscoveriesSlide(data, tint) {
		const slide = newSlide("discoveries", tint);
		const title = data.allTime ? "Where it all started" : "New discoveries";
		const subtitle = data.allTime
			? "The first tracks that ever entered your rotation."
			: `${data.discoveryCount.toLocaleString()} ${data.discoveryCount == 1 ? "song" : "songs"} you heard for the first time in ${data.totals.yearLabel}.`;
		addSlideHeader(slide, "Something new", title, subtitle);
		const list = makeElement("div", "revamped-rank-list");
		if (!data.discoveries.length) list.appendChild(makeElement("p", "revamped-empty", "No first listens in this period."));
		data.discoveries.forEach((song, index) => {
			const dateLabel = new Date(song.first * 1000).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
			list.appendChild(
				buildRankRow(index, song.songId, song.meta, song.meta.song_name || "Unknown song", song.meta.artist || "Unknown Artist", [data.allTime ? dateLabel : humanDuration(song.seconds), data.allTime ? "" : dateLabel].filter(Boolean))
			);
		});
		slide.appendChild(list);
		return slide;
	}

	function buildSessionsSlide(data, tint) {
		const slide = newSlide("sessions", tint);
		addSlideHeader(slide, "How you listen", "Sessions and streaks", "Continuous listening, measured with a 15 minute gap.");
		const grid = makeElement("div", "revamped-stat-grid");
		const sessionsCard = makeElement("div", "revamped-stat-card");
		sessionsCard.appendChild(makeElement("span", "revamped-stat-label", "Longest session"));
		sessionsCard.appendChild(makeElement("span", "revamped-stat-value", humanDuration(data.longestSession)));
		sessionsCard.appendChild(makeElement("span", "revamped-stat-caption", `${data.sessionCount.toLocaleString()} ${data.sessionCount == 1 ? "session" : "sessions"} in total`));
		grid.appendChild(sessionsCard);
		const streakCard = makeElement("div", "revamped-stat-card");
		streakCard.appendChild(makeElement("span", "revamped-stat-label", "Longest daily streak"));
		streakCard.appendChild(makeElement("span", "revamped-stat-value", `${data.longestStreak} ${data.longestStreak == 1 ? "day" : "days"}`));
		streakCard.appendChild(makeElement("span", "revamped-stat-caption", "Consecutive days with at least one listen"));
		grid.appendChild(streakCard);
		slide.appendChild(grid);
		return slide;
	}

	function buildSummarySlide(data, tint) {
		const slide = newSlide("summary", tint);
		addSlideHeader(slide, "That's a wrap", data.allTime ? "Your all time recap" : `Your ${data.totals.yearLabel} recap`, "Thanks for listening.");
		const body = makeElement("div", "revamped-summary");
		const topSong = data.topSongs[0];
		const art = document.createElement("img");
		art.className = "revamped-summary-art";
		art.src = topSong && songThumbnailPath(topSong.songId, topSong.meta) ? toFileUrl(songThumbnailPath(topSong.songId, topSong.meta)) : placeholderArtUrl();
		art.alt = topSong?.meta.song_name || "Your top song";
		body.appendChild(art);
		const text = makeElement("div", "revamped-summary-text");
		const headline = topSong ? `You had ${topSong.meta.song_name || "one track"} by ${topSong.meta.artist || "Unknown Artist"} on repeat.` : "No songs were played in this period.";
		text.appendChild(makeElement("h3", "revamped-summary-headline", headline));
		text.appendChild(makeElement("p", "revamped-summary-detail", `${humanDuration(data.totals.seconds)}, ${data.totals.plays.toLocaleString()} plays, ${data.discoveryCount.toLocaleString()} discoveries.`));
		const actions = makeElement("div", "revamped-summary-actions");
		const replayButton = makeElement("button", "revamped-pill revamped-pill-accent", "Replay");
		replayButton.addEventListener("click", () => showSlide(0, true));
		actions.appendChild(replayButton);
		const exportSummaryButton = makeElement("button", "revamped-pill", "Export slides");
		exportSummaryButton.addEventListener("click", exportSlides);
		actions.appendChild(exportSummaryButton);
		text.appendChild(actions);
		body.appendChild(text);
		slide.appendChild(body);
		return slide;
	}

	async function buildSlides(data) {
		const tintSubjects = {
			intro: data.topSongs[0],
			songs: data.topSongs[0],
			artists: data.topArtists[0]?.song,
			genre: data.topSongs[0],
			language: data.topSongs[0],
			playlists: data.topSongs[0],
			months: data.topSongs[0],
			discoveries: data.discoveries[0],
			sessions: data.topSongs[0],
			summary: data.topSongs[0],
		};
		const tints = {};
		await Promise.all(
			Object.entries(tintSubjects).map(async ([key, song]) => {
				tints[key] = song ? await dominantColor(song.songId, song.meta) : null;
			})
		);

		const built = [];
		built.push(buildIntroSlide(data, tints.intro));
		built.push(buildSongsSlide(data, tints.songs));
		built.push(buildArtistsSlide(data, tints.artists));
		built.push(
			buildShareSlide(data, tints.genre, {
				slug: "genres",
				eyebrow: "Your top genres",
				title: "The sound of your year",
				subtitle: data.allTime ? "Every genre you have listened to." : `What shaped ${data.totals.yearLabel}.`,
				items: data.topGenres,
				emptyText: "No genre data for this period.",
			})
		);
		built.push(
			buildShareSlide(data, tints.language, {
				slug: "languages",
				eyebrow: "Your languages",
				title: "In every language",
				subtitle: data.allTime ? "The languages across your library." : `Languages you listened to in ${data.totals.yearLabel}.`,
				items: data.topLanguages,
				emptyText: "No language data for this period.",
			})
		);
		built.push(buildPlaylistsSlide(data, tints.playlists));
		built.push(buildBarsSlide(data, tints.months));
		built.push(buildDiscoveriesSlide(data, tints.discoveries));
		built.push(buildSessionsSlide(data, tints.sessions));
		built.push(buildSummarySlide(data, tints.summary));
		return built;
	}

	function syncSlideVisibility() {
		slides.forEach((slide, index) => slide.classList.toggle("active", index == currentSlide));
		if (dotsWrap) {
			Array.from(dotsWrap.children).forEach((dot, index) => dot.classList.toggle("active", index == currentSlide));
		}
		if (prevButton) prevButton.disabled = currentSlide <= 0;
		if (nextButton) nextButton.disabled = currentSlide >= slides.length - 1;
	}

	function clearAdvanceTimer() {
		if (advanceTimer) clearTimeout(advanceTimer);
		advanceTimer = null;
	}

	function isRecapOpen() {
		return overlay != null && overlay.classList.contains("open");
	}

	function scheduleAdvance() {
		clearAdvanceTimer();
		if (paused || exporting || !isRecapOpen() || currentSlide >= slides.length - 1) return;
		advanceTimer = setTimeout(() => {
			advanceTimer = null;
			if (!isRecapOpen() || document.hidden) return;
			showSlide(currentSlide + 1, false);
			scheduleAdvance();
		}, AUTO_ADVANCE_MS);
	}

	function showSlide(index, restart) {
		if (!slides.length) return;
		currentSlide = Math.min(Math.max(index, 0), slides.length - 1);
		syncSlideVisibility();
		if (restart) {
			paused = false;
			scheduleAdvance();
		}
	}

	function rebuildDots() {
		dotsWrap.innerHTML = "";
		slides.forEach((slide, index) => {
			const dot = makeElement("button", "revamped-dot");
			dot.title = `Slide ${index + 1}`;
			dot.addEventListener("click", () => {
				paused = false;
				showSlide(index, true);
			});
			dotsWrap.appendChild(dot);
		});
	}

	function setStatus(message) {
		if (statusLabel) statusLabel.textContent = message;
	}

	async function exportSlides() {
		if (exporting || !slides.length) return;
		if (typeof window.desktopSync?.recapPickFolder != "function") {
			alertModal("Recap export is unavailable in this build.");
			return;
		}
		const folderName = `tarator-recap-${selectedYearKey}`;
		const folder = await window.desktopSync.recapPickFolder(folderName);
		if (!folder) return;
		exporting = true;
		const previousSlide = currentSlide;
		const wasPaused = paused;
		paused = true;
		clearAdvanceTimer();
		section.classList.add("revamped-exporting");
		setStatus("Exporting slides...");
		let exported = 0;
		try {
			stage.scrollIntoView({ block: "center" });
			await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			const bounds = stage.getBoundingClientRect();
			const rect = {
				x: Math.max(0, Math.round(bounds.x)),
				y: Math.max(0, Math.round(bounds.y)),
				width: Math.round(bounds.width),
				height: Math.round(bounds.height),
			};
			for (let index = 0; index < slides.length; index++) {
				showSlide(index, false);
				await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
				await new Promise(resolve => setTimeout(resolve, 120));
				const fileName = `recap-${selectedYearKey}-${String(index + 1).padStart(2, "0")}-${slides[index].dataset.slug}.png`;
				await window.desktopSync.recapCapture({ folder, fileName, rect });
				exported++;
			}
			setStatus(`Exported ${exported} slides`);
		} catch (error) {
			setStatus("Export failed");
			logChange("warn", `Recap export failed: ${error.message ?? String(error)}`);
			alertModal(`Could not export the recap slides: ${error.message ?? String(error)}`);
		} finally {
			showSlide(previousSlide, false);
			section.classList.remove("revamped-exporting");
			paused = wasPaused || stage.matches(":hover");
			exporting = false;
			scheduleAdvance();
		}
	}

	function rebuildSlides() {
		clearAdvanceTimer();
		const data = collectRecap(selectedYearKey);
		statusLabel.textContent = "";
		return buildSlides(data).then(built => {
			slides = built;
			currentSlide = 0;
			stage.innerHTML = "";
			for (const slide of slides) stage.appendChild(slide);
			rebuildDots();
			syncSlideVisibility();
			if (bannerSub) {
				bannerSub.textContent = data.allTime
					? `All time recap: ${humanDuration(data.totals.seconds)} across ${data.totals.plays.toLocaleString()} plays.`
					: `${data.totals.yearLabel} recap: ${humanDuration(data.totals.seconds)} across ${data.totals.plays.toLocaleString()} plays.`;
			}
			scheduleAdvance();
		});
	}

	function openRecap() {
		if (!overlay || !slides.length) return;
		overlay.classList.add("open");
		document.body.style.overflow = "hidden";
		paused = false;
		showSlide(0, true);
	}

	function closeRecap() {
		if (!overlay) return;
		if (exporting) return;
		clearAdvanceTimer();
		paused = true;
		overlay.classList.remove("open");
		document.body.style.overflow = "";
	}

	function bindKeyboard() {
		if (keyboardBound) return;
		keyboardBound = true;
		document.addEventListener("keydown", event => {
			if (!isRecapOpen()) return;
			if (event.key == "Escape") {
				closeRecap();
				return;
			}
			const activeTag = document.activeElement?.tagName;
			if (activeTag == "INPUT" || activeTag == "SELECT" || activeTag == "TEXTAREA") return;
			if (event.key == "ArrowRight") {
				event.preventDefault();
				paused = false;
				showSlide(currentSlide + 1, true);
			} else if (event.key == "ArrowLeft") {
				event.preventDefault();
				paused = false;
				showSlide(currentSlide - 1, true);
			}
		});
	}

	async function build(container, timers, songs) {
		clearAdvanceTimer();
		if (overlay) {
			overlay.remove();
			overlay = null;
		}
		document.body.style.overflow = "";
		exporting = false;
		paused = false;
		currentSlide = 0;
		timersData = timers || [];
		songsData = songs || [];
		playlistRows = await loadPlaylistRows();

		const years = collectYears(timersData);
		if (!years.length && !timersData.length) return;
		const currentYear = new Date().getFullYear();
		const yearKeys = years.map(String);
		if (selectedYearKey == null || (selectedYearKey != "all" && !yearKeys.includes(selectedYearKey))) {
			selectedYearKey = yearKeys.includes(String(currentYear)) ? String(currentYear) : yearKeys[0] || "all";
		}

		section = makeElement("section");
		section.id = "revampedSection";

		const header = makeElement("header", "revamped-header");
		const heading = makeElement("div", "revamped-heading");
		heading.appendChild(makeElement("span", "revamped-eyebrow", "TaratorMusic recap"));
		heading.appendChild(makeElement("h1", "revamped-heading-title", "Your listening, replayed"));
		header.appendChild(heading);

		const controls = makeElement("div", "revamped-controls");
		yearSelect = makeElement("select", "revamped-select");
		yearSelect.id = "revampedYearSelect";
		yearSelect.setAttribute("aria-label", "Recap year");
		for (const year of yearKeys) {
			const option = document.createElement("option");
			option.value = year;
			option.textContent = year;
			if (year == selectedYearKey) option.selected = true;
			yearSelect.appendChild(option);
		}
		const allOption = document.createElement("option");
		allOption.value = "all";
		allOption.textContent = "All time";
		if (selectedYearKey == "all") allOption.selected = true;
		yearSelect.appendChild(allOption);
		yearSelect.addEventListener("change", () => {
			selectedYearKey = yearSelect.value;
			rebuildSlides();
		});
		controls.appendChild(yearSelect);

		exportButton = makeElement("button", "revamped-pill", "Export slides");
		exportButton.addEventListener("click", exportSlides);
		controls.appendChild(exportButton);
		const closeButton = makeElement("button", "revamped-pill", "Close");
		closeButton.id = "revampedClose";
		closeButton.addEventListener("click", closeRecap);
		controls.appendChild(closeButton);
		header.appendChild(controls);
		section.appendChild(header);

		stage = makeElement("div", "revamped-stage");
		stage.id = "revampedStage";
		stage.addEventListener("mouseenter", () => {
			paused = true;
			clearAdvanceTimer();
		});
		stage.addEventListener("mouseleave", () => {
			if (exporting) return;
			paused = false;
			scheduleAdvance();
		});
		section.appendChild(stage);

		const footer = makeElement("footer", "revamped-footer");
		prevButton = makeElement("button", "revamped-nav", "<");
		prevButton.id = "revampedPrev";
		prevButton.setAttribute("aria-label", "Previous slide");
		prevButton.addEventListener("click", () => showSlide(currentSlide - 1, true));
		dotsWrap = makeElement("div", "revamped-dots");
		nextButton = makeElement("button", "revamped-nav", ">");
		nextButton.id = "revampedNext";
		nextButton.setAttribute("aria-label", "Next slide");
		nextButton.addEventListener("click", () => showSlide(currentSlide + 1, true));
		footer.appendChild(prevButton);
		footer.appendChild(dotsWrap);
		footer.appendChild(nextButton);
		section.appendChild(footer);

		statusLabel = makeElement("span", "revamped-status");
		section.appendChild(statusLabel);

		const banner = makeElement("section", "revamped-banner");
		banner.id = "revampedBanner";
		banner.tabIndex = 0;
		banner.setAttribute("role", "button");
		banner.setAttribute("aria-label", "Open your listening recap");
		const bannerText = makeElement("div", "revamped-banner-text");
		bannerText.appendChild(makeElement("span", "revamped-eyebrow", "TaratorMusic recap"));
		bannerText.appendChild(makeElement("h2", "revamped-banner-title", "Your listening, replayed"));
		bannerSub = makeElement("p", "revamped-banner-sub", "Open your recap to see the songs, artists and sessions that shaped your year.");
		bannerText.appendChild(bannerSub);
		banner.appendChild(bannerText);
		const bannerButton = makeElement("button", "revamped-pill revamped-pill-accent", "Open recap");
		bannerButton.id = "revampedOpen";
		bannerButton.addEventListener("click", openRecap);
		banner.appendChild(bannerButton);
		banner.addEventListener("click", event => {
			if (event.target.closest("button")) return;
			openRecap();
		});
		banner.addEventListener("keydown", event => {
			if (event.key != "Enter" && event.key != " ") return;
			event.preventDefault();
			openRecap();
		});
		container.insertBefore(banner, container.firstChild);

		overlay = makeElement("div", "revamped-overlay");
		overlay.id = "revampedOverlay";
		const modal = makeElement("div", "revamped-modal");
		modal.appendChild(section);
		overlay.appendChild(modal);
		overlay.addEventListener("mousedown", event => {
			if (event.target == overlay) closeRecap();
		});
		document.body.appendChild(overlay);

		await rebuildSlides();
		bindKeyboard();
	}

	window.revampedStats = { build };
})();
