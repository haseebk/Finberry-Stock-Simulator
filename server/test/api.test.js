const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const path = require("node:path");
const mongoose = require("mongoose");
const { start, market, ADMIN_UID, CRON_SECRET, API_KEY } = require("./support");

let api;
let request;
const model = (name) => mongoose.model(name);

// Signed-in people, created by `before` through the real sign-up endpoint.
const alice = { email: "alice@example.com" };
const bob = { email: "bob@example.com" };
let admin;
let simulator;
let lesson;

const signUp = (username, email) => ({
    // What RegisterPage sends, including the fields the server must ignore.
    firstName: username,
    lastName: "Tester",
    email,
    phoneNum: "555",
    username,
    dateOfBirth: Date.now(),
    preferredName: "test",
    permissionLevel: "0",
});

const order = (overrides = {}) => ({
    symbol: "AAPL",
    index: "NASDAQ",
    transactionType: 1,
    quantity: 10,
    price: 100,
    transactionTime: Date.now(),
    ...overrides,
});

const trade = (person, overrides, options = {}) =>
    request("POST", `game/simulator/${simulator._id}/${person.email}`, {
        as: person.token,
        body: order(overrides),
        ...options,
    });

const enrollmentOf = (person) =>
    model("SimulatorEnrollment").findOne({ user: person.id, simulator: simulator._id });

// A fresh player with their own balance, so tests do not affect each other.
let players = 0;
async function newPlayer({ enrolled = true } = {}) {
    const uid = `player-${++players}`;
    const email = `${uid}@example.com`;
    const person = { email, token: await api.token(uid, email) };
    const created = await request("POST", "account/user", {
        as: person.token,
        body: signUp(uid, email),
    });
    assert.equal(created.status, 200, created.text);
    person.id = created.body._id;
    if (enrolled) {
        const joined = await request("POST", `game/simulator/${simulator._id}`, {
            as: person.token,
            body: { email },
        });
        assert.equal(joined.status, 200, joined.text);
    }
    return person;
}

before(async () => {
    api = await start();
    request = api.request;
    admin = await api.token(ADMIN_UID, "admin@example.com");

    for (const [uid, person] of Object.entries({ alice, bob })) {
        person.token = await api.token(uid, person.email);
        const { status, body, text } = await request("POST", "account/user", {
            as: person.token,
            body: signUp(uid, person.email),
        });
        assert.equal(status, 200, text);
        person.id = body._id;
    }

    simulator = (
        await request("POST", "game/simulator", {
            as: admin,
            body: {
                title: "Season 1",
                description: "Test run",
                startTime: "2026-01-01",
                stopTime: "2027-01-01",
                userStartFund: 10000,
            },
        })
    ).body;
    lesson = (
        await request("POST", "educational/lesson", {
            as: admin,
            body: { title: "Stocks", description: "Intro", content: "Words", author: "Finberry" },
        })
    ).body;
    for (const person of [alice, bob]) {
        const joined = await request("POST", `game/simulator/${simulator._id}`, {
            as: person.token,
            body: { email: person.email },
        });
        assert.equal(joined.status, 200, joined.text);
    }
});

after(() => api?.stop());

describe("tokens", () => {
    const read = (as) => request("GET", "account/watchlist", { as });

    test("only genuine, current tokens for this project are accepted", async () => {
        assert.equal((await read(alice.token)).status, 200);

        const past = Math.floor(Date.now() / 1000) - 7200;
        const rejected = {
            missing: undefined,
            garbage: "not-a-token",
            "signed by someone else": await api.token("alice", alice.email, {
                key: api.untrustedKey,
            }),
            expired: await api.token("alice", alice.email, { claims: { exp: past } }),
            "another project": await api.token("alice", alice.email, { claims: { aud: "other" } }),
            "another issuer": await api.token("alice", alice.email, {
                claims: { iss: "https://securetoken.google.com/other" },
            }),
            "no subject": await api.token("", alice.email),
        };
        for (const [reason, token] of Object.entries(rejected)) {
            assert.equal((await read(token)).status, 401, reason);
        }

        const [, payload] = alice.token.split(".");
        const none = Buffer.from('{"alg":"none"}').toString("base64url");
        assert.equal((await read(`${none}.${payload}.`)).status, 401, "unsigned");
    });

    test("without a project ID, sign-in fails closed and public reads still work", async () => {
        const saved = process.env.FIREBASE_PROJECT_ID;
        delete process.env.FIREBASE_PROJECT_ID;
        try {
            assert.equal((await read(alice.token)).status, 503);
            assert.equal((await trade(alice)).status, 503);
            const lessons = await request("GET", "educational/lesson", { as: alice.token });
            assert.equal(lessons.status, 200);
        } finally {
            process.env.FIREBASE_PROJECT_ID = saved;
        }
    });
});

