#!/usr/bin/env node
// Rekordbox Wrapped: reads your Rekordbox play history and writes a Wrapped-style page.
//   node wrapped.js                 use the Rekordbox library on this computer
//   node wrapped.js --year 2025     open on a specific year
//   node wrapped.js --db D:\master.db --out my-wrapped.html --no-open
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { openRekordbox } = require('./lib/rbdb');
const { buildWrapped } = require('./lib/stats');

function args() {
  const a = process.argv.slice(2);
  const o = { open: true };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--db') o.db = a[++i];
    else if (a[i] === '--year') o.year = a[++i];
    else if (a[i] === '--out') o.out = a[++i];
    else if (a[i] === '--json') o.json = true;
    else if (a[i] === '--no-open') o.open = false;
    else if (a[i] === '-h' || a[i] === '--help') o.help = true;
  }
  return o;
}

function openInBrowser(file) {
  const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const argv = process.platform === 'win32' ? ['/c', 'start', '', file] : [file];
  spawn(cmd, argv, { detached: true, stdio: 'ignore' }).unref();
}

(async () => {
  const o = args();
  if (o.help) {
    console.log('Usage: node wrapped.js [--year YYYY|all] [--db path\\to\\master.db] [--out file.html] [--no-open] [--json]');
    return;
  }
  const rb = await openRekordbox(o.db);
  const data = buildWrapped(rb);
  if (!data.years.length) throw new Error('This library has no play history yet. Sync a USB you have played from, then run again.');

  data.start = o.year && data.periods[o.year] ? String(o.year) : data.years[data.years.length - 1];
  if (o.year && !data.periods[o.year]) console.warn(`No history for ${o.year}. Showing ${data.start}.`);

  if (o.json) { console.log(JSON.stringify(data, null, 2)); return; }

  const template = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
  const out = path.resolve(o.out || 'rekordbox-wrapped.html');
  fs.writeFileSync(out, template.replace('"__WRAPPED_DATA__"', () => json));

  const p = data.periods[data.start];
  console.log(`Read ${rb.path}`);
  console.log(`${data.start}: ${p.plays} plays, ${p.uniqueTracks} tracks, ${p.sets} sets`);
  console.log(`Wrote ${out}`);
  if (o.open) openInBrowser(out);
})().catch((e) => { console.error('Rekordbox Wrapped failed: ' + e.message); process.exit(1); });
