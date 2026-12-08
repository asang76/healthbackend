const config = require("../config")

exports.notFound = (req, res) => res.status(404).json({ error: `Not found: ${req.method} ${req.path}` })

// eslint-disable-next-line no-unused-vars
exports.errorHandler = (err, _req, res, _next) => {
  if (err.code === 11000) return res.status(409).json({ error: "Already exists" })
  if (err.name === "ValidationError") return res.status(400).json({ error: err.message })
  const status = err.status || 500
  if (status === 500) console.error(err)
  res.status(status).json({
    error: status === 500 && config.isProd ? "Server error" : err.message,
    ...(err.details ? { details: err.details } : {}),
  })
}
 