/**
 * PROJECT ATLAS — Persistent Engineering Black Box Store (Level 2)
 *
 * Persists verified workcell facts, debunked claims, and custom engineering
 * records to `candidate/black-box/handover.json` across process restarts.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORE_PATH = path.join(__dirname, 'handover.json');
const HANDOVER_MD_PATH = path.join(__dirname, 'handover.md');

export const BLACK_BOX_STATUS = {
  implemented: true,
  storePath: STORE_PATH,
  message: 'Persistent Black Box handover active (backed by handover.json & handover.md).',
};

async function readStore() {
  const raw = await fs.readFile(STORE_PATH, 'utf8');
  return JSON.parse(raw);
}

async function writeStore(data) {
  data.updatedAt = new Date().toISOString();
  await fs.writeFile(STORE_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

/**
 * Save a contextual engineering record persistently to handover.json.
 * @param {object} entry
 */
export async function saveEntry(entry) {
  if (!entry || typeof entry !== 'object') {
    return { ok: false, implemented: true, message: 'saveEntry requires an object.' };
  }
  const store = await readStore();
  const record = {
    id: entry.id || `CUSTOM-${store.customEntries.length + 1}`,
    savedAt: new Date().toISOString(),
    ...entry,
  };
  store.customEntries.push(record);
  await writeStore(store);
  return { ok: true, implemented: true, entry: record };
}

/**
 * List all stored engineering context entries (verified, debunked, and custom).
 */
export async function listEntries() {
  const store = await readStore();
  const entries = [
    ...store.verifiedFacts.map((e) => ({ category: 'verified', ...e })),
    ...store.outdatedOrFalseClaims.map((e) => ({ category: 'debunked', ...e })),
    ...store.customEntries.map((e) => ({ category: 'custom', ...e })),
  ];
  return { ok: true, implemented: true, count: entries.length, entries };
}

/**
 * Query relevant context entries by keyword, category, or file citation.
 * @param {{ keyword?: string, category?: 'verified'|'debunked'|'custom', file?: string }} [query]
 */
export async function queryEntries(query = {}) {
  const { entries } = await listEntries();
  const kw = query.keyword ? String(query.keyword).toLowerCase() : null;
  const file = query.file ? String(query.file).toLowerCase() : null;
  const cat = query.category ? String(query.category).toLowerCase() : null;

  const filtered = entries.filter((item) => {
    if (cat && item.category !== cat) return false;
    const blob = JSON.stringify(item).toLowerCase();
    if (kw && !blob.includes(kw)) return false;
    if (file && !blob.includes(file)) return false;
    return true;
  });

  return { ok: true, implemented: true, count: filtered.length, entries: filtered };
}

/**
 * Generate a concise shift-handover summary for a fresh engineering / AI agent session.
 */
export async function exportHandover() {
  const [store, markdown] = await Promise.all([
    readStore(),
    fs.readFile(HANDOVER_MD_PATH, 'utf8'),
  ]);
  return {
    ok: true,
    implemented: true,
    workcell: store.workcell,
    updatedAt: store.updatedAt,
    verifiedCount: store.verifiedFacts.length,
    debunkedCount: store.outdatedOrFalseClaims.length,
    customCount: store.customEntries.length,
    nextActions: store.nextActions,
    markdown,
  };
}
