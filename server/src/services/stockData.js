const NodeCache = require("node-cache");
const { HttpError } = require("../lib/errors");

const API_URL = "https://api.twelvedata.com/";
const EXCHANGES = ["NASDAQ", "NYSE"];
const STOCK_LIST_TTL_MS = 24 * 60 * 60 * 1000;

// Caches are per instance. maxKeys stops requests for made-up symbols from
// growing them without limit.
const priceCache = new NodeCache({ stdTTL: 300, maxKeys: 5000 });
const quoteCache = new NodeCache({ stdTTL: 300, maxKeys: 2000 });
const timeSeriesCache = new NodeCache({ stdTTL: 3600, maxKeys: 1000 });

function remember(cache, key, value) {
    try {
        cache.set(key, value);
    } catch {
        cache.flushAll(); // Full: start again rather than stop caching.
    }
    return value;
}

// The URL contains the API key, so neither it nor the raw error may be logged,
// thrown or returned.
async function callApi(path, params) {
    const apikey = process.env.REACT_APP_FINBERRY_TWELVEDATA_API_KEY;
    if (!apikey) {
        console.error("REACT_APP_FINBERRY_TWELVEDATA_API_KEY is not set.");
        throw new HttpError(503, "Market data is unavailable right now.");
    }

    const url = new URL(path, API_URL);
    url.search = new URLSearchParams({ ...params, apikey }).toString();

    let status;
    let body = null;
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
        status = response.status;
        body = await response.json();
    } catch (e) {
        console.error(`Twelve Data ${path} request failed (${status ?? e.name}).`);
        throw new HttpError(502, "Market data is unavailable right now.");
    }

    // Twelve Data can report an error inside a 200 response.
    if (status !== 200 || body?.status === "error") {
        const code = body?.code ?? status;
        if (code === 400 || code === 404) return null; // Unknown symbol.
        console.error(`Twelve Data ${path} returned ${code}.`);
        throw new HttpError(502, "Market data is unavailable right now.");
    }
    return body;
}

let stockList = { listings: new Map(), fetchedAt: 0 };
let stockListRequest = null;

async function fetchStockList() {
    const listings = new Map();
    for (const exchange of EXCHANGES) {
        const body = await callApi("stocks", { exchange, type: "Common Stock" });
        for (const { symbol, name } of body?.data ?? []) {
            if (!listings.has(symbol)) listings.set(symbol, { symbol, name, exchange });
        }
    }
    if (!listings.size) throw new HttpError(502, "Market data is unavailable right now.");
    stockList = { listings, fetchedAt: Date.now() };
}

// Every tradable symbol, keyed by symbol.
async function getListings() {
    if (Date.now() - stockList.fetchedAt > STOCK_LIST_TTL_MS) {
        stockListRequest ??= fetchStockList().finally(() => (stockListRequest = null));
        try {
            await stockListRequest;
        } catch (e) {
            if (!stockList.listings.size) throw e; // Otherwise keep using the old list.
        }
    }
    return stockList.listings;
}

async function getStocks() {
    return [...(await getListings()).values()]
        .map(({ symbol, name }) => ({ symbol, name }))
        .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

async function findListing(symbol) {
    return (await getListings()).get(symbol) ?? null;
}

// Latest price, or null when Twelve Data does not know the symbol. Throws when
// the lookup itself fails, so an outage is never mistaken for a price.
async function getPrice(symbol, exchange) {
    const key = JSON.stringify([symbol, exchange]);
    const cached = priceCache.get(key);
    if (cached !== undefined) return cached;

    const body = await callApi("price", exchange ? { symbol, exchange } : { symbol });
    const price = Number(body?.price);
    if (!Number.isFinite(price) || price <= 0) return null;
    return remember(priceCache, key, price);
}

// The price used for trades and valuations. Listed symbols are always priced
// the same way, whatever exchange a holding claims, so the same share cannot be
// bought at one price and valued at another.
async function getTradePrice(symbol, exchange) {
    if (await findListing(symbol)) return getPrice(symbol);
    return exchange ? getPrice(symbol, exchange) : null;
}

async function getQuote(params) {
    const key = JSON.stringify(params);
    const cached = quoteCache.get(key);
    if (cached !== undefined) return cached;

    const data = await callApi("quote", params);
    if (!data?.symbol) return null;
    const range = data.fifty_two_week;
    return remember(quoteCache, key, {
        symbol: data.symbol,
        name: data.name,
        exchange: data.exchange,
        currency: data.currency,
        open: Number(data.open),
        high: Number(data.high),
        low: Number(data.low),
        close: Number(data.close),
        previousClose: Number(data.previous_close),
        change: Number(data.change),
        percentChange: Number(data.percent_change),
        volume: Number(data.volume),
        averageVolume: Number(data.average_volume),
        fiftyTwoWeek: range ? { low: Number(range.low), high: Number(range.high) } : null,
        isMarketOpen: data.is_market_open,
    });
}

async function getTimeSeries(params) {
    const key = JSON.stringify(params);
    const cached = timeSeriesCache.get(key);
    if (cached !== undefined) return cached;

    const data = await callApi("time_series", params);
    return data ? remember(timeSeriesCache, key, data) : null;
}

async function getMarketMovers() {
    const body = await callApi("market_movers/stocks", { outputsize: 5 });
    return Array.isArray(body?.values) ? body.values : [];
}

module.exports = {
    getStocks,
    findListing,
    getPrice,
    getTradePrice,
    getQuote,
    getTimeSeries,
    getMarketMovers,
};
