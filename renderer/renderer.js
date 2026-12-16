// renderer.js

const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

let taratorFolder, musicFolder, thumbnailFolder, appThumbnailFolder, databasesFolder, backendFolder;
let processFolder, appFilesFolder;
let recommendationsCache = localStorage.getItem("recommendationsCache") || null;
let autoPlayonlaunch = localStorage.getItem("autoPlayonlaunch") == "1";

const sqlitePending = {};
let sqliteCounter = 0;
let sqliteBuffer = "";
let sqliteBinary;

let pathsReady = (async () => {
	taratorFolder = await ipcRenderer.invoke("get-app-base-path");
	processFolder = await ipcRenderer.invoke("get-app-process-path");
	appFilesFolder = await ipcRenderer.invoke("get-app-path");

	backendFolder = path.join(processFolder, "bin");
	appThumbnailFolder = path.join(processFolder, "assets");

	musicFolder = path.join(taratorFolder, "musics");
	thumbnailFolder = path.join(taratorFolder, "thumbnails");
	databasesFolder = path.join(taratorFolder, "taratordb");

	if (!fs.existsSync(musicFolder)) fs.mkdirSync(musicFolder);
	if (!fs.existsSync(thumbnailFolder)) fs.mkdirSync(thumbnailFolder);
	if (!fs.existsSync(databasesFolder)) fs.mkdirSync(databasesFolder);
	if (!fs.existsSync(path.join(taratorFolder, "bin"))) fs.mkdirSync(path.join(taratorFolder, "bin"));
})();

const tabs = document.querySelectorAll(".sidebar div");
const playButton = document.getElementById("playButton");
const pauseButton = document.getElementById("pauseButton");
const volumeControl = document.getElementById("volume");
const videoLength = document.getElementById("video-length");
const videoProgress = document.getElementById("video-progress");
const searchModalInput = document.getElementById("searchModalInput");
const searchModalResults = document.getElementById("searchModalResults");
const content = document.getElementById("content");
const SEARCH_RESULT_LIMIT = 3;
const SEARCH_CANDIDATE_LIMIT = 5000;

// TODO: Clear these variables
const platform = process.platform;
let audioPlayer;
let player = null;
let playingSongsID = "";
let currentPlaylist = null;
let currentPlaylistElement = null;
let playlistPlayedSongs = [];
let playedSongs = [];
let isShuffleActive = false;
let isAutoplayActive = false;
let isLooping = false;
let newPlaylistID = null;
let disableKeyPresses = 0;
let songStartTime = null;
let songPauseStartTime = 0;
let totalPausedTime = 0;
let previousVolume = null;
let searchedSongsUrl;
let downloadingStyle;
let discordRPCstatus;
let discordDaemon = null;
let songDuration = 0;
let isUserSeeking = false;
let playing = false; // If the song should be playing at the moment
let previousItemsPerRow;
let currentPage = 1;
let streamedSongsHtmlMap = new Map();
let lastAuthoritativePosition = 0; // Playing songs position sent by miniaudio
let lastSyncTimestamp = 0; // Current predicted timestamp in JS
let isInterpolating = false; // If song is playing at the moment
let playlistIdsForStartup = []; // At app launch, makes all playlist ID's an array to send to startup_check
let isLoadingRecommendations = false; // If the app is currently loading recommendations (prevents duplication)
let tickTimer = null;
let songQueue = [];
let playlistQueue = [];
let queuedPlaylist = null;
let isQueuedPlaylistExpanded = false;
let draggedQueueItem = null;
let isQueueShuffleActive = false;
let contextSongId = null;
let nextQueueSongIndex = null;

let songNameCache = new Map(); // Song cache
let playlistsMap = new Map(); // Playlist cache
let streamedSongsCache = new Map(); // Streamed songs cache
let notInterestedSongs; // Not interested songs cache
let songLyricsCache = new Map(); // Cache for song lyrics

let musicScrollPos; // Cached value for the scroll position inside the My Music tab
let musicSearchValue; // Cached value for the search bar inside the My Music tab

let sessionTimeSpent = 0;
let rememberautoplay;
let remembershuffle;
let rememberloop;
let rememberspeed;
let volume;
let key_Rewind;
let key_Previous;
let key_PlayPause;
let key_Next;
let key_Skip;
let key_Autoplay;
let key_Shuffle;
let key_Mute;
let key_Speed;
let key_Loop;
let key_searchSong;
let key_randomSong;
let key_randomPlaylist;
let key_lastPlaylist;
let dividevolume;
let displayPage;
let stabiliseVolumeToggle;
let current_version;
let recommendationsAfterDownload;
let pictureInPicture;
let pipShowThumbnail;
let pipShowLyrics;
let key_searchPlaylist;
let key_searchShuffle;
let key_lyrics;
let key_PiP;
let searchResults = [];
let searchResultIndex = 0;
let searchRequestToken = 0;

let popularityFactor;
let artistStrengthFactor;
let similarArtistsFactor;
let userPreferenceFactor;
let artistListenTimeFactor;
let randomFactor;
let ytdlpLastUpdateDate;
let ytdlpVersion;
let lastPipLyricsSongId = "";
let pipTranslationBySong = new Map();
let pipTranslateCurrentOnly = false;

function loadPipTranslationPicks(settingsRow) {
	pipTranslateCurrentOnly = settingsRow?.pipTranslateCurrentOnly == 1;
	pipTranslationBySong = new Map();
	try {
		const stored = JSON.parse(settingsRow?.pipTranslationLanguages || "{}");
		pipTranslationBySong = new Map(Object.entries(stored));
	} catch {
		pipTranslationBySong = new Map();
	}
}

function savePipTranslationPicks() {
	callSqlite({
		db: "settings",
		query: "UPDATE settings SET pipTranslationLanguages = ?",
		args: [JSON.stringify(Object.fromEntries(pipTranslationBySong))],
		fetch: false,
	}).catch(() => {});
}

function setPipTranslation(songId, language) {
	if (!songId) return;
	pipTranslationBySong.set(songId, language || "");
	savePipTranslationPicks();
}

function clearPipTranslation(songId) {
	if (!songId) return;
	pipTranslationBySong.delete(songId);
	savePipTranslationPicks();
}

function getPipTranslationLanguage(songId) {
	if (pipTranslationBySong.has(songId)) return pipTranslationBySong.get(songId);
	const cachedRows = songLyricsCache.get(songId) || [];
	const languages = cachedRows
		.filter(r => r.language)
		.map(r => r.language)
		.sort((a, b) => a.localeCompare(b));
	return languages[0] || "";
}

function getSongTranslationLanguages(songId) {
	const cachedRows = songLyricsCache.get(songId) || [];
	return cachedRows
		.filter(r => r.language)
		.map(r => r.language)
		.sort((a, b) => a.localeCompare(b));
}

const LOG_LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const LOG_LEVEL = LOG_LEVELS[localStorage.getItem("logLevel") || "info"] ?? LOG_LEVELS.info;

function callSqlite({ db, query, args = [], fetch = false }) {
	if (!sqliteBinary || sqliteBinary.killed) {
		return Promise.reject(new Error("sqlite binary not available"));
	}
	return new Promise((resolve, reject) => {
		const id = String(sqliteCounter++);
		sqlitePending[id] = res => (res.error ? reject(new Error(res.error)) : resolve(res.rows ?? []));
		sqliteBinary.stdin.write(JSON.stringify({ id, db, query, args, fetch }) + "\n", err => {
			if (err) {
				delete sqlitePending[id];
				reject(err);
			}
		});
	});
}

async function initialiseDatabases() {
	sqliteBinary = spawn(path.join(backendFolder, "./sqlite"), [databasesFolder], {
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});

	sqliteBinary.stdout.on("data", chunk => {
		sqliteBuffer += chunk.toString();
		const lines = sqliteBuffer.split("\n");
		sqliteBuffer = lines.pop();
		for (const line of lines) {
			if (!line.trim()) continue;

			const trimmed = line.trim();
			if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
				logChange("warn", `non-JSON output from sqlite: ${trimmed}`);
				continue;
			}

			try {
				const res = JSON.parse(trimmed);
				if (sqlitePending[res.id]) {
					sqlitePending[res.id](res);
					delete sqlitePending[res.id];
				} else {
					// fallback for windows, possibly mac too
					const firstKey = Object.keys(sqlitePending)[0];
					if (firstKey) {
						sqlitePending[firstKey](res);
						delete sqlitePending[firstKey];
					} else {
						logChange("warn", `Received response but no pending requests: ${res}`);
					}
				}
			} catch (error) {
				logChange("error", `failed to parse response: ${error.message ?? String(error)} at line: ${trimmed}`);
			}
		}
	});

	sqliteBinary.stderr.on("data", data => {
		logChange("error", `go stderr: ${data.toString()}`);
	});

	sqliteBinary.on("error", error => {
		logChange("error", `failed to start sqlite binary: ${error.message ?? String(error)}`);
		const err = new Error(`sqlite binary error: ${error.message ?? String(error)}`);
		for (const id of Object.keys(sqlitePending)) {
			sqlitePending[id]({ error: err.message });
			delete sqlitePending[id];
		}
	});

	sqliteBinary.on("close", code => {
		logChange("info", `go process exited with code ${code}`);
		if (code !== 0) {
			const err = new Error(`sqlite process exited with code ${code}`);
			for (const id of Object.keys(sqlitePending)) {
				sqlitePending[id]({ error: err.message });
				delete sqlitePending[id];
			}
		}
	});

	await Promise.all(
		[
			["linetime_selected_binary", "TEXT DEFAULT ''"],
			["linetime_selected_model", "TEXT DEFAULT ''"],
			["linetime_sizes_json", "TEXT DEFAULT '{}'"],
			["external_paths_json", "TEXT DEFAULT '{}'"],
		].map(([column, definition]) => callSqlite({ db: "settings", query: `ALTER TABLE statistics ADD COLUMN ${column} ${definition}` }).catch(() => {})),
	);

	const [stats] = await callSqlite({
		db: "settings",
		query: "SELECT ytdlp_last_update_date, ytdlp_version, linetime_selected_whisper, linetime_selected_binary, linetime_selected_model, linetime_sizes_json, external_paths_json FROM statistics LIMIT 1",
		fetch: true,
	});
	ytdlpLastUpdateDate = stats?.ytdlp_last_update_date || 0;
	ytdlpVersion = stats?.ytdlp_version || "";
	linetimeSelected.binary = stats?.linetime_selected_binary || "";
	linetimeSelected.model = stats?.linetime_selected_model || "";
	linetimeSelected.whisper = stats?.linetime_selected_whisper || "";
	linetimeReleaseSizes = parseJsonObject(stats?.linetime_sizes_json);
	externalPaths = parseJsonObject(stats?.external_paths_json);

	const [settingsRow] = await callSqlite({ db: "settings", query: "SELECT * FROM settings LIMIT 1", fetch: true });

	key_Rewind = settingsRow.key_Rewind;
	key_Previous = settingsRow.key_Previous;
	key_PlayPause = settingsRow.key_PlayPause;
	key_Next = settingsRow.key_Next;
	key_Skip = settingsRow.key_Skip;
	key_Autoplay = settingsRow.key_Autoplay;
	key_Shuffle = settingsRow.key_Shuffle;
	key_Mute = settingsRow.key_Mute;
	key_Speed = settingsRow.key_Speed;
	key_Loop = settingsRow.key_Loop;
	key_searchSong = settingsRow.key_searchSong;
	key_randomSong = settingsRow.key_randomSong;
	key_randomPlaylist = settingsRow.key_randomPlaylist;
	key_lastPlaylist = settingsRow.key_lastPlaylist;
	key_searchPlaylist = settingsRow.key_searchPlaylist;
	key_searchShuffle = settingsRow.key_searchShuffle;
	key_lyrics = settingsRow.key_lyrics;
	key_PiP = settingsRow.key_PiP;
	rememberautoplay = settingsRow.rememberautoplay;
	remembershuffle = settingsRow.remembershuffle;
	rememberloop = settingsRow.rememberloop;
	rememberspeed = settingsRow.rememberspeed;
	volume = settingsRow.volume / 100 / settingsRow.dividevolume;
	dividevolume = settingsRow.dividevolume;
	displayPage = settingsRow.displayPage;
	musicMode = settingsRow.musicMode;
	if (musicMode == "stream" && !isYtdlpInstalled()) {
		musicMode = "offline";
		callSqlite({ db: "settings", query: "UPDATE settings SET musicMode = ?", args: [musicMode], fetch: false });
	}
	stabiliseVolumeToggle = settingsRow.stabiliseVolumeToggle;
	current_version = settingsRow.current_version;
	recommendationsAfterDownload = settingsRow.recommendationsAfterDownload;
	pictureInPicture = settingsRow.pictureInPicture;
	pipShowThumbnail = settingsRow.pipShowThumbnail;
	pipShowLyrics = settingsRow.pipShowLyrics;
	popularityFactor = settingsRow.popularityFactor;
	artistStrengthFactor = settingsRow.artistStrengthFactor;
	similarArtistsFactor = settingsRow.similarArtistsFactor;
	userPreferenceFactor = settingsRow.userPreferenceFactor;
	artistListenTimeFactor = settingsRow.artistListenTimeFactor;
	randomFactor = settingsRow.randomFactor;
	discordRPCstatus = settingsRow.dc_rpc == 1;

	return settingsRow;
}

function startAudioPlayer() {
	audioPlayer = spawn(path.join(backendFolder, "player"), [], {
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
		env: { ...process.env, YTDLP_PATH: getYtDlpPath(), FFMPEG_PATH: ffmpegPath },
	});

	audioPlayer.stderr.on("data", data => {
		const msg = data.toString().trim();
		const isError = msg.includes("Failed") || msg.includes("error") || msg.includes("Error");
		logChange(isError ? "error" : "debug", `player: ${msg}`);
	});
	audioPlayer.on("error", err => {
		logChange("error", `Player process error: ${err.message}`);
	});
	audioPlayer.on("exit", (code, signal) => {
		if (code !== null && code !== 0) {
			logChange("error", `Player process exited with code ${code}`);
		} else if (signal) {
			logChange("error", `Player process killed by signal ${signal}`);
		}
	});

	const showStopped = () => {
		isInterpolating = false;
		playButton.style.display = "inline-block";
		pauseButton.style.display = "none";
		if (playingSongsID) songPauseStartTime = Math.floor(Date.now() / 1000);
		if (player) player.playbackStatus = "Paused";
		playing = false;
		updateProgressPaused();
	};

	audioPlayer.stdout.on("data", data => {
		for (const line of data.toString().split("\n")) {
			const trimmed = line.trim();
			if (!trimmed) continue;

			if (trimmed.startsWith("EV_POSITION ")) {
				const pos = parseFloat(trimmed.slice(12));
				if (!Number.isNaN(pos) && !isUserSeeking) {
					lastAuthoritativePosition = pos;
					lastSyncTimestamp = performance.now();
					isInterpolating = true;
				}
			} else if (trimmed == "EV_ENDED") {
				if (songQueue.length > 0 || queuedPlaylist?.songs.length > 0 || playlistQueue.length > 0 || isAutoplayActive) {
					isInterpolating = false;
					playNextSong();
				} else {
					queuedPlaylist = null;
					updateQueueDisplay();
					showStopped();
				}
			} else if (trimmed.startsWith("EV_ERROR")) {
				logChange("error", `Player stream error: ${trimmed.slice(9)}`);
				showStopped();
				alertModal(trimmed.slice(9));
			} else if (trimmed == "EV_PAUSED") {
				isInterpolating = false;
				playButton.style.display = "inline-block";
				pauseButton.style.display = "none";
				playing = false;
				updateProgressPaused();
			} else if (trimmed == "EV_RESUMED") {
				lastSyncTimestamp = performance.now();
				isInterpolating = true;
				playButton.style.display = "none";
				pauseButton.style.display = "inline-block";
				playing = true;
				scheduleTick();
				updateProgressPaused();
			}
		}
	});

	scheduleTick();
}

function applySettingsToUi(settingsRow) {
	const keybindLabels = {
		settingsRewind: "key_Rewind",
		settingsPrevious: "key_Previous",
		settingsPlayPause: "key_PlayPause",
		settingsNext: "key_Next",
		settingsSkip: "key_Skip",
		settingsAutoplay: "key_Autoplay",
		settingsShuffle: "key_Shuffle",
		settingsMute: "key_Mute",
		settingsSpeed: "key_Speed",
		settingsLoop: "key_Loop",
		settingsSearchSong: "key_searchSong",
		settingsRandomSong: "key_randomSong",
		settingsRandomPlaylist: "key_randomPlaylist",
		settingsLastPlaylist: "key_lastPlaylist",
		settingsSearchPlaylist: "key_searchPlaylist",
		settingsSearchShuffle: "key_searchShuffle",
		settingsOpenLyrics: "key_lyrics",
		settingsPiP: "key_PiP",
	};
	for (const [id, key] of Object.entries(keybindLabels)) {
		document.getElementById(id).innerHTML = settingsRow[key];
	}

	if (settingsRow.background.includes("#")) {
		document.body.style.background = settingsRow.background;
	} else {
		document.body.className = `bg-gradient-${settingsRow.background}`;
	}

	const icons = {
		backwardButton: "backward.svg",
		previousSongButton: "previous.svg",
		playButton: "play.svg",
		pauseButton: "pause.svg",
		nextSongButton: "next.svg",
		forwardButton: "forward.svg",
		autoplayButton: "redAutoplay.svg",
		shuffleButton: "redShuffle.svg",
		muteButton: "mute_on.svg",
		speedButton: "speed.svg",
		loopButton: "redLoop.svg",
		songSettingsButton: "adjustments.svg",
	};
    
	for (const [id, file] of Object.entries(icons)) {
		const el = document.getElementById(id);
		if (el) el.innerHTML = `<img src="${path.join(appThumbnailFolder, file)}" alt="${file.split(".")[0]}">`;
	}

	document.getElementById("queuePreviewIcon").src = path.join(appThumbnailFolder, "next.svg");
	volumeControl.value = volume * 100 * dividevolume;

	if (rememberautoplay) toggleAutoplay();
	if (remembershuffle) toggleShuffle();
	if (rememberloop) toggleLoop();
	updateProgressPaused();

	[popularityFactor, artistStrengthFactor, similarArtistsFactor, userPreferenceFactor, artistListenTimeFactor, randomFactor].forEach((value, i) => {
		document.getElementById(`weight${i + 1}`).value = value;
	});

	const divideVolumeSelect = document.getElementById("dividevolume");
	const divideVolumeIndex = [...divideVolumeSelect.options].findIndex(option => option.value == dividevolume);
	if (divideVolumeIndex >= 0) divideVolumeSelect.selectedIndex = divideVolumeIndex;

	document.getElementById("toggleSwitchDiscord").checked = discordRPCstatus;
	document.getElementById("autoPlayonlaunch").checked = autoPlayonlaunch;
	document.getElementById("stabiliseVolumeToggle").checked = stabiliseVolumeToggle == 1;
	document.getElementById("recommendationsToggle").checked = recommendationsAfterDownload == 1;
	document.getElementById("pictureInPictureToggle").checked = pictureInPicture == 1;
	document.getElementById("pipThumbnailToggle").checked = pipShowThumbnail == 1;
	document.getElementById("pipLyricsToggle").checked = pipShowLyrics == 1;
	document.getElementById("logLevelSelect").value = localStorage.getItem("logLevel") || "info";

	loadPipTranslationPicks(settingsRow);

	if (pictureInPicture == 1) {
		ipcRenderer.send("open-miniplayer", { assetsFolder: appThumbnailFolder, pipShowThumbnail, pipShowLyrics, volume: Number(settingsRow.volume) });
		sendKeybindsToPiP();
	}
}

async function loadCaches() {
	notInterestedSongs = await callSqlite({ db: "musics", query: "SELECT song_id, song_name FROM not_interested", fetch: true });

	const [songsRows, streamsRows] = await Promise.all([
		callSqlite({
			db: "musics",
			query: "SELECT song_id, song_length, song_url, song_name, song_extension, stabilised, size, thumbnail_extension, genre, artist, language FROM songs",
			fetch: true,
		}),
		callSqlite({
			db: "musics",
			query: "SELECT song_id, song_name, thumbnail_url, length, artist, genre, language FROM streams",
			fetch: true,
		}),
	]);

	for (const row of songsRows) {
		songNameCache.set(row.song_id, {
			song_name: row.song_name,
			song_length: row.song_length,
			song_extension: row.song_extension,
			song_url: row.song_url,
			thumbnail_extension: row.thumbnail_extension,
			stabilised: row.stabilised,
			size: row.size,
			genre: row.genre,
			artist: row.artist,
			language: row.language,
		});
	}

	for (const row of streamsRows) {
		streamedSongsCache.set(row.song_id, {
			song_name: row.song_name,
			thumbnail_url: row.thumbnail_url,
			length: row.length,
			artist: row.artist,
			genre: row.genre,
			language: row.language,
		});
	}

	await getPlaylists(false);
}

setInterval(async () => {
	sessionTimeSpent += 60;
	await callSqlite({
		db: "settings",
		query: "UPDATE statistics SET total_time_spent = total_time_spent + 60",
		args: [],
		fetch: false,
	});
}, 60000);

