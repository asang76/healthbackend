const { z } = require("zod")

class HttpError extends Error {
  constructor(status, message, details) {
    super(message)
    this.status = status
    this.details = details
  }
}

/** Wrap async route handlers so errors reach the error middleware. */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)

/** Validate req[source] against a zod schema and replace it with the parsed value. */
const validate = (schema, source = "body") => (req, _res, next) => {
  const result = schema.safeParse(req[source])
  if (!result.success) {
    return next(new HttpError(400, "Validation failed", result.error.flatten().fieldErrors))
  }
  Object.defineProperty(req, source, { value: result.data, writable: true, configurable: true })
  next()
}

const pad = (n) => String(n).padStart(2, "0")
const todayStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** "yyyy-MM-dd" validator. */
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected yyyy-MM-dd")

/** Shift a "yyyy-MM-dd" string by n days (pure calendar maths, no timezone issues). */
function addDays(date, n) {
  const [y, m, d] = date.split("-").map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + n))
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}

module.exports = { HttpError, wrap, validate, todayStr, dateStr, addDays }