describe("access control", () => {
    test("every write and private read needs a sign-in", async () => {
        const id = String(new mongoose.Types.ObjectId());
        const endpoints = [
            ["POST", "account/user"],
            ["GET", "account/user?email=alice@example.com&moreDetails=true"],
            ["PUT", `account/user/${alice.id}`],
            ["PUT", `account/user/email/${alice.email}`],
            ["DELETE", `account/user/${alice.id}`],
            ["DELETE", `account/user/email/${alice.email}`],
            ["POST", `account/user/${alice.id}`],
            ["POST", "account/badge"],
            ["PUT", `account/badge/${id}`],
            ["DELETE", `account/badge/${id}`],
            ["POST", "account/userbadge"],
            ["GET", `account/userbadge?user=${alice.id}`],
            ["PUT", `account/userbadge/${id}`],
            ["DELETE", `account/userbadge/${id}`],
            ["POST", "account/follow"],
            ["DELETE", `account/follow?following=${bob.id}`],
            ["GET", `account/watchlist?email=${alice.email}`],
            ["POST", "account/watchlist"],
            ["DELETE", "account/watchlist/AAPL"],
            ["GET", "account/PaymentHistory"],
            ["PUT", `account/PaymentHistory/${id}`],
            ["DELETE", `account/PaymentHistory/${id}`],
            ["POST", "game/simulator"],
            ["PUT", `game/simulator/${simulator._id}`],
            ["DELETE", `game/simulator/${simulator._id}`],
            ["POST", `game/simulator/${simulator._id}`],
            ["POST", `game/simulator/${simulator._id}/${alice.email}`],
            ["GET", "game/simulatorEnrollment"],
            ["DELETE", `game/simulatorEnrollment/${id}`],
            ["GET", `game/balance/${simulator._id}/${alice.email}`],
            [
                "GET",
                `game/balancecalculation/balance/simulatoremail/${simulator._id}/${alice.email}`,
            ],
            ["GET", `game/holding?email=${alice.email}`],
            ["GET", `game/tradeTransaction?email=${alice.email}`],
            ["POST", "game/achievement"],
            ["POST", `game/achievement/${simulator._id}`],
            ["POST", "admin/marketmover"],
            ["POST", "admin/leaderboard"],
            ["POST", `admin/leaderboard/${simulator._id}`],
            ["POST", "admin/mock/simulator"],
            ["POST", "admin/mock/lesson"],
            ["POST", "educational/lesson"],
            ["PUT", `educational/lesson/${lesson._id}`],
            ["DELETE", `educational/lesson/${lesson._id}`],
            ["GET", `educational/lessonprogress?email=${alice.email}`],
            ["PUT", "educational/lessonprogress"],
        ];
        for (const [method, url] of endpoints) {
            const body = method === "POST" || method === "PUT" ? {} : undefined;
            const { status } = await request(method, url, { body });
            assert.equal(status, 401, `${method} ${url}`);
        }
        // The list above covers every route that is not a GET.
        const writes = ["Account", "Admin", "Educational", "Game", "Stock"]
            .flatMap((name) => require(`../src/routes/${name}`).stack)
            .filter(({ route }) => !route.methods.get);
        assert.equal(endpoints.filter(([method]) => method !== "GET").length, writes.length);
    });

    test("nobody can act on or read another account", async () => {
        const as = bob.token;
        const attempts = [
            ["PUT", `account/user/${alice.id}`, { bio: "hacked" }],
            ["PUT", `account/user/email/${alice.email}`, { bio: "hacked" }],
            ["GET", `account/user?email=${alice.email}&moreDetails=true`],
            ["GET", `account/user?_id=${alice.id}`],
            ["GET", `account/userbadge?user=${alice.id}`],
            ["GET", `account/PaymentHistory?payerID=${alice.id}`],
            ["GET", `account/watchlist?email=${alice.email}`],
            ["GET", `account/watchlist?user=${alice.id}`],
            ["POST", "account/watchlist", { email: alice.email, symbol: "AAPL" }],
            ["DELETE", `account/watchlist/AAPL?email=${alice.email}`],
            ["POST", "account/follow", { followerEmail: alice.email, following: bob.id }],
            ["POST", "account/follow", { follower: alice.id, following: bob.id }],
            ["DELETE", `account/follow?follower=${alice.id}&following=${bob.id}`],
            ["POST", `game/simulator/${simulator._id}`, { email: alice.email }],
            ["POST", `game/simulator/${simulator._id}/${alice.email}`, order()],
            ["GET", `game/simulatorEnrollment?user=${alice.id}`],
            ["GET", `game/balance/${simulator._id}/${alice.email}`],
            [
                "GET",
                `game/balancecalculation/balance/simulatoremail/${simulator._id}/${alice.email}`,
            ],
            ["GET", `game/holding?email=${alice.email}`],
            ["GET", `game/tradeTransaction?email=${alice.email}`],
            ["GET", `educational/lessonprogress?email=${alice.email}`],
            ["PUT", "educational/lessonprogress", { email: alice.email, lesson: lesson._id }],
        ];
        for (const [method, url, body] of attempts) {
            const { status } = await request(method, url, { as, body });
            assert.equal(status, 403, `${method} ${url}`);
        }

        // Asking by enrollment ID instead of email finds nothing.
        const { _id } = await enrollmentOf(alice);
        for (const url of [
            `game/simulatorEnrollment?_id=${_id}`,
            `game/holding?simulatorEnrollment=${_id}`,
            `game/tradeTransaction?simulatorEnrollment=${_id}`,
        ]) {
            assert.deepEqual((await request("GET", url, { as })).body, [], url);
        }
        assert.equal((await model("User").findById(alice.id)).bio, " ");
    });

    test("admin actions are refused to everyone else", async () => {
        // A permissionLevel in the database does not make anyone an admin.
        await model("User").updateOne({ _id: bob.id }, { permissionLevel: 3 });
        const attempts = [
            ["POST", "game/simulator", {}],
            ["DELETE", `game/simulator/${simulator._id}`],
            ["POST", `account/user/${bob.id}`, { premiumTier: 2, premiumExpiryDate: "2030-01-01" }],
            ["DELETE", `account/user/${bob.id}`],
            ["POST", "account/badge", {}],
            ["POST", "account/userbadge", {}],
            ["POST", "educational/lesson", {}],
            ["DELETE", `educational/lesson/${lesson._id}`],
            ["POST", "admin/leaderboard", {}],
            ["POST", "admin/marketmover", {}],
            ["POST", "game/achievement", {}],
        ];
        for (const [method, url, body] of attempts) {
            const { status } = await request(method, url, { as: bob.token, body });
            assert.equal(status, 403, `${method} ${url}`);
        }
    });

    test("there is no way to wipe a collection, even in development mode", async () => {
        const urls = [
            "admin/schemas",
            "account/user",
            "account/badge",
            "account/userbadge",
            "account/PaymentHistory",
            "game/simulator",
            "game/simulatorEnrollment",
            "game/holding",
            "game/tradeTransaction",
            "game/marketmovers",
            "educational/lesson",
        ];
        for (const url of urls) {
            assert.equal((await request("DELETE", url, { as: admin })).status, 404, url);
        }
        assert.ok((await model("User").countDocuments()) >= 2);
    });

    test("scheduled jobs accept the cron secret, but nothing else does", async () => {
        assert.equal((await request("POST", "admin/marketmover", { as: CRON_SECRET })).status, 200);
        assert.equal((await request("POST", "admin/marketmover", { as: "wrong" })).status, 401);
        const create = await request("POST", "game/simulator", { as: CRON_SECRET, body: {} });
        assert.equal(create.status, 401);
    });
});

