'use strict';

/**
 * The rules of the browser: the headers that a clickjacking layer, a
 * sniffing proxy or a chatty referrer would run into.
 *
 * The app is loaded in production mode, because that is the only mode in
 * which Strict-Transport-Security is sent - and it must not be sent over
 * plain http even then.
 */

process.env.NODE_ENV = 'production';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const app = require(path.join(ROOT, 'app'));
const db = require(path.join(ROOT, 'conn'));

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

/** The headers every answer of the app has to carry. */
const REQUIRED = {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-dns-prefetch-control': 'off',
};

function assertRequired(res, label) {
    Object.keys(REQUIRED).forEach((name) => {
        assert.strictEqual(res.headers.get(name), REQUIRED[name], `${label}: ${name}`);
    });

    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /frame-ancestors 'none'/, `${label}: frame-ancestors`);
    assert.ok((res.headers.get('permissions-policy') || '').includes('camera=()'), `${label}: camera is off`);
    assert.ok((res.headers.get('permissions-policy') || '').includes('microphone=()'), `${label}: microphone is off`);
}

test('a page carries the security headers', async () => {
    const res = await fetch(base + '/');
    assert.strictEqual(res.status, 200);
    assertRequired(res, 'page');
});

test('a static file carries them too', async () => {
    const res = await fetch(base + '/css/base.css');
    assert.strictEqual(res.status, 200);
    assertRequired(res, 'static');
    assert.ok(res.headers.get('content-type').includes('text/css'), 'the stylesheet is still a stylesheet');
});

test('the 404 page carries them', async () => {
    const res = await fetch(base + '/definitely-not-a-page');
    assert.strictEqual(res.status, 404);
    assertRequired(res, '404');
});

test('a JSON answer carries them', async () => {
    const res = await fetch(base + '/api/auth/me');
    assert.strictEqual(res.status, 401);
    assertRequired(res, 'json');
});

test('plain http does not get Strict-Transport-Security', async () => {
    // Sending it over http would make this browser demand https on
    // 127.0.0.1 for six months - the local run would break.
    const res = await fetch(base + '/');
    assert.strictEqual(res.headers.get('strict-transport-security'), null);
});

test('an https request behind a proxy does get Strict-Transport-Security', async () => {
    const res = await fetch(base + '/', { headers: { 'x-forwarded-proto': 'https' } });
    assert.strictEqual(res.status, 200);
    assert.match(res.headers.get('strict-transport-security') || '', /^max-age=\d+; includeSubDomains$/);
});

test('the page does not carry an inline script', async () => {
    // The views keep their scripts in a file, so a strict Content-Security-
    // Policy stays possible later on.
    const res = await fetch(base + '/');
    const body = await res.text();
    assert.ok(!/<script(?![^>]*\bsrc=)/.test(body), 'no inline script');
});
