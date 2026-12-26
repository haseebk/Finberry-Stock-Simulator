const mongoose = require("mongoose");
const { priceHoldings, valueHoldings } = require("./valuation");

const Simulator = mongoose.model("Simulator");
const SimulatorEnrollment = mongoose.model("SimulatorEnrollment");
const Holding = mongoose.model("Holding");

// Only record a new point on the equity curve when the total moved this much.
const HISTORY_THRESHOLD = 50;

async function rankSimulator(simulator, holdingsByEnrollment, prices, pricedAt) {
    const enrollments = await SimulatorEnrollment.find({ simulator: simulator._id });

    for (const enrollment of enrollments) {
        const holdings = holdingsByEnrollment.get(String(enrollment._id)) ?? [];
        const { stockBalance, lookupFailed } = valueHoldings(holdings, prices);
        // Keep the previous total when prices could not be fetched, rather than
        // valuing someone's shares at nothing during an outage.
        if (lookupFailed && enrollment.lastCalculatedTotal != null) continue;

        const total = stockBalance + enrollment.balance;
        const change = Math.abs(total - (enrollment.lastCalculatedTotal ?? 0));
        if (enrollment.pastCalculatedTotal.length === 0 || change > HISTORY_THRESHOLD) {
            enrollment.pastCalculatedTotal.push({ balance: total, datetime: pricedAt });
        }
        enrollment.lastCalculatedTotal = total;
        enrollment.lastCalculatedTotalDate = pricedAt;
    }

    enrollments.sort((a, b) => b.lastCalculatedTotal - a.lastCalculatedTotal);
    for (const [position, enrollment] of enrollments.entries()) {
        enrollment.lastCalculatedRanking = position + 1;
        await enrollment.save(); // Writes only the changed fields, never the balance.
    }
    return enrollments.length;
}

// Re-prices and re-ranks the given simulators.
async function updateLeaderboards(simulators) {
    const enrollmentIDs = await SimulatorEnrollment.find({
        simulator: { $in: simulators.map((simulator) => simulator._id) },
    }).distinct("_id");
    const holdings = await Holding.find({
        simulatorEnrollment: { $in: enrollmentIDs },
        quantity: { $gt: 0 },
    });
    const prices = await priceHoldings(holdings);
    const { missingPrices } = valueHoldings(holdings, prices);

    const holdingsByEnrollment = Map.groupBy(holdings, (h) => String(h.simulatorEnrollment));
    const pricedAt = Date.now();
    let ranked = 0;
    for (const simulator of simulators) {
        ranked += await rankSimulator(simulator, holdingsByEnrollment, prices, pricedAt);
    }
    return { totalNumberOfParticipatingUserEntries: ranked, missingPrices };
}

async function updateAllLeaderboards() {
    return updateLeaderboards(await Simulator.find({ hidden: false }));
}

module.exports = { updateLeaderboards, updateAllLeaderboards };
