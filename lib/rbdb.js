// Opens a Rekordbox 6/7 master.db read-only.
// The file is SQLCipher 4 encrypted. We read the bytes, decrypt them in memory,
// fold in any pending -wal frames, and hand the plain SQLite image to sql.js.
// Nothing is ever written back to the Rekordbox folder.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PAGE = 4096;
const RESERVE = 80; // 16 byte IV + 64 byte HMAC-SHA512
const KDF_ITER = 256000;
// Rekordbox uses one fixed passphrase for every install's master.db.
const PASSPHRASE = '402fd482c38817c35ffa8ffb8c7d93143b749e7d315df7a81732a1ff43608497';

function defaultDbPath() {
  const candidates = [];
  if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'Pioneer', 'rekordbox', 'master.db'));
  candidates.push(path.join(os.homedir(), 'Library', 'Pioneer', 'rekordbox', 'master.db'));
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function decryptPage(buf, pageNo, key) {
  const out = Buffer.alloc(PAGE);
  const start = pageNo === 1 ? 16 : 0;
  const iv = buf.subarray(PAGE - RESERVE, PAGE - RESERVE + 16);
  const d = crypto.createDecipheriv('aes-256-cbc', key, iv);
  d.setAutoPadding(false);
  const plain = Buffer.concat([d.update(buf.subarray(start, PAGE - RESERVE)), d.final()]);
  plain.copy(out, start);
  if (pageNo === 1) out.write('SQLite format 3\0', 0, 'latin1');
  return out; // reserve area stays zeroed, SQLite ignores it
}

// Returns Map(pageNo -> encrypted page) for every committed frame in the WAL.
function readWal(walPath) {
  const pages = new Map();
  if (!fs.existsSync(walPath)) return pages;
  const wal = fs.readFileSync(walPath);
  if (wal.length < 32) return pages;
  const magic = wal.readUInt32BE(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return pages;
  const bigEnd = magic === 0x377f0683;
  const pageSize = wal.readUInt32BE(8);
  if (pageSize !== PAGE) return pages;
  const salt1 = wal.readUInt32BE(16);
  const salt2 = wal.readUInt32BE(20);

  let s0 = 0, s1 = 0;
  const cksum = (b) => {
    for (let i = 0; i + 8 <= b.length; i += 8) {
      const x0 = bigEnd ? b.readUInt32BE(i) : b.readUInt32LE(i);
      const x1 = bigEnd ? b.readUInt32BE(i + 4) : b.readUInt32LE(i + 4);
      s0 = (s0 + x0 + s1) >>> 0;
      s1 = (s1 + x1 + s0) >>> 0;
    }
  };
  cksum(wal.subarray(0, 24));
  if (s0 !== wal.readUInt32BE(24) || s1 !== wal.readUInt32BE(28)) return pages;

  const pending = new Map();
  for (let off = 32; off + 24 + PAGE <= wal.length; off += 24 + PAGE) {
    const pgno = wal.readUInt32BE(off);
    const commit = wal.readUInt32BE(off + 4);
    if (wal.readUInt32BE(off + 8) !== salt1 || wal.readUInt32BE(off + 12) !== salt2) break;
    cksum(wal.subarray(off, off + 8));
    cksum(wal.subarray(off + 24, off + 24 + PAGE));
    if (s0 !== wal.readUInt32BE(off + 16) || s1 !== wal.readUInt32BE(off + 20)) break;
    pending.set(pgno, wal.subarray(off + 24, off + 24 + PAGE));
    if (commit !== 0) {
      for (const [k, v] of pending) pages.set(k, v);
      pending.clear();
      pages.dbSize = commit;
    }
  }
  return pages;
}

function decryptDatabase(dbPath) {
  const enc = fs.readFileSync(dbPath);
  if (enc.length < PAGE) throw new Error('master.db is too small to be a Rekordbox library');
  if (enc.subarray(0, 15).toString('latin1') === 'SQLite format 3') return enc; // already plain

  const salt = enc.subarray(0, 16);
  const key = crypto.pbkdf2Sync(PASSPHRASE, salt, KDF_ITER, 32, 'sha512');

  const wal = readWal(dbPath + '-wal');
  let nPages = Math.floor(enc.length / PAGE);
  if (wal.dbSize) nPages = wal.dbSize;
  const out = Buffer.alloc(nPages * PAGE);
  for (let p = 1; p <= nPages; p++) {
    const src = wal.get(p) || enc.subarray((p - 1) * PAGE, p * PAGE);
    if (src.length < PAGE) continue;
    decryptPage(src, p, key).copy(out, (p - 1) * PAGE);
  }
  // Sanity check: page size field must read back as 4096.
  if (out.readUInt16BE(16) !== PAGE) {
    throw new Error('Could not decrypt master.db. Is this a Rekordbox 6 or 7 library?');
  }
  // Mark as rollback-journal mode so SQLite does not go looking for a WAL.
  out[18] = 1; out[19] = 1;
  return out;
}

async function openRekordbox(dbPath) {
  const p = dbPath || defaultDbPath();
  if (!p) throw new Error('No Rekordbox master.db found. Pass the path with --db.');
  const initSqlJs = require('../vendor/sql-wasm.js');
  const SQL = await initSqlJs();
  const db = new SQL.Database(decryptDatabase(p));
  const all = (sql, params) => {
    const st = db.prepare(sql);
    if (params) st.bind(params);
    const rows = [];
    while (st.step()) rows.push(st.getAsObject());
    st.free();
    return rows;
  };
  return { db, all, path: p };
}

module.exports = { openRekordbox, defaultDbPath };
