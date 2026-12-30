import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { compileDocument } from '../public/core.mjs';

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

test('module document orders canonical groups, retains merged citations, and rejects invalid approvals', () => {
  const citation = (path, start) => ({ path, start, end: start, speaker: 'Source' });
  const findings = [
    { id: 'a', statement: 'Alpha', kind: 'proposal', tags: ['Tag'], citations: [citation('raw/a.md', 1)], issues: [] },
    { id: 'b', statement: 'Beta', kind: 'proposal', tags: ['Tag'], citations: [citation('raw/b.md', 2)], issues: [] },
    { id: 'c', statement: 'Gamma', kind: 'proposal', tags: ['Tag'], citations: [citation('raw/c.md', 3)], issues: [] },
    { id: 'd', statement: 'Unassigned', kind: 'proposal', tags: ['Tag'], citations: [citation('raw/d.md', 4)], issues: [] }
  ];
  const modules = [{ id: 'second', name: 'Second' }, { id: 'empty', name: 'Empty' }, { id: 'first', name: 'First' }];
  const reviews = { a: { status: 'approved', moduleId: 'first', statement: 'Reviewed alpha' }, b: { status: 'approved', moduleId: 'second' },
    c: { status: 'approved', moduleId: 'first', duplicateOf: 'a', conflictNote: 'Different timing.' }, d: { status: 'pending' } };
  const text = compileDocument('Fixture', findings, reviews, modules);
  assert.ok(text.indexOf('## Second') < text.indexOf('## First'));
  assert.doesNotMatch(text, /## Empty/);
  assert.match(text, /raw\/a\.md:L1-L1/);
  assert.match(text, /raw\/c\.md:L3-L3/);
  assert.match(text, /Disagreement: Different timing/);
  assert.doesNotMatch(text, /Unassigned|raw\/d\.md/);
  assert.equal((text.match(/Reviewed alpha/g) || []).length, 1);
  assert.throws(() => compileDocument('Fixture', findings, { ...reviews, a: { ...reviews.a, moduleId: '' } }, modules), /needs a current module/);
  assert.throws(() => compileDocument('Fixture', findings, { ...reviews, c: { ...reviews.c, moduleId: 'second' } }, modules), /canonical module/);
  assert.throws(() => compileDocument('Fixture', findings, { ...reviews, a: { ...reviews.a, duplicateOf: 'c' } }, modules), /Duplicate cycle/);
  assert.throws(() => compileDocument('Fixture', [{ ...findings[0], issues: ['Bad citation'] }, ...findings.slice(1)], reviews, modules), /invalid citations/);
  assert.match(compileDocument('Fixture', findings, { a: { status: 'approved' } }), /## Tag/);
});

test('fake-model suggestions compare across the 40-point boundary and apply explicitly', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-miner-r3-'));
  let invalidModelReply = false;
  let failCrossComparison = false;
  let sawReviewedTextAndTags = false;
  const server = http.createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: [{ id: 'fake' }] }));
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const user = body.messages[1].content;
    if (user.includes('Assigned lines:')) {
      const first = user.includes('raw/a.md') ? 1 : user.includes('raw/b.md') ? 21 : 41;
      const count = first === 41 ? 1 : 20;
      return response.end(JSON.stringify({ choices: [{ message: { content: Array.from({ length: count }, (_, index) => `P|${index + 1}|Tag|Point ${first + index}.`).join('\n') } }] }));
    }
    const requestData = JSON.parse(user);
    const points = requestData.findings;
    if (points.some(item => item.statement === 'Edited point 21.' && item.tags === 'Edited, Tag')) sawReviewedTextAndTags = true;
    const placements = requestData.mode === 'within' ? points.filter(item => [1, 21, 41].some(number => item.statement === `Point ${number}.`)).map(item => ({ id: item.id, moduleId: requestData.modules[0].id })) : [];
    const p40 = points.find(item => item.statement === 'Point 40.');
    const p41 = points.find(item => item.statement === 'Point 41.');
    if (failCrossComparison && requestData.mode === 'cross' && p40 && p41) { response.statusCode = 503; return response.end('{}'); }
    const duplicates = p40 && p41 ? [{ id: p40.id, duplicateOf: p41.id, conflictNote: 'Different timing.' }] : [];
    if (invalidModelReply) placements.push({ id: 'invented', moduleId: requestData.modules[0].id });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ placements, duplicates }) } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, LM_STUDIO_URL: `http://127.0.0.1:${server.address().port}/v1` };
  const cli = (name, args, input = '') => command(name, args, input, env);
  try {
    const created = JSON.parse(await cli('project', ['create', parent, 'study']));
    const project = created.path;
    for (const name of ['a', 'b', 'c']) await fs.writeFile(path.join(project, 'raw', `${name}.md`), `${Array.from({ length: name === 'c' ? 1 : 20 }, (_, i) => `Line ${i + 1}`).join('\n')}\n`);
    await cli('project', ['settings', project], JSON.stringify({ ...created.info.config, focus: 'Architecture', model: 'fake', pointLimit: 20 }));
    await cli('extract', [project]);
    const findings = JSON.parse(await cli('findings', [project])).findings;
    assert.equal(findings.length, 41);
    const point = number => findings.find(item => item.statement === `Point ${number}.`);
    const firstModule = JSON.parse(await cli('modules', ['create', project], JSON.stringify({ name: 'First', description: 'Primary section' }))).modules[0];
    const secondModule = JSON.parse(await cli('modules', ['create', project], JSON.stringify({ name: 'Second', description: 'Other section' }))).modules[1];
    const output = JSON.parse(await cli('suggest', [project]));
    assert.deepEqual(output.coverage, { comparedBatches: 6, totalBatches: 6, uncoveredFindingIds: [] });
    assert.equal(output.suggestions.filter(item => item.type === 'placement').length, 3);
    const pair = output.suggestions.find(item => item.type === 'duplicate' && item.id === point(40).id && item.duplicateOf === point(41).id);
    assert.ok(pair, 'points 40 and 41 are compared across the batch boundary');
    assert.deepEqual(JSON.parse(await cli('findings', [project])).reviews, {});
    await cli('apply-suggestion', [project], JSON.stringify(pair));
    await assert.rejects(cli('apply-suggestion', [project], JSON.stringify(pair)), /Suggestion is stale/);
    let reviews = JSON.parse(await cli('findings', [project])).reviews;
    assert.equal(reviews[point(40).id].status, 'pending');
    assert.equal(reviews[point(40).id].duplicateOf, point(41).id);
    const p41Placement = output.suggestions.find(item => item.type === 'placement' && item.id === point(41).id);
    await cli('apply-suggestion', [project], JSON.stringify(p41Placement));
    reviews = JSON.parse(await cli('findings', [project])).reviews;
    assert.equal(reviews[point(41).id].status, 'approved');
    assert.equal(reviews[point(41).id].statement, point(41).statement);
    assert.equal(reviews[point(41).id].tags, 'Tag');
    const review = (finding, changes) => ({ id: finding.id, statement: finding.statement, tags: 'Tag', kind: finding.kind, status: 'approved', moduleId: firstModule.id, duplicateOf: '', conflictNote: '', ...changes });
    await cli('review', [project], JSON.stringify(review(point(40), { duplicateOf: point(41).id, conflictNote: 'Different timing.' })));
    await cli('review', [project], JSON.stringify(review(point(1), { moduleId: secondModule.id })));
    const document = JSON.parse(await cli('document', [project]));
    assert.ok(document.text.indexOf('## First') < document.text.indexOf('## Second'));
    assert.match(document.text, /Point 41\./);
    assert.match(document.text, /raw\/b\.md:L20-L20/);
    assert.match(document.text, /raw\/c\.md:L1-L1/);
    assert.match(document.text, /Different timing/);
    assert.doesNotMatch(document.text, /Point 2\./);
    const p21Placement = output.suggestions.find(item => item.type === 'placement' && item.id === point(21).id);
    await cli('review', [project], JSON.stringify(review(point(21), { statement: 'Edited point 21.', tags: 'Edited, Tag', status: 'pending', moduleId: '' })));
    await assert.rejects(cli('apply-suggestion', [project], JSON.stringify(p21Placement)), /Suggestion is stale/);
    await assert.rejects(cli('apply-suggestion', [project], JSON.stringify({ ...p21Placement, moduleId: 'stale' })), /stale module/);
    failCrossComparison = true;
    const incomplete = JSON.parse(await cli('suggest', [project]));
    assert.equal(incomplete.coverage.comparedBatches, 5);
    assert.ok(incomplete.coverage.uncoveredFindingIds.includes(point(40).id));
    assert.ok(incomplete.coverage.uncoveredFindingIds.includes(point(41).id));
    assert.equal(sawReviewedTextAndTags, true);
    failCrossComparison = false;
    invalidModelReply = true;
    await assert.rejects(cli('suggest', [project]), /invalid placement suggestion/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(parent, { recursive: true, force: true });
  }
});