tabs.forEach(tab => {
	tab.addEventListener("click", () => {
		if (document.getElementById("my-music-content").style.display == "flex") {
			musicScrollPos = document.getElementById("music-list-container").scrollTop;
		}
		tabs.forEach(div => div.classList.remove("active"));
		tab.classList.add("active");

		const tabContentId = `${tab.id}-content`;
		document.querySelectorAll(".tab-content").forEach(content => {
			content.classList.add("hidden");
			if (content.id == tabContentId) {
				content.classList.remove("hidden");
				document.getElementById("main-menu-content").style.display = "none";
				document.getElementById("my-music-content").style.display = "none";
				document.getElementById("playlists-content").style.display = "none";
				document.getElementById("settings-content").style.display = "none";
				document.getElementById("statistics-content").style.display = "none";

				window.scrollTo(0, 0);
				if (content.id == "main-menu-content") {
					document.getElementById("main-menu-content").style.display = "flex";
				} else if (content.id == "my-music-content") {
					document.getElementById("my-music-content").style.display = "flex";
					myMusicOnClick();
				} else if (content.id == "playlists-content") {
					document.getElementById("playlists-content").style.display = "grid";
				} else if (content.id == "settings-content") {
					document.getElementById("settings-content").style.display = "flex";
					if (typeof switchSettingsTab == "function") switchSettingsTab("keybinds");
					refreshYtdlpStatus();
					if (typeof refreshStabiliseCount == "function") refreshStabiliseCount();
					refreshLinetimeStatus();
				} else if (content.id == "statistics-content") {
					loadNewPage("statistics");
				}

				setupLazyBackgrounds();
			}
		});
	});
});

async function myMusicOnClick() {
	const myMusicContent = document.getElementById("my-music-content");
	myMusicContent.innerHTML = "";

	const controlsBar = document.createElement("div");
	controlsBar.id = "controlsBar";

	const musicSearchParts = document.createElement("div");
	musicSearchParts.className = "beatifullyCenteredRow";

	const musicSearchInput = document.createElement("input");
	musicSearchInput.dataset.tooltip = "Search for a song";
	musicSearchInput.type = "text";
	musicSearchInput.id = "music-search";

	musicSearchInput.addEventListener("input", () => {
		musicSearchValue = musicSearchInput.value;
		currentPage = 1;
		musicMode == "offline" && renderMusics();
	});

	const musicSearchInputAmount = document.createElement("input");
	musicSearchInputAmount.dataset.tooltip = "Amount of songs to search";
	musicSearchInputAmount.id = "musicSearchInputAmount";
	musicSearchInputAmount.value = "4";
	musicSearchInputAmount.style.cursor = "unset !important";
	const musicSearchEnterButton = document.createElement("button");
	musicSearchEnterButton.dataset.tooltip = "Search";
	musicSearchEnterButton.id = "musicSearchEnterButton";
	musicSearchEnterButton.innerText = "↵";
	musicSearchEnterButton.addEventListener("click", searchYoutubeInMusics);
	const musicSearchRefreshButton = document.createElement("button");
	musicSearchRefreshButton.dataset.tooltip = "Refresh Recommendations";
	musicSearchRefreshButton.id = "musicSearchRefreshButton";
	musicSearchRefreshButton.style.backgroundImage = `url("file://${path.join(appThumbnailFolder, "refresh.svg").replace(/\\/g, "/")}")`; // TODO: Move to css
	musicSearchRefreshButton.style.backgroundSize = "cover";
	musicSearchRefreshButton.style.backgroundRepeat = "no-repeat";
	musicSearchRefreshButton.style.backgroundPosition = "center";
	musicSearchRefreshButton.addEventListener("click", () => {
		localStorage.setItem("recommendationsCache", null);
		renderMusics();
	});

	const musicSearchHelpButton = document.createElement("button");
	musicSearchHelpButton.dataset.tooltip = "Search help";
	musicSearchHelpButton.id = "musicSearchHelpButton";
	musicSearchHelpButton.innerText = "?";
	musicSearchHelpButton.addEventListener("click", showSearchHelpModal);

	const tooltipElements = [musicSearchInput, musicSearchInputAmount, musicSearchEnterButton, musicSearchRefreshButton, musicSearchHelpButton];

	tooltipElements.forEach(el => {
		let tooltipTimeoutId;

		el.addEventListener("mouseenter", e => {
			trackPointerPosition(e);
			tooltipTimeoutId = setTimeout(() => showTooltip(el), 1000);
		});

		el.addEventListener("mousemove", () => positionTooltip());

		el.addEventListener("mouseleave", () => {
			clearTimeout(tooltipTimeoutId);
			hideTooltip();
		});
	});

	const displayPageSelect = document.createElement("select");
	displayPageSelect.id = "display-count";

	const musicModeSelect = document.createElement("select");
	musicModeSelect.id = "music-mode-select";

	const buttonLeft = document.createElement("button");
	const buttonRight = document.createElement("button");
	buttonLeft.className = "pageScrollButtons";
	buttonRight.className = "pageScrollButtons";
	buttonLeft.innerText = "<";
	buttonRight.innerText = ">";
	buttonLeft.id = "leftPageButton";
	buttonRight.id = "rightPageButton";
	const buttonContainer = document.createElement("div");

	const pagePicker = document.createElement("select");
	pagePicker.id = "pagePicker";
	pagePicker.style.cssText = "width:7vw;height:3.5vh;font-size:2.2vh;border:none;text-align:center;background-color:rgba(0,0,0,0.8);color:white;cursor:pointer;";
	pagePicker.onchange = () => {
		currentPage = parseInt(pagePicker.value);
		renderMusics();
	};

	buttonLeft.addEventListener("click", () => {
		if (currentPage != 1) currentPage--;
		renderMusics();
	});

	buttonRight.addEventListener("click", () => {
		if (Math.ceil(songNameCache.size / (3 * previousItemsPerRow)) != currentPage) currentPage++;
		renderMusics();
	});

	const availableRowCounts = ["scroll", "page"];
	availableRowCounts.forEach(rowCount => {
		const optionElement = document.createElement("option");
		optionElement.value = rowCount;
		optionElement.innerText = rowCount == "scroll" || rowCount == null ? "Scroll Mode" : "Page Mode";
		if (rowCount == displayPage) optionElement.selected = true;
		displayPageSelect.appendChild(optionElement);
	});

	displayPageSelect.onchange = () => {
		const selectedValue = displayPageSelect.value;
		callSqlite({
			db: "settings",
			query: "UPDATE settings SET displayPage = ?",
			args: [selectedValue],
			fetch: false,
		});
		displayPage = selectedValue;
		renderMusics();
	};

	const availableMusicModes = ["offline", "stream"];
	availableMusicModes.forEach(mode => {
		const optionElement = document.createElement("option");
		optionElement.value = mode;
		if (mode == "offline" || mode == null) {
			optionElement.innerText = "Offline Mode";
		} else if (mode == "stream") {
			optionElement.innerText = "Stream Mode";
		}
		if (mode == musicMode) optionElement.selected = true;
		musicModeSelect.appendChild(optionElement);
	});

	musicModeSelect.onchange = async () => {
		const selectedValue = musicModeSelect.value;
		if (selectedValue == "stream" && !(await requireYtdlp())) {
			musicModeSelect.value = musicMode;
			return;
		}
		callSqlite({
			db: "settings",
			query: "UPDATE settings SET musicMode = ?",
			args: [selectedValue],
			fetch: false,
		});
		musicMode = selectedValue;
		changeSearchBar();
		renderMusics();
	};

	musicSearchParts.appendChild(musicSearchInput);
	musicSearchParts.appendChild(musicSearchInputAmount);
	musicSearchParts.appendChild(musicSearchEnterButton);
	musicSearchParts.appendChild(musicSearchRefreshButton);
	musicSearchParts.appendChild(musicSearchHelpButton);
	controlsBar.appendChild(musicSearchParts);
	controlsBar.appendChild(musicModeSelect);
	controlsBar.appendChild(buttonContainer);
	buttonContainer.appendChild(buttonLeft);
	buttonContainer.appendChild(displayPageSelect);
	buttonContainer.appendChild(pagePicker);
	buttonContainer.appendChild(buttonRight);
	myMusicContent.appendChild(controlsBar);

	const musicListContainer = document.createElement("div");
	musicListContainer.id = "music-list-container";
	musicListContainer.className = "scrollArea";
	musicListContainer.innerHTML = "";

	myMusicContent.appendChild(musicListContainer);

	renderMusics(true);
	changeSearchBar();
}

function changeSearchBar() {
	const musicSearchInputAmount = document.getElementById("musicSearchInputAmount");
	const musicSearchEnterButton = document.getElementById("musicSearchEnterButton");
	const musicSearchRefreshButton = document.getElementById("musicSearchRefreshButton");
	const musicSearchHelpButton = document.getElementById("musicSearchHelpButton");
	document.getElementById("music-search").value = "";

	if (musicMode == "offline") {
		musicSearchInputAmount.disabled = true;
		musicSearchInputAmount.style.cursor = "not-allowed";
		musicSearchInputAmount.style.backgroundColor = "rgba(80,80,80,0.95)";

		musicSearchEnterButton.disabled = true;
		musicSearchEnterButton.style.cursor = "not-allowed";
		musicSearchEnterButton.style.backgroundColor = "rgba(80,80,80,0.95)";

		musicSearchRefreshButton.disabled = true;
		musicSearchRefreshButton.style.cursor = "not-allowed";
		musicSearchRefreshButton.style.backgroundColor = "rgba(80,80,80,0.95)";

		musicSearchHelpButton.disabled = false;
		musicSearchHelpButton.style.cursor = "pointer";
		musicSearchHelpButton.style.backgroundColor = "rgba(0,0,0,0.8)";
	} else {
		musicSearchInputAmount.disabled = false;
		musicSearchInputAmount.style.cursor = "unset";
		musicSearchInputAmount.style.backgroundColor = "rgba(0,0,0,0.8)";

		musicSearchEnterButton.disabled = false;
		musicSearchEnterButton.style.cursor = "pointer";
		musicSearchEnterButton.style.backgroundColor = "rgba(0,0,0,0.8)";

		musicSearchRefreshButton.disabled = false;
		musicSearchRefreshButton.style.cursor = "pointer";
		musicSearchRefreshButton.style.backgroundColor = "rgba(0,0,0,0.8)";

		musicSearchHelpButton.disabled = true;
		musicSearchHelpButton.style.cursor = "not-allowed";
		musicSearchHelpButton.style.backgroundColor = "rgba(80,80,80,0.95)";
	}
}

async function searchYoutubeInMusics() {
	await loadJSFile("download_music");
	const container = document.getElementById("music-list-container");

	if (musicMode == "stream" && document.getElementById("music-search").value != "") {
		container.innerHTML = "Loading...";
		const searchedThing = document.getElementById("music-search").value;
		const goal = Number(document.getElementById("musicSearchInputAmount").value);
		const target = Number.isFinite(goal) && goal > 0 ? Math.floor(goal) : 20;

		(async () => {
			streamedSongsHtmlMap = new Map();
			const existingSongUrls = new Set(
				Array.from(songNameCache.values())
					.map(song => (song.song_url ? extractYoutubeVideoId(song.song_url) : null))
					.filter(Boolean),
			);
			const notInterestedIds = new Set(notInterestedSongs.map(row => row.song_id));
			let items = [];
			let requested = target;
			try {
				const searchYouTube = require(path.join(appFilesFolder, "renderer", "ytsr"));
				while (true) {
					items = await searchYouTube(searchedThing, requested);
					const usable = items.filter(info => !notInterestedIds.has(info.id) && !existingSongUrls.has(info.id)).length;
					if (usable >= target || items.length < requested || requested >= 100) break;
					requested = Math.min(requested * 2, 100);
				}
			} catch (error) {
				const message = error?.message ?? String(error);
				logChange("error", message);
				container.innerHTML = "";
				await alertModal(message);
				return;
			}

			container.innerHTML = "";

			let errorShown = false;
			let shown = 0;

			for (let i = 0; i < items.length; i++) {
				try {
					const info = items[i];
					const videoTitle = info.title;
					const songID = info.id;
					const songLength = info.duration;
					const thumbnailUrl = info.thumbnail ?? null;

					if (notInterestedIds.has(songID)) continue;

					await callSqlite({
						db: "musics",
						query: "INSERT OR IGNORE INTO streams (song_id, song_name, thumbnail_url, length, artist, genre, language) VALUES (?, ?, ?, ?, ?, ?, ?)",
						args: [songID, videoTitle, thumbnailUrl, songLength, null, null, null],
						fetch: false,
					});

					if (!streamedSongsCache.has(songID)) {
						streamedSongsCache.set(songID, {
							song_name: videoTitle,
							thumbnail_url: thumbnailUrl,
							length: songLength,
							artist: null,
							genre: null,
							language: null,
						});
					}

					if (existingSongUrls.has(songID)) {
						await callSqlite({
							db: "musics",
							query: "INSERT INTO not_interested (song_id, song_name) VALUES (?, ?)",
							args: [songID, videoTitle],
							fetch: false,
						});
						notInterestedSongs.push({ song_id: songID, song_name: videoTitle });
						continue;
					}

					const fullSong = {
						id: songID,
						name: videoTitle,
						thumbnail: thumbnailUrl,
						length: songLength,
					};

					streamedSongsHtmlMap.set(songID, fullSong);
					localStorage.setItem("recommendationsCache", JSON.stringify([...streamedSongsHtmlMap]));

					const musicElement = createMusicElement(fullSong);
					if (fullSong.id == removeExtensions(playingSongsID)) musicElement.classList.add("playing");
					musicElement.addEventListener("click", () => playMusic(fullSong.id, null));
					if (musicMode == "stream") {
						container.appendChild(musicElement);
					} else {
						return;
					}
					setupLazyBackgrounds();
					shown++;
					if (shown >= target) break;
				} catch (error) {
					const message = error?.message ?? String(error);
					logChange("error", message);
					if (!errorShown) {
						errorShown = true;
						await alertModal(message);
					}
				}
			}
		})();
	}
	const totalPages = musicMode == "offline" ? Math.ceil(filteredSongs.length / (3 * previousItemsPerRow)) : Math.ceil(streamedSongsHtmlMap.size / (3 * previousItemsPerRow));
	document.querySelectorAll(".pageScrollButtons").forEach(button => {
		const isFirstPage = currentPage <= 1;
		const isLastPage = currentPage >= totalPages;
		button.disabled = displayPage == "scroll" || (button.id == "leftPageButton" && isFirstPage) || (button.id == "rightPageButton" && isLastPage);
	});

	setupLazyBackgrounds();
	if (musicScrollPos) document.getElementById("music-list-container").scrollTop = musicScrollPos;
	if (musicSearchValue) document.getElementById("music-search").value = musicSearchValue;
}

function filterSongs(searchValue) {
	const playlistsBySong = new Map();
	for (const playlist of playlistsMap.values()) {
		if (playlist.id == "SEARCH_SHUFFLE") continue;
		const playlistName = normalizeText(playlist.name);
		if (!playlistName) continue;
		for (const song_id of playlist.songs || []) {
			if (!playlistsBySong.has(song_id)) playlistsBySong.set(song_id, []);
			playlistsBySong.get(song_id).push(playlistName);
		}
	}

	const songs = Array.from(songNameCache.entries())
		.map(([song_id, data]) => {
			const lyricEntries = songLyricsCache.get(song_id) || [];
			const original = lyricEntries.find(e => !e.language);
			const translations = lyricEntries.filter(e => e.language);
			const lyricsText = original?.lyrics || "";
			const translationText = translations.map(e => e.lyrics || "").join("\n");

			return {
				id: song_id,
				name: `${song_id}.${data.song_extension}`,
				thumbnail: `file://${song_id}.${data.thumbnail_extension}`,
				length: data.song_length || 0,
				song_name: data.song_name,
				artist: data.artist,
				genre: data.genre,
				language: data.language,
				thumbnail_extension: data.thumbnail_extension,
				stabilised: data.stabilised == 1,
				interested: !Array.isArray(notInterestedSongs) || !notInterestedSongs.some(ni => ni.song_id == song_id),
				hasLyrics: !!lyricsText.trim(),
				hasTimestampedLyrics: !!(original?.synced_lyrics || "").trim(),
				hasTranslations: translations.length > 0,
				playlists: playlistsBySong.get(song_id) || [],
				lyricsText,
				translationText,
			};
		})
		.sort((a, b) => normalizeText(a.song_name).localeCompare(normalizeText(b.song_name)));

	if (!searchValue) return songs;

	const tokenize = input => {
		const tokens = [];
		let i = 0;
		while (i < input.length) {
			const playlistPrefix = input.slice(i, i + 9).toLowerCase();
			if (playlistPrefix == "playlist:" || playlistPrefix == "playlist.") {
				i += 9;
				while (i < input.length && input[i] == " ") i++;
				let value = "";
				if (input[i] == '"') {
					let j = i + 1;
					while (j < input.length && input[j] != '"') j++;
					value = input.slice(i + 1, j);
					i = j + 1;
				} else {
					let j = i;
					while (j < input.length && input[j] != " " && !'"!+,&|'.includes(input[j])) j++;
					value = input.slice(i, j).trim();
					i = j;
				}
				while (i < input.length && input[i] == " ") i++;
				tokens.push({ type: "term", value: `playlist:${value}`, exact: false });
			} else if (input[i] == '"') {
				let j = i + 1;
				while (j < input.length && input[j] != '"') j++;
				tokens.push({ type: "term", value: input.slice(i + 1, j), exact: true });
				i = j + 1;
			} else if (input.slice(i, i + 2) == "||") {
				tokens.push({ type: "op", value: "||" });
				i += 2;
			} else if (input.slice(i, i + 2) == "&&") {
				tokens.push({ type: "op", value: "&&" });
				i += 2;
			} else if (input[i] == "!") {
				tokens.push({ type: "op", value: "!" });
				i++;
			} else if (input[i] == ",") {
				tokens.push({ type: "op", value: "||" });
				i++;
			} else if (input[i] == "+") {
				tokens.push({ type: "op", value: "&&" });
				i++;
			} else {
				let j = i;
				while (j < input.length && !'"!+,&|'.includes(input[j])) j++;
				if (j > i) tokens.push({ type: "term", value: input.slice(i, j).trim(), exact: false });
				i = j > i ? j : i + 1;
			}
		}
		return tokens;
	};

	const ensureFlag = value => {
		if (value == "yes" || value == "true" || value == "1") return true;
		if (value == "no" || value == "false" || value == "0") return false;
		return null;
	};

	const matchSong = (song, tokens) => {
		const coreFields = [song.song_name, song.artist, song.genre, song.language, song.id?.toString()];
		const searchFields = [...coreFields, song.lyricsText, song.translationText];

		const matchField = (field, value) => {
			if (field == "playlist") {
				const wanted = normalizeText(value);
				if (!wanted) return false;
				return song.playlists.some(playlistName => playlistName.includes(wanted));
			}
			const flag = ensureFlag(value);
			if (field == "interested") return flag != null ? (flag ? song.interested : !song.interested) : false;
			if (field == "stabilised") return flag != null ? (flag ? song.stabilised : !song.stabilised) : false;
			if (field == "lyrics") return flag != null ? (flag ? song.hasLyrics : !song.hasLyrics) : false;
			if (field == "timestamped") return flag != null ? (flag ? song.hasTimestampedLyrics : !song.hasTimestampedLyrics) : false;
			if (field == "translations") return flag != null ? (flag ? song.hasTranslations : !song.hasTranslations) : false;
			return false;
		};

		const matchTerm = (term, exact) => {
			if (term == " ") return coreFields.some(f => !f || String(f).trim() == "");

			const fieldMatch = term.match(/^([a-z]+):(.+)$/i);
			if (fieldMatch) return matchField(fieldMatch[1].toLowerCase(), fieldMatch[2].trim());

			const normalizedTerm = normalizeText(term);
			return searchFields.some(f => {
				if (!f) return false;
				const v = normalizeText(f);
				return exact ? v == normalizedTerm : v.includes(normalizedTerm);
			});
		};

		const parse = tkns => {
			let pos = 0;

			const parseOr = () => {
				let left = parseAnd();
				while (pos < tkns.length && tkns[pos]?.value == "||") {
					pos++;
					left = left || parseAnd();
				}
				return left;
			};

			const parseAnd = () => {
				let left = parseUnary();
				while (pos < tkns.length && tkns[pos]?.value == "&&") {
					pos++;
					left = left && parseUnary();
				}
				return left;
			};

			const parseUnary = () => {
				if (pos < tkns.length && tkns[pos]?.value == "!") {
					pos++;
					return !parseUnary();
				}
				return parsePrimary();
			};

			const parsePrimary = () => {
				if (pos >= tkns.length) return false;
				const token = tkns[pos++];
				if (token.type == "term") return matchTerm(token.value, token.exact);
				return false;
			};

			return parseOr();
		};

		return parse(tokens);
	};

	const raw = tokenize(searchValue);
	if (!raw.length) return songs;

	const implicitAnded = [];
	for (let i = 0; i < raw.length; i++) {
		implicitAnded.push(raw[i]);
		if (raw[i].type == "term" && i + 1 < raw.length && raw[i + 1].type == "term") {
			implicitAnded.push({ type: "op", value: "&&" });
		}
	}

	return songs.filter(song => matchSong(song, implicitAnded));
}

