import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Redis from 'ioredis';
import { createChatHandler } from '../server/chat-handler.js';
import { configurationIssues } from '../server/config.js';
import { createRedis } from '../server/storage.js';
import { getIceServers } from '../server/turn.js';

const marketplaceEnv = {
  KV_REST_API_URL: 'https://redis.example.com',
  KV_REST_API_TOKEN: 'redis-fixture',
  SESSION_SECRET: 'test-session-secret-at-least-32-characters',
  CLOUDFLARE_TURN_KEY_ID: 'key-fixture',
  CLOUDFLARE_TURN_API_TOKEN: 'turn-fixture',
};

function client(handler) {
  let cookie = '';
  let session = randomUUID();
  return {
    reset() { session = randomUUID(); },
    async request(action, options = {}) {
      const response = await handler(new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { cookie },
        body: JSON.stringify({ action, session, ...options }),
      }));
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      return { status: response.status, data: await response.json() };
    },
  };
}

test('accepts the Vercel Marketplace credentials and sends Redis commands as strings', async (t) => {
  assert.deepEqual(configurationIssues(marketplaceEnv), []);
  assert.equal(configurationIssues({ ...marketplaceEnv, KV_REST_API_TOKEN: '' }).length, 1);
  assert.equal(configurationIssues({ ...marketplaceEnv, SESSION_SECRET: ' ' }).length, 1);
  assert.equal(configurationIssues({ ...marketplaceEnv, CLOUDFLARE_TURN_API_TOKEN: ' ' }).length, 1);

  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://redis.example.com/');
    assert.equal(options.headers.Authorization, 'Bearer redis-fixture');
    assert.deepEqual(JSON.parse(options.body), ['EVAL', 'return 1', '0']);
    return Response.json({ result: 1 });
  });
  assert.equal(await createRedis(marketplaceEnv)('EVAL', 'return 1', 0), 1);
});

test('rejects a STUN-only production result and keeps valid relay credentials', async (t) => {
  const stun = { urls: 'stun:stun.cloudflare.com:3478' };
  const relay = { urls: ['turn:turn.cloudflare.com:53', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'fixture', credential: 'fixture' };
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ iceServers: [stun] }));

  await assert.rejects(getIceServers(marketplaceEnv), /no usable TURN relay/);
  request.mock.mockImplementation(async () => Response.json({ iceServers: [stun, relay, null] }));
  assert.deepEqual(await getIceServers(marketplaceEnv), [
    { urls: [stun.urls] },
    { ...relay, urls: [relay.urls[1]] },
  ]);
});

test('uses short-lived Xirsys credentials in preference to Cloudflare when both are configured', async (t) => {
  const { CLOUDFLARE_TURN_KEY_ID, CLOUDFLARE_TURN_API_TOKEN, ...baseEnv } = marketplaceEnv;
  const xirsys = { ...baseEnv, XIRSYS_IDENT: 'demo', XIRSYS_SECRET: 'relay-fixture', XIRSYS_CHANNEL: 'ume world' };
  assert.deepEqual(configurationIssues(xirsys), []);
  assert.equal(configurationIssues({ ...xirsys, XIRSYS_SECRET: '' }).length, 1);

  const iceServers = [{
    urls: ['stun:turn.example.com', 'turns:turn.example.com:443?transport=tcp'],
    username: 'temporary-user', credential: 'temporary-password',
  }];
  const request = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://global.xirsys.net/_turn/ume%20world?webrtc=1&expire=21600');
    assert.equal(options.method, 'PUT');
    assert.equal(options.headers.Authorization, `Basic ${Buffer.from('demo:relay-fixture').toString('base64')}`);
    return Response.json({ s: 'ok', v: { iceServers } });
  });
  assert.deepEqual(await getIceServers({ ...xirsys, CLOUDFLARE_TURN_KEY_ID, CLOUDFLARE_TURN_API_TOKEN }), [
    { urls: [iceServers[0].urls[0]] },
    { ...iceServers[0], urls: [iceServers[0].urls[1]] },
  ]);
  request.mock.mockImplementation(async () => Response.json({ s: 'error' }));
  await assert.rejects(getIceServers(xirsys), /Xirsys could not issue TURN credentials/);
});

test('invalid session and room objects return 400 without reaching Redis', async () => {
  const handler = createChatHandler({
    development: true,
    redis: async (...args) => {
      assert.equal(args[4], 'status');
      return JSON.stringify({ online: 1, country: 'IN' });
    },
  });
  const guest = client(handler);
  await guest.request('status');
  assert.equal((await guest.request('poll', { session: { toString: null } })).status, 400);
  assert.equal((await guest.request('ice', { room: { toString: null } })).status, 400);
});

test('stops reading oversized chat requests without a Content-Length header', async () => {
  let chunks = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      if (chunks === 3) {
        controller.close();
        return;
      }
      chunks += 1;
      controller.enqueue(new Uint8Array(25000));
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const handler = createChatHandler({
    development: true,
    redis: async () => assert.fail('An oversized request must never reach Redis.'),
  });
  const response = await handler(new Request('http://localhost/api/chat', { method: 'POST', body, duplex: 'half' }));
  assert.equal(response.status, 413);
  assert.equal(chunks, 2);
  assert.equal(cancelled, true);
});

const redisTest = { skip: !process.env.TEST_REDIS_URL && 'Set TEST_REDIS_URL to run the Redis integration test.' };

