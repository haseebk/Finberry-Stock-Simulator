const mongoose = require("mongoose");
const stockData = require("./stockData");

const Holding = mongoose.model("Holding");

// Holdings are priced once per symbol and exchange.
const priceKey = ({ symbol, index }) => JSON.stringify([symbol, index]);

// Prices the given holdings one at a time (Twelve Data limits requests per
// minute). A price is null when the symbol is unknown and undefined when the
// lookup failed.
async function priceHoldings(holdings) {
    const prices = new Map();
    for (const holding of holdings) {
        const key = priceKey(holding);
        if (!(holding.quantity > 0) || prices.has(key)) continue;
        try {
            prices.set(key, await stockData.getTradePrice(holding.symbol, holding.index));
        } catch {
            prices.set(key, undefined); // Already logged by stockData.
        }
    }
    return prices;
}

// Total value of the holdings, and the symbols that could not be priced.
// Symbols and exchanges come from old requests, so the dictionaries have no
// prototype: a holding on the exchange "__proto__" is just another key.
function valueHoldings(holdings, prices) {
    const missingPrices = Object.create(null);
    let stockBalance = 0;
    let lookupFailed = false;

    for (const holding of holdings) {
        if (!(holding.quantity > 0)) continue;
        const price = prices.get(priceKey(holding));
        if (price > 0) {
            stockBalance += holding.quantity * price;
            continue;
        }
        if (price === undefined) lookupFailed = true;
        missingPrices[holding.index] ??= Object.create(null);
        missingPrices[holding.index][holding.symbol] = "Missing Price";
    }

    return { stockBalance, missingPrices, lookupFailed };
}

async function valueEnrollment(enrollment) {
    const holdings = await Holding.find({
        simulatorEnrollment: enrollment._id,
        quantity: { $gt: 0 },
    });
    const { stockBalance, missingPrices } = valueHoldings(holdings, await priceHoldings(holdings));
    return { stockBalance, cashBalance: enrollment.balance, missingPrices };
}

module.exports = { priceKey, priceHoldings, valueHoldings, valueEnrollment };
