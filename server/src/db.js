const mongoose = require("mongoose");

const DB = process.env.REACT_APP_DB || "mongodb://localhost/finberry";

let connecting = null;

// Connect once per server instance. A failed attempt is forgotten so the next
// request tries again; mongoose does not retry a failed first connection.
function connectDB() {
    if (mongoose.connection.readyState === 1) return Promise.resolve();
    if (!connecting) {
        connecting = mongoose
            .connect(DB, { serverSelectionTimeoutMS: 8000, socketTimeoutMS: 30000 })
            .then(() => console.log("Database Connected"))
            .finally(() => {
                connecting = null;
            });
    }
    return connecting;
}

// Answer 503 when the database is unreachable instead of leaving requests hanging.
async function requireDB(req, res, next) {
    try {
        await connectDB();
    } catch (e) {
        console.error("Database connection failed:", e.name, e.message);
        return res.status(503).json({ msg: "The database is unavailable. Please try again." });
    }
    next();
}

module.exports = { connectDB, requireDB };