describe("sign-up", () => {
    test("the email comes from the token and privileges cannot be chosen", async () => {
        const token = await api.token("carol", "carol@example.com");
        const { status, body } = await request("POST", "account/user", {
            as: token,
            body: {
                ...signUp("carol", "Carol@Example.com"),
                permissionLevel: "3",
                premiumTier: 2,
                premiumExpiryDate: "2099-01-01",
                firebaseUid: "alice",
            },
        });
        assert.equal(status, 200);
        assert.equal(body.email, "carol@example.com");
        assert.equal(body.permissionLevel, 0);
        assert.equal(body.premiumTier, 0);
        assert.equal(body.premiumExpiryDate, null);
        assert.equal(body.firebaseUid, undefined);

        const mismatch = await request("POST", "account/user", {
            as: await api.token("dave", "dave@example.com"),
            body: signUp("dave", alice.email),
        });
        assert.equal(mismatch.status, 403);
    });

    test("duplicates and missing fields keep their error codes", async () => {
        const again = await request("POST", "account/user", {
            as: alice.token,
            body: signUp("alice2", alice.email),
        });
        assert.deepEqual([again.status, again.body.errorCode], [400, 2]);

        const as = await api.token("erin", "erin@example.com");
        const taken = await request("POST", "account/user", {
            as,
            body: signUp("alice", "erin@example.com"),
        });
        assert.deepEqual([taken.status, taken.body.errorCode], [400, 3]);
        const missing = await request("POST", "account/user", { as, body: { username: "erin" } });
        assert.deepEqual([missing.status, missing.body.errorCode], [400, 1]);
        // Signed in to Firebase but never registered.
        const own = await request("GET", "account/user?email=erin@example.com", { as });
        assert.deepEqual([own.status, own.body], [200, []]);
    });

    test("existing users keep working, and their record is tied to one account", async () => {
        // As written by the older deployment: mixed-case email, no firebaseUid.
        await model("User").collection.insertOne({
            email: "Legacy@Example.com",
            username: "legacy",
            firstName: "Old",
            lastName: "User",
            permissionLevel: 0,
        });
        const url = "account/user?email=legacy@example.com&moreDetails=true";
        const owner = await api.token("legacy-uid", "legacy@example.com");
        assert.equal((await request("GET", url, { as: owner })).body[0].username, "legacy");

        const other = await api.token("other-uid", "legacy@example.com");
        assert.equal((await request("GET", url, { as: other })).status, 403);

        const verified = await api.token("new-uid", "legacy@example.com", {
            claims: { email_verified: true },
        });
        assert.equal((await request("GET", url, { as: verified })).body[0].username, "legacy");
    });
});

