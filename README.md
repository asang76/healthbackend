# HealthTrack (Ayu) backend

Express + MongoDB (Mongoose) + JWT. Data shapes mirror the app in `../healthTrack`.

## Run
1. Start MongoDB (MongoDB Compass/local service, or `docker run -d -p 27017:27017 mongo`).
2. `copy .env.example .env` (already created) and set `JWT_SECRET`.
3. `npm run dev` → http://localhost:8000 (the port comes from `PORT`).

## Test
- `npm test` — the engine's pure maths plus an in-memory API smoke test. Needs no API key
  and never touches the network: `AI_FAKE=1` supplies canned model responses, so the
  OpenAI SDK is not even loaded.
- `npm run ai:smoke` — makes exactly **one real** OpenAI call and prints the session, with
  checks that the guardrails held. Opt-in, so CI never spends money. Run it after setting
  `OPENAI_API_KEY`, and again whenever the prompt or the JSON schema changes.

## Auth (send `Authorization: Bearer <token>` on everything else)
| | |
|---|---|
| POST `/api/auth/signup` | `{name,email,password(8+),character?,profile?}` → `{token,user}` — send the onboarding answers as `profile` |
| POST `/api/auth/login` | `{email,password}` → `{token,user}` |
| GET `/api/auth/me` | current user |
| POST `/api/auth/forgot-password` / `reset-password` | `{email}` / `{token,newPassword}` (dev returns `devResetToken`; wire email for prod) |
| POST `/api/auth/change-password` · DELETE `/api/auth/me` | |

## Profile (`utils/profile.ts` + name + character)
- GET `/api/profile`
- PATCH `/api/profile` `{name?, character?, profile?: {…only keys to change}}`

## Days (all accept `date` = phone-local `yyyy-MM-dd`; default = server day)
| | |
|---|---|
| GET `/api/days/today?date=` | water, meals, health data, check-in, goals |
| POST `/api/days/water` | `{ml}` (e.g. 250) |
| POST `/api/days/meals` | `{count?:1}` |
| POST `/api/days/meditation` | `{done?:true}` |
| PATCH `/api/days/checkin` | `{answers:{focus,minutes,sleepHours,rested,mood,energy,soreness,pain}}` merged per step |
| POST `/api/days/checkin/complete` | marks check-in done |
| PUT `/api/days/health` | `{steps,sleepHours,weightKg,restingHeartRate}` from Health Connect |
| GET `/api/days?from=&to=` | history |
| GET `/api/days/week?date=` | last 7 days: goal states (`met`/`notMet`/`today`), met counts, averages — replaces the `SAMPLE` data in Goals/Insights |

## Sync (preferred): one request per flush
`PUT /api/days/sync` takes everything known for a date at once, so the app can queue
offline and flush when a workout finishes. Every section is optional and merges field by
field, so a partial payload erases nothing and a replay is a no-op.

```json
{ "date": "2026-12-09",
  "checkIn": { "answers": { "focus": "strength", "energy": 3,
                            "pain": { "hasPain": true, "location": "rightKnee", "level": 4 } },
               "completed": true, "completedAt": "2026-12-09T07:12:00.000Z" },
  "health":  { "steps": 9000, "sleepHours": 7.5, "weightKg": 70, "restingHeartRate": 58,
               "source": "healthConnect", "measuredAt": "2026-12-09T06:50:00.000Z" },
  "logs":    { "waterMl": 1500, "meals": 2, "meditated": true } }
```

Precedence when the phone and a wearable disagree: the device wins for `steps`,
`sleepHours`, `restingHeartRate` and `activeKcal` (a later `manual` sync will **not**
overwrite them, and says so in `skipped`); `weightKg` goes to whichever reading has the
newer `measuredAt`; subjective answers are phone-only.

> **⚠️ Counters — the easiest thing to get wrong.** `/sync` **sets** `waterMl` and `meals`
> to the client's absolute totals, while `POST /days/water` and `/days/meals`
> **increment**. Use one or the other for a given day, never both, or you will double
> count. Prefer `/sync`.

Setting `checkIn.completed` (here, via the flat `PATCH /days/checkin`, or via
`POST /days/checkin/complete`) also starts the plan without blocking the response.

## Workouts
| | |
|---|---|
| POST `/api/workouts` | log a finished session; accepts an optional `sync` block so one request carries the day's data too |
| GET `/api/workouts?from=&to=` | history plus `totals` — fills Home's "Recent workouts" and its `{done}` of `{goal}` count |

## Journey — deterministic targets (no AI)
`GET /api/journey?date=` returns `energy` (BMR, TDEE, calorie target), `macros`, `targets`
(water, sleep), `weight` (BMI, healthy minimum, weeks to target, ETA), `training` (the
week's shape), plus `recovery` and `recommendation` in the app's own `{tx, options}` i18n
shape — so `HomeScreen` renders them through its existing `reasonText()` unchanged.

Anything the profile can't support comes back `null` and is named in `missing[]`, and every
assumption the engine had to make is listed in `safety.assumptions`. Pure arithmetic: no
rate limit, and it cannot fail because a model was slow.

## Plan — today's session
| | |
|---|---|
| GET `/api/plan/today?date=&wait=0\|1` | `200` ready · `202` pending · `200 {status:"none"}` when the check-in isn't finished |
| POST `/api/plan/today/regenerate` | forces a rebuild; rate limited per user |

**`session` is always populated, on every status**, so the app renders a real plan
immediately and upgrades it in place — there is no spinner-forever state. A `202` carries
`pollAfterMs` and `pollMaxMs`; poll `GET /api/plan/today` until `status !== "pending"`.
`?wait=1` blocks for up to `PLAN_WAIT_MS` instead, for the Start button.

How it is built, in order:
1. **The engine decides whether and how hard to train**, and owns every number.
2. **Guardrails** turn pain, soreness, energy, sleep and declared conditions into hard
   constraints. A red flag (pain ≥ 7, chest pain, a heart-condition flare, pregnancy,
   underweight with a loss goal) returns a deterministic rest or gentle session and
   **never calls the model** — those days cost nothing.
3. **The model writes only the session content**, inside those constraints. Its output is
   then clamped against them a second time, so the prompt is a request and the clamp is
   what actually holds. `source` tells you which path ran: `ai`, `fallback` or `guardrail`,
   and `clamped[]` lists anything that was cut.

Every failure — refusal, timeout, bad JSON, a wrong model id — degrades to the
deterministic session. The feature can be switched off entirely with `AI_ENABLED=false`.

Sex is used **only** for the BMR equation and is deliberately kept out of the model's
brief: the same training principles apply to everyone, and the genuinely sex-linked
adjustments (non-contact ACL risk, post-menopausal bone loading) are converted into named
constraints instead. Two profiles differing only in `sex` get identical training limits.

## Connecting the app
- `healthTrack/app/config/config.dev.ts` has `API_URL` pointing at an rss demo. Set it to your backend:
  Android emulator `http://10.0.2.2:4000/api/`, real phone `http://<PC-LAN-IP>:4000/api/`
  (or `adb reverse tcp:4000 tcp:4000` then `http://localhost:4000/api/`).
- Replace the mock `signIn`/`signUp` in `context/AuthContext.tsx` with calls to `/auth/login` and `/auth/signup`
  and store the returned token as `authToken`; add it as a Bearer header on the apisauce instance.
- Swap the local `utils/profile.ts`, `checkIn.ts`, `logs.ts` writes for the endpoints above (keep local as cache if wanted).
