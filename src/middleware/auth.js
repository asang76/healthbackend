const jwt = require("jsonwebtoken")
const config = require("../config")
const User = require("../models/User")
const { HttpError } = require("../utils/http")

module.exports = async function auth(req, _res, next) {
  try {
    const header = req.headers.authorization || ""
    const token = header.startsWith("Bearer ") ? header.slice(7) : null
    if (!token) throw new HttpError(401, "Missing token")
    let payload
    try {
      payload = jwt.verify(token, config.jwtSecret)
    } catch {
      throw new HttpError(401, "Invalid or expired token")
    }
    const user = await User.findById(payload.sub)
    if (!user) throw new HttpError(401, "User no longer exists")
    req.user = user
    next()
  } catch (err) {
    next(err)
  }
}
