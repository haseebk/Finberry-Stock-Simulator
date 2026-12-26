const mongoose = require("mongoose");

// A directed follow edge: `follower` follows `following`.
const followSchema = new mongoose.Schema({
    follower: {
        type: mongoose.SchemaTypes.ObjectID,
        ref: "User",
        required: true,
    },
    following: {
        type: mongoose.SchemaTypes.ObjectID,
        ref: "User",
        required: true,
    },
    createdAt: {
        type: Date,
        required: true,
        default: Date.now,
    },
});

// One edge per ordered pair.
followSchema.index({ follower: 1, following: 1 }, { unique: true });

module.exports = mongoose.model("Follow", followSchema);
