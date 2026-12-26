const express = require("express");
const mongoose = require("mongoose");
const { HttpError } = require("../lib/errors");
const input = require("../lib/input");
const {
    requireAuth,
    requireUser,
    requireAdmin,
    requireUserOrAdmin,
    optionalUser,
    isOwnEmail,
    assertOwnEmail,
    assertOwnId,
    findUserForClaims,
} = require("../middleware/auth");
const { limiter } = require("../middleware/security");
const { removeUserBadge } = require("../services/achievements");

const User = mongoose.model("User");
const PaymentHistory = mongoose.model("PaymentHistory");
const Badge = mongoose.model("Badge");
const UserBadge = mongoose.model("UserBadge");
const WatchlistEntry = mongoose.model("WatchlistEntry");
const Follow = mongoose.model("Follow");
const SimulatorEnrollment = mongoose.model("SimulatorEnrollment");
const Holding = mongoose.model("Holding");
const TradeTransaction = mongoose.model("TradeTransaction");

const router = express.Router();
module.exports = router;

/* #region Field rules - only the fields listed here can be set by a request */

const required = (max) => (value, name) => input.requiredString(value, name, { max });
// Empty text clears an optional field.
const clearable = (max, empty = "") => (value, name) =>
    input.optionalString(value, name, { max }) ?? empty;
const integer = (min, max) => (value, name) => {
    const number = input.requiredNumber(value, name, { min, max });
    if (!Number.isInteger(number)) throw new HttpError(400, `${name} must be a whole number.`);
    return number;
};

const AVATAR = /^(\.\.\/)*images\/avatars\/[\w-]+\.(png|jpg|svg)$/;

const PROFILE_FIELDS = {
    firstName: required(100),
    lastName: required(100),
    preferredName: clearable(100),
    phoneNumber: clearable(40),
    dateOfBirth: input.optionalDate,
    location: clearable(200, " "), // The schema needs a value here.
    bio: clearable(2000, " "),
    avatar: (value, name) => input.optionalString(value, name, { pattern: AVATAR }),
    theme: integer(0, 100),
};

const PRIVACY_FIELDS = {
    personalProfile: input.optionalBoolean,
    simulator: input.optionalBoolean,
    leaderboard: input.optionalBoolean,
    badges: input.optionalBoolean,
};

const ADMIN_USER_FIELDS = {
    permissionLevel: integer(0, 3),
    premiumTier: integer(0, 10),
    premiumExpiryDate: input.optionalDate,
    accountStatus: integer(0, 2),
};

const BADGE_FIELDS = {
    displayName: required(300),
    type: required(100),
    rarity: integer(0, 6),
    description: required(2000),
    image: clearable(500),
    enabled: input.optionalBoolean,
};

const USER_BADGE_FIELDS = {
    acquisition: required(1000),
    retracted: input.optionalBoolean,
    displayPosition: integer(0, 1000),
    dateEarned: input.optionalDate,
};

const PAYMENT_FIELDS = {
    referenceNumber: required(200),
    paymentMethod: required(200),
    paymentReason: required(500),
    transferAmount: input.requiredNumber,
    transactionDate: input.optionalDate,
};

/* #endregion */

/* #region Users */

// Whether an email and username are free, for the sign-up form.
router.get("/user/:email/:username", limiter(30, 1), async (req, res) => {
    const email = input.requiredString(req.params.email, "email", { max: 320 });
    const username = input.requiredString(req.params.username, "username");
    const emailAvailable = !(await User.exists({ email: { $in: [email, email.toLowerCase()] } }));
    const usernameAvailable = !(await User.exists({ username }));
    res.json({
        available: emailAvailable && usernameAvailable,
        emailAvailable,
        usernameAvailable,
    });
});

// Creates the record for a new Firebase account. The email comes from the token
// and privileges start at zero, whatever the request says.
router.post("/user", limiter(60, 60), requireAuth, async (req, res) => {
    const { uid, email } = req.auth;
    if (!email) throw new HttpError(400, "Your sign-in does not have an email address.");

    const body = input.bodyOf(req);
    assertOwnEmail(req, input.optionalString(body.email, "email", { max: 320 }));

    const details = {
        ...input.pick(body, {
            preferredName: clearable(100),
            phoneNumber: clearable(40),
            dateOfBirth: input.optionalDate,
        }),
    };
    for (const name of ["username", "firstName", "lastName"]) {
        details[name] = input.optionalString(body[name], name, { max: 100 });
        if (!details[name]) {
            throw new HttpError(400, "User is missing one or more required field(s)", {
                errorCode: 1,
            });
        }
    }

    const emailTaken = new HttpError(400, "That email is already registered.", { errorCode: 2 });
    if (await findUserForClaims(req.auth)) throw emailTaken;
    try {
        const user = await User.create({ ...details, email, firebaseUid: uid });
        const { firebaseUid, ...created } = user.toObject();
        res.json(created);
    } catch (e) {
        if (e.code !== 11000) throw e;
        if (e.keyPattern?.username) {
            throw new HttpError(400, "That username is already taken.", { errorCode: 3 });
        }
        throw emailTaken;
    }
});

