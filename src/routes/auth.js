const express = require("express")
const bcrypt = require("bcryptjs")
const jwt = require("jsonwebtoken")
const crypto = require("crypto")
const { z } = require("zod")
const config = require("../config")
const User = require("../models/User")
const auth = require("../middleware/auth")
const { liftProfile } = require("./compat")
const { profileSchema } = require("./schemas")
const { wrap, validate, HttpError } = require("../utils/http")

const router = express.Router()

const sign = (user) => jwt.sign({ sub: user.id }, config.jwtSecret, { expiresIn: config.jwtExpiresIn })

const email = z.string().trim().toLowerCase().email()
const password = z.string().min(8, "At least 8 characters").max(128)

// The app collects the profile during onboarding, *before* the account exists, so signup
// accepts it and saves everything in one request. The flat blob the app keeps in MMKV works
// too (see routes/compat.js); .strict() makes a typo'd key a 400 instead of silent data loss.
router.post(
  "/signup",
  validate(
    z.preprocess(
      liftProfile,
      z
        .object({
          name: z.string().trim().min(1).max(80),
          email,
          password,
          character: z.enum(["woman", "man"]).optional(),
          profile: profileSchema.optional(),
        })
        .strict(),
    ),
  ),
  wrap(async (req, res) => {
    const { name, email, password, character, profile } = req.body
    if (await User.exists({ email })) throw new HttpError(409, "Email already registered")
    const user = await User.create({
      name,
      email,
      character,
      profile: profile || {},
      passwordHash: await bcrypt.hash(password, 10),
    })
    res.status(201).json({ token: sign(user), user: user.toPublic() })
  }),
)

router.post(
  "/login",
  validate(z.object({ email, password: z.string().min(1) })),
  wrap(async (req, res) => {
    const user = await User.findOne({ email: req.body.email }).select("+passwordHash")
    const ok = user && (await bcrypt.compare(req.body.password, user.passwordHash))
    if (!ok) throw new HttpError(401, "Wrong email or password")
    res.json({ token: sign(user), user: user.toPublic() })
  }),
)

router.get("/me", auth, (req, res) => res.json({ user: req.user.toPublic() }))

router.post(
  "/change-password",
  auth,
  validate(z.object({ currentPassword: z.string().min(1), newPassword: password })),
  wrap(async (req, res) => {
    const user = await User.findById(req.user.id).select("+passwordHash")
    if (!(await bcrypt.compare(req.body.currentPassword, user.passwordHash))) {
      throw new HttpError(401, "Current password is wrong")
    }
    user.passwordHash = await bcrypt.hash(req.body.newPassword, 10)
    await user.save()
    res.json({ ok: true })
  }),
)

// Forgot password: no email service is wired up yet. In dev the reset token is
// returned/logged so you can test the flow; plug an email provider in here for production.
router.post(
  "/forgot-password",
  validate(z.object({ email })),
  wrap(async (req, res) => {
    const user = await User.findOne({ email: req.body.email })
    const body = { ok: true } // same answer whether or not the account exists
    if (user) {
      const token = crypto.randomBytes(24).toString("hex")
      user.resetTokenHash = crypto.createHash("sha256").update(token).digest("hex")
      user.resetTokenExpires = new Date(Date.now() + 30 * 60 * 1000)
      await user.save()
      // TODO: email `token` to the user.
      if (!config.isProd) {
        console.log(`[dev] password reset token for ${user.email}: ${token}`)
        body.devResetToken = token
      }
    }
    res.json(body)
  }),
)

router.post(
  "/reset-password",
  validate(z.object({ token: z.string().min(10), newPassword: password })),
  wrap(async (req, res) => {
    const hash = crypto.createHash("sha256").update(req.body.token).digest("hex")
    const user = await User.findOne({
      resetTokenHash: hash,
      resetTokenExpires: { $gt: new Date() },
    }).select("+passwordHash +resetTokenHash +resetTokenExpires")
    if (!user) throw new HttpError(400, "Reset link is invalid or expired")
    user.passwordHash = await bcrypt.hash(req.body.newPassword, 10)
    user.resetTokenHash = undefined
    user.resetTokenExpires = undefined
    await user.save()
    res.json({ ok: true })
  }),
)

router.delete(
  "/me",
  auth,
  wrap(async (req, res) => {
    await require("../models/DailyEntry").deleteMany({ user: req.user.id })
    await req.user.deleteOne()
    res.json({ ok: true })
  }),
)

module.exports = router