function showSearchHelpModal() {
	const overlay = document.createElement("div");
	overlay.className = "confirm-modal-overlay";
	overlay._comparisonCleanup = () => overlay.remove();

	const modal = document.createElement("div");
	modal.className = "confirm-modal help-modal";

	const title = document.createElement("h3");
	title.textContent = "My Music Search Tips";
	modal.appendChild(title);

	const intro = document.createElement("p");
	intro.textContent = "These work in Offline Mode. Searches check the song name, artist, genre, language, song id, lyrics and lyric translations. Matching ignores case and accents (umlaut A = A).";
	modal.appendChild(intro);

	const list = document.createElement("div");
	list.className = "help-modal-list";

	const items = [
		{ cmd: '"exact name"', desc: "Exact match: the whole field must equal the text inside the quotes." },
		{ cmd: "word1 word2", desc: "Terms separated by a space are ANDed together." },
		{ cmd: "word1 && word2  /  word1 + word2", desc: "AND: both terms must match, in any of the searched fields." },
		{ cmd: "word1 || word2  /  word1, word2", desc: "OR: at least one of the terms must match." },
		{ cmd: "!word", desc: "NOT: excludes songs containing this term." },
		{ cmd: '" "', desc: "A space inside quotes matches songs that have an empty field (missing artist, genre or language)." },
		{ cmd: "interested:yes  /  interested:no", desc: "Songs you are interested in, or marked as not interested." },
		{ cmd: "stabilised:yes  /  stabilised:no", desc: "Songs whose volume has been stabilised, or not." },
		{ cmd: "lyrics:yes  /  lyrics:no", desc: "Songs that have lyrics saved, or do not have lyrics." },
		{ cmd: "timestamped:yes  /  timestamped:no", desc: "Songs that have timestamped (synced) lyrics, or not." },
		{ cmd: "translations:yes  /  translations:no", desc: "Songs that have at least one lyric translation, or none." },
		{ cmd: 'playlist: Rock  /  playlist."two words"', desc: "Only songs in that playlist. The name is matched loosely, so part of it is enough." },
		{ cmd: "playlist: Rock && lyrics:yes", desc: "Playlist names take AND, OR and NOT like any other term, so !playlist: Rock works too." },
		{ cmd: "lyric words...", desc: "Plain terms also match lyric text and lyric translations." },
	];

	for (const item of items) {
		const row = document.createElement("div");
		row.className = "help-modal-item";

		const code = document.createElement("code");
		code.textContent = item.cmd;

		const desc = document.createElement("span");
		desc.textContent = item.desc;

		row.appendChild(code);
		row.appendChild(desc);
		list.appendChild(row);
	}

	modal.appendChild(list);

	const closeBtn = document.createElement("button");
	closeBtn.className = "help-modal-close";
	closeBtn.textContent = "Close";
	closeBtn.addEventListener("click", () => overlay.remove());
	modal.appendChild(closeBtn);

	overlay.appendChild(modal);
	document.body.appendChild(overlay);

	overlay.addEventListener("click", e => {
		if (e.target == overlay) overlay.remove();
	});
}

function renderMusics(skipScrollSave = false) {
	const container = document.getElementById("music-list-container");
	let searchValue = musicSearchValue ?? document.getElementById("music-search").value.trim().toLowerCase();

	if (!skipScrollSave && document.getElementById("my-music-content").style.display == "flex") {
		musicScrollPos = container.scrollTop; // If the My Music tab is loading and hasn't finished yet, the scrollTop might be 0, thus we prevent it with skipScrollSave
	}

	container.innerHTML = "";
	previousItemsPerRow = Math.floor((content.offsetWidth - 53) / 205);
	if (Math.ceil(songNameCache.size / (3 * previousItemsPerRow)) < currentPage) currentPage = Math.ceil(songNameCache.size / (3 * previousItemsPerRow));

	let filteredSongs = {};
	if (musicMode == "offline") {
		document.getElementById("music-search").placeholder = `Search of ${songNameCache.size} songs in ${taratorFolder}...`;

		filteredSongs = filterSongs(searchValue);

		const maxVisible = displayPage == "scroll" ? filteredSongs.length : parseInt(3 * previousItemsPerRow * currentPage);
		const startingSong = displayPage == "scroll" ? 0 : parseInt(3 * previousItemsPerRow * (currentPage - 1));

		filteredSongs.slice(startingSong, maxVisible).forEach(song => {
			const musicElement = createMusicElement(song);
			if (song.id == removeExtensions(playingSongsID)) musicElement.classList.add("playing");
			musicElement.addEventListener("click", () => playMusic(song.id, null));
			container.appendChild(musicElement);
		});
	} else if (musicMode == "stream") {
		document.getElementById("music-search").placeholder = `Search in Youtube...`;
		if (isLoadingRecommendations) {
			container.innerHTML = "";
			for (const [id, song] of streamedSongsHtmlMap) {
				const musicElement = createMusicElement(song);
				if (song.id == removeExtensions(playingSongsID)) musicElement.classList.add("playing");
				musicElement.addEventListener("click", () => playMusic(song.id, null));
				container.appendChild(musicElement);
			}
			setupLazyBackgrounds();
		} else {
			container.innerHTML = "Loading...";
			const recommendationsCache = localStorage.getItem("recommendationsCache");
			if (recommendationsCache != "null") {
				const cachedMap = new Map(JSON.parse(recommendationsCache));
				streamedSongsHtmlMap = cachedMap;
				container.innerHTML = "";
				for (const [id, song] of cachedMap) {
					const musicElement = createMusicElement(song);
					if (song.id == removeExtensions(playingSongsID)) musicElement.classList.add("playing");
					musicElement.addEventListener("click", () => playMusic(song.id, null));
					if (musicMode == "stream") {
						container.appendChild(musicElement);
					} else {
						return;
					}
				}
				setupLazyBackgrounds();
			} else {
				refreshRecommendations();
			}
		}
	}

	const totalPages2 = musicMode == "offline" ? Math.ceil(filteredSongs.length / (3 * previousItemsPerRow)) : Math.ceil(streamedSongsHtmlMap.size / (3 * previousItemsPerRow));
	document.querySelectorAll(".pageScrollButtons").forEach(button => {
		const isFirstPage = currentPage <= 1;
		const isLastPage = currentPage >= totalPages2;
		button.disabled = displayPage == "scroll" || (button.id == "leftPageButton" && isFirstPage) || (button.id == "rightPageButton" && isLastPage);
	});

	const pagePickerEl = document.getElementById("pagePicker");
	if (pagePickerEl) {
		pagePickerEl.innerHTML = "";
		for (let i = 1; i <= Math.max(totalPages2, 1); i++) {
			const opt = document.createElement("option");
			opt.value = i;
			opt.textContent = `Page ${i}`;
			if (i == currentPage) opt.selected = true;
			pagePickerEl.appendChild(opt);
		}
		pagePickerEl.style.display = displayPage == "scroll" || totalPages2 <= 1 ? "none" : "";
	}

	setupLazyBackgrounds();

	requestAnimationFrame(() => {
		if (musicScrollPos) document.getElementById("music-list-container").scrollTop = musicScrollPos;
		if (musicSearchValue) document.getElementById("music-search").value = musicSearchValue;
	});
}

async function refreshRecommendations() {
	if (!isYtdlpInstalled()) {
		await requireYtdlp();
		return;
	}

	await loadJSFile("download_music");
	const container = document.getElementById("music-list-container");
	const recommendedMusicMap = await getRecommendations();
	if (!recommendedMusicMap) return;
	const goal = document.getElementById("musicSearchInputAmount").value;
	let count = 0;

	const existingSongUrls = new Set(
		Array.from(songNameCache.values())
			.map(song => (song.song_url ? extractYoutubeVideoId(song.song_url) : null))
			.filter(Boolean),
	);
	const notInterestedIds = new Set(notInterestedSongs.map(row => row.song_id?.toLowerCase().trim()));

	isLoadingRecommendations = true;
	streamedSongsHtmlMap = new Map();
	container.innerHTML = "Loading...";

	let errorShown = false;

	for (const [key, value] of recommendedMusicMap) {
		if (!isLoadingRecommendations) return;
		const ytQuery = `${key} by ${value[0]}`;
		try {
			const searchYouTube = require(path.join(appFilesFolder, "renderer", "ytsr"));
			const results = await searchYouTube(ytQuery, 1);
			const info = results[0];
			if (!info) continue;
			const videoTitle = info.title;
			const songID = info.id;
			const songLength = info.duration;
			const bestThumbnail = info.thumbnail ?? null;

			await callSqlite({
				db: "musics",
				query: "INSERT OR IGNORE INTO streams (song_id, song_name, thumbnail_url, length, artist, genre, language) VALUES (?, ?, ?, ?, ?, ?, ?)",
				args: [songID, videoTitle, bestThumbnail, songLength, null, null, null],
				fetch: false,
			});

			if (!streamedSongsCache.has(songID)) {
				streamedSongsCache.set(songID, {
					song_name: videoTitle,
					thumbnail_url: bestThumbnail,
					length: songLength,
					artist: null,
					genre: null,
					language: null,
				});
			}

			if (existingSongUrls.has(songID)) {
				await callSqlite({
					db: "musics",
					query: "INSERT INTO not_interested (song_id, song_name) VALUES (?, ?)",
					args: [songID, key],
					fetch: false,
				});
				notInterestedSongs.push({ song_id: songID, song_name: key });
				continue;
			}

			if (notInterestedIds.has(key.toLowerCase().trim())) continue;

			const fullSong = {
				id: songID,
				name: videoTitle,
				thumbnail: bestThumbnail,
				length: songLength,
			};
			streamedSongsHtmlMap.set(songID, fullSong);

			const musicElement = createMusicElement(fullSong);
			if (fullSong.id == removeExtensions(playingSongsID)) musicElement.classList.add("playing");
			musicElement.addEventListener("click", () => playMusic(fullSong.id, null));

			if (musicMode == "stream") {
				if (container.innerHTML == "Loading...") container.innerHTML = "";
				container.appendChild(musicElement);
			} else {
				isLoadingRecommendations = false;
				return;
			}

			setupLazyBackgrounds();
			count++;
			localStorage.setItem("recommendationsCache", JSON.stringify([...streamedSongsHtmlMap]));
			if (count >= goal) break;
		} catch (error) {
			const message = error?.message ?? String(error);
			logChange("error", message);
			if (!errorShown) {
				errorShown = true;
				await alertModal(message);
			}
			if (message.includes("yt-dlp is not installed")) break;
		}
	}
	isLoadingRecommendations = false;
}

function createMusicElement(songFile) {
	const musicElement = document.createElement("div");
	musicElement.classList.add("music-item");
	musicElement.setAttribute("alt", songFile.name);
	musicElement.setAttribute("data-file-name", songFile.id);
	musicElement.addEventListener("contextmenu", event => {
		event.preventDefault();
		showSongContextMenu(event, songFile.id);
	});

	const songNameElement = document.createElement("div");
	let fileNameWithoutExtension;

	if (songNameCache.has(songFile.id)) {
		fileNameWithoutExtension = path.parse(songFile.name).name;
		const thumbnailPath = path.join(thumbnailFolder, fileNameWithoutExtension + "." + songFile.thumbnail_extension);
		if (fs.existsSync(thumbnailPath)) {
			const backgroundElement = document.createElement("div");
			backgroundElement.classList.add("background-element");
			backgroundElement.dataset.bg = `file://${thumbnailPath.replace(/\\/g, "/")}?t=${Date.now()}`;
			musicElement.appendChild(backgroundElement);
		}
		songNameElement.classList.add("song-name");
		songNameElement.innerText = songFile.song_name;
	} else {
		const backgroundElement = document.createElement("div");
		backgroundElement.classList.add("background-element");
		backgroundElement.dataset.bg = songFile.thumbnail?.url ?? songFile.thumbnail ?? "";
		musicElement.appendChild(backgroundElement);
		songNameElement.classList.add("song-name");
		songNameElement.innerText = songFile.name;
		fileNameWithoutExtension = songFile.id;
	}

	const songLengthElement = document.createElement("div");
	songLengthElement.classList.add("song-length");
	songLengthElement.innerText = formatTime(songFile.length);

	const customiseButtonElement = document.createElement("button");
	customiseButtonElement.classList.add("customise-button");
	customiseButtonElement.addEventListener("click", event => {
		event.stopPropagation();
		opencustomiseModal(songFile.id);
	});

	const addToPlaylistButtonElement = document.createElement("button");
	addToPlaylistButtonElement.classList.add("add-to-playlist-button");
	addToPlaylistButtonElement.addEventListener("click", event => {
		event.stopPropagation();
		openAddToPlaylistModal(fileNameWithoutExtension);
	});

	customiseButtonElement.innerHTML = `<img src="${path.join(appThumbnailFolder, "customise.svg")}" alt="Customise">`;
	addToPlaylistButtonElement.innerHTML = `<img src="${path.join(appThumbnailFolder, "addtoplaylist.svg")}" alt="Add To Playlist">`;

	musicElement.appendChild(songLengthElement);
	musicElement.appendChild(songNameElement);
	musicElement.appendChild(customiseButtonElement);
	musicElement.appendChild(addToPlaylistButtonElement);
	return musicElement;
}

function getStreamedSongData(songId) {
	const cached = streamedSongsCache.get(songId);
	if (cached) return cached;

	const htmlEntry = streamedSongsHtmlMap.get(songId);
	if (!htmlEntry) return null;

	const data = {
		song_name: htmlEntry.name,
		thumbnail_url: htmlEntry.thumbnail?.url ?? htmlEntry.thumbnail ?? null,
		length: htmlEntry.length ?? 0,
		artist: null,
		genre: null,
		language: null,
	};

	streamedSongsCache.set(songId, data);
	callSqlite({
		db: "musics",
		query: "INSERT OR IGNORE INTO streams (song_id, song_name, thumbnail_url, length, artist, genre, language) VALUES (?, ?, ?, ?, ?, ?, ?)",
		args: [songId, data.song_name, data.thumbnail_url, data.length, null, null, null],
		fetch: false,
	});
	return data;
}

function getQueueSongName(songId) {
	const data = songNameCache.has(songId) ? songNameCache.get(songId) : getStreamedSongData(songId);
	return data?.song_name || songId;
}

function showSongContextMenu(event, songId) {
	contextSongId = songId;
	const menu = document.getElementById("songContextMenu");
	menu.style.display = "block";
	menu.style.left = `${Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 8)}px`;
	menu.style.top = `${Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 8)}px`;
}

function addContextSongToQueue() {
	if (!contextSongId) return;
	songQueue.push(contextSongId);
	contextSongId = null;
	document.getElementById("songContextMenu").style.display = "none";
	updateQueueDisplay();
}

function addPlaylistToQueue(playlistId) {
	const playlist = playlistsMap.get(playlistId);
	if (!playlist?.songs?.length) return;
	playlistQueue.push(playlistId);
	updateQueueDisplay();
}

function loadNextQueuedPlaylist() {
	while (playlistQueue.length > 0) {
		const playlist = playlistsMap.get(playlistQueue.shift());
		if (!playlist?.songs?.length) continue;
		const songs = playlist.songs.filter(id => songNameCache.has(id) || streamedSongsCache.has(id) || streamedSongsHtmlMap.has(id));
		if (songs.length == 0) continue;
		for (let i = songs.length - 1; i > 0; i--) {
			const randomIndex = Math.floor(Math.random() * (i + 1));
			[songs[i], songs[randomIndex]] = [songs[randomIndex], songs[i]];
		}
		queuedPlaylist = { id: playlist.id, name: playlist.name, songs, playingSongId: null };
		isQueuedPlaylistExpanded = false;
		localStorage.setItem("lastPlaylist", playlist.id);
		return true;
	}
	return false;
}

async function skipToNextQueuedPlaylist() {
	if (!loadNextQueuedPlaylist()) return updateQueueDisplay();
	songQueue.length = 0;
	nextQueueSongIndex = null;
	await playNextSong();
}

function getNextQueuedSongIndex() {
	if (!isQueueShuffleActive) return 0;
	if (nextQueueSongIndex == null || nextQueueSongIndex >= songQueue.length) nextQueueSongIndex = Math.floor(Math.random() * songQueue.length);
	return nextQueueSongIndex;
}

function createQueueListItem(name, queueType, index) {
	const item = document.createElement("div");
	item.className = "queue-list-item";
	item.textContent = name;
	item.draggable = true;
	item.title = "Drag to reorder";
	item.addEventListener("dragstart", event => {
		draggedQueueItem = { queueType, index };
		event.dataTransfer.effectAllowed = "move";
		event.dataTransfer.setData("text/plain", name);
		item.classList.add("queue-dragging");
	});
	item.addEventListener("dragover", event => {
		if (draggedQueueItem?.queueType != queueType) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = "move";
		document.querySelectorAll(".queue-drop-before, .queue-drop-after").forEach(el => el.classList.remove("queue-drop-before", "queue-drop-after"));
		const bounds = item.getBoundingClientRect();
		const insertAfter = event.clientY > bounds.top + bounds.height / 2;
		item.classList.add(insertAfter ? "queue-drop-after" : "queue-drop-before");
	});
	item.addEventListener("dragleave", () => item.classList.remove("queue-drop-before", "queue-drop-after"));
	item.addEventListener("dragend", () => {
		draggedQueueItem = null;
		item.classList.remove("queue-dragging");
		document.querySelectorAll(".queue-drop-before, .queue-drop-after").forEach(el => el.classList.remove("queue-drop-before", "queue-drop-after"));
	});
	item.addEventListener("drop", event => {
		if (draggedQueueItem?.queueType != queueType) return;
		event.preventDefault();
		const entries = queueType == "song" ? songQueue : queueType == "playlist" ? playlistQueue : queuedPlaylist?.songs;
		if (!entries) return;
		const bounds = item.getBoundingClientRect();
		let targetIndex = index + (event.clientY > bounds.top + bounds.height / 2 ? 1 : 0);
		if (draggedQueueItem.index < targetIndex) targetIndex--;
		const movedEntry = entries.splice(draggedQueueItem.index, 1)[0];
		entries.splice(targetIndex, 0, movedEntry);
		if (queueType == "song") nextQueueSongIndex = null;
		updateQueueDisplay();
	});
	return item;
}

function updateQueueDisplay() {
	draggedQueueItem = null;
	playlistQueue = playlistQueue.filter(id => playlistsMap.get(id)?.songs?.length > 0);
	const preview = document.getElementById("queuePreviewText");
	const list = document.getElementById("queueList");
	const nextSong = songQueue.length > 0 ? songQueue[getNextQueuedSongIndex()] : queuedPlaylist?.songs[0];
	const nextPlaylist = playlistsMap.get(playlistQueue[0]);
	preview.textContent = nextSong ? `Next: ${getQueueSongName(nextSong)}` : nextPlaylist ? `Next Playlist: ${nextPlaylist.name}` : "Next: None";
	document.getElementById("nextQueuedPlaylistButton").disabled = playlistQueue.length == 0;
	list.innerHTML = "";

	if (songQueue.length == 0 && !queuedPlaylist && playlistQueue.length == 0) {
		const empty = document.createElement("div");
		empty.className = "queue-empty";
		empty.textContent = "The queue is empty.";
		list.appendChild(empty);
		return;
	}

	for (let i = 0; i < songQueue.length; i++) {
		list.appendChild(createQueueListItem(getQueueSongName(songQueue[i]), "song", i));
	}

	if (queuedPlaylist) {
		const group = document.createElement("details");
		group.className = "queue-playlist-group";
		group.open = isQueuedPlaylistExpanded;
		group.addEventListener("toggle", () => {
			if (group.isConnected) isQueuedPlaylistExpanded = group.open;
		});
		const summary = document.createElement("summary");
		const indicator = document.createElement("img");
		indicator.className = "queue-playlist-indicator";
		const playlistPlaying = playing && queuedPlaylist.playingSongId == playingSongsID;
		indicator.src = path.join(appThumbnailFolder, playlistPlaying ? "play.svg" : "pause.svg");
		indicator.alt = playlistPlaying ? "Playing" : "Paused";
		summary.appendChild(indicator);
		const name = document.createElement("span");
		name.textContent = playlistsMap.get(queuedPlaylist.id)?.name || queuedPlaylist.name;
		summary.appendChild(name);
		group.appendChild(summary);
		const songs = document.createElement("div");
		songs.className = "queue-playlist-songs";
		if (queuedPlaylist.playingSongId == playingSongsID) {
			const currentSong = document.createElement("div");
			currentSong.className = "queue-playing-song";
			currentSong.textContent = `Current: ${getQueueSongName(playingSongsID)}`;
			songs.appendChild(currentSong);
		}
		for (let i = 0; i < queuedPlaylist.songs.length; i++) {
			songs.appendChild(createQueueListItem(getQueueSongName(queuedPlaylist.songs[i]), "playlistSong", i));
		}
		group.appendChild(songs);
		list.appendChild(group);
	}

	for (let i = 0; i < playlistQueue.length; i++) {
		const playlist = playlistsMap.get(playlistQueue[i]);
		const item = createQueueListItem(`Playlist: ${playlist.name} (${playlist.songs.length} songs)`, "playlist", i);
		item.classList.add("queue-playlist-item");
		list.appendChild(item);
	}
}

