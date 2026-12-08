// preload.js

const { ipcRenderer } = require("electron");

window.desktopSync = {
	set: options => ipcRenderer.invoke("phone-sync-set", options),
	command: command => ipcRenderer.invoke("phone-sync-command", command),
	copy: text => ipcRenderer.invoke("write-clipboard", text),
	recapPickFolder: defaultName => ipcRenderer.invoke("recap-pick-folder", defaultName),
	recapCapture: details => ipcRenderer.invoke("recap-capture", details),
};

ipcRenderer.on("phone-sync-status", (_, status) => {
	window.dispatchEvent(new CustomEvent("phone-sync-status", { detail: status }));
});

window.addEventListener("DOMContentLoaded", () => {
	const replaceText = (selector, text) => {
		const element = document.getElementById(selector);
		if (element) element.innerText = text;
	};
	for (const type of ["chrome", "node", "electron"]) {
		replaceText(`${type}-version`, process.versions[type]);
	}
});

ipcRenderer.on("update-available", (event, releaseNotes) => {
	if (!window.patchNotesLoaded) document.getElementById("patchNotes").innerHTML = releaseNotes;
	document.getElementById("version").classList.add("no-animation");
	document.getElementById("installBtn").disabled = false;
	if (process.platform == "win32" || process.platform == "darwin") {
		document.getElementById("installBtn").innerText = "Go to the latest release page";
	}
});

ipcRenderer.on("download-progress", (event, percent) => {
	const progressBar = document.getElementById("downloadProgress");
	progressBar.style.width = percent + "%";
	progressBar.innerText = Math.floor(percent) + "%";
});

ipcRenderer.on("save-progress", async () => {
	await saveUserProgress();
	ipcRenderer.send("save-complete");
});
