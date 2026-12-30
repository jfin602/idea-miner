export function sourceLines(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '' && text.endsWith('\n')) lines.pop();
  return lines.length === 1 && lines[0] === '' ? [] : lines;
}

export function speakersFor(lines) {
  let speaker = 'Source';
  return lines.map(line => {
    const heading = /^## (User|Assistant|System|Developer|Tool)$/.exec(line);
    if (heading) speaker = heading[1];
    return speaker;
  });
}

export function planExcerpts(lines, maxChars) {
  if (!Number.isInteger(maxChars) || maxChars < 1000 || maxChars > 30000) throw new Error('Excerpt size must be 1,000–30,000 characters.');
  const ranges = [];
  let first = 1;
  let size = 0;
  lines.forEach((line, index) => {
    if (line.length + 1 > maxChars) throw new Error(`Line ${index + 1} exceeds the excerpt size. Reflow that source line or increase the limit.`);
    if (size && size + line.length + 1 > maxChars) {
      ranges.push({ first, last: index });
      first = index + 1;
      size = 0;
    }
    size += line.length + 1;
  });
  if (lines.length) ranges.push({ first, last: lines.length });
  return ranges;
}

export function numberedExcerpt(lines, speakers, first, last) {
  const contextStart = Math.max(1, first - 6);
  const text = lines.slice(contextStart - 1, last).map((line, index) => {
    const number = contextStart + index;
    return `L${number} [${speakers[number - 1]}] ${line}`;
  }).join('\n');
  return { contextStart, text };
}

export function parseModelJson(raw) {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return JSON.parse(fenced ? fenced[1] : trimmed);
}

