const { HttpError } = require("../lib/errors");

function notFound(req, res) {
    res.status(404).json({ msg: "Not found." });
}

// Only HttpError messages reach the caller. Database and library errors describe
// internals, so they are translated here or logged and hidden.
function errorHandler(err, req, res, next) {
    if (res.headersSent) return next(err);

    if (err instanceof HttpError) {
        return res.status(err.status).json({ msg: err.message, ...err.extra });
    }
    if (err.name === "ValidationError" && err.errors) {
        const fields = Object.keys(err.errors).join(", ");
        return res.status(400).json({ msg: `Missing or invalid: ${fields}.` });
    }
    if (err.name === "CastError") {
        return res.status(400).json({ msg: "The request contains an invalid value." });
    }
    if (err.code === 11000) {
        return res.status(409).json({ msg: "That already exists." });
    }
    if (err.type === "entity.too.large") {
        return res.status(413).json({ msg: "The request is too large." });
    }
    // Malformed JSON, bad URL encoding and similar, raised by Express itself.
    if (err.status >= 400 && err.status < 500) {
        return res.status(err.status).json({ msg: "The request could not be read." });
    }

    console.error(`${req.method} ${req.path} failed:`, err);
    return res.status(500).json({ msg: "Something went wrong. Please try again." });
}

module.exports = { notFound, errorHandler };
