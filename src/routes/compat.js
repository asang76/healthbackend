const { profileKeys, checkInAnswerKeys } = require("./schemas")

/**
 * The app keeps its profile and check-in answers as one flat blob in MMKV, so that is the
 * shape it posts. These lifters fold the known keys into the nested object the routes
 * expect, which lets the app send its local store as-is while every existing nested
 * request keeps working byte-for-byte.
 *
 * The allowlists come from the zod shapes themselves (see routes/schemas.js), so adding a
 * profile or answer field never means editing this file.
 */
const lift = (keys, into) => (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  // Already nested: leave it alone. Any stray flat key then falls to .strict(), which
  // rejects it loudly rather than silently dropping it.
  if (into in body) return body

  const nested = {}
  const rest = {}
  for (const [key, value] of Object.entries(body)) {
    if (keys.has(key)) nested[key] = value
    else rest[key] = value
  }
  return Object.keys(nested).length ? { ...rest, [into]: nested } : body
}

/** `{character, ageRange, heightCm}` -> `{character, profile: {ageRange, heightCm}}` */
const liftProfile = lift(new Set(profileKeys), "profile")

/** `{date, energy, pain, completed}` -> `{date, completed, answers: {energy, pain}}` */
const liftCheckIn = lift(new Set(checkInAnswerKeys), "answers")

module.exports = { liftProfile, liftCheckIn }