function withPremium(user) {
    return { ...user, isPremium: !!user.premiumExpiryDate && user.premiumExpiryDate > Date.now() };
}

// Your own record, as a list of one. Admins can look up anyone.
router.get("/user", requireAuth, async (req, res) => {
    let filter;
    if (req.isAdmin) {
        filter = input.pick(req.query, {
            _id: input.optionalId,
            email: input.optionalString,
            username: input.optionalString,
        });
    } else {
        req.user = await findUserForClaims(req.auth);
        assertOwnEmail(req, input.optionalString(req.query.email, "email"));
        assertOwnId(req, input.optionalId(req.query._id, "_id"));
        filter = { _id: req.user?._id ?? null };
    }

    const query = User.find(filter);
    const basicMode = input.isTrue(req.query.basicMode);
    const moreDetails = input.isTrue(req.query.moreDetails);
    if (basicMode) {
        query.select("email username premiumExpiryDate permissionLevel premiumTier");
    } else if (moreDetails) {
        query.populate({
            path: "simulatorEnrollments",
            select: "simulator balance",
            populate: { path: "simulator", select: "-simulatorEnrollments" },
        });
    }
    let users = (await query).map((user) => user.toObject());
    if (basicMode || moreDetails) users = users.map(withPremium);
    return input.sendList(req, res, users, "User");
});

async function updateUser(req, res, filter) {
    const user = await User.findOne(filter);
    if (!user) throw new HttpError(404, "User not found.");

    const body = input.bodyOf(req);
    user.set(input.pick(body, PROFILE_FIELDS));
    if (req.isAdmin) user.set(input.pick(body, ADMIN_USER_FIELDS));
    const privacy = input.pick(Object(body.privacySettings), PRIVACY_FIELDS);
    for (const [name, value] of Object.entries(privacy)) user.set(`privacySettings.${name}`, value);
    user.dateLastUpdated = Date.now();
    res.json(await user.save());
}

router.put("/user/:userID", requireUserOrAdmin, async (req, res) => {
    const userID = input.requiredId(req.params.userID, "User ID");
    if (!req.isAdmin) assertOwnId(req, userID);
    await updateUser(req, res, { _id: userID });
});

router.put("/user/email/:email", requireUserOrAdmin, async (req, res) => {
    const email = input.requiredString(req.params.email, "email");
    if (!req.isAdmin) assertOwnEmail(req, email);
    await updateUser(req, res, req.isAdmin ? { email } : { _id: req.user._id });
});

// Deletes the user and their badges. Enrollments stay, so past leaderboards
// still add up.
async function deleteUser(res, filter) {
    const user = await User.findOneAndDelete(filter);
    if (user) await UserBadge.deleteMany({ user: user._id });
    res.json({ acknowledged: true, deletedCount: user ? 1 : 0, deepDelete: true });
}

router.delete("/user/:userID", requireAdmin, async (req, res) => {
    await deleteUser(res, { _id: input.requiredId(req.params.userID, "User ID") });
});

router.delete("/user/email/:email", requireAdmin, async (req, res) => {
    await deleteUser(res, { email: input.requiredString(req.params.email, "email") });
});

// Grants premium and records the payment. Admins only: nothing here checks that
// money actually changed hands.
router.post("/user/:userID", requireAdmin, async (req, res) => {
    const body = input.bodyOf(req);
    const premiumTier = ADMIN_USER_FIELDS.premiumTier(body.premiumTier, "premiumTier");
    const premiumExpiryDate = input.optionalDate(body.premiumExpiryDate, "premiumExpiryDate");
    if (!premiumExpiryDate) throw new HttpError(400, "premiumExpiryDate is required.");

    const user = await User.findById(input.requiredId(req.params.userID, "User ID"));
    if (!user) throw new HttpError(404, "User with provided ID not found");

    let newPaymentHistory;
    if (body.payment) {
        newPaymentHistory = await PaymentHistory.create({
            ...input.pick(Object(body.payment), PAYMENT_FIELDS),
            payerID: user._id,
        });
        user.premiumPaymentHistory.push(newPaymentHistory._id);
    }
    user.set({ premiumTier, premiumExpiryDate });
    await user.save();
    res.json({ user, newPaymentHistory });
});

