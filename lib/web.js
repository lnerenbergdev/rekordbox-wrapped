// Browser side of Rekordbox Wrapped: decrypts a master.db the visitor picked,
// entirely inside the tab, and runs the same stats as the command line tool.
// Needs lib/stats.js (RBStats) and vendor/sql-wasm.js (initSqlJs) loaded first.
(function () {
  'use strict';
  const PAGE = 4096;
  const RESERVE = 80; // 16 byte IV + 64 byte HMAC-SHA512
  const KDF_ITER = 256000;
  // Rekordbox uses one fixed passphrase for every install's master.db.
  const PASSPHRASE = '402fd482c38817c35ffa8ffb8c7d93143b749e7d315df7a81732a1ff43608497';

  const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const le32 = (b, o) => ((b[o + 3] << 24) | (b[o + 2] << 16) | (b[o + 1] << 8) | b[o]) >>> 0;

  // Returns Map(pageNo -> encrypted page) for every committed frame in the WAL.
  function readWal(wal) {
    const pages = new Map();
    if (!wal || wal.length < 32) return pages;
    const magic = be32(wal, 0);
    if (magic !== 0x377f0682 && magic !== 0x377f0683) return pages;
    const rd = magic === 0x377f0683 ? be32 : le32;
    if (be32(wal, 8) !== PAGE) return pages;
    const salt1 = be32(wal, 16), salt2 = be32(wal, 20);
    let s0 = 0, s1 = 0;
    const cksum = (from, to) => {
      for (let i = from; i + 8 <= to; i += 8) {
        s0 = (s0 + rd(wal, i) + s1) >>> 0;
        s1 = (s1 + rd(wal, i + 4) + s0) >>> 0;
      }
    };
    cksum(0, 24);
    if (s0 !== be32(wal, 24) || s1 !== be32(wal, 28)) return pages;
    const pending = new Map();
    for (let off = 32; off + 24 + PAGE <= wal.length; off += 24 + PAGE) {
      const pgno = be32(wal, off), commit = be32(wal, off + 4);
      if (be32(wal, off + 8) !== salt1 || be32(wal, off + 12) !== salt2) break;
      cksum(off, off + 8);
      cksum(off + 24, off + 24 + PAGE);
      if (s0 !== be32(wal, off + 16) || s1 !== be32(wal, off + 20)) break;
      pending.set(pgno, wal.subarray(off + 24, off + 24 + PAGE));
      if (commit !== 0) {
        for (const [k, v] of pending) pages.set(k, v);
        pending.clear();
        pages.dbSize = commit;
      }
    }
    return pages;
  }

  async function decrypt(enc, wal, onProgress) {
    if (enc.length < PAGE) throw new Error('That file is too small to be a Rekordbox library.');
    if (String.fromCharCode.apply(null, enc.subarray(0, 15)) === 'SQLite format 3') return enc;
    if (!window.crypto || !crypto.subtle) throw new Error('This browser blocks the crypto needed here. Open the page over https.');

    const subtle = crypto.subtle;
    const base = await subtle.importKey('raw', new TextEncoder().encode(PASSPHRASE), 'PBKDF2', false, ['deriveBits']);
    const bits = await subtle.deriveBits({ name: 'PBKDF2', salt: enc.slice(0, 16), iterations: KDF_ITER, hash: 'SHA-512' }, base, 256);
    const key = await subtle.importKey('raw', bits, { name: 'AES-CBC' }, false, ['encrypt', 'decrypt']);

    const frames = readWal(wal);
    let nPages = Math.floor(enc.length / PAGE);
    if (frames.dbSize) nPages = frames.dbSize;
    const out = new Uint8Array(nPages * PAGE);
    const empty = new Uint8Array(0);

    const one = async (p) => {
      const src = frames.get(p) || enc.subarray((p - 1) * PAGE, p * PAGE);
      if (src.length < PAGE) return;
      const start = p === 1 ? 16 : 0, end = PAGE - RESERVE;
      const body = src.subarray(start, end);
      // SQLCipher pages carry no padding but WebCrypto insists on it, so we add
      // one block that decrypts to valid padding and let WebCrypto strip it.
      const tail = new Uint8Array(await subtle.encrypt({ name: 'AES-CBC', iv: src.slice(end - 16, end) }, key, empty));
      const buf = new Uint8Array(body.length + 16);
      buf.set(body); buf.set(tail.subarray(0, 16), body.length);
      const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-CBC', iv: src.slice(end, end + 16) }, key, buf));
      out.set(plain, (p - 1) * PAGE + start);
    };

    await one(1); // first page alone, so a wrong file fails fast
    const head = 'SQLite format 3\0';
    for (let i = 0; i < 16; i++) out[i] = head.charCodeAt(i);
    if (((out[16] << 8) | out[17]) !== PAGE) {
      throw new Error('That file did not unlock. Pick the master.db from a Rekordbox 6 or 7 library.');
    }
    const BATCH = 256;
    for (let p = 2; p <= nPages; p += BATCH) {
      const jobs = [];
      for (let q = p; q < p + BATCH && q <= nPages; q++) jobs.push(one(q));
      await Promise.all(jobs);
      if (onProgress) onProgress(Math.min(1, (p + BATCH) / nPages));
      if (p % (BATCH * 8) === 2) await new Promise((r) => setTimeout(r)); // let the progress text repaint
    }
    // Mark as rollback-journal mode so SQLite does not go looking for a WAL.
    out[18] = 1; out[19] = 1;
    return out;
  }

  let sqlReady = null;
  async function build(dbFile, walFile, onStatus) {
    const say = onStatus || function () {};
    say('Reading the file');
    const enc = new Uint8Array(await dbFile.arrayBuffer());
    const wal = walFile ? new Uint8Array(await walFile.arrayBuffer()) : null;
    const plain = await decrypt(enc, wal, (k) => say('Unlocking your library, ' + Math.round(k * 100) + '%'));

    say('Counting your plays');
    sqlReady = sqlReady || initSqlJs({ locateFile: (f) => 'vendor/' + f });
    const SQL = await sqlReady;
    const db = new SQL.Database(plain);
    const all = (sql) => {
      const st = db.prepare(sql), rows = [];
      while (st.step()) rows.push(st.getAsObject());
      st.free();
      return rows;
    };
    let data;
    try {
      data = RBStats.buildWrapped({ all });
    } catch (e) {
      if (/no such table/i.test(e.message)) throw new Error('That database has no Rekordbox history tables. Pick master.db from the Pioneer\\rekordbox folder.');
      throw e;
    } finally {
      db.close();
    }
    if (!data.years.length) throw new Error('No play history in this library yet. Sync a USB you have played from, then try again.');
    data.start = data.years[data.years.length - 1];
    return data;
  }

  window.RBWeb = { build, decrypt };
})();
