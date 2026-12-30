const $ = id => document.getElementById(id);
const element = (tag, className = '', text = '') => {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
};
let project = null;
let findings = [];
let reviews = {};
let savedPoints = [];
let savedReviews = {};
let savedEmptyExcerpts = 0;
let extraction = null;
const initialProgress = document.querySelector('.progress-panel').cloneNode(true);
const modelStages = ['processing', 'reasoning', 'generating'];

function setModelStage(stage) {
  for (const name of modelStages) {
    const node = $(`model-step-${name}`);
    if (stage === 'reset') node.dataset.state = 'waiting';
    else if (name === stage) node.dataset.state = 'active';
    else if (node.dataset.state === 'active') node.dataset.state = 'done';
  }
  if (stage !== 'reset') $('model-phase').textContent = stage[0].toUpperCase() + stage.slice(1);
}
function stopModelStage(state = 'done') {
  for (const name of modelStages) {
    const node = $(`model-step-${name}`);
    if (node.dataset.state === 'active') node.dataset.state = state;
  }
}
function consoleLineClass(line) {
  if (line.startsWith('=== ')) return 'console-file';
  if (line.startsWith('--- Excerpt ')) return 'console-excerpt';
  if (/^(?:Extracting |Saved |Reused |Using saved split |Split )/.test(line)) return 'console-status';
  if (line.startsWith('Model tokens:')) return 'console-meta';
  if (/^(?:Error:|LM Studio returned |Extraction paused:)/.test(line)) return 'console-error';
  return '';
}
function consoleLineNode(line, complete = false) {
  let node;
  if (/^[DPI]\|/.test(line)) {
    node = element('span', 'console-point');
    const fields = line.split('|');
    const colors = { D: 'console-kind-decision', P: 'console-kind-proposal', I: 'console-kind-idea' };
    for (let index = 0; index < Math.min(fields.length, 4); index++) {
      const value = index === 3 ? fields.slice(3).join('|') : fields[index];
      const className = [colors[fields[0]], 'console-citation', 'console-tags', 'console-statement'][index];
      node.append(element('span', className, value));
      if (index < fields.length - 1 && index < 3) node.append(element('span', 'console-separator', '|'));
    }
  } else node = element('span', consoleLineClass(line), line);
  if (complete) node.append(document.createTextNode('\n'));
  return node;
}
function showModelRate(tokensPerSecond, label) {
  if (!Number.isFinite(tokensPerSecond) || tokensPerSecond < 0) return;
  const rate = $('model-rate');
  rate.textContent = `${label === 'estimated' ? '~' : ''}${tokensPerSecond.toFixed(1)} ${label}`;
  rate.style.color = `hsl(${Math.min(tokensPerSecond, 30) * 4} 85% 65%)`;
}
function clearModelRate() {
  const rate = $('model-rate');
  rate.textContent = '—';
  rate.style.removeProperty('color');
}

