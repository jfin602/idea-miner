import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceLines, speakersFor, planExcerpts, numberedExcerpt, validateResponse, compileDocument } from '../public/core.mjs';

test('plans line-bound excerpts and labels transcript speakers', () => {
  const lines = sourceLines('## User\r\nA' + 'x'.repeat(980) + '\r\n## Assistant\r\nB' + 'y'.repeat(600) + '\r\n');
  const speakers = speakersFor(lines);
  assert.deepEqual(planExcerpts(lines, 1000), [{ first: 1, last: 2 }, { first: 3, last: 4 }]);
  assert.equal(speakers[1], 'User');
  assert.equal(speakers[3], 'Assistant');
  assert.match(numberedExcerpt(lines, speakers, 3, 4).text, /L2 \[User\]/);
});

test('validates exact path, assigned lines, and speaker', () => {
  const speakers = ['User', 'User', 'Assistant'];
  const finding = path => JSON.stringify({ findings: [{ statement: 'A supported point', tags: ['Architecture'], kind: 'proposal', citations: [{ path, start: 2, end: 2, speaker: 'User' }] }] });
  assert.deepEqual(validateResponse(finding('raw/a.md'), 'raw/a.md', 2, 3, speakers).findings[0].issues, []);
  assert.match(validateResponse(finding('transcript.md'), 'raw/a.md', 2, 3, speakers).findings[0].issues.join(' '), /path/);
  assert.match(validateResponse(finding('raw/a.md'), 'raw/a.md', 3, 3, speakers).findings[0].issues.join(' '), /outside/);
  const wrongSpeaker = finding('raw/a.md').replace('"speaker":"User"', '"speaker":"Assistant"');
  assert.match(validateResponse(wrongSpeaker, 'raw/a.md', 2, 3, speakers).findings[0].issues.join(' '), /speaker/);
  assert.equal(validateResponse('```json\n{"findings":[]}\n```', 'raw/a.md', 1, 3, speakers).issues.length, 0);
  assert.match(validateResponse('{ nope', 'raw/a.md', 1, 3, speakers).issues.join(' '), /not valid JSON/);
  assert.deepEqual(validateResponse('{"findings":[],"issues":"untrusted"}', 'raw/a.md', 1, 3, speakers).issues, []);
});

test('parses compact findings while retaining citation checks and malformed lines', () => {
  const speakers = ['User', 'User', 'Assistant', 'Assistant'];
  const valid = validateResponse('```text\n- P | L1-L2, L3 | Architecture, Provenance | Keep source | references.\n```', 'raw/a.md', 1, 4, speakers);
  assert.deepEqual(valid.issues, []);
  assert.equal(valid.findings[0].statement, 'Keep source | references.');
  assert.deepEqual(valid.findings[0].tags, ['Architecture', 'Provenance']);
  assert.deepEqual(valid.findings[0].citations, [
    { path: 'raw/a.md', start: 1, end: 2, speaker: 'User' },
    { path: 'raw/a.md', start: 3, end: 3, speaker: 'Assistant' }
  ]);
  assert.deepEqual(validateResponse('NONE', 'raw/a.md', 1, 4, speakers), { findings: [], issues: [] });
  assert.match(validateResponse('P|2-3|Architecture|Mixed speakers.', 'raw/a.md', 1, 4, speakers).findings[0].issues.join(' '), /speaker/);
  assert.match(validateResponse('P|1|Architecture|Outside.', 'raw/a.md', 2, 4, speakers).findings[0].issues.join(' '), /outside/);
  const partial = validateResponse('P|2|Architecture|Valid.\nUnstructured line.', 'raw/a.md', 1, 4, speakers);
  assert.equal(partial.findings.length, 1);
  assert.match(partial.issues.join(' '), /kind\|lines\|tags\|statement/);
  assert.match(validateResponse('P|oops|Architecture|Bad range.', 'raw/a.md', 1, 4, speakers).findings[0].issues.join(' '), /invalid citation range/);
  assert.match(validateResponse('P|2|Architecture|One.\nP|2|Architecture|Two.', 'raw/a.md', 1, 4, speakers, 1).issues.join(' '), /More than 1/);
});

test('reviewed duplicate points retain both citations in the document', () => {
  const findings = [
    { id: 'a', statement: 'Shared point', kind: 'general idea', tags: ['State'], citations: [{ path: 'raw/a.md', start: 1, end: 2, speaker: 'Source' }], issues: [] },
    { id: 'b', statement: 'Same point', kind: 'general idea', tags: ['State'], citations: [{ path: 'raw/b.md', start: 4, end: 5, speaker: 'Source' }], issues: [] }
  ];
  const document = compileDocument('Example', findings, { a: { status: 'approved' }, b: { status: 'approved', duplicateOf: 'a', conflictNote: 'Source B differs on timing.' } });
  assert.match(document, /raw\/a\.md:L1-L2/);
  assert.match(document, /raw\/b\.md:L4-L5/);
  assert.match(document, /Disagreement: Source B differs on timing/);
  assert.match(document, /Merged points: 1/);
});
