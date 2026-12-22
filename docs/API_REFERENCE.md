# FRAC Studio API and AI call reference

Every HTTP endpoint the service exposes and every AI call it makes: the payload, when the portal calls it, why, and
what happens inside. The last section lists what to improve. Checked against the code on 9 Nov 2026
(`src/routes/`, `src/validations/`, `src/controllers/`, `src/services/ai/`, `src/services/ai-review.service.ts`).

For the path a request takes through the code, with file and line, see [CODE_FLOW.md](CODE_FLOW.md).

---

## 1. How a call reaches the service

```
orgportal (browser)                         sunbird-cb-uiproxy                     frac-studio-service
FracStudioApiService                        protectedApi_v8/fracStudio             Express, port 3005 (3010 locally)
/apis/protected/v8/fracStudio/<path>   →    checks the session, sets          →    /v1/<path>
                                            x-user-id = user id, x-service-key
```

- **Proof it came through the proxy (16 Nov 2026).** Every `/v1` request must carry `x-service-key` equal to the
  service's `SERVICE_KEY` (the uiproxy's `FRAC_STUDIO_SERVICE_KEY`); compared in constant time. Missing or wrong:
  `401 NOT_FROM_PROXY`. The service refuses to start without `SERVICE_KEY` when `NODE_ENV=production`; locally it
  is optional. The uiproxy sends no platform API key and no user token to this service.
- **Identity.** Every `/v1` route needs the `x-user-id` header. The uiproxy sets it from the signed-in
  session and overwrites anything the browser sent. Missing header: `401 NOT_SIGNED_IN`. Every record is scoped to
  that user; another user's FRAC, review or job answers `404`, so ids cannot be probed.
- **Rate limits.** `RATE_LIMIT_PER_MINUTE` (120) requests per user per minute, of which `RATE_LIMIT_UPLOADS_PER_MINUTE`
  (20) may be uploads. Over the limit: `429 RATE_LIMITED` with `Retry-After`.
- **Uploads.** A .docx or .xlsx that would unpack past `DOC_MAX_UNZIPPED_MB` (100) or holds more than
  `DOC_MAX_ZIP_ENTRIES` (2,000) parts, or a document that takes over `DOC_PARSE_TIMEOUT_MS` (20 s) to read, answers
  `400 FILE_TOO_COMPLEX` before or during parsing.
- **Bodies.** JSON, up to `MAX_JSON_MB` (5 MB). Each body is checked with Zod before the controller runs; unknown
  fields are dropped. A bad body answers `400` with the field at fault.
- **Long work runs as a job.** AI steps, the expert check and reviews answer `202 { jobId }` at once. The portal
  then polls `GET /v1/jobs/:id` every 2 seconds (`FRAC_STUDIO_POLL_MS`) until the job is `done` or `error`. The work
  carries on if the page is closed.
- **Errors** all have one shape: `{ "error": { "code": "BRIEF_LOCKED", "message": "…" } }`.

Portal client: `project/ws/app/src/lib/routes/frac-studio/services/frac-studio-api.service.ts` (orgportal).

---

## 2. Endpoint list

| # | Method and path | Portal method | Answer | AI calls |
| --- | --- | --- | --- | --- |
| 1 | `GET /health` | (probes only) | 200 | none |
| 2 | `GET /v1/info` | (startup log, checks) | 200 | none |
| 3 | `POST /v1/fracs` | `createFrac` | 201 | none |
| 4 | `GET /v1/fracs` | `listFracs` | 200 | none |
| 5 | `GET /v1/fracs/:id` | `getFrac` | 200 | none |
| 6 | `PATCH /v1/fracs/:id` | `patchFrac` | 200 | none |
| 7 | `POST /v1/fracs/:id/steps/research` | `runStep(id, 'research')` | 202 job | 1 |
| 8 | `POST /v1/fracs/:id/steps/roles` | `runStep(id, 'roles')` | 202 job | 1 + one per 4 roles |
| 9 | `POST /v1/fracs/:id/steps/competencies` | `runStep(id, 'competencies')` | 202 job | 1 |
| 10 | `POST /v1/fracs/:id/steps/ladders` | `runStep(id, 'ladders', { codes? })` | 202 job | one per 4 competencies |
| 11 | `POST /v1/fracs/:id/steps/check` | `startCheck` | 202 job | one per 6 competencies, + 1 for a state |
| 12 | `GET /v1/fracs/:id/export.xlsx` | `exportFrac` | 200 file | none |
| 13 | `GET /v1/fracs/:id/versions` | `listVersions` | 200 | none |
| 14 | `POST /v1/fracs/:id/versions/:versionId/restore` | `restoreVersion` | 200 | none |
| 15 | `POST /v1/frac-reviews` | `startReview` | 202 job, or 200 stored review | one per 6 competencies, + 1 for a state |
| 16 | `GET /v1/frac-reviews` | `listReviews` | 200 | none |
| 17 | `GET /v1/frac-reviews/:id` | `getReview` | 200 | none |
| 18 | `GET /v1/frac-reviews/:id/export.xlsx` | `exportReview` | 200 file | none |
| 19 | `POST /v1/frac-reviews/:id/open-in-creator` | `openInCreator` | 200 | none |
| 20 | `POST /v1/frac-reviews/:id/rerun` | `rerunReview` | 202 job | as #15 |
| 21 | `GET /v1/jobs/:id` | `getJob` / `pollJob` | 200 | none |
| 22 | `GET /v1/fracs/match?cadre=&state=` | `matchPosition` | 200 | none |
| 23 | `GET /v1/fracs/:id/documents` | `listDocuments` | 200 | none |
| 24 | `POST /v1/fracs/:id/documents` | `uploadDocument` | 201 | none |
| 25 | `DELETE /v1/fracs/:id/documents/:documentId` | `removeDocument` | 200 | none |
| 26 | `GET /v1/templates/:kind` | `downloadTemplate` | 200 file | none |
| 27 | `POST /v1/fracs/:id/documents/:documentId/apply` | `reapplyDocument` | 200 | none |
| 28 | `POST /v1/fracs/:id/roles/verify` | `verifyRoles` | 202 job | 1 |
| 29 | `GET /v1/fracs/:id/rule-checks` | `ruleChecks` | 200 | none |
| 30 | `POST /v1/fracs/:id/fixes/outdated` | `replaceOutdated` | 200 | none |
| 31 | `POST /v1/fracs/:id/fixes/all` | `fixAll` | 202 job | 1 + ladders |
| 32 | `DELETE /v1/fracs/:id` | `deleteFrac` | 204 | none |
| 33 | `GET /v1/reports/usage` | `usageReport` | 200 | none |
| 34 | `GET /v1/reports/usage/export.xlsx` | `exportUsageReport` | 200 file | none |
| 35 | `GET /v1/reports/fracs/:id` | `fracReport` | 200 | none |

