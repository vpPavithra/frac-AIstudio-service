# Changelog

What changed, and why. Newest first. Nothing here is deployed yet: FRAC Studio ships once, after the
full pre-deploy test checklist passes.

## Unreleased: FRAC Studio review decisions (11 Nov 2026)

Added 17 Dec 2026:
- **Cost report.** `GET /reports/usage` (and `/export.xlsx`) and `GET /reports/fracs/:id` give every user's FRACs and
  reviews with AI runs, tokens, cost and limits, from `ai_calls`. Migration 012 adds user names (`frac_studio_users`, from
  the uiproxy's `x-user-name` header) and keeps a deleted FRAC's name on its jobs. The uiproxy limits these by role.
- **Monthly limit.** New AI steps are refused for everyone (`MONTHLY_LIMIT_REACHED`) once the month's billed spend
  reaches `JOB_MONTHLY_BUDGET_USD` ($100). Before, only per-step and per-user limits existed.
- **Price fix.** Sonnet 5.5 cache reads are $0.10 per million tokens, not $0.20. Costs already recorded are not changed.

Added 25 Nov 2026:
- **Source links (C4).** Activities link to the research source (`S1`…) or uploaded job description (`D1`…) they come
  from, as they are written: `activity.link = { kind, title, url? }`, a copy so a later research re-run cannot break
  it; refs not on the list are dropped. `POST /fracs/:id/link-sources` links an existing FRAC's activities (a job,
  version saved first) and fills empty source tiers from the linked source, e.g. for a dictionary with no tier column. The Excel FRAC sheet gains a "Source link" column (still re-imports).
- **Cheaper model for ladders (A4): not switched.** `npm run compare:models` rewrote every ladder of two FRACs with
  Sonnet 5.5 and Haiku 5.5 and ran the expert check: ASHA Karnataka (32) scored the same; on ANM Arunachal Pradesh (37)
  Haiku added a scope blocker. Ladders stay on Sonnet; Haiku cost $0.03 against $0.31–0.37 for the ladders.
- **What Fix all changed.** Fix all and Fix on one finding record each row they changed on `lastChanges`, with before
  and after. `POST /fracs/:id/changes/:changeId/undo` puts one row back (a version is saved first; refused with
  `CHANGE_EDITED` when the team edited it since), and `POST /fracs/:id/changes/accept` marks changes reviewed.

Added 23 Nov 2026:
- **Live research progress.** Research is one long call (60–75 s). Its job message now follows the call: each web
  search ("Searching: … (1 of 3)"), the pages it read ("Read 4 pages, e.g. nhm.gov.in, …"), and when it starts
  writing. Same calls, cost, time and result; only the message changes. The portal needs no change.
- **Prompt caching** for the activities and ladder batches. The part every batch shares (about 3,100 tokens) is sent
  as a cached block; the first batch writes it and the rest, started once the first answer begins, read it at the
  cache price ($0.10 instead of $2.00 per million tokens on Sonnet 5.5). The review checklist's shared part is under
  the 512-token minimum, so it is not cached.
- **State context packs** in `config/state-context/<state>.json`: verified state schemes, portals, disease priorities
  and languages, written by the clinical team, used by research, the Creator steps, Fix all and the expert check.
  Only entries marked `verified` with a source are used. No state pack ships yet, only `_template.json`. `STATE_CONTEXT_DIR`
  moves the folder (e.g. a mounted ConfigMap).

Added 19 Nov 2026:
- **Feedback first.** The team's feedback and instructions now open every AI prompt ("TEAM FEEDBACK: FIRST PRIORITY"),
  overriding the step's counts, earlier output and what to keep (never facts, legal scope or the answer shape), with a
  point-by-point check just before the output shape. Before, feedback sat mid-prompt and lost to the instructions after it.
- **Feedback agent.** With feedback or instructions, one complex-tier call (task `feedback`) runs before the step. It
  reads every uploaded document's competencies and roles and decides which ones the FRAC keeps and how each activity
  maps; it answers by reference and code copies the rows exactly (codes, wording, postings, ladders). The step then runs
  only for the feedback left over, and never re-runs a section the agent just replaced. With no feedback, nothing
  changes. What it did is on `lastFeedback` (applied, notApplied, notes) and `log[].applied`.

