#!/usr/bin/env node
// ssaved-push — append a single "awaiting screenshot" card to a SSaved
// collection through the app's OWN Cloudflare Worker. No Supabase, no deploy.
//
// IMPORTANT: the deployed app (…/ssaved-app/cf/) is Worker-backed, not the old
// direct-Supabase build. One JSON document per collection lives at
//   GET  {workerUrl}/s/{collectionId}     → { folders, cards, etag }   (public)
//   PUT  {workerUrl}/s/{collectionId}     → writes it back             (secret)
// Reads are public; WRITES need the private key the app stores in localStorage
// as `ssaved_worker_secret`. The public anon key does NOT authorize a write.
//
// So this script does a read-modify-write: pull the whole doc, append one card
// with image_path = null (that null IS the "needs a screenshot" signal the app
// reads), and PUT it back with the etag as `if-match` so a concurrent edit on
// your phone gets a clean 412 instead of being flattened — the same guard the
// app itself uses.
//
// Called by the capturing agent when a chat message carries the "ssaved" marker.
// Prose (the note) is passed via a JSON file path, never a shell argument, so
// the user's exact words can't be mangled by the shell — same rule as brain.mjs.
//
//   node scripts/ssaved-push.mjs <payload.json>
//
// payload.json:
//   { "url": "https://…", "notes": "the user's exact words",
//     "username": "optional label", "folderId": "optional folder id" }
//
// Config (scripts/ssaved.config.json, gitignored):
//   { "workerUrl": "https://ssaved.nnnephirale.workers.dev",
//     "collectionId": "seasontwo",
//     "secret": "…",              // or set SSAVED_WORKER_SECRET in the env
//     "appUrl": "https://nnnephirale.github.io/ssaved-app/cf/" }

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

function fail(msg) {
  console.error(`ssaved-push: ${msg}`);
  process.exit(1);
}

async function readJson(path, what) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    fail(`could not read ${what} (${path}): ${e.message}`);
  }
}

// A best-effort human label from the URL. Instagram *posts* (/p/, /reel/) carry
// no handle in the path, so those fall back to the domain — the user renames it
// in the app anyway. Explicit `username` in the payload always wins.
function labelFromUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return ''; }
  const host = u.hostname.replace(/^www\./, '');
  if (host.endsWith('instagram.com')) {
    const seg = u.pathname.split('/').filter(Boolean);
    if (seg.length && !['p', 'reel', 'reels', 'tv', 'stories'].includes(seg[0])) {
      return seg[0];
    }
    return 'instagram.com';
  }
  if (host.endsWith('tiktok.com')) {
    const m = u.pathname.match(/@([\w.]+)/);
    if (m) return m[1];
  }
  return host;
}

async function getDoc(cfg) {
  const url = `${cfg.workerUrl}/s/${encodeURIComponent(cfg.collectionId)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) fail(`GET ${url} → ${res.status} ${res.statusText}`);
  const doc = await res.json();
  // Prefer the body etag (what the app trusts); fall back to the HTTP header.
  const etag = doc.etag || res.headers.get('etag') || null;
  return { doc, etag };
}

async function putDoc(cfg, body, etag) {
  const url = `${cfg.workerUrl}/s/${encodeURIComponent(cfg.collectionId)}`;
  const headers = {
    'content-type': 'application/json',
    authorization: 'Bearer ' + cfg.secret,
  };
  if (etag) headers['if-match'] = etag;
  return fetch(url, {
    method: 'PUT', headers, body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
}

// Resolve (or create) the collection's Inbox folder id, matching the app's own
// load logic: prefer `{id}_inbox`, then a bare `inbox`, then a folder named
// "Inbox". If none exist, the returned folders array gets one prepended.
function resolveInbox(folders, collectionId) {
  let inbox = folders.find(f => f.id === `${collectionId}_inbox`)
    || folders.find(f => f.id === 'inbox')
    || folders.find(f => f.name === 'Inbox');
  if (inbox) return { inboxId: inbox.id, folders };
  const inboxId = `${collectionId}_inbox`;
  return {
    inboxId,
    folders: [{ id: inboxId, name: 'Inbox', order: 0, isCollapsed: false }, ...folders],
  };
}

function buildCard(payload, inboxId) {
  return {
    id: Date.now() + Math.floor(Math.random() * 1000),
    username: payload.username || labelFromUrl(payload.url),
    notes: payload.notes || '',
    link: payload.url,
    imagePath: null,          // ← the "awaiting screenshot" signal
    folderId: payload.folderId || inboxId,
    order: 0,                 // app re-sorts; 0 floats it to the top
    createdAt: new Date().toISOString(),
    suggestions: [],
    deletedAt: null,
    confirmed: false,
  };
}

async function main() {
  const payloadPath = process.argv[2];
  if (!payloadPath) fail('usage: node scripts/ssaved-push.mjs <payload.json>');

  const cfg = await readJson(join(here, 'ssaved.config.json'), 'config');
  cfg.secret = process.env.SSAVED_WORKER_SECRET || cfg.secret;
  for (const k of ['workerUrl', 'collectionId']) {
    if (!cfg[k] || cfg[k] === 'REPLACE_ME') {
      fail(`config missing "${k}" — set it in scripts/ssaved.config.json`);
    }
  }
  if (!cfg.secret || cfg.secret === 'REPLACE_ME') {
    fail('no write key — set "secret" in scripts/ssaved.config.json or the ' +
      'SSAVED_WORKER_SECRET env var (it is the app\'s ssaved_worker_secret)');
  }

  const payload = await readJson(payloadPath, 'payload');
  if (!payload.url) fail('payload has no "url"');

  // Read-modify-write, retrying ONCE on an etag clash (a concurrent phone edit).
  let attempt = 0;
  while (true) {
    attempt++;
    const { doc, etag } = await getDoc(cfg);
    const { inboxId, folders } = resolveInbox(doc.folders || [], cfg.collectionId);
    const card = buildCard(payload, inboxId);
    const body = { folders, cards: [card, ...(doc.cards || [])] };

    const res = await putDoc(cfg, body, etag);
    if (res.status === 412 && attempt < 3) continue;   // someone wrote first — re-read
    if (res.status === 401) fail('write key rejected (401) — wrong ssaved_worker_secret');
    if (res.status === 412) fail('kept clashing with concurrent edits — try again');
    if (!res.ok) fail(`PUT → ${res.status} ${res.statusText}: ${await res.text()}`);

    const appUrl = `${cfg.appUrl || ''}`.replace(/\/$/, '');
    console.log(JSON.stringify({
      ok: true,
      cardId: card.id,
      collection: cfg.collectionId,
      label: card.username,
      awaitingScreenshot: true,
      open: appUrl ? `${appUrl}/?c=${cfg.collectionId}` : `?c=${cfg.collectionId}`,
    }, null, 2));
    return;
  }
}

main().catch(e => fail(e.stack || e.message));
