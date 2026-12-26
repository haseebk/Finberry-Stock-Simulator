const { createHash } = require("node:crypto");
const mongoose = require("mongoose");
const { HttpError } = require("../lib/errors");
const stockData = require("./stockData");

const Simulator = mongoose.model("Simulator");
const SimulatorEnrollment = mongoose.model("SimulatorEnrollment");
const Holding = mongoose.model("Holding");
const TradeTransaction = mongoose.model("TradeTransaction");
const User = mongoose.model("User");

const BUY = 1;
const SELL = 2;

// An _id derived from what makes the document unique. Two simultaneous requests
// then collide on _id instead of creating duplicates, without adding a unique
// index that existing data might violate.
function derivedId(...parts) {
    const hash = createHash("sha256").update(JSON.stringify(parts.map(String))).digest("hex");
    return new mongoose.Types.ObjectId(hash.slice(0, 24));
}

async function enroll(user, simulatorID) {
    const simulator = await Simulator.findOne({ _id: simulatorID, hidden: { $ne: true } });
    if (!simulator) throw new HttpError(404, "That simulator could not be found.");

    if (await SimulatorEnrollment.exists({ user: user._id, simulator: simulator._id })) {
        throw new HttpError(400, "User already enrolled in simulator");
    }

    let enrollment;
    try {
        enrollment = await SimulatorEnrollment.create({
            _id: derivedId("enrollment", user._id, simulator._id),
            user: user._id,
            simulator: simulator._id,
            balance: simulator.userStartFund,
            joinDate: Date.now(),
        });
    } catch (e) {
        if (e.code === 11000) throw new HttpError(400, "User already enrolled in simulator");
        throw e;
    }

    await Simulator.updateOne(
        { _id: simulator._id },
        { $addToSet: { simulatorEnrollments: enrollment._id } }
    );
    await User.updateOne(
        { _id: user._id },
        { $addToSet: { simulatorEnrollments: enrollment._id } }
    );
    return enrollment;
}

// Adds shares (or, with negative values, takes back a failed purchase) and
// recalculates the average price inside one atomic update.
function holdingUpdate(quantity, cost) {
    const held = { $ifNull: ["$quantity", 0] };
    const average = { $ifNull: ["$averagePurchasePrice", 0] };
    const total = { $add: [held, quantity] };
    return {
        quantity: total,
        averagePurchasePrice: {
            $cond: [
                { $gt: [total, 0] },
                { $divide: [{ $add: [{ $multiply: [average, held] }, cost] }, total] },
                0,
            ],
        },
    };
}

async function addShares(enrollmentID, listing, quantity, cost) {
    const key = {
        simulatorEnrollment: enrollmentID,
        symbol: listing.symbol,
        index: listing.exchange,
    };
    const existing = await Holding.findOne(key, { _id: 1 });
    const _id =
        existing?._id ?? derivedId("holding", enrollmentID, listing.symbol, listing.exchange);
    const fields = Object.fromEntries(Object.entries(key).map(([k, v]) => [k, { $literal: v }]));
    const update = [{ $set: { ...fields, ...holdingUpdate(quantity, cost) } }];
    const options = { upsert: true, returnDocument: "after", updatePipeline: true };

    try {
        return await Holding.findOneAndUpdate({ _id }, update, options);
    } catch (e) {
        // Another request created the holding first; now there is one to update.
        if (e.code !== 11000) throw e;
        return Holding.findOneAndUpdate({ _id }, update, options);
    }
}

async function buy(enrollment, { symbol, quantity }, undo) {
    const listing = await stockData.findListing(symbol);
    if (!listing) throw new HttpError(400, `${symbol} is not available to trade.`);
    const price = await stockData.getTradePrice(symbol, listing.exchange);
    if (!price) throw new HttpError(503, `There is no live price for ${symbol} right now.`);
    const cost = price * quantity;

    // The balance check and the debit are one operation, so simultaneous orders
    // cannot spend the same money twice.
    const debited = await SimulatorEnrollment.findOneAndUpdate(
        { _id: enrollment._id, balance: { $gte: cost } },
        { $inc: { balance: -cost } },
        { returnDocument: "after" }
    );
    if (!debited) {
        throw new HttpError(400, "Insufficient balance to complete the buy order.", {
            currentBalance: enrollment.balance,
            required: cost,
        });
    }
    undo.push(() =>
        SimulatorEnrollment.updateOne({ _id: enrollment._id }, { $inc: { balance: cost } })
    );

    const holding = await addShares(enrollment._id, listing, quantity, cost);
    undo.push(() =>
        Holding.updateOne({ _id: holding._id }, [{ $set: holdingUpdate(-quantity, -cost) }], {
            updatePipeline: true,
        })
    );
    return { holding, price, index: listing.exchange, balance: debited.balance };
}

async function sell(enrollment, { symbol, index, quantity }, undo) {
    const held = await Holding.findOne({ simulatorEnrollment: enrollment._id, symbol, index });
    if (!held) {
        throw new HttpError(400, "You do not hold this stock in this simulator.");
    }
    const price = await stockData.getTradePrice(symbol, held.index);
    if (!price) throw new HttpError(503, `There is no live price for ${symbol} right now.`);

    const holding = await Holding.findOneAndUpdate(
        { _id: held._id, quantity: { $gte: quantity } },
        { $inc: { quantity: -quantity } },
        { returnDocument: "after" }
    );
    if (!holding) {
        throw new HttpError(400, "Insufficient number of stocks to sell.", {
            currentStockCount: held.quantity,
            required: quantity,
        });
    }
    undo.push(() => Holding.updateOne({ _id: held._id }, { $inc: { quantity } }));

    const proceeds = price * quantity;
    const credited = await SimulatorEnrollment.findOneAndUpdate(
        { _id: enrollment._id },
        { $inc: { balance: proceeds } },
        { returnDocument: "after" }
    );
    if (!credited) throw new HttpError(404, "You are not enrolled in that simulator.");
    undo.push(() =>
        SimulatorEnrollment.updateOne({ _id: enrollment._id }, { $inc: { balance: -proceeds } })
    );
    return { holding, price, index: held.index, balance: credited.balance };
}

// Places an order at the server's own price and time.
//
// Each step is an atomic update, and `undo` reverses the finished ones if a
// later step fails. Transactions would need a replica set, which a local
// MongoDB usually is not.
async function placeOrder(user, simulatorID, order) {
    const enrollment = await SimulatorEnrollment.findOne({
        user: user._id,
        simulator: simulatorID,
    });
    if (!enrollment) throw new HttpError(404, "You are not enrolled in that simulator.");

    const undo = [];
    try {
        const execute = order.transactionType === BUY ? buy : sell;
        const { holding, price, index, balance } = await execute(enrollment, order, undo);

        const tradeTransaction = await TradeTransaction.create({
            simulatorEnrollment: enrollment._id,
            symbol: order.symbol,
            index,
            transactionType: order.transactionType,
            quantity: order.quantity,
            price,
            transactionTime: Date.now(),
        });
        undo.push(() => TradeTransaction.deleteOne({ _id: tradeTransaction._id }));

        await SimulatorEnrollment.updateOne(
            { _id: enrollment._id },
            { $addToSet: { holdings: holding._id }, $push: { tradeHistory: tradeTransaction._id } }
        );
        return { holding, balance, tradeTransaction };
    } catch (e) {
        for (const reverse of undo.reverse()) {
            await reverse().catch((undoError) =>
                console.error(`Could not undo a trade for ${enrollment._id}:`, undoError)
            );
        }
        throw e;
    }
}

module.exports = { BUY, SELL, enroll, placeOrder };
