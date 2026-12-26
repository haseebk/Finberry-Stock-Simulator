const express = require("express");
const { HttpError } = require("../lib/errors");
const input = require("../lib/input");
const stockData = require("../services/stockData");

// Public market data. Every uncached lookup spends Twelve Data credits, so
// parameters are checked here and the whole router is rate limited in index.js.
const router = express.Router();
module.exports = router;

const EXCHANGE = /^[A-Za-z0-9 .\-]{1,30}$/;
const TIMEZONE = /^[A-Za-z0-9_+\-/]{1,40}$/;
const DATE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$|^today$|^yesterday$/;
const INTERVAL = /^(1min|5min|15min|30min|45min|1h|2h|4h|1day|1week|1month)$/;

function marketParams(query, patterns) {
    const params = { symbol: input.requiredSymbol(query.symbol) };
    for (const [name, pattern] of Object.entries(patterns)) {
        const value = input.optionalString(query[name], name, { pattern });
        if (value !== undefined) params[name] = value;
    }
    return params;
}

// Latest price. -1 means there is no price for the symbol.
router.get("/price", async (req, res) => {
    const { symbol, exchange } = marketParams(req.query, { exchange: EXCHANGE });
    const listed = await stockData.findListing(symbol);
    const price = listed ? await stockData.getPrice(symbol, exchange) : null;
    res.json({ price: price ?? -1 });
});

router.get("/quote", async (req, res) => {
    const quote = await stockData.getQuote(
        marketParams(req.query, { exchange: EXCHANGE, interval: INTERVAL, timezone: TIMEZONE })
    );
    if (!quote) throw new HttpError(404, "No quote available for that symbol.");
    res.json(quote);
});

router.get("/time_series", async (req, res) => {
    const params = marketParams(req.query, {
        exchange: EXCHANGE,
        interval: INTERVAL,
        timezone: TIMEZONE,
        date: DATE,
        start_date: DATE,
        end_date: DATE,
    });
    if (!params.interval) throw new HttpError(400, "interval is required.");
    const outputsize = input.optionalNumber(req.query.outputsize, "outputsize", { min: 1, max: 5000 });
    if (outputsize !== undefined) params.outputsize = Math.floor(outputsize);

    const data = await stockData.getTimeSeries(params);
    if (!data) throw new HttpError(404, "No price history available for that symbol.");
    res.json({ data });
});

router.get("/stocks", async (req, res) => {
    res.json(await stockData.getStocks());
});

router.get("/exist/:symbol", async (req, res) => {
    const listing = await stockData.findListing(input.requiredSymbol(req.params.symbol));
    res.json(listing !== null);
});
