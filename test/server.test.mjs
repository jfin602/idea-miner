import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';

test('startup fails clearly when the port is occupied', async () => {
  const blocker = net.createServer();
  await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve));
  try {
    const child = spawn(process.execPath, ['server.js'], {
      env: { ...process.env, PORT: String(blocker.address().port) }, stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const code = await new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
    assert.equal(code, 1);
    assert.match(stderr, /could not start: listen EADDRINUSE/);
    assert.doesNotMatch(stdout, /running at/);
  } finally {
    await new Promise(resolve => blocker.close(resolve));
  }
});
