// Deletes the demo database. The next `npm start` re-creates it with fresh seed data.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.env.DB_PATH || path.join(root, 'data.nosync', 'agentpay.db');
for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
  if (fs.existsSync(f)) fs.rmSync(f);
}
console.log(`Removed ${path.relative(root, dbPath)}. Restart the server to reseed.`);
