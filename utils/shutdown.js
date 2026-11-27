'use strict';

/**
 * QuizNova - stopping the server.
 *
 * Ctrl+C or a stop of the process must not cut a student in the middle of a
 * submission: the server stops taking new connections, the requests that are
 * already running get the rest of the window to finish, and only then is the
 * pool of the database closed.
 *
 * Why a deadline at all: a request can be stuck (a database that stopped
 * answering, a video upload of 200 MB). Without a deadline the process would
 * sit there forever and the host would have to kill it the hard way - with
 * the running work lost.
 *
 * The same code runs for SIGINT (Ctrl+C) and SIGTERM (the stop of a host or
 * of a container).
 */

/** How long the running requests get before the connections are closed. */
const DEFAULT_TIMEOUT_MS = 10000;

/** Reads a timeout out of the environment (SHUTDOWN_TIMEOUT in seconds). */
function timeoutFromEnv(fallback) {
    const fromEnv = Number(process.env.SHUTDOWN_TIMEOUT);
    if (!Number.isFinite(fromEnv) || fromEnv <= 0) return fallback;
    return Math.round(fromEnv * 1000);
}

/**
 * Stops the server and closes the database.
 *
 * @param {object} options
 * @param {import('http').Server} options.server
 * @param {function} [options.closeDatabase] closes the pool, called last
 * @param {number} [options.timeoutMs]  how long the running requests get
 * @param {function} [options.log]
 * @param {string} [options.signal]     the signal that asked for the stop
 * @returns {Promise<number>}           0 for a clean stop, 1 on a deadline
 */
async function shutdown(options = {}) {
    const { server, closeDatabase } = options;
    const timeoutMs = options.timeoutMs > 0 ? options.timeoutMs : timeoutFromEnv(DEFAULT_TIMEOUT_MS);
    const log = typeof options.log === 'function' ? options.log : console.log;
    const signal = options.signal ? `${options.signal} - ` : '';

    log(`[server] ${signal}finishing the requests that are still running ...`);

    /** Resolves when the server stopped accepting and answering. */
    const closed = new Promise((resolve) => {
        if (!server || !server.listening) return resolve(true);
        server.close(() => resolve(true));
        return undefined;
    });

    let deadline;
    const expired = await Promise.race([
        closed.then(() => false),
        new Promise((resolve) => {
            deadline = setTimeout(() => resolve(true), timeoutMs);
        }),
    ]);

    let exitCode = 0;

    if (expired) {
        exitCode = 1;
        log(`[server] still running after ${timeoutMs} ms - closing the open connections`);

        // Idle connections are the common case (a browser that keeps the
        // socket open), the rest is dropped after another second.
        if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();

        const gone = await Promise.race([
            closed.then(() => true),
            new Promise((resolve) => setTimeout(() => resolve(false), 1000)),
        ]);

        if (!gone && typeof server.closeAllConnections === 'function') {
            server.closeAllConnections();
            await closed;
        }
    }

    clearTimeout(deadline);

    if (typeof closeDatabase === 'function') {
        try {
            await closeDatabase();
        } catch (err) {
            // The server is already stopped - a pool that would not close is
            // no reason to report a broken shutdown.
            log(`[server] the database could not be closed: ${err.message}`);
        }
    }

    log(exitCode === 0 ? '[server] stopped.' : '[server] stopped with a deadline.');
    return exitCode;
}

module.exports = {
    shutdown,
    DEFAULT_TIMEOUT_MS,
    timeoutFromEnv,
};
