# Ayu backend — API reference

Everything the app needs, in the order you'd integrate it. Shapes here were read off the
route files, not written from memory.

- **Local** `http://localhost:4000/api/` (the port comes from `PORT` in `.env`)
- **Live** `https://healthbackend-o025.onrender.com/api/`
- **Health probe** `GET /health` → `{"ok":true}` — no `/api`, no token

> **Android emulator** can't reach `localhost`. Use `http://10.0.2.2:4000/api/`, or a real
> phone on `http://<your-LAN-ip>:4000/api/`, or `adb reverse tcp:4000 tcp:4000` and then
> `http://localhost:4000/api/`.

---

## 1. Conventions — read this first

### Auth

Every endpoint except `/health`, `/auth/signup`, `/auth/login`, `/auth/forgot-password`
and `/auth/reset-password` needs:

```
Authorization: Bearer <token>
```

The token comes back from signup and login. It's a JWT valid for **30 days**
(`JWT_EXPIRES_IN`), it is **not** refreshable yet, and there's no refresh endpoint — when it
expires the user logs in again. Store it in SecureStore/MMKV and attach it in one place
(an apisauce request transform), never per-call.

On expiry or a bad token you get `401`. Treat **any** `401` as "log out and show Sign In".

### The date parameter

The **phone** decides what "today" is, because the server runs in UTC and your user doesn't.
Send the device-local day as `yyyy-MM-dd`:

- `GET`/`DELETE` → query string: `?date=2026-12-10`
- `POST`/`PATCH`/`PUT` → a `date` field in the JSON body

Omit it and the server falls back to *its* day, which is wrong for anyone east or west of
UTC after their evening. Always send it:

```ts
import { format } from "date-fns"
const date = format(new Date(), "yyyy-MM-dd")
```

### Errors

One shape, always:

```json
{ "error": "At least 8 characters" }
```

Validation failures are `400 "Validation failed"` plus a `details` **object**, keyed by the
offending field with an array of messages:

```json
{ "error": "Validation failed",
  "details": { "email": ["Invalid email"], "password": ["At least 8 characters"] } }
```

> `details` is keyed by **top-level** field only. A bad value deep inside `profile` or
> `answers` reports as `{"profile": ["Invalid input"]}` without naming the inner field, so
> you can't map it to a specific input. Log the request body in dev when you hit one — the
> enum lists in §2 are almost always the culprit.

| Code | Means | What the app should do |
|---|---|---|
| `400` | bad body — read `details` | show the field error |
| `401` | missing/expired token, or wrong password on login | log out |
| `404` | no such route | bug in the client |
| `409` | email already registered | "that email is taken" |
| `429` | rate limited — read `error` for the message | back off, show the text |
| `500` | server bug | generic retry |

### Bodies are strict

Unknown or misspelled keys **400 with `details`** rather than being silently dropped. That's
deliberate: an earlier version returned `200` and saved nothing, which is far worse. If you
get a surprise `400`, you sent a key the schema doesn't know.

---

## 2. The vocabulary

Every enum the API accepts. These mirror the app's own unions in `utils/profile.ts` and
`utils/checkIn.ts` — if they drift, requests start failing validation.

```ts
type AgeRange   = "18-24" | "25-34" | "35-44" | "45-54" | "55-64" | "65+"
type GoalId     = "lose" | "maintain" | "strength" | "feelBetter" | "notSure"
type Pace       = "gentle" | "steady"
type SleepGoal  = "6-7" | "7-8" | "8-9"
type HealthNote = "sleep" | "energy" | "stress" | "joints" | "condition" | "none"
type FocusArea  = "sleep" | "move" | "water" | "eat" | "stress" | "weight"
type FocusId    = "strength" | "cardio" | "fatBurn" | "mobility" | "recovery" | "plan"
type ActivityId = "yoga" | "gym" | "running" | "walking" | "cycling"
                | "swimming" | "teamSports" | "dance" | "other"

type PainLocationId =
  | "head" | "neck" | "shoulders" | "chest" | "abdomen" | "back" | "hips"
  | "rightArm" | "leftArm" | "rightThigh" | "leftThigh"
  | "rightKnee" | "leftKnee" | "ankleFoot"

// New — the app doesn't collect these yet. All optional; add them to onboarding when ready.
type Sex       = "female" | "male" | "other" | "preferNotToSay"
type Diet      = "veg" | "nonveg" | "egg" | "jain"
type Condition = "diabetes" | "hypertension" | "pcos" | "thyroid"
                | "asthma" | "heartCondition" | "pregnancy" | "none"

type DataSource = "manual" | "healthConnect" | "mixed"
type Character  = "woman" | "man"   // the avatar, NOT sex
```