Added 18 Nov 2026:
- **Instructions before a run.** `POST /steps/:step` and `POST /fixes/all` take `guidance`: the team's instructions,
  typed in each tab's box before running. `callModel` adds them to every AI call of the job (document reading,
  mapping, activities, fixes, ladders), and the step keeps its usual path, unlike revise `feedback`, so an uploaded
  sheet or document is still used. The expert check never sees them. Logged on `log[].guidance`; the version is named
  "… (with instructions)".
- **FRAC dictionary upload.** Document kind `dictionary` (.xlsx): a whole existing FRAC, read with the Reviewer's
  workbook reader, keeping its activity → competency mappings, postings, ladders and sources. The steps then only fill
  gaps (Competencies maps only unmapped activities), and the expert check and Fix all update it. Template at
  `GET /v1/templates/dictionary`. Migration `011` allows the new kind in `frac_documents`.

Added 16 Nov 2026 (security review):
- **Service key.** Every `/v1` request must carry `x-service-key` matching `SERVICE_KEY` (constant-time compare,
  `401 NOT_FROM_PROXY`); required in production. The uiproxy sends it and no longer forwards the platform API key or
  the user's token to this service.
- **Dependencies.** zod 4.6.7 (memory-exhaustion advisory) with request schemas on the v4 API; `uuid` under exceljs
  pinned to 11.1.1 by an override. `npm audit --omit=dev` is clean.
- **Uploads.** .docx/.xlsx refused before parsing when they would unpack past `DOC_MAX_UNZIPPED_MB` or hold more than
  `DOC_MAX_ZIP_ENTRIES` parts; document reading is limited to `DOC_PARSE_TIMEOUT_MS` (`400 FILE_TOO_COMPLEX`).
- **Postgres TLS** with `POSTGRES_SSL` and `POSTGRES_SSL_REJECT_UNAUTHORIZED`.
- **Per-user rate limits** (`RATE_LIMIT_PER_MINUTE`, `RATE_LIMIT_UPLOADS_PER_MINUTE`; `429 RATE_LIMITED`).
- **Delete a FRAC** (`DELETE /v1/fracs/:id`) and keep at most `VERSIONS_MAX_PER_FRAC` versions per FRAC.
- **Smaller fixes:** `lastFix.changes` counts what a fix changed; a
  workbook with a "History" sheet is read by renaming it before loading (the flaky streaming fallback is now a last
  resort).

Added 16 Nov 2026:
- **Competencies before roles, for every FRAC.** After research the competencies step derives the competencies from
  the research and the job description (a new `competenciesFromResearchPrompt`), and the roles job maps every
  activity to them, as it already did with a competency sheet. `FRAC_STEPS` is now brief, research, competencies,
  roles, ladders; mappings (and `rolesDirty`) belong to the roles step. With activities and current competencies, the
  competencies step only maps ("Map activities to competencies"). Older roles-first FRACs keep working.
- **Fix all re-runs the expert check** in the same `fix-all` job, so one click fixes and re-checks; `lastFix.fixed`
  counts the findings the new check no longer raises.