Rows 22–26 and the `seed` on #3 were added for the Nov 2026 review decisions, rows 27–30 on 13 Nov 2026, row 31 on 16 Nov 2026
(`docs/releases/REVIEW_DECISIONS_2026-11.md`). With documents or a seed, steps 7–10 make fewer AI calls; see
"Fewer calls with documents or a match" in section 5.

---

## 3. Endpoints in detail

### 1. `GET /health`

- **When:** Docker `HEALTHCHECK` and Kubernetes probes. Not behind the identity check.
- **Why:** says the process is up. It does not touch Postgres.
- **Answer:** `{ "status": "ok", "service": "frac-studio-service" }`. Not written to the access log.

### 2. `GET /v1/info`

- **When:** to confirm which AI is answering (mock or a Claude profile) before a test run.
- **Answer:** `{ "aiProvider": "claude-mixed" }`, the `AI_PROVIDER` profile name, or `"mock"`.

### 3. `POST /v1/fracs` — create a FRAC (Step 1, Brief)

- **When:** the user fills in the brief on the Creator tab and presses the first button.
- **Why:** stores the brief that every later step is written for. No AI runs.
- **Body:**

| Field | Type | Rule |
| --- | --- | --- |
| `cadre` | string | Required, 1–200 characters (e.g. `"ANM"`). The portal labels it "Position" |
| `state` | string | Optional; blank becomes `"India (national baseline)"` |
| `size` | `"compact"` \| `"standard"` \| `"full"` | Optional. Omitted (what the portal sends): the research step chooses the size (`sizeBy: "agent"`; `"standard"` until then). Sent: kept as given (`sizeBy: "team"`) |
| `prompt` | string | Optional scope note, up to 20,000 characters; passed into every later prompt |
| `seed` | object | Optional, position matching. `{ "from": "frac", "fracId": "<uuid>" }` copies the caller's own FRAC's postings and roles (competency mappings cleared; someone else's id gives 404). `{ "from": "positions", "code", "name", "roles": [{ "title", "activities": ["…"] }] }` starts from a Positions-master entry the portal read. Recorded as `seededFrom` |

```json
{ "cadre": "ANM", "state": "Bihar", "prompt": "Sub-centre posting; include HBNC.", "seed": { "from": "frac", "fracId": "6b1e…" } }
```

- **Answer `201`:** `{ "id": "<uuid>", "frac": { …the whole FRAC… } }`.
- **Stored:** a row in `fracs` (the document in `doc`).

### 4. `GET /v1/fracs` — My FRACs

- **When:** the My FRACs list opens.
- **Answer:** `{ "fracs": [ …summaries, newest first… ] }`, only the caller's own.

### 5. `GET /v1/fracs/:id` — open a FRAC

- **When:** a FRAC is opened from My FRACs, and after each job finishes, to reload the result.
- **Answer:** `{ "frac": { … }, "activeJobId": "<uuid>" | null }`. `activeJobId` is the step or check still
  running on it, so a reloaded page (or a second tab) follows that job instead of offering the buttons again. The document has `cadre`, `state`, `size`, `prompt`, `cadreFull`, `codePrefix`,
  `postings`, `research` (each source may have a `url`), `roles[].activities[]`, `competencies[].levels`, `review`, `reviewStale`, `rolesDirty`, `log`, `step`,
  and since Nov 2026 `sizeBy`, `sizeReason`, `seededFrom` and `uploads` (the standard sheets in use, by kind, with the file name).
  `reviewStale` is `true` when the content changed after the expert check (a fix, a revise or a hand edit); the
  portal then shows the old findings as out of date, offers "Re-run expert check" and holds the download until it runs.
- **Errors:** `404 NOT_FOUND` if it doesn't exist or belongs to someone else.

### 6. `PATCH /v1/fracs/:id` — save hand edits (autosave)

- **When:** 1.4 seconds after the user stops typing in any editor (brief, Research tab, roles, competencies,
  ladders), and when the user ticks "Mapping checked".
- **Why:** keeps the team's edits. Steps read the saved FRAC, so the next-step button waits for this save.
- **Body:** any subset of these fields; only what is sent changes.

| Field | Notes |
| --- | --- |
| `cadre`, `state`, `size`, `prompt` | The brief. Refused with `409 BRIEF_LOCKED` once research exists |
| `cadreFull`, `codePrefix` (≤20) | From research; editable |
| `postings` | As many as the brief and documents name, or none (safety limit `MAX_POSTINGS`, 20): `[{ "key": "P1", "label": "Sub-centre" }]` |
| `research` | `{ summary, sourceNotes, sources[], authorised, notAuthorised, stateContext, assumptions }`, or `null` |
| `roles` | `[{ code, title, source, activities: [{ code, text, postings, source, tier, comp }] }]`, ≤200 roles, ≤200 activities each |
| `competencies` | `[{ code (required), label, description, type, area, kcm, levels: [{label, desc}] ×≤5 \| null }]`, ≤500 |
| `rolesDirty` | Only `false` is accepted: the team confirms the mapping after a roles change |

```json
{ "competencies": [ { "code": "ANM7", "label": "Conduct normal delivery", "levels": [ { "label": "Assists…", "desc": "…" } ] } ] }
```

- **Answer:** `{ "frac": { …the saved FRAC… } }`. A change to `research`, `postings`, `roles` or `competencies` after an
  expert check sets `reviewStale`; re-sending unchanged content does not.

### 7–10. `POST /v1/fracs/:id/steps/:step` — run an AI step (Steps 2–5)

- **When:** the next-step button, in flow order since 16 Nov 2026 ("Research the job", "Derive competencies",
  "Build roles & activities", "Write level ladders"), "Map activities to competencies", or "Revise" with feedback.
- **Why:** Kaushal (and Vidya, for ladders) writes that part of the FRAC. See section 5 for each AI call.
- **Body (all optional):**

| Field | Type | Used by |
| --- | --- | --- |
| `feedback` | string, ≤5,000 characters | Any step: turns the run into a revise ("make activities shorter"); may redo what an uploaded sheet gave |
| `guidance` | string, ≤5,000 characters | Any step: instructions typed before the run (the tab's box). Added to every AI call of the job; the step still takes its usual path, so uploaded sheets and documents are kept. Logged on `log[]` and the version is named "… (with instructions)" |
| `codes` | string[] of competency codes | Ladders only: rewrite just these ("Revise ANM7", "Fix these competencies") |

```json
{ "guidance": "Include the state's 104 helpline." }
{ "feedback": "Add HBNC home visits under the community role." }
{ "codes": ["ANM7", "ANM12"], "feedback": "MgSO4 is given by the MO, not the ANM." }
```
With `feedback` or `guidance`, the job first runs the **feedback agent** (task `feedback`, one complex-tier call): it
reads the text first, with every uploaded document's competencies and roles, and may replace the FRAC's competencies
and roles with rows picked from those documents and map every activity. The step then runs only for the feedback left
over, and is skipped when the agent replaced that step's own section. The result is on the FRAC:

```json
"lastFeedback": { "at": "…", "step": "research", "summary": "…",
  "applied": ["5 competencies (ASHA1, …) from Competencies.xlsx", "9 roles with 38 activities from Dictionary.xlsx"],
  "notApplied": [{ "point": "…", "reason": "…" }], "notes": ["…"], "stepRan": false }
```


- **Answer `202`:** `{ "jobId": "<uuid>" }`, then poll #21.
- **Before the job starts** (answers at once):
  - `409 STEP_NOT_READY` when an earlier step is missing: competencies and roles need research (or an imported
    FRAC), ladders need a competency.
  - `404 NOT_FOUND` for an unknown step name.
  - `409 JOB_RUNNING` when a step or check is already running on this FRAC; `error.details` has its `jobId` and
    `kind`, and the portal follows that job. A job silent for two heartbeats (2 minutes) is taken as dead, marked
    `JOB_INTERRUPTED`, and the new one starts. Migration 009 enforces one active job per FRAC or review.
- **What the job does:** reads the FRAC, calls the AI, then merges the result into the latest saved FRAC (edits made
  meanwhile are kept), appends to `frac.log`, saves a version (e.g. "Level ladders (revised)"), and records the
  tokens and cost. Running research locks the brief.
- **Stored:** `fracs.doc` updated, a `frac_versions` row, a `jobs` row, one `ai_calls` row per AI call.

| Step | What changes in the FRAC |
| --- | --- |
| research | `cadreFull`, `codePrefix` (≤4 capital letters, fallback `C`), `postings` (every posting the brief and documents name, renamed P1, P2…; none is fine), `research` (lists one item per line; "verify" items added to assumptions as `VERIFY: …`) |
| competencies | Competencies come first (16 Nov 2026). With no activities yet: `competencies` derived from the research and brief documents, no mappings. With activities: a revise with feedback (or competencies out of date with the research) re-derives them and sets each activity's `comp` to `CODE@Ln`; otherwise it maps the activities only ("Map activities to competencies"). With a competency sheet: map only. A competency keeps its ladder only if its code and label are unchanged |
| roles | `roles` renumbered R1…Rn, activities A1…An across all roles. Team-added activities kept, the expert check result cleared. When competencies exist, the same job maps every activity to them (one `mapping` call), so `rolesDirty` ends false |
| ladders | `levels` for the competencies asked for (without `codes`: only those with no ladder). Saved after every batch. Marks an earlier expert check out of date (`reviewStale`) |

### 11. `POST /v1/fracs/:id/steps/check` — expert check (Step 6)

- **When:** "Run expert check" in the Creator.
- **Why:** grades the FRAC being built exactly as an uploaded one would be graded (rule-based checks, then Vidya's
  checklist, then the computed verdict), with the note "Generated in FRAC Studio. Be strict."
- **Body:** none (`{}`).
- **Answer `202`:** `{ "jobId": "<uuid>" }`. `400 NO_COMPETENCIES` when there is none.
- **Stored:** the report on `fracs.doc.review` (and `reviewStale` cleared, unless the FRAC was edited while the check ran), a `reviews` row (`kind = 'expert-check'`, also shown in My FRACs),
  a version named "Expert check", the job and its AI calls.

### 12. `GET /v1/fracs/:id/export.xlsx` — download the FRAC

- **When:** "Download Excel".
- **Answer:** the workbook (`Content-Disposition` with the file name). Sheets: FRAC, Competencies, Method & Sources,
  and Expert check (when one has run). The method paragraph comes from `config/method.txt`, re-read on every export.

### 13. `GET /v1/fracs/:id/versions` — history

- **When:** the History panel opens.
- **Answer:** `{ "versions": [ { "id": 42, "fracId": "…", "step": 5, "reason": "Level ladders (revised)", "createdAt": "…" }, … ] }`,
  newest first.

### 14. `POST /v1/fracs/:id/versions/:versionId/restore` — restore a version

- **When:** "Restore" on a history entry.
- **Why:** undoes a bad revise. The current state is first saved as "Before restore", so a restore can be undone too.
- **Body:** none. `versionId` must be a positive whole number (`400` otherwise).
- **Answer:** `{ "frac": { …restored FRAC… } }`.

### Source links (25 Nov 2026)

Each activity can carry `link: { kind: "source" | "document", title, url? }`: the research source or the team's uploaded
job description it comes from. Activities are linked as the roles step writes them (the prompt lists the sources as
`S1…` and documents as `D1…`; a ref not on the list is dropped).

- **`POST /v1/fracs/:id/link-sources`** → `202 { jobId }`. Links an existing FRAC's activities (job kind
  `link-sources`, default tier, 40 activities a call). Saves "Before linking sources" and "Sources linked"
  versions; sets `link`, and fills an EMPTY `tier` with the linked research source's tier (JD, Programme
  guideline, Facility standard, Inferred – verify), or JD for the team's uploaded job description; text, mapping and any tier already set are never changed. `409 STEP_NOT_READY` with no activities, or no
  research sources and no uploaded job description; `409 JOB_RUNNING`.

