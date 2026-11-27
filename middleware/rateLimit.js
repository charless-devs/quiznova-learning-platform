'use strict';

/**
 * QuizNova - how often one visitor may try.
 *
 * The sign in, the sign up and the password change are the only doors into
 * the app, so they are the only places where a script guessing passwords is
 * useful. A small counter in the memory of the process stops a bot that
 * sends one request after another.
 *
 * Why the memory and not a table: a serverless instance has its own memory,
 * every instance protects itself, and the protection must not depend on the
 * database being reachable - otherwise the attacker takes the database down
 * first and the limiter stops working.
 *
 * Switch it off with LOGIN_RATE_LIMIT=0 (or REGISTER_RATE_LIMIT=0 ...).
 */

const { rateLimit: limits } = require('../config');

/** key -> { count, resetAt } */
const buckets = new Map();

/** When the expired buckets were swept the last time. */
let lastSweep = 0;

/**
 * The address the attempts are counted for.
 *
 * Behind Vercel, nginx or Cloudflare the socket address is the proxy of
 * everybody, so the first address of X-Forwarded-For is the visitor.
 */
function clientKey(req) {
    const forwarded = req.headers ? req.headers['x-forwarded-for'] : '';
    if (typeof forwarded === 'string' && forwarded.trim()) {
        const first = forwarded.split(',')[0].trim();
        if (first) return first;
    }

    if (req.ip) return req.ip;
    if (req.socket && req.socket.remoteAddress) return req.socket.remoteAddress;
    return 'unknown';
}

/** Drops the buckets whose window has passed. */
function sweep(now) {
    if (now - lastSweep < 30000) return;
    lastSweep = now;

    buckets.forEach((bucket, key) => {
        if (bucket.resetAt <= now) buckets.delete(key);
    });
}

/**
 * Builds the middleware.
 *
 * @param {object} options
 * @param {string} options.name      the bucket of this endpoint (so the sign
 *                                   in and the sign up do not share a counter)
 * @param {number} options.max       attempts inside the window, 0 = switched off
 * @param {number} options.windowMs  how long the window is
 * @param {function} [options.keyOf] builds the visitor key of a request
 */
function createRateLimiter(options = {}) {
    const name = options.name || 'default';
    const configuredMax = Number(options.max);
    const max = Number.isFinite(configuredMax) ? configuredMax : limits.defaultMax;
    const windowMs = Number(options.windowMs) > 0 ? Number(options.windowMs) : limits.defaultWindowMs;
    const keyOf = typeof options.keyOf === 'function' ? options.keyOf : clientKey;

    const limiter = function rateLimit(req, res, next) {
        // LOGIN_RATE_LIMIT=0 turns the protection off.
        if (max <= 0) return next();

        const now = Date.now();
        sweep(now);

        const key = name + '|' + keyOf(req);
        let bucket = buckets.get(key);

        if (!bucket || bucket.resetAt <= now) {
            bucket = { count: 0, resetAt: now + windowMs };
            buckets.set(key, bucket);
        }

        bucket.count += 1;

        const remaining = Math.max(0, max - bucket.count);
        res.setHeader('X-RateLimit-Limit', String(max));
        res.setHeader('X-RateLimit-Remaining', String(remaining));
        res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

        if (bucket.count > max) {
            const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
            res.setHeader('Retry-After', String(retryAfter));

            return res.status(429).json({
                ok: false,
                error:
                    'Too many attempts from this address - please wait ' +
                    retryAfter +
                    ' seconds before trying again.',
            });
        }

        return next();
    };

    limiter.reset = function reset() {
        buckets.clear();
        lastSweep = 0;
    };

    return limiter;
}

/** Forgets every counter (the tests use it between cases). */
function resetRateLimits() {
    buckets.clear();
    lastSweep = 0;
}

/** How many visitors are inside a window right now - handy in the tests. */
function activeBuckets() {
    return buckets.size;
}

module.exports = {
    createRateLimiter,
    clientKey,
    resetRateLimits,
    activeBuckets,
};
