const { HttpError } = require("./errors");

// Request values are untrusted JSON or query strings. Everything that ends up in
// a Mongo filter or document goes through one of these, so objects and arrays
// (e.g. {"$ne": null}) are rejected instead of being read as query operators.

// Returns a trimmed string, or undefined when the value is absent.
function optionalString(value, name, { max = 200, pattern } = {}) {
    if (value == null || value === "") return undefined;
    if (typeof value !== "string") throw new HttpError(400, `${name} must be text.`);
    const text = value.trim();
    if (!text) return undefined;
    if (text.length > max) throw new HttpError(400, `${name} is too long.`);
    if (pattern && !pattern.test(text)) throw new HttpError(400, `${name} is not valid.`);
    return text;
}

function requiredString(value, name, options) {
    const text = optionalString(value, name, options);
    if (text === undefined) throw new HttpError(400, `${name} is required.`);
    return text;
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;

function optionalId(value, name) {
    return optionalString(value, name, { pattern: OBJECT_ID });
}

function requiredId(value, name) {
    return requiredString(value, name, { pattern: OBJECT_ID });
}

const SYMBOL = /^[A-Za-z0-9.\-/:]{1,20}$/;

function requiredSymbol(value) {
    return requiredString(value, "symbol", { pattern: SYMBOL }).toUpperCase();
}

// Accepts numbers and numeric strings, but never Infinity, NaN, booleans or arrays.
function optionalNumber(value, name, { min = -Infinity, max = Infinity } = {}) {
    if (value == null || (typeof value === "string" && !value.trim())) return undefined;
    if (typeof value !== "number" && typeof value !== "string") {
        throw new HttpError(400, `${name} must be a number.`);
    }
    const number = Number(value);
    if (!Number.isFinite(number)) throw new HttpError(400, `${name} must be a number.`);
    if (number < min || number > max) throw new HttpError(400, `${name} is out of range.`);
    return number;
}

function requiredNumber(value, name, options) {
    const number = optionalNumber(value, name, options);
    if (number === undefined) throw new HttpError(400, `${name} is required.`);
    return number;
}

function optionalDate(value, name) {
    if (value == null || value === "") return undefined;
    const date =
        typeof value === "string" || typeof value === "number" ? new Date(value) : new Date(NaN);
    if (Number.isNaN(date.getTime())) throw new HttpError(400, `${name} must be a date.`);
    return date;
}

function optionalBoolean(value, name) {
    if (value == null) return undefined;
    if (typeof value !== "boolean") throw new HttpError(400, `${name} must be true or false.`);
    return value;
}

// http(s) links only: a "javascript:" link would run code for whoever clicks it.
function optionalHttpUrl(value, name) {
    const text = optionalString(value, name, { max: 2000 });
    if (text === undefined || text === "N/A") return undefined;
    let protocol = "";
    try {
        protocol = new URL(text).protocol;
    } catch {
        // Not a URL; rejected below.
    }
    if (protocol !== "https:" && protocol !== "http:") {
        throw new HttpError(400, `${name} must be an http or https link.`);
    }
    return text;
}

// Request body as a plain object, whatever was (or was not) sent.
function bodyOf(req) {
    const { body } = req;
    return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

const isTrue = (value) => value === "true";

// Builds an update from the fields in `parsers` that the request contains.
// Fields without a parser are ignored, so callers cannot set them.
function pick(source, parsers) {
    const picked = {};
    for (const [key, parse] of Object.entries(parsers)) {
        if (!Object.hasOwn(source, key)) continue;
        const value = parse(source[key], key);
        if (value !== undefined) picked[key] = value;
    }
    return picked;
}

// Lists respond with an array, or a single entry when enforceSingleOutput=true.
function sendList(req, res, entries, name) {
    if (!isTrue(req.query.enforceSingleOutput)) return res.json(entries);
    if (entries.length === 1) return res.json(entries[0]);
    return res.status(400).json({
        msg: `Incorrect number of ${name} found based on query parameters.`,
        foundNumberOfEntries: entries.length,
    });
}

module.exports = {
    optionalString,
    requiredString,
    optionalId,
    requiredId,
    requiredSymbol,
    optionalNumber,
    requiredNumber,
    optionalDate,
    optionalBoolean,
    optionalHttpUrl,
    bodyOf,
    isTrue,
    pick,
    sendList,
};