function parseCompactResponse(raw, sourcePath, speakers) {
  const trimmed = raw.trim().replace(/\r\n/g, '\n');
  const fenced = /^```(?:text|md|markdown)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  const lines = (fenced ? fenced[1] : trimmed).split('\n').map((text, index) => ({ text: text.trim(), line: index + 1 })).filter(entry => entry.text);
  if (lines.length === 1 && /^(?:[-*]\s+)?NONE$/i.test(lines[0].text)) return { findings: [] };
  const kinds = { D: 'decision', P: 'proposal', I: 'general idea' };
  const findings = [];
  const issues = [];
  for (const { text, line } of lines) {
    const parts = text.replace(/^(?:[-*]\s+|\d+[.)]\s+)/, '').split('|');
    if (parts.length < 4) {
      issues.push(`Output line ${line} must have kind|lines|tags|statement.`);
      continue;
    }
    const [code, ranges, tags, ...statement] = parts;
    const parseIssues = [];
    const citations = ranges.split(',').map(value => {
      const match = /^L?(\d+)(?:\s*-\s*L?(\d+))?$/i.exec(value.trim());
      if (!match) {
        parseIssues.push(`Output line ${line} has an invalid citation range: ${value.trim() || '(empty)'}.`);
        return {};
      }
      const start = Number(match[1]);
      return { path: sourcePath, start, end: Number(match[2] || match[1]), speaker: speakers[start - 1] || '' };
    });
    const tagList = tags.split(',').map(value => value.trim());
    if (tagList.some(tag => !tag)) parseIssues.push(`Output line ${line} has an empty tag.`);
    findings.push({ statement: statement.join('|').trim(), tags: tagList, kind: kinds[code.trim().toUpperCase()] || '', citations, parseIssues });
  }
  return { findings, issues };
}

export function validateResponse(raw, sourcePath, first, last, speakers, maxPoints = 8) {
  let parsed;
  const body = raw.trim().replace(/^```[^\n]*\n/, '').trimStart();
  const jsonLike = body.startsWith('{') || body.startsWith('[') || /^```json\b/i.test(raw.trim());
  try { parsed = jsonLike ? parseModelJson(raw) : parseCompactResponse(raw, sourcePath, speakers); }
  catch { return { findings: [], issues: ['Model output is not valid JSON.'] }; }
  if (!parsed || !Array.isArray(parsed.findings)) return { findings: [], issues: ['Model output has no findings array.'] };
  const issues = jsonLike ? [] : parsed.issues || [];
  if (!raw.trim()) issues.push('Model output is empty.');
  if (parsed.findings.length > maxPoints) issues.push(`More than ${maxPoints} findings were returned.`);
  const findings = parsed.findings.map((item, index) => {
    const errors = jsonLike ? [] : [...item.parseIssues];
    if (typeof item?.statement !== 'string' || !item.statement.trim()) errors.push('Missing statement.');
    if (!Array.isArray(item?.tags) || !item.tags.length || item.tags.some(tag => typeof tag !== 'string' || !tag.trim())) errors.push('Missing or invalid tags.');
    if (!['decision', 'proposal', 'general idea'].includes(item?.kind)) errors.push('Invalid kind.');
    if (!Array.isArray(item?.citations) || !item.citations.length) errors.push('Missing citations.');
    else for (const citation of item.citations) {
      if (citation?.path !== sourcePath) errors.push('Citation path does not match the source.');
      if (!Number.isInteger(citation?.start) || !Number.isInteger(citation?.end) || citation.start < first || citation.end > last || citation.start > citation.end) errors.push('Citation falls outside the assigned excerpt.');
      else if (!speakers.slice(citation.start - 1, citation.end).every(speaker => speaker === citation.speaker)) errors.push('Citation speaker does not match the source.');
    }
    return {
      statement: typeof item?.statement === 'string' ? item.statement : '',
      tags: Array.isArray(item?.tags) ? item.tags : [],
      kind: typeof item?.kind === 'string' ? item.kind : '',
      citations: Array.isArray(item?.citations) ? item.citations.map(citation => citation && typeof citation === 'object' ? citation : {}) : [],
      rank: index + 1,
      issues: errors
    };
  });
  return { findings, issues };
}

export function compileDocument(name, findings, reviews, modules = []) {
  if (modules.length) {
    const current = new Map(findings.map(finding => [finding.id, finding]));
    const moduleIds = new Set(modules.map(module => module.id));
    for (const finding of findings) {
      const review = reviews[finding.id];
      if (review?.status !== 'approved') continue;
      if (finding.issues.length) throw new Error(`Approved point ${finding.id} has invalid citations.`);
      if (!review.moduleId || !moduleIds.has(review.moduleId)) throw new Error(`Approved point ${finding.id} needs a current module.`);
      const seen = new Set([finding.id]);
      let parent = finding.id;
      while (reviews[parent]?.duplicateOf) {
        const target = reviews[parent].duplicateOf;
        if (seen.has(target)) throw new Error(`Duplicate cycle at ${finding.id}.`);
        seen.add(target);
        const targetFinding = current.get(target);
        if (!targetFinding || targetFinding.issues.length || reviews[target]?.status !== 'approved') throw new Error(`Duplicate target for ${finding.id} is not a current approved point.`);
        if (reviews[target].moduleId !== review.moduleId) throw new Error(`Duplicate point ${finding.id} must use its canonical module.`);
        parent = target;
      }
    }
  }
  const approved = findings.filter(finding => reviews[finding.id]?.status === 'approved' && !finding.issues.length);
  const byId = new Map(approved.map(finding => [finding.id, finding]));
  const groups = new Map();
  for (const finding of approved) {
    const review = reviews[finding.id];
    let parent = finding.id;
    const seen = new Set([parent]);
    while (reviews[parent]?.duplicateOf && byId.has(reviews[parent].duplicateOf) && !seen.has(reviews[parent].duplicateOf)) {
      parent = reviews[parent].duplicateOf;
      seen.add(parent);
    }
    if (reviews[parent]?.duplicateOf && seen.has(reviews[parent].duplicateOf)) parent = finding.id;
    if (!groups.has(parent)) groups.set(parent, { primary: byId.get(parent), citations: [], notes: [] });
    const group = groups.get(parent);
    group.citations.push(...finding.citations);
    if (review.conflictNote?.trim()) group.notes.push(review.conflictNote.trim());
  }
  const byTag = new Map(modules.map(module => [module.id, []]));
  for (const group of groups.values()) {
    const review = reviews[group.primary.id];
    const tag = modules.length ? review.moduleId : review.tags?.split(',').map(value => value.trim()).find(Boolean) || group.primary.tags[0] || 'Other';
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push(group);
  }
  const lines = [`# ${name} — reviewed technical insights`, '', `Approved findings: ${approved.length}. Merged points: ${groups.size}.`, ''];
  for (const [tag, items] of byTag) {
    if (modules.length && !items.length) continue;
    lines.push(`## ${modules.length ? modules.find(module => module.id === tag).name : tag}`, '');
    for (const group of items) {
      const review = reviews[group.primary.id];
      lines.push(`- **${review.kind || group.primary.kind}:** ${review.statement?.trim() || group.primary.statement}`);
      const unique = new Set(group.citations.map(c => `${c.path}:L${c.start}-L${c.end} (${c.speaker})`));
      lines.push(`  - Sources: ${[...unique].join('; ')}`);
      for (const note of group.notes) lines.push(`  - Disagreement: ${note}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