function redisFixture(t, clock = Date.now) {
  const redis = new Redis(process.env.TEST_REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 1500 });
  redis.on('error', () => {});
  const namespace = `umeworld-test:${randomUUID()}:`;
  t.after(async () => {
    try {
      const keys = await redis.keys(namespace + '*');
      if (keys.length) await redis.del(...keys);
    } finally {
      redis.disconnect();
    }
  });
  const handler = createChatHandler({
    development: true,
    redis: (command, script, keyCount, _base, action, guest, session, _now, data) =>
      redis.call(command, script, keyCount, namespace, action, guest, session, clock(), data),
  });
  return { redis, namespace, handler };
}

test('presence counts browsers once, removes closed tabs, and expires missed heartbeats', redisTest, async (t) => {
  let now = Date.now();
  const { handler } = redisFixture(t, () => now);
  const alice = client(handler);
  const bob = client(handler);
  const firstTab = { presenceId: randomUUID() };
  const secondTab = { presenceId: randomUUID() };
  const otherBrowser = { presenceId: randomUUID() };
  assert.equal((await alice.request('status')).data.online, 0);
  assert.equal((await alice.request('status', firstTab)).data.online, 1);
  assert.equal((await alice.request('status', secondTab)).data.online, 1);
  assert.equal((await bob.request('status', otherBrowser)).data.online, 2);
  assert.equal((await alice.request('presence-offline', firstTab)).status, 200);
  assert.equal((await bob.request('status')).data.online, 2);
  assert.equal((await alice.request('presence-offline', secondTab)).status, 200);
  assert.equal((await alice.request('status', firstTab)).data.online, 1);
  now += 36000;
  assert.equal((await bob.request('status')).data.online, 0);
});

test('a private invite stays out of the random queue and admits exactly one guest', redisTest, async (t) => {
  const { handler } = redisFixture(t);
  const host = client(handler);
  const guest = client(handler);
  const otherGuest = client(handler);
  const stranger = client(handler);
  await Promise.all([host, guest, otherGuest, stranger].map((browser) => browser.request('status')));
  const preferences = { mode: 'text', confirmedAdult: true };
  const created = await host.request('invite-create', preferences);
  assert.equal(created.status, 200);
  const invite = { ...preferences, inviteId: created.data.inviteId };
  assert.ok(invite.inviteId);
  assert.equal((await host.request('invite-create', invite)).data.inviteId, invite.inviteId);
  assert.equal((await stranger.request('join', { mode: 'text', language: '', confirmedAdult: true })).data.state, 'waiting');
  assert.equal((await host.request('poll')).data.state, 'waiting');
  assert.equal((await host.request('invite-join', { ...invite, session: randomUUID() })).status, 409);
  assert.equal((await guest.request('invite-join', { ...invite, mode: 'voice' })).status, 410);

  const contenders = [guest, otherGuest];
  const results = await Promise.all(contenders.map((browser) => browser.request('invite-join', invite)));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 410]);
  const winner = results.findIndex(({ status }) => status === 200);
  const { room } = results[winner].data;
  assert.ok(room);
  assert.equal((await contenders[winner].request('invite-join', invite)).data.room, room);
  assert.equal((await host.request('poll')).data.room, room);
  assert.equal((await stranger.request('poll')).data.state, 'waiting');
  assert.equal((await stranger.request('ice', { room })).status, 409);
});

test('a private invite expires or becomes unavailable when its host cancels', redisTest, async (t) => {
  let now = Date.now();
  const { handler } = redisFixture(t, () => now);
  const host = client(handler);
  const guest = client(handler);
  await Promise.all([host.request('status'), guest.request('status')]);
  const preferences = { mode: 'voice', confirmedAdult: true };
  const canceled = await host.request('invite-create', preferences);
  assert.equal(canceled.status, 200);
  assert.equal((await host.request('leave')).status, 200);
  assert.equal((await guest.request('invite-join', { ...preferences, inviteId: canceled.data.inviteId })).status, 410);
  host.reset();
  const expired = await host.request('invite-create', preferences);
  assert.equal(expired.status, 200);
  now += 600001;
  assert.equal((await guest.request('invite-join', { ...preferences, inviteId: expired.data.inviteId })).status, 410);
  assert.equal((await host.request('poll')).status, 410);
});

test('participant departure is retry-safe and a repeated report can block a rematch', redisTest, async (t) => {
    const { redis, namespace, handler } = redisFixture(t);
    const alice = client(handler);
    const bob = client(handler);
    const preferences = { mode: 'text', confirmedAdult: true, language: '' };
    await Promise.all([alice.request('status'), bob.request('status')]);
    assert.equal((await alice.request('join', preferences)).data.state, 'waiting');
    const { room } = (await bob.request('join', preferences)).data;
    assert.ok(room);
    assert.equal((await alice.request('poll')).data.room, room);
    assert.equal((await bob.request('leave')).status, 200);
    assert.equal((await bob.request('leave')).status, 200);
    assert.equal((await alice.request('poll')).data.state, 'ended');
    assert.equal((await alice.request('leave')).status, 200);
    assert.equal((await bob.request('join', preferences)).data.state, 'ended');

    assert.equal((await alice.request('report', { room, reason: 'spam' })).status, 200);
    assert.equal((await alice.request('report', { room, reason: 'spam', avoid: true })).status, 200);
    assert.equal(await redis.zcard(namespace + 'reports'), 1);
    alice.reset();
    bob.reset();
    assert.equal((await alice.request('join', preferences)).data.state, 'waiting');
    assert.equal((await bob.request('join', preferences)).data.state, 'waiting');
  });
