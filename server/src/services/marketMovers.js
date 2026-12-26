const mongoose = require("mongoose");
const { HttpError } = require("../lib/errors");
const stockData = require("./stockData");

const MarketMovers = mongoose.model("MarketMovers");

// Replaces the stored market movers. The old ones are only removed once the new
// ones are saved, so a failed fetch leaves the last good list in place.
async function updateMarketMovers() {
    const values = (await stockData.getMarketMovers()).slice(0, 5);
    if (!values.length) throw new HttpError(502, "No market movers were returned.");

    const saved = await MarketMovers.insertMany(
        values.map((mover) => ({
            symbol: mover.symbol,
            name: mover.name,
            exchange: mover.exchange,
            datetime: mover.datetime,
            last: mover.last,
            high: mover.high,
            low: mover.low,
            volume: mover.volume,
            change: mover.change,
            percent_change: mover.percent_change,
        }))
    );
    await MarketMovers.deleteMany({ _id: { $nin: saved.map((mover) => mover._id) } });
    return saved;
}

module.exports = { updateMarketMovers };