### What Fix all changed: accept or undo one row (25 Nov 2026)

Fix all (and Fix on one finding) records every row it changed on `frac.lastChanges`
(`{ at, label, items: [{ id, kind, code, change, before, after, status }] }`): activities by code (text or mapping),
competencies by code (fields; `added` carries its ladder), and ladders by code. `status` is `open`, `accepted` or
`undone`. The next Fix all replaces the list.

- **`POST /v1/fracs/:id/changes/:changeId/undo`** (e.g. `activity:A12`) → `{ frac }`. Puts that row back as it was
  before the fix, after saving a version "Before undoing: activity A12". Undoing an added competency removes it and its
  ladder and leaves the activities mapped to it unmapped (`rolesDirty`). Marks the expert check out of date.
  `404` unknown change · `409 CHANGE_EDITED` the row was edited after the fix · `409 CHANGE_DECIDED` already accepted
  or undone · `409 JOB_RUNNING`.
- **`POST /v1/fracs/:id/changes/accept`**, body `{ "ids"?: string[] }` → `{ frac }`. Marks the open changes (all, or
  `ids`) as reviewed. Content is not changed.

### 15. `POST /v1/frac-reviews` — upload a workbook for review (Reviewer)

- **When:** the Reviewer tab's upload.
- **Why:** grades an existing FRAC workbook from outside the studio.
- **Body:** `multipart/form-data`.