describe("profiles", () => {
    test("you can edit your profile but not your privileges", async () => {
        const person = await newPlayer({ enrolled: false });
        const { status, body } = await request("PUT", `account/user/email/${person.email}`, {
            as: person.token,
            body: {
                bio: "Hello",
                privacySettings: { badges: false },
                permissionLevel: 3,
                premiumTier: 2,
                premiumExpiryDate: "2099-01-01",
                accountStatus: 2,
                email: "x@example.com",
                username: "root",
                badges: [alice.id],
            },
        });
        assert.equal(status, 200);
        assert.equal(body.bio, "Hello");
        assert.equal(body.privacySettings.badges, false);
        assert.equal(body.privacySettings.simulator, true);
        const saved = await model("User").findById(person.id);
        assert.deepEqual(
            [saved.permissionLevel, saved.premiumTier, saved.accountStatus, saved.email],
            [0, 0, 0, person.email]
        );
        assert.equal(saved.premiumExpiryDate, null);
        assert.equal(saved.badges.length, 0);

        const avatar = await request("PUT", `account/user/${person.id}`, {
            as: person.token,
            body: { avatar: "https://evil.example/track.png" },
        });
        assert.equal(avatar.status, 400);
    });

    test("public profiles and leaderboards never include other people's details", async () => {
        const player = await newPlayer();
        await request("POST", "admin/leaderboard", { as: admin });

        const profile = await request("GET", `account/publicprofile?user=${player.id}`);
        assert.equal(profile.status, 200);
        assert.equal(profile.body.username, "player-" + players);
        for (const secret of [player.email, "phoneNumber", "dateOfBirth", "firebaseUid"]) {
            assert.ok(!profile.text.includes(secret), secret);
        }
        const byEmail = `account/publicprofile?email=${player.email}`;
        assert.equal((await request("GET", byEmail)).status, 404);
        assert.equal((await request("GET", byEmail, { as: bob.token })).status, 404);
        assert.equal((await request("GET", byEmail, { as: player.token })).body.isSelf, true);

        const board = "game/balancecalculation/balance/learderboard";
        assert.ok(!(await request("GET", board)).text.includes("@example.com"));
        const mine = await request("GET", board, { as: player.token });
        assert.deepEqual(mine.text.match(/[\w-]+@example\.com/g), [player.email]);

        await model("User").updateOne({ _id: player.id }, { "privacySettings.leaderboard": false });
        assert.ok(!(await request("GET", board)).text.includes(player.id));
    });
});

