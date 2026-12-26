const express = require("express");
const mongoose = require("mongoose");
const { HttpError } = require("../lib/errors");
const input = require("../lib/input");
const {
    requireAdmin,
    requireUser,
    requireUserOrAdmin,
    requireJobRunner,
    optionalUser,
    assertOwnEmail,
} = require("../middleware/auth");
const { limiter } = require("../middleware/security");
const { awardForSimulator, awardForAllSimulators } = require("../services/achievements");
const { createSimulator, updateSimulator } = require("../services/content");
const { BUY, SELL, enroll, placeOrder } = require("../services/trading");
const { priceHoldings, priceKey, valueEnrollment } = require("../services/valuation");

const User = mongoose.model("User");
const Simulator = mongoose.model("Simulator");
const SimulatorEnrollment = mongoose.model("SimulatorEnrollment");
const Holding = mongoose.model("Holding");
const TradeTransaction = mongoose.model("TradeTransaction");
const MarketMovers = mongoose.model("MarketMovers");

const router = express.Router();
module.exports = router;

/* #region Helpers */

const simulatorIdOf = (req) => input.requiredId(req.params.simulatorID, "Simulator ID");

// IDs of the enrollments a request may read: your own, or any for an admin.
async function readableEnrollmentIDs(req) {
    const email = input.optionalString(req.query.email, "email");
    const simulator = input.optionalId(req.query.simulatorID, "simulatorID");
    const enrollment = input.optionalId(req.query.simulatorEnrollment, "simulatorEnrollment");

    const filter = {};
    if (simulator) filter.simulator = simulator;
    if (enrollment) filter._id = enrollment;
    if (!req.isAdmin) {
        assertOwnEmail(req, email);
        filter.user = req.user._id;
    } else if (email) {
        filter.user = (await User.findOne({ email }, { _id: 1 }))?._id ?? null;
    }
    return SimulatorEnrollment.find(filter).distinct("_id");
}

// The enrollment for /:simulatorID/:email routes: your own, or any for an admin.
async function readableEnrollment(req) {
    const email = input.requiredString(req.params.email, "email");
    let user = req.user;
    if (req.isAdmin) user = await User.findOne({ email }, { _id: 1 });
    else assertOwnEmail(req, email);

    const enrollment =
        user &&
        (await SimulatorEnrollment.findOne({ user: user._id, simulator: simulatorIdOf(req) }));
    if (!enrollment) throw new HttpError(404, "No enrollment was found for that simulator.");
    return enrollment;
}

/* #endregion */

/* #region Simulators - public to read, admins only to change */

router.post("/simulator", requireAdmin, async (req, res) => {
    res.json(await createSimulator(input.bodyOf(req)));
});

router.get("/simulator", optionalUser, async (req, res) => {
    const filter = input.pick(req.query, {
        _id: input.optionalId,
        title: input.optionalString,
    });
    if (!req.isAdmin) filter.hidden = { $ne: true };

    const query = Simulator.find(filter);
    // Enrollments include every player's balance.
    const showEnrollments = req.isAdmin && input.isTrue(req.query.moreDetails);
    if (showEnrollments) query.populate("simulatorEnrollments");

    const simulators = (await query).map((simulator) => {
        const { simulatorEnrollments, __v, ...details } = simulator.toObject();
        const participatingUsersCount = simulatorEnrollments.length;
        return showEnrollments
            ? { ...details, simulatorEnrollments, participatingUsersCount }
            : { ...details, participatingUsersCount };
    });
    return input.sendList(req, res, simulators, "Simulator");
});

router.put("/simulator/:simulatorID", requireAdmin, async (req, res) => {
    const simulator = await Simulator.findById(simulatorIdOf(req));
    if (!simulator) throw new HttpError(404, "Simulator with provided ID not found");
    res.json(await updateSimulator(simulator, input.bodyOf(req)));
});

async function deleteEnrollments(enrollmentIDs) {
    const ids = { $in: enrollmentIDs };
    await SimulatorEnrollment.deleteMany({ _id: ids });
    await Holding.deleteMany({ simulatorEnrollment: ids });
    await TradeTransaction.deleteMany({ simulatorEnrollment: ids });
    await User.updateMany(
        { simulatorEnrollments: ids },
        { $pull: { simulatorEnrollments: ids } }
    );
    await Simulator.updateMany(
        { simulatorEnrollments: ids },
        { $pull: { simulatorEnrollments: ids } }
    );
}

