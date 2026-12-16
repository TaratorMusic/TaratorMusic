async function saveKeybinds() {
	const buttons = Array.from(document.querySelectorAll(".settingsKeybinds button")).map(b => b.innerText.trim());
	const test = findDuplicates(buttons);

	if (test.length > 0) {
		await alertModal(`This key is a duplicate: ${test[0]}`);
		return;
	}

	callSqlite({ db: "settings", query: "UPDATE settings SET key_Rewind = ?", args: [document.getElementById("settingsRewind").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_Previous = ?", args: [document.getElementById("settingsPrevious").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_PlayPause = ?", args: [document.getElementById("settingsPlayPause").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_Next = ?", args: [document.getElementById("settingsNext").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_Skip = ?", args: [document.getElementById("settingsSkip").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_Autoplay = ?", args: [document.getElementById("settingsAutoplay").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_Shuffle = ?", args: [document.getElementById("settingsShuffle").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_Mute = ?", args: [document.getElementById("settingsMute").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_Speed = ?", args: [document.getElementById("settingsSpeed").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_Loop = ?", args: [document.getElementById("settingsLoop").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_searchSong = ?", args: [document.getElementById("settingsSearchSong").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_RandomSong = ?", args: [document.getElementById("settingsRandomSong").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_RandomPlaylist = ?", args: [document.getElementById("settingsRandomPlaylist").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_LastPlaylist = ?", args: [document.getElementById("settingsLastPlaylist").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_searchPlaylist = ?", args: [document.getElementById("settingsSearchPlaylist").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_searchShuffle = ?", args: [document.getElementById("settingsSearchShuffle").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_lyrics = ?", args: [document.getElementById("settingsOpenLyrics").innerHTML] });
	callSqlite({ db: "settings", query: "UPDATE settings SET key_PiP = ?", args: [document.getElementById("settingsPiP").innerHTML] });

	key_Rewind = document.getElementById("settingsRewind").innerHTML;
	key_Previous = document.getElementById("settingsPrevious").innerHTML;
	key_PlayPause = document.getElementById("settingsPlayPause").innerHTML;
	key_Next = document.getElementById("settingsNext").innerHTML;
	key_Skip = document.getElementById("settingsSkip").innerHTML;
	key_Autoplay = document.getElementById("settingsAutoplay").innerHTML;
	key_Shuffle = document.getElementById("settingsShuffle").innerHTML;
	key_Mute = document.getElementById("settingsMute").innerHTML;
	key_Speed = document.getElementById("settingsSpeed").innerHTML;
	key_Loop = document.getElementById("settingsLoop").innerHTML;
	key_searchSong = document.getElementById("settingsSearchSong").innerHTML;
	key_RandomSong = document.getElementById("settingsRandomSong").innerHTML;
	key_RandomPlaylist = document.getElementById("settingsRandomPlaylist").innerHTML;
	key_LastPlaylist = document.getElementById("settingsLastPlaylist").innerHTML;
	key_searchPlaylist = document.getElementById("settingsSearchPlaylist").innerHTML;
	key_searchShuffle = document.getElementById("settingsSearchShuffle").innerHTML;
	key_lyrics = document.getElementById("settingsOpenLyrics").innerHTML;
	key_PiP = document.getElementById("settingsPiP").innerHTML;
	sendKeybindsToPiP();
}

document.querySelectorAll(".settingsKeybinds button").forEach(button => {
	button.addEventListener("click", function () {
		const currentButton = this;
		currentButton.innerText = "Press a key...";
		disableKeyPresses = 1;

		function handleKeyPress(event) {
			currentButton.innerText = event.key;
			document.removeEventListener("keydown", handleKeyPress);
			disableKeyPresses = 0;
		}

		document.addEventListener("keydown", handleKeyPress);
	});
});

function changeBackground(color) {
	callSqlite({ db: "settings", query: "UPDATE settings SET background = ?", args: [color] });
	document.body.style.background = "";
	document.body.className = "";
	document.body.style.color = "white !important";

	if (color.includes("#")) {
		document.body.style.background = color;
	} else {
		document.body.classList.add(`bg-gradient-${color}`);
	}
}

async function redownloadAllSongs() {
	if (!(await requireYtdlp())) return;
	const rows = [...songNameCache.entries()].map(([song_id, song]) => ({
		song_id,
		song_name: song.song_name,
		song_url: song.song_url,
		song_extension: song.song_extension,
		thumbnail_extension: song.thumbnail_extension,
	}));

	const existingFiles = fs.readdirSync(musicFolder);
	const existingIds = new Set(existingFiles.map(file => path.parse(file).name));
	const filteredRows = rows.filter(row => !existingIds.has(row.song_id));

	if (filteredRows.length == 0) {
		await alertModal("No songs to redownload.");
		return;
	}

	await loadNewPage("download");
	await loadNewPage("downloadModal");
	await checkNameThumbnail(true);
	downloadingStyle = "redownload";
	const songs = [];

	let checkAllSongs = await threeWayModal("How would you like to handle songs with missing URLs?", "Search All", "Ask for Each", "Skip All", "SearchAll", "AskEach", "SkipAll");

	for (let i = 0; i < filteredRows.length; i++) {
		const row = filteredRows[i];
		let confirmed = false;
		let info;
		try {
			info = await getVideoInfo(videoUrl);
			document.getElementById("downloadModalText").innerText = `Thumbnail found for ${row.song_name}. Progress: ${i + 1} of ${filteredRows.length}.`;
		} catch {
			if (checkAllSongs == "SkipAll") continue;
			if (checkAllSongs == "AskEach") {
				confirmed = await confirmModal(`No URL for "${row.song_name}". Search YouTube?`, "Yes", "No");
				if (!confirmed) continue;
			}
			if (checkAllSongs == "SearchAll" || (checkAllSongs == "AskEach" && confirmed)) {
				try {
					const newUrl = await searchInYoutube(row.song_name);
					info = await getVideoInfo(videoUrl);
				} catch {
					continue;
				}
			}
		}

		const thumbnails = info.thumbnails || [];
		const bestThumbnail = thumbnails.reduce((max, thumb) => {
			const size = (thumb.width || 0) * (thumb.height || 0);
			const maxSize = (max.width || 0) * (max.height || 0);
			return size > maxSize ? thumb : max;
		}, thumbnails[0] || {});

		songs.push({
			url: row.song_url,
			id: row.song_id,
			title: row.song_name,
			thumbnail: bestThumbnail.url || "",
		});

		if (i + 1 != filteredRows.length) await sleep(500);
	}

	await renderPlaylistUI("TaratorMusic Old Songs", path.join(appThumbnailFolder, "tarator_icon.png"), songs);
}

async function saveRecommendationWeights() {
	let total = 0;

	for (let i = 1; i <= 6; i++) {
		const theValue = Number(document.getElementById(`weight${i}`).value);
		if (!Number.isFinite(theValue)) return await alertModal("One of the weights is not a number.");
		if (theValue > 100) return await alertModal("A weight can not be over 100.");
		if (theValue < 0) return await alertModal("A weight can not be negative.");
		total += theValue;
	}

	if (total != 100) return await alertModal("The total of all weights must equal to 100.");

	popularityFactor = document.getElementById("weight1").value;
	artistStrengthFactor = document.getElementById("weight2").value;
	similarArtistsFactor = document.getElementById("weight3").value;
	userPreferenceFactor = document.getElementById("weight4").value;
	artistListenTimeFactor = document.getElementById("weight5").value;
	randomFactor = document.getElementById("weight6").value;

	callSqlite({ db: "settings", query: "UPDATE settings SET popularityFactor = ?", args: [popularityFactor] });
	callSqlite({ db: "settings", query: "UPDATE settings SET artistStrengthFactor = ?", args: [artistStrengthFactor] });
	callSqlite({ db: "settings", query: "UPDATE settings SET similarArtistsFactor = ?", args: [similarArtistsFactor] });
	callSqlite({ db: "settings", query: "UPDATE settings SET userPreferenceFactor = ?", args: [userPreferenceFactor] });
	callSqlite({ db: "settings", query: "UPDATE settings SET artistListenTimeFactor = ?", args: [artistListenTimeFactor] });
	callSqlite({ db: "settings", query: "UPDATE settings SET randomFactor = ?", args: [randomFactor] });

	alertModal("Success!");
}

async function resetRecommendationWeights() {
	if (await confirmModal("Are you sure you would like to reset your recommendation weights?", "Yes", "No")) {
		popularityFactor = 15;
		artistStrengthFactor = 8;
		similarArtistsFactor = 20;
		userPreferenceFactor = 17;
		artistListenTimeFactor = 25;
		randomFactor = 15;

		document.getElementById("weight1").value = 15;
		document.getElementById("weight2").value = 8;
		document.getElementById("weight3").value = 20;
		document.getElementById("weight4").value = 17;
		document.getElementById("weight5").value = 25;
		document.getElementById("weight6").value = 15;

		callSqlite({ db: "settings", query: "UPDATE settings SET popularityFactor = ?", args: [popularityFactor] });
		callSqlite({ db: "settings", query: "UPDATE settings SET artistStrengthFactor = ?", args: [artistStrengthFactor] });
		callSqlite({ db: "settings", query: "UPDATE settings SET similarArtistsFactor = ?", args: [similarArtistsFactor] });
		callSqlite({ db: "settings", query: "UPDATE settings SET userPreferenceFactor = ?", args: [userPreferenceFactor] });
		callSqlite({ db: "settings", query: "UPDATE settings SET artistListenTimeFactor = ?", args: [artistListenTimeFactor] });
		callSqlite({ db: "settings", query: "UPDATE settings SET randomFactor = ?", args: [randomFactor] });

		await alertModal("Success!");
	}
}

async function stabiliseVolumeToggleTogglerFunction() {
	stabiliseVolumeToggle = stabiliseVolumeToggle == 1 ? 0 : 1;
	await callSqlite({ db: "settings", query: "UPDATE settings SET stabiliseVolumeToggle = ?", args: [stabiliseVolumeToggle] });
}

function autoPlayonlaunchTogglerFunction() {
	autoPlayonlaunch = document.getElementById("autoPlayonlaunch").checked;
	localStorage.setItem("autoPlayonlaunch", autoPlayonlaunch ? "1" : "0");
}

async function recommendationsToggleTogglerFunction() {
	recommendationsAfterDownload = recommendationsAfterDownload == 1 ? 0 : 1;
	await callSqlite({ db: "settings", query: "UPDATE settings SET recommendationsAfterDownload = ?", args: [recommendationsAfterDownload] });
}

async function pictureInPictureTogglerFunction() {
	try {
		pictureInPicture = pictureInPicture == 1 ? 0 : 1;
		await callSqlite({ db: "settings", query: "UPDATE settings SET pictureInPicture = ?", args: [pictureInPicture] });
		lastPipLyricsSongId = "";
		pictureInPicture == 1 ? ipcRenderer.send("open-miniplayer", { assetsFolder: appThumbnailFolder, pipShowThumbnail, pipShowLyrics }) : ipcRenderer.send("miniplayer-close");
		if (pictureInPicture == 1) sendKeybindsToPiP();
	} catch (err) {
		console.error("Error toggling PiP:", err);
	}
}

async function pipThumbnailTogglerFunction() {
	try {
		pipShowThumbnail = pipShowThumbnail == 1 ? 0 : 1;
		await callSqlite({ db: "settings", query: "UPDATE settings SET pipShowThumbnail = ?", args: [pipShowThumbnail] });
		ipcRenderer.send("pip-settings-update", { pipShowThumbnail, pipShowLyrics });
	} catch (err) {
		console.error("Error toggling PiP thumbnail:", err);
	}
}

async function pipLyricsTogglerFunction() {
	try {
		pipShowLyrics = pipShowLyrics == 1 ? 0 : 1;
		await callSqlite({ db: "settings", query: "UPDATE settings SET pipShowLyrics = ?", args: [pipShowLyrics] });
		ipcRenderer.send("pip-settings-update", { pipShowThumbnail, pipShowLyrics });
		if (playingSongsID) {
			const cachedRows = songLyricsCache.get(playingSongsID) || [];
			const originalRow = cachedRows.find(r => !r.language);
			updateMiniPlayer(buildMiniPlayerLyrics(playingSongsID, originalRow?.lyrics || "", parseLrc(originalRow?.synced_lyrics || "")));
		}
	} catch (err) {
		console.error("Error toggling PiP lyrics:", err);
	}
}

function changeLogLevel(level) {
	localStorage.setItem("logLevel", level);
	window.location.reload();
}

function getSettingsItems(panel) {
	const items = [];
	for (const child of panel.children) {
		if (child.tagName == "H1" || child.tagName == "H2") continue;
		if (child.classList.contains("keybinds-grid")) {
			items.push(...child.children);
			continue;
		}
		items.push(child);
	}
	return items;
}

function applySettingsSearch() {
	const input = document.getElementById("settingsSearchInput");
	const status = document.getElementById("settingsSearchStatus");
	if (!input || !status) return;

	const query = input.value.trim().toLowerCase();
	let total = 0;

	document.querySelectorAll(".settings-tab-btn").forEach(button => {
		const panel = document.getElementById("settings-tab-" + button.dataset.settingsTab);
		if (!panel) return;

		let panelMatches = 0;
		for (const item of getSettingsItems(panel)) {
			const text = (item.innerText || "").toLowerCase();
			const matched = !query || text.includes(query);
			item.classList.toggle("hidden", !matched);
			if (matched && query) panelMatches++;
		}

		total += panelMatches;
		button.classList.toggle("has-matches", !!query && panelMatches > 0);
		button.title = query && panelMatches > 0 ? `${panelMatches} match${panelMatches == 1 ? "" : "es"}` : "";
	});

	status.innerText = query ? (total > 0 ? `${total} match${total == 1 ? "" : "es"}` : "No matches") : "";
	status.classList.toggle("hidden", !query);
}

function getNotInterestedSongName(row) {
	if (row.song_name) return row.song_name;
	const cached = songNameCache.get(row.song_id) || streamedSongsCache.get(row.song_id);
	return cached?.song_name || row.song_id;
}

function renderNotInterestedSettings() {
	const list = document.getElementById("notInterestedSettingsList");
	if (!list) return;
	list.innerHTML = "";

	const rowsById = new Map();
	for (const row of notInterestedSongs || []) {
		if (!row?.song_id || rowsById.has(row.song_id)) continue;
		rowsById.set(row.song_id, row);
	}

	const rows = [...rowsById.values()].sort((a, b) => getNotInterestedSongName(a).localeCompare(getNotInterestedSongName(b)));

	if (rows.length == 0) {
		const emptyCard = document.createElement("div");
		emptyCard.className = "setting-card";
		emptyCard.innerText = "No songs marked as not interested.";
		list.appendChild(emptyCard);
	} else {
		for (const row of rows) {
			const card = document.createElement("div");
			card.className = "setting-card";
			const flexRow = document.createElement("div");
			flexRow.className = "settingsflexrow";

			const title = document.createElement("h2");
			title.innerText = getNotInterestedSongName(row);

			const label = document.createElement("label");
			label.className = "switch";
			const checkbox = document.createElement("input");
			checkbox.type = "checkbox";
			checkbox.checked = true;
			checkbox.addEventListener("change", () => toggleNotInterestedSetting(row.song_id, checkbox.checked));
			const slider = document.createElement("span");
			slider.className = "slider round";
			label.appendChild(checkbox);
			label.appendChild(slider);

			flexRow.appendChild(title);
			flexRow.appendChild(label);
			card.appendChild(flexRow);
			list.appendChild(card);
		}
	}

	const searchInput = document.getElementById("settingsSearchInput");
	if (searchInput?.value.trim()) applySettingsSearch();
}

async function toggleNotInterestedSetting(songId, isNotInterested) {
	if (!notInterestedSongs) notInterestedSongs = [];

	if (isNotInterested) {
		if (!notInterestedSongs.some(song => song.song_id == songId)) {
			const cached = songNameCache.get(songId) || streamedSongsCache.get(songId);
			const songName = cached?.song_name || songId;
			notInterestedSongs.push({ song_id: songId, song_name: songName });
			await callSqlite({
				db: "musics",
				query: "INSERT INTO not_interested (song_id, song_name) VALUES (?, ?)",
				args: [songId, songName],
				fetch: false,
			});
		}
	} else {
		notInterestedSongs = notInterestedSongs.filter(song => song.song_id != songId);
		await callSqlite({
			db: "musics",
			query: "DELETE FROM not_interested WHERE song_id = ?",
			args: [songId],
			fetch: false,
		});
	}

	renderNotInterestedSettings();
}

function switchSettingsTab(name) {
	document.querySelectorAll(".settings-tab-btn").forEach(btn => {
		if (btn.dataset.settingsTab == name) btn.classList.add("active");
		else btn.classList.remove("active");
	});
	document.querySelectorAll(".settings-tab-panel").forEach(panel => {
		if (panel.id == "settings-tab-" + name) panel.classList.remove("hidden");
		else panel.classList.add("hidden");
	});
	document.getElementById("settings-content").scrollTop = 0;
	document.getElementById("settings-content").classList.toggle("packages-active", name == "packages");
	if (name == "notinterested") renderNotInterestedSettings();
}

function switchPackageTab(name) {
	document.querySelectorAll(".packages-side-btn").forEach(btn => {
		if (btn.dataset.packageTab == name) btn.classList.add("active");
		else btn.classList.remove("active");
	});
	document.querySelectorAll(".package-panel").forEach(panel => {
		if (panel.id == "settings-pkg-" + name) panel.classList.remove("hidden");
		else panel.classList.add("hidden");
	});
}

switchSettingsTab("keybinds");
switchPackageTab("ytdlp");
document.getElementById("settingsSearchInput").addEventListener("input", applySettingsSearch);
