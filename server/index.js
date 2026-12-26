const express         =   require("express");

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

// Routes
// Base URL the server uses to call itself. SERVER_URL wins; on Vercel it falls back
// to this project's own production domain, so it never calls another deployment.
const PORT = process.env.PORT || 5000;
const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL;
const serverUrl =
    process.env.SERVER_URL ||
    (process.env.REACT_APP_FINBERRY_DEVELOPMENT !== 'true' && vercelHost
        ? `https://${vercelHost}`
        : `http://localhost:${PORT}`);
process.env.local_route = serverUrl.replace(/\/*$/, '/');

if (process.env.REACT_APP_DEVELOPMENT == "true") {
  console.log("Developement mode is Enabled.");
}

const { connectDB, requireDB } = require("./src/db");
connectDB().catch((e) => console.error("Database connection failed:", e.name, e.message));
          
const Accounts        =   require("./src/routes/Account"),
      Educational     =   require("./src/routes/Educational"),
      Game            =   require("./src/routes/Game"),
      Admin           =   require("./src/routes/Admin"),
      Stock           =   require("./src/routes/Stock"),
      cors            =   require("cors");

// import dailyRefresh from "./stock"
const app = express();
app.use(cors());

//Body parser middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));


// Perform and activate schedule tasks.
const scheduleTasks =  require("./src/scheduleTasks");

//Routes
app.use(["/account", "/educational", "/game", "/admin"], requireDB);
app.use("/account", Accounts);
app.use("/educational", Educational);
app.use("/game", Game);
app.use("/admin", Admin);
app.use("/stock", Stock);

// Launching Server
app.listen(PORT, () => console.log(`server started on ${PORT}`));

module.exports = app;