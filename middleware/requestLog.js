'use strict';

/**
 * QuizNova - one line per request.
 *
 * When the app is started with `npm start` it prints what it is doing:
 *
 *     [http] GET /dashboard 200 12 ms
 *     [http] POST /api/attempts 500 843 ms
 *
 * The level decides how much comes out (LOG_LEVEL):
 *
 *     silent   nothing
 *     error    only the answers that failed (5xx)
 *     warn     the failures and the slow requests
 *     info     every request  <- the default of a running server
 *     debug    every request, including the health probe
 *
 * A run of `npm test` stays quiet: Node sets NODE_TEST_CONTEXT in the
 * children of `node --test`, and the logger is silent there - otherwise
 * every request of the suite would land in the middle of the report.
 * LOG_LEVEL always wins, so `LOG_LEVEL=info npm test` brings them back.
 *
 * The health probe is skipped at `info`: a monitor asks it every few
 * seconds and would drown the log.
 */

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };

/** Requests slower than this are called out even when they succeeded. */
const DEFAULT_SLOW_MS = 1000;

/** A short local time stamp: 14:03:07 */
function clock(date = new Date()) {
    return date.toTimeString().slice(0, 8);
}

/**
 * The level the middleware ends up using.
 *
 * `LOG_LEVEL` wins, then an explicit option, then the default of a running
 * server (`info`) - except under `node --test`, where it is `silent`.
 *
 * @param {string} [level] the option of the caller
 * @returns {number}       the value in LEVELS
 */
function resolveLevel(level) {
    const fallback = process.env.LOG_LEVEL || (process.env.NODE_TEST_CONTEXT ? 'silent' : 'info');
    const wanted = String(level === undefined ? fallback : level).toLowerCase();
    return LEVELS[wanted] !== undefined ? LEVELS[wanted] : LEVELS.info;
}

/**
 * The middleware.
 *
 * @param {object} [options]
 * @param {string} [options.level]  silent | error | warn | info | debug
 * @param {number} [options.slowMs]  a slower request is reported as slow
 * @param {function} [options.out]   where the line goes (console.log)
 */
function requestLog(options = {}) {
    const level = resolveLevel(options.level);
    const slowMs = Number(options.slowMs) > 0 ? Number(options.slowMs) : DEFAULT_SLOW_MS;
    const out = typeof options.out === 'function' ? options.out : (line) => console.log(line);

    if (level <= LEVELS.silent) {
        return function silentLog(req, res, next) {
            next();
        };
    }

    return function logRequest(req, res, next) {
        const startedAt = process.hrtime.bigint();
        let reported = false;

        const report = (aborted) => {
            // "finish" and "close" both fire for a normal answer - only the
            // first one counts.
            if (reported) return;
            reported = true;

            const ms = Number((process.hrtime.bigint() - startedAt) / 1000000n);
            const status = aborted ? (res.statusCode || 499) + ' (closed)' : String(res.statusCode || 0);
            const path = req.originalUrl || req.url || '/';

            // The health probe only shows up when the level asks for it.
            const probe = path.startsWith('/api/health');
            const entryLevel = probe ? LEVELS.debug : statusLevel(res.statusCode, ms, slowMs, aborted);

            if (entryLevel > level) return;

            out(`${clock()} [http] ${req.method} ${path} ${status} ${ms} ms`);
        };

        res.on('finish', () => report(false));
        // A browser that walked away closes the response before it was
        // written - that is worth a line at `warn`.
        res.on('close', () => report(!res.writableEnded));

        next();
    };
}

/** Which level a finished answer belongs to. */
function statusLevel(statusCode, ms, slowMs, aborted) {
    if (aborted) return LEVELS.warn;
    if (statusCode >= 500) return LEVELS.error;
    if (statusCode >= 400) return LEVELS.warn;
    if (ms >= slowMs) return LEVELS.warn;
    return LEVELS.info;
}

module.exports = {
    requestLog,
    resolveLevel,
    statusLevel,
    LEVELS,
    DEFAULT_SLOW_MS,
};
