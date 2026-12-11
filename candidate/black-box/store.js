/**
 * PROJECT ATLAS — Persistent Engineering Black Box Store (Level 2)
 *
 * Dual-environment module (Node.js + Browser):
 *   - In Node.js: reads/writes `candidate/black-box/handover.json` & `handover.md` on disk.
 *   - In Browser (Vite dashboard): uses `/api/black-box` without importing Node-only builtins.
 */

export const BLACK_BOX_STATUS = {
  implemented: true,
  storePath: 'candidate/black-box/handover.json',
  message: 'Persistent Black Box handover active (backed by handover.json & handover.md).',
};

const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);

async function getNodePaths() {
  const [{ default: fs }, { default: path }, { fileURLToPath }] = await Promise.all([
    import('node:fs/promises'),
    import('node:path'),
    import('node:url'),
  ]);
  const dir = path.dirname(fileURLToPath(import.meta.url));
  return {
    fs,
    storePath: path.join(dir, 'handover.json'),
    mdPath: path.join(dir, 'handover.md'),
  };
}

async function readStore() {
  if (isNode) {
    const { fs, storePath } = await getNodePaths();
    const raw = await fs.readFile(storePath, 'utf8');
    return JSON.parse(raw);
  }
  const res = await fetch('/api/black-box');
  const json = await res.json();
  return json.data || { verifiedFacts: [], outdatedOrFalseClaims: [], customEntries: [], nextActions: [] };
}

async function writeStore(data) {
  data.updatedAt = new Date().toISOString();
  if (isNode) {
    const { fs, storePath } = await getNodePaths();
    await fs.writeFile(storePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
    return;
  }
  await fetch('/api/black-box', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * Save a contextual engineering record persistently.
 * @param {object} entry
 */
export async function saveEntry(entry) {
  if (!entry || typeof entry !== 'object') {
    return { ok: false, implemented: true, message: 'saveEntry requires an object.' };
  }
  const store = await readStore();
  if (!Array.isArray(store.customEntries)) store.customEntries = [];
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
    ...(store.verifiedFacts || []).map((e) => ({ category: 'verified', ...e })),
    ...(store.outdatedOrFalseClaims || []).map((e) => ({ category: 'debunked', ...e })),
    ...(store.customEntries || []).map((e) => ({ category: 'custom', ...e })),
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
  const store = await readStore();
  let markdown = '';
  if (isNode) {
    const { fs, mdPath } = await getNodePaths();
    markdown = await fs.readFile(mdPath, 'utf8');
  }
  return {
    ok: true,
    implemented: true,
    workcell: store.workcell,
    updatedAt: store.updatedAt,
    verifiedCount: (store.verifiedFacts || []).length,
    debunkedCount: (store.outdatedOrFalseClaims || []).length,
    customCount: (store.customEntries || []).length,
    nextActions: store.nextActions || [],
    markdown,
  };
}