- **Fix findings with the agent.** `POST /v1/fracs/:id/fixes/all` runs a `fix-all` job, for every open finding or for
  the `titles` given (each finding's "Fix with the agent" button). One `fix-findings` agent call handles coverage,
  structure, state-fit and outdated-name findings, then ladders run.
  The agent call returns activity rewrites, competency changes and up to 5 new competencies, applied only to codes
  that exist. The job saves `frac.lastFix` with what the agent skipped and why. A version is saved first, so History
  can undo it. Before this, Fix all covered ladder findings only.

Added 13 Nov 2026, actions on the Roles tab after a sheet upload:
- **Re-apply a sheet.** `POST /v1/fracs/:id/documents/:documentId/apply` puts an uploaded sheet's rows back over
  later edits, after saving a version. Sheets now keep their imported rows in `frac_documents.parsed`; older
  uploads answer `SHEET_NOT_STORED`.
- **Verify the roles with the agent.** `POST /v1/fracs/:id/roles/verify` runs a `verify-roles` job: one
  complex-tier call that lists problems in the roles and activities against the JD and the research, saved as
  `frac.rolesCheck`. Nothing else changes. About $0.03–0.06 a check.
- **Guardrails (16 Nov).** Per-user limits on AI jobs: `JOB_MAX_ACTIVE_PER_USER` (2) running at once and
  `JOB_DAILY_BUDGET_PER_USER_USD` ($10) of billed spend per 24 hours (429 `TOO_MANY_JOBS` / `DAILY_LIMIT_REACHED`);
  jobs now record `usage.billedUsd`. Every prompt that reads files or web pages says they are source material, not
  instructions. The identity header is now `x-user-id` (the uiproxy sends it for FRAC Studio).
- **Docker images on Node 22 LTS** (Node 20 reached end of life in April 2026). The tests and a compiled-server smoke
  test pass on 22. `reports/` is kept out of the build context.
- **Replace outdated names without AI.** `POST /v1/fracs/:id/fixes/outdated` swaps a name from `config/outdated.json`
  (VHND → VHSND) everywhere the check reads it. The portal shows "Fix these competencies" only for findings about ladder
  text, a free "Replace with …" for outdated names, and a footer "Re-run …" for the earliest out-of-date step.
- **No cap of 3 postings.** Research keeps every posting the brief and documents name (one, several or none), the
  prompt no longer says "up to 3", and saves and Roles sheets accept more columns. `MAX_POSTINGS` (20) is a safety
  limit only.
- **Competency sheet before roles.** With a Competencies sheet on the FRAC, the roles job saves the roles and then
  maps the new activities to the sheet (`mapToSheet`, one `mapping` call) in a second write, so Competencies is not
  left out of date. The portal uploads the sheet on the Research tab and shows Competencies before Roles; it no longer
  offers a Roles sheet (the API still accepts one).
- **Quick checks while building.** `GET /v1/fracs/:id/rule-checks` runs the expert check's Bloom's verbs and FRAC
  structure rules on the FRAC as saved (no AI), each finding tagged with its Creator tab. Each roles and competency
  sheet also gets the rule findings that name its codes at upload, in `parsed.checks`.
- **Source links match by more than 60%.** A searched page becomes a source's link only when the titles share more
  than `SOURCE_LINK_MIN_MATCH` (0.6) of their words; the "contains" and 70% rules are gone.

The eight decisions from the FRAC Studio review. What changed where: `docs/releases/REVIEW_DECISIONS_2026-11.md`;
the cost effect: `docs/COST_IMPACT_REVIEW_DECISIONS.md`.

- **Documents and standard sheets.** `POST/GET/DELETE /v1/fracs/:id/documents` and the `frac_documents` table
  (`migrations/010_frac_documents.sql`):
  - A job description or government order (PDF via `unpdf`, DOCX via `mammoth`, TXT) feeds research, which then
    searches once instead of 3 times.
  - A standard Roles, Competencies or Sources sheet (.xlsx or .csv) replaces that AI step:
    - roles only fill empty roles;
    - competencies only map, in a new `mapping` task;
    - research doesn't search.
  - Templates for each kind are at `GET /v1/templates/:kind`.
- **Position matching.** `GET /v1/fracs/match` finds the owner's FRAC for exactly the same position. `seed` on
  `POST /v1/fracs` starts from it, or from a Positions-master entry the portal read (`seededFrom`).
- **Agent-chosen size.** `size` is optional on create. Without it, research picks the size and says why
  (`sizeBy`, `sizeReason`).
- **View Source.** Sources carry an optional `url`. The agent gives each source's address; `source-links.ts` keeps it
  only when it is a searched page (Claude `citations`) or an address on `RESEARCH_SEARCH_DOMAINS` or
  `SOURCE_LINK_DOMAINS` that answers a check (`SOURCE_LINK_CHECK_TIMEOUT_MS`, `SOURCE_LINK_MAX_CHECKS`). The research
  prompt now asks the agent to search before listing sources (a run could finish with no search). The Excel has a URL
  column.
- **Gemini removed.** The Gemini provider, the `gemini-free` and `gemini-paid` profiles, the `@google/genai`
  dependency and `GEMINI_API_KEY` are gone. `claude` is the default `AI_PROVIDER` and `MOCK_PRICED_AS`; the
  remaining profiles are `claude`, `claude-mixed` and `claude-fast`. Only `ANTHROPIC_API_KEY` is needed.
- **Wording.** The job messages say "The agent" instead of the persona names, and "Position" instead of "Cadre"
  (the validation message and the Excel label). The prompts and the `cadre` field are unchanged.
- **Draft Excel.** The Excel can be downloaded before the expert check. A draft (no check yet, or one that is out
  of date) has no "Expert check" sheet and says "not yet expert-checked".
- **Tests.** 184 passed and 3 skipped. New: `src/mocks/review-decisions.test.ts` (it asserts which AI calls each
  case makes), `src/services/documents/documents.test.ts`, and the citation capture.

## Unreleased: review fixes, safer jobs, spending limit (9–11 Nov 2026)

**Review rules** (`e2c85ee`). The ASHA injections rule and the ASHA and ANM prescribing rules no longer raise
Blockers on sentences that rule the act out ("does not … inject", "without … injections", "correct any drift to
… prescribing"). "Family / birth / discharge / care / delivery planning" is no longer read as the KCM
competency "Planning". On the ASHA Karnataka FRAC the rule-based findings went from 4 to 1.

**Expert check out of date** (`0c67832`). A ladders run or a content edit after the expert check sets
`reviewStale`; the portal shows the old findings with a note, offers "Re-run expert check" and holds the
Excel download until the check runs again.

**One running job per FRAC or review** (`1d00638`). A second start answers 409 `JOB_RUNNING` with the live
job's id; a job silent for two heartbeats is replaced. `migrations/009_one_active_job.sql` adds the unique
index. `GET /v1/fracs/:id` returns `activeJobId`.

**Spending limit** (`74fee93`). A job stops with `AI_BUDGET_EXCEEDED` once its billed spend reaches
`JOB_MAX_COST_USD` ($3); estimates never count.

**Docs and reports.** `docs/API_REFERENCE.md`, `docs/DATABASE.md`, the 9 Nov build report, the ASHA Karnataka
cost and review analysis, and the 9 Nov daily report.

## Unreleased: AI response report and release tracking (6 Nov 2026)

**Measured calls.** Every model call goes through one `askModel` helper and is logged to `ai_calls`
(`migrations/004_ai_calls.sql`): provider, model, task, tier, time, tokens, cost and outcome (ok, wrong shape,
or the provider's error code). No prompt or answer text is stored. Each review also records how many AI
flags it raised, kept and dropped, by reason (`report.aiChecklist`).

**Report.** `npm run ai:report` writes `reports/ai-report-<date>.md`. **Releases.** `docs/releases/TEMPLATE.md`,
`docs/releases/AI_SERVICE_TRACKER.md` (updates, blockers, AI quality over time) and a draft `release-0.2.0.md`.

## Unreleased: switchable AI providers (6 Nov 2026, `58d2441`)

**Providers.** Before: Claude only, picked when `ANTHROPIC_API_KEY` was set. Now `AI_PROVIDER` names a
profile in `config/ai-providers.json` (`gemini-free`, the default; `gemini-paid`; `claude`) or `mock`. A
profile holds the model and thinking level per tier, prices, the key's variable name, web search, a
free-tier flag and a cap on calls in flight. Adding a provider is one file plus a profile.

**Gemini.** New `providers/text/gemini.ts` on `@google/genai` 2.30.0. The free tier runs `gemini-3.6-flash`
on both tiers (`gemini-3.8-flash` was overloaded on 6 Nov 2026) with no web search, one call at a time, and shows cost as a paid-price estimate.

**Scripts.** `dev:mock`, `dev:mock:seed`, `dev:ai`, `start:mock`, `start:ai`, and `ai:check` (one tiny real
call per tier). Removed settings: `ANTHROPIC_*_MODEL`, `LLM_*_EFFORT`, `RATE_*` (now in the profiles).

**Docs.** `docs/FRAC_STUDIO_GUIDE.md`: each step, the Reviewer, running, providers, pricing, configuration.

## Unreleased: settings in config, three fixes, comments (6 Nov 2026, `6db13e9`, `6878558`)

**Config.** Batch sizes, review checklist limits, LLM token and resume caps, the Postgres pool and the
brief-size targets (`config/frac-sizes.json`) are settings now.

**Fixes.** The Review and Expert check sheets style their findings header again. Running jobs send a
heartbeat, so the watchdog no longer takes a long model call for a dead job. AI flags are dropped only
by ladder rules marked `suppressesAiFlags`, and frontline-only rules no longer drop flags for other cadres.

**Docs.** File header comments across the repo and `docs/CODEBASE_GUIDE.md`.

## Unreleased: AI steps and review engine r3 (5 Nov 2026, `127ddc7`)

**AI steps.** Research, roles and activities, competencies and level ladders run as jobs through one
`TextProvider` seam, with batching, revise-with-feedback, versions and a sample-data mock.

**Review engine r3.** Rule-based checks in code, Vidya's fixed checklist (Q1 scope, Q2 accuracy, Q3 state
fit) with quote checks, a computed verdict, and "same file, same review" by fingerprint
(`migrations/003_review_fingerprint.sql`, `POST /v1/frac-reviews/:id/rerun`).

**Cost.** Tokens, web searches and USD per call, added up per job and shown in the portal.

## Unreleased: aligned with the AI Studio service

**Folder layout.** Files moved to the sibling repo's layout with no logic change: `models/` for the domain
types, one repository file per entity, the review engine, Excel and job runner under `services/`, and the
middleware and utils renamed to match (`auth`, `errorHandler`, `requestContext`, `requestLogger`, `upload`,
`response`, `context`). Kept as they were, by decision: the service at the repo root, Jest, and numbered
migrations.

**Errors.** Before: `{ error: "message" }`, so a client could only match on English text. Now every
failure is `{ error: { code, message, details? } }` through one `ApiError`, with codes listed in
docs/ONBOARDING.md. Status codes are deliberate: a locked brief or an unfinished review is 409, not 400.

**Validation.** Before: hand-written checks inside the services. Now every request body has a Zod
schema in `src/validations/`; services receive typed, validated input. `rolesDirty: true` from a client
is now refused (it was silently ignored).

**Layout.** One routes file became `routes/` (wiring) plus `controllers/` (HTTP), as in the sibling repo.

**Config.** Models, rates, limits, timeouts and CORS moved from `.env` into the committed
`config/service.json`, read through `config/constants.ts`. Startup refuses a secret in the file.
`npm run config:check` (in CI) rejects unknown keys and non-numeric numbers.

**Logging.** Structured logger (JSON in the image) with a request id on every line and one access line
per request, replacing `console.*`.

**Stuck jobs.** Before: a restart left jobs "running" forever and the portal spun indefinitely. Now a
watchdog fails queued/running jobs untouched for `JOB_STALE_AFTER_MS` with `JOB_INTERRUPTED`, at
startup and every `JOB_SWEEP_EVERY_MS`. Migration 002 adds `jobs.error_code`.

**Hardening.** CORS is an exact-origin allowlist, empty by default (only the proxy calls the service).
The Docker image has a `HEALTHCHECK`. CI runs typecheck and the config check.

## 0.1.0: first build (2 Nov 2026)

- Deterministic review engine: tolerant workbook parser, mapping-cell parser, the five computed checks,
  outdated names from `config/outdated.json`, report merge.
- Excel read and write for the FRAC and review downloads; exports re-import cleanly.
- Spec section 8 API: FRACs, team edits with autosave support, expert check, version history and restore,
  reviews with upload, export and open-in-Creator, job polling.
- Postgres and in-memory stores; numbered migrations with an advisory-locked runner; deploy packaging
  (Dockerfile, Jenkinsfile, CI).
- AI review behind a seam with a computed-only stand-in until the prompts arrive from the prototype.
