const cors = require("cors");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const { HttpError } = require("../lib/errors");

// Browsers may only read responses from the origins in ALLOWED_ORIGINS. Requests
// are authorised by a bearer token rather than cookies, so other sites gain
// nothing by calling this API; when the list is unset any origin is allowed so
// that a missing setting does not take the site down.
function corsPolicy() {
    const origins = (process.env.ALLOWED_ORIGINS || "")
        .split(",")
        .map((origin) => origin.trim().replace(/\/+$/, ""))
        .filter(Boolean);
    if (!origins.length && process.env.VERCEL) {
        console.warn("ALLOWED_ORIGINS is not set, so any website can read this API.");
    }
    return cors({ origin: origins.length ? origins : "*", maxAge: 86400 });
}

// Counters live in memory, so on Vercel each instance counts separately. This
// slows down abuse from one address; it is not a hard limit.
function limiter(limit, windowMinutes, { byUser = false } = {}) {
    return rateLimit({
        windowMs: windowMinutes * 60 * 1000,
        limit,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        keyGenerator: (req) => (byUser && req.auth?.uid) || ipKeyGenerator(req.ip),
        handler: (req, res) =>
            res.status(429).json({ msg: "Too many requests. Please wait a moment and try again." }),
    });
}

function hasOperatorKey(value, depth = 0) {
    if (!value || typeof value !== "object") return false;
    if (depth > 20) return true;
    return Object.entries(value).some(
        ([key, child]) =>
            key.startsWith("$") || key === "__proto__" || hasOperatorKey(child, depth + 1)
    );
}

// Second line of defence behind lib/input.js: no legitimate request contains a
// Mongo operator, in the body or as a bracketed query key (?email[$ne]=x).
function rejectOperators(req, res, next) {
    const badQuery = Object.keys(req.query).some((key) => /[$[\]]|__proto__/.test(key));
    if (badQuery || hasOperatorKey(req.body)) {
        throw new HttpError(400, "The request contains fields that are not allowed.");
    }
    next();
}

module.exports = { corsPolicy, limiter, rejectOperators };
