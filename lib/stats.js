// Turns Rekordbox history rows into the numbers the Wrapped page shows.
// Runs in Node (module.exports) and in the browser (window.RBStats).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RBStats = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const SET_MIN_TRACKS = 8; // shorter history lists are counted as quick plug-ins

const CAMELOT = {
  'abm': '1A', 'g#m': '1A', 'ebm': '2A', 'd#m': '2A', 'bbm': '3A', 'a#m': '3A', 'fm': '4A',
  'cm': '5A', 'gm': '6A', 'dm': '7A', 'am': '8A', 'em': '9A', 'bm': '10A', 'f#m': '11A',
  'gbm': '11A', 'dbm': '12A', 'c#m': '12A',
  'b': '1B', 'f#': '2B', 'gb': '2B', 'db': '3B', 'c#': '3B', 'ab': '4B', 'g#': '4B', 'eb': '5B',
  'd#': '5B', 'bb': '6B', 'a#': '6B', 'f': '7B', 'c': '8B', 'g': '9B', 'd': '10B', 'a': '11B', 'e': '12B',
};

function toCamelot(name) {
  if (!name) return null;
  const s = String(name).trim();
  const m = s.match(/^(\d{1,2})\s*([ABab])$/);
  if (m) {
    const n = Number(m[1]);
    return n >= 1 && n <= 12 ? n + m[2].toUpperCase() : null;
  }
  const k = s.toLowerCase().replace(/\s*min(or)?$/, 'm').replace(/\s*maj(or)?$/, '').replace(/\s+/g, '');
  return CAMELOT[k] || null;
}

function keysMix(a, b) {
  if (!a || !b) return false;
  const na = parseInt(a, 10), nb = parseInt(b, 10);
  const la = a.slice(-1), lb = b.slice(-1);
  if (na === nb) return true; // same key or relative major/minor
  if (la !== lb) return false;
  const d = Math.abs(na - nb);
  return d === 1 || d === 11;
}

function cleanTitle(t) {
  return t.replace(/\s*[\(\[]\s*original( mix)?\s*[\)\]]\s*$/i, '').trim();
}

function splitArtists(s) {
  return s.split(/\s*,\s*|\s+(?:feat\.?|ft\.?|featuring)\s+/i).map((x) => x.trim()).filter(Boolean);
}

function loadLibrary(rb) {
  const rows = rb.all(`
    SELECT c.ID id, c.Title title, c.FileNameL file, a.Name artist, g.Name genre, k.ScaleName key,
           l.Name label, c.BPM bpm, c.Length len, c.ReleaseYear year, c.StockDate added
    FROM djmdContent c
    LEFT JOIN djmdArtist a ON a.ID = c.ArtistID
    LEFT JOIN djmdGenre g ON g.ID = c.GenreID
    LEFT JOIN djmdKey k ON k.ID = c.KeyID
    LEFT JOIN djmdLabel l ON l.ID = c.LabelID
    WHERE c.rb_local_deleted = 0`);

  const tracks = new Map(); // ContentID -> track
  const byKey = new Map(); // "artist|title" -> canonical track, so duplicate files merge
  for (const r of rows) {
    let title = (r.title || '').trim() || (r.file || 'Unknown').replace(/\.[a-z0-9]{2,5}$/i, '');
    let artist = (r.artist || '').trim();
    if (!artist) {
      // Untagged files are usually named "Artist - Title"
      const m = title.match(/^(.+?)\s+[-–]\s+(.+)$/);
      if (m) { artist = m[1].trim(); title = m[2].trim(); }
    }
    title = cleanTitle(title);
    const key = (artist + '|' + title).toLowerCase();
    let t = byKey.get(key);
    if (!t) {
      t = {
        key, title, artist,
        genre: (r.genre || '').trim() || null,
        label: (r.label || '').trim() || null,
        camelot: toCamelot(r.key),
        bpm: r.bpm ? r.bpm / 100 : null,
        len: r.len || 0,
        year: r.year || null,
        added: r.added || null,
      };
      byKey.set(key, t);
    } else {
      // keep the earliest add date and fill gaps from the duplicate
      if (r.added && (!t.added || r.added < t.added)) t.added = r.added;
      if (!t.genre && r.genre) t.genre = r.genre.trim();
      if (!t.label && r.label) t.label = r.label.trim();
    }
    tracks.set(String(r.id), t);
  }
  return { tracks, uniqueCount: byKey.size, all: [...byKey.values()] };
}