/* #endregion */

/* #region Badges - the catalogue is public, awards are your own, admins manage both */

router.post("/badge", requireAdmin, async (req, res) => {
    res.json(await Badge.create(input.pick(input.bodyOf(req), BADGE_FIELDS)));
});

router.get("/badge", async (req, res) => {
    const filter = input.pick(req.query, {
        _id: input.optionalId,
        displayName: input.optionalString,
        type: input.optionalString,
    });
    return input.sendList(req, res, await Badge.find(filter), "Badge");
});

router.put("/badge/:badgeID", requireAdmin, async (req, res) => {
    const badge = await Badge.findById(input.requiredId(req.params.badgeID, "Badge ID"));
    if (!badge) throw new HttpError(404, "Badge with provided ID not found");
    badge.set(input.pick(input.bodyOf(req), BADGE_FIELDS));
    res.json(await badge.save());
});

// Also takes the badge away from everyone who earned it.
router.delete("/badge/:badgeID", requireAdmin, async (req, res) => {
    const badge = await Badge.findByIdAndDelete(input.requiredId(req.params.badgeID, "Badge ID"));
    if (badge) {
        for (const userBadge of await UserBadge.find({ badgeType: badge._id })) {
            await removeUserBadge(userBadge);
        }
    }
    res.json({ acknowledged: true, deletedCount: badge ? 1 : 0, deepDelete: true });
});

router.post("/userbadge", requireAdmin, async (req, res) => {
    const body = input.bodyOf(req);
    const user = await User.exists({ _id: input.requiredId(body.user, "user") });
    if (!user) throw new HttpError(404, "User of the input ID do not exist");
    const badge = await Badge.exists({ _id: input.requiredId(body.badgeType, "badgeType") });
    if (!badge) throw new HttpError(404, "Badge of the ID of input Badge Type do not exist");

    const userBadge = await UserBadge.create({
        dateEarned: Date.now(),
        ...input.pick(body, USER_BADGE_FIELDS),
        user: user._id,
        badgeType: badge._id,
    });
    await User.updateOne({ _id: user._id }, { $push: { badges: userBadge._id } });
    res.json(userBadge);
});

// Other people's badges come from /publicprofile, which respects their privacy.
router.get("/userbadge", requireUserOrAdmin, async (req, res) => {
    const filter = input.pick(req.query, {
        _id: input.optionalId,
        user: input.optionalId,
        badgeType: input.optionalId,
    });
    if (!req.isAdmin) {
        assertOwnId(req, filter.user);
        filter.user = req.user._id;
    }
    const query = UserBadge.find(filter);
    if (input.isTrue(req.query.moreDetails)) query.populate("badgeType");
    return input.sendList(req, res, await query, "UserBadge");
});

router.put("/userbadge/:userbadgeID", requireAdmin, async (req, res) => {
    const id = input.requiredId(req.params.userbadgeID, "UserBadge ID");
    const userBadge = await UserBadge.findById(id);
    if (!userBadge) throw new HttpError(404, "UserBadge with provided ID not found");
    userBadge.set(input.pick(input.bodyOf(req), USER_BADGE_FIELDS));
    res.json(await userBadge.save());
});

router.delete("/userbadge/:userbadgeID", requireAdmin, async (req, res) => {
    const id = input.requiredId(req.params.userbadgeID, "UserBadge ID");
    const userBadge = await UserBadge.findById(id);
    if (userBadge) await removeUserBadge(userBadge);
    res.json({ acknowledged: true, deletedCount: userBadge ? 1 : 0, deepDelete: true });
});

/* #endregion */

/* #region Public profile */

