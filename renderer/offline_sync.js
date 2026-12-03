(() => {
	const DEFAULT_PAGE = "https://taratormusic.github.io/";
	let busy = false;
	window.addEventListener("phone-sync-status", event => showStatus(event.detail));

	async function setSharing(enabled, page) {
		let binary;
		if (enabled) {
			await runBinaryCheck();
			binary = getAppFilePart("offline-sync", "binary");
			if (!binary || getAppFile("offline-sync")?.state != "present") throw new Error("Phone sync binary is unavailable. Run npm run gobuild.");
		}
		return await window.desktopSync.set({ enabled, page: page || DEFAULT_PAGE, binary });
	}

	function showStatus(status) {
		document.getElementById("offlineSyncToggle").checked = !!status.enabled;
		document.getElementById("offlineSyncPage").readOnly = !!status.enabled;
		document.getElementById("offlineSyncDetails").hidden = !status.enabled;
		let message = "Sharing is off. Turn it on to pair the phone app at taratormusic.github.io.";
		const link = document.getElementById("offlineSyncLink");
		const code = document.getElementById("offlineSyncCode");
		const codeAvailable = !!status.enabled && !!status.code && !!status.link && new Date(status.expires).getTime() > Date.now();
		link.value = codeAvailable ? status.link : "";
		code.value = codeAvailable ? status.code : "";
		document.getElementById("offlineSyncCopyLink").disabled = !codeAvailable;
		document.getElementById("offlineSyncCopyCode").disabled = !codeAvailable;
		document.getElementById("offlineSyncFingerprint").value = status.enabled ? status.fingerprint || "" : "";
		if (status.enabled) {
			message = `Sharing is on. ${status.paired} paired device${status.paired == 1 ? "" : "s"}. Copy the pairing link to the phone app.`;
			document.getElementById("offlineSyncCodeExpiry").textContent = codeAvailable ? "Valid until " + new Date(status.expires).toLocaleTimeString() + ". Each code can be used once." : "This code was used or expired. Press New pairing code.";
			if (!status.link) message = "Sharing is on, but no home Wi-Fi address was found. Connect to your home network. This page updates automatically.";
		} else {
			document.getElementById("offlineSyncCodeExpiry").textContent = "";
		}
		if (status.error) message = "Sharing needs attention: " + status.error;
		document.getElementById("offlineSyncInfo").textContent = message;
		document.getElementById("offlineSyncInfo").dataset.state = status.error ? "error" : status.enabled ? "ready" : "off";
	}

	window.copyOfflineSyncValue = async (id, button) => {
		const value = document.getElementById(id).value;
		if (!value) return;
		try {
			await window.desktopSync.copy(value);
			const label = button.textContent;
			button.textContent = "Copied";
			setTimeout(() => { button.textContent = label; }, 2000);
		} catch (error) {
			document.getElementById("offlineSyncInfo").textContent = "Could not copy. Select the value and copy it manually.";
			logChange("error", error.message);
		}
	};

	window.initializeOfflineSync = async settings => {
		document.getElementById("offlineSyncPage").value = settings.offlineSyncPage || DEFAULT_PAGE;
		showStatus({ enabled: false });
		if (settings.offlineSyncEnabled == 1) {
			try {
				showStatus(await setSharing(true, settings.offlineSyncPage));
			} catch (error) {
				showStatus({ enabled: false, error: error.message });
				logChange("error", error.message);
			}
		}
	};

	window.toggleOfflineSync = async () => {
		if (busy) return;
		busy = true;
		const toggle = document.getElementById("offlineSyncToggle");
		toggle.disabled = true;
		try {
			const page = document.getElementById("offlineSyncPage").value.trim() || DEFAULT_PAGE;
			document.getElementById("offlineSyncPage").value = page;
			const status = await setSharing(toggle.checked, page);
			await callSqlite({ db: "settings", query: "UPDATE settings SET offlineSyncEnabled = ?, offlineSyncPage = ?", args: [status.enabled ? 1 : 0, page] });
			showStatus(status);
		} catch (error) {
			showStatus({ enabled: false, error: error.message });
			logChange("error", error.message);
		} finally {
			toggle.disabled = false;
			busy = false;
		}
	};

	window.refreshOfflineSync = async command => {
		try {
			if (command == "revoke" && !(await confirmModal("Disconnect every paired phone? Saved music stays on each phone.", "Forget devices", "Cancel"))) return;
			showStatus(await window.desktopSync.command(command));
		} catch (error) {
			document.getElementById("offlineSyncInfo").textContent = error.message;
			logChange("error", error.message);
		}
	};

	setInterval(() => {
		if (!busy && document.getElementById("offlineSyncToggle").checked) window.refreshOfflineSync("status");
	}, 5000);
})();
