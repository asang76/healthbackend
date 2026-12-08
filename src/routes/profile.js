const express = require("express")
const { z } = require("zod")
const auth = require("../middleware/auth")
const { profileSchema } = require("./schemas")
const { wrap, validate } = require("../utils/http")

const router = express.Router()
router.use(auth)

router.get("/", (req, res) => res.json(req.user.toPublic()))

// Merge-update, like `updateProfile` in the app: only the keys sent are changed.
router.patch(
  "/",
  validate(
    z.object({
      name: z.string().trim().min(1).max(80).optional(),
      character: z.enum(["woman", "man"]).optional(),
      profile: profileSchema.optional(),
    }),
  ),
  wrap(async (req, res) => {
    const { name, character, profile } = req.body
    if (name !== undefined) req.user.name = name
    if (character !== undefined) req.user.character = character
    for (const [key, value] of Object.entries(profile || {})) {
      req.user.set(`profile.${key}`, value)
    }
    await req.user.save()
    res.json(req.user.toPublic())
  }),
)

module.exports = router