| Field | Rule |
| --- | --- |
| `file` | Required, one `.xlsx`, up to `MAX_UPLOAD_MB` (15 MB). Held in memory only, never written to disk |
| `cadre`, `state` | Optional, ≤200 characters. Without a cadre the parser looks for a "Position:" cell |
| `notes` | Optional, ≤5,000 characters, passed to the checklist prompt |
| `fresh` | `"true"` ignores a stored review of the same file and context |

- **Answers:**
  - `202 { reviewId, jobId, warnings, fromCache: false }`: a new review is running; poll the job.
  - `200 { reviewId, jobId: null, warnings, fromCache: true, reviewedAt }`: the same file with the same context was
    reviewed before (matched by fingerprint), so the stored review is returned at once and no AI runs.
  - `400 FILE_REQUIRED`, `400 FILE_TYPE_NOT_ALLOWED`, `413 PAYLOAD_TOO_LARGE`.
- **Stored:** a `reviews` row (`kind = 'upload'`) with `ctx`, the parsed `source_model`, the `report` and the
  `fingerprint`.

### 16–18. Review list, detail and download

- `GET /v1/frac-reviews` → `{ "reviews": [ … ] }` for the My FRACs list.
- `GET /v1/frac-reviews/:id` → `{ report, ctx, sourceModel, kind }` when a review opens. `report` holds the
  findings, verdict, triage, summary and strengths.
- `GET /v1/frac-reviews/:id/export.xlsx` → the review as a workbook ("Download review").

### 19. `POST /v1/frac-reviews/:id/open-in-creator`

- **When:** "Open in Creator" on a review.
- **Why:** turns an uploaded workbook into an editable FRAC, so the team can fix the findings with the Creator.
- **Answer:** `{ "fracId": "<uuid>" }`; the portal then opens that FRAC.

### 20. `POST /v1/frac-reviews/:id/rerun`

- **When:** "Run a fresh review" on a stored review.
- **Why:** asks the model again and replaces the stored report. Skips the answer cache.
- **Answer `202`:** `{ reviewId, jobId, warnings: [], fromCache: false }`.

### 21. `GET /v1/jobs/:id` — job progress

- **When:** every 2 seconds while a step, check or review runs.
- **Answer:**

```json
{
  "status": "running", "msg": "The agent is writing level ladders for 32 competencies…", "done": 8, "total": 32,
  "error": null, "errorCode": null, "kind": "ladders", "targetId": "<frac or review id>",
  "usage": { "calls": 2, "inputTokens": 9300, "outputTokens": 5800, "webSearches": 0, "costUsd": 0.077 }
}
```

`usage.estimated` is `1` when the cost is an estimate (the mock) and absent otherwise.

- `status` is `queued`, `running`, `done` or `error`. On `error`, `errorCode` says why (section 6).
- A job that stops reporting for `JOB_STALE_AFTER_MS` (15 min) is marked `JOB_INTERRUPTED` by the watchdog.

### 22. `GET /v1/fracs/match` — position matching

- **When:** the brief form, half a second after the position is typed or the state changes.
- **Why:** finds the caller's own FRAC for exactly this position, so its postings and roles can be reused.
- **Query:** `cadre` (required), `state` (optional; a FRAC in the same state ranks first).
- **Answer:** `{ "match": { id, cadre, state, postings: ["label"], counts: { roles, activities }, updatedAt } | null }`.
  Exact match only, ignoring case and spaces; only FRACs that have activities. When it is `null`, the portal checks
  the FRAC module's Positions master itself (`/apis/proxies/v8/entity/v1/search` and `/hierarchy`).

### 23–25. Documents on a FRAC

- **`GET /v1/fracs/:id/documents`:** `{ "documents": [{ id, kind, filename, mime, bytes, chars, parsed: { counts, warnings }, createdAt }] }`, oldest first. The extracted text is never returned.
- **`POST /v1/fracs/:id/documents`:** multipart `file` plus `kind`:
  - `brief`: PDF, DOCX or TXT, up to 3, before research only.
  - `roles`, `competencies`, `sources`: .xlsx or .csv.
  - `dictionary`: .xlsx, a whole existing FRAC (a Creator download, or an older dictionary such as the GNM one): the
    Role–Activity sheet with its postings and competency mappings, every competency sheet, and a Sources sheet if it
    has one. It replaces the roles, activities, postings, competencies (ladders kept where all five levels are filled)
    and, with a Sources sheet and research done, the sources. It sets `uploads.dictionary`, `roles`, `competencies` (and
    `sources`) to its file name, so the steps keep it: Roles only writes activities for empty roles, Competencies maps
    only unmapped activities (no call when all are mapped), Ladders writes only missing ladders. Every other
    document stays listed (only an older dictionary is replaced), so the feedback agent can still pick rows from them. `parsed.counts`: roles, activities, postings, mapped, competencies,
    ladders, sources. A file with no Role–Activity sheet is refused (`SHEET_NOT_RECOGNISED`: upload it as a
    Competency sheet).
  - **Answer `201`:** `{ document, frac }`, the FRAC after the import.
  - A sheet replaces that part of the FRAC, saves a version first, and sets `uploads[kind]`. A Roles or Competencies
    sheet uploaded after a dictionary clears `uploads.dictionary`.
  - **Errors:** `FILE_REQUIRED`, `FILE_TYPE_NOT_ALLOWED`, `FILE_UNREADABLE`, `SHEET_NOT_RECOGNISED`, `TOO_MANY_DOCUMENTS`, `BRIEF_LOCKED`, `JOB_RUNNING`.