function openQueueModal() {
	updateQueueDisplay();
	document.getElementById("queueModal").style.display = "block";
}

function toggleQueueShuffle() {
	isQueueShuffleActive = !isQueueShuffleActive;
	nextQueueSongIndex = null;
	document.getElementById("queueShuffleButton").textContent = `Queue Shuffle: ${isQueueShuffleActive ? "On" : "Off"}`;
	updateQueueDisplay();
}

function playMusic(songId, playlistId) {
	saveUserProgress();

	try {
		const offlineMode = songNameCache.has(songId);
		const songNameEl = document.getElementById("song-name");
		playingSongsID = songId;

		currentPlaylist = playlistId || null;

		if (playlistId != "SEARCH_SHUFFLE") playlistsMap.delete("SEARCH_SHUFFLE");

		updateCurrentPlaylistBadge();

		const songData = offlineMode ? songNameCache.get(songId) : getStreamedSongData(songId);
		if (!songData) return logChange("warn", `Song not found in cache or stream map: ${songId}`);

		if (!offlineMode && !isYtdlpInstalled()) {
			playingSongsID = "";
			songNameEl.textContent = "No song is being played.";
			requireYtdlp().catch(() => {});
			return;
		}

		const songName = songData.song_name;
		songNameEl.setAttribute("data-file-name", playingSongsID);
		songNameEl.textContent = songName;

		songDuration = offlineMode ? songData.song_length || 0 : songData.length || 0;
		lastSyncTimestamp = performance.now();
		isInterpolating = false;
		lastAuthoritativePosition = 0;
		videoProgress.value = 0;
		videoLength.innerText = `00:00 / ${formatTime(songDuration)}`;

		document.getElementById("addToPlaylistButtonBottomRight").style.color = "white";
		document.getElementById("customiseButtonBottomRight").style.color = "white";

		refreshFavoritesButtonColor();

		if (songLyricsCache.has(songId)) {
			const rows = songLyricsCache.get(songId);
			const original = rows.find(r => !r.language);
			if (original && !!original.lyrics) document.getElementById("customiseButtonBottomRight").style.color = "lime";
		}

		const songPath = offlineMode ? path.join(musicFolder, `${songId}.${songData.song_extension || "mp3"}`) : `https://www.youtube.com/watch?v=${songId}`;

		if (audioPlayer && audioPlayer.stdin.writable) {
			audioPlayer.stdin.write(`${offlineMode ? "play" : "stream"} ${songPath}\n`);
			audioPlayer.stdin.write(`volume ${volume}\n`);
			audioPlayer.stdin.write(`speed ${rememberspeed}\n`);
			localStorage.setItem("lastPlayedPlaylist", currentPlaylist && currentPlaylist != "SEARCH_SHUFFLE" ? currentPlaylist : "");
		}

		playButton.style.display = "none";
		pauseButton.style.display = "inline-block";

		let thumbnailUrl;
		if (offlineMode) {
			const thumbnailPath = path.join(thumbnailFolder, `${songId}.${songData.thumbnail_extension || "jpg"}`.replace(/%20/g, " "));
			thumbnailUrl = path.join(appThumbnailFolder, "placeholder.jpg");

			if (fs.existsSync(thumbnailPath)) {
				thumbnailUrl = `file://${thumbnailPath.replace(/\\/g, "/")}`;
			} else {
				logChange("warn", `Tried to get thumbnail from" ${thumbnailPath} but failed. Used placeholder.`);
			}
		} else {
			thumbnailUrl = songData?.thumbnail_url || "";
		}

		document.getElementById("videothumbnailbox").style.backgroundImage = `url('${thumbnailUrl}')`;

		document.querySelectorAll(".music-item.playing").forEach(el => el.classList.remove("playing"));
		document.querySelectorAll(".music-item").forEach(musicEl => {
			if (removeExtensions(musicEl.getAttribute("data-file-name")) == playingSongsID) musicEl.classList.add("playing");
		});

		if (player) {
			editMPRIS();
			player.playbackStatus = "Playing";
		}

		playing = true;
		scheduleTick();
		updateDiscordPresence();
		updateProgressPaused();

		const cachedRows = songLyricsCache.get(songId) || [];
		const originalRow = cachedRows.find(r => !r.language);
		updateMiniPlayer(buildMiniPlayerLyrics(songId, originalRow?.lyrics || "", parseLrc(originalRow?.synced_lyrics || "")));
		lastPipLyricsSongId = songId;

		if (lyricsPanelVisible) renderMainLyrics();

		if (playlistId) {
			const pid = playlistId.id || playlistId;
			if (newPlaylistID != pid) {
				newPlaylistID = pid;
				playlistPlayedSongs.splice(0, playlistPlayedSongs.length);
			}
			playlistPlayedSongs.unshift(playingSongsID);
			if (playlistPlayedSongs.length > 9999) playlistPlayedSongs.pop();
		} else {
			playedSongs.unshift(playingSongsID);
			if (playedSongs.length > 9999) playedSongs.pop();
		}
	} catch (error) {
		logChange("error", error?.message ?? String(error));
	}
}

function updateCurrentPlaylistBadge() {
	const badge = document.getElementById("currentPlaylistBadge");
	if (!badge) return;

	const playlist = currentPlaylist ? playlistsMap.get(currentPlaylist) : null;

	if (!currentPlaylist || !playlist) {
		badge.style.display = "none";
		badge.textContent = "";
		return;
	}

	if (currentPlaylist == "SEARCH_SHUFFLE") {
		badge.textContent = playlist.query ? `Mix: ${playlist.query}` : "Mix";
	} else {
		badge.textContent = playlist.name || "";
	}

	badge.style.display = "block";
}

async function playPlaylist(playlistId, startingIndex = 0) {
	const playlist = playlistsMap.get(playlistId);
	if (!playlist || !playlist.songs || playlist.songs.length == 0) return;

	currentPlaylistElement = startingIndex;
	localStorage.setItem("lastPlaylist", playlist.id);
	await playMusic(playlist.songs[startingIndex], playlistId);
}

async function playOnLaunch() {
	if (!autoPlayonlaunch) return;

	const playlistId = localStorage.getItem("lastPlayedPlaylist");
	const playlist = playlistsMap.get(playlistId);
	const startingIndex = playlist?.songs?.findIndex(id => songNameCache.has(id) || (streamedSongsCache.has(id) && isYtdlpInstalled())) ?? -1;
	if (startingIndex >= 0) return playPlaylist(playlistId, startingIndex);

	if (songNameCache.size == 0) return;
	if (!isShuffleActive) toggleShuffle();
	await randomSongFunctionMainMenu();
}

async function playPreviousSong() {
	if (!playingSongsID) return;
	if (getInterpolatedPosition() > 5) {
		videoProgress.value = 0;
		videoLength.textContent = `00:00 / ${formatTime(songDuration)}`;
		if (audioPlayer) audioPlayer.stdin.write("seek 0\n");
		lastAuthoritativePosition = 0;
		lastSyncTimestamp = performance.now();
		updateDiscordPresence();
		return;
	}

	const allMusics = Array.from(songNameCache.entries()).map(([song_id, data]) => ({
		song_id,
		song_name: data.song_name,
	}));
	const songMap = new Map();
	allMusics.forEach(song => songMap.set(song.song_id, song.song_name));

	const sortedEntries = [...songMap.entries()].sort((a, b) => {
		const nameA = a[1] || "";
		const nameB = b[1] || "";
		return nameA.localeCompare(nameB);
	});
	const sortedSongIds = sortedEntries.map(entry => entry[0]);

	if (isShuffleActive) {
		if (currentPlaylist) {
			if (playlistPlayedSongs.length > 1) {
				playMusic(playlistPlayedSongs[1], currentPlaylist);
				playlistPlayedSongs.splice(0, 2);
			}
		} else {
			if (playedSongs.length > 1) {
				playMusic(playedSongs[1], null);
				playedSongs.splice(0, 2);
			}
		}
	} else {
		if (currentPlaylist) {
			const playlist = playlistsMap.get(currentPlaylist);
			if (playlist && currentPlaylistElement > 0) {
				playMusic(playlist.songs[currentPlaylistElement - 1], currentPlaylist);
				currentPlaylistElement--;
			}
		} else {
			const currentFileName = getSongNameById(playingSongsID);
			const currentIndex = sortedSongIds.indexOf(playingSongsID);

			if (currentIndex == -1) return;

			const previousIndex = currentIndex > 0 ? currentIndex - 1 : sortedSongIds.length - 1;

			playMusic(sortedSongIds[previousIndex], null);
		}
	}
}

async function playNextSong() {
	if (songQueue.length > 0) {
		const queueIndex = getNextQueuedSongIndex();
		const queuedSongId = songQueue.splice(queueIndex, 1)[0];
		nextQueueSongIndex = null;
		if (queuedPlaylist) queuedPlaylist.playingSongId = null;
		playMusic(queuedSongId, currentPlaylist);
		updateQueueDisplay();
		return;
	}
	if (queuedPlaylist && queuedPlaylist.songs.length == 0) queuedPlaylist = null;
	if (queuedPlaylist?.songs.length > 0 || loadNextQueuedPlaylist()) {
		const songId = queuedPlaylist.songs.shift();
		queuedPlaylist.playingSongId = songId;
		currentPlaylistElement = playlistsMap.get(queuedPlaylist.id)?.songs.indexOf(songId) ?? 0;
		playMusic(songId, queuedPlaylist.id);
		updateQueueDisplay();
		return;
	}
	updateQueueDisplay();
	if (!playingSongsID) return;
	if (isLooping) return playMusic(playingSongsID, currentPlaylist);

	const notInterestedIds = notInterestedSongs.map(song => song.song_id);
	let nextSongId;
	const sortedSongIds = [...songNameCache.entries()]
		.filter(([id]) => !notInterestedIds.includes(id))
		.sort((a, b) => (a[1].song_name || "").localeCompare(b[1].song_name || ""))
		.map(entry => entry[0]);

	const currentPlaylistData = currentPlaylist ? playlistsMap.get(currentPlaylist) : null;
	const canUsePlaylist = currentPlaylistData && Array.isArray(currentPlaylistData.songs) && currentPlaylistData.songs.length > 0;

	if (isShuffleActive) {
		if (canUsePlaylist) {
			const validSongs = currentPlaylistData.songs.filter(id => !notInterestedIds.includes(id));
			const currentSongId = currentPlaylistData.songs[currentPlaylistElement];

			if (validSongs.length == 0) return;
			if (validSongs.length == 1) {
				nextSongId = validSongs[0];
			} else {
				let randomIndex = Math.floor(Math.random() * validSongs.length);
				while (validSongs[randomIndex] == currentSongId) {
					randomIndex = Math.floor(Math.random() * validSongs.length);
				}
				nextSongId = validSongs[randomIndex];
				currentPlaylistElement = currentPlaylistData.songs.indexOf(nextSongId);
			}
		} else {
			if (sortedSongIds.length == 0) return;
			if (sortedSongIds.length == 1) {
				nextSongId = sortedSongIds[0];
			} else {
				let randomIndex = Math.floor(Math.random() * sortedSongIds.length);
				while (sortedSongIds[randomIndex] == playingSongsID) {
					randomIndex = Math.floor(Math.random() * sortedSongIds.length);
				}
				nextSongId = sortedSongIds[randomIndex];
			}
		}
	} else {
		if (canUsePlaylist) {
			const validSongs = currentPlaylistData.songs.filter(id => !notInterestedIds.includes(id));
			const pointedSongId = currentPlaylistData.songs[currentPlaylistElement];
			const currentSongRemoved = pointedSongId != playingSongsID && !currentPlaylistData.songs.includes(playingSongsID);
			const currentIndex = validSongs.indexOf(pointedSongId);
			const nextIndex = currentSongRemoved ? currentIndex : currentIndex + 1;
			if (currentIndex >= 0 && nextIndex < validSongs.length) {
				nextSongId = validSongs[nextIndex];
				currentPlaylistElement = currentPlaylistData.songs.indexOf(nextSongId);
			}
		} else {
			const currentIndex = sortedSongIds.indexOf(playingSongsID);
			const nextIndex = currentIndex < sortedSongIds.length - 1 ? currentIndex + 1 : 0;
			nextSongId = sortedSongIds[nextIndex];
		}
	}

	if (nextSongId) {
		playMusic(nextSongId, canUsePlaylist ? currentPlaylist : null);
	}
}

async function randomSongFunctionMainMenu() {
	const notInterestedIds = notInterestedSongs.map(song => song.song_id);
	const musicItems = Array.from(songNameCache.entries())
		.map(([song_id, data]) => ({ song_id, song_name: data.song_name }))
		.filter(song => !notInterestedSongs.some(nis => nis.song_id == song.song_id));

	if (musicItems.length == 0) return;
	if (musicItems.length == 1) return playMusic(musicItems[0].song_id, null);

	let randomIndex;

	do {
		randomIndex = Math.floor(Math.random() * musicItems.length);
	} while (playingSongsID && removeExtensions(musicItems[randomIndex].song_name) == document.getElementById("song-name").innerText);

	playMusic(musicItems[randomIndex].song_id, null);
}

async function randomPlaylistFunctionMainMenu() {
	const playlistsList = Array.from(playlistsMap.keys()).filter(p => playlistsMap.get(p).songs.length > 0);

	if (playlistsList.length == 0) return;
	if (playlistsList.length == 1) return playPlaylist(playlistsList[0], 0);

	let randomIndex;

	do {
		randomIndex = Math.floor(Math.random() * playlistsList.length);
	} while (currentPlaylist == playlistsList[randomIndex]);

	playPlaylist(playlistsList[randomIndex], 0);
}

function updateProgressPaused() {
	videoProgress.classList.toggle("is-paused", !playing);
	const indicator = document.querySelector(".queue-playlist-indicator");
	if (indicator && queuedPlaylist) {
		const playlistPlaying = playing && queuedPlaylist.playingSongId == playingSongsID;
		indicator.src = path.join(appThumbnailFolder, playlistPlaying ? "play.svg" : "pause.svg");
		indicator.alt = playlistPlaying ? "Playing" : "Paused";
	}
}

function updateNotInterestedButton() {
	const toggle = document.getElementById("notInterestedToggle");
	if (!toggle) return;
	const songId = toggle.dataset.songId;
	const isNotInterested = !!songId && notInterestedSongs.some(song => song.song_id == songId);
	toggle.innerText = isNotInterested ? "Not Interested" : "Interested";
	toggle.classList.toggle("not-interested", isNotInterested);
	toggle.classList.toggle("interested", !isNotInterested);
}

function playPause() {
	if (!audioPlayer) return;

	audioPlayer.stdin.write("pause\n");

	if (playing) {
		playButton.style.display = "inline-block";
		pauseButton.style.display = "none";
		if (playingSongsID) songPauseStartTime = Math.floor(Date.now() / 1000);
		if (player) player.playbackStatus = "Paused";
		playing = false;
		updateMiniPlayer({
			isPlaying: false,
		});
	} else {
		playButton.style.display = "none";
		pauseButton.style.display = "inline-block";
		if (playingSongsID) totalPausedTime += Math.floor(Date.now() / 1000) - songPauseStartTime;
		if (player) player.playbackStatus = "Playing";
		playing = true;
		scheduleTick();
		updateMiniPlayer({
			isPlaying: true,
		});
	}

	updateProgressPaused();
	updateDiscordPresence();
}

function toggleAutoplay() {
	isAutoplayActive = !isAutoplayActive;
	const autoplayButton = document.getElementById("autoplayButton");
	if (isAutoplayActive) {
		autoplayButton.classList.add("active");
		autoplayButton.innerHTML = `<img src="${path.join(appThumbnailFolder, "greenAutoplay.svg")}" alt="Autoplay Active">`;
		callSqlite({
			db: "settings",
			query: "UPDATE settings SET rememberautoplay = ?",
			args: [1],
			fetch: false,
		});
	} else {
		autoplayButton.classList.remove("active");
		autoplayButton.innerHTML = `<img src="${path.join(appThumbnailFolder, "redAutoplay.svg")}" alt="Autoplay Disabled">`;
		callSqlite({
			db: "settings",
			query: "UPDATE settings SET rememberautoplay = ?",
			args: [0],
			fetch: false,
		});
	}
}

function toggleShuffle() {
	isShuffleActive = !isShuffleActive;
	const shuffleButton = document.getElementById("shuffleButton");
	if (isShuffleActive) {
		shuffleButton.classList.add("active");
		shuffleButton.innerHTML = `<img src="${path.join(appThumbnailFolder, "greenShuffle.svg")}" alt="Shuffle Active">`;
		callSqlite({
			db: "settings",
			query: "UPDATE settings SET remembershuffle = ?",
			args: [1],
			fetch: false,
		});
	} else {
		shuffleButton.classList.remove("active");
		shuffleButton.innerHTML = `<img src="${path.join(appThumbnailFolder, "redShuffle.svg")}" alt="Shuffle Disabled">`;
		callSqlite({
			db: "settings",
			query: "UPDATE settings SET remembershuffle = ?",
			args: [0],
			fetch: false,
		});
	}
}

function toggleLoop() {
	isLooping = !isLooping;
	const loopButton = document.getElementById("loopButton");
	if (isLooping) {
		loopButton.classList.add("active");
		loopButton.innerHTML = `<img src="${path.join(appThumbnailFolder, "greenLoop.svg")}" alt="Loop Enabled">`;
		callSqlite({
			db: "settings",
			query: "UPDATE settings SET rememberloop = ?",
			args: [1],
			fetch: false,
		});
	} else {
		loopButton.classList.remove("active");
		loopButton.innerHTML = `<img src="${path.join(appThumbnailFolder, "redLoop.svg")}" alt="Loop Disabled">`;
		callSqlite({
			db: "settings",
			query: "UPDATE settings SET rememberloop = ?",
			args: [0],
			fetch: false,
		});
	}
}

function applyVolume() {
	volume = volumeControl.value / 100 / dividevolume;
	if (audioPlayer) audioPlayer.stdin.write(`volume ${volume}\n`);
	document.getElementById("muteButton").innerHTML = `<img src="${path.join(appThumbnailFolder, `mute_o${volume == 0 ? "ff" : "n"}.svg`)}" alt="Mute ${volume == 0 ? "A" : "Dea"}ctive">`;
	callSqlite({
		db: "settings",
		query: "UPDATE settings SET volume = ?",
		args: [volumeControl.value],
		fetch: false,
	});
	sendVolumeToPip();
}

function sendVolumeToPip() {
	updateMiniPlayer({ volume: Number(volumeControl.value) });
}

function mute() {
	if (volumeControl.value != 0) {
		previousVolume = volumeControl.value;
		volumeControl.value = 0;
		document.getElementById("muteButton").innerHTML = `<img src="${path.join(appThumbnailFolder, `mute_off.svg`)}" alt="Mute Active">`;
		document.getElementById("muteButton").classList.add("active");
	} else {
		volumeControl.value = previousVolume;
		document.getElementById("muteButton").innerHTML = `<img src="${path.join(appThumbnailFolder, `mute_on.svg`)}" alt="Mute Deactive">`;
		document.getElementById("muteButton").classList.remove("active");
	}
	volume = volumeControl.value;
	if (audioPlayer) audioPlayer.stdin.write(`volume ${volumeControl.value / 100 / dividevolume}\n`);
	callSqlite({
		db: "settings",
		query: "UPDATE settings SET volume = ?",
		args: [volumeControl.value],
		fetch: false,
	});
	sendVolumeToPip();
}

function speed() {
	document.getElementById("speedOptions").innerHTML = "";
	document.getElementById("speedModal").style.display = "block";
	const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

	speeds.forEach(speed => {
		const speedOption = document.createElement("div");
		speedOption.classList.add("speed-option");
		speedOption.textContent = `${speed}x`;
		if (speed == rememberspeed) {
			speedOption.style.color = "red";
		}
		speedOption.addEventListener("click", () => {
			rememberspeed = speed;
			callSqlite({
				db: "settings",
				query: "UPDATE settings SET rememberspeed = ?",
				args: [speed],
				fetch: false,
			});
			if (audioPlayer) audioPlayer.stdin.write(`speed ${rememberspeed}\n`);

			closeModal();
		});
		document.getElementById("speedOptions").appendChild(speedOption);
	});
}

function skipForward() {
	const newTime = Math.min(songDuration, (Number(videoProgress.value) / 100) * songDuration + 5);
	videoProgress.value = String((newTime / songDuration) * 100);
	videoLength.textContent = `${formatTime(newTime)} / ${formatTime(songDuration)}`;
	if (audioPlayer) audioPlayer.stdin.write(`seek ${newTime}\n`);
	lastAuthoritativePosition = newTime;
	lastSyncTimestamp = performance.now();
	updateDiscordPresenceDebounced();
}

