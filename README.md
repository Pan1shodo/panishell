# Pani Shell

A streaming-service-style library for the anime, series and movies on your PC, played in [Haruna](https://invent.kde.org/multimedia/haruna).

- Scans your folders, groups episodes into shows, matches them on **MyAnimeList** (anime) or **IMDb** (everything else)
- Posters, synopsis, scores; **Continue watching** row; resume where you left off (Haruna's own saved positions)
- Episode lists with progress bars, watched marks, auto-marked when you finish
- Categories: All / Anime / TV Shows / Movies (keys `1`–`4`), optional custom sub-categories with cover images
- Subtitles: detects embedded tracks and sidecar files, downloads missing ones from OpenSubtitles
- Runs in its own window (Qt WebEngine), or in your browser with `--browser`

## Requirements

Linux with KDE recommended. Python 3.11+ (standard library only), `haruna`, `ffprobe` (ffmpeg), `qml6` + Qt WebEngine (`qt6-webengine`) for the window, `kdialog` for the folder/image pickers.

## Run

```sh
./panishell.py            # own window
./panishell.py --browser  # browser tab instead
./panishell.py --selftest # quick checks
```

Folders and options are set from the cog in the app.

Haruna's **Settings → Playback → restore file position** must be on for Resume to jump to your position.

## Files

| What | Where |
|---|---|
| Config (folders, sub-categories, OpenSubtitles key) | `~/.config/panishell/config.json` |
| Progress, matches, metadata cache | `~/.local/share/panishell/state.json` |
| Sub-category covers | `~/.local/share/panishell/covers/` |

For OpenSubtitles downloads, add a free API key to the config:
`{"opensubtitles_api_key": "…", "language": "en"}` (optional `username`/`password` for a bigger daily quota).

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