// Realized win rate over a user's whole trade history, using average-cost
// accounting. Computed here rather than in the client because the response
// only exposes the most recent trades — a client-side figure would be based on
// a truncated history and therefore wrong.
function realizedWinRate(trades) {
    const ordered = [...trades].sort(
        (a, b) => new Date(a.transactionTime) - new Date(b.transactionTime)
    );
    const positions = new Map();
    let wins = 0;
    let closed = 0;

    for (const t of ordered) {
        const quantity = Number(t.quantity);
        const price = Number(t.price);
        if (!(quantity > 0) || !(price > 0)) continue;

        const key = String(t.simulatorEnrollment) + "|" + t.symbol;
        const held = positions.get(key) || { quantity: 0, averageCost: 0 };

        if (Number(t.transactionType) === 1) {
            const total = held.averageCost * held.quantity + price * quantity;
            const newQuantity = held.quantity + quantity;
            positions.set(key, {
                quantity: newQuantity,
                averageCost: newQuantity > 0 ? total / newQuantity : 0,
            });
            continue;
        }

        // A sell with no known cost basis is unknowable, not a win.
        if (!(held.quantity > 0) || !(held.averageCost > 0)) continue;

        const sold = Math.min(quantity, held.quantity);
        closed += 1;
        if (price > held.averageCost) wins += 1;

        const left = held.quantity - sold;
        positions.set(key, { quantity: left, averageCost: left > 0 ? held.averageCost : 0 });
    }

    return closed > 0 ? (wins / closed) * 100 : null;
}

// GET - an investor's profile, filtered by THEIR privacy settings.
//
// Filtering happens here rather than in the client: sending hidden fields and
// asking the browser not to draw them is not privacy.
//
// Investors are looked up by ID. Looking one up by email only works for your own
// account; otherwise anyone who knows an address could find its owner's profile.
router.get("/publicprofile", optionalUser, async (req, res) => {
    const id = input.optionalId(req.query.user, "user");
    const email = input.optionalString(req.query.email, "email", { max: 320 });
    if (!id && !email) throw new HttpError(400, "A user is required.");

    let user = null;
    if (id) user = await User.findById(id);
    else if (isOwnEmail(req, email)) user = req.user;
    if (!user) throw new HttpError(404, "User not found.");

    const isSelf = !!req.user && req.user._id.equals(user._id);
    const privacy = user.privacySettings || {};
    const profile = {
        _id: user._id,
        isSelf,
        email: isSelf ? user.email : undefined,
        username: user.username,
        createdAt: user.createdAt,
        // Identity details are only shared when the personal profile is public.
        firstName: privacy.personalProfile ? user.firstName : undefined,
        lastName: privacy.personalProfile ? user.lastName : undefined,
        preferredName: privacy.personalProfile ? user.preferredName : undefined,
        location: privacy.personalProfile ? user.location : undefined,
        bio: privacy.personalProfile ? user.bio : undefined,
        privacy: {
            personalProfile: !!privacy.personalProfile,
            simulator: !!privacy.simulator,
            leaderboard: !!privacy.leaderboard,
            badges: !!privacy.badges,
        },
        winRate: null,
        badges: [],
        holdings: [],
        trades: [],
    };

    if (privacy.badges) {
        const earned = await UserBadge.find({ user: user._id, retracted: false })
            .populate("badgeType")
            .sort({ dateEarned: -1 });
        profile.badges = earned.map((ub) => ({
            _id: ub._id,
            dateEarned: ub.dateEarned,
            acquisition: ub.acquisition,
            displayName: ub.badgeType ? ub.badgeType.displayName : null,
            rarity: ub.badgeType ? ub.badgeType.rarity : 0,
            description: ub.badgeType ? ub.badgeType.description : null,
        }));
    }

    if (privacy.simulator) {
        const enrollmentIDs = await SimulatorEnrollment.find({ user: user._id }).distinct("_id");
        const inEnrollments = { simulatorEnrollment: { $in: enrollmentIDs } };

        const holdings = await Holding.find({ ...inEnrollments, quantity: { $gt: 0 } });
        profile.holdings = holdings.map((h) => ({
            symbol: h.symbol,
            index: h.index,
            quantity: h.quantity,
            averagePurchasePrice: h.averagePurchasePrice,
        }));

        // Win rate is computed over the full history, but only recent activity is
        // exposed; a full trade log is more than "public".
        const trades = await TradeTransaction.find(inEnrollments).sort({ transactionTime: -1 });
        profile.winRate = realizedWinRate(trades);
        profile.trades = trades.slice(0, 25).map((t) => ({
            _id: t._id,
            symbol: t.symbol,
            transactionType: t.transactionType,
            quantity: t.quantity,
            price: t.price,
            transactionTime: t.transactionTime,
        }));
    }

    res.json(profile);
});

/* #endregion */

/* #region Follows - counts are public, and you can only follow as yourself */