function skipBackward() {
	const newTime = Math.max(0, (Number(videoProgress.value) / 100) * songDuration - 5);
	videoProgress.value = String((newTime / songDuration) * 100);
	videoLength.textContent = `${formatTime(newTime)} / ${formatTime(songDuration)}`;
	if (audioPlayer) audioPlayer.stdin.write(`seek ${newTime}\n`);
	lastAuthoritativePosition = newTime;
	lastSyncTimestamp = performance.now();
	updateDiscordPresenceDebounced();
}

function formatLrcTimestamp(seconds) {
	const minutes = Math.floor(seconds / 60);
	const secs = Math.floor(seconds % 60);
	const centiseconds = Math.round((seconds - Math.floor(seconds)) * 100);
	const mm = String(minutes).padStart(2, "0");
	const ss = String(secs).padStart(2, "0");
	const xx = String(centiseconds).padStart(2, "0");
	return `${mm}:${ss}.${xx}`;
}

function parseLrcTimestamp(text) {
	const match = String(text)
		.replace(/\s+/g, "")
		.match(/^(\d{1,2}):(\d{1,2})(?:[.:,](\d{1,3}))?$/);
	if (!match) return null;
	const minutes = parseInt(match[1], 10);
	const seconds = parseInt(match[2], 10);
	if (seconds > 59) return null;
	const fraction = match[3] || "";
	let centiseconds = 0;
	if (fraction.length == 1) centiseconds = parseInt(fraction, 10) * 100;
	else if (fraction.length == 2) centiseconds = parseInt(fraction, 10) * 10;
	else if (fraction.length == 3) centiseconds = parseInt(fraction, 10);
	return minutes * 60 + seconds + centiseconds / 1000;
}

function alignTimestampsToLines(parsed, lines) {
	const times = new Array(lines.length).fill("");
	if (!parsed.length) return times;

	const normalizeLine = value => normalizeText(value).replace(/\s+/g, " ");
	const normalizedLines = lines.map(normalizeLine);
	const used = new Array(parsed.length).fill(false);
	const normalizedParsed = parsed.map(entry => normalizeLine(entry.text));

	for (let i = 0; i < lines.length; i++) {
		if (!normalizedLines[i]) continue;
		for (let j = 0; j < parsed.length; j++) {
			if (used[j]) continue;
			if (normalizedParsed[j] == normalizedLines[i]) {
				times[i] = formatLrcTimestamp(parsed[j].time);
				used[j] = true;
				break;
			}
		}
	}

	for (let i = 0; i < lines.length; i++) {
		if (times[i] || !normalizedLines[i]) continue;
		for (let j = 0; j < parsed.length; j++) {
			if (used[j] || !normalizedParsed[j]) continue;
			if (normalizedParsed[j].includes(normalizedLines[i]) || normalizedLines[i].includes(normalizedParsed[j])) {
				times[i] = formatLrcTimestamp(parsed[j].time);
				used[j] = true;
				break;
			}
		}
	}

	return times;
}

function renderLyricsTimestampCol(syncedLyricsText) {
	const col = document.getElementById("lyricsTimestampCol");
	col.innerHTML = "";

	const parsed = parseLrc(syncedLyricsText || "");
	const lines = document.getElementById("lyricsArea").value.split(/\r?\n/);
	const times = alignTimestampsToLines(parsed, lines);

	for (let i = 0; i < lines.length; i++) {
		const input = document.createElement("input");
		input.type = "text";
		input.className = "lyrics-timestamp-line";
		input.value = times[i];
		col.appendChild(input);
	}
}

function syncLyricsTimestampColRowCount() {
	const col = document.getElementById("lyricsTimestampCol");
	const lineCount = document.getElementById("lyricsArea").value.split(/\r?\n/).length;
	const currentRows = col.children.length;

	if (lineCount > currentRows) {
		for (let i = currentRows; i < lineCount; i++) {
			const input = document.createElement("input");
			input.type = "text";
			input.className = "lyrics-timestamp-line";
			input.value = "";
			col.appendChild(input);
		}
	} else if (lineCount < currentRows) {
		for (let i = currentRows - 1; i >= lineCount; i--) {
			col.removeChild(col.children[i]);
		}
	}
}

function buildSyncedLyricsFromTimestampCol() {
	const col = document.getElementById("lyricsTimestampCol");
	const lines = document.getElementById("lyricsArea").value.split(/\r?\n/);
	const rows = Array.from(col.children);
	const lrcLines = [];

	for (let i = 0; i < rows.length; i++) {
		const raw = rows[i].value.trim();
		if (!raw) continue;

		const seconds = parseLrcTimestamp(raw);
		if (seconds == null) return { error: `Invalid timestamp "${raw}" on line ${i + 1}. Use mm:ss.xx format.` };

		lrcLines.push(`[${formatLrcTimestamp(seconds)}]${lines[i] || ""}`);
	}

	return { lrc: lrcLines.join("\n") };
}

async function copyLyricsInLrcFormat() {
	const customiseDiv = document.getElementById("customiseModal");
	if (!customiseDiv.dataset.songID) return;

	const selection = await lyricCopyPickerModal();
	if (!selection) return;

	const includeTs = selection.timestamps;
	const includeLyrics = selection.lyrics;
	const includeTranslations = selection.translations;

	const col = document.getElementById("lyricsTimestampCol");
	const lines = document.getElementById("lyricsArea").value.split(/\r?\n/);
	const transLines = document.getElementById("lyricsTranslationArea").value.split(/\r?\n/);
	const rows = Array.from(col.children);

	const outputLines = [];
	let hasTs = false;

	if (includeTs) {
		for (let i = 0; i < rows.length; i++) {
			const raw = rows[i].value.trim();
			if (!raw) continue;

			const seconds = parseLrcTimestamp(raw);
			if (seconds == null) return await alertModal(`Invalid timestamp "${raw}" on line ${i + 1}. Use mm:ss.xx format.`);

			const tag = `[${formatLrcTimestamp(seconds)}]`;
			if (includeLyrics) outputLines.push(`${tag}${lines[i] || ""}`);
			if (includeTranslations) outputLines.push(`${tag}${transLines[i] || ""}`);
			if (!includeLyrics && !includeTranslations) outputLines.push(tag);
			hasTs = true;
		}
	}

	if (!includeTs || !hasTs) {
		const count = Math.max(includeLyrics ? lines.length : 0, includeTranslations ? transLines.length : 0);
		for (let i = 0; i < count; i++) {
			if (includeLyrics) outputLines.push(lines[i] || "");
			if (includeTranslations) outputLines.push(transLines[i] || "");
		}
	}

	const body = outputLines.join("\n");
	if (!body.trim()) return await alertModal("Nothing to copy.");

	const headers = [];
	if (hasTs) {
		const songName = document.getElementById("customiseSongName").value.trim();
		if (songName) headers.push(`[ti:${songName}]`);
		const artist = document.getElementById("customiseSongArtist").value.trim();
		if (artist && artist.toLowerCase() != "unknown") headers.push(`[ar:${artist}]`);
	}

	const lrc = headers.length ? `${headers.join("\n")}\n${body}` : body;
	await ipcRenderer.invoke("write-clipboard", lrc);

	const btn = document.getElementById("copyLyricsBtn");
	if (btn) {
		btn.textContent = "Copied!";
		setTimeout(() => {
			btn.textContent = "Copy Lyrics";
		}, 1500);
	}
}

async function opencustomiseModal(songsId) {
	let song_name, stabilised, size, speed, bass, treble, midrange, volume, song_extension, thumbnail_extension, artist, genre, language, song_url, thumbnailPath;

	if (songNameCache.has(songsId)) {
		const songData = songNameCache.get(songsId) || {};
		({ song_name, stabilised, size, speed, bass, treble, midrange, volume, song_extension, thumbnail_extension, artist, genre, language, song_url } = songData);

		thumbnailPath = path.join(thumbnailFolder, songsId + "." + thumbnail_extension);

		document.getElementById("downloadThisSong").disabled = true;
		document.getElementById("stabiliseSongButton").disabled = stabilised == 1;
		document.getElementById("fetchSongInfoButton").disabled = false;
		document.getElementById("fetchSongInfoButton").textContent = "Fetch Song Info";
		document.getElementById("recommendThisSong").disabled = false;
		document.getElementById("removeSongButton").disabled = false;
		document.getElementById("customiseSongLink").disabled = false;
		document.getElementById("customiseThumbnail").disabled = false;
	} else {
		const row = getStreamedSongData(songsId);
		if (!row) return;
		({ song_name, thumbnail_url, artist, genre, language } = row);

		thumbnailPath = thumbnail_url;
		song_url = `https://www.youtube.com/watch?v=${songsId}`;

		stabilised = null;
		size = null;
		speed = null;
		bass = null;
		treble = null;
		midrange = null;
		volume = null;

		document.getElementById("downloadThisSong").disabled = false;
		document.getElementById("stabiliseSongButton").disabled = true;
		document.getElementById("fetchSongInfoButton").disabled = true;
		document.getElementById("removeSongButton").disabled = true;
		document.getElementById("recommendThisSong").disabled = true;
		document.getElementById("customiseSongLink").disabled = true;
		document.getElementById("customiseThumbnail").disabled = true;
	}

	document.getElementById("customiseSongName").value = song_name;
	document.getElementById("customiseSongLink").value = song_url;

	document.getElementById("customiseSongGenre").value = genre;
	document.getElementById("customiseSongArtist").value = artist;
	document.getElementById("customiseSongLanguage").value = language;

	document.getElementById("modalStabilised").innerText = `Song Sound Stabilised: ${stabilised != null ? stabilised == 1 : "Not stabilised"}`;
	document.getElementById("modalFileSize").innerText = `File Size: ${size != null ? (size / 1048576).toFixed(2) + " MBs" : "Not downloaded"}`;

	document.getElementById("removeSongButton").dataset.songId = songsId;
	document.getElementById("stabiliseSongButton").dataset.songId = songsId;
	document.getElementById("notInterestedToggle").dataset.songId = songsId;
	document.getElementById("downloadThisSong").dataset.songId = songsId;
	document.getElementById("recommendThisSong").dataset.songId = songsId;
	updateNotInterestedButton();

	const bareId = songsId.replace("tarator-", "");
	const listenStats = await callSqlite({
		db: "musics",
		query: "SELECT COUNT(*) as listen_count, COALESCE(SUM(end_time - start_time), 0) as total_seconds FROM timers WHERE song_id = ?",
		args: [bareId],
		fetch: true,
	});
	if (listenStats && listenStats.length > 0) {
		const { listen_count, total_seconds } = listenStats[0];
		document.getElementById("modalTimePlayed").innerText = `Times Listened: ${listen_count}`;
		document.getElementById("modalSecondsPlayed").innerText = `Total Listen Time: ${formatTime(total_seconds)}`;
	} else {
		document.getElementById("modalTimePlayed").innerText = "Times Listened: 0";
		document.getElementById("modalSecondsPlayed").innerText = "Total Listen Time: 0:00";
	}

	document.getElementById("lyricsArea").value = "";
	document.getElementById("lyricsTranslationArea").value = "";
	document.getElementById("lyricsThumbnail").style.background = "";
	document.getElementById("lyricsSongName").innerText = "";
	document.getElementById("lyricsSongId").innerText = "";

	const cachedRows = songLyricsCache.get(songsId) || [];
	const originalRow = cachedRows.find(r => !r.language);
	if (originalRow) document.getElementById("lyricsArea").value = originalRow.lyrics || "";

	renderLyricsTimestampCol(originalRow?.synced_lyrics || "");

	const picker = document.getElementById("translatedLyricInput");
	const songPick = pipTranslationBySong.get(songsId);
	const currentLang = songPick ? songPick : picker.value;
	picker.innerHTML = '<option value="none">None</option><option value="new">New</option>';
	const translationLangs = cachedRows
		.filter(r => r.language)
		.map(r => r.language)
		.sort((a, b) => a.localeCompare(b));
	for (const lang of translationLangs) {
		const opt = document.createElement("option");
		opt.value = lang;
		opt.textContent = lang;
		picker.appendChild(opt);
	}
	if (cachedRows.some(r => r.language == currentLang)) {
		picker.value = currentLang;
	} else if (translationLangs.length > 0) {
		picker.value = translationLangs[0];
	} else {
		picker.value = "none";
	}
	document.getElementById("lyricsTranslationArea").value = picker.value != "none" && picker.value != "new" ? cachedRows.find(r => r.language == picker.value)?.lyrics || "" : "";
	if (!pipTranslationBySong.has(songsId) && picker.value != "none" && picker.value != "new") setPipTranslation(songsId, picker.value);
	refreshMiniPlayerLyrics();
	document.getElementById("lyricsArea").scrollTop = 0;
	document.getElementById("lyricsTranslationArea").scrollTop = 0;
	updateAutoTranslateBtn();
	updateDeleteBtn();

	document.getElementById("lyricsThumbnail").style.backgroundImage = `url("${thumbnailPath}?t=${Date.now()}")`;
	document.getElementById("lyricsSongName").innerText = song_name;
	if (artist && artist != "unknown") document.getElementById("lyricsSongName").innerText += ` by ${artist}`;
	document.getElementById("lyricsSongId").innerText = songsId;
	document.getElementById("originalLyricName").innerText = language ? `Original Language: ${language}` : "";

	const customiseDiv = document.getElementById("customiseModal");
	customiseDiv.scrollTop = 0;
	customiseDiv.dataset.oldThumbnailPath = thumbnailPath;
	customiseDiv.dataset.songID = songsId;
	customiseDiv.dataset.origName = song_name;
	customiseDiv.dataset.origLink = song_url || "";
	customiseDiv.dataset.origGenre = genre || "";
	customiseDiv.dataset.origArtist = artist || "";
	customiseDiv.dataset.origLanguage = language || "";
	customiseDiv.dataset.origLyrics = document.getElementById("lyricsArea").value;
	customiseDiv.dataset.origTranslation = document.getElementById("lyricsTranslationArea").value;
	customiseDiv.dataset.origSyncedLyrics = Array.from(document.getElementById("lyricsTimestampCol").children)
		.map(input => input.value)
		.join("\n");
	customiseDiv.dataset.origTranslationLang = document.getElementById("translatedLyricInput").value;
	customiseDiv.style.display = "block";
}

function isCustomiseModalDirty() {
	const div = document.getElementById("customiseModal");
	if (getComputedStyle(div).display == "none") return false;
	if (!div.dataset.songID) return false;
	return (
		document.getElementById("customiseSongName").value.trim() != div.dataset.origName ||
		document.getElementById("customiseSongLink").value != div.dataset.origLink ||
		document.getElementById("customiseSongGenre").value != div.dataset.origGenre ||
		document.getElementById("customiseSongArtist").value != div.dataset.origArtist ||
		document.getElementById("customiseSongLanguage").value != div.dataset.origLanguage ||
		document.getElementById("lyricsArea").value != div.dataset.origLyrics ||
		document.getElementById("lyricsTranslationArea").value != div.dataset.origTranslation ||
		Array.from(document.getElementById("lyricsTimestampCol").children)
			.map(input => input.value)
			.join("\n") != div.dataset.origSyncedLyrics ||
		document.getElementById("customiseThumbnail").files.length > 0
	);
}

async function closeCustomiseModal() {
	if (isCustomiseModalDirty()) {
		const save = await confirmModal("You have unsaved changes. Would you like to save before closing?", "Save & Close", "Discard");
		if (save) {
			const saved = await saveEditedSong();
			if (!saved) return;
		}
		document.getElementById("customiseModal").style.display = "none";
	} else {
		document.getElementById("customiseModal").style.display = "none";
	}
	document.querySelector(".customise-modal-body")?.classList.remove("lyrics-expanded");
	document.getElementById("lyricsExpandToggle").textContent = "Expand Lyrics";
}

async function saveEditedSong(translationOnly = false) {
	let customiseDiv = document.getElementById("customiseModal");
	let element, thumbnailPath;

	const songID = removeExtensions(customiseDiv.dataset.songID);
	const newNameInput = document.getElementById("customiseSongName").value.trim();
	const songsUrl = document.getElementById("customiseSongLink").value;
	const songsGenre = document.getElementById("customiseSongGenre").value;
	const songsArtist = document.getElementById("customiseSongArtist").value;
	const songsLanguage = document.getElementById("customiseSongLanguage").value;

	if (newNameInput.length < 1) {
		await alertModal("Please do not set a song name empty.");
		return false;
	}

	if (songNameCache.has(songID)) {
		const row = songNameCache.get(songID);
		if (!row) {
			await alertModal("Song not found in database.");
			return false;
		}

		if (document.getElementById("my-music-content").style.display == "flex") {
			element = document.querySelector(`.music-item[data-file-name="${songID}"]`);
		}

		thumbnailPath = path.join(thumbnailFolder, `${songID}.${row.thumbnail_extension}`);

		const newThumbFile = document.getElementById("customiseThumbnail").files[0];

		if (newThumbFile) {
			const buffer = Buffer.from(await newThumbFile.arrayBuffer());
			fs.writeFileSync(thumbnailPath, buffer);
			document.getElementById("customiseThumbnail").value = "";
		}

		const updated = await callSqlite({
			db: "musics",
			query: "UPDATE songs SET song_name = ?, song_url = ?, genre = ?, artist = ?, language = ? WHERE song_id = ?",
			args: [newNameInput, songsUrl, songsGenre, songsArtist, songsLanguage, songID],
			fetch: false,
		});

		const cached = songNameCache.get(songID);

		if (cached) {
			cached.song_name = newNameInput;
			cached.song_url = songsUrl;
			cached.genre = songsGenre;
			cached.artist = songsArtist;
			cached.language = songsLanguage;
		}
	} else {
		await callSqlite({
			db: "musics",
			query: "UPDATE streams SET song_name = ?, genre = ?, artist = ?, language = ? WHERE song_id = ?",
			args: [newNameInput, songsGenre, songsArtist, songsLanguage, songID],
			fetch: false,
		});

		const cachedStream = streamedSongsCache.get(songID);
		if (cachedStream) {
			cachedStream.song_name = newNameInput;
			cachedStream.genre = songsGenre;
			cachedStream.artist = songsArtist;
			cachedStream.language = songsLanguage;
		}

		const cachedHtmlEntry = streamedSongsHtmlMap.get(songID);
		if (cachedHtmlEntry) {
			cachedHtmlEntry.name = newNameInput;
			localStorage.setItem("recommendationsCache", JSON.stringify([...streamedSongsHtmlMap]));
		}

		if (document.getElementById("my-music-content").style.display == "flex") {
			element = document.querySelector(`div[data-file-name="${songID}"]`);
			if (element) {
				const nameEl = element.querySelector(".song-name");
				if (nameEl) nameEl.textContent = newNameInput;
			}
		}
	}

	const savedSongId = customiseDiv.dataset.songID;

	if (!translationOnly) {
		const lyricsValue = document.getElementById("lyricsArea").value;

		const syncedResult = buildSyncedLyricsFromTimestampCol();
		if (syncedResult.error) {
			await alertModal(syncedResult.error);
			return false;
		}
		const syncedLyricsValue = syncedResult.lrc;

		const cachedRows = songLyricsCache.get(savedSongId) || [];
		const existingOriginal = cachedRows.find(r => !r.language);
		if (existingOriginal) {
			existingOriginal.lyrics = lyricsValue;
			existingOriginal.synced_lyrics = syncedLyricsValue;
			await callSqlite({
				db: "musics",
				query: "UPDATE lyrics SET lyrics = ?, synced_lyrics = ? WHERE song_id = ? AND (language IS NULL OR language = '')",
				args: [lyricsValue, syncedLyricsValue, savedSongId],
				fetch: false,
			});
		} else {
			cachedRows.push({ lyrics: lyricsValue, language: null, synced_lyrics: syncedLyricsValue });
			await callSqlite({
				db: "musics",
				query: "INSERT INTO lyrics (song_id, lyrics, language, synced_lyrics) VALUES (?, ?, NULL, ?)",
				args: [savedSongId, lyricsValue, syncedLyricsValue],
				fetch: false,
			});
		}
		songLyricsCache.set(savedSongId, cachedRows);

		const hasLyrics = !!lyricsValue.trim();
		document.getElementById("customiseButtonBottomRight").style.color = hasLyrics ? "lime" : "white";
		customiseDiv.dataset.origLyrics = lyricsValue;
		customiseDiv.dataset.origSyncedLyrics = Array.from(document.getElementById("lyricsTimestampCol").children)
			.map(input => input.value)
			.join("\n");

		if (playingSongsID == savedSongId) {
			updateMiniPlayer(buildMiniPlayerLyrics(savedSongId, lyricsValue, parseLrc(syncedLyricsValue)));
			lastPipLyricsSongId = "";
		}

		if (lyricsPanelVisible && playingSongsID == savedSongId) renderMainLyrics();
	}

	const picker = document.getElementById("translatedLyricInput");
	const selectedLang = picker.value;
	if (selectedLang != "none" && selectedLang != "new") {
		const translationValue = document.getElementById("lyricsTranslationArea").value;
		const cachedRows = songLyricsCache.get(savedSongId) || [];
		const existingTranslation = cachedRows.find(r => r.language == selectedLang);
		if (existingTranslation) {
			existingTranslation.lyrics = translationValue;
			await callSqlite({
				db: "musics",
				query: "UPDATE lyrics SET lyrics = ? WHERE song_id = ? AND language = ?",
				args: [translationValue, savedSongId, selectedLang],
				fetch: false,
			});
		} else {
			cachedRows.push({ lyrics: translationValue, language: selectedLang });
			await callSqlite({
				db: "musics",
				query: "INSERT INTO lyrics (song_id, lyrics, language) VALUES (?, ?, ?)",
				args: [savedSongId, translationValue, selectedLang],
				fetch: false,
			});
		}
		songLyricsCache.set(savedSongId, cachedRows);
		customiseDiv.dataset.origTranslation = translationValue;
		customiseDiv.dataset.origTranslationLang = selectedLang;
		setPipTranslation(savedSongId, selectedLang);
		refreshMiniPlayerLyrics();
	}

	if (translationOnly) return true;

	customiseDiv.style.display = "none";
	document.querySelector(".customise-modal-body")?.classList.remove("lyrics-expanded");
	document.getElementById("lyricsExpandToggle").textContent = "Expand Lyrics";

	if (playingSongsID == customiseDiv.dataset.songID) {
		document.getElementById("song-name").innerText = newNameInput;
		if (songNameCache.has(songID)) document.getElementById("videothumbnailbox").style.backgroundImage = `url("${thumbnailPath}?t=${Date.now()}")`;
		updateDiscordPresence();
		if (typeof editMPRIS == "function") editMPRIS();
	}

	document.querySelectorAll(`.playlist-song[data-song-id="${songID}"]`).forEach(playlistSongEl => {
		playlistSongEl.innerText = newNameInput;
	});

	if (document.getElementById("my-music-content").style.display == "flex" && element) {
		if (musicScrollPos) document.getElementById("music-list-container").scrollTop = musicScrollPos;
		if (musicSearchValue) document.getElementById("music-search").value = musicSearchValue;
		if (newNameInput == removeExtensions(playingSongsID)) element.classList.add("playing");

		if (songNameCache.has(songID)) {
			const nameEl = element.querySelector(".song-name");
			if (nameEl) nameEl.textContent = newNameInput;

			const bgEl = element.querySelector(".background-element");
			if (bgEl) bgEl.style.backgroundImage = `url("${thumbnailPath}?t=${Date.now()}")`;
		}
	}

	return true;
}

