const express = require("express")
const { z } = require("zod")

const DailyEntry = require("../models/DailyEntry")
const auth = require("../middleware/auth")
const decision = require("../services/decision")
const journey = require("../services/journey")
const { wrap, validate, todayStr, dateStr } = require("../utils/http")

const router = express.Router()
router.use(auth)

/**
 * Everything the app can know about where this person is heading, worked out from the
 * profile and today's check-in. Pure arithmetic — no AI, nothing to rate limit, and it
 * cannot fail because a model was slow.
 *
 * `recovery` and `recommendation` come back as i18n keys in the app's own `Reason` shape,
 * so HomeScreen renders them through its existing reasonText() unchanged. The app keeps
 * its local copy of these rules as the offline fallback; when this endpoint answers, its
 * values win.
 */
router.get(
  "/",
  validate(z.object({ date: dateStr.optional() }).strict(), "query"),
  wrap(async (req, res) => {
    const date = req.query.date || todayStr()

    const entry = await DailyEntry.findOne({ user: req.user.id, date })
    const answers = (entry && entry.checkIn && entry.checkIn.answers) || {}
    const sleepHours = decision.sleepForRecovery(entry, answers)

    const recovery = decision.computeRecovery(answers, sleepHours)
    const recommendation = decision.recommendToday(answers, recovery)

    res.json({
      ...journey.compute(req.user.profile, date),
      decisionVersion: decision.DECISION_VERSION,
      recovery: recovery || null,
      recommendation,
      checkIn: {
        completed: !!(entry && entry.checkIn && entry.checkIn.completed),
        // The recommendation is only as good as what it was given.
        answered: Object.keys(answers).length,
      },
    })
  }),
)

module.exports = router
