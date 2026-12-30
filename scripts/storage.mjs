import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const schema = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS excerpts (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, source_hash TEXT NOT NULL,
    settings_hash TEXT NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL,
    context_start INTEGER, status TEXT NOT NULL, error TEXT, raw_response TEXT, corrected_response TEXT,
    settings_json TEXT, issues_json TEXT
  );
  CREATE INDEX IF NOT EXISTS excerpts_settings ON excerpts(settings_hash);
  CREATE TABLE IF NOT EXISTS findings (
    id TEXT PRIMARY KEY, excerpt_id TEXT NOT NULL REFERENCES excerpts(id) ON DELETE CASCADE,
    rank INTEGER NOT NULL, data_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS findings_excerpt ON findings(excerpt_id, rank);
  CREATE TABLE IF NOT EXISTS reviews (finding_id TEXT PRIMARY KEY, data_json TEXT NOT NULL);
`;
const filename = root => path.join(root, 'findings', 'idea-miner.sqlite');
const json = value => value === undefined ? null : JSON.stringify(value);

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = action(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function open(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}
function marked(db) {
  try { return db.prepare("SELECT value FROM metadata WHERE key = 'format'").get()?.value === 'sqlite-v1'; }
  catch { return false; }
}
function ensureCorrectionColumn(db) {
  if (!db.prepare('PRAGMA table_info(excerpts)').all().some(column => column.name === 'corrected_response')) {
    db.exec('ALTER TABLE excerpts ADD COLUMN corrected_response TEXT');
  }
}
export async function activeDatabase(root) {
  try { await fs.access(filename(root)); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const db = open(filename(root));
  if (marked(db)) { ensureCorrectionColumn(db); return db; }
  db.close();
  return null;
}
export function initializeDatabase(root) {
  const db = open(filename(root));
  try {
    transaction(db, () => {
      db.exec(schema);
      db.prepare("INSERT INTO metadata(key, value) VALUES ('format', 'sqlite-v1')").run();
    });
  } finally { db.close(); }
}
function insertRecord(db, record) {
  db.prepare(`INSERT OR REPLACE INTO excerpts
    (id, source, source_hash, settings_hash, first, last, context_start, status, error, raw_response, corrected_response, settings_json, issues_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    record.id, record.source, record.sourceHash, record.settingsHash, record.first, record.last,
    record.contextStart ?? null, record.status, record.error ?? null, record.rawResponse ?? null,
    record.correctedResponse ?? null,
    json(record.settings), json(record.issues));
  db.prepare('DELETE FROM findings WHERE excerpt_id = ?').run(record.id);
  const insert = db.prepare('INSERT INTO findings(id, excerpt_id, rank, data_json) VALUES (?, ?, ?, ?)');
  for (const [rank, finding] of (record.findings || []).entries()) insert.run(finding.id, record.id, rank, JSON.stringify(finding));
}
export function saveRecord(db, record) { transaction(db, () => insertRecord(db, record)); }
function inflate(db, row) {
  if (!row) return null;
  return {
    id: row.id, source: row.source, sourceHash: row.source_hash, settingsHash: row.settings_hash,
    first: row.first, last: row.last, contextStart: row.context_start, status: row.status,
    error: row.error, rawResponse: row.raw_response, correctedResponse: row.corrected_response,
    settings: row.settings_json == null ? undefined : JSON.parse(row.settings_json),
    issues: row.issues_json == null ? undefined : JSON.parse(row.issues_json),
    findings: db.prepare('SELECT data_json FROM findings WHERE excerpt_id = ? ORDER BY rank').all(row.id).map(item => JSON.parse(item.data_json))
  };
}
export function recordById(db, id) { return inflate(db, db.prepare('SELECT * FROM excerpts WHERE id = ?').get(id)); }
export function recordsForSettings(db, hash) { return db.prepare('SELECT * FROM excerpts WHERE settings_hash = ?').all(hash).map(row => inflate(db, row)); }
export function allRecords(db) { return db.prepare('SELECT * FROM excerpts ORDER BY source, first, id').all().map(row => inflate(db, row)); }
export function readReviews(db) { return Object.fromEntries(db.prepare('SELECT finding_id, data_json FROM reviews').all().map(row => [row.finding_id, JSON.parse(row.data_json)])); }
export function saveReview(db, id, review) {
  transaction(db, () => db.prepare('INSERT OR REPLACE INTO reviews(finding_id, data_json) VALUES (?, ?)').run(id, JSON.stringify(review)));
}
export function replaceReviews(db, reviews) {
  transaction(db, () => {
    db.exec('DELETE FROM reviews');
    const insert = db.prepare('INSERT INTO reviews(finding_id, data_json) VALUES (?, ?)');
    for (const [id, review] of Object.entries(reviews)) insert.run(id, JSON.stringify(review));
  });
}
export function clearDatabase(db) {
  transaction(db, () => {
    db.exec('DELETE FROM reviews; DELETE FROM findings; DELETE FROM excerpts;');
  });
}

