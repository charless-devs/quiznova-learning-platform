'use strict';

/**
 * QuizNova - the security headers.
 *
 * Every response carries a small set of rules that tell the browser how far
 * the page may reach. They cost nothing, they are answered before the routes
 * run, and none of them changes what the page looks like.
 *
 *   nosniff                 a file that says it is a stylesheet is never
 *                           executed as JavaScript (a wrong Content-Type on
 *                           an upload cannot become script)
 *   X-Frame-Options         the pages of QuizNova are never shown inside
 *                           somebody else's frame, so a clickjacking layer
 *                           over the sign in form is impossible
 *   frame-ancestors         the same rule in the modern header - the browser
 *                           reads either one
 *   Referrer-Policy         the address of the page (with its lesson and its
 *                           id) is sent to another site on purpose only
 *   Permissions-Policy      the camera, the microphone and the location stay
 *                           off until a page asks for them
 *   Strict-Transport-       a browser that already knows the site is https
 *   Security                never falls back to plain http - only sent on a
 *                           secure request, so a local http run is untouched
 */

/** The permissions no page of this app asks for. */
const PERMISSIONS_POLICY = [
    'accelerometer=()',
    'autoplay=()',
    'camera=()',
    'display-capture=()',
    'encrypted-media=()',
    'fullscreen=(self)',
    'geolocation=()',
    'gyroscope=()',
    'magnetometer=()',
    'microphone=()',
    'midi=()',
    'payment=()',
    'usb=()',
    'xr-spatial-tracking=()',
].join(', ');

/** True when the request came in over https (a proxy sets the header). */
function isSecure(req) {
    if (req.secure) return true;
    const forwarded = req.headers ? req.headers['x-forwarded-proto'] : '';
    return String(forwarded).split(',')[0].trim().toLowerCase() === 'https';
}

/**
 * The middleware.
 *
 * @param {object} [options]
 * @param {boolean} [options.hsts]  send Strict-Transport-Security (on by
 *                                  default in production)
 */
function securityHeaders(options = {}) {
    const hsts = options.hsts !== undefined ? options.hsts : process.env.NODE_ENV === 'production';

    return function applySecurityHeaders(req, res, next) {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
        res.setHeader('X-DNS-Prefetch-Control', 'off');

        // Six months. Only on a secure request: sending it over http would
        // make the browser demand https on this host even for a local run.
        if (hsts && isSecure(req)) {
            res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
        }

        next();
    };
}

module.exports = {
    securityHeaders,
    PERMISSIONS_POLICY,
    isSecure,
};
