const express = require('express');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const runFile = promisify(execFile);
const app = express();
const port = Number(process.env.PORT || 3000);
const scripts = path.join(__dirname, 'scripts');
const recentFile = path.join(__dirname, 'data', 'recent-projects.json');

app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'pug');
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '256kb' }));
app.get('/', (_request, response) => response.render('index', { title: 'Idea Miner' }));

function script(name) { return path.join(scripts, `${name}.sh`); }
async function call(file, args = [], input, timeoutMs = 130000) {
  if (input === undefined) {
    const { stdout } = await runFile(file, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(stdout);
  }
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      if (code) reject(new Error(stderr.trim() || `Command exited ${code}.`));
      else { try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); } }
    });
    child.stdin.end(JSON.stringify(input));
  });
}
async function recent() {
  try { return JSON.parse(await fs.readFile(recentFile, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function remember(project) {
  const items = (await recent()).filter(item => item.path !== project.path);
  items.unshift({ path: project.path, name: project.info.name, lastOpened: Date.now() });
  await writeRecent(items);
}
async function writeRecent(items) {
  await fs.mkdir(path.dirname(recentFile), { recursive: true });
  const temp = `${recentFile}.${process.pid}.partial`;
  await fs.writeFile(temp, `${JSON.stringify(items.slice(0, 30), null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temp, recentFile);
}
function route(handler) {
  return async (request, response) => {
    try { await handler(request, response); }
    catch (error) { if (!response.headersSent) response.status(400).json({ error: error.stderr?.trim() || error.message }); }
  };
}
function projectPath(request) {
  const value = request.body?.project || request.query.project;
  if (typeof value !== 'string' || !value) throw new Error('Project path is required.');
  return value;
}

app.get('/api/projects/recent', route(async (_request, response) => response.json({ projects: await recent() })));
app.post('/api/pick-directory', route(async (request, response) => {
  const title = request.body?.purpose === 'parent' ? 'Choose where to create the project' : request.body?.purpose === 'delete' ? 'Choose the Idea Miner project to delete' : 'Choose an Idea Miner project';
  try {
    const { stdout } = await runFile('zenity', ['--file-selection', '--directory', `--title=${title}`]);
    response.json({ path: stdout.trim() });
  } catch (error) {
    if (error.code === 1) response.status(204).end();
    else throw error;
  }
}));
app.post('/api/projects/create', route(async (request, response) => {
  const { parent, name } = request.body || {};
  if (typeof parent !== 'string' || typeof name !== 'string') throw new Error('Parent directory and project name are required.');
  const project = await call(script('project'), ['create', parent, name]);
  await remember(project);
  response.json(project);
}));
app.post('/api/projects/open', route(async (request, response) => {
  const project = await call(script('project'), ['inspect', projectPath(request)]);
  await remember(project);
  response.json(project);
}));
app.post('/api/projects/inspect', route(async (request, response) => {
  response.json(await call(script('project'), ['inspect', projectPath(request)]));
}));
app.post('/api/projects/reset', route(async (request, response) => {
  response.json(await call(script('project'), ['reset', projectPath(request)]));
}));
app.post('/api/projects/delete', route(async (request, response) => {
  const result = await call(script('project'), ['delete', projectPath(request)]);
  await writeRecent((await recent()).filter(item => item.path !== result.path));
  response.json(result);
}));
app.post('/api/projects/settings', route(async (request, response) => {
  response.json(await call(script('project'), ['settings', projectPath(request)], request.body.config));
}));
app.post('/api/projects/open-raw', route(async (request, response) => {
  const project = await call(script('project'), ['inspect', projectPath(request)]);
  const raw = path.join(project.path, 'raw');
  await new Promise((resolve, reject) => {
    const child = spawn('xdg-open', [raw], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  response.json({ path: raw });
}));
app.get('/api/models', route(async (_request, response) => response.json(await call(script('models')))));
app.get('/api/sources', route(async (request, response) => response.json({ sources: await call(script('sources'), [projectPath(request)]) })));
app.get('/api/findings', route(async (request, response) => response.json(await call(script('findings'), [projectPath(request)]))));
app.post('/api/point-order', route(async (request, response) => response.json(await call(script('point-order'), [projectPath(request)], request.body.order))));
app.get('/api/saved-points', route(async (request, response) => response.json(await call(script('saved-points'), [projectPath(request)]))));
app.post('/api/review', route(async (request, response) => response.json(await call(script('review'), [projectPath(request)], request.body.review))));
app.get('/api/modules', route(async (request, response) => response.json(await call(script('modules'), ['list', projectPath(request)]))));
app.post('/api/modules/:action', route(async (request, response) => response.json(await call(script('modules'), [request.params.action, projectPath(request)], request.body.update))));
app.post('/api/correct', route(async (request, response) => response.json(await call(script('correct'), [projectPath(request)], request.body.correction))));
app.post('/api/suggest', route(async (request, response) => response.json(await call(script('suggest'), [projectPath(request)], undefined, 60 * 60 * 1000))));
app.post('/api/suggestions/apply', route(async (request, response) => response.json(await call(script('apply-suggestion'), [projectPath(request)], request.body.suggestion))));
app.post('/api/document', route(async (request, response) => response.json(await call(script('document'), [projectPath(request)]))));

app.post('/api/extract', route(async (request, response) => {
  const project = projectPath(request);
  await call(script('project'), ['inspect', project]);
  response.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  response.setHeader('Cache-Control', 'no-cache');
  const child = spawn(script('extract'), [project], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, IDEA_MINER_EVENTS: '1' } });
  const send = (type, value) => { if (!response.destroyed) response.write(`${JSON.stringify({ type, value })}\n`); };
  child.stdout.on('data', chunk => send('output', chunk.toString()));
  let errorBuffer = '';
  child.stderr.on('data', chunk => {
    errorBuffer += chunk.toString();
    const lines = errorBuffer.split('\n');
    errorBuffer = lines.pop();
    for (const line of lines) {
      if (line.startsWith('\x1e')) {
        try { send('progress', JSON.parse(line.slice(1))); }
        catch { send('error', `${line}\n`); }
      } else if (line) send('error', `${line}\n`);
    }
  });
  child.on('error', error => { send('error', error.message); response.end(); });
  child.on('close', code => { if (errorBuffer) send('error', errorBuffer); send('done', code); response.end(); });
  response.on('close', () => {
    if (child.exitCode === null && child.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
  });
}));

app.listen(port, '127.0.0.1', error => {
  if (error) {
    console.error(`Idea Miner could not start: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Idea Miner is running at http://127.0.0.1:${port}`);
});