export async function migrateDatabase(root) {
  const destination = filename(root);
  try {
    await fs.access(destination);
    const db = open(destination);
    try {
      if (!marked(db)) throw new Error('An unrecognized SQLite file already exists; migration stopped.');
      ensureCorrectionColumn(db);
      return { path: destination, migrated: false, excerpts: db.prepare('SELECT COUNT(*) AS n FROM excerpts').get().n,
        findings: db.prepare('SELECT COUNT(*) AS n FROM findings').get().n, reviews: db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n };
    } finally { db.close(); }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }

  const directory = path.join(root, 'findings', 'excerpts');
  let names = [];
  try { names = (await fs.readdir(directory)).filter(name => name.endsWith('.json')).sort(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const records = [];
  const findingIds = new Set();
  for (const name of names) {
    const record = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8'));
    const expectedId = createHash('sha256').update(`${record?.settingsHash}\n${record?.source}\n${record?.sourceHash}\n${record?.first}-${record?.last}`).digest('hex');
    if (record?.id !== name.slice(0, -5) || record.id !== expectedId || !Array.isArray(record.findings || [])) throw new Error(`Invalid legacy excerpt: ${name}`);
    for (const [rank, finding] of (record.findings || []).entries()) {
      if (finding.id !== `${record.id}-${rank + 1}` || findingIds.has(finding.id)) throw new Error(`Invalid or duplicate finding ID in ${name}`);
      findingIds.add(finding.id);
    }
    records.push(record);
  }
  const reviewFile = path.join(root, 'findings', 'review.json');
  let reviews = {};
  try { reviews = JSON.parse(await fs.readFile(reviewFile, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!reviews || typeof reviews !== 'object' || Array.isArray(reviews)) throw new Error('Invalid legacy review file.');
  const reviewIds = Object.keys(reviews);
  const temporary = `${destination}.${randomUUID()}.partial`;
  const db = open(temporary);
  try {
    transaction(db, () => {
      db.exec(schema);
      for (const record of records) insertRecord(db, record);
      const insert = db.prepare('INSERT INTO reviews(finding_id, data_json) VALUES (?, ?)');
      for (const id of reviewIds) insert.run(id, JSON.stringify(reviews[id]));
      const excerptIds = db.prepare('SELECT id FROM excerpts').all().map(row => row.id);
      const importedFindingIds = db.prepare('SELECT id FROM findings').all().map(row => row.id);
      const importedReviewIds = db.prepare('SELECT finding_id FROM reviews').all().map(row => row.finding_id);
      if (excerptIds.length !== records.length || records.some(record => !excerptIds.includes(record.id)) ||
          importedFindingIds.length !== findingIds.size || importedFindingIds.some(id => !findingIds.has(id)) ||
          importedReviewIds.length !== reviewIds.length || reviewIds.some(id => !importedReviewIds.includes(id))) throw new Error('Imported IDs or counts do not match legacy files.');
      db.prepare("INSERT INTO metadata(key, value) VALUES ('format', 'sqlite-v1')").run();
    });
  } catch (error) { db.close(); await fs.rm(temporary, { force: true }); throw error; }
  db.close();
  await fs.rename(temporary, destination);
  return { path: destination, migrated: true, excerpts: records.length, findings: findingIds.size, reviews: reviewIds.length };
}
