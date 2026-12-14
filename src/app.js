const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const connectDB = require("./config/db");
const routes = require("./routes");
const { notFound, errorHandler } = require("./middleware/error");

const app = express();

// CLIENT_ORIGIN = comma separated list. A trailing "/" is removed (browsers send the origin without it).
const origins = (process.env.CLIENT_ORIGIN || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
if (!origins.length && process.env.NODE_ENV === "production") {
    console.warn("CLIENT_ORIGIN is not set: the API accepts requests from every website. Set it to your Firebase Hosting URL.");
}

app.set("trust proxy", 1);
app.use(helmet());
app.use(cors({ origin: origins.length ? origins : true }));
app.use(express.json({ limit: "5mb" }));
app.use(rateLimit({ windowMs: 60 * 1000, max: 300 }));

// /api/health         -> the server is up
// /api/health?deep=1  -> also checks the MongoDB connection (use it to test Atlas Network Access)
app.get("/api/health", async (req, res) => {
    if (req.query.deep !== "1") return res.json({ success: true, message: "OK", corsOrigins: origins.length });
    try {
        await connectDB();
        res.json({ success: true, message: "OK", db: "connected", corsOrigins: origins.length });
    } catch (err) {
        res.status(503).json({ success: false, message: "Database not reachable. Check MONGODB_URI and Atlas Network Access." });
    }
});

// Connect to MongoDB (cached, so serverless cold starts reuse the connection)
app.use(async (req, res, next) => {
    try {
        await connectDB();
        next();
    } catch (err) {
        next(err);
    }
});

app.use("/api", routes);
app.use(notFound);
app.use(errorHandler);

module.exports = app;