function loadLists(rb, lib) {
  const lists = rb.all(`
    SELECT ID id, Name name, DateCreated date, Seq seq FROM djmdHistory
    WHERE Attribute = 0 AND rb_local_deleted = 0 ORDER BY DateCreated, Seq`)
    .map((h) => ({ id: String(h.id), name: h.name, date: h.date || '', plays: [] }));
  const byId = new Map(lists.map((l) => [l.id, l]));
  const songs = rb.all(`
    SELECT HistoryID h, ContentID c, TrackNo n FROM djmdSongHistory
    WHERE rb_local_deleted = 0 ORDER BY HistoryID, TrackNo`);
  for (const s of songs) {
    const l = byId.get(String(s.h));
    const t = lib.tracks.get(String(s.c));
    if (l && t) l.plays.push(t);
  }
  return lists.filter((l) => l.plays.length > 0);
}

function topN(map, n, toItem) {
  return [...map.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, n).map(([k, v]) => toItem(k, v));
}

function pct(a, b) { return b ? Math.round((a / b) * 100) : 0; }
function quantile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}
const brief = (t) => ({ title: t.title, artist: t.artist || '', bpm: t.bpm ? Math.round(t.bpm) : null, key: t.camelot });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function computePeriod(label, lists, lib, priorLists, year) {
  const plays = [];
  for (const l of lists) for (const t of l.plays) plays.push(t);
  if (!plays.length) return null;

  // tracks
  const trackCount = new Map();
  for (const t of plays) {
    const e = trackCount.get(t) || { count: 0 };
    e.count++; trackCount.set(t, e);
  }
  const uniqueTracks = trackCount.size;
  const topTracks = topN(trackCount, 5, (t, v) => Object.assign(brief(t), { count: v.count }));
  let onceOnly = 0;
  for (const v of trackCount.values()) if (v.count === 1) onceOnly++;

  // artists (case-insensitive, most common spelling wins)
  const artistCount = new Map();
  for (const t of plays) {
    for (const name of splitArtists(t.artist || '')) {
      const k = name.toLowerCase();
      const e = artistCount.get(k) || { count: 0, spell: new Map(), tracks: new Set() };
      e.count++; e.tracks.add(t);
      e.spell.set(name, (e.spell.get(name) || 0) + 1);
      artistCount.set(k, e);
    }
  }
  const topArtists = topN(artistCount, 5, (k, v) => ({
    name: [...v.spell.entries()].sort((a, b) => b[1] - a[1])[0][0],
    count: v.count, tracks: v.tracks.size,
  }));

  // genres and labels
  const genreCount = new Map(); let genreTagged = 0;
  const labelCount = new Map();
  for (const t of plays) {
    if (t.genre) { genreTagged++; const e = genreCount.get(t.genre) || { count: 0 }; e.count++; genreCount.set(t.genre, e); }
    if (t.label) { const e = labelCount.get(t.label) || { count: 0 }; e.count++; labelCount.set(t.label, e); }
  }
  const topGenres = topN(genreCount, 5, (k, v) => ({ name: k, count: v.count, pct: pct(v.count, genreTagged) }));
  const topLabels = topN(labelCount, 3, (k, v) => ({ name: k, count: v.count }));

  // bpm
  const bpms = plays.map((t) => t.bpm).filter((b) => b && b >= 60 && b <= 220).sort((a, b) => a - b);
  let bpm = null;
  if (bpms.length) {
    const lo = Math.floor(quantile(bpms, 0.01) / 5) * 5, hi = Math.ceil((quantile(bpms, 0.99) + 0.01) / 5) * 5;
    const hist = [];
    for (let b = lo; b < hi; b += 5) hist.push({ bpm: b, count: 0 });
    for (const b of bpms) {
      const i = Math.floor((b - lo) / 5);
      if (i >= 0 && i < hist.length) hist[i].count++;
    }
    const peak = hist.reduce((m, h) => (h.count > m.count ? h : m), hist[0]);
    bpm = {
      avg: Math.round(bpms.reduce((s, b) => s + b, 0) / bpms.length),
      median: Math.round(quantile(bpms, 0.5)),
      p10: Math.round(quantile(bpms, 0.1)), p90: Math.round(quantile(bpms, 0.9)),
      min: Math.round(bpms[0]), max: Math.round(bpms[bpms.length - 1]),
      hist, peakFrom: peak.bpm, peakTo: peak.bpm + 5, peakPct: pct(peak.count, bpms.length),
    };
  }

  // keys
  const keyCount = {}; let keyed = 0;
  for (const t of plays) if (t.camelot) { keyCount[t.camelot] = (keyCount[t.camelot] || 0) + 1; keyed++; }
  const keyTop = Object.entries(keyCount).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, c]) => ({ key: k, count: c, pct: pct(c, keyed) }));

  // transitions
  const pairCount = new Map();
  let trans = 0, transKeyed = 0, harmonic = 0, bpmJumpSum = 0, bpmJumpN = 0;
  for (const l of lists) {
    for (let i = 1; i < l.plays.length; i++) {
      const a = l.plays[i - 1], b = l.plays[i];
      if (a === b) continue;
      trans++;
      if (a.camelot && b.camelot) { transKeyed++; if (keysMix(a.camelot, b.camelot)) harmonic++; }
      if (a.bpm && b.bpm) { bpmJumpSum += Math.abs(a.bpm - b.bpm); bpmJumpN++; }
      const k = a.key + '\u0000' + b.key;
      const e = pairCount.get(k) || { count: 0, a, b };
      e.count++; pairCount.set(k, e);
    }
  }
  // what a shuffle of the same tracks would score, for comparison
  let chance = 0;
  const kc = Object.entries(keyCount);
  for (const [ka, ca] of kc) for (const [kb, cb] of kc) if (keysMix(ka, kb)) chance += (ca / keyed) * (cb / keyed);
  const topPairs = [...pairCount.values()].filter((p) => p.count >= 2).sort((x, y) => y.count - x.count).slice(0, 3)
    .map((p) => ({ a: brief(p.a), b: brief(p.b), count: p.count }));
  const transitions = {
    total: trans,
    harmonicPct: transKeyed >= 20 ? pct(harmonic, transKeyed) : null,
    chancePct: Math.round(chance * 100),
    avgBpmJump: bpmJumpN ? Math.round((bpmJumpSum / bpmJumpN) * 10) / 10 : null,
    top: topPairs,
  };

  // sets
  const sets = lists.filter((l) => l.plays.length >= SET_MIN_TRACKS);
  const longest = lists.reduce((m, l) => (l.plays.length > m.plays.length ? l : m), lists[0]);
  const longestSet = {
    date: longest.date.slice(0, 10),
    tracks: longest.plays.length,
    minutes: Math.round(longest.plays.reduce((s, t) => s + t.len, 0) / 60),
    bpms: longest.plays.map((t) => (t.bpm ? Math.round(t.bpm) : null)),
    first: brief(longest.plays[0]),
    last: brief(longest.plays[longest.plays.length - 1]),
  };
  const mostCommon = (pick) => {
    const m = new Map();
    for (const l of sets) { const t = pick(l); m.set(t, (m.get(t) || 0) + 1); }
    const best = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
    return best && best[1] >= 2 ? Object.assign(brief(best[0]), { count: best[1] }) : null;
  };
  const opener = mostCommon((l) => l.plays[0]);
  const closer = mostCommon((l) => l.plays[l.plays.length - 1]);

  // timeline, by the date Rekordbox stamped on the list (the sync date for USB history)
  let timeline;
  if (year) {
    timeline = MONTHS.map((m) => ({ label: m, plays: 0 }));
    for (const l of lists) { const mi = Number(l.date.slice(5, 7)) - 1; if (timeline[mi]) timeline[mi].plays += l.plays.length; }
  } else {
    const by = new Map();
    for (const l of lists) { const y = l.date.slice(0, 4); by.set(y, (by.get(y) || 0) + l.plays.length); }
    timeline = [...by.entries()].sort().map(([y, c]) => ({ label: y, plays: c }));
  }
  const busiest = timeline.reduce((m, x) => (x.plays > m.plays ? x : m), timeline[0]);
  const syncDays = new Set(lists.map((l) => l.date.slice(0, 10))).size;

  // discovery
  let discovery = null;
  if (year) {
    const before = new Set();
    for (const l of priorLists) for (const t of l.plays) before.add(t);
    let firstTimers = 0, newUnique = 0, newPlays = 0;
    let faithful = null;
    for (const [t, v] of trackCount) {
      if (!before.has(t)) firstTimers++;
      const addedThisYear = t.added && t.added.slice(0, 4) === String(year);
      if (addedThisYear) { newUnique++; newPlays += v.count; }
      if (before.has(t) && t.added && t.added.slice(0, 4) < String(year) && (!faithful || v.count > faithful.count)) {
        faithful = Object.assign(brief(t), { count: v.count, since: t.added.slice(0, 4) });
      }
    }
    const addedLib = lib.all.filter((t) => t.added && t.added.slice(0, 4) === String(year));
    const newTop = [...trackCount.entries()].filter(([t]) => t.added && t.added.slice(0, 4) === String(year))
      .sort((a, b) => b[1].count - a[1].count)[0];
    discovery = {
      added: addedLib.length, newUnique, newPlays, newPct: pct(newPlays, plays.length),
      firstTimers, hadHistory: before.size > 0,
      faithful: faithful && faithful.count >= 2 ? faithful : null,
      newTop: newTop && newTop[1].count >= 2 ? Object.assign(brief(newTop[0]), { count: newTop[1].count }) : null,
    };
  }

  const stats = {
    label, year: year || null,
    plays: plays.length, uniqueTracks, onceOnly,
    lists: lists.length, sets: sets.length, quick: lists.length - sets.length, setMin: SET_MIN_TRACKS,
    hours: Math.round(plays.reduce((s, t) => s + t.len, 0) / 3600),
    syncDays,
    topTracks, topArtists, topGenres, topLabels,
    genreTaggedPct: pct(genreTagged, plays.length),
    bpm, keys: { counts: keyCount, top: keyTop },
    transitions, longestSet, opener, closer,
    timeline, busiest: busiest.plays ? busiest : null,
    discovery,
  };
  stats.persona = pickPersona(stats);
  return stats;
}