function removeSong(fileToDelete) {
	confirmModal("Delete this song?", "Delete", "Keep").then(confirmed => {
		if (!confirmed) return;

		callSqlite({
			db: "musics",
			query: "SELECT song_extension, thumbnail_extension FROM songs WHERE song_id = ?",
			args: [fileToDelete],
			fetch: true,
		}).then(rowRes => {
			const row = rowRes[0];

			const musicFilePath = path.join(musicFolder, fileToDelete + "." + row.song_extension);
			const thumbnailFilePath = path.join(thumbnailFolder, fileToDelete + "." + row.thumbnail_extension);

			if (fs.existsSync(musicFilePath)) fs.unlinkSync(musicFilePath);
			if (fs.existsSync(thumbnailFilePath)) fs.unlinkSync(thumbnailFilePath);

			for (const [id, playlist] of playlistsMap) {
				if (!playlist.songs.includes(fileToDelete)) continue;

				const removedIndex = playlist.songs.indexOf(fileToDelete);

				const updatedSongs = playlist.songs.filter(song => song != fileToDelete);
				playlist.songs = updatedSongs;

				if (id == currentPlaylist && removedIndex > -1 && removedIndex < currentPlaylistElement) {
					currentPlaylistElement--;
				}

				callSqlite({
					db: "playlists",
					query: "UPDATE playlists SET songs = ? WHERE id = ?",
					args: [JSON.stringify(updatedSongs), id],
				});
			}

			callSqlite({ db: "musics", query: "DELETE FROM songs WHERE song_id = ?", args: [fileToDelete] });
			callSqlite({ db: "musics", query: "DELETE FROM timers WHERE song_id = ?", args: [fileToDelete] });

			songNameCache.delete(fileToDelete);

			closeModal();
			document.getElementById("customiseModal").style.display = "none";

			const divToRemove = document.querySelector(`div[alt="${fileToDelete}.${row.song_extension}"]`);
			if (divToRemove) divToRemove.remove();

			if (document.getElementById("my-music-content").style.display == "flex") renderMusics();
		});
	});
}

async function updateThumbnailImage(event, mode) {
	try {
		const file = event.target.files[0];
		const reader = new FileReader();
		reader.onload = e => {
			if (typeof mode == "number") {
				const id = mode == 1 ? "lyricsThumbnail" : mode == 2 ? "editPlaylistThumbnail" : mode == 3 ? "thumbnailImage" : null;
				const el = document.getElementById(id);
				if (el) {
					if (mode == 1) el.style.backgroundImage = `url(${e.target.result})`;
					else el.src = e.target.result;
				}
			} else if (mode instanceof HTMLElement) {
				mode.style.backgroundImage = `url(${e.target.result})`;
			}
		};
		reader.readAsDataURL(file);
	} catch (error) {
		await alertModal("Error changing thumbnail:", error.message ?? String(error));
	}
}

function escapeLikePattern(text) {
	return text.replace(/[\\%_]/g, character => "\\" + character);
}

function searchThumbnailSource(songId, thumbnailExtension) {
	const thumbnailPath = path.join(thumbnailFolder, `${songId}.${thumbnailExtension || "jpg"}`);
	if (fs.existsSync(thumbnailPath)) return `file://${thumbnailPath.replace(/\\/g, "/")}`;
	return `file://${path.join(appThumbnailFolder, "placeholder.jpg").replace(/\\/g, "/")}`;
}

function searchPlaylistThumbnailSource(playlistId, thumbnailExtension) {
	if (playlistId == "Favorites") return `file://${path.join(appThumbnailFolder, "star.svg").replace(/\\/g, "/")}`;
	const thumbnailPath = path.join(thumbnailFolder, `${playlistId}.${thumbnailExtension || "jpg"}`);
	if (fs.existsSync(thumbnailPath)) return `file://${thumbnailPath.replace(/\\/g, "/")}`;
	return `file://${path.join(appThumbnailFolder, "placeholder.jpg").replace(/\\/g, "/")}`;
}

function fallbackSearchRanking(candidates, query) {
	const loweredQuery = query.toLowerCase();
	return candidates
		.map(candidate => ({ candidate, loweredName: (candidate.name || "").toLowerCase() }))
		.sort((a, b) => {
			const aExact = a.loweredName == loweredQuery ? 0 : 1;
			const bExact = b.loweredName == loweredQuery ? 0 : 1;
			if (aExact != bExact) return aExact - bExact;
			const aPrefix = a.loweredName.startsWith(loweredQuery) ? 0 : 1;
			const bPrefix = b.loweredName.startsWith(loweredQuery) ? 0 : 1;
			if (aPrefix != bPrefix) return aPrefix - bPrefix;
			return a.candidate.name.length - b.candidate.name.length;
		})
		.slice(0, SEARCH_RESULT_LIMIT)
		.map(entry => entry.candidate);
}

async function rankSongCandidates(candidates, query, rawQuery) {
	if (!candidates.length) return [];
	const ids = candidates
		.slice()
		.sort((a, b) => a.name.length - b.name.length)
		.slice(0, SEARCH_CANDIDATE_LIMIT)
		.map(candidate => candidate.id);
	try {
		const rows = await callSqlite({
			db: "musics",
			query: `SELECT s.song_id, s.song_name, s.thumbnail_extension FROM songs s JOIN json_each(?) j ON j.value = s.song_id ORDER BY CASE WHEN LOWER(s.song_name) = ? THEN 0 ELSE 1 END, CASE WHEN LOWER(s.song_name) LIKE ? ESCAPE '\\' OR LOWER(s.song_name) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END, LENGTH(s.song_name), LOWER(s.song_name) LIMIT ${SEARCH_RESULT_LIMIT}`,
			args: [JSON.stringify(ids), query, escapeLikePattern(query) + "%", escapeLikePattern(rawQuery || query) + "%"],
			fetch: true,
		});
		return rows.map(row => ({ id: row.song_id, name: row.song_name, thumbnail: searchThumbnailSource(row.song_id, row.thumbnail_extension) }));
	} catch {
		return fallbackSearchRanking(candidates, query).map(candidate => ({ id: candidate.id, name: candidate.name, thumbnail: searchThumbnailSource(candidate.id, candidate.thumbnailExtension) }));
	}
}

async function rankPlaylistCandidates(candidates, query, rawQuery) {
	if (!candidates.length) return [];
	const ids = candidates.map(candidate => candidate.id);
	try {
		const rows = await callSqlite({
			db: "playlists",
			query: `SELECT p.id, p.name, p.thumbnail_extension FROM playlists p JOIN json_each(?) j ON j.value = p.id ORDER BY CASE WHEN LOWER(p.name) = ? THEN 0 ELSE 1 END, CASE WHEN LOWER(p.name) LIKE ? ESCAPE '\\' OR LOWER(p.name) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END, LENGTH(p.name), LOWER(p.name) LIMIT ${SEARCH_RESULT_LIMIT}`,
			args: [JSON.stringify(ids), query, escapeLikePattern(query) + "%", escapeLikePattern(rawQuery || query) + "%"],
			fetch: true,
		});
		return rows.map(row => ({ id: row.id, name: row.name, thumbnail: searchPlaylistThumbnailSource(row.id, row.thumbnail_extension) }));
	} catch {
		return fallbackSearchRanking(candidates, query).map(candidate => ({ id: candidate.id, name: candidate.name, thumbnail: searchPlaylistThumbnailSource(candidate.id, candidate.thumbnailExtension) }));
	}
}

function updateSearchSelection() {
	if (!searchModalResults) return;
	searchModalResults.querySelectorAll(".search-result").forEach((element, index) => element.classList.toggle("selected", index == searchResultIndex));
}

function clearSearchResults() {
	searchResults = [];
	searchResultIndex = 0;
	if (!searchModalResults) return;
	searchModalResults.innerHTML = "";
	searchModalResults.style.display = "none";
}

function renderSearchResults(results) {
	searchResults = results;
	if (searchResultIndex >= results.length) searchResultIndex = 0;
	if (!searchModalResults) return;
	searchModalResults.innerHTML = "";
	results.forEach((result, index) => {
		const row = document.createElement("div");
		row.className = index == searchResultIndex ? "search-result selected" : "search-result";
		const thumbnail = document.createElement("img");
		thumbnail.className = "search-result-thumbnail";
		thumbnail.src = result.thumbnail;
		thumbnail.alt = result.name;
		const name = document.createElement("span");
		name.className = "search-result-name";
		name.textContent = result.name;
		row.appendChild(thumbnail);
		row.appendChild(name);
		row.addEventListener("mouseenter", () => {
			searchResultIndex = index;
			updateSearchSelection();
		});
		row.addEventListener("click", () => {
			searchResultIndex = index;
			pickSearchResult();
		});
		searchModalResults.appendChild(row);
	});
	searchModalResults.style.display = results.length ? "flex" : "none";
}

async function searchSong() {
	const token = ++searchRequestToken;
	try {
		const query = normalizeText(searchModalInput.value);
		const foundDiv = document.getElementById("searchModalFound");
		if (!query) {
			clearSearchResults();
			foundDiv.innerText = "Found: Nothing";
			return;
		}

		const candidates = Array.from(songNameCache.entries())
			.map(([song_id, data]) => ({ id: song_id, name: data.song_name, thumbnailExtension: data.thumbnail_extension }))
			.filter(song => song.name && normalizeText(song.name).includes(query));

		const results = await rankSongCandidates(candidates, query, searchModalInput.value.trim());
		if (token != searchRequestToken) return;
		renderSearchResults(results);
		foundDiv.innerText = results.length ? `Found: ${results[0].name}` : "Found: Nothing";
	} catch {}
}

async function searchPlaylist() {
	const token = ++searchRequestToken;
	try {
		const query = normalizeText(searchModalInput.value);
		const foundDiv = document.getElementById("searchModalFound");
		if (!query) {
			clearSearchResults();
			foundDiv.innerText = "Found: Nothing";
			return;
		}

		const candidates = [...playlistsMap.values()]
			.filter(playlist => playlist.id != "SEARCH_SHUFFLE" && playlist.name && normalizeText(playlist.name).includes(query))
			.map(playlist => ({ id: playlist.id, name: playlist.name, thumbnailExtension: playlist.thumbnail_extension }));

		const results = await rankPlaylistCandidates(candidates, query, searchModalInput.value.trim());
		if (token != searchRequestToken) return;
		renderSearchResults(results);
		foundDiv.innerText = results.length ? `Found: ${results[0].name}` : "Found: Nothing";
	} catch {}
}

async function searchShuffle() {
	const token = ++searchRequestToken;
	try {
		const query = searchModalInput.value.trim().toLowerCase();
		const foundDiv = document.getElementById("searchModalFound");
		if (!query) {
			clearSearchResults();
			foundDiv.innerText = "Found: Nothing";
			return;
		}

		const matched = filterSongs(query);
		foundDiv.innerText = `Found ${matched.length} songs`;
		if (!matched.length) {
			clearSearchResults();
			return;
		}

		const candidates = matched.filter(song => song.song_name).map(song => ({ id: song.id, name: song.song_name, thumbnailExtension: song.thumbnail_extension }));
		const results = await rankSongCandidates(candidates, query, searchModalInput.value.trim());
		if (token != searchRequestToken) return;
		renderSearchResults(results);
	} catch {}
}

function startSearchShuffle(query, startingSongId) {
	const matched = filterSongs(query);
	if (!matched.length) return;
	const songIds = matched.map(song => song.id);

	playlistsMap.set("SEARCH_SHUFFLE", {
		id: "SEARCH_SHUFFLE",
		name: "SEARCH_SHUFFLE",
		query: query,
		songs: songIds,
		thumbnail_extension: null,
	});

	const startingIndex = Math.max(0, songIds.indexOf(startingSongId));
	if (!isShuffleActive) toggleShuffle();
	playPlaylist("SEARCH_SHUFFLE", startingIndex);
}

async function pickSearchResult() {
	const mode = document.getElementById("searchModal").dataset.mode;
	if (!searchResults.length) {
		if (mode == "playlist") await searchPlaylist();
		else if (mode == "shuffle") await searchShuffle();
		else await searchSong();
	}

	const result = searchResults[searchResultIndex];
	if (!result) {
		if (mode == "playlist") {
			searchModalInput.classList.add("red-placeholder");
			searchModalInput.placeholder = "Playlist not found.";
		} else if (mode == "shuffle") {
			searchModalInput.classList.add("red-placeholder");
			searchModalInput.placeholder = "Song not found.";
		}
		return;
	}

	const query = searchModalInput.value.trim().toLowerCase();
	searchModalInput.value = "";
	clearSearchResults();
	document.getElementById("searchModal").style.display = "none";

	if (mode == "playlist") {
		searchModalInput.classList.add("red-placeholder");
		searchModalInput.placeholder = "Playlist not found.";
		playPlaylist(result.id, 0);
		return;
	}

	if (mode == "shuffle") {
		startSearchShuffle(query, result.id);
		return;
	}

	playMusic(result.id, null);
}

function playLastPlaylist() {
	const lastPlaylistId = localStorage.getItem("lastPlaylist");
	playPlaylist(lastPlaylistId, 0);
}

document.querySelectorAll('input[type="range"]').forEach(range => {
	range.tabIndex = -1;
	range.addEventListener("focus", () => range.blur());
	range.addEventListener(
		"keydown",
		e => {
			e.preventDefault();
			e.stopImmediatePropagation();
		},
		true,
	);
});

document.addEventListener("keydown", event => {
	if (event.key == "Escape") isCustomiseModalDirty() ? closeCustomiseModal() : closeModal();
	if (event.key == "Tab") event.preventDefault();
	if (event.key == "Enter" && document.getElementById("downloadModal").style.display == "block") return loadNewPage("download");
	if (event.key == "Enter" && document.activeElement == document.getElementById("music-search") && musicMode == "stream") searchYoutubeInMusics();
	if (event.key == "Enter" && document.getElementById("searchModal").style.display == "flex") {
		return pickSearchResult();
	}

	if (document.activeElement.tagName == "INPUT" || document.activeElement.tagName == "TEXTAREA" || document.activeElement.tagName == "SELECT" || disableKeyPresses == 1) {
		return;
	}

	if (event.key == key_Rewind) {
		skipBackward();
	} else if (event.key == key_Previous) {
		playPreviousSong();
	} else if (event.key == key_PlayPause) {
		playPause();
	} else if (event.key == key_Next) {
		playNextSong();
	} else if (event.key == key_Skip) {
		skipForward();
	} else if (event.key == key_Autoplay) {
		toggleAutoplay();
	} else if (event.key == key_Shuffle) {
		toggleShuffle();
	} else if (event.key == key_Mute) {
		mute();
	} else if (event.key == key_Speed) {
		document.getElementById("speedModal").style.display == "block" ? closeModal() : speed();
	} else if (event.key == key_Loop) {
		toggleLoop();
	} else if (event.key == key_searchSong) {
		event.preventDefault();
		searchModalInput.classList.remove("red-placeholder");
		searchModalInput.placeholder = "Type a song name, and press Enter";
		document.getElementById("searchModalTitle").innerText = "Quick Song Search";
		document.getElementById("searchModal").dataset.mode = "song";
		document.getElementById("searchModal").style.display = "flex";
		document.getElementById("searchModalFound").style.display = "flex";
		clearSearchResults();
		searchModalInput.focus();
		searchSong();
	} else if (event.key == key_searchPlaylist) {
		event.preventDefault();
		searchModalInput.classList.remove("red-placeholder");
		searchModalInput.placeholder = "Type a playlist name, and press Enter";
		document.getElementById("searchModalTitle").innerText = "Quick Playlist Search";
		document.getElementById("searchModalFound").style.display = "flex";
		document.getElementById("searchModal").dataset.mode = "playlist";
		document.getElementById("searchModal").style.display = "flex";
		clearSearchResults();
		searchModalInput.focus();
		searchPlaylist();
	} else if (event.key == key_searchShuffle) {
		event.preventDefault();
		searchModalInput.classList.remove("red-placeholder");
		searchModalInput.placeholder = "Type a search query, and press Enter";
		document.getElementById("searchModalTitle").innerText = "Search Shuffle";
		document.getElementById("searchModalFound").style.display = "flex";
		document.getElementById("searchModal").dataset.mode = "shuffle";
		document.getElementById("searchModal").style.display = "flex";
		clearSearchResults();
		searchModalInput.focus();
		searchShuffle();
	} else if (event.key == key_randomSong) {
		randomSongFunctionMainMenu();
	} else if (event.key == key_randomPlaylist) {
		randomPlaylistFunctionMainMenu();
	} else if (event.key == key_lastPlaylist) {
		playLastPlaylist();
	} else if (event.key == key_lyrics) {
		opencustomiseModal(playingSongsID);
	} else if (event.key == key_PiP) {
		pictureInPicture = pictureInPicture == 1 ? 0 : 1;
		callSqlite({ db: "settings", query: "UPDATE settings SET pictureInPicture = ?", args: [pictureInPicture] });
		lastPipLyricsSongId = "";
		pictureInPicture == 1 ? ipcRenderer.send("open-miniplayer", { assetsFolder: appThumbnailFolder, pipShowThumbnail, pipShowLyrics, volume: Number(volumeControl.value) }) : ipcRenderer.send("miniplayer-close");
		if (pictureInPicture == 1) sendKeybindsToPiP();
	}

	if (event.key == "ArrowLeft" && document.getElementById("my-music-content").style.display == "flex" && displayPage == "page") {
		if (currentPage > 1) {
			currentPage--;
			renderMusics();
		}
	} else if (event.key == "ArrowRight" && document.getElementById("my-music-content").style.display == "flex" && displayPage == "page") {
		const totalPages = musicMode == "offline" ? Math.ceil(songNameCache.size / (3 * previousItemsPerRow)) : Math.ceil(streamedSongsHtmlMap.size / (3 * previousItemsPerRow));
		if (currentPage < totalPages) {
			currentPage++;
			renderMusics();
		}
	}
});

function setupLazyBackgrounds() {
	const bgElements = document.querySelectorAll(".background-element[data-bg]");
	const vh = window.innerHeight;
	const margin = `${4 * vh}px 0px`;

	if ("IntersectionObserver" in window) {
		const observer = new IntersectionObserver(
			(entries, obs) => {
				entries.forEach(entry => {
					if (entry.isIntersecting) {
						const el = entry.target;
						const realBg = el.dataset.bg;
						if (realBg) {
							const img = new Image();
							img.onload = () => {
								el.style.backgroundImage = `url('${realBg}')`;
								el.classList.add("loaded-bg");
								obs.unobserve(el);
							};
							img.src = realBg;
						}
					}
				});
			},
			{
				rootMargin: margin,
			},
		);

		bgElements.forEach(el => observer.observe(el));
	} else {
		bgElements.forEach(el => {
			const bg = el.dataset.bg;
			if (bg) {
				el.style.backgroundImage = `url('${bg}')`;
				el.classList.add("loaded-bg");
			}
		});
	}
}

