import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

const scripts = path.resolve('scripts');
function command(name, args, input = '', env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(scripts, `${name}.sh`), args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code ? reject(new Error(stderr || `Exit ${code}`)) : resolve(stdout));
    child.stdin.end(input);
  });
}

test('modules persist across reopen and reset; placement and delete are reversible', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-modules-'));
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: 'fake' }] }));
    response.end(JSON.stringify({ choices: [{ message: { content: 'P|2|Original|First point.\nP|3|Original|Second point.' } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, LM_STUDIO_URL: `http://127.0.0.1:${server.address().port}/v1` };
  try {
    const project = JSON.parse(await command('project', ['create', parent, 'study'])).path;
    await fs.writeFile(path.join(project, 'raw', 'a.md'), 'One\nTwo\nThree\n');
    const info = JSON.parse((await fs.readFile(path.join(project, 'idea-miner.json'), 'utf8')));
    await command('project', ['settings', project], JSON.stringify({ ...info.config, focus: 'Focus', model: 'fake' }));
    await command('extract', [project], '', env);
    await new Promise(resolve => server.close(resolve));
    const { findings } = JSON.parse(await command('findings', [project]));
    assert.equal(findings.length, 2);
    const [first, second] = findings;
    const reorder = ids => command('point-order', [project], JSON.stringify({ ids }));
    await assert.rejects(reorder([first.id, first.id]), /every current ID once/);
    await assert.rejects(reorder([second.id]), /every current ID once/);
    await assert.rejects(reorder([second.id, 'stale']), /every current ID once/);
    assert.deepEqual(JSON.parse(await command('findings', [project])).findings.map(item => item.id), [first.id, second.id]);
    await reorder([second.id, first.id]);
    assert.deepEqual(JSON.parse(await command('findings', [project])).findings.map(item => item.id), [second.id, first.id]);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(project, 'findings', 'point-order.json'), 'utf8')), [second.id, first.id]);
    const module = async (action, update = {}) => JSON.parse(await command('modules', [action, project], JSON.stringify(update)));
    assert.deepEqual((await module('list')).modules, []);
    const created = (await module('create', { name: 'Core', description: 'Main architecture' })).modules[0];
    assert.ok(created.id);
    assert.deepEqual((await module('list')).modules, [created]);
    assert.equal(JSON.parse(await fs.readFile(path.join(project, 'idea-miner.json'), 'utf8')).config.model, 'fake');
    const updated = (await module('update', { id: created.id, name: 'Renamed', description: 'Changed description' })).modules[0];
    assert.equal(updated.id, created.id);
    const other = (await module('create', { name: 'Other', description: 'Elsewhere' })).modules[1];
    assert.deepEqual((await module('reorder', { ids: [other.id, created.id] })).modules.map(item => item.id), [other.id, created.id]);
    await assert.rejects(module('reorder', { ids: [other.id, other.id] }), /every current ID/);
    const review = (finding, changes = {}) => ({ id: finding.id, statement: finding.statement, tags: finding.tags.join(', '), kind: finding.kind, status: 'pending', duplicateOf: '', conflictNote: '', ...changes });
    await assert.rejects(command('review', [project], JSON.stringify(review(first, { status: 'approved', moduleId: 'stale' }))), /Module ID is stale/);
    await command('review', [project], JSON.stringify(review(first, { statement: 'Reviewed first.', status: 'approved', moduleId: created.id })));
    await assert.rejects(command('review', [project], JSON.stringify(review(second, { status: 'approved', moduleId: other.id, duplicateOf: first.id }))), /canonical point/);
    await command('review', [project], JSON.stringify(review(second, { status: 'approved', moduleId: created.id, duplicateOf: first.id })));
    await assert.rejects(command('review', [project], JSON.stringify(review(first, { status: 'rejected' }))), /Redirect duplicate links/);
    await assert.rejects(command('review', [project], JSON.stringify(review(first, { status: 'approved', moduleId: created.id, duplicateOf: second.id }))), /cycle/);
    await command('review', [project], JSON.stringify(review(second, { status: 'rejected' })));
    let state = JSON.parse(await command('findings', [project]));
    assert.equal(state.reviews[second.id].status, 'rejected');
    assert.equal(state.reviews[second.id].moduleId, '');
    await command('review', [project], JSON.stringify(review(second)));
    state = JSON.parse(await command('findings', [project]));
    assert.equal(state.reviews[second.id].status, 'pending');
    assert.equal(state.reviews[second.id].moduleId, '');
    await module('delete', { id: created.id });
    state = JSON.parse(await command('findings', [project]));
    assert.equal(state.reviews[first.id].status, 'pending');
    assert.equal(state.reviews[first.id].moduleId, '');
    assert.equal(state.reviews[first.id].statement, 'Reviewed first.');
    await command('project', ['reset', project]);
    assert.deepEqual((await module('list')).modules.map(item => item.id), [other.id]);
    assert.deepEqual(JSON.parse(await command('findings', [project])).reviews, {});
    await assert.rejects(fs.access(path.join(project, 'findings', 'point-order.json')));
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(parent, { recursive: true, force: true });
  }
});