**`sex` vs `character`.** `character` is the avatar the user picked on the welcome screen.
`sex` is biological sex and is used for **exactly one thing**: the BMR equation. It never
varies the workout, and it is never sent to the AI. Without it, BMR falls back to a
sex-neutral midpoint that can be off by ±80 kcal/day, and `safety.assumptions` says so.

---

## 3. Auth

### `POST /auth/signup` → `201`

```json
{ "name": "Asang", "email": "a@example.com", "password": "atleast8chars",
  "character": "man",
  "profile": { "ageRange": "25-34", "heightCm": 175, "weightKg": 72, "goal": "lose" } }
```

→ `{ "token": "eyJ...", "user": { "id", "name", "email", "character", "profile", "createdAt" } }`

`password` must be 8–128 chars. `409` if the email exists.

**Send the onboarding answers as `profile` here.** Onboarding happens before the account
exists, so this is the one request that saves both. The flat blob your MMKV store already
holds works too — `{name, email, password, ageRange, heightCm, ...}` — the server lifts the
profile keys for you. Either shape, same result.

### `POST /auth/login` → `200`

```json
{ "email": "a@example.com", "password": "atleast8chars" }
```

→ same `{token, user}`. `401` on wrong email *or* password (deliberately the same message,
so the endpoint can't be used to enumerate accounts).

### The rest

| Endpoint | Body | Returns |
|---|---|---|
| `GET /auth/me` | — | `{user}` — use it to validate a stored token on launch |
| `POST /auth/change-password` | `{currentPassword, newPassword}` | `{ok:true}` |
| `POST /auth/forgot-password` | `{email}` | `{ok:true}` always (never reveals whether the account exists). **No email service is wired up** — in dev the response also carries `devResetToken` so you can test the flow |
| `POST /auth/reset-password` | `{token, newPassword}` | `{ok:true}` — token valid 30 min |
| `DELETE /auth/me` | — | `{ok:true}` — deletes the account and every daily entry |

`/auth/*` is rate limited to **100 requests per 15 min per IP**.

---

## 4. Profile

### `GET /profile` → the public user

```json
{ "id": "...", "name": "Asang", "email": "...", "character": "man",
  "profile": { "ageRange": "25-34", "heightCm": 175, "weightKg": 72, "goal": "lose" },
  "createdAt": "2026-12-01T..." }
```

### `PATCH /profile` — merge update

Only the keys you send change. Both shapes work:

```json
{ "name": "Asang", "character": "man",
  "profile": { "weightKg": 71.5, "targetKg": 66 } }
```

```json
{ "weightKg": 71.5, "targetKg": 66 }
```

Returns the full updated user. The whole profile is optional — send one field or twenty.

**Every profile field:**

```ts
type Profile = {
  ageRange?: AgeRange
  heightCm?: number          // 50–272
  weightKg?: number          // 20–500
  heightUnit?: "cm" | "ftin" // display preference only
  weightUnit?: "kg" | "lb"   // display preference only
  goal?: GoalId
  targetKg?: number          // 20–500
  pace?: Pace
  healthNotes?: HealthNote[]
  bedtime?: string           // "22:30" — HH:mm, 24h
  wakeTime?: string          // "06:30"
  sleepGoal?: SleepGoal
  rested?: "rested" | "okay" | "tired"
  activities?: ActivityId[]
  activityTime?: Partial<Record<ActivityId, { perWeek: number; minutes: number }>>
  timeVaries?: boolean
  focusAreas?: FocusArea[]
  healthAccess?: { steps: boolean; sleep: boolean; heartRate: boolean; weight: boolean }

  // new
  sex?: Sex
  diet?: Diet
  allergies?: string[]       // free text, max 20 items, 40 chars each
  conditions?: Condition[]   // max 8
}
```

> **`activityTime` must agree with `activities`.** The engine sums weekly minutes by walking
> the `activities` array and looking each id up in `activityTime`. An entry in `activityTime`
> whose id isn't in `activities` is **invisible** to the calorie maths — the activity factor
> comes out at 1.2 (sedentary) and TDEE is hundreds of kcal too low. Write both together.

---

## 5. Days

The day document, returned by most of these:

```ts
type DailyEntry = {
  date: string              // "2026-12-10"
  waterMl: number           // default 0
  meals: number             // default 0
  meditated: boolean        // default false

  steps?: number            // from Health Connect
  sleepHours?: number
  weightKg?: number
  restingHeartRate?: number
  activeKcal?: number
  healthSource?: DataSource
  healthMeasuredAt?: string
  weightMeasuredAt?: string

  checkIn: {
    answers: CheckInAnswers
    completed: boolean
    completedAt?: string
  }
}

type CheckInAnswers = {
  focus?: FocusId
  minutes?: 15 | 30 | 45 | 60      // EXACTLY these four — 20 is a 400
  sleepHours?: number              // 0–24
  rested?: 1 | 2 | 3 | 4
  mood?: 1 | 2 | 3 | 4
  energy?: 1 | 2 | 3 | 4
  soreness?: 0 | 1 | 2 | 3
  pain?: { hasPain: boolean; location?: PainLocationId; level?: number }  // level 1–10
}
```

| Endpoint | Body | Notes |
|---|---|---|
| `GET /days/today?date=` | — | the day + `goals: {waterMl: 2500, steps: 8000}`. Returns zeros for a day with no data, never 404 |
| `POST /days/water` | `{ml: 250, date}` | **increments**; clamped at 0, so `{ml:-250}` undoes a tap |
| `POST /days/meals` | `{count: 1, date}` | **increments**; `count` defaults to 1 |
| `POST /days/meditation` | `{done: true, date}` | sets |
| `PATCH /days/checkin` | see below | merges answers step by step |
| `POST /days/checkin/complete` | `{date}` | marks done, starts the plan |
| `PUT /days/health` | `{steps, sleepHours, weightKg, restingHeartRate, date}` | legacy — **prefer `/days/sync`** |
| `GET /days?from=&to=` | — | `{entries}`, both dates required, max 366 |
| `GET /days/week?date=` | — | see below |

### `PATCH /days/checkin`

One step at a time, or everything at once. Nested or flat:

```json
{ "date": "2026-12-10", "answers": { "energy": 3, "soreness": 1 } }
```

```json
{ "date": "2026-12-10", "energy": 3, "soreness": 1,
  "pain": { "hasPain": true, "location": "leftKnee", "level": 4 },
  "completed": true }
```

Pass `completed: true` on the last step and one request merges the answers, finishes the
check-in **and** starts the plan. The response is the day, plus:

```json
{ "plan": { "date": "2026-12-10", "status": "pending", "pollAfterMs": 1500 } }
```

`400 "No answers sent"` if you send neither answers nor `completed`.

### `GET /days/week?date=`

Last 7 days, ending on `date`. This is what replaces the fabricated `SAMPLE` array in
`GoalsScreen` and `InsightsScreen`:

```json
{ "from": "2026-12-04", "to": "2026-12-10",
  "days": ["2026-12-04", "..."],
  "goals": {
    "sleep":    ["met","notMet","met","met","notMet","met","today"],
    "steps":    ["..."], "water": ["..."], "meditate": ["..."] },
  "metCounts": { "sleep": 4, "steps": 3, "water": 5, "meditate": 2 },
  "averages":  { "steps": 7421, "sleepHours": 7.1, "waterMl": 2180,
                 "mood": 3.1, "energy": 2.9 },
  "daily": [ { "date": "2026-12-04", "steps": 8100, "sleepHours": 7.5,
               "waterMl": 2500, "meals": 3, "mood": 3, "energy": 3,
               "weightKg": 72 } ] }
```

Each goal state is `"met"`, `"notMet"`, or `"today"` (today, not yet met — render it as
in-progress, not a failure). `averages` entries are `null` when nothing was logged.

> The sleep goal is evaluated at the **lower** bound (`"7-8"` → met at 7 h) while Home
> *displays* the midpoint (7.5). That's intentional, not a bug — don't "fix" one to match
> the other.

---

## 6. `PUT /days/sync` — the one you actually want

Takes everything known about a date in a single request, so the app can queue offline and
flush when a workout finishes. Every section is optional, every field merges individually,
and replaying the same payload is a no-op.

```json
{ "date": "2026-12-10",
  "checkIn": {
    "answers": { "focus": "strength", "minutes": 45, "energy": 3, "soreness": 1,
                 "pain": { "hasPain": true, "location": "rightKnee", "level": 4 } },
    "completed": true,
    "completedAt": "2026-12-10T07:12:00.000Z" },
  "health": { "steps": 9000, "sleepHours": 7.5, "weightKg": 70,
              "restingHeartRate": 58, "activeKcal": 420,
              "source": "healthConnect",
              "measuredAt": "2026-12-10T06:50:00.000Z" },
  "logs": { "waterMl": 1500, "meals": 2, "meditated": true } }
```

Returns the day, `goals`, plus `skipped` and `plan` when they apply.

### Precedence when the phone and the watch disagree

| Field | Winner |
|---|---|
| `steps`, `sleepHours`, `restingHeartRate`, `activeKcal` | **the device.** A later `source: "manual"` sync will not overwrite a `healthConnect` value — the fields it refused come back in `skipped: ["steps"]` |
| `weightKg` | **newer `measuredAt`.** An older reading is refused and listed in `skipped` |
| everything subjective | the phone — no device equivalent |

Always send `source` and `measuredAt` with a `health` block. Without them it's treated as
`manual` measured now, which lets a typed guess overwrite a real measurement.

> ### ⚠️ Counters — the single easiest thing to get wrong
>
> `/sync` **sets** `waterMl` and `meals` to the absolute totals you send.
> `POST /days/water` and `/days/meals` **increment**.
>
> Use one or the other for a given day, **never both**, or you double count. Recommended:
> `/sync` as the source of truth (your local store is authoritative and works offline), and
> the increment endpoints only if you want instant feedback on a tap without a local store.

---

## 7. Workouts

### `POST /workouts` → `201`

```json
{ "date": "2026-12-10",
  "plan": "6757a1b2c3d4e5f6a7b8c9d0",
  "startedAt": "2026-12-10T07:00:00.000Z",
  "completedAt": "2026-12-10T07:45:00.000Z",
  "durationMin": 45,
  "status": "completed",
  "blocksCompleted": [ { "phase": "warmup", "done": true },
                       { "phase": "main", "done": true },
                       { "phase": "cooldown", "done": false } ],
  "perceivedEffort": 7,
  "painAfter": { "hasPain": false },
  "metrics": { "steps": 1200, "activeKcal": 310, "avgHeartRate": 128,
               "maxHeartRate": 156, "activeMinutes": 42 },
  "source": "healthConnect",
  "sync": { "logs": { "waterMl": 2000 } } }
```

Only `status` (defaults `"completed"`) and `source` (defaults `"manual"`) have defaults;
everything else is optional. `plan` is the 24-char id from the plan endpoint.

**The `sync` block takes the exact same shape as `PUT /days/sync`.** That's the
end-of-workout flush: one request carries the session, the day's check-in answers and the
wearable metrics together. Response: `{workout, day?, skipped?}`.

Several workouts a day is fine — nothing is deduplicated, so don't retry blindly on a
timeout without checking.

### `GET /workouts?from=&to=`

Both optional (`to` defaults to today, `from` to the beginning). Max 200, newest first.

```json
{ "from": "0000-01-01", "to": "2026-12-10",
  "workouts": [ { "_id": "...", "date": "2026-12-10", "durationMin": 45, "...": "..." } ],
  "totals": { "completed": 12, "minutes": 480 } }
```

`totals` counts **only** `status: "completed"` — that's Home's `{done} of {goal}`.

---

## 8. `GET /journey?date=` — the numbers

Pure arithmetic from the profile and today's check-in. No AI, no rate limit, can't fail
because a model was slow, responds in milliseconds. Call it freely.

```json
{ "engineVersion": "journey-1", "decisionVersion": "decision-1", "date": "2026-12-10",
  "inputs": { "age": 29.5, "ageRange": "25-34", "sex": "female", "heightCm": 165,
              "weightKg": 72, "goal": "lose", "targetKg": 66,
              "effectiveTargetKg": 66, "pace": "gentle",
              "conditions": ["pcos"], "diet": null, "allergies": [] },
  "energy": { "bmr": 1443, "activityFactor": 1.55, "activityLabel": "moderate",
              "weeklyMinutes": 255, "tdee": 2236, "calorieTarget": 1960,
              "deltaKcal": -275, "deficitCapped": false, "floorApplied": false },
  "macros": { "proteinG": 115, "fatG": 54, "carbG": 254,
              "proteinPerKg": 1.6, "fatPct": 0.25, "macrosTight": false },
  "targets": { "waterMl": 2500, "sleepHours": 7.5,
               "hoursInBed": 8, "sleepDebtHint": false },
  "weight": { "bmi": 26.4, "minHealthyWeightKg": 50.5, "targetAdjusted": false,
              "weeksToTarget": 24, "etaDate": "2027-05-26", "kgPerWeek": 0.25 },
  "training": { "sessionsPerWeek": 6, "avgSessionMinutes": 45,
                "week": [ { "slot": 1, "kind": "strength", "minutes": 45 } ] },
  "safety": { "redFlagHint": null, "notes": [], "assumptions": [] },
  "missing": [],
  "recovery": { "score": 52, "band": "fair", "reasons": [ { "tx": "home:whyEnergy", "options": { "level": { "tx": "home:energyOk" } } } ] },
  "recommendation": { "kind": "light", "titleTx": "home:recLight", "minutes": 20,
                      "modality": "mobility", "summary": { "tx": "home:summaryLight" },
                      "reasons": [ { "tx": "home:whyLowEnergy" } ],
                      "decisionVersion": "decision-1" },
  "checkIn": { "completed": false, "answered": 3 } }
```

### Reading it on the frontend

**`recovery` and `recommendation` are already in your i18n `Reason` shape** — `{tx, options}`,
the same thing `app/utils/decision.ts` produces. Pass them straight to the existing
`reasonText()`. `HomeScreen` needs **no changes** to render them. `recovery` is `null` when
the user has answered nothing that bears on it.

Keep `app/utils/decision.ts` as the **offline** fallback. When this endpoint answers, its
values win — the two are pinned to the same golden fixture, so they agree.

**Nothing is ever guessed.** If `heightCm` or `weightKg` is missing, `bmr`, `tdee`,
`calorieTarget` and the macros are all `null` and the missing field names are in
`missing: ["heightCm","weightKg"]` — prompt for those instead of showing a zero.

**`safety` explains itself.** `notes` and `assumptions` are `{tx, options}` arrays you can
render verbatim: the target was raised to a healthy minimum, the deficit was capped at 25%
of TDEE, a sex-neutral BMR was assumed. `redFlagHint` is advisory — `/plan/today` is what
acts on it.

**`calorieTarget` is a target, not a prescription.** Show the "consult a doctor" line beside
it. There are no recipes or meal plans in this round.

---

## 9. `GET /plan/today?date=&wait=0|1` — today's session

### Status, and why you never need a spinner

| HTTP | `status` | Means |
|---|---|---|
| `200` | `"ready"` | final |
| `202` | `"pending"` | the model is writing; `session` **is already populated** with a real deterministic session |
| `200` | `"none"` | `reason: "checkInIncomplete"` — nothing to personalise from yet |

**`session` is filled on every status.** Render it immediately and upgrade in place when
`ready` arrives. There is no empty state and nothing to block on — if you show a spinner
here you're throwing away a usable plan.

On `202` the body carries `pollAfterMs: 1500` and `pollMaxMs: 45000`: poll `GET /plan/today`
every 1.5 s until `status !== "pending"`, giving up at 45 s (the plan you already have stays
valid). `?wait=1` instead blocks server-side for up to 25 s — use that only for the Start
button, never on mount.

### The body

```json
{ "date": "2026-12-10", "status": "ready", "source": "ai",
  "engineVersion": "journey-1", "decisionVersion": "decision-1",
  "promptVersion": "session-v1", "model": "gpt-4o-mini",
  "generatedAt": "2026-12-10T07:13:02.411Z",
  "redFlag": null,
  "recovery": { "score": 52, "band": "fair", "reasons": [] },
  "recommendation": { "kind": "focus", "titleTx": "home:recStrength", "minutes": 45 },
  "session": {
    "title": "Recovery Mobility Session",
    "summary": "A gentle session to keep you moving while that knee settles.",
    "intensity": "easy",
    "totalMinutes": 20,
    "blocks": [
      { "phase": "warmup", "minutes": 5, "note": "Ease in.",
        "exercises": [
          { "name": "Neck and shoulder rolls",
            "prescription": { "kind": "duration", "sets": 1, "reps": 0, "seconds": 60,
                              "perSide": false, "restSeconds": 0, "text": "1 × 60 s" },
            "cue": "Keep the movement slow and small.",
            "regression": "Do it seated.",
            "targets": ["neck", "shoulders"] } ] } ],
    "avoidToday": [ { "item": "Squats and lunges",
                      "reason": "They load the knee you said is sore." } ],
    "coachNotes": ["Stop if anything sharpens."],
    "disclaimer": "Ayu isn't a diet or medical programme...",
    "safetyFlag": false },
  "clamped": [] }
```

`prescription.text` is built to render verbatim in one mobile row — `"3 × 8 each side, 60 s
rest"`. Don't reassemble it from the numbers; they're there for progress tracking.
`cached: true` appears when the plan was reused unchanged.

### `source` — which path produced this

| `source` | Meaning |
|---|---|
| `"ai"` | the model wrote it inside the engine's constraints |
| `"fallback"` | the model was unavailable, refused, timed out or returned something invalid, so a deterministic session was used. **Render it identically** — same shape, still safe, just less varied |
| `"guardrail"` | a safety rule fired. `model` is `null`, proving no API call was made |

`clamped[]` lists anything the server cut from the model's output to keep the constraints
(`"dropped \"Jump squats\" (ruled out today)"`). Useful in dev; hide it in production.

### `redFlag` — when the answer is "don't train today"

Non-null means a safety rule overrode the plan. Render `session` as usual, but surface
`redFlag.message` prominently — these are rest/gentle sessions, sometimes 0 minutes:

| `code` | Trigger |
|---|---|
| `chestPain` | pain located at `chest`, **any** level → full rest, seek care |
| `severePain` | pain level ≥ 7 → full rest |
| `heartConditionFlare` | `heartCondition` + pain or low recovery → full rest |
| `heartCondition` | declared, no flare → gentle walk + breathing, 15 min |
| `pregnancy` | declared → prenatal-safe walk + mobility, 20 min, **never AI-generated** |
| `underweightLoseGoal` | BMI < 18.5 with a loss goal → light mobility, **no deficit** |
| `targetBelowHealthyMin` | advisory only; the plan proceeds at the clamped target |

### `POST /plan/today/regenerate`

Body `{date?}`. Forces a rebuild even when nothing changed. Rate limited **per user**:
**6/hour** and **20/day** → `429` with a readable message in `error`. Put it behind a
visible "regenerate" action, never an automatic retry.

`GET /plan/today` is limited to 120/hour per user — enough for the 1.5 s poll, not enough
for a runaway `useEffect`.

### What costs money, and what doesn't

A plan is generated only when the **material** inputs change — the check-in answers and the
profile fields that affect training. Logging water, meals or steps does **not** trigger a
call; the same inputs return the cached plan for free. Red-flagged days never reach the
model at all.

---

## 10. Integration order

1. **Fix `SignUpScreen.tsx`** — it calls `toSession` without importing it, so signup throws
   a `ReferenceError` the moment a response arrives. One line, and it blocks everything
   below.
2. **Point the app at the backend.** `app/config/config.dev.ts` → `http://10.0.2.2:4000/api/`.
   `config.prod.ts` still points at `https://api.rss2json.com/v1/` — a release build has no
   backend until you change it to the Render URL.
3. **Add the auth interceptor** on the apisauce instance, plus a global `401` → sign-out.
   Delete the dead mock `signIn`/`signUp` in `AuthContext.tsx` (`useAuth()` already reads
   zustand).
4. **Post the profile at signup.** `OnboardingPermissionsScreen.finish` currently navigates
   to SignUp without it — pass the MMKV blob through as `profile`.
5. **Swap the local writes** in `utils/profile.ts`, `checkIn.ts` and `logs.ts` for
   `PATCH /profile` and `PUT /days/sync`. Keep local as the offline cache and the queue.
6. **Replace the placeholders:** `GoalsScreen`/`InsightsScreen` `SAMPLE` → `/days/week`;
   `FocusScreen` `PLAN_SUMMARY` → `/plan/today`; Home's `weekCount` → `/workouts` `totals`;
   Home's "coming soon" Start alert → `/plan/today?wait=1`.
7. **Journey screen** from `/journey` — targets, timeline, macros.
8. **Log the workout** with `POST /workouts` carrying a `sync` block.

### Render's free tier

The instance **sleeps after inactivity** and takes 30–60 s to wake. Ping `GET /health` when
Home mounts so it wakes while the user reads, and keep the apisauce timeout at 60 s. The
plan is never generated inline by default precisely because of this, and an orphaned
`pending` (the instance slept mid-generation) is reclaimed automatically on the next `GET`.

### A note on tokens

There's no refresh token yet. The access token lasts 30 days and a user who hasn't opened
the app in a month logs in again. That's a deliberate "later" — when you want real sessions,
the pieces are a short access token (15 min), a long refresh token stored in SecureStore,
and a `POST /auth/refresh`.