function handleDropdownChange(option, selectElement) {
	const selectedValue = Number(selectElement.value);
	callSqlite({
		db: "settings",
		query: `UPDATE settings SET ${option} = ?`,
		args: [selectedValue],
		fetch: false,
	});
	dividevolume = selectedValue;
	if (audioPlayer) audioPlayer.stdin.write(`volume ${volumeControl.value / 100 / dividevolume}\n`);
	sendVolumeToPip();
}

function getSongNameById(songId) {
	const row = songNameCache.get(songId);
	return row ? row.song_name : null;
}

function refreshFavoritesButtonColor() {
	const button = document.getElementById("addToFavoritesButtonBottomRight");
	if (!button) return;
	const favPlaylist = playlistsMap.get("Favorites");
	const inFavorites = !!favPlaylist && !!playingSongsID && favPlaylist.songs.includes(playingSongsID);
	button.style.color = inFavorites ? "red" : "white";
}

function bottomRightFunctions(input) {
	if (!playingSongsID) return;

	if (input == "addToPlaylist") {
		openAddToPlaylistModal(playingSongsID);
	} else if (input == "addToFavorites") {
		const fav = playlistsMap.get("Favorites");

		if (!fav) return;

		if (!fav.songs.includes(playingSongsID)) {
			fav.songs.push(playingSongsID);

			callSqlite({
				db: "playlists",
				query: "UPDATE playlists SET songs = ? WHERE id = ?",
				args: [JSON.stringify(fav.songs), "Favorites"],
			});

			if (getComputedStyle(document.getElementById("playlists-content")).display == "grid") getPlaylists(true);

			refreshFavoritesButtonColor();
		}
	} else if (input == "customise") {
		opencustomiseModal(playingSongsID);
	}
}

function toggleLyricsExpand() {
	const modalBody = document.querySelector(".customise-modal-body");
	const btn = document.getElementById("lyricsExpandToggle");
	const expanded = modalBody.classList.toggle("lyrics-expanded");
	btn.textContent = expanded ? "Collapse Lyrics" : "Expand Lyrics";
}

async function onTranslationPickerChange() {
	const picker = document.getElementById("translatedLyricInput");
	const selected = picker.value;
	const div = document.getElementById("customiseModal");

	if (document.getElementById("lyricsTranslationArea").value != div.dataset.origTranslation) {
		const save = await confirmModal("You have unsaved changes in the current translation. Save before switching?", "Save", "Discard");
		if (save) await saveEditedSong(true);
	}

	if (selected == "new") {
		const newLang = await promptLanguageModal();
		if (!newLang) {
			picker.value = div.dataset.origTranslationLang || "none";
			return;
		}
		const songLang = div.dataset.origLanguage;
		if (newLang.trim().toLowerCase() == songLang.trim().toLowerCase()) {
			await alertModal(`"${newLang}" is the original language of this song. Please choose a different language.`);
			picker.value = div.dataset.origTranslationLang || "none";
			return;
		}
		const cachedRows = songLyricsCache.get(div.dataset.songID) || [];
		if (cachedRows.some(r => r.language?.toLowerCase() == newLang.trim().toLowerCase())) {
			await alertModal(`A translation for "${newLang}" already exists.`);
			picker.value = div.dataset.origTranslationLang || "none";
			return;
		}
		const opt = document.createElement("option");
		opt.value = newLang.trim();
		opt.textContent = newLang.trim();
		picker.insertBefore(opt, null);
		picker.value = newLang.trim();
		document.getElementById("lyricsTranslationArea").value = "";
		div.dataset.origTranslation = "";
		div.dataset.origTranslationLang = newLang.trim();
		updateAutoTranslateBtn();
		updateDeleteBtn();
		setPipTranslation(div.dataset.songID, newLang.trim());
		refreshMiniPlayerLyrics();
		return;	}

	if (selected == "none") {
		document.getElementById("lyricsTranslationArea").value = "";
		div.dataset.origTranslation = "";
		div.dataset.origTranslationLang = "none";
		updateAutoTranslateBtn();
		updateDeleteBtn();
		setPipTranslation(div.dataset.songID, "");
		refreshMiniPlayerLyrics();
		return;
	}

	const cachedRows = songLyricsCache.get(div.dataset.songID) || [];
	const row = cachedRows.find(r => r.language == selected);
	document.getElementById("lyricsTranslationArea").value = row?.lyrics || "";
	div.dataset.origTranslation = document.getElementById("lyricsTranslationArea").value;
	div.dataset.origTranslationLang = selected;
	updateAutoTranslateBtn();
	updateDeleteBtn();
	setPipTranslation(div.dataset.songID, selected);
	refreshMiniPlayerLyrics();
}

function promptLanguageModal() {
	return new Promise(resolve => {
		const overlay = document.createElement("div");
		overlay.className = "lang-prompt-overlay";
		overlay.innerHTML = `
			<div class="lang-prompt-box">
				<div class="lang-prompt-title">New Translation Language</div>
				<input class="lang-prompt-input" type="text" placeholder="e.g. Spanish" autofocus />
				<div class="lang-prompt-actions">
					<button class="lang-prompt-confirm">Add</button>
					<button class="lang-prompt-cancel">Cancel</button>
				</div>
			</div>`;
		document.body.appendChild(overlay);

		const input = overlay.querySelector(".lang-prompt-input");
		const confirm = overlay.querySelector(".lang-prompt-confirm");
		const cancel = overlay.querySelector(".lang-prompt-cancel");

		const finish = val => {
			overlay.remove();
			resolve(val);
		};

		confirm.onclick = () => {
			const v = input.value.trim();
			if (v) finish(v);
		};
		cancel.onclick = () => finish(null);
		input.focus();
		input.addEventListener("keydown", e => {
			if (e.key == "Enter") {
				const v = input.value.trim();
				if (v) finish(v);
			}
			if (e.key == "Escape") finish(null);
		});
	});
}

async function deleteCurrentTranslation() {
	const picker = document.getElementById("translatedLyricInput");
	const selected = picker.value;
	if (selected == "none" || selected == "new") return;

	const confirmed = await confirmModal(`Delete the "${selected}" translation?`, "Delete", "Cancel");
	if (!confirmed) return;

	const div = document.getElementById("customiseModal");
	const songId = div.dataset.songID;

	await callSqlite({
		db: "musics",
		query: "DELETE FROM lyrics WHERE song_id = ? AND language = ?",
		args: [songId, selected],
		fetch: false,
	});

	const cachedRows = songLyricsCache.get(songId) || [];
	songLyricsCache.set(
		songId,
		cachedRows.filter(r => r.language != selected),
	);

	const opt = picker.querySelector(`option[value="${selected}"]`);
	if (opt) opt.remove();
	picker.value = "none";
	document.getElementById("lyricsTranslationArea").value = "";
	div.dataset.origTranslation = "";
	div.dataset.origTranslationLang = "none";
	if (pipTranslationBySong.get(songId) == selected) clearPipTranslation(songId);
	refreshMiniPlayerLyrics();
}

async function translateLyrics(lyrics, sourceLang, targetLang, limit = 450) {
	if (!window.LANG_MAP) await loadJSFile("lang_map");
	const srcCode = window.LANG_MAP[sourceLang.toLowerCase().trim()] ?? sourceLang.toLowerCase().trim();
	const tgtCode = window.LANG_MAP[targetLang.toLowerCase().trim()] ?? targetLang.toLowerCase().trim();
	sourceLang = srcCode;
	targetLang = tgtCode;
	function split(text) {
		if (text.length <= limit) {
			return [text];
		}

		if (text.includes("\n")) {
			const lines = text.split("\n");
			const chunks = [];
			let current = "";

			for (const line of lines) {
				if ((current + (current ? "\n" : "") + line).length <= limit) {
					current += (current ? "\n" : "") + line;
				} else {
					if (current) {
						chunks.push(current);
					}

					if (line.length > limit) {
						chunks.push(...split(line));
						current = "";
					} else {
						current = line;
					}
				}
			}

			if (current) {
				chunks.push(current);
			}

			return chunks;
		}

		let index = -1;

		for (let i = limit; i > Math.max(0, limit - 100); i--) {
			if (/[A-Z]/.test(text[i])) {
				index = i;
				break;
			}
		}

		if (index === -1) {
			index = limit;
		}

		return [...split(text.slice(0, index)), ...split(text.slice(index))];
	}

	const paragraphs = lyrics.split("\n\n");
	const chunks = [];
	const counts = [];

	for (const paragraph of paragraphs) {
		const parts = split(paragraph);
		chunks.push(...parts);
		counts.push(parts.length);
	}

	const translatedChunks = await Promise.all(
		chunks.map(async chunk => {
			const response = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(chunk)}`);

			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`);
			}

			const data = await response.json();

			return data[0].map(c => c[0]).join("");
		}),
	);

	let i = 0;

	return counts
		.map(count => {
			const result = translatedChunks.slice(i, i + count).join("\n");
			i += count;
			return result;
		})
		.join("\n\n");
}

function updateAutoTranslateBtn() {
	const picker = document.getElementById("translatedLyricInput");
	const selected = picker.value;
	const sourceLang = document.getElementById("customiseSongLanguage").value.trim();
	const lyricsValue = document.getElementById("lyricsArea").value.trim();
	const btn = document.getElementById("autoTranslateBtn");
	btn.disabled = !sourceLang || !lyricsValue || selected == "none" || selected == "new";
}

function updateDeleteBtn() {
	const picker = document.getElementById("translatedLyricInput");
	const selected = picker.value;
	const btn = document.getElementById("deleteTranslationBtn");
	btn.disabled = selected == "none" || selected == "new";
}

async function autoTranslateLyrics() {
	const picker = document.getElementById("translatedLyricInput");
	const targetLang = picker.value;
	const sourceLang = document.getElementById("customiseSongLanguage").value.trim();
	const lyrics = document.getElementById("lyricsArea").value;
	const btn = document.getElementById("autoTranslateBtn");

	btn.disabled = true;
	btn.textContent = "Translating...";

	try {
		const translated = await translateLyrics(lyrics, sourceLang, targetLang);
		document.getElementById("lyricsTranslationArea").value = translated;
	} catch (error) {
		await alertModal("Translation failed: " + (error.message ?? String(error)));
	} finally {
		btn.textContent = "Auto-Translate";
		updateAutoTranslateBtn();
		updateDeleteBtn();
	}
}

async function fetchLrclibForCurrentSong() {
	const customiseDiv = document.getElementById("customiseModal");
	const songId = customiseDiv.dataset.songID;
	if (!songId) return;

	const row = songNameCache.get(songId);
	const hasArtist = row && row.artist && row.artist.trim() && row.artist != "unknown";
	if (!hasArtist) {
		const proceed = await threeWayModal("This song has no artist info. LRCLIB matching works best with an artist name. Add one first?", "Add Artist", "Continue Anyway", "Cancel");
		if (proceed == "option1") return;
		if (proceed == "option3") return;
	}

	const btn = document.getElementById("fetchLrclibBtn");
	btn.disabled = true;
	btn.textContent = "Fetching...";

	try {
		const { bestMatch, allResults } = await fetchSongLyrics(songId);
		const withLyrics = allResults.filter(r => r.plainLyrics);

		if (withLyrics.length == 0) {
			btn.textContent = "No Results";
			await alertModal("No lyrics found on LRCLIB for this song.");
			return;
		}

		const cachedRows = songLyricsCache.get(songId) || [];
		const existingOriginal = cachedRows.find(r => !r.language);
		const hasExisting = existingOriginal && existingOriginal.lyrics && existingOriginal.lyrics.trim();

		let chosen = null;

		if (hasExisting || withLyrics.length > 1) {
			chosen = await comparisonModal({
				title: "Compare Lyrics",
				currentLabel: "Current Lyrics",
				fetchedLabel: "Fetched Lyrics",
				current: hasExisting ? { plainLyrics: existingOriginal.lyrics, syncedLyrics: existingOriginal.synced_lyrics } : null,
				results: withLyrics,
				renderPreview: item => {
					let html = "";
					if (item.trackName) html += `<div class="comparison-preview-title">${item.trackName}</div>`;
					if (item.artistName) html += `<div class="comparison-preview-subtitle">${item.artistName}${item.albumName ? " - " + item.albumName : ""}</div>`;
					const tags = [];
					if (item.plainLyrics) tags.push("Lyrics");
					if (item.syncedLyrics) tags.push("Synced");
					if (tags.length) html += `<div class="comparison-preview-meta">${tags.map(t => `<span class="comparison-preview-tag${t === "Synced" ? " synced" : ""}">${t}</span>`).join("")}</div>`;
					if (item.syncedLyrics) {
						const lines = item.syncedLyrics.split("\n").slice(0, 30);
						html += `<div class="comparison-preview-text comparison-preview-synced">`;
						for (const line of lines) {
							const match = line.match(/^\[(\d{2}):(\d{2})\.(\d{2,3})\]\s?(.*)/);
							if (match) {
								const ts = `${match[1]}:${match[2]}`;
								const text = (match[4] || "").replace(/\r$/, "");
								html += `<span class="synced-ts">${ts}</span> ${text}\n`;
							} else if (line.trim()) {
								html += `${line}\n`;
							}
						}
						html += `</div>`;
					} else if (item.plainLyrics) {
						const preview = item.plainLyrics.split("\n").slice(0, 20).join("\n");
						html += `<div class="comparison-preview-text">${preview}</div>`;
					}
					return html;
				},
			});
		} else {
			chosen = withLyrics[0];
		}

		if (!chosen) {
			btn.textContent = "Fetch Lyrics";
			return;
		}

		const saved = await saveFetchedLyrics(songId, chosen);
		document.getElementById("lyricsArea").value = saved.plainLyrics;
		customiseDiv.dataset.origLyrics = saved.plainLyrics;
		renderLyricsTimestampCol(saved.syncedLyrics);
		customiseDiv.dataset.origSyncedLyrics = Array.from(document.getElementById("lyricsTimestampCol").children)
			.map(input => input.value)
			.join("\n");

		const hasLyrics = !!saved.plainLyrics.trim();
		document.getElementById("customiseButtonBottomRight").style.color = hasLyrics ? "lime" : "white";

		if (playingSongsID == songId) {
			updateMiniPlayer(buildMiniPlayerLyrics(songId, saved.plainLyrics, saved.parsedSyncedLyrics));
			lastPipLyricsSongId = "";
		}

		btn.textContent = "Fetched!";
		if (lyricsPanelVisible) renderMainLyrics();
	} catch (error) {
		btn.textContent = "Failed";
		await alertModal("Failed to fetch lyrics: " + (error.message ?? String(error)));
	} finally {
		btn.disabled = false;
		setTimeout(() => {
			btn.textContent = "Fetch Lyrics";
		}, 2000);
	}
}

async function saveUserProgress() {
	if (songPauseStartTime) totalPausedTime += Math.floor(Date.now() / 1000 - songPauseStartTime);

	if (songStartTime && Math.floor(Date.now() / 1000) - songStartTime - totalPausedTime >= 5) {
		const theId = removeExtensions(playingSongsID).replace("tarator", "").replace("-", "");
		const currentTimeUnix = Math.floor(Date.now() / 1000 - totalPausedTime);
		const playlist = currentPlaylist ? currentPlaylist.replace("tarator-", "") : null;

		await callSqlite({
			db: "musics",
			query: "INSERT INTO timers (song_id, start_time, end_time, playlist) VALUES (?, ?, ?, ?)",
			args: [theId, songStartTime, currentTimeUnix, playlist],
			fetch: false,
		});

		logChange("debug", `New listen data: ${theId} --> ${songStartTime} - ${currentTimeUnix}, ${currentTimeUnix - songStartTime} seconds. Playlist: ${playlist}`);
	}

	songStartTime = Math.floor(Date.now() / 1000);
	songPauseStartTime = null;
	totalPausedTime = 0;
}

async function stabiliseThisSong(songId) {
	const songData = songNameCache.get(songId);
	if (!songData) return;

	if (songData.stabilised == 1) return await alertModal("You have this song already stabilised.");

	const stabiliseButton = document.getElementById("stabiliseSongButton");
	const stabiliseLabel = stabiliseButton.textContent;
	stabiliseButton.disabled = true;
	await normalizeAudio(path.join(musicFolder, songId + "." + songData.song_extension), progress => {
		stabiliseButton.textContent = `${stabiliseLabel} (${Math.ceil(progress.secondsLeft)}s left)`;
	});
	stabiliseButton.textContent = stabiliseLabel;

	await callSqlite({
		db: "musics",
		query: "UPDATE songs SET stabilised = 1 WHERE song_id = ?",
		args: [songId],
		fetch: false,
	});

	songData.stabilised = 1;

	if (typeof refreshStabiliseCount == "function") refreshStabiliseCount();
	await alertModal(`Song "${songData.song_name}" successfully stabilised.`);
	document.getElementById("stabiliseSongButton").disabled = false;
}

function getInterpolatedPosition() {
	if (!isInterpolating || lastSyncTimestamp == 0) return lastAuthoritativePosition;
	const elapsed = (performance.now() - lastSyncTimestamp) / 1000;
	return lastAuthoritativePosition + elapsed;
}

function scheduleTick() {
	if (tickTimer) clearTimeout(tickTimer);
	tickTimer = setTimeout(tick, playing ? 200 : 1000);
}

function tick() {
	try {
		if (!isUserSeeking && songDuration > 0) {
			const pos = getInterpolatedPosition();
			const clamped = Math.min(pos, songDuration);
			videoLength.textContent = `${formatTime(clamped)} / ${formatTime(songDuration)}`;
			videoProgress.value = (clamped / songDuration) * 100;

			const pipProgress = songDuration > 10 ? Math.min(1, Math.max(0, (clamped - 5) / (songDuration - 10))) : 0;

			if (playingSongsID.length != 11) {
				const row = songNameCache.get(playingSongsID);
				if (!row) return playNextSong();

				updateMiniPlayer({
					progress: `${formatTime(clamped)} / ${formatTime(songDuration)}`,
					thumbnail: path.join(thumbnailFolder, `${playingSongsID}.${row.thumbnail_extension}`),
					songName: row.song_name,
					isPlaying: playing,
					songProgress: pipProgress,
					songTime: clamped,
					songLength: songDuration,
				});
			} else {
				const row = getStreamedSongData(playingSongsID);
				if (!row) return playNextSong();

				updateMiniPlayer({
					progress: `${formatTime(clamped)} / ${formatTime(songDuration)}`,
					thumbnail: row.thumbnail_url,
					songName: row.song_name,
					isPlaying: playing,
					songProgress: pipProgress,
					songTime: clamped,
					songLength: songDuration,
				});
			}

			if (player && playingSongsID) player.getPosition = () => Math.floor(clamped * 1e6);

			if (playingSongsID && playingSongsID != lastPipLyricsSongId) {
				try {
					const cachedRows = songLyricsCache.get(playingSongsID) || [];
					const originalRow = cachedRows.find(r => !r.language);
					updateMiniPlayer(buildMiniPlayerLyrics(playingSongsID, originalRow?.lyrics || "", parseLrc(originalRow?.synced_lyrics || "")));
					lastPipLyricsSongId = playingSongsID;
				} catch (err) {
					logChange("error", "Error sending lyrics to PiP: " + (err?.message ?? String(err)));
				}
			}

			if (lyricsPanelVisible && playingSongsID) updateMainLyricsSync(clamped);
		}

		scheduleTick();
	} catch (error) {
		logChange("error", error?.message ?? String(error));
		scheduleTick();
	}
}

function updateMiniPlayer(state) {
	ipcRenderer.send("renderer-miniplayer-update", state);
}

function getPipTranslationData(songId, originalLineCount, originalIsSynced) {
	const language = getPipTranslationLanguage(songId);
	if (!language) return { lines: [], mismatch: false };

	const cachedRows = songLyricsCache.get(songId) || [];
	const row = cachedRows.find(r => r.language == language);
	if (!row?.lyrics) return { lines: [], mismatch: false };

	const translationSynced = parseLrc(row.synced_lyrics || "");
	let lines;
	if (translationSynced.length > 0) lines = translationSynced.map(entry => entry.text);
	else if (originalIsSynced) lines = row.lyrics.split("\n").filter(line => line.trim().length > 0);
	else lines = row.lyrics.split("\n");

	if (lines.length != originalLineCount) return { lines: [], mismatch: true };
	return { lines: lines, mismatch: false };
}

function buildMiniPlayerLyrics(songId, plainLyrics, syncedLyrics) {
	const originalIsSynced = syncedLyrics.length > 0;
	const originalLineCount = originalIsSynced ? syncedLyrics.length : plainLyrics.split("\n").length;
	const translation = getPipTranslationData(songId, originalLineCount, originalIsSynced);
	return {
		songId: songId,
		lyrics: plainLyrics,
		syncedLyrics: syncedLyrics,
		translationLines: translation.lines,
		translationMismatch: translation.mismatch,
		translationLanguages: getSongTranslationLanguages(songId),
		translationLanguage: getPipTranslationLanguage(songId),
		translateCurrentOnly: pipTranslateCurrentOnly,
	};
}

