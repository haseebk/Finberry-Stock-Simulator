const express = require("express");
const mongoose = require("mongoose");
const { HttpError } = require("../lib/errors");
const input = require("../lib/input");
const { requireAdmin, requireUser, optionalUser, assertOwnEmail, assertOwnId } = require("../middleware/auth");
const { createLesson, updateLesson } = require("../services/content");

const Lesson = mongoose.model("Lesson");
const LessonProgress = mongoose.model("LessonProgress");

const router = express.Router();
module.exports = router;

/* #region Lessons - public to read, admins only to change */

router.post("/lesson", requireAdmin, async (req, res) => {
    res.json(await createLesson(input.bodyOf(req)));
});

// The body is omitted unless moreDetails=true, so the hub can list every lesson
// cheaply. Unpublished lessons are only listed for admins.
router.get("/lesson", optionalUser, async (req, res) => {
    const filter = input.pick(req.query, {
        _id: input.optionalId,
        category: input.optionalString,
        pathKey: input.optionalString,
    });
    if (!req.isAdmin) filter.published = { $ne: false };

    const fields = input.isTrue(req.query.moreDetails) ? {} : { content: 0 };
    const lessons = await Lesson.find(filter, fields).sort({ order: 1, firstPosted: 1 });
    return input.sendList(req, res, lessons, "Lesson");
});

// The categories the schema allows, so the client never hard-codes them.
router.get("/lesson/categories", (req, res) => {
    res.json(Lesson.CATEGORIES);
});

router.put("/lesson/:lessonID", requireAdmin, async (req, res) => {
    const lesson = await Lesson.findById(input.requiredId(req.params.lessonID, "Lesson ID"));
    if (!lesson) throw new HttpError(404, "Lesson with provided ID not found");
    res.json(await updateLesson(lesson, input.bodyOf(req)));
});

// Also deletes any progress recorded against the lesson.
router.delete("/lesson/:lessonID", requireAdmin, async (req, res) => {
    const lessonID = input.requiredId(req.params.lessonID, "Lesson ID");
    const result = await Lesson.deleteOne({ _id: lessonID });
    await LessonProgress.deleteMany({ lesson: lessonID });
    res.json(result);
});

/* #endregion */

/* #region Lesson progress - your own only */

router.get("/lessonprogress", requireUser, async (req, res) => {
    assertOwnEmail(req, input.optionalString(req.query.email, "email"));
    assertOwnId(req, input.optionalId(req.query.user, "user"));

    const filter = { user: req.user._id };
    const lesson = input.optionalId(req.query.lesson, "lesson");
    if (lesson) filter.lesson = lesson;
    res.json(await LessonProgress.find(filter));
});

router.put("/lessonprogress", requireUser, async (req, res) => {
    const body = input.bodyOf(req);
    assertOwnEmail(req, input.optionalString(body.email, "email"));
    assertOwnId(req, input.optionalId(body.user, "user"));

    const lesson = input.requiredId(body.lesson, "lesson");
    const percentComplete = Math.min(
        100,
        Math.max(0, input.optionalNumber(body.percentComplete, "percentComplete") ?? 100)
    );
    if (!(await Lesson.exists({ _id: lesson }))) {
        throw new HttpError(404, "Lesson with provided ID not found");
    }

    const progress = await LessonProgress.findOneAndUpdate(
        { user: req.user._id, lesson },
        {
            $set: {
                percentComplete,
                lastViewedAt: Date.now(),
                completedAt: percentComplete >= 100 ? Date.now() : null,
            },
        },
        { returnDocument: "after", upsert: true, setDefaultsOnInsert: true }
    );
    res.json(progress);
});

/* #endregion */