describe("trading", () => {
    test("buying and selling use the server's price, not the client's", async () => {
        const player = await newPlayer();
        const bought = await trade(player, { price: 0.01, transactionTime: "2001-01-01" });
        assert.equal(bought.status, 200, bought.text);
        assert.equal(bought.body.tradeTransaction.price, 100);
        assert.equal(bought.body.remainingBalance, 9000);
        assert.ok(new Date(bought.body.tradeTransaction.transactionTime).getFullYear() > 2020);

        const sold = await trade(player, { transactionType: 2, quantity: 4, price: 999999 });
        assert.equal(sold.status, 200, sold.text);
        assert.equal(sold.body.remainingBalance, 9400);

        const query = `email=${player.email}&simulatorID=${simulator._id}`;
        const holdings = await request(
            "GET",
            `game/holding?${query}&populatePriceAndValue=true&greaterThanZero=true`,
            { as: player.token }
        );
        const [holding] = holdings.body;
        assert.deepEqual(
            [holding.quantity, holding.averagePurchasePrice, holding.stockPrice, holding.totalValue],
            [6, 100, 100, 600]
        );
        const trades = await request("GET", `game/tradeTransaction?${query}`, {
            as: player.token,
        });
        assert.equal(trades.body.length, 2);
        const balances = await request(
            "GET",
            `game/balancecalculation/balance/simulatoremail/${simulator._id}/${player.email}`,
            { as: player.token }
        );
        assert.deepEqual(balances.body, { stockBalance: 600, cashBalance: 9400, missingPrices: {} });

        const enrollment = await enrollmentOf(player);
        assert.equal(enrollment.holdings.length, 1);
        assert.equal(enrollment.tradeHistory.length, 2);
    });

    test("the exchange cannot be chosen to change the price", async () => {
        const player = await newPlayer();
        const bought = await trade(player, { index: "LSE" });
        assert.equal(bought.body.tradeTransaction.index, "NASDAQ");

        // A holding with a made-up exchange, from before this was checked.
        const { _id } = await enrollmentOf(player);
        await model("Holding").create({
            simulatorEnrollment: _id,
            symbol: "T",
            index: "LSE",
            quantity: 1,
        });
        const sold = await trade(player, {
            symbol: "T",
            index: "LSE",
            transactionType: 2,
            quantity: 1,
        });
        assert.equal(sold.body.tradeTransaction.price, 20);
    });

    test("invalid orders are refused and change nothing", async () => {
        const player = await newPlayer();
        const bad = [
            { quantity: 0 },
            { quantity: -5 },
            { quantity: "1e999" },
            { quantity: null },
            { quantity: 1.5 },
            { quantity: [5] },
            { quantity: true },
            { quantity: 101 }, // Costs 10100.
            { transactionType: 3 },
            { transactionType: 2 }, // Nothing held.
            { symbol: "NOPE" },
            { symbol: { a: 1 } },
        ];
        for (const overrides of bad) {
            const { status } = await trade(player, overrides);
            assert.equal(status, 400, JSON.stringify(overrides));
        }
        const { balance, tradeHistory } = await enrollmentOf(player);
        assert.deepEqual([balance, tradeHistory.length], [10000, 0]);
    });

    test("simultaneous orders cannot overspend, oversell or lose updates", async () => {
        const player = await newPlayer();
        const { _id } = await enrollmentOf(player);
        const statuses = async (overrides) =>
            (await Promise.all(Array.from({ length: 8 }, () => trade(player, overrides))))
                .map(({ status }) => status)
                .filter((status) => status === 200).length;

        assert.equal(await statuses({ quantity: 30 }), 3); // 3000 each, 10000 available.
        const holdings = await model("Holding").find({ simulatorEnrollment: _id });
        assert.equal(holdings.length, 1);
        assert.deepEqual(
            [holdings[0].quantity, holdings[0].averagePurchasePrice],
            [90, 100]
        );
        assert.equal((await enrollmentOf(player)).balance, 1000);

        assert.equal(await statuses({ transactionType: 2, quantity: 40 }), 2);
        assert.equal((await model("Holding").findById(holdings[0]._id)).quantity, 10);
        const enrollment = await enrollmentOf(player);
        assert.equal(enrollment.balance, 9000);
        assert.equal(enrollment.tradeHistory.length, 5);
    });

    test("a trade that fails part-way is undone", async (t) => {
        const player = await newPlayer();
        await trade(player);
        t.mock.method(console, "error", () => {});
        const failing = t.mock.method(model("TradeTransaction"), "create", async () => {
            throw new Error("disk full");
        });
        // Checked after each one, because a buy and a sell would cancel out.
        try {
            for (const transactionType of [1, 2]) {
                const { status, text } = await trade(player, { quantity: 5, transactionType });
                assert.equal(status, 500);
                assert.ok(!text.includes("disk full"));

                const enrollment = await enrollmentOf(player);
                const filter = { simulatorEnrollment: enrollment._id };
                const holding = await model("Holding").findOne(filter);
                assert.deepEqual(
                    [enrollment.balance, holding.quantity, holding.averagePurchasePrice],
                    [9000, 10, 100]
                );
            }
        } finally {
            failing.mock.restore();
        }
    });

    test("joining twice at once creates one enrollment", async () => {
        const player = await newPlayer({ enrolled: false });
        const join = () =>
            request("POST", `game/simulator/${simulator._id}`, {
                as: player.token,
                body: { email: player.email },
            });
        const results = await Promise.all(Array.from({ length: 5 }, join));
        assert.equal(results.filter(({ status }) => status === 200).length, 1);
        const count = await model("SimulatorEnrollment").countDocuments({ user: player.id });
        assert.equal(count, 1);
        const own = await request("GET", `account/user?email=${player.email}&moreDetails=true`, {
            as: player.token,
        });
        assert.equal(own.body[0].simulatorEnrollments[0].simulator.title, "Season 1");
        assert.equal(own.body[0].simulatorEnrollments[0].balance, 10000);
    });
});

