const express = require("express")
const cors = require("cors")
const helmet = require("helmet")
const morgan = require("morgan")
const rateLimit = require("express-rate-limit")
const config = require("./config")
const { notFound, errorHandler } = require("./middleware/error")

const app = express()
// Hosts like Render sit behind a proxy: use the client IP it forwards (for rate limiting).
if (config.isProd) app.set("trust proxy", 1)
app.use(helmet())
app.use(cors({ origin: config.corsOrigin === "*" ? true : config.corsOrigin.split(",") }))
app.use(express.json({ limit: "100kb" }))
if (process.env.NODE_ENV !== "test") app.use(morgan("dev"))

app.get("/health", (_req, res) => res.json({ ok: true }))

app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 100 }), require("./routes/auth"))
app.use("/api/profile", require("./routes/profile"))
app.use("/api/days", require("./routes/days"))
app.use("/api/workouts", require("./routes/workouts"))
app.use("/api/journey", require("./routes/journey"))
app.use("/api/plan", require("./routes/plan"))

app.use(notFound)
app.use(errorHandler)

module.exports = app
