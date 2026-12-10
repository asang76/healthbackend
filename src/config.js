require("dotenv").config()

const config = {
  port: Number(process.env.PORT) || 4000,
  mongoUri: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/healthtrack",
  jwtSecret: process.env.JWT_SECRET || "dev-secret-change-me",
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "30d",
  corsOrigin: process.env.CORS_ORIGIN || "*",
  // Render sets RENDER=true; treat it as production even if NODE_ENV is missing.
  isProd: process.env.NODE_ENV === "production" || !!process.env.RENDER,

  // --- AI session generation -------------------------------------------------------
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  /** Canned responses for the test suite: "", "1", "refusal", "error", "garbage", "overlong". */
  aiFake: process.env.AI_FAKE || "",
  aiModel: process.env.AI_MODEL || "gpt-4o-mini",
  aiMaxTokens: Number(process.env.AI_MAX_TOKENS) || 4000,
  aiTimeoutMs: Number(process.env.AI_TIMEOUT_MS) || 60000,

  // --- plan lifecycle --------------------------------------------------------------
  /** A `pending` plan older than this was orphaned (the instance slept) and is reclaimable. */
  planStaleMs: Number(process.env.PLAN_STALE_MS) || 120000,
  /** Hard cap on how long `?wait=1` will block a request. */
  planWaitMs: Number(process.env.PLAN_WAIT_MS) || 25000,
  planRatePerHour: Number(process.env.PLAN_RATE_PER_HOUR) || 6,
  planRatePerDay: Number(process.env.PLAN_RATE_PER_DAY) || 20,
}

// A test stub must be impossible to ship.
if (config.isProd) config.aiFake = ""

/**
 * On by default once there is something to call with. Unlike JWT_SECRET this never throws:
 * the deterministic plan is the product's floor, so a missing key degrades the feature
 * instead of taking the API down.
 */
config.aiEnabled = process.env.AI_ENABLED
  ? process.env.AI_ENABLED !== "false"
  : !!(config.openaiApiKey || config.aiFake)

if (config.isProd && config.jwtSecret === "dev-secret-change-me") {
  throw new Error("Set JWT_SECRET in production")
}

if (config.aiEnabled && !config.openaiApiKey && !config.aiFake) {
  console.warn(
    "AI_ENABLED is on but OPENAI_API_KEY is not set: every plan will be the deterministic one.",
  )
  config.aiEnabled = false
}

module.exports = config
