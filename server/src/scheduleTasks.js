const { Cron } = require("croner");
const { updateAllLeaderboards } = require("./services/leaderboard");
const { awardForAllSimulators } = require("./services/achievements");
const { updateMarketMovers } = require("./services/marketMovers");

// These only run while the process stays up. On Vercel, have a scheduler call
// the /admin and /game/achievement job endpoints with CRON_SECRET instead.

async function run(name, task) {
    try {
        await task();
        console.log(`${name} finished.`);
    } catch (e) {
        console.error(`${name} failed:`, e.message);
    }
}

// Hourly: re-rank the leaderboards, then hand out the badges that depend on them.
new Cron("0 * * * *", { protect: true }, async () => {
    await run("Leaderboard update", updateAllLeaderboards);
    await run("Badge update", awardForAllSimulators);
});

// Daily at 22:00, server time.
new Cron("0 22 * * *", { protect: true }, () => run("Market mover update", updateMarketMovers));