function notice(message) { $('notice').textContent = message; $('notice').hidden = !message; }
async function api(url, body) {
  const response = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (response.status === 204) return null;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result;
}
async function run(action) { try { await action(); } catch (error) { if (error.name !== 'AbortError') notice(error.message); } }
function projectQuery() { return `?project=${encodeURIComponent(project.path)}`; }
function step(name) {
  for (const item of ['extract', 'review', 'database', 'document']) {
    $(`${item}-panel`).hidden = item !== name;
    $(`show-${item}`).classList.toggle('active', item === name);
    if (item === name) $(`show-${item}`).setAttribute('aria-current', 'step');
    else $(`show-${item}`).removeAttribute('aria-current');
  }
}
async function recentProjects() {
  const { projects } = await api('/api/projects/recent');
  const list = $('recent-projects');
  list.replaceChildren();
  for (const item of projects) {
    const button = element('button', 'recent-project');
    button.type = 'button';
    button.append(element('strong', '', item.name), element('span', '', item.path));
    button.addEventListener('click', () => run(() => openProject(item.path)));
    list.append(button);
  }
  if (!projects.length) list.append(element('p', 'muted', 'No recent projects yet.'));
}
async function openProject(path) {
  project = await api('/api/projects/open', { project: path });
  clearProjectDisplay();
  $('project-title').textContent = project.info.name;
  $('project-path').textContent = `Project folder: ${project.path}`;
  $('raw-path').textContent = `Raw folder: ${project.path}/raw`;
  const config = project.info.config;
  $('focus').value = config.focus;
  $('system-prompt').value = config.prompt;
  $('chunk-size').value = config.chunkSize;
  $('point-limit').value = config.pointLimit;
  await Promise.all([refreshSources(), refreshModels(), loadFindings(), loadSavedPoints(), recentProjects()]);
  $('project-select').hidden = true;
  $('workspace').hidden = false;
  step('extract');
  notice('');
}
async function chooseDirectory(purpose) {
  return (await api('/api/pick-directory', { purpose }))?.path;
}
async function createProject(event) {
  event.preventDefault();
  const name = $('project-name').value.trim();
  if (!name) throw new Error('Enter a project name.');
  const parent = await chooseDirectory('parent');
  if (!parent) return;
  const created = await api('/api/projects/create', { parent, name });
  await openProject(created.path);
}
async function browseProject() {
  const path = await chooseDirectory('project');
  if (path) await openProject(path);
}
function clearProjectDisplay() {
  document.querySelector('.progress-panel').replaceWith(initialProgress.cloneNode(true));
  $('model').value = '';
  $('model-output').textContent = 'No model output yet.';
  $('review-status').textContent = '';
  $('suggestions').replaceChildren();
  $('suggestions').hidden = true;
  $('document-status').textContent = '';
  $('document-preview').textContent = '';
  $('saved-search').value = '';
  $('saved-filter').value = 'all';
}
async function resetProject() {
  if (extraction) throw new Error('Stop extraction before resetting this project.');
  if (!window.confirm(`Are you sure you want to reset "${project.info.name}"?\n\nThis clears saved excerpts, findings, reviews, and the generated document. Settings and everything in raw/ will stay.`)) return;
  await api('/api/projects/reset', { project: project.path });
  clearProjectDisplay();
  await Promise.all([loadFindings(), loadSavedPoints(), refreshSources()]);
  step('extract');
  notice('Project reset. Settings and raw files were kept.');
}
async function deleteProject() {
  const path = await chooseDirectory('delete');
  if (!path) return;
  const selected = await api('/api/projects/inspect', { project: path });
  if (!window.confirm(`Are you sure you want to delete "${selected.info.name}"?\n\nThe entire project directory will be permanently removed, including raw files and settings:\n${selected.path}`)) return;
  await api('/api/projects/delete', { project: selected.path });
  await recentProjects();
  notice(`Deleted ${selected.path}`);
}
async function refreshSources() {
  const { sources } = await api(`/api/sources${projectQuery()}`);
  $('source-count').textContent = `${sources.length} file${sources.length === 1 ? '' : 's'}`;
  const ready = sources.some(source => source.lines > 0);
  $('source-summary').textContent = ready ? 'Markdown sources ready.' : 'Add a nonempty .md file to raw/, then refresh.';
  $('start-extraction').disabled = !ready || !!extraction;
  $('source-list').replaceChildren(...sources.map(source => element('li', '', `${source.path} · ${source.lines} lines`)));
  return sources;
}
async function refreshModels() {
  const select = $('model');
  const preferred = select.value || project.info.config.model;
  select.replaceChildren(new Option('Select a model…', ''));
  try {
    const { models } = await api('/api/models');
    for (const model of models) select.add(new Option(model, model));
    if (models.includes(preferred)) select.value = preferred;
    $('model-status').textContent = `${models.length} model${models.length === 1 ? '' : 's'} returned by LM Studio.`;
  } catch (error) { $('model-status').textContent = error.message; }
}
async function saveSettings(event) {
  event?.preventDefault();
  if (extraction) throw new Error('Stop extraction before changing settings.');
  const config = {
    focus: $('focus').value.trim(), prompt: $('system-prompt').value.trim(), model: $('model').value,
    chunkSize: Number($('chunk-size').value), pointLimit: Number($('point-limit').value)
  };
  if (!config.focus || !config.prompt.includes('{{focus}}')) throw new Error('Add a project focus and keep {{focus}} in the prompt.');
  project = await api('/api/projects/settings', { project: project.path, config });
  await loadFindings();
  notice('Settings saved in the project directory.');
}
async function startExtraction() {
  if (extraction) return;
  const sources = await refreshSources();
  if (!sources.some(source => source.lines > 0)) throw new Error('Add a nonempty .md file to raw/ before starting extraction.');
  await saveSettings();
  if (!$('model').value) throw new Error('Select a model returned by LM Studio.');
  extraction = new AbortController();
  $('start-extraction').disabled = true;
  $('stop-extraction').disabled = false;
  const outputLog = $('model-output');
  let outputPending = element('span');
  outputLog.replaceChildren(outputPending);
  let outputBuffer = '';
  let excerptSeen = false;
  const appendConsole = chunk => {
    outputBuffer += chunk;
    const lines = outputBuffer.split('\n');
    outputBuffer = lines.pop();
    const completed = document.createDocumentFragment();
    for (const line of lines) {
      if (line.startsWith('--- Excerpt ')) {
        if (excerptSeen) completed.append(document.createTextNode('\n'));
        excerptSeen = true;
      }
      completed.append(consoleLineNode(line, true));
    }
    outputPending.before(completed);
    const nextPending = consoleLineNode(outputBuffer);
    outputPending.replaceWith(nextPending);
    outputPending = nextPending;
  };
  $('model-phase').textContent = 'Starting';
  setModelStage('reset');
  clearModelRate();
  let scrollQueued = false;
  const filesPlanned = sources.length;
  let filesComplete = 0;
  let excerptsPlanned = 0;
  let excerptsComplete = 0;
  let pointsSaved = findings.length;
  let pointsDiscovered = pointsSaved;
  let currentFile = '';
  let currentExcerpt = '';
  let pointFrames = Promise.resolve();
  let pendingDiscoveryPaint = false;
  const updateFiles = () => {
    $('file-progress-count').textContent = `${filesComplete} / ${filesPlanned} complete`;
    $('file-progress-fill').style.width = `${filesPlanned ? filesComplete / filesPlanned * 100 : 0}%`;
    $('file-progress-track').setAttribute('aria-valuemax', String(Math.max(filesPlanned, 1)));
    $('file-progress-track').setAttribute('aria-valuenow', String(filesComplete));
    $('file-progress-label').textContent = currentFile ? `Current file: ${currentFile}` : 'Starting extraction…';
  };
  const updateExcerpts = () => {
    $('excerpt-progress-count').textContent = `${excerptsComplete} / ${excerptsPlanned} complete`;
    $('excerpt-progress-fill').style.width = `${excerptsPlanned ? excerptsComplete / excerptsPlanned * 100 : 0}%`;
    $('excerpt-progress-track').setAttribute('aria-valuemax', String(Math.max(excerptsPlanned, 1)));
    $('excerpt-progress-track').setAttribute('aria-valuenow', String(excerptsComplete));
    $('excerpt-progress-label').textContent = currentExcerpt ? `Current excerpt: ${currentExcerpt}` :
      currentFile ? `Planning excerpts in ${currentFile}` : 'Starting extraction…';
  };
  const updatePoints = () => {
    $('point-progress-count').textContent = `${pointsSaved} / ${pointsDiscovered} saved`;
    $('point-progress-fill').style.width = `${pointsDiscovered ? pointsSaved / pointsDiscovered * 100 : 100}%`;
    $('point-progress-track').setAttribute('aria-valuemax', String(Math.max(pointsDiscovered, 1)));
    $('point-progress-track').setAttribute('aria-valuenow', String(pointsDiscovered ? pointsSaved : 1));
    $('point-progress-track').setAttribute('aria-valuetext', pointsDiscovered ? `${pointsSaved} of ${pointsDiscovered} discovered data points saved` : 'No data points discovered yet');
    const pending = pointsDiscovered - pointsSaved;
    $('point-progress-label').textContent = pending ? `${pending} new point${pending === 1 ? '' : 's'} awaiting save.` :
      pointsSaved ? 'All discovered points saved.' : 'Waiting for data points from the model.';
  };
  updateFiles();
  updateExcerpts();
  updatePoints();
  try {
    const response = await fetch('/api/extract', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: project.path }), signal: extraction.signal });
    if (!response.ok) throw new Error((await response.json()).error);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '', failed = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.type === 'done') { failed = event.value !== 0; continue; }
        if (event.type === 'progress') {
          const { kind, count = 1, path, first, last } = event.value;
          if (kind === 'file-start') { currentFile = path; updateFiles(); updateExcerpts(); }
          if (kind === 'file-complete') { filesComplete += count; currentFile = ''; updateFiles(); updateExcerpts(); }
          if (kind === 'excerpt-planned' || kind === 'excerpt-split') { excerptsPlanned += count; currentExcerpt = ''; updateExcerpts(); }
          if (kind === 'excerpt-start') { currentExcerpt = `${path}:L${first}-L${last}`; $('model-phase').textContent = 'Checking excerpt'; setModelStage('reset'); clearModelRate(); updateExcerpts(); }
          if (kind === 'excerpt-complete') { excerptsComplete += count; currentExcerpt = ''; updateExcerpts(); }
          if (kind === 'model-processing') setModelStage('processing');
          if (kind === 'model-reasoning') setModelStage('reasoning');
          if (kind === 'model-generating') setModelStage('generating');
          if (kind === 'model-rate') showModelRate(event.value.tokensPerSecond, 'estimated');
          if (kind === 'model-complete') {
            stopModelStage();
            $('model-phase').textContent = 'Saving excerpt';
            const { completionTokens, elapsedMs } = event.value;
            if (completionTokens !== null && elapsedMs > 0) showModelRate(completionTokens / (elapsedMs / 1000), 'average');
          }
          if (kind === 'model-failed') { stopModelStage('failed'); $('model-phase').textContent = 'Model error'; }
          if (kind === 'point-discovered' || kind === 'points-adjusted') {
            pointsDiscovered = Math.max(pointsSaved, pointsDiscovered + count);
            updatePoints();
            if (count > 0) pendingDiscoveryPaint = true;
          }
          if (kind === 'point-saved') {
            pointFrames = pointFrames.then(() => new Promise(resolve => {
              const advance = () => { pointsSaved = Math.min(pointsDiscovered, pointsSaved + count); updatePoints(); resolve(); };
              if (document.hidden) advance();
              else if (pendingDiscoveryPaint) {
                pendingDiscoveryPaint = false;
                requestAnimationFrame(() => requestAnimationFrame(advance));
              } else requestAnimationFrame(advance);
            }));
          }
          continue;
        }
        appendConsole(event.value);
        if (!scrollQueued) {
          scrollQueued = true;
          requestAnimationFrame(() => { outputLog.scrollTop = outputLog.scrollHeight; scrollQueued = false; });
        }
      }
    }
    await pointFrames;
    if (failed) throw new Error('The current excerpt failed. Read the output, then resume.');
    $('file-progress-label').textContent = 'All files complete.';
    $('excerpt-progress-label').textContent = 'All excerpts complete.';
    $('model-phase').textContent = 'Complete';
    notice('Extraction complete. Review the saved findings and failures.');
    step('review');
  } catch (error) {
    const state = error.name === 'AbortError' ? 'Stopped' : 'Paused';
    if (currentFile) $('file-progress-label').textContent = `${state} at: ${currentFile}`;
    if (currentExcerpt || currentFile) $('excerpt-progress-label').textContent = `${state} at: ${currentExcerpt || currentFile}`;
    $('model-phase').textContent = state;
    stopModelStage('failed');
    notice(error.name === 'AbortError' ? 'Extraction stopped. Completed excerpts are saved; Start resumes them.' : `Extraction paused: ${error.message}`);
  } finally {
    extraction = null;
    $('stop-extraction').disabled = true;
    await Promise.all([refreshSources(), loadFindings()]);
    await pointFrames;
    pointsSaved = findings.length;
    pointsDiscovered = pointsSaved;
    updatePoints();
  }
}
async function loadFindings() {
  const result = await api(`/api/findings${projectQuery()}`);
  findings = result.findings;
  reviews = result.reviews;
  renderFindings(result.issues);
}
async function loadSavedPoints() {
  const result = await api(`/api/saved-points${projectQuery()}`);
  savedPoints = result.points;
  savedReviews = result.reviews;
  savedEmptyExcerpts = result.emptyExcerptCount;
  $('saved-count').textContent = `${savedPoints.length} point${savedPoints.length === 1 ? '' : 's'}`;
  renderSavedPoints();
}
function renderSavedPoints() {
  const container = $('saved-points');
  container.replaceChildren();
  const query = $('saved-search').value.trim().toLocaleLowerCase();
  const filter = $('saved-filter').value;
  const visible = savedPoints.filter(point => {
    const review = savedReviews[point.id] || {};
    const status = review.status || 'pending';
    const invalid = point.issues?.length;
    if (filter === 'current' && !point.current || filter === 'historical' && point.current ||
        filter === 'invalid' && !invalid || ['approved', 'pending', 'rejected'].includes(filter) && status !== filter) return false;
    const searchable = [point.statement, review.statement, point.source, point.id, point.focus, review.tags, ...(point.tags || [])].join(' ').toLocaleLowerCase();
    return searchable.includes(query);
  });
  $('saved-summary').textContent = `Showing ${visible.length} of ${savedPoints.length} saved points.${savedEmptyExcerpts ? ` ${savedEmptyExcerpts} excerpt${savedEmptyExcerpts === 1 ? '' : 's'} saved with no points.` : ''}`;
  for (const point of visible) {
    const review = savedReviews[point.id] || {};
    const card = element('article', 'saved-point');
    const head = element('div', 'saved-point-head');
    head.append(element('span', 'saved-location', `${point.source}:L${point.first}-L${point.last} · #${point.rank}`));
    const badges = element('div', 'saved-badges');
    badges.append(element('span', `status-pill ${review.status || 'pending'}`, review.status || 'pending'));
    badges.append(element('span', `status-pill ${point.current ? 'current' : 'historical'}`, point.current ? 'Current' : 'Historical'));
    if (point.issues?.length) badges.append(element('span', 'status-pill invalid', 'Invalid'));
    head.append(badges);
    card.append(head, element('h3', 'saved-statement', review.statement || point.statement || 'Untitled point'));
    if (review.statement && review.statement !== point.statement) {
      const original = element('details', 'saved-detail');
      original.append(element('summary', '', 'Original model wording'), element('p', '', point.statement));
      card.append(original);
    }
    const meta = element('p', 'saved-meta', `${review.kind || point.kind || 'Unspecified kind'} · ${review.tags || (point.tags || []).join(', ') || 'No categories'}`);
    card.append(meta);
    for (const issue of point.issues || []) card.append(element('p', 'issue', issue));
    const citations = element('ul', 'saved-citations');
    for (const [index, citation] of (point.citations || []).entries()) {
      const item = element('li');
      item.append(element('span', '', `${citation.path}:L${citation.start}-L${citation.end} (${citation.speaker})`));
      if (point.citationText?.[index]) {
        const evidence = element('details', 'saved-detail');
        evidence.append(element('summary', '', 'Read cited lines'), element('pre', 'output-log', point.citationText[index]));
        item.append(evidence);
      }
      citations.append(item);
    }
    card.append(citations);
    if (review.duplicateOf) card.append(element('p', 'saved-meta', `Duplicate of ${review.duplicateOf}`));
    if (review.conflictNote) card.append(element('p', 'saved-meta', `Disagreement: ${review.conflictNote}`));
    const stored = element('details', 'saved-detail');
    stored.append(element('summary', '', 'Stored record'), element('p', '', `Finding ID: ${point.id}`),
      element('p', '', `Excerpt ID: ${point.excerptId}`), element('p', '', `Extraction status: ${point.extractionStatus}`));
    if (point.focus) stored.append(element('p', '', `Focus: ${point.focus}`));
    if (point.model) stored.append(element('p', '', `Model: ${point.model}`));
    card.append(stored);
    container.append(card);
  }
  if (!visible.length) container.append(element('p', 'muted', savedPoints.length ? 'No points match these filters.' : 'No saved points yet. Extract source files to create them.'));
}
function renderFindings(issues) {
  const container = $('findings');
  container.replaceChildren();
  $('finding-count').textContent = `${findings.length} finding${findings.length === 1 ? '' : 's'} · ${issues.length} failure${issues.length === 1 ? '' : 's'}`;
  for (const issue of issues) {
    const card = element('div', 'finding invalid');
    card.append(element('strong', '', `${issue.source}:L${issue.first}-L${issue.last}`), element('p', 'issue', issue.error));
    if (issue.rawResponse) card.append(element('pre', 'output-log', issue.rawResponse));
    if (issue.status === 'invalid') {
      const label = element('label', '', 'Corrected extraction (kind|lines|tags|statement, or NONE)');
      const corrected = element('textarea');
      corrected.value = issue.correctedResponse || issue.rawResponse;
      label.append(corrected);
      const save = element('button', 'primary', 'Save correction');
      save.type = 'button';
      save.addEventListener('click', () => run(async () => {
        await api('/api/correct', { project: project.path, correction: { id: issue.id, response: corrected.value } });
        await Promise.all([loadFindings(), loadSavedPoints()]);
        notice('Correction saved. The original model reply remains stored.');
      }));
      card.append(label, save);
    }
    container.append(card);
  }
  for (const finding of findings) {
    const review = reviews[finding.id] || {};
    const card = element('article', `finding${finding.issues.length ? ' invalid' : ''}`);
    const head = element('div', 'finding-head');
    head.append(element('strong', '', `${finding.source}:L${finding.first}-L${finding.last} · rank ${finding.rank}`), element('span', 'badge', finding.kind || 'Invalid kind'));
    card.append(head);
    const statement = element('textarea'); statement.value = review.statement ?? finding.statement; statement.setAttribute('aria-label', 'Finding statement'); card.append(statement);
    for (const issue of finding.issues) card.append(element('p', 'issue', issue));
    finding.citations.forEach((citation, index) => {
      card.append(element('p', 'citation', `${citation.path}:L${citation.start}-L${citation.end} (${citation.speaker})`));
      if (finding.citationText[index]) {
        const details = element('details');
        details.append(element('summary', '', 'Read cited lines'), element('pre', 'output-log', finding.citationText[index]));
        card.append(details);
      }
    });
    const fields = element('div', 'finding-fields');
    const tags = labelledInput('Categories (comma separated)', review.tags ?? finding.tags.join(', '));
    const kind = labelledSelect('Kind', ['decision', 'proposal', 'general idea'], review.kind || finding.kind);
    const status = labelledSelect('Review', ['pending', 'approved', 'rejected'], review.status || 'pending');
    if (finding.issues.length) status.input.disabled = true;
    const duplicate = labelledSelect('Duplicate of', [''], review.duplicateOf || '');
    duplicate.input.options[0].textContent = 'Separate point';
    for (const other of findings.filter(item => item.id !== finding.id && !item.issues.length)) duplicate.input.add(new Option(`${other.source}:L${other.first} #${other.rank} · ${other.statement.slice(0, 40)}`, other.id));
    duplicate.input.value = review.duplicateOf || '';
    fields.append(tags.label, kind.label, status.label, duplicate.label);
    card.append(fields);
    const conflict = labelledInput('Disagreement note (optional)', review.conflictNote || '');
    card.append(conflict.label);
    const save = element('button', 'primary', 'Save review');
    save.type = 'button';
    save.addEventListener('click', () => run(async () => {
      const payload = { id: finding.id, statement: statement.value, tags: tags.input.value, kind: kind.input.value,
        status: status.input.value, duplicateOf: duplicate.input.value, conflictNote: conflict.input.value };
      const result = await api('/api/review', { project: project.path, review: payload });
      reviews[finding.id] = result.review;
      notice('Review saved in the project directory.');
    }));
    card.append(save);
    container.append(card);
  }
  if (!findings.length && !issues.length) container.append(element('p', 'muted', 'Extract source files to start review.'));
}
function labelledInput(title, value) {
  const label = element('label', '', title), input = element('input');
  input.value = value; label.append(input); return { label, input };
}
function labelledSelect(title, values, selected) {
  const label = element('label', '', title), input = element('select');
  for (const value of values) input.add(new Option(value, value));
  input.value = selected; label.append(input); return { label, input };
}
async function suggestReview() {
  $('review-status').textContent = 'Asking the model…';
  const { suggestions, crossBatchReviewNeeded } = await api('/api/suggest', { project: project.path });
  const box = $('suggestions'); box.replaceChildren();
  for (const suggestion of suggestions) {
    const row = element('div', 'suggestion');
    row.append(element('p', '', `${suggestion.id.slice(0, 10)}: ${suggestion.tags.join(', ')}${suggestion.duplicateOf ? ` · duplicate of ${suggestion.duplicateOf.slice(0, 10)}` : ''}${suggestion.conflictNote ? ` · ${suggestion.conflictNote}` : ''}`));
    const apply = element('button', '', 'Apply suggestion');
    apply.addEventListener('click', () => run(async () => {
      const finding = findings.find(item => item.id === suggestion.id);
      const review = reviews[finding.id] || {};
      const result = await api('/api/review', { project: project.path, review: {
        id: finding.id, statement: review.statement || finding.statement, tags: suggestion.tags.join(', '), kind: review.kind || finding.kind,
        status: review.status || 'pending', duplicateOf: suggestion.duplicateOf || '', conflictNote: suggestion.conflictNote || ''
      } });
      reviews[finding.id] = result.review;
      row.remove(); renderFindings([]);
    }));
    row.append(apply); box.append(row);
  }
  box.hidden = !suggestions.length;
  $('review-status').textContent = `${suggestions.length} suggestions ready for review.${crossBatchReviewNeeded ? ' Compare findings across batches manually.' : ''}`;
}
async function buildDocument() {
  const result = await api('/api/document', { project: project.path });
  $('document-preview').textContent = result.text;
  $('document-status').textContent = `Saved to ${result.path}`;
}