function pickPersona(s) {
  const uniqueRatio = s.uniqueTracks / s.plays;
  const topGenreShare = s.topGenres[0] ? s.topGenres[0].pct : 100;
  const spread = s.bpm ? s.bpm.p90 - s.bpm.p10 : 0;
  const h = s.transitions.harmonicPct;
  const c = [];
  if (h != null) c.push({ score: (h - 45) / 20, name: 'The Key Master',
    line: `${h}% of your blends stayed in key. A shuffle of the same tracks would manage ${s.transitions.chancePct}%.` });
  c.push({ score: (uniqueRatio - 0.55) / 0.2, name: 'The Crate Digger',
    line: `${s.uniqueTracks.toLocaleString('en-US')} different tracks across ${s.plays.toLocaleString('en-US')} plays. You rarely reach for the same record twice.` });
  c.push({ score: (0.4 - uniqueRatio) / 0.15, name: 'The Anthem Dealer',
    line: `You have weapons and you use them. Your top track alone came out ${s.topTracks[0].count} times.` });
  if (s.bpm) c.push({ score: (spread - 28) / 12, name: 'The Tempo Tourist',
    line: `Your sets ran anywhere from ${s.bpm.p10} to ${s.bpm.p90} BPM. The pitch fader got a workout.` });
  if (s.topGenres.length >= 4) c.push({ score: (30 - topGenreShare) / 12, name: 'The Genre Hopper',
    line: `No single genre got past ${topGenreShare}% of your plays. ${s.topGenres.slice(0, 3).map((g) => g.name).join(', ')} all made the bag.` });
  c.sort((a, b) => b.score - a.score);
  const best = c[0];
  if (best.score > 0) return { name: best.name, line: best.line };
  return { name: 'The Selector', line: `${s.plays.toLocaleString('en-US')} tracks, ${s.sets} sets, and a steady hand at ${s.bpm ? s.bpm.median : '?'} BPM.` };
}

function buildWrapped(rb) {
  const lib = loadLibrary(rb);
  const lists = loadLists(rb, lib);
  const years = [...new Set(lists.map((l) => l.date.slice(0, 4)))].filter((y) => /^\d{4}$/.test(y)).sort();

  const everPlayed = new Set();
  for (const l of lists) for (const t of l.plays) everPlayed.add(t);
  const library = { total: lib.uniqueCount, everPlayed: everPlayed.size, neverPlayed: lib.uniqueCount - everPlayed.size };

  const periods = {};
  for (const y of years) {
    const mine = lists.filter((l) => l.date.slice(0, 4) === y);
    const prior = lists.filter((l) => l.date.slice(0, 4) < y);
    const p = computePeriod(y, mine, lib, prior, Number(y));
    if (p) periods[y] = p;
  }
  if (years.length > 1) periods.all = computePeriod('All time', lists, lib, [], null);
  return { generated: new Date().toISOString(), years: Object.keys(periods).filter((k) => k !== 'all'), library, periods };
}

return { buildWrapped };
});
