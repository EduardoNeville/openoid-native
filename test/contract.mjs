// Offline contract test for the openoid-native backend. Exits 0 and prints
// "<N> ok" on success.
import { PROVIDERS, ENDPOINTS, HANDLERS } from '../handler.mjs';
import { createServer } from '../server.mjs';
import * as tools from '../lib/tools.mjs';
import * as catalog from '../lib/catalog.mjs';
import * as free from '../lib/free.mjs';
import * as freeSocial from '../lib/free-social.mjs';
import * as freeData from '../lib/free-data.mjs';
import * as freeAi from '../lib/free-ai.mjs';
import * as freeRegistry from '../lib/free-registry.mjs';

let count = 0;
function ok(condition, message) {
  if (!condition) throw new Error(`contract failed: ${message}`);
  count++;
}

// Syntax/import check: every lib module loads and exports its expected names.
ok(Object.keys(tools.HANDLERS).length > 0, 'lib/tools.mjs exports HANDLERS');
ok(Array.isArray(catalog.PROVIDERS) && Array.isArray(catalog.ENDPOINTS), 'lib/catalog.mjs exports PROVIDERS and ENDPOINTS');
ok(Object.keys(free.FREE_HANDLERS).length > 0, 'lib/free.mjs exports FREE_HANDLERS');
ok(Object.keys(freeSocial.SOCIAL_HANDLERS).length > 0, 'lib/free-social.mjs exports SOCIAL_HANDLERS');
ok(Object.keys(freeData.DATA_HANDLERS).length > 0, 'lib/free-data.mjs exports DATA_HANDLERS');
ok(Object.keys(freeAi.AI_HANDLERS).length > 0, 'lib/free-ai.mjs exports AI_HANDLERS');
ok(Object.keys(freeRegistry.ALL_FREE_HANDLERS).length > 0, 'lib/free-registry.mjs exports ALL_FREE_HANDLERS');

// Handler/catalog contract.
const ids = ENDPOINTS.map((e) => e.id);
ok(Array.isArray(PROVIDERS) && PROVIDERS.length > 0, 'PROVIDERS is non-empty');
ok(ENDPOINTS.length === 49, '49 endpoints');
ok(new Set(ids).size === 49, '49 unique endpoint ids');
ok(ENDPOINTS.every((e) => Object.hasOwn(HANDLERS, e.handler) && typeof HANDLERS[e.handler] === 'function'), 'every endpoint handler exists');
ok(Object.keys(HANDLERS).length === 49, '49 handlers');
ok(Object.keys(HANDLERS).every((k) => ENDPOINTS.some((e) => e.handler === k)), 'HANDLERS has no extras');

// HTTP contract on an ephemeral port.
const server = createServer();
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const base = `http://127.0.0.1:${server.address().port}`;

try {
  const healthRes = await fetch(`${base}/health`);
  const health = await healthRes.json();
  ok(healthRes.status === 200, 'GET /health returns 200');
  ok(health.ok === true && health.provider === 'openoid-native' && health.endpoints === 49, 'GET /health shape');

  const unknownRes = await fetch(`${base}/v1/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint: 'does--not_exist', input: {} }),
  });
  const unknown = await unknownRes.json();
  ok(unknownRes.status === 404, 'unknown endpoint returns 404');
  ok(unknown.ok === false && unknown.error?.code === 'unknown_endpoint' && typeof unknown.error?.message === 'string', 'unknown endpoint envelope');

  const uuidRes = await fetch(`${base}/v1/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint: 'compute--uuid', input: {} }),
  });
  const uuid = await uuidRes.json();
  ok(uuidRes.status === 200, 'compute--uuid returns 200');
  ok(uuid.ok === true && uuid.endpoint === 'compute--uuid', 'compute--uuid envelope');
  ok(typeof uuid.data === 'object' && uuid.data !== null, 'compute--uuid returns a data object');
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log(`${count} ok`);
