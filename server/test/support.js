// Runs the real app against an in-memory MongoDB. Google's signing keys and
// Twelve Data are replaced by a fake fetch, so the tests never use the network.
const { MongoMemoryServer } = require("mongodb-memory-server-core");
const mongoose = require("mongoose");

const PROJECT_ID = "finberry-test";
const ADMIN_UID = "admin-uid";
const CRON_SECRET = "test-cron-secret-value";
const API_KEY = "test-twelve-data-key";

const realFetch = globalThis.fetch;

// What Twelve Data currently "returns". Tests change these.
const market = {
    prices: { AAPL: 100, MSFT: 200, T: 20 },
    down: false,
    requests: [],
};

const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
    });

function fakeTwelveData(url) {
    market.requests.push(url);
    if (market.down) return json({ code: 429, status: "error", message: "limit" }, 429);
    const symbol = url.searchParams.get("symbol");
    const price = market.prices[symbol];
    switch (url.pathname) {
        case "/stocks":
            return json({
                data:
                    url.searchParams.get("exchange") === "NASDAQ"
                        ? [
                              { symbol: "MSFT", name: "Microsoft" },
                              { symbol: "AAPL", name: "Apple" },
                          ]
                        : [{ symbol: "T", name: "AT&T" }],
            });
        case "/price":
            // The same ticker costs far more on the exchange an attacker might name.
            return price
                ? json({ price: String(url.searchParams.get("exchange") ? price * 50 : price) })
                : json({ code: 404, status: "error" });
        case "/quote":
            return price
                ? json({
                      symbol,
                      name: symbol,
                      exchange: "NASDAQ",
                      close: String(price),
                      change: "1.5",
                      percent_change: "1.52",
                  })
                : json({ code: 404, status: "error" });
        case "/time_series":
            return json({ meta: { symbol, exchange: "NASDAQ" }, values: [{ close: "1" }] });
        case "/market_movers/stocks":
            return json({
                values: ["AAPL", "MSFT"].map((mover) => ({
                    symbol: mover,
                    name: mover,
                    exchange: "NASDAQ",
                    datetime: "2026-01-01",
                    last: 1,
                    high: 1,
                    low: 1,
                    volume: 1,
                    change: 1,
                    percent_change: 1,
                })),
            });
        default:
            throw new Error(`Unexpected Twelve Data request: ${url.pathname}`);
    }
}

async function start() {
    const jose = await import("jose");
    const trusted = await jose.generateKeyPair("RS256");
    const untrusted = await jose.generateKeyPair("RS256");
    const jwk = { ...(await jose.exportJWK(trusted.publicKey)), kid: "k1", alg: "RS256" };

    globalThis.fetch = async (input, init) => {
        const url = new URL(input.url ?? input);
        if (url.hostname === "127.0.0.1") return realFetch(input, init);
        if (url.hostname === "www.googleapis.com") return json({ keys: [jwk] });
        if (url.hostname === "api.twelvedata.com") return fakeTwelveData(url);
        throw new Error(`Unexpected request to ${url.hostname}`);
    };

    const mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
        NODE_ENV: "test",
        REACT_APP_DB: mongo.getUri("finberry"),
        FIREBASE_PROJECT_ID: PROJECT_ID,
        ADMIN_FIREBASE_UIDS: `someone-else, ${ADMIN_UID}`,
        CRON_SECRET,
        REACT_APP_FINBERRY_TWELVEDATA_API_KEY: API_KEY,
        ALLOWED_ORIGINS: "https://app.example",
        // Used to unlock wiping the database. It must no longer do anything.
        REACT_APP_DEVELOPMENT: "true",
    });
    const app = require("../index.js");
    await mongoose.connection.asPromise();
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const base = `http://127.0.0.1:${server.address().port}/`;

    // A Firebase ID token, valid unless overridden.
    function token(uid, email, { claims = {}, key = trusted.privateKey, header = {} } = {}) {
        const now = Math.floor(Date.now() / 1000);
        return new jose.SignJWT({
            email,
            email_verified: false,
            auth_time: now - 10,
            iss: `https://securetoken.google.com/${PROJECT_ID}`,
            aud: PROJECT_ID,
            sub: uid,
            iat: now - 10,
            exp: now + 3600,
            ...claims,
        })
            .setProtectedHeader({ alg: "RS256", kid: "k1", ...header })
            .sign(key);
    }

    async function request(method, path, { as, body, headers = {} } = {}) {
        const response = await realFetch(base + path, {
            method,
            headers: {
                ...(as ? { authorization: `Bearer ${as}` } : {}),
                ...(body === undefined ? {} : { "content-type": "application/json" }),
                ...headers,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        let data;
        try {
            data = JSON.parse(text);
        } catch {
            data = text;
        }
        return { status: response.status, headers: response.headers, body: data, text };
    }

    async function stop() {
        await new Promise((resolve) => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
        globalThis.fetch = realFetch;
    }

    return { request, token, untrustedKey: untrusted.privateKey, stop, mongoUri: mongo.getUri() };
}

module.exports = { start, market, ADMIN_UID, CRON_SECRET, API_KEY };
