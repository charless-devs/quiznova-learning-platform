'use strict';

/**
 * The sign in door: how often one address may knock.
 *
 * The limits are lowered before the app is loaded so the test can reach the
 * 429 after a handful of requests instead of after a dozen.
 */

process.env.LOGIN_RATE_LIMIT = '3';
process.env.REGISTER_RATE_LIMIT = '2';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const app = require(path.join(ROOT, 'app'));
const db = require(path.join(ROOT, 'conn'));
const { createRateLimiter, resetRateLimits, clientKey } = require(path.join(ROOT, 'middleware', 'rateLimit'));

let server;
let base;

test.before(async () => {
    resetRateLimits();
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close().catch(() => {});
});

/* ------------------------------------------------------------------ */
/* The middleware on its own                                           */
/* ------------------------------------------------------------------ */

function fakeRes() {
    return {
        headers: {},
        statusCode: 200,
        body: null,
        setHeader(name, value) {
            this.headers[name] = value;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
}

function fakeReq(remote, headers) {
    return { headers: headers || {}, ip: remote, socket: { remoteAddress: remote } };
}

test('the limiter lets the first attempts through and refuses the ones after', () => {
    const limiter = createRateLimiter({ name: 'unit', max: 3, windowMs: 60000 });
    limiter.reset();

    const answers = [];
    for (let i = 0; i < 5; i += 1) {
        const res = fakeRes();
        let continued = false;
        limiter(fakeReq('10.0.0.1'), res, () => {
            continued = true;
        });
        answers.push({ continued, status: res.statusCode, body: res.body, headers: res.headers });
    }

    assert.strictEqual(answers.filter((a) => a.continued).length, 3, 'the first three pass');
    assert.strictEqual(answers[3].continued, false, 'the fourth is refused');
    assert.strictEqual(answers[3].status, 429);
    assert.strictEqual(answers[3].body.ok, false);
    assert.match(answers[3].body.error, /Too many attempts/i);
    assert.ok(Number(answers[3].headers['Retry-After']) >= 1, 'it says when to come back');

    // The counter of the limiter is visible on the way in, not only on 429.
    assert.strictEqual(answers[0].headers['X-RateLimit-Limit'], '3');
    assert.strictEqual(answers[0].headers['X-RateLimit-Remaining'], '2');
    assert.strictEqual(answers[2].headers['X-RateLimit-Remaining'], '0');
});

test('a limit of zero switches the protection off', () => {
    const limiter = createRateLimiter({ name: 'off', max: 0, windowMs: 60000 });

    for (let i = 0; i < 40; i += 1) {
        let continued = false;
        limiter(fakeReq('10.0.0.2'), fakeRes(), () => {
            continued = true;
        });
        assert.strictEqual(continued, true, 'nothing is ever refused');
    }
});

test('the counters of two addresses do not mix', () => {
    const limiter = createRateLimiter({ name: 'split', max: 1, windowMs: 60000 });
    limiter.reset();

    const first = fakeRes();
    let firstContinued = false;
    limiter(fakeReq('10.0.0.3'), first, () => {
        firstContinued = true;
    });
    assert.strictEqual(firstContinued, true);

    // The same address is now over the limit...
    const again = fakeRes();
    let againContinued = false;
    limiter(fakeReq('10.0.0.3'), again, () => {
        againContinued = true;
    });
    assert.strictEqual(againContinued, false, 'the same address is refused');
    assert.strictEqual(again.statusCode, 429);

    // ...a different one is not.
    const other = fakeRes();
    let otherContinued = false;
    limiter(fakeReq('10.0.0.4'), other, () => {
        otherContinued = true;
    });
    assert.strictEqual(otherContinued, true, 'another address has its own counter');
});

test('behind a proxy the first address of X-Forwarded-For is the visitor', () => {
    assert.strictEqual(clientKey(fakeReq('', { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' })), '203.0.113.9');
    assert.strictEqual(clientKey(fakeReq('', { 'x-forwarded-for': ' 203.0.113.9 ' })), '203.0.113.9');
    // Without the header the socket address of the proxy would count for
    // every visitor of the site.
    assert.strictEqual(clientKey(fakeReq('127.0.0.1')), '127.0.0.1');
});

/* ------------------------------------------------------------------ */
/* The real sign in endpoint                                           */
/* ------------------------------------------------------------------ */

test('the sign in refuses an address that guesses over and over', async () => {
    resetRateLimits();

    const statuses = [];
    for (let i = 0; i < 4; i += 1) {
        const res = await fetch(base + '/api/auth/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ identifier: 'nobody@quiznova.edu', password: 'guess-guess-guess' }),
        });
        statuses.push(res.status);
        if (i === 3) {
            const body = await res.json();
            assert.strictEqual(body.ok, false);
            assert.match(body.error, /Too many attempts/i);
            assert.ok(res.headers.get('retry-after'), 'the browser is told when to come back');
        }
    }

    assert.deepStrictEqual(statuses.slice(0, 3).every((s) => s !== 429), true, 'the first attempts reach the route');
    assert.strictEqual(statuses[3], 429, 'the fourth is refused before the password is looked at');
});

test('the sign up has its own counter', async () => {
    resetRateLimits();

    // REGISTER_RATE_LIMIT=2 - the sign in above does not eat into it.
    const first = await fetch(base + '/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fullName: 'Test Student', email: 'not-an-email', password: 'x' }),
    });
    assert.notStrictEqual(first.status, 429, 'the sign up starts with a full counter');

    const second = await fetch(base + '/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fullName: 'Test Student', email: 'still-not-an-email', password: 'x' }),
    });
    const third = await fetch(base + '/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fullName: 'Test Student', email: 'nope', password: 'x' }),
    });

    assert.notStrictEqual(second.status, 429);
    assert.strictEqual(third.status, 429, 'the third sign up from one address is refused');
});

test('resetting the counters lets a visitor in again', async () => {
    resetRateLimits();

    const blocked = await fetch(base + '/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier: 'anyone', password: 'anything' }),
    });
    assert.notStrictEqual(blocked.status, 429, 'a fresh counter lets the first attempt through');
});
