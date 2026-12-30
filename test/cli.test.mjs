import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const scripts = path.resolve('scripts');

test('project reset preserves settings and raw files; delete removes the whole directory', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-lifecycle-'));
  const command = (args) => new Promise((resolve, reject) => {
    const child = spawn(path.join(scripts, 'project.sh'), args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code ? reject(new Error(stderr || `Exit ${code}`)) : resolve(JSON.parse(stdout)));
  });
  try {
    const created = await command(['create', parent, 'study']);
    const root = created.path;
    const manifest = await fs.readFile(path.join(root, 'idea-miner.json'));
    await fs.mkdir(path.join(root, 'raw', 'nested'));
    await fs.writeFile(path.join(root, 'raw', 'nested', 'source.md'), 'Source text.\n');
    const db = new DatabaseSync(path.join(root, 'findings', 'idea-miner.sqlite'));
    db.prepare("INSERT INTO excerpts(id,source,source_hash,settings_hash,first,last,status) VALUES ('one','raw/nested/source.md','hash','settings',1,1,'done')").run();
    db.prepare("INSERT INTO findings(id,excerpt_id,rank,data_json) VALUES ('one-1','one',0,'{}')").run();
    db.prepare("INSERT INTO reviews(finding_id,data_json) VALUES ('one-1','{}')").run();
    db.close();
    await fs.mkdir(path.join(root, 'findings', 'excerpts'));
    await fs.writeFile(path.join(root, 'findings', 'excerpts', 'old.json'), '{}');
    await fs.writeFile(path.join(root, 'findings', 'review.json'), '{}');
    await fs.writeFile(path.join(root, 'findings', 'point-order.json'), '["one-1"]');
    await fs.writeFile(path.join(root, 'findings', 'technical-document.md'), 'Old document');
    await command(['reset', root]);
    await command(['reset', root]);
    assert.deepEqual(await fs.readFile(path.join(root, 'idea-miner.json')), manifest);
    assert.equal(await fs.readFile(path.join(root, 'raw', 'nested', 'source.md'), 'utf8'), 'Source text.\n');
    const cleared = new DatabaseSync(path.join(root, 'findings', 'idea-miner.sqlite'));
    for (const table of ['excerpts', 'findings', 'reviews']) assert.equal(cleared.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
    cleared.close();
    for (const file of ['excerpts', 'review.json', 'point-order.json', 'technical-document.md']) await assert.rejects(fs.access(path.join(root, 'findings', file)));
    const blocker = spawn('bash', ['-c', 'exec 9>"$1"; flock -n 9; echo ready; read -r _', 'bash', path.join(root, 'findings', '.extraction.lock')], { stdio: ['pipe', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => { blocker.stdout.once('data', resolve); blocker.once('error', reject); });
    try {
      await assert.rejects(command(['reset', root]), /Stop extraction/);
      await assert.rejects(command(['delete', root]), /Stop extraction/);
      assert.equal((await fs.stat(root)).isDirectory(), true);
    } finally {
      blocker.stdin.end('\n');
      await new Promise(resolve => blocker.once('close', resolve));
    }
    await assert.rejects(command(['delete', parent]), /Not an Idea Miner project/);
    assert.equal((await command(['delete', root])).deleted, true);
    await assert.rejects(fs.access(root));
    assert.equal((await fs.stat(parent)).isDirectory(), true);
  } finally { await fs.rm(parent, { recursive: true, force: true }); }
});

test('CLI creates, extracts, resumes, validates, reviews, and compiles', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-test-'));
  let requests = 0;
  const requestsWithReasoningCap = [];
  const server = http.createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    if (request.url === '/v1/chat/completions') {
      requests++;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requestsWithReasoningCap.push(Object.hasOwn(body, 'reasoning_tokens'));
      if (body.messages[1].content.includes('raw/malformed.md')) return response.end(JSON.stringify({ choices: [{ message: { content: 'P|2|Provenance|A useful partial point.\nAn unstructured answer.' } }] }));
      const bad = body.messages[1].content.includes('raw/bad.md');
      const content = `P|${bad ? 3 : 2}|Provenance|Keep exact source references.`;
      return response.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }
    response.statusCode = 404;
    response.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, LM_STUDIO_URL: `http://127.0.0.1:${server.address().port}/v1`, IDEA_MINER_EVENTS: '1' };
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
    assert.equal(Object.hasOwn(created.info.config, 'reasoningTokens'), false);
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
    assert.match(first.stdout, /reasoning unreported\./);
    const progress = first.stderr.split('\n').filter(line => line.startsWith('\x1e')).map(line => JSON.parse(line.slice(1)));
    assert.equal(progress.filter(event => event.kind === 'file-start').length, 4);
    assert.equal(progress.filter(event => event.kind === 'file-complete').length, 4);
    assert.equal(progress.filter(event => event.kind === 'model-reasoning').length, 0);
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
    assert.deepEqual(requestsWithReasoningCap, [false, false, false]);
    const legacySettings = JSON.parse((await command('project', ['settings', project], { input: JSON.stringify({ ...config, reasoningTokens: 1024 }) })).stdout);
    assert.equal(Object.hasOwn(legacySettings.info.config, 'reasoningTokens'), false);
    await command('extract', [project]);
    assert.equal(requests, 3);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('streaming extraction discovers points before saving them and preserves malformed output', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-progress-'));
  let streamed = false;
  let reasoningCapSent;
  let emptyReply = false;
  const server = http.createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      return response.end(JSON.stringify({ data: [{ id: 'stream-model' }] }));
    }
    if (request.url === '/v1/chat/completions') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      streamed = body.stream === true && body.stream_options?.include_usage === true;
      reasoningCapSent = Object.hasOwn(body, 'reasoning_tokens');
      response.setHeader('Content-Type', 'text/event-stream');
      if (emptyReply) {
        response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`);
        response.write(`data: ${JSON.stringify({ choices: [], usage: { completion_tokens: 512, completion_tokens_details: { reasoning_tokens: 512 } } })}\n\n`);
        return response.end('data: [DONE]\n\n');
      }
      const frame = content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\r\n\r\n`;
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning: 'Thinking through the excerpt.' } }] })}\r\n\r\n`);
      await new Promise(resolve => setTimeout(resolve, 300));
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Checking citations.' } }] })}\r\n\r\n`);
      const first = frame('P|2|Storage|First point.\n');
      response.write(first.slice(0, first.length - 3));
      response.write(first.slice(first.length - 3));
      await new Promise(resolve => setTimeout(resolve, 300));
      response.write(frame('I|3|Storage|Second point.\n'));
      response.write(frame('A malformed line.'));
      response.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 200, completion_tokens: 1100, completion_tokens_details: { reasoning_tokens: 1024 } } })}\r\n\r\n`);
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
    assert.equal(reasoningCapSent, false);
    assert.match(result.stdout, /P\|2\|Storage\|First point\.\nI\|3\|Storage\|Second point\.\nA malformed line\./);
    assert.match(result.stdout, /Model tokens: input 200, generated 1100, reasoning 1024\./);
    const events = result.stderr.split('\n').filter(Boolean).map(line => JSON.parse(line.slice(1)));
    assert.deepEqual(events.map(event => event.kind), ['file-start', 'excerpt-planned', 'excerpt-start', 'model-processing', 'model-reasoning', 'model-rate', 'model-generating', 'point-discovered', 'model-rate', 'point-discovered', 'model-complete', 'point-saved', 'point-saved', 'excerpt-complete', 'file-complete']);
    assert.ok(events.find(event => event.kind === 'model-rate').tokensPerSecond > 0);
    assert.ok(events.findIndex(event => event.kind === 'model-rate') < events.findIndex(event => event.kind === 'model-generating'));
    assert.equal(events.find(event => event.kind === 'model-complete').completionTokens, 1100);
    assert.ok(events.find(event => event.kind === 'model-complete').elapsedMs >= 300);
    assert.deepEqual(events.find(event => event.kind === 'excerpt-start'), { kind: 'excerpt-start', count: 1, path: 'raw/source.md', first: 1, last: 3 });
    assert.match(result.stdout, /--- Excerpt raw\/source\.md:L1-L3 ---/);
    const findings = JSON.parse((await command('findings', [project])).stdout);
    assert.equal(findings.findings.length, 2);
    assert.match(findings.issues[0].rawResponse, /A malformed line\./);
    emptyReply = true;
    await fs.writeFile(path.join(project, 'raw', 'empty.md'), '## User\nA new excerpt.\n');
    await assert.rejects(command('extract', [project]), /finish reason: length\).*Completion tokens: 512; reasoning tokens: 512/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('a multi-excerpt file shows and saves the first excerpt before the second model response', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-excerpts-'));
  let requests = 0;
  let releaseSecond;
  const secondReleased = new Promise(resolve => { releaseSecond = resolve; });
  let secondStarted;
  const secondRequested = new Promise(resolve => { secondStarted = resolve; });
  const server = http.createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    if (request.url === '/v1/chat/completions') {
      requests++;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const second = body.messages[1].content.includes('Assigned lines: L3-L3');
      if (second) { secondStarted(); await secondReleased; }
      const content = second ? 'I|3|Storage|Second excerpt point.' : 'P|2|Storage|First excerpt point.';
      return response.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }
    response.statusCode = 404;
    response.end('{}');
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
  let child, finished;
  try {
    const created = JSON.parse((await command('project', ['create', parent, 'study'])).stdout);
    const project = created.path;
    await fs.writeFile(path.join(project, 'raw', 'source.md'), `## User\n${'A'.repeat(700)}\n${'B'.repeat(700)}\n`);
    await command('project', ['settings', project], JSON.stringify({ ...created.info.config, focus: 'Storage', model: 'test-model', chunkSize: 1000 }));
    child = spawn(path.join(scripts, 'extract.sh'), [project], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    let firstSaved;
    const firstSavedOutput = new Promise(resolve => { firstSaved = resolve; });
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.includes('Saved raw/source.md:L1-L2')) firstSaved();
    });
    child.stderr.on('data', chunk => { stderr += chunk; });
    finished = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => code ? reject(new Error(`${stdout}\n${stderr}`)) : resolve());
    });
    finished.catch(() => {});
    let timer;
    try {
      await Promise.race([Promise.all([firstSavedOutput, secondRequested]), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('First excerpt did not finish promptly.')), 5000); })]);
    } finally { clearTimeout(timer); }
    assert.equal(requests, 2);
    assert.match(stdout, /First excerpt point/);
    assert.match(stdout, /--- Excerpt raw\/source\.md:L1-L2 ---/);
    assert.doesNotMatch(stdout, /Second excerpt point/);
    releaseSecond();
    await finished;
    const events = stderr.split('\n').filter(Boolean).map(line => JSON.parse(line.slice(1)));
    assert.equal(events.find(event => event.kind === 'excerpt-planned').count, 2);
    assert.deepEqual(events.filter(event => event.kind === 'excerpt-start').map(event => [event.first, event.last]), [[1, 2], [3, 3]]);
    assert.equal(events.filter(event => event.kind === 'excerpt-complete').length, 2);
    assert.equal(JSON.parse((await command('findings', [project])).stdout).findings.length, 2);
  } finally {
    releaseSecond();
    if (child && child.exitCode === null) child.kill('SIGTERM');
    if (finished) await finished.catch(() => {});
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('an oversized excerpt is replaced by two visible child excerpts and resumes them', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-split-'));
  let requests = 0;
  const server = http.createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    if (request.url === '/v1/chat/completions') {
      requests++;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (body.messages[1].content.includes('Assigned lines: L1-L4')) {
        response.statusCode = 413;
        return response.end(JSON.stringify({ error: 'too large' }));
      }
      return response.end(JSON.stringify({ choices: [{ message: { content: 'NONE' } }] }));
    }
    response.statusCode = 404;
    response.end('{}');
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
    await fs.writeFile(path.join(project, 'raw', 'source.md'), '## User\nOne.\nTwo.\nThree.\n');
    await command('project', ['settings', project], JSON.stringify({ ...created.info.config, focus: 'Storage', model: 'test-model' }));
    const first = await command('extract', [project]);
    assert.equal(requests, 3);
    assert.match(first.stdout, /Split raw\/source\.md:L1-L4 into smaller excerpts/);
    assert.match(first.stdout, /--- Excerpt raw\/source\.md:L1-L2 ---/);
    assert.match(first.stdout, /--- Excerpt raw\/source\.md:L3-L4 ---/);
    const events = first.stderr.split('\n').filter(Boolean).map(line => JSON.parse(line.slice(1)));
    assert.equal(events.find(event => event.kind === 'excerpt-planned').count, 1);
    assert.equal(events.filter(event => event.kind === 'excerpt-split').length, 1);
    assert.equal(events.filter(event => event.kind === 'excerpt-complete').length, 2);
    const second = await command('extract', [project]);
    assert.equal(requests, 3);
    assert.match(second.stdout, /Using saved split raw\/source\.md:L1-L4/);
    const resumed = second.stderr.split('\n').filter(Boolean).map(line => JSON.parse(line.slice(1)));
    assert.equal(resumed.filter(event => event.kind === 'excerpt-split').length, 1);
    assert.equal(resumed.filter(event => event.kind === 'excerpt-complete').length, 2);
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
    const moduleId = JSON.parse((await command('modules', ['create', project], JSON.stringify({ name: 'Storage', description: 'Persistence decisions' }))).stdout).modules[0].id;
    const review = { id: finding.id, statement: 'Reviewed stable citations.', tags: 'Storage, Source', kind: 'decision', status: 'approved', duplicateOf: '', conflictNote: 'Keep line numbers.', moduleId };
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
    await command('point-order', [project], JSON.stringify({ ids: [finding.id] }));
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
    assert.equal(after.reviews[finding.id].moduleId, moduleId);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(project, 'findings', 'point-order.json'), 'utf8')), [finding.id]);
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
