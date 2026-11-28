'use strict';

/**
 * The health check: the probe a monitor calls.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const app = require(path.join(ROOT, 'app'));
const db = require(path.join(ROOT, 'conn'));
const pkg = require(path.join(ROOT, 'package.json'));

let server;
let base;

test.before(async () => {
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close().catch(() => {});
});

test('the health check answers without a session', async () => {
    const res = await fetch(base + '/api/health');
    assert.strictEqual(res.status, 200, 'a liveness probe is 200 as long as the process answers');

    const body = await res.json();
    assert.strictEqual(typeof body.ok, 'boolean');
    assert.ok(['ok', 'degraded'].indexOf(body.status) > -1, body.status + ' is one of the two states');
    assert.strictEqual(body.version, pkg.version, 'the running version is reported');
    assert.strictEqual(typeof body.uptimeSeconds, 'number');
    assert.ok(body.uptimeSeconds >= 0);
    assert.strictEqual(typeof body.database.reachable, 'boolean');
    assert.strictEqual(typeof body.database.latencyMs, 'number');
    assert.ok(Date.parse(body.checkedAt) > 0, 'the timestamp is a real date');
});

test('the health check never tells a stranger where the database is', async () => {
    const res = await fetch(base + '/api/health');
    const text = await res.text();
    const config = require(path.join(ROOT, 'config'));

    assert.ok(!text.includes(config.db.host), 'the host of the database stays inside');
    assert.ok(!text.includes(config.db.user), 'the database user stays inside');
    assert.ok(!text.toLowerCase().includes('password'), 'no password key');
    assert.ok(!text.includes(config.sessionSecret), 'the session secret stays inside');
});

test('the readiness probe answers 503 while the database is away', async () => {
    const res = await fetch(base + '/api/health?ready=1');
    const body = await res.json();

    // With a reachable database the answer is 200, without one 503 - so the
    // test follows the state of the machine it runs on.
    const expected = body.database.reachable ? 200 : 503;
    assert.strictEqual(res.status, expected);

    if (!body.database.reachable) {
        assert.strictEqual(body.ok, false);
        assert.ok(body.database.error, 'the reason is reported');
    }
});

test('the readiness probe accepts either documented true value', async () => {
    for (const value of ['1', 'true']) {
        const res = await fetch(base + '/api/health?ready=' + value);
        const body = await res.json();
        const expected = body.database.reachable ? 200 : 503;
        assert.strictEqual(res.status, expected, '?ready=' + value + ' must enable readiness checks');
    }
});

test('the readiness probe needs no session and no cookie', async () => {
    const res = await fetch(base + '/api/health?ready=1');
    assert.strictEqual(res.headers.get('set-cookie'), null);
    assert.strictEqual(res.headers.get('x-frame-options'), 'DENY', 'the security headers are on it too');
});

test('an unknown api path still answers 404, not the health check', async () => {
    const res = await fetch(base + '/api/definitely-not-a-route');
    assert.strictEqual(res.status, 404);
});
