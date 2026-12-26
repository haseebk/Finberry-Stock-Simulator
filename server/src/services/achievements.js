const mongoose = require("mongoose");

const Simulator = mongoose.model("Simulator");
const SimulatorEnrollment = mongoose.model("SimulatorEnrollment");
const Badge = mongoose.model("Badge");
const UserBadge = mongoose.model("UserBadge");
const User = mongoose.model("User");

async function removeUserBadge(userBadge) {
    await UserBadge.deleteOne({ _id: userBadge._id });
    await User.updateOne({ _id: userBadge.user }, { $pull: { badges: userBadge._id } });
}

// Gives a badge to one user, taking it from whoever held it before. The badge
// itself is created the first time it is awarded.
async function award(userID, { acquisition, ...details }) {
    const badge =
        (await Badge.findOne({ displayName: details.displayName })) ??
        (await Badge.create({ ...details, type: "Achievement", enabled: true }));

    for (const previous of await UserBadge.find({ badgeType: badge._id })) {
        await removeUserBadge(previous);
    }

    const userBadge = await UserBadge.create({
        user: userID,
        badgeType: badge._id,
        acquisition,
        retracted: false,
        displayPosition: 1,
        dateEarned: Date.now(),
    });
    await User.updateOne({ _id: userID }, { $push: { badges: userBadge._id } });
}

// Rarity: 0 Common, 1 Uncommon, 2 Rare, 3 Epic, 4 Legendary, 5 Mythic, 6 Exotic.
const TOP_BADGES = [
    { prefix: "First on the leaderboard", rarity: 4, image: "first.png" },
    { prefix: "Second Place on the leaderboard", rarity: 3, image: "second.png" },
    { prefix: "Third Place on the leaderboard", rarity: 2, image: "third.png" },
];

// Awards the top three and last place badges for one simulator.
async function awardForSimulator(simulator) {
    const ranked = await SimulatorEnrollment.find(
        {
            simulator: simulator._id,
            lastCalculatedTotal: { $ne: null },
            lastCalculatedRanking: { $gt: -1 },
        },
        { user: 1, lastCalculatedRanking: 1 }
    )
        .sort({ lastCalculatedRanking: 1 })
        .populate({ path: "user", select: "_id" });

    const place = `"${simulator.title}" Simulator`;
    const asOf = new Date().toUTCString();
    const awards = TOP_BADGES.map(({ prefix, rarity, image }, position) => ({
        enrollment: ranked[position],
        displayName: `${prefix} of the ${place}`,
        rarity,
        image,
        acquisition: `Awarded for excellent performance on the "${simulator.title}" simulator as of ${asOf}`,
    }));
    awards.push({
        enrollment: ranked.at(-1),
        displayName: `Dead Last of the ${place}`,
        rarity: 1,
        image: "last.png",
        acquisition: `Awarded for "interesting" performance on the "${simulator.title}" simulator as of ${asOf}`,
    });

    let awarded = 0;
    for (const { enrollment, displayName, rarity, image, acquisition } of awards) {
        if (!enrollment?.user) continue; // Fewer players than badges, or a deleted account.
        await award(enrollment.user._id, {
            displayName,
            description: ` ${place}`,
            rarity,
            image: `../../images/badges/${image}`,
            acquisition,
        });
        awarded += 1;
    }
    return { simulatorID: simulator._id, simulatorName: simulator.title, awarded };
}

async function awardForAllSimulators() {
    const results = [];
    for (const simulator of await Simulator.find({ hidden: false })) {
        results.push(await awardForSimulator(simulator));
    }
    return results;
}

module.exports = { awardForSimulator, awardForAllSimulators, removeUserBadge };
