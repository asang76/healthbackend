const mongoose = require("mongoose")
const config = require("./config")
const app = require("./app")

mongoose
  .connect(config.mongoUri)
  .then(() => {
    app.listen(config.port, "0.0.0.0", () => console.log(`API on http://localhost:${config.port}`))
  })
  .catch((err) => {
    console.error("MongoDB connection failed:", err.message)
    process.exit(1)
  })
