const express = require("express");
const mongoose = require("mongoose");
const { HttpError } = require("../lib/errors");
const input = require("../lib/input");
const { requireAdmin, requireJobRunner } = require("../middleware/auth");
const { updateLeaderboards, updateAllLeaderboards } = require("../services/leaderboard");
const { updateMarketMovers } = require("../services/marketMovers");
const { createSimulator, createLesson } = require("../services/content");

const Simulator = mongoose.model("Simulator");

const router = express.Router();
module.exports = router;

/* #region Jobs - the same work scheduleTasks.js runs, for admins or a scheduler */

router.post("/marketmover", requireJobRunner, async (req, res) => {
    const saved = await updateMarketMovers();
    res.json({ msg: "Market movers updated.", outputLog: saved });
});

router.post("/leaderboard", requireJobRunner, async (req, res) => {
    res.json({ leaderboardCalculationLog: await updateAllLeaderboards() });
});

router.post("/leaderboard/:simulatorID", requireJobRunner, async (req, res) => {
    const simulator = await Simulator.findById(
        input.requiredId(req.params.simulatorID, "Simulator ID")
    );
    if (!simulator) throw new HttpError(404, "Simulator with provided ID not found.");
    res.json({ leaderboardCalculationLog: await updateLeaderboards([simulator]) });
});

/* #endregion */

/* #region Create several simulators or lessons at once */

function createMany(create, entryOf, name) {
    return async (req, res) => {
        if (!Array.isArray(req.body)) throw new HttpError(400, "A list of entries is required.");
        const outputLog = [];
        for (const entry of req.body) {
            try {
                outputLog.push(await create(Object(entryOf(Object(entry)))));
            } catch (e) {
                const expected = e instanceof HttpError || e.name === "ValidationError";
                outputLog.push(`${name} not created: ${expected ? e.message : "unexpected error"}`);
            }
        }
        res.json(outputLog);
    };
}

router.post(
    "/mock/simulator",
    requireAdmin,
    createMany(createSimulator, (entry) => entry.simulator, "Simulator")
);

router.post(
    "/mock/lesson",
    requireAdmin,
    createMany(createLesson, (entry) => entry.lesson || entry.article, "Lesson")
);

/* #endregion */
