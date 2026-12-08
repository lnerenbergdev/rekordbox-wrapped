# Rekordbox Wrapped

A Wrapped-style recap for DJs. It reads the play history Rekordbox saves when you sync a USB and turns it into a tap-through story with your top tracks, top artists, genres, tempo, keys, your most repeated blend and your longest set.

Unofficial fan project. Not affiliated with AlphaTheta, Pioneer DJ or Spotify.

## Use it in the browser

1. Close Rekordbox.
2. Open **https://lnerenbergdev.github.io/rekordbox-wrapped/**
3. Click "Choose your master.db" and pick the file from your Rekordbox folder.
   - Windows: paste `%APPDATA%Pioneerekordbox` into the file picker's address bar.
   - Mac: press Cmd+Shift+G in the file picker and paste `~/Library/Pioneer/rekordbox`.
4. If a `master.db-wal` file sits next to `master.db`, select both. Rekordbox keeps your most recent changes there, so without it your latest sync can be missing.

The page decrypts and reads the file inside your browser tab. It has no server and uploads nothing.

On the last slide, "Save image" downloads a 1080x1920 PNG you can post.

## Or run it on your computer

You need [Node.js](https://nodejs.org) 14 or newer. There is nothing to install after that.

Download this repo, then on Windows double-click `Rekordbox Wrapped.bat`. On any system you can run:

```
node wrapped.js
```

It finds your Rekordbox library, writes `rekordbox-wrapped.html` and opens it. That file is self-contained, so you can keep it or send it to someone.

| Option | What it does |
| --- | --- |
| `--year 2025` | Open on a specific year, or `all` |
| `--db <path>` | Read a master.db from somewhere else |
| `--out <file>` | Write the page to a different file |
| `--no-open` | Do not open the browser |
| `--json` | Print the raw numbers instead of a page |

## What you need

Rekordbox 6 or 7, and some history. Rekordbox imports history from a USB when you plug it back in after playing on CDJs.

## How the numbers are counted

- **Dates are sync dates.** Rekordbox stamps USB history with the day you synced it. A gig in August that you sync in October counts as October.
- **A set is a history list with 8 or more tracks.** Shorter lists are usually a quick plug-in and are left out of the set count.
- **Hours assume full tracks.** The total adds up every track's full length, so real mixing time is lower.
- **Untagged files are guessed.** If a track has no artist tag and its title looks like "Artist - Title", the first part is used as the artist. Duplicate files of the same track count as one track.
- **In key** means the same key, the relative major or minor, or one step around the Camelot wheel.
- **Genres** only count plays that have a genre tag. The slide says what share that was.

## How it works

`master.db` is an SQLCipher 4 database. Every Rekordbox install uses the same key, the one open-source tools such as pyrekordbox rely on. The code decrypts a copy in memory, folds in the `-wal` file, and queries it with [sql.js](https://github.com/sql-js/sql.js). It never writes to your Rekordbox folder.

- `index.html` is the page. It is both the hosted site and the template the command line tool fills in.
- `lib/stats.js` computes every number and runs in Node and in the browser.
- `lib/rbdb.js` opens the library in Node. `lib/web.js` does the same in the browser with WebCrypto.
- `vendor/` holds sql.js (MIT license).
