const express = require("express")
const { rateLimit, ipKeyGenerator } = require("express-rate-limit")
const { z } = require("zod")

const config = require("../config")
const auth = require("../middleware/auth")
const planService = require("../services/planService")
const { wrap, validate, todayStr, dateStr } = require("../utils/http")

const router = express.Router()
router.use(auth)

/**
 * Rate limits are keyed per user, not per IP: everyone behind one mobile carrier NAT would
 * otherwise share a bucket. Mounted after `auth` so `req.user` exists; `ipKeyGenerator`
 * handles the unauthenticated fallback so express-rate-limit's IPv6 validator stays quiet.
 */
const byUser = (req) => (req.user ? `u:${req.user.id}` : ipKeyGenerator(req.ip))

const pollLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 120,
  keyGenerator: byUser,
  standardHeaders: "draft-8",
  message: { error: "Too many plan requests. Try again shortly." },
})

const generateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: config.planRatePerHour,
  keyGenerator: byUser,
  standardHeaders: "draft-8",
  message: { error: "You've regenerated your plan a lot in the last hour. Try again later." },
})

const dailyLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  limit: config.planRatePerDay,
  keyGenerator: byUser,
  standardHeaders: "draft-8",
  message: { error: "Daily plan regeneration limit reached." },
})

/**
 * One flat envelope, so the app reads `session` and `status` off the top level. 202 while
 * the model is still writing — the body already carries a usable session either way.
 */
const respond = (res, result) => {
  const code = result.status === "pending" ? 202 : 200
  const { plan, ...envelope } = result
  res.status(code).json({ ...(plan || {}), ...envelope })
}

// ---- today's plan -----------------------------------------------------------
router.get(
  "/today",
  pollLimiter,
  validate(
    z.object({
      date: dateStr.optional(),
      // The Start button can afford to wait; everything else polls.
      wait: z.enum(["0", "1"]).optional(),
    }).strict(),
    "query",
  ),
  wrap(async (req, res) => {
    const result = await planService.getOrCreatePlan({
      user: req.user,
      date: req.query.date || todayStr(),
      wait: req.query.wait === "1",
    })
    respond(res, result)
  }),
)

router.post(
  "/today/regenerate",
  generateLimiter,
  dailyLimiter,
  validate(z.object({ date: dateStr.optional() }).strict()),
  wrap(async (req, res) => {
    const result = await planService.getOrCreatePlan({
      user: req.user,
      date: req.body.date || todayStr(),
      force: true,
    })
    respond(res, result)
  }),
)

module.exports = router
