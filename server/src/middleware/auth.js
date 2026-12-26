const { createHash, timingSafeEqual } = require("node:crypto");
const mongoose = require("mongoose");
const { HttpError } = require("../lib/errors");

const User = mongoose.model("User");

// Google's public signing keys for Firebase ID tokens. Verifying a token needs
// these and the project ID, not a service account.
const JWKS_URL =
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

// jose is ESM-only, so it is loaded with import() and shared between requests.
let verifier;
function loadVerifier() {
    verifier ??= import("jose").then(({ createRemoteJWKSet, jwtVerify, errors }) => ({
        jwtVerify,
        errors,
        keys: createRemoteJWKSet(new URL(JWKS_URL)),
    }));
    return verifier;
}

function firebaseProjectId() {
    return (
        process.env.FIREBASE_PROJECT_ID ||
        process.env.REACT_APP_FINBERRY_PROJECT_ID ||
        ""
    ).trim();
}

function bearerToken(req) {
    const match = /^Bearer (.+)$/i.exec(req.get("authorization") || "");
    return match ? match[1].trim() : null;
}

async function verifyIdToken(token) {
    const projectId = firebaseProjectId();
    if (!projectId) {
        // Fail closed: without a project ID any Firebase project's token would do.
        console.error("FIREBASE_PROJECT_ID is not set, so sign-in cannot be verified.");
        throw new HttpError(503, "Sign-in is unavailable right now.");
    }

    const { jwtVerify, keys, errors } = await loadVerifier();
    let payload;
    try {
        ({ payload } = await jwtVerify(token, keys, {
            algorithms: ["RS256"],
            issuer: `https://securetoken.google.com/${projectId}`,
            audience: projectId,
            requiredClaims: ["sub", "iat", "exp", "auth_time"],
        }));
    } catch (e) {
        // Bad tokens are the caller's problem; failing to load the keys is ours.
        const badToken =
            e instanceof errors.JOSEError &&
            !(e instanceof errors.JWKSTimeout) &&
            !(e instanceof errors.JWKSInvalid) &&
            e.code !== "ERR_JOSE_GENERIC";
        if (badToken) throw new HttpError(401, "Your session has expired. Please log in again.");
        console.error("Could not load the Firebase signing keys:", e.message);
        throw new HttpError(503, "Sign-in is unavailable right now.");
    }

    const now = Date.now() / 1000 + 60;
    if (!payload.sub || payload.iat > now || !(payload.auth_time <= now)) {
        throw new HttpError(401, "Your session has expired. Please log in again.");
    }

    return {
        uid: payload.sub,
        email: typeof payload.email === "string" ? payload.email : null,
        emailVerified: payload.email_verified === true,
    };
}

// Admins are listed in the environment by Firebase UID. User.permissionLevel is
// not used: it was writable by anyone for as long as the API had no
// authentication, so the stored values prove nothing.
function isAdmin(claims) {
    const admins = (process.env.ADMIN_FIREBASE_UIDS || "").split(",").map((uid) => uid.trim());
    return admins.filter(Boolean).includes(claims.uid);
}

const sameEmail = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// The user record for a verified token, or null when they have not registered.
//
// Records created before firebaseUid existed are matched by email once and then
// tied to that Firebase account, so an account that later takes over the same
// address cannot inherit the record without proving it owns the address.
async function findUserForClaims({ uid, email, emailVerified }) {
    const linked = await User.findOne({ firebaseUid: uid });
    if (linked) return linked;
    if (!email) return null;

    // Firebase lowercases emails; older records keep whatever case was typed.
    const user =
        (await User.findOne({ email }).select("+firebaseUid")) ||
        (await User.findOne({ email })
            .collation({ locale: "en", strength: 2 })
            .select("+firebaseUid"));
    if (!user) return null;

    const previousUid = user.firebaseUid ?? null;
    if (previousUid && !emailVerified) {
        throw new HttpError(403, "This email belongs to a different sign-in.");
    }
    const { matchedCount } = await User.updateOne(
        { _id: user._id, firebaseUid: previousUid },
        { $set: { firebaseUid: uid } }
    );
    // Lost a race with another request: only fine if it linked this same account.
    return matchedCount === 1 ? user : User.findOne({ _id: user._id, firebaseUid: uid });
}

// Sets req.auth and req.isAdmin from the token, or rejects the request.
async function authenticate(req) {
    if (req.auth) return;
    const token = bearerToken(req);
    if (!token) throw new HttpError(401, "Please log in to continue.");
    req.auth = await verifyIdToken(token);
    req.isAdmin = isAdmin(req.auth);
}

async function requireAuth(req, res, next) {
    await authenticate(req);
    next();
}

// Also sets req.user, and rejects people who have not finished registering.
async function requireUser(req, res, next) {
    await authenticate(req);
    req.user ??= await findUserForClaims(req.auth);
    if (!req.user) throw new HttpError(403, "Finish registering before doing that.");
    next();
}

async function requireAdmin(req, res, next) {
    await authenticate(req);
    if (!req.isAdmin) throw new HttpError(403, "You do not have permission to do that.");
    next();
}

// Admins do not need a user record; everyone else does.
async function requireUserOrAdmin(req, res, next) {
    await authenticate(req);
    return req.isAdmin ? next() : requireUser(req, res, next);
}

// For public reads that show a little more to the person they are about. A bad
// token is treated as signed out, so these keep working when auth is down.
async function optionalUser(req, res, next) {
    if (bearerToken(req)) {
        try {
            await authenticate(req);
            req.user = await findUserForClaims(req.auth);
        } catch (e) {
            if (!(e instanceof HttpError)) throw e;
        }
    }
    next();
}

// Scheduled jobs: an admin, or a scheduler holding CRON_SECRET.
async function requireJobRunner(req, res, next) {
    const secret = process.env.CRON_SECRET || "";
    const token = bearerToken(req);
    if (secret.length >= 16 && token) {
        const digest = (value) => createHash("sha256").update(value).digest();
        if (timingSafeEqual(digest(token), digest(secret))) return next();
    }
    return requireAdmin(req, res, next);
}

// Clients still send the acting user's email. It never decides who is acting;
// it only has to agree with the token.
function isOwnEmail(req, email) {
    return sameEmail(email, req.auth?.email) || sameEmail(email, req.user?.email);
}

function assertOwnEmail(req, email) {
    if (email !== undefined && !isOwnEmail(req, email)) {
        throw new HttpError(403, "You can only do that for your own account.");
    }
}

function assertOwnId(req, id) {
    if (id === undefined) return;
    if (!req.user || String(req.user._id) !== id.toLowerCase()) {
        throw new HttpError(403, "You can only do that for your own account.");
    }
}

module.exports = {
    requireAuth,
    requireUser,
    requireAdmin,
    requireUserOrAdmin,
    optionalUser,
    requireJobRunner,
    isOwnEmail,
    assertOwnEmail,
    assertOwnId,
    findUserForClaims,
};
