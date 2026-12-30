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
let modules = [];
let reviewIssues = [];
let draggedPointId = '';
let touchDragOrigin = null;
let pointReorderBusy = false;
const drafts = new Map();
const correctionDrafts = new Map();
const moduleDrafts = new Map();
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

function notice(message, tone = 'warning') { $('notice').textContent = message; $('notice').hidden = !message; $('notice').classList.toggle('success', tone === 'success'); }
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
  if (name === 'review') {
    for (const statement of $('findings').querySelectorAll('textarea')) sizeStatement(statement);
    sizePointGrid();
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
  await loadModules();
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
  drafts.clear();
  correctionDrafts.clear();
  moduleDrafts.clear();
  for (const id of ['modules', 'findings', 'review-failures', 'duplicate-review', 'deleted-points']) $(id).replaceChildren();
}
async function resetProject() {
  if (extraction) throw new Error('Stop extraction before resetting this project.');
  if (!window.confirm(`Are you sure you want to reset "${project.info.name}"?\n\nThis clears saved excerpts, findings, reviews, and the generated document. Settings and everything in raw/ will stay.`)) return;
  await api('/api/projects/reset', { project: project.path });
  clearProjectDisplay();
  await Promise.all([loadModules(), loadSavedPoints(), refreshSources()]);
  await loadFindings();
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
    focus: $('focus').value.trim(), prompt: $('system-prompt').value, model: $('model').value,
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
    notice('Extraction complete. Review the saved findings and failures.', 'success');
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
async function loadModules() {
  modules = (await api(`/api/modules${projectQuery()}`)).modules;
  renderModules();
}
async function loadFindings(skipDraftId = '') {
  const result = await api(`/api/findings${projectQuery()}`);
  findings = result.findings;
  reviews = result.reviews;
  reviewIssues = result.issues;
  renderFindings(skipDraftId);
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
function renderFailures() {
  const container = $('review-failures');
  container.replaceChildren();
  for (const issue of reviewIssues) {
    const card = element('div', 'finding invalid');
    card.dataset.issueId = issue.id;
    card.append(element('strong', '', `${issue.source}:L${issue.first}-L${issue.last}`), element('p', 'issue', issue.error));
    if (issue.rawResponse) card.append(element('pre', 'output-log', issue.rawResponse));
    if (issue.status === 'invalid') {
      const label = element('label', '', 'Corrected extraction (kind|lines|tags|statement, or NONE)');
      const corrected = element('textarea');
      corrected.value = correctionDrafts.get(issue.id) ?? issue.correctedResponse ?? issue.rawResponse;
      label.append(corrected);
      const save = element('button', 'primary', 'Save correction');
      save.type = 'button';
      save.addEventListener('click', () => run(async () => {
        await api('/api/correct', { project: project.path, correction: { id: issue.id, response: corrected.value } });
        correctionDrafts.delete(issue.id);
        await Promise.all([loadFindings(), loadSavedPoints()]);
        notice('Correction saved. The original model reply remains stored.');
      }));
      card.append(label, save);
    }
    container.append(card);
  }
  if (!reviewIssues.length) container.append(element('p', 'muted', 'No parsing failures.'));
}
function saveDrafts(skipId = '') {
  for (const card of document.querySelectorAll('[data-issue-id]')) {
    const text = card.querySelector('textarea');
    if (text) correctionDrafts.set(card.dataset.issueId, text.value);
  }
  for (const card of document.querySelectorAll('[data-point-id]')) {
    const id = card.dataset.pointId;
    if (id !== skipId) drafts.set(id, { ...drafts.get(id), statement: card.querySelector('textarea').value, tags: card.querySelector('input').value, moduleId: card.querySelector('select')?.value ?? '' });
  }
  for (const row of document.querySelectorAll('[data-duplicate-id]')) {
    const id = row.dataset.duplicateId;
    if (id !== skipId) drafts.set(id, { ...drafts.get(id), duplicateOf: row.querySelector('select').value, conflictNote: row.querySelector('input').value });
  }
  if (skipId) drafts.delete(skipId);
}
function sizeStatement(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight + 2}px`;
}
function sizePointGrid() {
  for (const card of $('findings').querySelectorAll('[data-point-id]'))
    card.style.setProperty('--rows', Math.max(1, Math.ceil(card.getBoundingClientRect().height)));
}
const pointSizeObserver = new ResizeObserver(sizePointGrid);
function clearPointDrag() {
  draggedPointId = '';
  touchDragOrigin = null;
  $('findings').classList.remove('drag-reordering');
  for (const card of $('findings').querySelectorAll('.dragging, .drop-target')) {
    card.classList.remove('dragging', 'drop-target');
    card.style.removeProperty('transform');
  }
}
function markPointDrop(card) {
  for (const item of $('findings').querySelectorAll('.drop-target')) item.classList.remove('drop-target');
  card?.classList.add('drop-target');
}
function pointDropTarget(x, y, source) {
  for (const hit of document.elementsFromPoint(x, y)) {
    const card = hit.closest('[data-point-id]');
    if (card && card !== source && $('findings').contains(card)) return card;
  }
  return null;
}
function pointNeighbor(card, cards, key) {
  const source = card.getBoundingClientRect();
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const sign = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
  const start = horizontal ? source.left : source.top;
  const cross = horizontal ? source.top + source.height / 2 : source.left + source.width / 2;
  return cards.filter(other => other !== card).map(other => {
    const rect = other.getBoundingClientRect();
    const primary = sign * ((horizontal ? rect.left : rect.top) - start);
    const secondary = Math.abs((horizontal ? rect.top + rect.height / 2 : rect.left + rect.width / 2) - cross);
    return { other, primary, score: primary + secondary };
  }).filter(item => item.primary > 2).sort((a, b) => a.score - b.score)[0]?.other;
}
async function reorderPointCard(sourceId, targetId) {
  if (pointReorderBusy || sourceId === targetId) return;
  const projectPath = project.path;
  const container = $('findings');
  const cards = [...container.querySelectorAll('[data-point-id]')];
  const source = cards.find(card => card.dataset.pointId === sourceId);
  const target = cards.find(card => card.dataset.pointId === targetId);
  if (!source || !target) return;
  const visibleIds = cards.map(card => card.dataset.pointId);
  const nextVisible = visibleIds.filter(id => id !== sourceId);
  nextVisible.splice(nextVisible.indexOf(targetId) + Number(visibleIds.indexOf(sourceId) < visibleIds.indexOf(targetId)), 0, sourceId);
  if (nextVisible.every((id, index) => id === visibleIds[index])) return;
  const visible = new Set(visibleIds);
  const queue = [...nextVisible];
  const ids = findings.map(finding => visible.has(finding.id) ? queue.shift() : finding.id);
  pointReorderBusy = true;
  container.setAttribute('aria-busy', 'true');
  try {
    await api('/api/point-order', { project: projectPath, order: { ids } });
    if (project?.path !== projectPath) return;
    if (cards.some(card => !container.contains(card))) { await loadFindings(); return; }
    const positions = new Map(cards.map(card => [card.dataset.pointId, card.getBoundingClientRect()]));
    for (const id of nextVisible) container.append(cards.find(card => card.dataset.pointId === id));
    const byId = new Map(findings.map(finding => [finding.id, finding]));
    findings = ids.map(id => byId.get(id));
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const card of cards) {
        const before = positions.get(card.dataset.pointId), current = card.getBoundingClientRect();
        const x = before.left - current.left, y = before.top - current.top;
        if (x || y) card.animate?.([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'translate(0, 0)' }], { duration: 240, easing: 'ease-out' });
      }
    }
    renderModules();
    $('point-order-status').textContent = 'Point order saved.';
    source.querySelector('.point-drag-handle')?.focus({ preventScroll: true });
  } finally {
    pointReorderBusy = false;
    container.removeAttribute('aria-busy');
  }
}
function reviewPayload(finding, changes = {}, values = {}) {
  const review = reviews[finding.id] || {};
  return { id: finding.id, statement: values.statement ?? review.statement ?? finding.statement,
    tags: values.tags ?? review.tags ?? finding.tags.join(', '), kind: review.kind || finding.kind,
    status: review.status || 'pending', duplicateOf: review.duplicateOf || '', conflictNote: review.conflictNote || '', moduleId: review.moduleId || '', ...changes };
}
async function saveReview(finding, changes, values) {
  const result = await api('/api/review', { project: project.path, review: reviewPayload(finding, changes, values) });
  reviews[finding.id] = result.review;
  return result.review;
}
function renderModules() {
  const container = $('modules');
  for (const card of container.querySelectorAll('[data-module-id]')) {
    const form = card.querySelector('form');
    if (!form.hidden) moduleDrafts.set(card.dataset.moduleId, { name: form.querySelectorAll('input')[0].value, description: form.querySelectorAll('input')[1].value });
  }
  const filter = $('review-filter');
  const selected = filter.value;
  filter.replaceChildren(new Option('Unassigned', ''));
  for (const module of modules) filter.add(new Option(module.name, module.id));
  filter.value = modules.some(module => module.id === selected) ? selected : '';
  container.replaceChildren();
  for (const [index, module] of modules.entries()) {
    const points = findings.filter(finding => reviews[finding.id]?.moduleId === module.id && reviews[finding.id]?.status === 'approved' && !finding.issues.length);
    const card = element('article', 'module-card');
    card.dataset.moduleId = module.id;
    card.append(element('h4', '', module.name), element('p', '', module.description), element('p', '', `${points.length} assigned point${points.length === 1 ? '' : 's'}`));
    const list = element('ul');
    for (const point of points) list.append(element('li', '', reviews[point.id]?.statement || point.statement));
    if (points.length) card.append(list);
    const actions = element('div', 'module-actions');
    const edit = element('button', '', 'Edit'); edit.type = 'button';
    const up = element('button', '', 'Move up'); up.type = 'button'; up.disabled = index === 0;
    const down = element('button', '', 'Move down'); down.type = 'button'; down.disabled = index === modules.length - 1;
    const remove = element('button', 'danger', 'Delete'); remove.type = 'button';
    actions.append(edit, up, down, remove); card.append(actions);
    const form = element('form'); form.hidden = true;
    const name = labelledInput('Name', module.name), description = labelledInput('Description', module.description);
    if (moduleDrafts.has(module.id)) { name.input.value = moduleDrafts.get(module.id).name; description.input.value = moduleDrafts.get(module.id).description; form.hidden = false; }
    name.input.required = true; description.input.required = true;
    const submit = element('button', 'primary', 'Save module'); submit.type = 'submit';
    form.append(name.label, description.label, submit); card.append(form);
    edit.addEventListener('click', () => { form.hidden = !form.hidden; if (!form.hidden) name.input.focus(); });
    form.addEventListener('submit', event => run(async () => {
      event.preventDefault();
      modules = (await api('/api/modules/update', { project: project.path, update: { id: module.id, name: name.input.value, description: description.input.value } })).modules;
      moduleDrafts.delete(module.id); form.hidden = true;
      renderFindings(); notice('Module updated.', 'success');
    }));
    const reorder = direction => run(async () => {
      const ids = modules.map(item => item.id);
      [ids[index], ids[index + direction]] = [ids[index + direction], ids[index]];
      modules = (await api('/api/modules/reorder', { project: project.path, update: { ids } })).modules;
      renderFindings();
    });
    up.addEventListener('click', () => reorder(-1)); down.addEventListener('click', () => reorder(1));
    remove.addEventListener('click', () => run(async () => {
      if (!window.confirm(`Delete module "${module.name}"? Its points will become pending and Unassigned.`)) return;
      modules = (await api('/api/modules/delete', { project: project.path, update: { id: module.id } })).modules;
      card.remove(); moduleDrafts.delete(module.id);
      await loadFindings(); notice('Module deleted. Its points are pending and Unassigned.', 'success');
    }));
    container.append(card);
  }
  if (!modules.length) container.append(element('p', 'muted', 'No modules yet. Add one to organize the document.'));
}
function renderFindings(skipDraftId = '') {
  saveDrafts(skipDraftId);
  $('finding-count').textContent = `${findings.length} finding${findings.length === 1 ? '' : 's'} · ${reviewIssues.length} failure${reviewIssues.length === 1 ? '' : 's'}`;
  renderModules(); renderFailures();
  const container = $('findings'); pointSizeObserver.disconnect(); container.replaceChildren();
  const deleted = $('deleted-points'); deleted.replaceChildren();
  const filter = $('review-filter').value;
  const active = findings.filter(finding => reviews[finding.id]?.status !== 'rejected');
  const shown = active.filter(finding => (reviews[finding.id]?.moduleId || '') === filter);
  container.classList.toggle('empty', !shown.length);
  $('point-order-status').textContent = '';
  for (const finding of shown) {
    const review = reviews[finding.id] || {}, draft = drafts.get(finding.id) || {};
    const card = element('article', `finding${finding.issues.length ? ' invalid' : ''}`);
    card.dataset.pointId = finding.id;
    const statement = element('textarea'); statement.value = draft.statement ?? review.statement ?? finding.statement;
    statement.setAttribute('aria-label', `Statement for ${finding.id}`);
    statement.rows = 1;
    card.append(statement);
    for (const issue of finding.issues) card.append(element('p', 'issue', issue));
    const citations = element('details');
    citations.append(element('summary', '', `Sources (${finding.citations.length})`));
    for (const [index, citation] of finding.citations.entries()) {
      citations.append(element('p', 'citation', `${citation.path}:L${citation.start}-L${citation.end} (${citation.speaker})`));
      if (finding.citationText[index]) citations.append(element('pre', 'output-log', finding.citationText[index]));
    }
    card.append(citations);
    const fields = element('div', 'finding-fields');
    const tags = labelledInput('Tags', draft.tags ?? review.tags ?? finding.tags.join(', '));
    fields.append(tags.label); card.append(fields);
    const actions = element('div', 'finding-actions');
    const save = element('button', 'primary', 'Save'); save.type = 'button';
    save.addEventListener('click', () => run(async () => {
      await saveReview(finding, {}, { statement: statement.value, tags: tags.input.value });
      drafts.delete(finding.id); renderModules(); notice('Point saved.', 'success');
    }));
    actions.append(save);
    const placement = element('select'); placement.setAttribute('aria-label', `Module for ${finding.id}`);
    placement.add(new Option('Unassigned', ''));
    for (const module of modules) placement.add(new Option(module.name, module.id));
    placement.value = draft.moduleId ?? review.moduleId ?? '';
    if (modules.length) {
      const place = element('button', '', 'Add / Move'); place.type = 'button'; place.disabled = !!finding.issues.length;
      place.addEventListener('click', () => run(async () => {
        await saveReview(finding, { status: placement.value ? 'approved' : 'pending', moduleId: placement.value }, { statement: statement.value, tags: tags.input.value });
        await loadFindings(finding.id); notice(placement.value ? 'Point added to module.' : 'Point returned to Unassigned.', 'success');
      }));
      actions.append(placement, place);
    } else {
      const approve = element('button', '', 'Approve'); approve.type = 'button'; approve.disabled = !!finding.issues.length;
      approve.addEventListener('click', () => run(async () => {
        await saveReview(finding, { status: 'approved' }, { statement: statement.value, tags: tags.input.value });
        await loadFindings(finding.id); notice('Point approved.', 'success');
      })); actions.append(approve);
    }
    const remove = element('button', 'danger', 'Delete'); remove.type = 'button';
    remove.addEventListener('click', () => run(async () => {
      if (!window.confirm('Delete this point from working Review? You can restore it below.')) return;
      await saveReview(finding, { status: 'rejected', moduleId: '' }, { statement: statement.value, tags: tags.input.value });
      await loadFindings(finding.id); notice('Point deleted from working Review. It remains in Saved points.', 'success');
    })); actions.append(remove);
    const drag = element('button', 'point-drag-handle'); drag.type = 'button'; drag.draggable = true;
    const grip = element('span', 'drag-grip'); grip.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < 6; index++) grip.append(element('span'));
    drag.append(grip);
    drag.setAttribute('aria-label', `Reorder point: ${statement.value.slice(0, 80)}`);
    drag.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight');
    drag.title = 'Drag to reorder, or use arrow keys';
    statement.addEventListener('input', () => {
      sizeStatement(statement);
      drag.setAttribute('aria-label', `Reorder point: ${statement.value.slice(0, 80)}`);
    });
    drag.addEventListener('dragstart', event => {
      if (pointReorderBusy) return event.preventDefault();
      draggedPointId = finding.id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', finding.id);
      const rect = card.getBoundingClientRect();
      event.dataTransfer.setDragImage(card, event.clientX - rect.left, event.clientY - rect.top);
      container.classList.add('drag-reordering');
      card.classList.add('dragging');
    });
    drag.addEventListener('dragend', clearPointDrag);
    drag.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch' || pointReorderBusy) return;
      draggedPointId = finding.id;
      touchDragOrigin = { x: event.clientX, y: event.clientY };
      container.classList.add('drag-reordering');
      card.classList.add('dragging');
      drag.setPointerCapture(event.pointerId);
    });
    drag.addEventListener('pointermove', event => {
      if (event.pointerType !== 'touch' || draggedPointId !== finding.id || !touchDragOrigin) return;
      card.style.transform = `translate(${event.clientX - touchDragOrigin.x}px, ${event.clientY - touchDragOrigin.y}px)`;
      markPointDrop(pointDropTarget(event.clientX, event.clientY, card));
    });
    drag.addEventListener('pointerup', event => {
      if (event.pointerType !== 'touch' || draggedPointId !== finding.id) return;
      const target = pointDropTarget(event.clientX, event.clientY, card);
      clearPointDrag();
      if (target) run(() => reorderPointCard(finding.id, target.dataset.pointId));
    });
    drag.addEventListener('pointercancel', clearPointDrag);
    drag.addEventListener('keydown', event => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const cards = [...container.querySelectorAll('[data-point-id]')];
      const next = pointNeighbor(card, cards, event.key);
      if (next) run(() => reorderPointCard(finding.id, next.dataset.pointId));
    });
    card.addEventListener('dragover', event => {
      if (!draggedPointId || draggedPointId === finding.id || pointReorderBusy) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      markPointDrop(card);
    });
    card.addEventListener('drop', event => {
      if (!draggedPointId || draggedPointId === finding.id) return;
      event.preventDefault();
      const sourceId = draggedPointId;
      clearPointDrag();
      run(() => reorderPointCard(sourceId, finding.id));
    });
    actions.append(drag);
    card.append(actions); container.append(card);
  }
  for (const card of container.querySelectorAll('[data-point-id]')) pointSizeObserver.observe(card);
  for (const statement of container.querySelectorAll('textarea')) sizeStatement(statement);
  sizePointGrid();
  if (!shown.length) container.append(element('p', 'muted', active.length ? 'No points in this filter.' : 'No active points yet. Extract source files to start review.'));
  for (const finding of findings.filter(item => reviews[item.id]?.status === 'rejected')) {
    const row = element('div', 'finding');
    row.append(element('span', '', reviews[finding.id]?.statement || finding.statement));
    const restore = element('button', '', 'Restore'); restore.type = 'button';
    restore.addEventListener('click', () => run(async () => {
      await saveReview(finding, { status: 'pending', moduleId: '', duplicateOf: '' });
      await loadFindings(finding.id); notice('Point restored to Unassigned.', 'success');
    })); row.append(restore); deleted.append(row);
  }
  if (!deleted.childElementCount) deleted.append(element('p', 'muted', 'No deleted points.'));
  renderDuplicates();
}
function renderDuplicates() {
  const container = $('duplicate-review'); container.replaceChildren();
  for (const finding of findings.filter(item => !item.issues.length && reviews[item.id]?.status !== 'rejected')) {
    const review = reviews[finding.id] || {}, draft = drafts.get(finding.id) || {};
    const row = element('div', 'duplicate-row'); row.dataset.duplicateId = finding.id;
    row.append(element('span', '', review.statement || finding.statement));
    const target = labelledSelect('Duplicate of', [''], draft.duplicateOf ?? review.duplicateOf ?? '');
    target.input.options[0].textContent = 'Separate point';
    for (const other of findings.filter(item => item.id !== finding.id && !item.issues.length && reviews[item.id]?.status !== 'rejected')) target.input.add(new Option((reviews[other.id]?.statement || other.statement).slice(0, 60), other.id));
    target.input.value = draft.duplicateOf ?? review.duplicateOf ?? '';
    const note = labelledInput('Disagreement note', draft.conflictNote ?? review.conflictNote ?? '');
    const save = element('button', '', 'Save duplicate'); save.type = 'button';
    save.addEventListener('click', () => run(async () => {
      await saveReview(finding, { duplicateOf: target.input.value, conflictNote: note.input.value });
      drafts.set(finding.id, { ...drafts.get(finding.id), duplicateOf: target.input.value, conflictNote: note.input.value });
      notice('Duplicate decision saved.', 'success');
    }));
    row.append(target.label, note.label, save); container.append(row);
  }
  if (!container.childElementCount) container.append(element('p', 'muted', 'No valid points to compare yet.'));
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
  let result;
  try { result = await api('/api/suggest', { project: project.path }); }
  catch (error) { $('review-status').textContent = 'Suggestion request failed.'; throw error; }
  const { suggestions, coverage, crossBatchReviewNeeded } = result;
  const box = $('suggestions'); box.replaceChildren();
  for (const suggestion of suggestions) {
    const row = element('div', 'suggestion');
    const source = findings.find(item => item.id === suggestion.id);
    const target = findings.find(item => item.id === suggestion.duplicateOf);
    const module = modules.find(item => item.id === suggestion.moduleId);
    row.append(element('p', '', suggestion.type === 'placement' ?
      `Place “${reviews[source?.id]?.statement || source?.statement || 'stale finding'}” in ${module?.name || 'stale module'}.` : suggestion.type === 'duplicate' ?
      `Compare “${reviews[source?.id]?.statement || source?.statement || 'stale finding'}” with “${reviews[target?.id]?.statement || target?.statement || 'stale finding'}”.${suggestion.conflictNote ? ` Disagreement: ${suggestion.conflictNote}` : ''}` :
      `${suggestion.id.slice(0, 10)}: ${suggestion.tags.join(', ')}${suggestion.duplicateOf ? ` · duplicate of ${suggestion.duplicateOf.slice(0, 10)}` : ''}${suggestion.conflictNote ? ` · ${suggestion.conflictNote}` : ''}`));
    const apply = element('button', '', 'Apply suggestion');
    apply.addEventListener('click', () => run(async () => {
      if (suggestion.type) await api('/api/suggestions/apply', { project: project.path, suggestion });
      else await api('/api/review', { project: project.path, review: { ...reviewPayload(source), tags: suggestion.tags.join(', '), duplicateOf: suggestion.duplicateOf || '', conflictNote: suggestion.conflictNote || '' } });
      row.remove(); await loadFindings(suggestion.id);
      notice(suggestion.type === 'placement' ? 'Placement applied and point accepted.' : 'Suggestion applied for review.', 'success');
    }));
    row.append(apply); box.append(row);
  }
  box.hidden = !suggestions.length;
  $('review-status').textContent = coverage ? `${suggestions.length} suggestions ready for review. Compared ${coverage.comparedBatches} of ${coverage.totalBatches} batches.${coverage.uncoveredFindingIds.length ? ` ${coverage.uncoveredFindingIds.length} findings have incomplete comparison coverage.` : ''}` :
    `${suggestions.length} suggestions ready for review.${crossBatchReviewNeeded ? ' Compare findings across batches manually.' : ''}`;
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
$('module-form').addEventListener('submit', event => run(async () => {
  event.preventDefault();
  modules = (await api('/api/modules/create', { project: project.path, update: { name: $('module-name').value, description: $('module-description').value } })).modules;
  $('module-form').reset(); renderFindings(); notice('Module created.', 'success');
}));
$('review-filter').addEventListener('change', () => renderFindings());
window.addEventListener('resize', () => { for (const statement of $('findings').querySelectorAll('textarea')) sizeStatement(statement); sizePointGrid(); });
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
