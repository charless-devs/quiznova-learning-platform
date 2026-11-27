'use strict';

/**
 * QuizNova - the health check.
 *
 *   GET /api/health          the app answers at all (liveness)
 *   GET /api/health?ready=1  the app can reach its database (readiness)
 *
 * The probe a monitor, a load balancer or the dashboard of a host calls. It
 * needs no session, it never reads a table beyond "SELECT 1", and it says
 * nothing about the installation: no names, no addresses, no settings - the
 * body carries a version, a counter and whether the database answered.
 *
 * The two answers, because this app runs without a database on purpose
 * (demo mode - see the start up message of app.js):
 *
 *   liveness   200 always          the process answers, so restarting it
 *                                   would not help
 *   readiness  503 when the        the database is not there, so routing
 *              database is away     traffic here would fail the page
 */

const express = require('express');

const db = require('../conn');
const pkg = require('../package.json');

const router = express.Router();

/** When the process started - a fresh number on every deploy. */
const startedAt = Date.now();

router.get('/health', async (req, res) => {
    const askedAt = Date.now();
    const reachable = await db.ping();
    const latencyMs = Date.now() - askedAt;

    const payload = {
        ok: reachable,
        status: reachable ? 'ok' : 'degraded',
        version: pkg.version,
        uptimeSeconds: Math.round(process.uptime()),
        startedAt: new Date(startedAt).toISOString(),
        checkedAt: new Date().toISOString(),
        database: {
            reachable: reachable,
            latencyMs: latencyMs,
        },
    };

    if (!reachable) {
        const last = db.getLastError();
        // The driver's error code only - the host, the port and the user of
        // the database never leave the server (a raw message would carry
        // "Can't connect to MySQL server on 'localhost:3307'").
        payload.database.error = (last && last.code) || 'unreachable';
    }

    const ready = req.query.ready === '1' || req.query.ready === 'true';
    if (ready && !reachable) {
        return res.status(503).json(payload);
    }

    return res.json(payload);
});

module.exports = router;
