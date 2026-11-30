const assert = require('node:assert/strict');
const { after, test } = require('node:test');

const { createApp } = require('../src/app');

const app = createApp({ corsOrigins: [], nodeEnv: 'test' }, { authService: {} });
const server = app.listen(0, '127.0.0.1');
let baseUrl;

const listening = new Promise((resolve, reject) => {
  server.once('listening', () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
  server.once('error', reject);
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('former invitation endpoints are not registered', async () => {
  await listening;
  const consume = await fetch(`${baseUrl}/api/auth/staff-invitations/consume`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(consume.status, 404);

  const accept = await fetch(`${baseUrl}/api/staff/invitations/accept`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(accept.status, 404);
});