describe("watchlist, follows and lessons", () => {
    test("watchlist", async () => {
        const as = alice.token;
        const body = { email: alice.email, symbol: "aapl", index: "NASDAQ" };
        await request("POST", "account/watchlist", { as, body });
        assert.equal((await request("POST", "account/watchlist", { as, body })).status, 200);
        const url = `account/watchlist?email=${alice.email}`;
        const { body: entries } = await request("GET", url, { as });
        assert.deepEqual(
            entries.map(({ symbol, index }) => [symbol, index]),
            [["AAPL", "NASDAQ"]]
        );
        await request("DELETE", `account/watchlist/AAPL?email=${alice.email}`, { as });
        assert.deepEqual((await request("GET", url, { as })).body, []);
    });

    test("follow", async () => {
        const as = alice.token;
        const url = `account/follow?user=${bob.id}`;
        const body = { following: bob.id };
        assert.equal((await request("POST", "account/follow", { as, body })).status, 200);
        assert.equal((await request("POST", "account/follow", { as, body })).status, 200);
        assert.deepEqual((await request("GET", url, { as })).body, {
            followers: 1,
            following: 0,
            viewerFollows: true,
        });
        // Signed out: counts, but not who follows whom.
        const asViewer = await request("GET", `${url}&viewerEmail=${alice.email}`);
        assert.deepEqual([asViewer.body.followers, asViewer.body.viewerFollows], [1, false]);

        const self = await request("POST", "account/follow", { as, body: { following: alice.id } });
        assert.equal(self.status, 400);
        await request("DELETE", `account/follow?following=${bob.id}`, { as });
        assert.equal((await request("GET", url, { as })).body.followers, 0);
    });

    test("lesson progress", async () => {
        const as = alice.token;
        const url = `educational/lessonprogress?email=${alice.email}&lesson=${lesson._id}`;
        const put = (percentComplete) =>
            request("PUT", "educational/lessonprogress", {
                as,
                body: { email: alice.email, lesson: lesson._id, percentComplete },
            });
        assert.equal((await put(100)).status, 200);
        assert.ok((await request("GET", url, { as })).body[0].completedAt);
        assert.equal((await put(0)).status, 200);
        const { body } = await request("GET", url, { as });
        assert.deepEqual([body.length, body[0].percentComplete], [1, 0]);
    });

    test("lesson links must be web links, and drafts stay private", async () => {
        const base = { title: "Draft", description: "d", content: "c", author: "a" };
        const create = (extra) =>
            request("POST", "educational/lesson", { as: admin, body: { ...base, ...extra } });
        assert.equal((await create({ externalLink: "javascript:alert(1)" })).status, 400);
        const draft = await create({ externalLink: "https://example.com", published: false });
        assert.equal(draft.status, 200, draft.text);

        const url = `educational/lesson?_id=${draft.body._id}&moreDetails=true`;
        assert.deepEqual((await request("GET", url)).body, []);
        assert.equal((await request("GET", url, { as: admin })).body.length, 1);
    });
});

