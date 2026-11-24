# State context packs

One file per state, named after the state in lower case with dashes: `karnataka.json`, `madhya-pradesh.json`,
`uttar-pradesh.json`. FRAC Studio reads the pack for a FRAC's state in:

- **Research and the Creator steps:** the FRAC uses these names exactly, with their sources, instead of leaving
  state schemes out or marking them "verify".
- **Fix all:** "Does not reflect <state>" findings can be fixed with these names instead of being skipped.
- **Expert check:** a listed scheme is not flagged as wrong, and state-fit gaps point at listed items.

The file is read on every call, so an edit applies to the next run without a restart or deploy. A file that is not
valid JSON, or uses an unknown category, fails the run with an error, so a typo does not go unnoticed.

## Only verified entries are used

An entry is used only when **`verified` is `true`** and it has a **`source.title`**. Leave `verified: false` on
anything not yet checked against its source; the agent never sees it. Set `reviewedBy` and `updated` when you sign
off a change.

## Entry fields

| Field | Required | What to write |
|---|---|---|
| `category` | yes | One of: `Disease burden`, `Delivery and referral`, `Language and culture`, `State schemes`, `Geography and access` |
| `name` | yes | The current official name, as the worker would use it (e.g. the scheme name) |
| `detail` | no | One or two sentences: what it is, and what this cadre does with it |
| `appliesTo` | no | Cadres it applies to, e.g. `["ASHA", "ANM"]`. Empty means every cadre. Family names work: `asha`, `anm`, `cho`, `nurse` |
| `source` | yes for use | `title` (required), `issuer`, `year`, `url`: the order, guideline or official page it comes from |
| `verified` | yes | `true` once checked against the source by the clinical team |

Start a new state from `_template.json`. Keep entries to what a FRAC needs: names a worker must know and act on,
not general information about the state.

## Cost

A pack adds its entries to the prompts of research, competencies, roles, activities, ladders, Fix all and the
expert check. About 30 short entries add roughly 1,000 tokens per call. The activities and ladder batches read them
from the prompt cache after the first batch.