$('create-form').addEventListener('submit', event => run(() => createProject(event)));
$('browse-project').addEventListener('click', () => run(browseProject));
$('delete-project').addEventListener('click', () => run(deleteProject));
$('reset-project').addEventListener('click', () => run(resetProject));
$('switch-project').addEventListener('click', () => { if (extraction) return notice('Stop extraction before changing projects.'); project = null; $('workspace').hidden = true; $('project-select').hidden = false; notice(''); });
$('refresh-sources').addEventListener('click', () => run(refreshSources));
$('open-raw').addEventListener('click', () => run(async () => {
  const result = await api('/api/projects/open-raw', { project: project.path });
  notice(`Opened ${result.path} in the file explorer.`);
}));
$('refresh-models').addEventListener('click', () => run(refreshModels));
$('settings-form').addEventListener('submit', event => run(() => saveSettings(event)));
$('start-extraction').addEventListener('click', () => run(startExtraction));
$('stop-extraction').addEventListener('click', () => extraction?.abort());
$('suggest-review').addEventListener('click', () => run(suggestReview));
$('saved-search').addEventListener('input', renderSavedPoints);
$('saved-filter').addEventListener('change', renderSavedPoints);
$('refresh-saved').addEventListener('click', () => run(loadSavedPoints));
$('build-document').addEventListener('click', () => run(buildDocument));
for (const name of ['extract', 'review', 'database', 'document']) $(`show-${name}`).addEventListener('click', () => {
  step(name);
  if (name === 'database') run(loadSavedPoints);
});
run(recentProjects);
