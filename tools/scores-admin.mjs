#!/usr/bin/env node
// High Scores admin: list and remove entries on the master server (server/src/scores.js).
//
//   node tools/scores-admin.mjs list   [--table level|un|dm] [--name NAME] [--iwad ID] [--map MAP]
//   node tools/scores-admin.mjs remove --table T --id N        one entry
//   node tools/scores-admin.mjs remove --name NAME             a player, every table
//   node tools/scores-admin.mjs remove --table T --iwad ID --map MAP   a map of a table
//   node tools/scores-admin.mjs remove --table T --all         a whole table
//
//   --server URL   default https://sharedoomserver.viosarcade.xyz
//
// The admin token is read from ..\..\secrets\sharedoom-scores-admin.txt (two folders above the
// repository), or the file named by SCORES_ADMIN_FILE. It is sent only as the Authorization
// header and never printed.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKEN_FILE = process.env.SCORES_ADMIN_FILE || path.resolve(HERE, '..', '..', '..', 'secrets', 'sharedoom-scores-admin.txt');

const argv = process.argv.slice(2);
const opt = {};
let cmd = null;
for (let i = 0; i < argv.length; i++) {
  const k = argv[i];
  if (!k.startsWith('--')) { cmd = cmd || k; continue; }
  const next = argv[i + 1];
  if (next === undefined || next.startsWith('--')) opt[k.slice(2)] = true;
  else { opt[k.slice(2)] = next; i++; }
}
const server = String(opt.server || 'https://sharedoomserver.viosarcade.xyz').replace(/\/+$/, '');

function usage() {
  console.log('usage: scores-admin.mjs list [--table T] [--name N] [--iwad I] [--map M]');
  console.log('       scores-admin.mjs remove (--table T --id N | --name N | --table T --iwad I --map M | --table T --all)');
  process.exit(2);
}

let token;
try { token = readFileSync(TOKEN_FILE, 'utf8').trim(); } catch (e) { token = ''; }
if (!token) { console.error('No admin token file: ' + TOKEN_FILE); process.exit(2); }
const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };

const clock = (tics) => {
  const s = Math.floor(tics / 35);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

async function main() {
  if (cmd === 'list') {
    const q = new URLSearchParams();
    for (const k of ['table', 'name', 'iwad', 'map']) if (typeof opt[k] === 'string') q.set(k, opt[k]);
    const r = await fetch(`${server}/scores/admin?${q}`, { headers });
    if (!r.ok) { console.error(`Refused (${r.status}).`); process.exit(1); }
    const j = await r.json();
    for (const [table, rows] of Object.entries(j)) {
      console.log(`${table}: ${rows.length}`);
      for (const e of rows) {
        const when = new Date(e.t).toISOString().slice(0, 16).replace('T', ' ');
        console.log(table === 'dm'
          ? `  ${e.id}\t${when}\t${e.name}\t${e.iwad} ${e.map}\t${e.win ? 'win' : 'loss'} ${e.frags}/${e.deaths}`
          : `  ${e.id}\t${when}\t${e.name}\t${e.iwad} ${e.map}\t${clock(e.time)}\tK${e.kills} I${e.items} S${e.secrets}`);
      }
    }
    return;
  }
  if (cmd === 'remove') {
    let body;
    if (opt.id !== undefined && typeof opt.table === 'string') body = { table: opt.table, id: Number(opt.id) };
    else if (typeof opt.name === 'string') body = { name: opt.name };
    else if (typeof opt.table === 'string' && typeof opt.iwad === 'string' && typeof opt.map === 'string') body = { table: opt.table, iwad: opt.iwad, map: opt.map };
    else if (typeof opt.table === 'string' && opt.all === true) body = { table: opt.table, all: true };
    else usage();
    const r = await fetch(`${server}/scores/admin/remove`, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!r.ok) { console.error(`Refused (${r.status}).`); process.exit(1); }
    console.log(`Removed ${(await r.json()).removed}.`);
    return;
  }
  usage();
}

main().catch((e) => { console.error(String(e && e.message || e)); process.exit(1); });
