require("dotenv").config()

const config = {
  port: Number(process.env.PORT) || 4000,
  mongoUri: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/healthtrack",
  jwtSecret: process.env.JWT_SECRET || "dev-secret-change-me",
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "30d",
  corsOrigin: process.env.CORS_ORIGIN || "*",
  isProd: process.env.NODE_ENV === "production",
}

if (config.isProd && config.jwtSecret === "dev-secret-change-me") {
  throw new Error("Set JWT_SECRET in production")
}

module.exports = config
