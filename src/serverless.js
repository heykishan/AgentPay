// Runs the app on a serverless host (Netlify Functions), where every instance has its own throwaway disk.
//
// The SQLite file lives in /tmp. The shared copy is one blob in a key-value store (Netlify Blobs).
// For every request:
//   1. pull: if the blob changed since this instance last saw it (ETag check), download it and reopen the DB.
//   2. run the request against the local file.
//   3. if the request wrote anything, upload the file only if the blob is still the version we pulled
//      (compare-and-swap). If another instance saved first, throw away our changes, pull theirs, and run again.
// That keeps every instance consistent, at the cost of one small round trip per request and one upload per write,
// which is fine at demo traffic. This module doesn't import the Blobs SDK: the caller passes in a store with
// getWithMetadata(key, { type, etag, consistency }) and set(key, data, { onlyIfMatch | onlyIfNew }).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'agentpay.db';
const MAX_ATTEMPTS = 4;

// Bundlers may move this file, so find the folder that holds content/articles (shipped with the function).
function findRoot() {
  const here = (() => {
    try {
      return path.dirname(fileURLToPath(import.meta.url));
    } catch {
      return null;
    }
  })();
  const candidates = [process.env.AGENTPAY_ROOT, process.env.LAMBDA_TASK_ROOT, process.cwd()];
  for (let d = here, i = 0; d && i < 5; d = path.dirname(d), i++) candidates.push(d);
  return candidates.find((d) => d && fs.existsSync(path.join(d, 'content', 'articles'))) || process.cwd();
}

export function createServerlessHandler({ store, dbPath = path.join(os.tmpdir(), 'agentpay.db') }) {
  let ready = null;
  let dbm = null; // ./db.js
  let app = null; // ./app.js
  let etag = null; // version of the shared snapshot the local file matches (null: none yet)
  let bootPending = true;
  let queue = Promise.resolve();

  const removeLocal = () => {
    for (const f of [dbPath, `${dbPath}-journal`, `${dbPath}-wal`, `${dbPath}-shm`]) fs.rmSync(f, { force: true });
  };

  async function init() {
    process.env.DB_PATH = dbPath;
    process.env.DB_JOURNAL = 'DELETE';
    process.env.AGENTPAY_ROOT = findRoot();
    removeLocal(); // a warm container may hold a file from an earlier instance of this handler
    dbm = await import('./db.js');
    app = await import('./app.js');
  }

  // Brings the local file up to date. Returns false when there is no shared snapshot yet.
  async function pull() {
    const res = await store.getWithMetadata(KEY, { type: 'arrayBuffer', etag: etag ?? undefined, consistency: 'strong' });
    if (!res) {
      // No snapshot (first deploy, or someone deleted it to reset the demo): start from an empty database.
      dbm.closeDb();
      removeLocal();
      dbm.openDb();
      etag = null;
      return false;
    }
    if (res.data === null) return true; // 304: unchanged
    dbm.closeDb();
    removeLocal();
    fs.writeFileSync(dbPath, Buffer.from(res.data));
    dbm.openDb();
    etag = res.etag ?? null;
    return true;
  }

  async function save() {
    const bytes = fs.readFileSync(dbPath);
    const out = await store.set(KEY, bytes, etag ? { onlyIfMatch: etag } : { onlyIfNew: true });
    if (out.modified) etag = out.etag ?? null;
    return out.modified;
  }

  async function transact(fn) {
    for (let attempt = 1; ; attempt++) {
      const exists = await pull();
      const before = dbm.totalChanges();
      if (bootPending || !exists) app.boot(); // sync content from this deploy; seed an empty database
      const out = await fn();
      if (dbm.totalChanges() === before || (await save())) {
        bootPending = false;
        return out;
      }
      if (attempt >= MAX_ATTEMPTS) throw new Error('Too many concurrent writes. Try again.');
      // Another instance saved first. The next pull replaces our local changes with theirs, and we run again.
    }
  }

  // One request at a time per instance. The demo agent's own calls go straight to app.handle, inside one request.
  const serial = (fn) => {
    const p = queue.then(fn, fn);
    queue = p.catch(() => {});
    return p;
  };

  return async function handler(request) {
    try {
      await (ready ??= init().catch((err) => {
        ready = null;
        throw err;
      }));
      return await serial(() => transact(() => app.handle(request.clone())));
    } catch (err) {
      console.error(err);
      return Response.json({ error: 'storage_unavailable', message: err.message }, { status: 503, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
  };
}
