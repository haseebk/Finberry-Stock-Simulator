// An error whose message is safe to show to the caller. Anything else that
// reaches the error handler is logged and reported as a generic 500.
class HttpError extends Error {
    constructor(status, msg, extra = {}) {
        super(msg);
        this.name = "HttpError";
        this.status = status;
        this.extra = extra;
    }
}

module.exports = { HttpError };
