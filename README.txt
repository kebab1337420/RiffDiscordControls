Riff Discord Controls

A playback panel for Riff inside Discord, using a Vencord plugin. Control playback, volume, shuffle and loop directly from the Discord UI.

FEATURES
- Compact panel above the account panel (like SpotifyControls): cover, title, artist, album, elapsed/total time, progress bar.
- Play/pause, previous, next, volume, shuffle.
- Loop: toggles Riff repeat. The button is highlighted when loop is active and stays in sync.
- Active Shuffle/Loop buttons use a violet (#8A2BE2 by default). In Vencord settings, open RiffControls and change "Shuffle active color" or "Loop active color" (hex, for example #8A2BE2).
- 250 ms polling on both sides, with stale state invalidation after 5 s; the panel returns automatically when communication resumes.
- The panel stays visible while playback is paused (the old 5-minute auto-hide was removed).
- Auto-updater: checks GitHub releases on startup and every 6 hours. If a newer version exists, a download icon appears; clicking it silently installs the new installer and asks you to restart Discord and Riff.
- The bridge listens on 127.0.0.1 only and requires a shared token; do not expose it on the network.

INSTALLATION
1. Download the latest RiffDiscordControls-Setup-x.y.z.exe from Releases.
2. Run it. The installer detects the Riff data directory (from %LOCALAPPDATA%\Riff\config.json), installs the Riff plugin, enables it in plugins.json, copies the Vencord plugin to %APPDATA%\Vencord\src\userplugins\riffControls and rebuilds Vencord.
3. Restart Riff, then Discord.

Requirements: Riff and a source Vencord installation (%APPDATA%\Vencord). The installer needs Node.js/pnpm and Vencord dependencies for its integrated build; if Vencord is not installed, the Discord panel will not be installed.

USAGE
- Loop: click the loop icon in the panel. It sits at the far right, next to Skip. Riff switches to repeat and the icon stays highlighted.
- Update: click the download icon when shown. The downloaded installer runs silently and replaces the plugins; restart Discord and Riff.

TROUBLESHOOTING
- Panel missing: check that the Riff plugin is enabled (plugins.json in the Riff data directory) and the Vencord plugin is enabled in Vencord, that Riff is running, and that port 52731 is not occupied. The panel returns automatically when communication resumes.
- Update not detected: check connectivity and that releases exist. The GitHub API is limited to 60 requests per hour per IP without a token.
- The panel stays visible while playback is paused.
- The bridge listens on 127.0.0.1 only and uses a shared token. Do not expose it on the network.

BUILD
- src/riffControls/: Vencord plugin (React + native main process, including the updater).
- src/riff-discord-controls.js: Riff plugin (HTTP polling against the Vencord bridge).
- scripts/build-vencord.ps1: builds Vencord with the plugin.
- build.ps1: builds the NSIS installer (dist/RiffDiscordControls-Setup-x.y.z.exe).
- Bump the version on each release: installer.nsi (APP_VERSION), build.ps1 (exe name), src/riffControls/index.tsx (VERSION), src/riff-discord-controls.js (@version).

Build:

    pwsh ./build.ps1

Requires NSIS (makensis.exe) and a source Vencord installation with its dependencies.

LICENSE
GPL-3.0-or-later. See LICENSE.

Author: kebab1337420