describe("requests and responses", () => {
    test("query operators are rejected", async () => {
        const as = bob.token;
        const attempts = [
            ["GET", "account/user?email[$ne]=x&moreDetails=true"],
            ["GET", "educational/lesson?title[$regex]=.*"],
            ["GET", "account/publicprofile?user[$ne]=x"],
            ["GET", "account/publicprofile?email=a&email=b"],
            ["POST", "account/watchlist", { email: { $ne: null }, symbol: "AAPL" }],
            ["POST", "account/watchlist", { user: { $ne: null }, symbol: "AAPL" }],
            ["POST", "account/watchlist", { user: ["x"], symbol: "AAPL" }],
            ["POST", "account/follow", { following: { $gt: "" } }],
            ["PUT", "educational/lessonprogress", { lesson: { $ne: null } }],
            ["PUT", `account/user/${bob.id}`, { bio: { $gt: "" } }],
        ];
        for (const [method, url, body] of attempts) {
            const { status } = await request(method, url, { as, body });
            assert.equal(status, 400, `${method} ${url} ${JSON.stringify(body)}`);
        }
    });

    test("holdings with hostile exchange names cannot change the server", async () => {
        const player = await newPlayer();
        const { _id } = await enrollmentOf(player);
        await model("Holding").create({
            simulatorEnrollment: _id,
            symbol: "polluted",
            index: "__proto__",
            quantity: 1,
        });
        const { status } = await request(
            "GET",
            `game/balancecalculation/balance/simulatoremail/${simulator._id}/${player.email}`,
            { as: player.token }
        );
        assert.equal(status, 200);
        assert.equal({}.polluted, undefined);
        await model("Holding").deleteMany({ symbol: "polluted" });
    });

    test("signed-out visitors can read everything the public pages use", async () => {
        const urls = [
            "game/marketmovers",
            "game/simulator",
            "game/balancecalculation/balance/learderboard",
            `game/balancecalculation/balance/learderboard/${simulator._id}`,
            `account/publicprofile?user=${alice.id}`,
            `account/follow?user=${alice.id}`,
            "account/badge",
            "account/user/new@example.com/new",
            "educational/lesson",
            `educational/lesson?_id=${lesson._id}&moreDetails=true`,
            "educational/lesson/categories",
            "stock/stocks",
            "stock/exist/AAPL",
            "stock/price?symbol=AAPL",
            "stock/quote?symbol=AAPL",
            "stock/time_series?symbol=AAPL&interval=1day&outputsize=30",
        ];
        await request("POST", "admin/marketmover", { as: admin });
        for (const url of urls) {
            const { status, text } = await request("GET", url);
            assert.equal(status, 200, `${url}: ${text}`);
        }
        const [listed] = (await request("GET", "game/simulator")).body;
        assert.equal(listed.simulatorEnrollments, undefined);
        assert.equal((await request("GET", "stock/price?symbol=NOPE")).body.price, -1);
    });

    test("failures never reveal the API key or internal errors", async (t) => {
        const logged = [];
        t.mock.method(console, "error", (...args) => logged.push(args.map(String).join(" ")));
        market.down = true;
        try {
            const player = await newPlayer();
            const responses = [
                await request("POST", "admin/marketmover", { as: admin }),
                await request("GET", "stock/quote?symbol=MSFT"),
                await request("GET", "stock/time_series?symbol=MSFT&interval=1week"),
                await trade(player, { symbol: "MSFT" }),
            ];
            for (const { status, text } of responses) {
                assert.equal(status, 502, text);
                assert.ok(!text.includes(API_KEY));
            }
            assert.equal((await enrollmentOf(player)).balance, 10000);
            assert.ok(logged.length > 0);
            assert.ok(!logged.join().includes(API_KEY));
            // The previous market movers survive a failed refresh.
            assert.equal((await request("GET", "game/marketmovers")).status, 200);
        } finally {
            market.down = false;
        }
        const malformed = await request("GET", "educational/lesson?_id=nope");
        assert.deepEqual([malformed.status, malformed.body], [400, { msg: "_id is not valid." }]);
        assert.equal((await request("GET", "nowhere")).status, 404);
    });

    test("security headers, CORS and body limits are in place", async () => {
        const allowed = await request("GET", "account/badge", {
            headers: { origin: "https://app.example" },
        });
        assert.equal(allowed.headers.get("access-control-allow-origin"), "https://app.example");
        assert.equal(allowed.headers.get("x-content-type-options"), "nosniff");
        assert.equal(allowed.headers.get("x-powered-by"), null);
        const other = await request("GET", "account/badge", {
            headers: { origin: "https://evil.example" },
        });
        assert.equal(other.headers.get("access-control-allow-origin"), null);

        const huge = await request("POST", "account/watchlist", {
            as: alice.token,
            body: { symbol: "A".repeat(300000) },
        });
        assert.equal(huge.status, 413);
    });
});

