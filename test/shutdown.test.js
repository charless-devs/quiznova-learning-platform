'use strict';

/**
 * Stopping the server: the request that is still running gets its answer,
 * the pool of the database closes and the process may leave.
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

const { shutdown, timeoutFromEnv } = require('../utils/shutdown');

function listening(server) {
    return new Promise((resolve) => {
        server.once('listening', resolve);
        server.listen(0, '127.0.0.1');
    });
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

test('a request that is still running is allowed to finish', async () => {
    const server = http.createServer((req, res) => {
        setTimeout(() => {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ done: true }));
        }, 250);
    });

    await listening(server);
    const port = server.address().port;

    const pending = fetch(`http://127.0.0.1:${port}/`);
    await sleep(60); // the request is inside the server now

    const logs = [];
    let databaseClosed = false;

    const code = await shutdown({
        server,
        timeoutMs: 5000,
        log: (line) => logs.push(line),
        closeDatabase: async () => {
            databaseClosed = true;
        },
    });

    const body = await (await pending).json();

    assert.strictEqual(body.done, true, 'the answer still reached the client');
    assert.strictEqual(code, 0, 'a clean stop is exit code 0');
    assert.strictEqual(databaseClosed, true, 'the pool of the database is closed last');
    assert.ok(logs.some((line) => line.includes('finishing the requests')), 'it says what it is doing');
    assert.ok(logs.some((line) => line.includes('stopped.')), 'it says when it is done');

    // The port does not answer any more.
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`), 'no new connection is accepted');
});

test('a request that never answers cannot hold the process', async () => {
    const server = http.createServer(() => {
        // Never writes a byte - the deadline has to end this.
    });

    await listening(server);
    const port = server.address().port;

    const hanging = fetch(`http://127.0.0.1:${port}/`);
    // The shutdown destroys this connection - the rejection is expected.
    hanging.catch(() => null);
    await sleep(40);

    const logs = [];
    const started = Date.now();
    const code = await shutdown({ server, timeoutMs: 200, log: (line) => logs.push(line) });

    assert.strictEqual(code, 1, 'the deadline is reported as a broken stop');
    assert.ok(Date.now() - started < 5000, 'it does not wait forever');
    assert.ok(
        logs.some((line) => line.includes('closing the open connections')),
        'it says that it had to force the stop'
    );

    await assert.rejects(fetch(`http://127.0.0.1:${port}/`), 'the connections were closed');
});

test('a server that already stopped is not a problem', async () => {
    const server = http.createServer(() => {});
    await listening(server);
    await new Promise((resolve) => server.close(resolve));

    const logs = [];
    const code = await shutdown({ server, log: (line) => logs.push(line) });

    assert.strictEqual(code, 0);
    assert.ok(logs.some((line) => line.includes('stopped.')));
});

test('the timeout can be set with SHUTDOWN_TIMEOUT in seconds', () => {
    assert.strictEqual(timeoutFromEnv(10000), 10000, 'nothing in the environment');

    process.env.SHUTDOWN_TIMEOUT = '2.5';
    assert.strictEqual(timeoutFromEnv(10000), 2500);

    process.env.SHUTDOWN_TIMEOUT = 'nonsense';
    assert.strictEqual(timeoutFromEnv(10000), 10000);

    delete process.env.SHUTDOWN_TIMEOUT;
});
