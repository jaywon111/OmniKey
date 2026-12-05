import assert from 'node:assert/strict';
import test from 'node:test';
import deployment from '../deployments-v1.json' with { type: 'json' };

const vaultAddress = deployment.baseSepolia.vaultAddress;
const now = 1_700_000_000;
const interval = 3600;
const lastActivity = now - 2880;
const word = (value) => BigInt(value).toString(16).padStart(64, '0');
const vaultSummary = (status, activeAt = lastActivity) =>
  `0x${[0x1234, interval, 7200, activeAt, 1, status, 0, 2].map(word).join('')}`;

async function invoke(handler, authorization) {
  const response = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
  await handler({ headers: { authorization } }, response);
  return { status: response.code, body: response.body };
}

test('alert cron reads v1 summaries and survives bad vaults and transient failures', async (t) => {
  const env = {
    CRON_SECRET: 'test-secret',
    TELEGRAM_BOT_TOKEN: 'test-token',
    BASE_SEPOLIA_RPC_URL: 'https://rpc.example.test',
    UPSTASH_REDIS_REST_URL: 'https://redis.example.test',
    UPSTASH_REDIS_REST_TOKEN: 'redis-test-token',
    APP_URL: 'https://app.example.test/',
    WARNING_THRESHOLD: '0.8',
    VAULT_CONTRACT_ADDRESS: '0x0000000000000000000000000000000000000001',
    VAULT_GETTER_SELECTOR: '0xdeadbeef',
  };
  const saved = Object.keys(env).map((key) => [key, process.env[key]]);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const headers = 'Bearer test-secret';
  const invalidIds = ['not-a-number', '0', String(1n << 256n)];
  const fixtures = [
    { error: { code: 3, message: 'VaultNotFound' } },
    { result: vaultSummary(0).slice(0, 2 + 4 * 64) }, // A plausible timing prefix is not a summary.
    { result: vaultSummary(4) }, // Closed
    { result: vaultSummary(3) }, // Distributed
    { result: vaultSummary(2) }, // Unlockable
    { result: vaultSummary(5) }, // Not a VaultStatus member
    { result: vaultSummary(0, lastActivity + 1) }, // Just below the threshold
    { result: vaultSummary(0) }, // Already notified
    { result: vaultSummary(1) }, // Telegram fails for this vault
    { result: vaultSummary(1) }, // HTTP failure, even with a valid-looking body
    { result: vaultSummary(1) }, // A later, healthy vault still gets its reminder
  ];
  const validIds = fixtures.map((_, i) => String(i + 1));
  const trackedIds = [...invalidIds, ...validIds];
  const redisReads = [];
  const redisWrites = [];
  const rpcCalls = [];
  const telegram = [];
  let redisUnavailable = false;
  t.mock.method(Date, 'now', () => now * 1000);
  t.mock.method(console, 'error', () => {});
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const target = new URL(url);
    if (target.origin === env.UPSTASH_REDIS_REST_URL) {
      const [command, key, ...args] = target.pathname.slice(1).split('/').map(decodeURIComponent);
      if (command === 'SMEMBERS') {
        redisReads.push(key);
        if (key === 'omnikey:tracked_vaults') {
          return redisUnavailable ? Response.json({}, { status: 503 }) : Response.json({ result: trackedIds });
        }
        return Response.json({ result: [key.split(':')[2]] });
      }
      if (command === 'GET') return Response.json({ result: key === `omnikey:sent:8:${lastActivity}` ? '1' : null });
      if (command === 'SET') {
        redisWrites.push([key, ...args]);
        return Response.json({ result: 'OK' });
      }
    }
    if (target.origin === env.BASE_SEPOLIA_RPC_URL) {
      const rpc = JSON.parse(options.body);
      rpcCalls.push(rpc);
      assert.ok(options.signal instanceof AbortSignal);
      const vaultId = Number(BigInt(`0x${rpc.params[0].data.slice(10)}`));
      return Response.json(fixtures[vaultId - 1], { status: vaultId === 10 ? 429 : 200 });
    }
    if (url === 'https://api.telegram.org/bottest-token/sendMessage') {
      const message = JSON.parse(options.body);
      telegram.push(message);
      assert.ok(options.signal instanceof AbortSignal);
      return Response.json({ ok: message.chat_id !== '9' });
    }
    assert.fail(`Unexpected fetch: ${target.origin}${target.pathname}`);
  });
  const { default: handler } = await import('../api/check-alerts.js');

  assert.deepEqual(await invoke(handler, 'Bearer wrong'), {
    status: 401,
    body: { ok: false, error: 'Unauthorized' },
  });
  assert.equal(fetchMock.mock.callCount(), 0);

  const { status, body } = await invoke(handler, headers);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.checked, trackedIds.length);
  assert.deepEqual(redisReads, ['omnikey:tracked_vaults', ...validIds.map((id) => `omnikey:vault:${id}:chats`)]);
  assert.deepEqual(rpcCalls, validIds.map((id) => ({
    jsonrpc: '2.0',
    id: 1,
    method: 'eth_call',
    params: [{ to: vaultAddress, data: `0xdfeb7092${word(id)}` }, 'latest'],
  })));
  assert.deepEqual(body.summary, [
    ...invalidIds.map((vaultId) => ({ vaultId, skipped: true, error: 'Invalid vault ID' })),
    { vaultId: '1', skipped: true, error: 'Vault RPC eth_call failed' },
    { vaultId: '2', skipped: true, error: 'Invalid getVaultSummary result' },
    ...['3', '4', '5'].map((vaultId) => ({ vaultId, skipped: true, reason: 'uninitialized_or_inactive' })),
    { vaultId: '6', skipped: true, error: 'Invalid getVaultSummary fields' },
    { vaultId: '7', pct: 79, sent: false },
    { vaultId: '8', pct: 80, sent: false, reason: 'already_notified' },
    { vaultId: '9', skipped: true, error: 'Telegram sendMessage failed' },
    { vaultId: '10', skipped: true, error: 'Vault RPC HTTP 429' },
    { vaultId: '11', pct: 80, sent: true, recipients: 1 },
  ]);
  assert.deepEqual(telegram.map(({ chat_id }) => chat_id), ['9', '11']);
  assert.match(telegram[1].text, /Time remaining to check in: 12m/);
  const link = new URL(telegram[1].text.split('Check in now: ')[1]);
  assert.equal(link.origin, 'https://app.example.test');
  assert.deepEqual(Object.fromEntries(link.searchParams), { vault: '11', contract: vaultAddress });
  assert.deepEqual(redisWrites, [[`omnikey:sent:11:${lastActivity}`, '1', 'EX', '608400']]);

  redisUnavailable = true;
  assert.deepEqual(await invoke(handler, headers), {
    status: 200,
    body: { ok: false, checked: 0, summary: [], error: 'Could not load tracked vaults' },
  });
});
