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

/**
 * JSON with object keys sorted recursively, so the same data always serialises to the same
 * string. Used for the plan's input hash: without it, a change in key order alone would
 * look like new input and pay for a regeneration.
 */
function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null"
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (value instanceof Map) return canonicalJson(Object.fromEntries(value))
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`
}

module.exports = { HttpError, wrap, validate, todayStr, dateStr, addDays, canonicalJson }
