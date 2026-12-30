import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const scripts = path.resolve('scripts');

test('CLI creates, extracts, resumes, validates, reviews, and compiles', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-test-'));
  let requests = 0;
  const server = http.createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    if (request.url === '/v1/chat/completions') {
      requests++;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (body.messages[1].content.includes('raw/malformed.md')) return response.end(JSON.stringify({ choices: [{ message: { content: 'P|2|Provenance|A useful partial point.\nAn unstructured answer.' } }] }));
      const bad = body.messages[1].content.includes('raw/bad.md');
      const content = `P|${bad ? 3 : 2}|Provenance|Keep exact source references.`;
      return response.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }
    response.statusCode = 404;
    response.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, LM_STUDIO_URL: `http://127.0.0.1:${server.address().port}/v1` };
  const command = (name, args, options = {}) => new Promise((resolve, reject) => {
    const child = spawn(path.join(scripts, `${name}.sh`), args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code ? reject(new Error(stderr || `Exit ${code}`)) : resolve({ stdout, stderr }));
    child.stdin.end(options.input || '');
  });
  try {
    const created = JSON.parse((await command('project', ['create', parent, 'study'])).stdout);
    const project = created.path;
    assert.equal(created.info.name, 'study');
    assert.equal((await fs.stat(path.join(project, 'raw'))).isDirectory(), true);
    const database = path.join(project, 'findings', 'idea-miner.sqlite');
    assert.equal((await fs.stat(database)).isFile(), true);
    await assert.rejects(command('project', ['create', parent, 'study']));
    await assert.rejects(command('extract', [project]), /Add a nonempty .md file to raw/);
    await fs.writeFile(path.join(project, 'raw', 'empty.md'), '');
    await assert.rejects(command('extract', [project]), /Add a nonempty .md file to raw/);
    await fs.writeFile(path.join(project, 'raw', 'good.md'), '## User\nKeep exact source references.\n');
    await fs.writeFile(path.join(project, 'raw', 'bad.md'), '## User\nThis one cites the wrong path.\n');
    await fs.writeFile(path.join(project, 'raw', 'malformed.md'), '## User\nThis response is malformed.\n');
    assert.equal(JSON.parse((await command('sources', [project])).stdout).length, 4);
    const config = { ...created.info.config, focus: 'Architecture details', model: 'test-model' };
    await command('project', ['settings', project], { input: JSON.stringify(config) });
    const first = await command('extract', [project]);
    assert.match(first.stdout, /raw\/good.md/);
    assert.equal(requests, 3);
    const result = JSON.parse((await command('findings', [project])).stdout);
    assert.equal(result.findings.length, 3);
    const good = result.findings.find(item => item.source === 'raw/good.md');
    const bad = result.findings.find(item => item.source === 'raw/bad.md');
    const partial = result.findings.find(item => item.source === 'raw/malformed.md');
    assert.deepEqual(good.issues, []);
    assert.match(bad.issues.join(' '), /outside the assigned excerpt/);
    assert.match(partial.issues.join(' '), /kind\|lines\|tags\|statement/);
    assert.equal(result.issues.length, 2);
    const failure = result.issues.find(item => item.source === 'raw/malformed.md');
    assert.match(failure.error, /kind\|lines\|tags\|statement/);
    assert.equal(failure.rawResponse, 'P|2|Provenance|A useful partial point.\nAn unstructured answer.');
    const db = new DatabaseSync(database);
    const rows = db.prepare('SELECT id, source, source_hash, settings_hash, first, last, context_start, status, raw_response, settings_json FROM excerpts').all();
    assert.equal(rows.length, 3);
    assert.equal(rows.find(row => row.source === 'raw/bad.md').status, 'invalid');
    assert.equal(rows.find(row => row.source === 'raw/good.md').status, 'done');
    assert.equal(rows.find(row => row.source === 'raw/malformed.md').status, 'invalid');
    assert.equal(rows.every(row => row.id && row.source_hash && row.settings_hash && row.first === 1 && row.last === 2 && row.context_start === 1 && row.raw_response && JSON.parse(row.settings_json).focus === 'Architecture details'), true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM findings').get().n, 3);
    assert.equal(JSON.parse(db.prepare('SELECT data_json FROM findings WHERE id = ?').get(good.id).data_json).id, good.id);
    db.close();
    await assert.rejects(command('review', [project], { input: JSON.stringify({ id: bad.id, statement: bad.statement, tags: 'Provenance', kind: 'proposal', status: 'approved', duplicateOf: '', conflictNote: '' }) }));
    const review = { id: good.id, statement: good.statement, tags: 'Provenance', kind: 'proposal', status: 'approved', duplicateOf: '', conflictNote: '' };
    await command('review', [project], { input: JSON.stringify(review) });
    const saved = JSON.parse((await command('saved-points', [project])).stdout);
    assert.equal(saved.storage, 'sqlite');
    assert.equal(saved.points.length, 3);
    assert.equal(saved.excerptCount, 3);
    assert.equal(saved.emptyExcerptCount, 0);
    assert.equal(saved.points.find(point => point.id === good.id).current, true);
    assert.equal(saved.points.find(point => point.id === good.id).citationText[0].includes('L2 Keep exact source references.'), true);
    assert.equal(saved.reviews[good.id].status, 'approved');
    const reviewedDb = new DatabaseSync(database);
    assert.equal(JSON.parse(reviewedDb.prepare('SELECT data_json FROM reviews WHERE finding_id = ?').get(good.id).data_json).status, 'approved');
    reviewedDb.close();
    const document = JSON.parse((await command('document', [project])).stdout);
    assert.match(document.text, /raw\/good.md:L2-L2/);
    assert.doesNotMatch(document.text, /transcript.md/);
    assert.equal(await fs.readFile(document.path, 'utf8'), document.text);
    await command('extract', [project]);
    assert.equal(requests, 3); // Saved failures are held for manual correction.
    await assert.rejects(command('correct', [project], { input: JSON.stringify({ id: failure.id, response: 'P|3|Provenance|Still outside.' }) }), /Correction is invalid/);
    const corrected = 'P|2|Provenance|A useful partial point.\nI|2|Workflow|A recovered second point.';
    await command('correct', [project], { input: JSON.stringify({ id: failure.id, response: corrected }) });
    const afterCorrection = JSON.parse((await command('findings', [project])).stdout);
    assert.equal(afterCorrection.issues.length, 1);
    assert.equal(afterCorrection.findings.filter(item => item.source === 'raw/malformed.md').length, 2);
    const correctedDb = new DatabaseSync(database);
    const preserved = correctedDb.prepare('SELECT raw_response, corrected_response, status FROM excerpts WHERE id = ?').get(failure.id);
    assert.equal(preserved.raw_response, failure.rawResponse);
    assert.equal(preserved.corrected_response, corrected);
    assert.equal(preserved.status, 'done');
    correctedDb.close();
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('streaming extraction discovers points before saving them and preserves malformed output', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-progress-'));
  let streamed = false;
  const server = http.createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      return response.end(JSON.stringify({ data: [{ id: 'stream-model' }] }));
    }
    if (request.url === '/v1/chat/completions') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      streamed = JSON.parse(Buffer.concat(chunks).toString()).stream === true;
      response.setHeader('Content-Type', 'text/event-stream');
      const frame = content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\r\n\r\n`;
      const first = frame('P|2|Storage|First point.\n');
      response.write(first.slice(0, first.length - 3));
      response.write(first.slice(first.length - 3));
      response.write(frame('I|3|Storage|Second point.\n'));
      response.write(frame('A malformed line.'));
      return response.end('data: [DONE]\r\n\r\n');
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, LM_STUDIO_URL: `http://127.0.0.1:${server.address().port}/v1`, IDEA_MINER_EVENTS: '1' };
  const command = (name, args, input = '') => new Promise((resolve, reject) => {
    const child = spawn(path.join(scripts, `${name}.sh`), args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code ? reject(new Error(`${stdout}\n${stderr}`)) : resolve({ stdout, stderr }));
    child.stdin.end(input);
  });
  try {
    const created = JSON.parse((await command('project', ['create', parent, 'study'])).stdout);
    const project = created.path;
    await fs.writeFile(path.join(project, 'raw', 'source.md'), '## User\nFirst point.\nSecond point.\n');
    await command('project', ['settings', project], JSON.stringify({ ...created.info.config, focus: 'Storage', model: 'stream-model' }));
    const result = await command('extract', [project]);
    assert.equal(streamed, true);
    assert.match(result.stdout, /P\|2\|Storage\|First point\.\nI\|3\|Storage\|Second point\.\nA malformed line\./);
    const events = result.stderr.split('\n').filter(Boolean).map(line => JSON.parse(line.slice(1)));
    assert.deepEqual(events.map(event => event.kind), ['file-start', 'point-discovered', 'point-discovered', 'point-saved', 'point-saved', 'file-complete']);
    const findings = JSON.parse((await command('findings', [project])).stdout);
    assert.equal(findings.findings.length, 2);
    assert.match(findings.issues[0].rawResponse, /A malformed line\./);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('CLI pauses at a timed-out excerpt without starting the next file', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-timeout-'));
  let requests = 0;
  const server = http.createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: 'slow-model' }] }));
    if (request.url === '/v1/chat/completions') {
      requests++;
      await new Promise(resolve => setTimeout(resolve, 300));
      if (!response.destroyed) response.end(JSON.stringify({ choices: [{ message: { content: '{"findings":[]}' } }] }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, LM_STUDIO_URL: `http://127.0.0.1:${server.address().port}/v1`, LM_STUDIO_TIMEOUT_MS: '50' };
  const command = (name, args, input = '') => new Promise((resolve, reject) => {
    const child = spawn(path.join(scripts, `${name}.sh`), args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code ? reject(new Error(`${stdout}\n${stderr}`)) : resolve({ stdout, stderr }));
    child.stdin.end(input);
  });
  try {
    const created = JSON.parse((await command('project', ['create', parent, 'study'])).stdout);
    const project = created.path;
    await fs.writeFile(path.join(project, 'raw', 'a.md'), 'First file.\n');
    await fs.writeFile(path.join(project, 'raw', 'b.md'), 'Second file.\n');
    await command('project', ['settings', project], JSON.stringify({ ...created.info.config, focus: 'Architecture', model: 'slow-model' }));
    await assert.rejects(command('extract', [project]), /Extraction paused at raw\/a.md/);
    assert.equal(requests, 1);
    const db = new DatabaseSync(path.join(project, 'findings', 'idea-miner.sqlite'));
    const records = db.prepare('SELECT source, status, error FROM excerpts').all();
    assert.equal(records.length, 1);
    assert.equal(records[0].source, 'raw/a.md');
    assert.equal(records[0].status, 'error');
    assert.match(records[0].error, /did not finish within/);
    db.close();
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('legacy projects migrate saved excerpts and reviews once, without model calls', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-migrate-'));
  let requests = 0;
  let startRequest;
  const requested = new Promise(resolve => { startRequest = resolve; });
  let releaseRequest;
  const released = new Promise(resolve => { releaseRequest = resolve; });
  const server = http.createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    if (request.url === '/v1/chat/completions') {
      requests++;
      startRequest();
      await released;
      const finding = { statement: 'Use stable citations.', tags: ['Storage'], kind: 'decision',
        citations: [{ path: 'raw/source.md', start: 2, end: 2, speaker: 'User' }] };
      return response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ findings: [finding] }) } }] }));
    }
    response.statusCode = 404;
    response.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, LM_STUDIO_URL: `http://127.0.0.1:${server.address().port}/v1` };
  const command = (name, args, input = '') => new Promise((resolve, reject) => {
    const child = spawn(path.join(scripts, `${name}.sh`), args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code ? reject(new Error(`${stdout}\n${stderr}`)) : resolve({ stdout, stderr }));
    child.stdin.end(input);
  });
  try {
    const created = JSON.parse((await command('project', ['create', parent, 'study'])).stdout);
    const project = created.path;
    await fs.rm(path.join(project, 'findings', 'idea-miner.sqlite'));
    await fs.mkdir(path.join(project, 'findings', 'excerpts'));
    await fs.writeFile(path.join(project, 'raw', 'source.md'), '## User\nUse stable citations.\n');
    await command('project', ['settings', project], JSON.stringify({ ...created.info.config, focus: 'Storage', model: 'test-model' }));
    const extraction = command('extract', [project]);
    await requested;
    await assert.rejects(command('project', ['migrate', project]), /Cannot migrate while extraction is active/);
    releaseRequest();
    await extraction;
    assert.equal(requests, 1);
    const before = JSON.parse((await command('findings', [project])).stdout);
    const finding = before.findings[0];
    assert.ok(finding.id);
    const review = { id: finding.id, statement: 'Reviewed stable citations.', tags: 'Storage, Source', kind: 'decision', status: 'approved', duplicateOf: '', conflictNote: 'Keep line numbers.' };
    await command('review', [project], JSON.stringify(review));
    assert.equal(JSON.parse((await command('saved-points', [project])).stdout).storage, 'legacy');
    const legacyNames = await fs.readdir(path.join(project, 'findings', 'excerpts'));
    assert.equal(legacyNames.length, 1);
    const legacyFile = path.join(project, 'findings', 'excerpts', legacyNames[0]);
    const legacyRecord = JSON.parse(await fs.readFile(legacyFile, 'utf8'));
    await fs.writeFile(legacyFile, JSON.stringify({ ...legacyRecord, status: 'invalid', rawResponse: 'Unstructured reply.', findings: [], issues: ['Model output is malformed.'] }));
    const legacyFailure = JSON.parse((await command('findings', [project])).stdout).issues[0];
    assert.equal(legacyFailure.rawResponse, 'Unstructured reply.');
    await command('correct', [project], JSON.stringify({ id: legacyRecord.id, response: 'P|2|Storage|Use stable citations.' }));
    assert.equal(JSON.parse((await command('findings', [project])).stdout).issues.length, 0);
    const legacyReview = await fs.readFile(path.join(project, 'findings', 'review.json'), 'utf8');
    const migrated = JSON.parse((await command('project', ['migrate', project])).stdout);
    assert.deepEqual({ migrated: migrated.migrated, excerpts: migrated.excerpts, findings: migrated.findings, reviews: migrated.reviews },
      { migrated: true, excerpts: 1, findings: 1, reviews: 1 });
    assert.equal((await fs.readdir(path.join(project, 'findings', 'excerpts'))).length, 1);
    assert.equal(await fs.readFile(path.join(project, 'findings', 'review.json'), 'utf8'), legacyReview);
    const db = new DatabaseSync(migrated.path);
    assert.equal(db.prepare('SELECT id, raw_response, corrected_response FROM excerpts').get().id, legacyNames[0].slice(0, -5));
    assert.equal(db.prepare('SELECT corrected_response FROM excerpts').get().corrected_response, 'P|2|Storage|Use stable citations.');
    assert.equal(db.prepare('SELECT id, excerpt_id FROM findings').get().id, finding.id);
    assert.equal(db.prepare('SELECT finding_id FROM reviews').get().finding_id, finding.id);
    db.close();
    await fs.writeFile(path.join(project, 'findings', 'review.json'), '{}\n');
    const after = JSON.parse((await command('findings', [project])).stdout);
    assert.equal(after.reviews[finding.id].statement, review.statement);
    await command('extract', [project]);
    assert.equal(requests, 1);
    const document = JSON.parse((await command('document', [project])).stdout);
    assert.match(document.text, /Reviewed stable citations/);
    assert.match(document.text, /raw\/source.md:L2-L2/);
    const again = JSON.parse((await command('project', ['migrate', project])).stdout);
    assert.deepEqual({ migrated: again.migrated, excerpts: again.excerpts, findings: again.findings, reviews: again.reviews },
      { migrated: false, excerpts: 1, findings: 1, reviews: 1 });
    await command('review', [project], JSON.stringify({ ...review, statement: 'SQLite review update.' }));
    assert.equal(await fs.readFile(path.join(project, 'findings', 'review.json'), 'utf8'), '{}\n');
    assert.equal(JSON.parse((await command('findings', [project])).stdout).reviews[finding.id].statement, 'SQLite review update.');
    await command('project', ['settings', project], JSON.stringify({ ...created.info.config, focus: 'Changed focus', model: 'test-model' }));
    const saved = JSON.parse((await command('saved-points', [project])).stdout);
    assert.equal(saved.storage, 'sqlite');
    assert.equal(saved.points.length, 1);
    assert.equal(saved.points[0].current, false);
    assert.equal(saved.points[0].id, finding.id);
    assert.equal(saved.reviews[finding.id].statement, 'SQLite review update.');
  } finally {
    releaseRequest();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('migration rejects a changed legacy ID without making SQLite authoritative', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-invalid-migrate-'));
  const command = (args) => new Promise((resolve, reject) => {
    const child = spawn(path.join(scripts, 'project.sh'), args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code ? reject(new Error(stderr)) : resolve(stdout));
  });
  try {
    const project = JSON.parse(await command(['create', parent, 'study'])).path;
    await fs.rm(path.join(project, 'findings', 'idea-miner.sqlite'));
    await fs.mkdir(path.join(project, 'findings', 'excerpts'));
    const legacy = path.join(project, 'findings', 'excerpts', 'changed.json');
    await fs.writeFile(legacy, JSON.stringify({ id: 'changed', source: 'raw/source.md', sourceHash: 'a', settingsHash: 'b', first: 1, last: 1, status: 'done', findings: [] }));
    await assert.rejects(command(['migrate', project]), /Invalid legacy excerpt/);
    await assert.rejects(fs.stat(path.join(project, 'findings', 'idea-miner.sqlite')), { code: 'ENOENT' });
    assert.equal((await fs.stat(legacy)).isFile(), true);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});