describe("rate limits", () => {
    test("checking for registered emails in bulk is cut off", async () => {
        const check = () => request("GET", "account/user/guess@example.com/guess");
        const results = await Promise.all(Array.from({ length: 40 }, check));
        assert.ok(results.some(({ status }) => status === 429));
    });
});

describe("jobs", () => {
    test("leaderboards are ranked by server prices, and badges are awarded", async () => {
        const player = await newPlayer();
        await trade(player, { quantity: 50 });
        const update = await request("POST", "admin/leaderboard", {
            as: CRON_SECRET,
            body: { stockDictionary: { NASDAQ: { AAPL: 1e9 } } },
        });
        assert.equal(update.status, 200, update.text);
        const enrollment = await enrollmentOf(player);
        assert.equal(enrollment.lastCalculatedTotal, 10000);
        assert.equal(enrollment.balance, 5000);
        assert.ok(enrollment.lastCalculatedRanking > 0);

        for (let run = 0; run < 2; run++) {
            const badges = await request("POST", "game/achievement", { as: CRON_SECRET });
            assert.equal(badges.body.attemptedList[0].awarded, 4, badges.text);
        }
        assert.equal(await model("Badge").countDocuments(), 4);
        assert.equal(await model("UserBadge").countDocuments(), 4);
    });
});

describe("seeding", () => {
    const populate = (uri) =>
        new Promise((resolve) => {
            execFile(
                process.execPath,
                [path.join(__dirname, "../src/populateModels.js")],
                { env: { ...process.env, REACT_APP_DB: uri } },
                (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })
            );
        });

    test("populate refuses anything but a local database", async () => {
        for (const uri of [
            "mongodb+srv://user:pass@cluster.invalid/finberry",
            "mongodb://localhost.invalid/finberry",
            "mongodb://localhost,db.invalid/finberry",
            "mongodb://localhost:27017@db.invalid/finberry",
        ]) {
            const { code, stderr } = await populate(uri);
            assert.equal(code, 1, uri);
            assert.match(stderr, /Refusing/, uri);
        }
        const local = await populate(`${api.mongoUri}seed`);
        assert.equal(local.code, 0, local.stderr);
        assert.match(local.stdout, /adminUser added/);
    });
});