// `viewerFollows` is about whoever is signed in.
router.get("/follow", optionalUser, async (req, res) => {
    const user = input.requiredId(req.query.user, "user");
    if (!(await User.exists({ _id: user }))) throw new HttpError(404, "User not found.");

    const [followers, following, edge] = await Promise.all([
        Follow.countDocuments({ following: user }),
        Follow.countDocuments({ follower: user }),
        req.user ? Follow.exists({ follower: req.user._id, following: user }) : null,
    ]);
    res.json({ followers, following, viewerFollows: !!edge });
});

// Idempotent.
router.post("/follow", requireUser, async (req, res) => {
    const body = input.bodyOf(req);
    assertOwnId(req, input.optionalId(body.follower, "follower"));
    assertOwnEmail(req, input.optionalString(body.followerEmail, "followerEmail"));
    const following = input.requiredId(body.following, "following");

    if (following.toLowerCase() === String(req.user._id)) {
        throw new HttpError(400, "You cannot follow yourself.");
    }
    if (!(await User.exists({ _id: following }))) throw new HttpError(404, "User not found.");

    const edge = await Follow.findOneAndUpdate(
        { follower: req.user._id, following },
        { $setOnInsert: { createdAt: Date.now() } },
        { returnDocument: "after", upsert: true, setDefaultsOnInsert: true }
    );
    res.json(edge);
});

router.delete("/follow", requireUser, async (req, res) => {
    assertOwnId(req, input.optionalId(req.query.follower, "follower"));
    assertOwnEmail(req, input.optionalString(req.query.followerEmail, "followerEmail"));
    const following = input.requiredId(req.query.following, "following");
    res.json(await Follow.deleteOne({ follower: req.user._id, following }));
});

/* #endregion */

/* #region Watchlist - your own only */

const MAX_WATCHED = 200;

function assertOwnWatchlist(req, source) {
    assertOwnEmail(req, input.optionalString(source.email, "email"));
    assertOwnId(req, input.optionalId(source.user, "user"));
}

router.get("/watchlist", requireUser, async (req, res) => {
    assertOwnWatchlist(req, req.query);
    res.json(await WatchlistEntry.find({ user: req.user._id }).sort({ addedAt: -1 }));
});

// Idempotent.
router.post("/watchlist", requireUser, async (req, res) => {
    const body = input.bodyOf(req);
    assertOwnWatchlist(req, body);
    const symbol = input.requiredSymbol(body.symbol);
    const index = input.optionalString(body.index, "index", { max: 50 }) ?? "N/A";

    if ((await WatchlistEntry.countDocuments({ user: req.user._id })) >= MAX_WATCHED) {
        throw new HttpError(400, `You can watch up to ${MAX_WATCHED} stocks.`);
    }
    const entry = await WatchlistEntry.findOneAndUpdate(
        { user: req.user._id, symbol },
        { $setOnInsert: { index, addedAt: Date.now() } },
        { returnDocument: "after", upsert: true, setDefaultsOnInsert: true }
    );
    res.json(entry);
});

router.delete("/watchlist/:symbol", requireUser, async (req, res) => {
    assertOwnWatchlist(req, req.query);
    const symbol = input.requiredSymbol(req.params.symbol);
    res.json(await WatchlistEntry.deleteOne({ user: req.user._id, symbol }));
});

/* #endregion */

/* #region Payment history - your own to read, admins only to change */

router.get("/PaymentHistory", requireUserOrAdmin, async (req, res) => {
    const filter = input.pick(req.query, { _id: input.optionalId, payerID: input.optionalId });
    if (!req.isAdmin) {
        assertOwnId(req, filter.payerID);
        filter.payerID = req.user._id;
    }
    return input.sendList(req, res, await PaymentHistory.find(filter), "PaymentHistory");
});

router.put("/PaymentHistory/:entryID", requireAdmin, async (req, res) => {
    const entry = await PaymentHistory.findById(input.requiredId(req.params.entryID, "Payment ID"));
    if (!entry) throw new HttpError(404, "Payment history with provided ID not found");
    entry.set(input.pick(input.bodyOf(req), PAYMENT_FIELDS));
    res.json(await entry.save());
});

router.delete("/PaymentHistory/:entryID", requireAdmin, async (req, res) => {
    const _id = input.requiredId(req.params.entryID, "Payment ID");
    const { deletedCount } = await PaymentHistory.deleteOne({ _id });
    res.json({ acknowledged: true, deletedCount, deepDelete: true });
});

/* #endregion */
