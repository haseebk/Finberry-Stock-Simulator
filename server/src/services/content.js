const mongoose = require("mongoose");
const { HttpError } = require("../lib/errors");
const input = require("../lib/input");

const Simulator = mongoose.model("Simulator");
const Lesson = mongoose.model("Lesson");

const text = (max) => (value, name) => input.requiredString(value, name, { max });

const SIMULATOR_FIELDS = {
    title: text(200),
    description: text(5000),
    startTime: input.optionalDate,
    stopTime: input.optionalDate,
    userStartFund: (value, name) => input.requiredNumber(value, name, { min: 0, max: 1e12 }),
    hidden: input.optionalBoolean,
};

function lessonCategory(value, name) {
    const category = input.requiredString(value, name);
    if (!Lesson.CATEGORIES.includes(category)) {
        throw new HttpError(400, "Unknown lesson category.", { allowed: Lesson.CATEGORIES });
    }
    return category;
}

const LESSON_FIELDS = {
    title: text(300),
    description: text(5000),
    content: text(100000),
    category: lessonCategory,
    // null takes a lesson out of its guided path.
    pathKey: (value, name) => (value === null ? null : input.optionalString(value, name)),
    order: input.optionalNumber,
    estimatedMinutes: (value, name) => input.optionalNumber(value, name, { min: 0, max: 10000 }),
    externalLink: (value, name) => input.optionalHttpUrl(value, name) ?? "N/A",
    author: text(200),
    published: input.optionalBoolean,
    firstPosted: input.optionalDate,
};

// Reading time from the body text, at a deliberate ~180 wpm for study material.
function estimateMinutes(content) {
    const words = String(content || "").trim().split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.round(words / 180));
}

function createSimulator(source) {
    return Simulator.create({
        ...input.pick(source, SIMULATOR_FIELDS),
        dateLastUpdated: Date.now(),
    });
}

async function updateSimulator(simulator, source) {
    simulator.set({ ...input.pick(source, SIMULATOR_FIELDS), dateLastUpdated: Date.now() });
    return simulator.save();
}

function createLesson(source) {
    const lesson = input.pick(source, LESSON_FIELDS);
    lesson.estimatedMinutes ??= estimateMinutes(lesson.content);
    return Lesson.create({ ...lesson, dateLastUpdated: Date.now() });
}

async function updateLesson(lesson, source) {
    const changes = input.pick(source, LESSON_FIELDS);
    if (changes.content !== undefined) changes.estimatedMinutes ??= estimateMinutes(changes.content);
    lesson.set({ ...changes, dateLastUpdated: Date.now() });
    return lesson.save();
}

module.exports = { createSimulator, updateSimulator, createLesson, updateLesson };
