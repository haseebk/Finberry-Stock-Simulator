const mongoose = require("mongoose");

// Per-user progress through a lesson.
const lessonProgressSchema = new mongoose.Schema({
    user: {
        type: mongoose.SchemaTypes.ObjectID,
        ref: "User",
        required: true,
    },
    lesson: {
        type: mongoose.SchemaTypes.ObjectID,
        ref: "Lesson",
        required: true,
    },
    // 0-100. 100 implies completed.
    percentComplete: {
        type: Number,
        required: true,
        default: 0,
        min: 0,
        max: 100,
    },
    completedAt: {
        type: Date,
        required: false,
        default: null,
    },
    lastViewedAt: {
        type: Date,
        required: true,
        default: Date.now,
    },
});

// One progress record per user per lesson.
lessonProgressSchema.index({ user: 1, lesson: 1 }, { unique: true });

module.exports = mongoose.model("LessonProgress", lessonProgressSchema);
