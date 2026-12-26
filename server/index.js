const express         =   require("express"),
      helmet          =   require("helmet"),
      mongoose        =   require("mongoose");

// Loading all the mongoose schematics routes.
require("./src/models/User");
require("./src/models/Badge");
require("./src/models/UserBadge");
require("./src/models/Article");
require("./src/models/Lesson");
require("./src/models/LessonProgress");
require("./src/models/WatchlistEntry");
require("./src/models/Follow");
require("./src/models/Simulator");
require("./src/models/SimulatorEnrollment");
require("./src/models/Holding");
require("./src/models/TradeTransaction");
require("./src/models/PaymentHistory");
require("./src/models/MarketMovers");

// Setup environmental variable
require('dotenv').config();

const PORT = process.env.PORT || 5000;

const DB = process.env.REACT_APP_DB || "mongodb://localhost/finberry";
mongoose.connect(DB).then(
  () => console.log("Database Connected"),
  (err) => console.error("Database connection failed:", err.message)
);

const Accounts        =   require("./src/routes/Account"),
      Educational     =   require("./src/routes/Educational"),
      Game            =   require("./src/routes/Game"),
      Admin           =   require("./src/routes/Admin"),
      Stock           =   require("./src/routes/Stock"),
      { corsPolicy, limiter, rejectOperators } = require("./src/middleware/security"),
      { notFound, errorHandler } = require("./src/middleware/errors");

const app = express();

// Vercel's proxy sets the client address. Elsewhere the header could be forged to
// dodge rate limits, so it is ignored.
if (process.env.VERCEL) app.set("trust proxy", 1);

app.use(helmet());
app.use(corsPolicy());
app.use(limiter(600, 1));

//Body parser middleware
app.use(express.json({ limit: "200kb" }));
app.use(rejectOperators);

//Routes
app.use("/account", Accounts);
app.use("/educational", Educational);
app.use("/game", Game);
app.use("/admin", Admin);
app.use("/stock", limiter(180, 1), Stock);

app.use(notFound);
app.use(errorHandler);

// The tests start the app themselves.
if (process.env.NODE_ENV !== "test") {
  // Perform and activate schedule tasks.
  require("./src/scheduleTasks");

  // Launching Server
  app.listen(PORT, () => console.log(`server started on ${PORT}`));
}

module.exports = app;