// Also deletes every enrollment in the simulator, with its holdings and trades.
router.delete("/simulator/:simulatorID", requireAdmin, async (req, res) => {
    const simulatorID = simulatorIdOf(req);
    const { deletedCount } = await Simulator.deleteOne({ _id: simulatorID });
    await deleteEnrollments(
        await SimulatorEnrollment.find({ simulator: simulatorID }).distinct("_id")
    );
    res.json({ acknowledged: true, deletedCount, deepDelete: true });
});

/* #endregion */

/* #region Enrollments and trading - your own only */

router.post("/simulator/:simulatorID", requireUser, async (req, res) => {
    assertOwnEmail(req, input.optionalString(input.bodyOf(req).email, "email"));
    res.json(await enroll(req.user, simulatorIdOf(req)));
});

// Buys or sells at the server's current price. Any price or time in the request
// is ignored.
router.post(
    "/simulator/:simulatorID/:email",
    requireUser,
    limiter(60, 1, { byUser: true }),
    async (req, res) => {
        assertOwnEmail(req, input.requiredString(req.params.email, "email"));

        const body = input.bodyOf(req);
        const order = {
            symbol: input.requiredSymbol(body.symbol),
            index: input.requiredString(body.index, "index", { max: 50 }),
            transactionType: input.requiredNumber(body.transactionType, "transactionType"),
            quantity: input.requiredNumber(body.quantity, "quantity", { max: 1e9 }),
        };
        if (![BUY, SELL].includes(order.transactionType)) {
            throw new HttpError(400, "transactionType must be 1 (buy) or 2 (sell).");
        }
        if (order.quantity <= 0) {
            throw new HttpError(400, "Cannot buy or sell zero or negative quantity of stock(s).");
        }
        // Older holdings may contain fractions of a share, so those can be sold.
        if (order.transactionType === BUY && !Number.isInteger(order.quantity)) {
            throw new HttpError(400, "Buy a whole number of shares.");
        }

        const { holding, balance, tradeTransaction } = await placeOrder(
            req.user,
            simulatorIdOf(req),
            order
        );
        res.json({
            msg: `Transaction complete at $${tradeTransaction.price.toFixed(2)} per share.`,
            transactionRequest: { ...order, price: tradeTransaction.price },
            remainingBalance: balance,
            desiredHolding: holding,
            tradeTransaction,
        });
    }
);

router.get("/simulatorEnrollment", requireUserOrAdmin, async (req, res) => {
    const filter = input.pick(req.query, {
        _id: input.optionalId,
        user: input.optionalId,
        simulator: input.optionalId,
    });
    if (!req.isAdmin) {
        if (filter.user && filter.user.toLowerCase() !== String(req.user._id)) {
            throw new HttpError(403, "You can only do that for your own account.");
        }
        filter.user = req.user._id;
    }

    const query = SimulatorEnrollment.find(filter);
    if (input.isTrue(req.query.moreDetails)) query.populate(["holdings", "tradeHistory"]);
    return input.sendList(req, res, await query, "simulatorEnrollment");
});

// Removes someone from a simulator, with their holdings and trades. Admins only:
// leaving and rejoining would otherwise be a way to reset a losing balance.
router.delete("/simulatorEnrollment/:simulatorEnrollmentID", requireAdmin, async (req, res) => {
    const id = input.requiredId(req.params.simulatorEnrollmentID, "SimulatorEnrollment ID");
    const enrollment = await SimulatorEnrollment.exists({ _id: id });
    if (enrollment) await deleteEnrollments([enrollment._id]);
    res.json({ acknowledged: true, deletedCount: enrollment ? 1 : 0, deepDelete: true });
});

router.get("/balance/:simulatorID/:email", requireUserOrAdmin, async (req, res) => {
    const { balance } = await readableEnrollment(req);
    res.json({ balance });
});

router.get(
    "/balancecalculation/balance/simulatoremail/:simulatorID/:email",
    requireUserOrAdmin,
    async (req, res) => {
        res.json(await valueEnrollment(await readableEnrollment(req)));
    }
);

