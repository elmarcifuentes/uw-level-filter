import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const ROOT      = dirname(dirname(fileURLToPath(import.meta.url)));
const CACHE_DIR = join(ROOT, 'cache');

function cachePath(session) {
  const date = String(session).slice(0, 10); // YYYY-MM-DD
  return join(CACHE_DIR, `session-${date}.json`);
}

export function loadCache(session) {
  const p = cachePath(session);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

export function saveCache(session, payload) {
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(cachePath(session), JSON.stringify(payload, null, 2));
}

export function etNow() {
  return new Date().toLocaleString('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}