- **`DELETE /v1/fracs/:id/documents/:documentId`:** `{ frac }`. For a sheet, the content stays and `uploads[kind]` is cleared, so the step uses the AI again. For a dictionary, each `uploads` entry still naming it is cleared.
- **`POST /v1/fracs/:id/documents/:documentId/apply` (27):** puts a sheet's rows back on the FRAC over edits made
  since the upload (the "Re-apply sheet" control). A version "Before re-applying the … sheet" is saved first.
  - **Answer `200`:** `{ frac }`.
  - Sheets keep their rows in `parsed` (`roles` and `postings`, `competencies`, or `sources`) from 13 Nov 2026; a
    dictionary keeps all of them and its code `prefix`.
  - **Errors:** `NOT_FOUND`, `SHEET_NOT_STORED` (a brief document, or a sheet uploaded before rows were kept), `JOB_RUNNING`.

### 28. `POST /v1/fracs/:id/roles/verify` — verify the roles with the agent

- **When:** "Check roles against the job description" on the Roles tab, once a Roles sheet is in.
- **What it does:** one complex-tier AI call (task `verify-roles`, no web search) checks the roles and activities
  against the brief documents and the research, and lists problems: duties no activity covers, activities outside
  what the position may do, posting Yes/No that look wrong, duplicates and unclear activities. Nothing on the FRAC
  changes except `rolesCheck`.
- **Answer `202`:** `{ jobId }`. When the job is done, the FRAC has
  `rolesCheck: { at, summary, findings: [{ kind, role, activity, note, suggestion }] }`. It is out of date when
  `changedAt.roles` is later than `rolesCheck.at`.
- **Errors:** `STEP_NOT_READY` (no activities, or neither research nor a job description), `JOB_RUNNING`.
- **Cost:** about $0.03–0.06 per check on `claude`.

### 29. `GET /v1/fracs/:id/rule-checks` — quick checks while the FRAC is built

- **When:** the portal calls it after the FRAC loads, after each upload, re-apply, step and autosave, and shows the
  results at the top of the Roles, Competencies and Level ladders tabs.
- **Answer `200`:** `{ "checks": [{ check, sev, title, detail, fix, refs, tab }] }`, worst first. `tab` is `roles`,
  `competencies` or `ladders`.
- **What it runs:** the expert check's rule-based Bloom's verbs and FRAC structure checks (`computeChecks`), on the
  FRAC as saved. No AI, nothing stored. A tab's findings appear only once that part exists (activities, competencies,
  a ladder). `QUICK_CHECKS` in `frac.service.ts` lists the rule groups; add `ladder`, `context` or `coverage` to run more.