router.get("/holding", requireUserOrAdmin, async (req, res) => {
    const filter = {
        ...input.pick(req.query, {
            _id: input.optionalId,
            symbol: input.optionalString,
            index: input.optionalString,
        }),
        simulatorEnrollment: { $in: await readableEnrollmentIDs(req) },
    };
    if (input.isTrue(req.query.greaterThanZero)) filter.quantity = { $gt: 0 };

    let holdings = await Holding.find(filter);
    if (input.isTrue(req.query.populatePriceAndValue)) {
        const prices = await priceHoldings(holdings);
        holdings = holdings.map((holding) => {
            // 0 for a closed position, -1 when there is no price.
            const stockPrice = holding.quantity > 0 ? (prices.get(priceKey(holding)) ?? -1) : 0;
            const totalValue = Math.max(0, stockPrice) * holding.quantity;
            return { ...holding.toObject(), stockPrice, totalValue };
        });
    }
    return input.sendList(req, res, holdings, "Holding");
});

router.get("/tradeTransaction", requireUserOrAdmin, async (req, res) => {
    const filter = {
        ...input.pick(req.query, {
            _id: input.optionalId,
            symbol: input.optionalString,
            index: input.optionalString,
            transactionType: input.optionalNumber,
        }),
        simulatorEnrollment: { $in: await readableEnrollmentIDs(req) },
    };
    const trades = await TradeTransaction.find(filter).sort({ transactionTime: 1 });
    return input.sendList(req, res, trades, "TradeTransaction");
});

/* #endregion */

/* #region Market movers */

router.get("/marketmovers", async (req, res) => {
    const marketMovers = await MarketMovers.find();
    if (!marketMovers.length) throw new HttpError(404, "No market movers are available.");
    res.json(marketMovers);
});

/* #endregion */

/* #region Leaderboards - public. The path is misspelled, and the client relies on it. */

// Emails are only included on your own entry. People who hid themselves from
// leaderboards keep their place but not their name.
async function leaderboardFor(simulator, viewerID) {
    const enrollments = await SimulatorEnrollment.find(
        {
            simulator: simulator._id,
            lastCalculatedTotal: { $ne: null },
            lastCalculatedRanking: { $gt: -1 },
        },
        {
            user: 1,
            lastCalculatedRanking: 1,
            lastCalculatedTotal: 1,
            lastCalculatedTotalDate: 1,
            joinDate: 1,
            pastCalculatedTotal: 1,
        }
    )
        .populate({ path: "user", select: "_id email username privacySettings.leaderboard" })
        .sort({ lastCalculatedRanking: 1 });

    return {
        simulatorID: simulator._id,
        title: simulator.title,
        userStartFund: simulator.userStartFund,
        orderedSimulatorEnrollments: enrollments.map((enrollment) => {
            const { user, ...entry } = enrollment.toObject();
            const isViewer = !!user && !!viewerID && user._id.equals(viewerID);
            if (isViewer) {
                const { _id, email, username } = user;
                return { ...entry, user: { _id, email, username } };
            }
            const hidden = !user || user.privacySettings?.leaderboard === false;
            return { ...entry, user: hidden ? null : { _id: user._id, username: user.username } };
        }),
    };
}

router.get("/balancecalculation/balance/learderboard", optionalUser, async (req, res) => {
    const leaderboards = [];
    for (const simulator of await Simulator.find()) {
        leaderboards.push(await leaderboardFor(simulator, req.user?._id));
    }
    res.json(leaderboards);
});

router.get(
    "/balancecalculation/balance/learderboard/:simulatorID",
    optionalUser,
    async (req, res) => {
        const simulator = await Simulator.findById(simulatorIdOf(req));
        if (!simulator) throw new HttpError(404, "Simulator with provided ID not found.");
        res.json(await leaderboardFor(simulator, req.user?._id));
    }
);

/* #endregion */

/* #region Leaderboard badges - for admins or a scheduler, see Admin.js */

router.post("/achievement", requireJobRunner, async (req, res) => {
    res.json({ attemptedList: await awardForAllSimulators() });
});

router.post("/achievement/:simulatorID", requireJobRunner, async (req, res) => {
    const simulator = await Simulator.findById(simulatorIdOf(req));
    if (!simulator) throw new HttpError(404, "Simulator with provided ID not found.");
    res.json(await awardForSimulator(simulator));
});

/* #endregion */