function refreshMiniPlayerLyrics() {
	if (!playingSongsID) return;
	const cachedRows = songLyricsCache.get(playingSongsID) || [];
	const originalRow = cachedRows.find(r => !r.language);
	updateMiniPlayer(buildMiniPlayerLyrics(playingSongsID, originalRow?.lyrics || "", parseLrc(originalRow?.synced_lyrics || "")));
	lastPipLyricsSongId = "";
}

function sendKeybindsToPiP() {
	updateMiniPlayer({
		keybinds: {
			previous: key_Previous,
			playPause: key_PlayPause,
			next: key_Next,
			rewind: key_Rewind,
			skip: key_Skip,
			autoplay: key_Autoplay,
			shuffle: key_Shuffle,
			mute: key_Mute,
			speed: key_Speed,
			loop: key_Loop,
			randomSong: key_randomSong,
			randomPlaylist: key_randomPlaylist,
			lastPlaylist: key_lastPlaylist,
			pip: key_PiP,
		},
	});
}

function logChange(level, message) {
	const levelNum = LOG_LEVELS[level] ?? LOG_LEVELS.info;
	if (levelNum > LOG_LEVEL) return;

	if (level == "error") {
		console.error(message);
	} else if (level == "warn") {
		console.warn(message);
	} else {
		console.log(message);
	}

	callSqlite({
		db: "logs",
		query: "INSERT INTO logs (level, message) VALUES (?, ?)",
		args: [level, message],
		fetch: false,
	}).catch(() => {});
}

let lyricsPanelVisible = false;
let mainLyricLines = [];
let mainCurrentLyricIndex = -1;

function toggleLyricsPanel() {
	lyricsPanelVisible = !lyricsPanelVisible;
	const panel = document.getElementById("lyricsPanel");

	if (lyricsPanelVisible) {
		panel.classList.add("visible");
		renderMainLyrics();
	} else {
		panel.classList.remove("visible");
	}
}

function renderMainLyrics() {
	const container = document.getElementById("mainLyricsContainer");
	container.innerHTML = "";
	mainLyricLines = [];
	mainCurrentLyricIndex = -1;

	if (!playingSongsID) return;

	const cachedRows = songLyricsCache.get(playingSongsID) || [];
	const originalRow = cachedRows.find(r => !r.language);
	if (!originalRow) return;

	const syncedLyrics = parseLrc(originalRow.synced_lyrics || "");
	const plainLyrics = originalRow.lyrics || "";

	if (syncedLyrics.length > 0) {
		mainLyricLines = syncedLyrics;
		for (let i = 0; i < syncedLyrics.length; i++) {
			const div = document.createElement("div");
			div.className = "main-lyric-line";
			div.dataset.index = i;
			div.textContent = syncedLyrics[i].text || "\u00A0";
			container.appendChild(div);
		}
	} else if (plainLyrics) {
		const lines = plainLyrics.split("\n");
		for (const line of lines) {
			const div = document.createElement("div");
			div.className = "main-lyric-line";
			div.textContent = line || "\u00A0";
			container.appendChild(div);
		}
	}
}

function updateMainLyricsSync(currentTime) {
	if (!lyricsPanelVisible || mainLyricLines.length == 0) return;

	let index = -1;
	for (let i = 0; i < mainLyricLines.length; i++) {
		if (mainLyricLines[i].time <= currentTime) {
			index = i;
		} else {
			break;
		}
	}

	if (index == mainCurrentLyricIndex) return;
	mainCurrentLyricIndex = index;

	const container = document.getElementById("mainLyricsContainer");
	const lines = container.querySelectorAll(".main-lyric-line");

	for (let i = 0; i < lines.length; i++) {
		lines[i].classList.remove("current", "past");
		if (i == index) lines[i].classList.add("current");
		else if (i < index) lines[i].classList.add("past");
	}

	if (index >= 0 && index < lines.length) {
		const line = lines[index];
		const containerRect = container.getBoundingClientRect();
		const lineRect = line.getBoundingClientRect();
		const offset = lineRect.top - containerRect.top - containerRect.height / 2 + lineRect.height / 2;
		container.scrollBy({ top: offset, behavior: "smooth" });
	}
}

function renderPatchMarkdown(text) {
	const escaped = text.replace(/\r/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
	const inline = s =>
		s
			.replace(/`([^`]+)`/g, "<code>$1</code>")
			.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
			.replace(/(^|[^*\w])\*([^*\n]+)\*/g, "$1<em>$2</em>")
			.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');
	let html = "";
	let inList = false;
	let inCode = false;
	const closeList = () => {
		if (inList) {
			html += "</ul>";
			inList = false;
		}
	};
	for (const line of escaped.split("\n")) {
		if (line.trim().startsWith("```")) {
			closeList();
			html += inCode ? "</pre>" : "<pre>";
			inCode = !inCode;
			continue;
		}
		if (inCode) {
			html += line + "\n";
			continue;
		}
		const header = line.match(/^(#{1,3})\s+(.*)$/);
		if (header) {
			closeList();
			const level = header[1].length + 2;
			html += `<h${level}>${inline(header[2])}</h${level}>`;
			continue;
		}
		if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
			if (!inList) {
				html += "<ul>";
				inList = true;
			}
			html += `<li>${inline(line.replace(/^\s*([-*]|\d+\.)\s+/, ""))}</li>`;
			continue;
		}
		closeList();
		if (line.trim()) html += inline(line) + "<br>";
	}
	closeList();
	if (inCode) html += "</pre>";
	return html;
}

async function loadPatchNotes() {
	if (window.patchNotesLoaded) return;
	window.patchNotesLoaded = true;
	const el = document.getElementById("patchNotes");
	try {
		const resp = await fetch("https://api.github.com/repos/Victiniiiii/TaratorMusic/releases?per_page=5", {
			headers: { Accept: "application/vnd.github+json", "User-Agent": "TaratorMusic" },
		});
		if (!resp.ok) throw new Error("HTTP " + resp.status);
		const releases = await resp.json();
		if (!Array.isArray(releases) || releases.length == 0) throw new Error("No releases found");
		el.innerHTML = "";
		for (const rel of releases) {
			const wrap = document.createElement("div");
			wrap.className = "patch-release";
			const version = document.createElement("div");
			version.className = "patch-version";
			version.textContent = rel.name || rel.tag_name || "Untitled";
			const body = document.createElement("div");
			body.innerHTML = rel.body ? renderPatchMarkdown(rel.body) : "No patch notes.";
			wrap.appendChild(version);
			wrap.appendChild(body);
			el.appendChild(wrap);
		}
	} catch (e) {
		window.patchNotesLoaded = false;
		el.innerText = "Could not load patch notes.";
		logChange("warn", "Patch notes fetch failed: " + e.message);
	}
}

function bindUiEvents() {
	window.patchNotesLoaded = false;

	document.addEventListener("click", event => {
		const menu = document.getElementById("songContextMenu");
		if (!menu.contains(event.target)) menu.style.display = "none";
	});

	document.getElementById("picker").addEventListener("input", color => changeBackground(color.target.value));
	document.getElementById("removeSongButton").addEventListener("click", e => removeSong(e.currentTarget.dataset.songId));
	document.getElementById("stabiliseSongButton").addEventListener("click", e => stabiliseThisSong(e.currentTarget.dataset.songId));
	document.getElementById("downloadThisSong").addEventListener("click", e => loadNewPage("downloadStreamedSong", e.currentTarget.dataset.songId));
	document.getElementById("recommendThisSong").addEventListener("click", async e => {
		const songId = e.currentTarget.dataset.songId;
		if (!songId) return;
		e.currentTarget.disabled = true;
		await closeCustomiseModal();
		await getRecommendationsForSong(songId);
	});
	document.getElementById("notInterestedToggle").addEventListener("click", e => {
		const songId = e.currentTarget.dataset.songId;
		if (notInterestedSongs.some(song => song.song_id === songId)) {
			notInterestedSongs = notInterestedSongs.filter(song => song.song_id != songId);
		} else {
			const songName = document.getElementById("customiseSongName").value;
			notInterestedSongs.push({ song_id: songId, song_name: songName });
			callSqlite({
				db: "musics",
				query: "INSERT INTO not_interested (song_id, song_name) VALUES (?, ?)",
				args: [songId, songName],
				fetch: false,
			});
		}
		updateNotInterestedButton();
	});

	document.querySelectorAll("[data-tooltip]").forEach(el => {
		let tooltipTimeoutId;

		el.addEventListener("mouseenter", e => {
			trackPointerPosition(e);
			tooltipTimeoutId = setTimeout(() => showTooltip(el), 1000);
		});

		el.addEventListener("mousemove", () => positionTooltip());

		el.addEventListener("mouseleave", () => {
			clearTimeout(tooltipTimeoutId);
			hideTooltip();
		});
	});

	const myMusicContent = document.getElementById("my-music-content");
	let songNameTooltipTimeoutId = null;

	myMusicContent.addEventListener("mouseover", event => {
		const nameElement = event.target.closest(".song-name");
		if (!nameElement) return;
		clearTimeout(songNameTooltipTimeoutId);
		if (nameElement.scrollWidth <= nameElement.clientWidth) return;
		trackPointerPosition(event);
		songNameTooltipTimeoutId = setTimeout(() => showTooltip(nameElement, nameElement.innerText), 1000);
	});

	myMusicContent.addEventListener("mousemove", event => {
		if (!event.target.closest(".song-name")) return;
		trackPointerPosition(event);
		positionTooltip();
	});

	myMusicContent.addEventListener("mouseout", event => {
		if (!event.target.closest(".song-name")) return;
		clearTimeout(songNameTooltipTimeoutId);
		hideTooltip();
	});

	searchModalInput.addEventListener("input", () => {
		const mode = document.getElementById("searchModal").dataset.mode;
		const foundDiv = document.getElementById("searchModalFound");
		searchResultIndex = 0;
		if (mode == "playlist") searchPlaylist();
		else if (mode == "shuffle") {
			const query = searchModalInput.value.trim().toLowerCase();
			if (!query) {
				foundDiv.innerText = "Found: Nothing";
				searchModalInput.classList.remove("red-placeholder");
				searchModalInput.placeholder = "Type a search query, and press Enter";
				clearSearchResults();
				return;
			}
			searchShuffle();
		} else searchSong();
	});

	searchModalInput.addEventListener("keydown", event => {
		if (event.key != "ArrowUp" && event.key != "ArrowDown") return;
		if (!searchResults.length) return;
		event.preventDefault();
		if (event.key == "ArrowUp") {
			if (searchResultIndex > 0) searchResultIndex--;
		} else if (searchResultIndex < searchResults.length - 1) searchResultIndex++;
		updateSearchSelection();
	});

	const lyricsArea = document.getElementById("lyricsArea");
	const lyricsTranslationArea = document.getElementById("lyricsTranslationArea");
	const lyricsTimestampCol = document.getElementById("lyricsTimestampCol");
	let syncingScroll = false;

	lyricsArea.addEventListener("scroll", () => {
		if (syncingScroll) return;
		syncingScroll = true;
		const ratio = lyricsArea.scrollTop / (lyricsArea.scrollHeight - lyricsArea.clientHeight);
		lyricsTranslationArea.scrollTop = ratio * (lyricsTranslationArea.scrollHeight - lyricsTranslationArea.clientHeight);
		lyricsTimestampCol.scrollTop = lyricsArea.scrollTop;
		syncingScroll = false;
	});

	lyricsTranslationArea.addEventListener("scroll", () => {
		if (syncingScroll) return;
		syncingScroll = true;
		const ratio = lyricsTranslationArea.scrollTop / (lyricsTranslationArea.scrollHeight - lyricsTranslationArea.clientHeight);
		lyricsArea.scrollTop = ratio * (lyricsArea.scrollHeight - lyricsArea.clientHeight);
		lyricsTimestampCol.scrollTop = lyricsArea.scrollTop;
		syncingScroll = false;
	});

	lyricsTimestampCol.addEventListener("scroll", () => {
		if (syncingScroll) return;
		syncingScroll = true;
		lyricsArea.scrollTop = lyricsTimestampCol.scrollTop;
		const ratio = lyricsArea.scrollTop / (lyricsArea.scrollHeight - lyricsArea.clientHeight);
		lyricsTranslationArea.scrollTop = ratio * (lyricsTranslationArea.scrollHeight - lyricsTranslationArea.clientHeight);
		syncingScroll = false;
	});

	lyricsArea.addEventListener("input", syncLyricsTimestampColRowCount);

	document.getElementById("debugButton").addEventListener("click", () => ipcRenderer.send("debug-mode"));

	document.getElementById("version").addEventListener("click", () => {
		document.getElementById("updateModal").style.display = "block";
		loadPatchNotes();
	});

	ipcRenderer.on("pip-volume", (_, data) => {
		const value = Math.max(0, Math.min(100, Number(data && data.volume)));
		if (!Number.isFinite(value)) return;
		volumeControl.value = value;
		applyVolume();
	});

	ipcRenderer.on("close-pip", async () => {
		pictureInPicture = 0;
		await callSqlite({ db: "settings", query: "UPDATE settings SET pictureInPicture = ?", args: [pictureInPicture] });
		document.getElementById("pictureInPictureToggle").checked = false;
	});

	ipcRenderer.on("player-previous", () => playPreviousSong());
	ipcRenderer.on("player-playpause", () => playPause());
	ipcRenderer.on("player-next", () => playNextSong());
	ipcRenderer.on("pip-translation", (_, data) => {
		if (!data?.songId) return;
		setPipTranslation(data.songId, data.language || "");
		refreshMiniPlayerLyrics();
	});
	ipcRenderer.on("pip-lyrics-toggle", (_, data) => {
		pipShowLyrics = data?.disabled ? 0 : 1;
		callSqlite({ db: "settings", query: "UPDATE settings SET pipShowLyrics = ?", args: [pipShowLyrics], fetch: false });
		const toggle = document.getElementById("pipLyricsToggle");
		if (toggle) toggle.checked = pipShowLyrics == 1;
		ipcRenderer.send("pip-settings-update", { pipShowThumbnail, pipShowLyrics });
		refreshMiniPlayerLyrics();
	});
	ipcRenderer.on("pip-translate-current-only", (_, data) => {
		pipTranslateCurrentOnly = !!data?.enabled;
		callSqlite({ db: "settings", query: "UPDATE settings SET pipTranslateCurrentOnly = ?", args: [pipTranslateCurrentOnly ? 1 : 0], fetch: false });
		refreshMiniPlayerLyrics();
	});
	ipcRenderer.on("pip-seek", (_, data) => {
		if (data?.seeking !== undefined) isUserSeeking = !!data.seeking;

		const seekPercent = Number(data?.percent);
		if (!Number.isFinite(seekPercent) || songDuration <= 0) return;

		const seekTime = (songDuration * seekPercent) / 100;
		videoProgress.value = String(seekPercent);
		videoLength.textContent = `${formatTime(seekTime)} / ${formatTime(songDuration)}`;
		if (audioPlayer) audioPlayer.stdin.write(`seek ${seekTime}\n`);
		lastAuthoritativePosition = seekTime;
		lastSyncTimestamp = performance.now();
		updateDiscordPresenceDebounced();
	});
	ipcRenderer.on("pip-action", (_, action) => {
		if (action == "previous") playPreviousSong();
		else if (action == "playPause") playPause();
		else if (action == "next") playNextSong();
		else if (action == "rewind") skipBackward();
		else if (action == "skip") skipForward();
		else if (action == "autoplay") toggleAutoplay();
		else if (action == "shuffle") toggleShuffle();
		else if (action == "mute") mute();
		else if (action == "speed") document.getElementById("speedModal").style.display == "block" ? closeModal() : speed();
		else if (action == "loop") toggleLoop();
		else if (action == "randomSong") randomSongFunctionMainMenu();
		else if (action == "randomPlaylist") randomPlaylistFunctionMainMenu();
		else if (action == "lastPlaylist") playLastPlaylist();
		else if (action == "pip") {
			pictureInPicture = 0;
			callSqlite({ db: "settings", query: "UPDATE settings SET pictureInPicture = ?", args: [pictureInPicture] });
			ipcRenderer.send("miniplayer-close");
		}
	});

	document.getElementById("installBtn").addEventListener("click", () => {
		if (platform == "win32" || platform == "darwin") {
			window.open("https://github.com/Victiniiiii/TaratorMusic/releases/latest", "_blank");
			return;
		}

		document.getElementById("progressContainer").style.display = "block";
		document.getElementById("installBtn").disabled = true;
		ipcRenderer.send("download-update");
	});

	volumeControl.addEventListener("input", applyVolume);

	videoProgress.addEventListener("mousedown", () => {
		isUserSeeking = true;
	});

	videoProgress.addEventListener("mouseup", () => {
		isUserSeeking = false;
		const seekPercent = parseFloat(videoProgress.value);
		if (!Number.isNaN(seekPercent) && songDuration > 0) {
			lastAuthoritativePosition = (songDuration * seekPercent) / 100;
			lastSyncTimestamp = performance.now();
			updateDiscordPresenceDebounced();
		}
	});

	videoProgress.addEventListener("input", () => {
		if (!isUserSeeking) return;
		const seekPercent = parseFloat(videoProgress.value);
		if (!Number.isNaN(seekPercent) && audioPlayer && songDuration > 0) {
			const seekTime = (songDuration * seekPercent) / 100;
			lastAuthoritativePosition = seekTime;
			lastSyncTimestamp = performance.now();
			audioPlayer.stdin.write(`seek ${seekTime}\n`);
		}
	});

	window.addEventListener("resize", () => {
		if (document.getElementById("music-list-container")) {
			if (previousItemsPerRow != Math.floor((content.offsetWidth - 53) / 205)) {
				renderMusics();
			}
			previousItemsPerRow = Math.floor((content.offsetWidth - 53) / 205);
		}

		document.querySelectorAll(".hourChart").forEach(chart => {
			chart.width = window.innerWidth * 0.7;
			chart.height = window.innerWidth * 0.0525;
		});
	});

	previousItemsPerRow = Math.floor((content.offsetWidth - 53) / 205);

	const settingsMenu = document.getElementById("settingsMenu");
	const songSettingsButton = document.getElementById("songSettingsButton");
	const showSettingsMenu = () => {
		settingsMenu.style.display = "block";
	};
	const hideSettingsMenu = () => {
		setTimeout(() => {
			if (!settingsMenu.matches(":hover") && !songSettingsButton.matches(":hover")) settingsMenu.style.display = "none";
		}, 50);
	};
	for (const el of [songSettingsButton, settingsMenu]) {
		el.addEventListener("mouseenter", showSettingsMenu);
		el.addEventListener("mouseleave", hideSettingsMenu);
	}
}

async function startApp() {
	const failWith = prefix => e => {
		throw new Error(`${prefix}: ${e.message ?? String(e)}`);
	};

	await pathsReady.catch(failWith("Failed to initialize application paths"));

	document.querySelector("#mainmenulogo").style.backgroundImage = `url("file://${path.join(appThumbnailFolder, "tarator1024_icon.png").replace(/\\/g, "/")}")`;
	updateQueueDisplay();

	const settingsRow = await initialiseDatabases().catch(failWith("Database initialization failed"));
	startAudioPlayer();
	applySettingsToUi(settingsRow);
	initializeOfflineSync(settingsRow).catch(error => logChange("error", error.message));
	await loadCaches().catch(failWith("Database initialization failed"));

	bindUiEvents();
	document.getElementById("main-menu").click();
	setupLazyBackgrounds();
	await playOnLaunch();
}

async function runBackgroundStartup() {
	const tasks = [
		[
			"lyrics cache",
			async () => {
				const rows = await callSqlite({ db: "musics", query: "SELECT song_id, lyrics, language, synced_lyrics FROM lyrics", fetch: true });
				for (const row of rows) {
					const existing = songLyricsCache.get(row.song_id) || [];
					existing.push({ lyrics: row.lyrics, language: row.language ?? null, synced_lyrics: row.synced_lyrics || "" });
					songLyricsCache.set(row.song_id, existing);
				}
			},
		],
		[
			"app version",
			async () => {
				current_version = await ipcRenderer.invoke("get-app-version");
				document.getElementById("version").textContent = `Version: ${current_version}`;
				await callSqlite({ db: "settings", query: "UPDATE settings SET current_version = ?", args: [current_version], fetch: false });
			},
		],
		[
			"integrations",
			async () => {
				if (discordRPCstatus) sendCommandToDaemon("create");
				else updateDiscordStatus("disabled");
				if (platform == "linux") await loadJSFile("mpris");
			},
		],
		["library check", startupCheck],
		[
			"stabilise count",
			() => {
				if (typeof refreshStabiliseCount == "function") refreshStabiliseCount();
			},
		],
		["component check", runBinaryCheck],
		["release sizes", fetchLinetimeReleaseSizes],
	];

	for (const [name, task] of tasks) {
		try {
			await task();
		} catch (e) {
			logChange("error", `Startup task "${name}" failed: ${e.message ?? String(e)}`);
		}
	}
}

document.addEventListener("DOMContentLoaded", async () => {
	try {
		await startApp();
	} catch (e) {
		console.error(e);
		alertModal(e.message ?? String(e));
		ipcRenderer.send("renderer-domready");
		return;
	}
	ipcRenderer.send("renderer-domready");
	runBackgroundStartup();
});
