# Pani Shell

A streaming-service-style library for the anime, series and movies on your PC, played in [Haruna](https://invent.kde.org/multimedia/haruna).

- Scans your folders, groups episodes into shows, matches them on **MyAnimeList** (anime) or **IMDb** (everything else)
- Posters, synopsis, scores; **Continue watching** row; resume where you left off (Haruna's own saved positions)
- Episode lists with progress bars, watched marks, auto-marked when you finish
- Categories: All / Anime / TV Shows / Movies (keys `1`–`4`), optional custom sub-categories with cover images
- Subtitles: detects embedded tracks and sidecar files, downloads missing ones from OpenSubtitles
- Runs in its own window (Qt WebEngine), or in your browser with `--browser`

## Requirements

Linux with KDE recommended. Python 3.11+ (standard library only), Node.js to build the UI (React + TypeScript, Vite), `haruna`, `ffprobe` (ffmpeg), `qml6` + Qt WebEngine (`qt6-webengine`) for the window, `kdialog` for the folder/image pickers.

## Run

```sh
npm install && npm run build   # once, and after changing src/
./panishell.py            # own window
./panishell.py --browser  # browser tab instead
./panishell.py --selftest # quick checks
```

UI development: run `./panishell.py --browser`, then `npm run dev` and open the Vite URL; it hot-reloads and forwards `/api` to the Python server.

Everything is set from the **⚙ Options** cog in the app: scanned folders, sub-categories and their covers, and subtitles.

Haruna's **Settings → Playback → restore file position** must be on for Resume to jump to your position.

## Files

| What | Where |
|---|---|
| Config (folders, sub-categories, OpenSubtitles key), private to your user | `~/.config/panishell/config.json` |
| Progress, matches, metadata cache | `~/.local/share/panishell/state.json` |
| Sub-category covers | `~/.local/share/panishell/covers/` |

## Subtitles

The **CC** button on an episode (or **Download subtitles** for a whole show) fetches subtitles from OpenSubtitles and saves them next to the video as `<video name>.<lang>.srt`, which Haruna loads automatically. Episodes that already have subtitles, embedded or as a file, are marked and skipped.

To enable downloads, open **⚙ Options → Subtitles**:

1. Get a free API key: opensubtitles.com → your profile → **API consumers**, and paste it in.
2. Set the language code (`en`, `ja`, `pt-br`, …).
3. Optionally add your OpenSubtitles username and password to raise the daily download limit.

The key and password are stored in the config file and never sent back to the page; leave the fields blank to keep what's saved.

## Desktop entry

For the right taskbar/title-bar icon on Wayland, the launcher must be named `panishell.qml6.desktop`:

```ini
[Desktop Entry]
Name=Pani Shell
Exec=/path/to/panishell/panishell.py
Icon=/path/to/panishell/icon.png
StartupWMClass=panishell.qml6
Type=Application
Categories=AudioVideo;Video;Player;
```
