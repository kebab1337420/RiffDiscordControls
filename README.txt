Riff Discord Controls

A playback panel for Riff inside Discord, using a Vencord plugin. Control playback, volume, shuffle and loop directly from the Discord UI.

FEATURES
- Compact panel above the account panel (like SpotifyControls): cover, title, artist, album, elapsed/total time, progress bar.
- Play/pause, previous, next, volume, shuffle.
- Loop: toggles Riff repeat. The button is highlighted when loop is active and stays in sync. The panel waits for the repeat state to change and shows an error if it does not; the Riff plugin tries the repeat button, then supported APIs, and detects loop via the button, ARIA state, Riff APIs, and storage keys.
- Active Shuffle/Loop buttons use a violet (#8A2BE2 by default). In Vencord settings, open RiffControls and use the color picker (native color wheel plus presets) to choose the Shuffle/Loop active color.
- Queue panel: click the three-bar button at the far left of the player to open the queue. Click a track to play it, drag tracks to reorder them, and close it with the × button. The panel reads the full queue from Riff (not just the current track).
- 250 ms polling on both sides, with stale state invalidation after 10 s; the panel returns automatically when communication resumes.
- The panel stays visible while playback is paused (the old 5-minute auto-hide was removed).
- Auto-updater: checks GitHub releases on startup and every 30 minutes. If a newer version exists, a download icon appears; clicking it verifies the SHA256 checksum from SHA256SUMS.txt, runs the new installer silently, verifies the install result (version, Vencord build, Riff plugin), and restarts Discord automatically. Riff may need a restart to load the updated plugin.
- The bridge listens on 127.0.0.1 only. The shared token is in the public source, so it is not a secret; it blocks casual web requests, not local malware. Do not expose the bridge or port 52731 on the network.

INSTALLATION
1. Download the latest RiffDiscordControls-Setup-x.y.z.exe from Releases.
2. Run it. The installer detects the Riff data directory, installs/enables the Riff plugin, copies the Vencord plugin to %APPDATA%\Vencord\src\userplugins\riffControls, rebuilds Vencord, enables RiffControls in Vencord settings, and writes an install result to %LOCALAPPDATA%\RiffDiscordControls\install-result.json.
3. Restart Riff, then Discord.

Requirements: Riff and a source Vencord installation (%APPDATA%\Vencord). The installer needs Node.js/pnpm and Vencord dependencies for its integrated build; if Vencord is not installed, the Discord panel will not be installed.

USAGE
- Queue: click the three-bar button at the far left of the player panel to open the queue. Click a track to play it, drag a track onto another to reorder the queue, and press × to close. If the panel shows "No queue data", Riff is not exposing its queue yet; update the Riff plugin and restart Riff.
- Loop: click the loop icon in the panel. It sits at the far right, next to Skip. Riff switches to repeat and the icon stays highlighted; if the state does not change within a few seconds, the panel shows an error instead of pretending it worked.
- Update: click the download icon when shown. The downloaded installer runs silently, verifies the install result, and restarts Discord automatically; Riff may need a restart to load the updated plugin.

TROUBLESHOOTING
- Panel missing: the panel now shows a "Waiting for Riff", "No track loaded" or "Lost connection" card with a refresh button instead of disappearing. Check that the Riff plugin is enabled (plugins.json in the Riff data directory) and the Vencord plugin is enabled in Vencord, that Riff is running, and that port 52731 is not occupied. If Riff was just updated, restart Riff so it loads the new plugin. The panel returns automatically when communication resumes.
- Update not detected: check connectivity and that releases exist. The GitHub API is limited to 60 requests per hour per IP without a token.
- The panel stays visible while playback is paused.
- The bridge listens on 127.0.0.1 only and uses a shared token. That token is public in the source and is not a secret; it is a light CSRF guard, not authentication against local malware. Do not expose the bridge or port 52731.
- State and commands: the bridge rejects delayed/duplicate states from the same Riff client (monotonic seq) and lets a new client restart its sequence. Commands carry a consumer ID so two Riff instances cannot steal each other's queue entries.
- The updater downloads/hashes while streaming, caps the download at 200 MB, times out hung installs after 10 minutes, checks the install result timestamp, and deletes the setup from %TEMP%.
- Build: build.ps1 runs the loop and bridge routing tests; build-vencord.ps1 runs tsc --noEmit when TypeScript is available.

SECURITY AND LIMITS
- The updater verifies the installer SHA256 from SHA256SUMS.txt and the post-install result (version, Vencord build, Riff plugin). This detects corruption/truncated downloads and silent partial installs, but it is not Authenticode code signing; a compromised GitHub account could still replace both the installer and checksum.
- The Vencord panel is injected by patching the SpotifyControls/AccountPanel module. If Discord changes that module and the patch no longer matches, the panel may not mount. The installer/updater enable the plugin and write an install result, but they cannot detect a failed runtime patch; keep Vencord/Discord updated and report build errors.
- Uninstall rebuilds Vencord; if that rebuild fails, the old panel may remain until the next successful build. Check the Vencord build log.

BUILD
- src/riffControls/: Vencord plugin (React + native main process, including the updater).
- src/riff-discord-controls.js: Riff plugin (HTTP polling against the Vencord bridge).
- scripts/build-vencord.ps1: builds Vencord with the plugin.
- build.ps1: builds the NSIS installer (dist/RiffDiscordControls-Setup-x.y.z.exe) and refreshes SHA256SUMS.txt.
- Bump version.txt; build.ps1 verifies installer.nsi, index.tsx, the build marker, and the Riff @version, runs the loop and bridge routing tests, then builds the installer. The Vencord build typechecks with tsc --noEmit when available.

Build:

    pwsh ./build.ps1

Requires NSIS (makensis.exe) and a source Vencord installation with its dependencies.

LICENSE
GPL-3.0-or-later. See LICENSE.

Author: kebab1337420