- **Uploads:** each roles and competencies sheet also gets these rule findings at upload, in `parsed.checks`
  (findings naming the sheet's codes; coverage on the competency sheet).

### 30. `POST /v1/fracs/:id/fixes/outdated` — replace an outdated name

- **When:** kept for API callers. Since 16 Nov 2026 the portal fixes outdated names through #31, with the agent.
- **Body:** `{ "title": "Outdated reference: VHND / Village Health and Nutrition Day" }`, the finding's title.
- **What it does:** swaps the outdated name for the current one (from `config/outdated.json`, a trailing year note
  dropped) in activities and in competency names, descriptions and ladders, the same texts the check reads. Saves a
  version "Before replacing …" first and marks the expert check out of date. No AI.
- **Answer `200`:** `{ frac, replaced }`, how many places changed (0 leaves the FRAC as it was).
- **Errors:** `NOT_FOUND` (no outdated pattern with that title, or not your FRAC), `NOT_REPLACEABLE`, `VALIDATION_FAILED`.

### 31. `POST /v1/fracs/:id/fixes/all` — fix all expert-check findings

- **When:** "Fix all findings" on the expert check (every open finding), or "Fix with the agent" on one finding.
- **Body:** `{ "titles"?: string[], "guidance"?: string }`. The finding titles to fix; leave it out to fix every open
  finding. `guidance` (≤5,000 characters, the Expert check tab's box) goes to the fix and ladder calls only; the expert
  check that follows never sees it.
- **What it does:** one `fix-all` job. It saves a version "Before Fix all findings" (or "Before Fix: …") first, then
  works in two parts, both with the agent:
  1. content findings (coverage, structure, state fit, outdated names, anything else): one complex-tier `fix-findings`
     call returns edits. The service applies them only to codes that exist:
     - rewritten activity texts;
     - changes to named competencies (label, description, type, area);
     - up to `FIX_ALL_MAX_NEW_COMPETENCIES` (5) new competencies, with the activities they cover relinked at the
       given level;
     - a `skipped` list for findings the agent cannot fix without inventing facts;
  2. ladders: one ladders run for the competencies that ladder findings and outdated names name, plus every
     competency part 1 added.
- **At the end:** it saves a version "Fix all findings", then re-runs the expert check in the same job (a version
  "Expert check" and a review record, as #11). `frac.lastFix` (`at`, `total`, `fixed`, `skipped`) counts as fixed the
  findings the new check no longer raises.
- **Answer `202`:** `{ jobId }`. Poll `GET /v1/jobs/:id`.
- **Errors:** `STEP_NOT_READY` 409 (no expert check, or none of the named findings is open), `JOB_RUNNING` 409,
  `NOT_FOUND`, `VALIDATION_FAILED`.
- **Cost:** about $0.02–0.05 for the content call, plus about $0.011 per competency for ladders, plus the expert check (about $0.05–0.16; unchanged competencies reuse stored answers).

### 32. `DELETE /v1/fracs/:id` — delete a FRAC

- **When:** Delete on a FRAC in My FRACs, after an inline confirm.
- **What it does:** deletes the FRAC with its versions and documents. Its reviews stay, with `frac_id` cleared.
- **Answer `204`.** Errors: `NOT_FOUND` (not yours), `JOB_RUNNING` 409 (a step or check is running on it).
- Versions are also capped: each FRAC keeps the newest `VERSIONS_MAX_PER_FRAC` (50), the oldest dropped as new ones
  are saved.

### 26. `GET /v1/templates/:kind` — upload templates

- **When:** "Download template" next to any upload slot.
- **Answer:**
  - `roles`, `competencies`, `sources`: an .xlsx with the sheet layout, an example and an "Instructions" sheet;
  - `dictionary`: one .xlsx with the FRAC (roles, activities and a Competency mapping column), Competencies and
    Sources sheets, and one "Instructions" sheet;
  - `brief`: a text guide to what a job description should contain.
- The layouts are the Creator's own Excel download, so a downloaded FRAC re-imports.

### 33–35. Reports: FRACs, AI use, cost and limits (Dec 2026)

- **When:** the Reports tab. These are the only endpoints that answer with **every user's** data. The service does not
  check roles; the uiproxy does (`/protected/v8/fracStudio/reports/*`, role `FRAC_AI_REPORTS`).
- **`GET /v1/reports/usage`** query, all optional: `from`, `to` (`YYYY-MM-DD`, IST days, inclusive), `user`, `state`,
  `cadre`, `estimates=true` (count mock and free-tier runs, left out by default). Answer: `totals`, `limits`, `byDay`,
  `byStep`, `byUser`, `byModel`, `fracs`, `reviews` and the filter `options`. `limits` ignores the filters.
- **Deleted FRACs** stay in `fracs` with `deleted: true`, their name and their cost.
- **`.../export.xlsx`** takes the same query.
- **`GET /v1/reports/fracs/:id`**: one FRAC's runs, saved versions, feedback and uploads over its whole life, without
  its content. `sample: true` marks mock runs; they are not in the cost totals.
- Costs are calculated per call from tokens at the profile's list prices. The bill is in the Claude Console.
- Shapes: `src/models/usage-report.model.ts`.

---

## 4. Which endpoint the portal calls, step by step

| User action | Calls |
| --- | --- |
| Open FRAC Studio | `GET /v1/fracs`, `GET /v1/frac-reviews` |
| Type the position on the brief | `GET /v1/fracs/match`; if no match, the entity API's position search and hierarchy |
| Fill the brief, continue | `POST /v1/fracs` (with `seed` when a match is ticked), then `POST …/documents` per attached file |
| Upload a standard sheet / Download template | `POST /v1/fracs/:id/documents` / `GET /v1/templates/:kind` |
| Type anywhere | `PATCH /v1/fracs/:id` (autosave) |
| Research the job / Revise | `POST …/steps/research` → poll `GET /v1/jobs/:id` → `GET /v1/fracs/:id` |
| Build roles and activities | `POST …/steps/roles` → poll → reload |
| Derive competencies | `POST …/steps/competencies` → poll → reload |
| Write ladders / Rewrite all / Revise {code} | `POST …/steps/ladders` (with `codes` for one or a few) → poll → reload |
| Run expert check | `POST …/steps/check` → poll → reload |
| Fix these competencies (on a finding) | `POST …/steps/ladders` with the cited `codes` and the finding as `feedback` |
| Download Excel | `GET …/export.xlsx` |
| History / Restore | `GET …/versions`, `POST …/versions/:versionId/restore` |
| Upload a workbook | `POST /v1/frac-reviews` → poll (unless `fromCache`) → `GET /v1/frac-reviews/:id` |
| Run a fresh review | `POST /v1/frac-reviews/:id/rerun` → poll → reload |
| Open in Creator | `POST /v1/frac-reviews/:id/open-in-creator` → `GET /v1/fracs/:id` |

---

## 5. AI calls

### How every AI call works

All of them go through one function, `askModel` (`src/services/ai/ask-model.ts`), to the provider that
`AI_PROVIDER` names (`config/ai-providers.json`):

1. The prompt is built in `src/services/ai/prompts.ts`: the persona (Kaushal, Vidya, or both), the brief, the
   cadre's scope, the Reviewer's rules (`reviewGuard`: scope acts and outdated names), METHOD, the step's input, and
   the team's feedback on a revise.
2. The call goes out with the task's **tier**. The complex tier uses the profile's stronger model and higher thinking;
   the default tier the cheaper one. On `claude-mixed`: complex is Sonnet 5.5 (high effort), default is Haiku 5.5
   (medium).
3. Claude answers in a fixed JSON shape (structured output) for every task except research, which uses web search.
   The answer is checked against the task's schema (`src/services/ai/schemas.ts`). A wrong shape is retried once
   (`LLM_INVALID_RETRIES`); a second failure ends the job with `AI_OUTPUT_INVALID`.
4. Network and rate-limit errors are retried up to 3 times (`LLM_RETRIES`), each call with a 10-minute timeout.
5. Tokens, thinking tokens, web searches, cost and time are recorded per call in `ai_calls` and added to the job's
   `usage`, even when the answer is rejected. No prompt or answer text is stored.
6. Batched tasks run `AI_BATCH_PARALLEL` (6) calls at once (the review checklist: `REVIEW_BATCH_PARALLEL`, 6); an optional `maxConcurrent` in the profile caps calls
   across all jobs.

### The eight AI tasks

| Task | Started by | Persona | Tier | Calls | Input | Answer (schema) |
| --- | --- | --- | --- | --- | --- | --- |
| `research` | #7 | Kaushal | complex | 1 | Brief, scope note; on revise the previous research and feedback | `cadreFull`, `codePrefix`, `postings[]`, `summary`, `sources[]`, `authorised[]`, `notAuthorised[]`, `stateContext[]`, `assumptions[]`, `verify[]` |
| `roles` | #8 | Kaushal | complex | 1 | Brief, research, target role count | `roles: [{ title, source }]` (at least 1) |
| `activities` | #8, after roles | Kaushal | default | one per 4 roles (`AI_BATCH_SIZE`) | Those roles, postings, target activities per role | `roles: [{ code, activities: [{ text, postings, source, tier }] }]` |
| `competencies` | #9 | Kaushal | complex | 1 | Every activity, target competency count, codes already used | `competencies: [{ code, label, description, type, area, kcm }]`, `mapping: [{ a, c, l(1–5) }]` |
| `mapping` | #9 when a Competencies sheet is in use | Kaushal | default | 1 | Every activity and the sheet's competencies (fixed) | `mapping: [{ a, c, l(1–5) }]` |
| `ladders` | #10, and "Fix these competencies" | Kaushal and Vidya | default | one per 4 competencies | Those competencies, research, feedback | `ladders: [{ code, levels: [{ label, desc }] ×5 }]` |
| `review-competencies` | #11, #15, #20 | Vidya | complex | one per 6 competencies (`REVIEW_BATCH_SIZE`) | Cadre, state, those competencies, the rule-based scope hits ("do NOT repeat") | `items: [{ code, scope: [{ quote, act, basis }], accuracy: [{ quote, issue, correct }] }]` |
| `review-state` | #11, #15, #20 | Vidya | complex | 1, skipped for national, blank or "India" | Cadre, state, the competencies | `items: [{ category, item, refs[] }]`, at most 6 |

### Fewer calls with documents or a match (Nov 2026)

| Given | Step | Calls instead |
| --- | --- | --- |
| Brief document | research | Same call, document text in the prompt, 1 web search instead of 3 |
| Sources sheet | research | Same call, no web search, no sources in the answer |
| Roles sheet or matched position, every role with activities | roles | **None** |
| …some roles without activities | roles | Activity batches for those roles only, no roles call |
| Competencies sheet | competencies | One `mapping` call instead of `competencies` |
| Competencies sheet with all 5 levels | ladders | Only competencies without a ladder |

Research also returns `citations` from Claude's web search: the pages it opened. The prompt tells the agent to open
the JD and main guidelines with the search and to give each source the address it opened. `source-links.ts` keeps a
source's `url` only when it is a searched page whose title matches the source by more than 60% (`SOURCE_LINK_MIN_MATCH`), or an address on `RESEARCH_SEARCH_DOMAINS` or `SOURCE_LINK_DOMAINS`
that answers a quick check (`SOURCE_LINK_CHECK_TIMEOUT_MS`, at most `SOURCE_LINK_MAX_CHECKS` per run); a source with
no link is matched to a searched page by title. Cost effect of all of this: `docs/COST_IMPACT_REVIEW_DECISIONS.md`.

### What happens to each answer

- **research:** prefix and postings cleaned (see #7–10). Runs Claude's web search limited to `nhm.gov.in`,
  `mohfw.gov.in`, `igotkarmayogi.gov.in`, `cbc.gov.in`, up to `RESEARCH_SEARCH_MAX_USES` (3) searches.
- **roles + activities:** progress "x of y roles"; codes renumbered across the whole FRAC.
- **competencies:** a mapping that names a competency not in the answer fails the step (`AI_OUTPUT_INVALID`) and
  nothing is saved.
- **ladders:** each ladder must have exactly 5 levels. Ladders for codes outside the batch are dropped; a code the
  model skipped keeps its old ladder. Progress "x of y competencies"; a failure part-way keeps finished batches.
- **review-competencies:** a flag is dropped when its quote is under 4 words (`REVIEW_MIN_QUOTE_WORDS`), is not found
  in that competency's text, or is already covered by a rule (an outdated name, a ladder rule, or a scope hit at the
  same code and level). What's left becomes at most 3 findings with fixed titles. Identical inputs reuse the stored
  answer (`review_answer_cache`, `REVIEW_REUSE_ANSWERS`); a fresh review skips the cache.
- **review-state:** becomes the "Does not reflect {state}" finding (minor).
- **The verdict and triage are never written by the AI.** Code computes them from the findings
  (`src/services/review-engine/report.ts`).

### Measured cost of one complete FRAC (Claude, 6 Nov 2026)

ANM · Arunachal Pradesh · standard (12 roles, 72 activities, 32 competencies), `claude` profile (Sonnet on both
tiers), from `reports/fracs/frac-e5dd92cd-cost.md`:

| Step | Calls | Tokens in | Tokens out | Cost | Wall time |
| --- | --- | --- | --- | --- | --- |
| Research | 1 | 16,909 | 9,525 | $0.13 | 76 s |
| Roles and activities | 4 | 15,036 | 10,077 | $0.13 | 30 s |
| Competencies | 1 | 6,350 | 10,090 | $0.11 | 63 s |
| Level ladders | 8 | 37,383 | 23,269 | $0.31 | 44 s |
| Expert check | 7 | 48,957 | 6,534 | $0.16 | 24 s |
| **Total** | **21** | **124,635** | **59,495** | **$0.84** | about 4 min |

A Staff Nurse FRAC (`7f33b6e8`) cost $0.86 for 21 calls. `claude-mixed` moves activities and ladders to Haiku, which
cut the ladders step to well under a cent in a test (4 ladders for $0.004). Reports: `npm run ai:report`,
`npm run ai:report:daily`, `npm run review:report -- <id>`.

---

## 6. Error codes

| Code | HTTP / where | Meaning and what to do |
| --- | --- | --- |
| `NOT_FROM_PROXY` | 401 | Missing or wrong `x-service-key`: the call didn't come through the uiproxy, or the two keys differ |
| `NOT_SIGNED_IN` | 401 | No `x-user-id` header: the call didn't come through the uiproxy |
| `RATE_LIMITED` | 429 | Too many requests (or uploads) from this user in a minute; wait the `Retry-After` seconds |
| `FILE_TOO_COMPLEX` | 400 | An upload would unpack too far, has too many parts, or takes too long to read; save it again as a plain file |
| `NOT_FOUND` | 404 | No such FRAC, review, job or step, or it belongs to another user |
| `BRIEF_LOCKED` | 409 | The brief can't change once research exists; start a new FRAC |
| `STEP_NOT_READY` | 409 | An earlier step is missing |
| `JOB_RUNNING` | 409 | A step, check or review re-run is already running on this target; `details.jobId` names it |
| `TOO_MANY_JOBS` | 429 | The user already has `JOB_MAX_ACTIVE_PER_USER` (2) steps or checks running; wait for one to finish |
| `MONTHLY_LIMIT_REACHED` | 429 | Every user's billed AI spend this month (IST) reached `JOB_MONTHLY_BUDGET_USD` ($100); no new step starts for anyone until the 1st or until the limit is raised |
| `DAILY_LIMIT_REACHED` | 429 | The user's billed AI spend over the last 24 hours reached `JOB_DAILY_BUDGET_PER_USER_USD` ($10); estimates never count |
| `NO_COMPETENCIES` | 400 | The expert check needs at least one competency |
| `FILE_REQUIRED`, `FILE_TYPE_NOT_ALLOWED` | 400 | Upload one file as `file`: `.xlsx` for a review; for documents PDF/DOCX/TXT (brief) or .xlsx/.csv (sheets) |
| `FILE_UNREADABLE` | 400 | The file could not be read, or a PDF has no text layer |
| `SHEET_NOT_RECOGNISED` | 400 | A standard sheet without the expected header row; download the template |
| `TOO_MANY_DOCUMENTS` | 400 | Already 3 brief documents on this FRAC |
| `NOT_REPLACEABLE` | 400 | "Replace with …" on an outdated-name finding that needs content added (e.g. the Labour Care Guide); fix it by hand |
| `SHEET_NOT_STORED` | 409 | Re-apply on a brief document, or a sheet uploaded before its rows were kept; upload the sheet again |
| `PAYLOAD_TOO_LARGE` | 413 | File over 15 MB or body over 5 MB |
| `AI_OUTPUT_INVALID` | job | The answer had the wrong shape twice; nothing from that call is saved. Run again |
| `AI_OUTPUT_TRUNCATED` | job | The answer was cut off; use a smaller size or fewer competencies |
| `AI_REFUSED` | job | The model declined; rephrase the brief or feedback |
| `AI_AUTH` | job | Bad or missing API key |
| `AI_BUSY` | job | Rate limit or used-up quota |
| `AI_UNAVAILABLE` | job | The provider is overloaded (503/504); the message names the model and status |
| `AI_REQUEST_REJECTED` | job | The provider rejected the request (e.g. unknown model) |
| `AI_BUDGET_EXCEEDED` | job | The step reached its spending limit (`JOB_MAX_COST_USD`, default $3; estimates never count). Finished batches are saved; run it again to continue |
| `JOB_INTERRUPTED` | job | The service restarted or the job went silent for 15 minutes; run it again |
| `JOB_FAILED` | job | Any other failure; the server log has the request and job id |

---

## 7. What to improve and update

Ordered by value. Items marked **bug** cause wrong behaviour today; the rest save cost or time, or make the API
easier to use.

### API

| # | Change | Why | Where |
| --- | --- | --- | --- |
| A1 | ✅ Done 9 Nov: refuse a second job on the same FRAC while one runs (`409 JOB_RUNNING`, returning the running `jobId`) | Today nothing stops it: a double click, or "Revise" pressed during a running step, starts two jobs that both write the FRAC and both bill | `FracService.startStep` / `startCheck`, check `jobs` for `queued`/`running` with that `target_id` |
| A2 | Optimistic locking on `PATCH` (send `updatedAt`, answer `409 STALE` if it changed) | Two tabs, or two people with the same login, overwrite each other's edits without warning | `frac.service.patch`, portal `patchFrac` |
| A3 | Paging on `GET /v1/fracs`, `/v1/frac-reviews` and `/versions` (`?limit&cursor`) | Lists return everything; slow once a user has many FRACs or versions | repositories `list*` |
| A4 | Return the job in the `202` answer (`{ jobId, job }`) | Saves the first poll and shows the starting message at once | `JobRunner.start` |
| A5 | Push progress instead of polling (Server-Sent Events on `GET /v1/jobs/:id/events`) | Polling every 2 s makes about 120 requests for a 4-minute FRAC; needs the uiproxy to pass streams through | new route, uiproxy, portal |
| A6 | `DELETE /v1/fracs/:id` and `DELETE /v1/frac-reviews/:id` | No way to remove test or abandoned FRACs from My FRACs | routes, repositories |
| A7 | An OpenAPI file (`docs/openapi.yaml`) generated from the Zod schemas | The portal types and this document are kept in step by hand | `zod-to-openapi` |
| A8 | Put `x-request-id` in error answers | The user can quote it, and support finds the log line at once | `errorHandler` |
| A9 | Mark `GET /v1/info` with the build version and git sha | Confirms which build is deployed during testing | `routes/index.ts` |

### AI calls

| # | Change | Why | Where |
| --- | --- | --- | --- |
| B1 | Prompt caching, only with the first batch sent alone | Measured 9 Nov: the shared prompt start is about 3,000 tokens (ladders, activities). Batches start together, so with caching as is every call misses and pays the 1.25x write price: cost goes up. It pays only if one batch goes first and the rest follow, which saves about $0.04 per FRAC and adds one call's wait to ladders and activities. Low value; not done | `providers/text/claude.ts`, `services/ai/batching.ts` |
| B2 | Switch the default profile to `claude-mixed` after a quality comparison | Activities and ladders on Haiku cost about a twentieth as much. Known risk: the MgSO4 slip persisted on Haiku ladders, so compare on the expert check first | `config/service.json` `AI_PROVIDER` |
| B3 | Find out why research made 0 web searches in the Claude run | The research step is meant to cite government sources; without search it relies on the model's memory | `claude.ts` web search tool, research prompt |
| B4 | Effort comparison: run the same FRAC on `claude` and `claude-fast` | Thinking is 51% of competencies output and 75% of the expert check; lower effort may give the same quality faster and cheaper | `npm run ai:report` on both runs |
| B5 | ✅ Done 9 Nov (per job): a job stops with `AI_BUDGET_EXCEEDED` once its billed spend reaches `JOB_MAX_COST_USD` ($3). Per user (16 Nov): at most `JOB_MAX_ACTIVE_PER_USER` (2) jobs at once and `JOB_DAILY_BUDGET_PER_USER_USD` ($10) of billed spend per 24 hours (429 `TOO_MANY_JOBS` / `DAILY_LIMIT_REACHED`); the daily report still warns at `REPORT_DAILY_BUDGET_USD` | A runaway or a large "full" FRAC cannot run up an unexpected bill | `JobRunner` |
| B6 | Message Batches API for the expert check and "Rewrite all ladders" | 50% cheaper for work the user doesn't watch live; the trade-off is minutes-to-hours latency, so only for background runs | new provider method |
| B7 | Write ladders only for changed competencies after a competencies revise, and say so in the progress | Already true for unchanged code and label; make the saving visible ("8 of 32 need new ladders") | `ladders.step.ts`, job message |
| B8 | Build the "already checked in code" sentence of the review prompt from `config/outdated.json` | It lists the outdated names by hand, so a new entry in the file doesn't reach Vidya's prompt | `prompts.ts` `CODE_CHECKS` |
| B9 | Validate `config/outdated.json` and `review-rules.json` with Zod at startup and in `config:check` | A typo in a reviewer-edited file silently drops a condition or fails the review job | `config/outdated.ts`, `tools/ops/check-config.ts` |
| B10 | Scope rule tables for Staff Nurse, GNM and CHO | The nurse family gets no scope checks or scope guidance in the prompts today | `config/review-rules.json`, with the clinical team |
| B11 | Store a hash of each prompt template version in `ai_calls` | Lets the reports compare cost and quality before and after a prompt change | `ask-model.ts`, migration 009 |

### Housekeeping

- Fix the flaky workbook-reader "History" sheet test (blocker B-6 in `docs/releases/AI_SERVICE_TRACKER.md`).
- Bring the shared Claude Doc "FRAC Studio: how each step works" in step with `docs/FRAC_STUDIO_GUIDE.md`.
- Keep this file in step when a route, body field or AI task changes; it is checked by hand today (see A7).
