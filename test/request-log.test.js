'use strict';

const test = require('node:test');
const assert = require('node:assert');
const express = require('express');

const { requestLog, resolveLevel, statusLevel, LEVELS } = require('../middleware/requestLog');

function startApp() {
    const app = express();
    app.use(requestLog({ level: 'info', out: () => {} }));
    app.get('/ok', (req, res) => res.json({ ok: true }));
    app.get('/slow', (req, res) => setTimeout(() => res.json({ ok: true }), 30));
    app.get('/bad', (req, res) => res.status(400).json({ ok: false }));
    app.get('/error', (req, res) => res.status(500).json({ ok: false }));

    const server = app.listen(0);
    return new Promise((resolve) => {
        server.once('listening', () => resolve({
            server,
            base: `http://127.0.0.1:${server.address().port}`,
        }));
    });
}

test('request log middleware can silence output', () => {
    const middleware = requestLog({ level: 'silent' });
    let nextCalled = false;

    middleware({}, {}, () => {
        nextCalled = true;
    });

    assert.strictEqual(nextCalled, true);
});

test('request log middleware reads LOG_LEVEL from the environment', () => {
    process.env.LOG_LEVEL = 'silent';
    const middleware = requestLog();
    let nextCalled = false;

    middleware({}, {}, () => {
        nextCalled = true;
    });

    assert.strictEqual(nextCalled, true);
    delete process.env.LOG_LEVEL;
});

test('request log middleware reports responses', async () => {
    const lines = [];
    const app = express();
    app.use(requestLog({ level: 'debug', slowMs: 10, out: (line) => lines.push(line) }));
    app.get('/api/health', (req, res) => res.json({ ok: true }));
    app.get('/slow', (req, res) => setTimeout(() => res.json({ ok: true }), 20));

    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;

    await fetch(base + '/api/health');
    await fetch(base + '/slow');
    await new Promise((resolve) => setTimeout(resolve, 30));
    await new Promise((resolve) => server.close(resolve));

    assert.ok(lines.some((line) => line.includes('GET /api/health')));
    assert.ok(lines.some((line) => line.includes('GET /slow')));
});

test('request status levels separate errors, slow answers and normal answers', () => {
    assert.strictEqual(statusLevel(500, 5, 1000, false), LEVELS.error);
    assert.strictEqual(statusLevel(404, 5, 1000, false), LEVELS.warn);
    assert.strictEqual(statusLevel(200, 1200, 1000, false), LEVELS.warn);
    assert.strictEqual(statusLevel(200, 5, 1000, false), LEVELS.info);
    assert.strictEqual(statusLevel(0, 5, 1000, true), LEVELS.warn);
});

test('the test runner does not drown its own report in request lines', () => {
    delete process.env.LOG_LEVEL;

    // Node sets NODE_TEST_CONTEXT in the children of `node --test`. Without
    // this rule every request of the suite would land in the middle of the
    // report of the runner.
    assert.ok(process.env.NODE_TEST_CONTEXT, 'this file is running under the test runner');
    assert.strictEqual(resolveLevel(undefined), LEVELS.silent, 'silent by default in a test run');

    process.env.LOG_LEVEL = 'debug';
    assert.strictEqual(resolveLevel(undefined), LEVELS.debug, 'LOG_LEVEL always wins');
    delete process.env.LOG_LEVEL;

    assert.strictEqual(resolveLevel('warn'), LEVELS.warn, 'an explicit level wins over the default');
    assert.strictEqual(resolveLevel('nonsense'), LEVELS.info, 'a broken value falls back to info');
});
