---
name: ai-competency-dashboard
description: Build and publish the workbook the AI Competency dashboard reads, for any assessment cycle. Use when a new survey round has been assessed and the dashboard must be updated, when the dashboard shows stale or wrong figures, or when the input source for it changes. Covers the workbook contract, a validator that refuses a bad file, and the local and production publish steps.
---

# AI Competency dashboard — publishing a cycle

**This skill lives in `ai-adoption-survey`, beside the assessment data and the
generator, and writes its output into the `mis-dashboard` repository.** That
split is deliberate: everything that decides numbers is here, and the other
repository only receives a finished workbook and serves it. Paths below are
absolute for that reason.

Produces one answer — **what the dashboard shows** — by building one workbook
and refusing to publish it until it matches the page's contract.

**The page is not part of this.** `ai-competency.html/.css/.js` are static and
level-agnostic. They are not edited by a cycle, not redeployed by a cycle, and
a cycle that finds itself editing them has gone wrong. Everything the dashboard
shows comes from one file:

    ai-competency/Inputs/AI_Adoption_Assessment.xlsx

That filename is hardcoded in `ai-competency.js`. It does not change.

## The contract is the whole design

The page reads ten tabs and validates seven of them. That list is in
`contract.json` beside this file, transcribed from `ai-competency.js` so there
is one machine-readable copy and the validator cannot drift from the docs.

Two rules in it do the real work, and both are easy to miss:

**The ladder declares the levels.** `buildModel()` reads the `Level ladder`
sheet, takes the rows marked `All`, and derives the whole scale from them. The
page renders whatever it finds.

**Every level above the floor needs its own column pair on `Individual`** —
`L{n} in place` and `L{n} reached`. A missing pair is a hard error that stops
the page rendering at all.

Together these are why **extending the dashboard from 4 levels to 7 is a
workbook change and not a page change**. Add the ladder rows and the column
pairs and the page draws seven levels, with designed colours up to Level 7. Add
the ladder rows and forget the pairs and it draws nothing. That is the single
most likely way to break a cycle, so the validator checks it first.

## The stages

Five, and stage 3 is the one that cannot be skipped.

    STAGE 0  configure   copy config.example.json -> cycles/<cycle>.json
             One file per cycle, kept. A later question about how a quarter's
             numbers were produced is then answered by reading a file.

    STAGE 1  assess      NOT THIS SKILL
             The survey's own assessment skill judges the submissions and
             writes the results workbook. Levels, scores and the 4-check
             rubric are decided there. This skill NEVER re-scores anybody.

    STAGE 2  generate    build the workbook from the assessed results
             Write STRAIGHT to the output path in the config.

    STAGE 3  validate    validate_workbook.py <workbook> --contract contract.json
             Refuses the file rather than letting the browser discover it.
             Non-zero exit means do not publish. No exceptions.

    STAGE 4  publish     local first, always; production only after review

## Stage 0 — configure

Everything that changes between cycles lives in the config: which results file,
which rows count as submissions, what happens to people who did not submit,
where the workbook goes, and what the cycle is expected to produce.

**State the expectations before the run, not after.** `expect.people` and
`expect.max_level` are passed to the validator. A cycle that quietly loses
forty people or quietly stops at Level 4 then fails loudly instead of
publishing. Filling these in afterwards, to match whatever came out, converts a
check into a rubber stamp.

## Stage 1 — assessment is somebody else's job

The survey repository has its own assessment skill with the rule engine
(`RUBRIC.md`, `rules.json`) and the 4-check evidence rubric. It decides every
level, score and group figure.

**This skill consumes that output and never re-derives it.** If a level looks
wrong, the fix is in the rule engine or the evidence judging, not here. A
dashboard that quietly disagrees with the assessment it was built from is worse
than a dashboard that is a day out of date.

**Only submissions count.** The results file carries rows that are not
submissions — `Test`, `Inactive`, `Superseded`, `Reopened`. The config names
which statuses count and the rest must not reach the workbook. Measured on the
Dec 2026 cycle: 111 rows, of which **90 were `Submitted`** — 12 Inactive, 6
Test, 3 Superseded. Counting them all would have inflated the population by a
fifth.

## Stage 2 — generating

Two decisions shape the output, and both belong in the config rather than in
somebody's head.

**People who did not submit.** A round rarely covers everyone. Dec 2026: 138
people on the dashboard, 90 submissions. `keep_existing` leaves their earlier
result alone and nothing on the page changes for them; `mark_not_assessed`
makes the coverage gap visible. Neither is wrong, but note the trap in the
first: **once the ladder goes to 7, everyone stopping at 4 reads as stuck
rather than un-assessed.** Decide it, write it down, and say which was used
when the figures are presented.

**Disqualified people.** The rubric disqualifies a submission when one text is
reused across three or more questions, an example is copied from someone else,
or three or more examples are off-topic. Dec 2026 had **10**, each with a
recorded reason. They are not a level, and showing them as Level 0 states
something the assessment did not.

**Expect the headline to move for reasons that are not the assessment.** The
generator joins against the newest published `PMO_Mastersheet_<stamp>.xlsx`, so
roster, project and BU attribution refresh too. When the figures are presented,
separate the two: what moved because people were assessed, and what moved
because the roster did. Pin an exact sheet in the config when a cycle has to be
reproducible.

### ⚠ Never generate to the default path and rename

The generator's own default `--out` is a long-named file in the survey repo's
`backup/` folder. It is untracked and it goes stale. Measured Dec 2026: that
default held a run with **1,832 answer rows and 52 data-quality issues**, while
the file actually deployed had **2,152 and 43**. Generating with the default
and copying it across would have rolled the dashboard back by ~320 answers.

The page would have rendered perfectly. Nothing would have warned anyone.

Always pass the output path explicitly, as the config states it.

## Stage 3 — the validator, and why it exists

```bash
S=~/PROJECTS/ai-adoption-survey/.claude/skills/ai-competency-dashboard
D=~/PROJECTS/mis-dashboard/ai-competency/Inputs/AI_Adoption_Assessment.xlsx

# stage 2 - generate, straight to the live path (never the default --out)
python3 $S/build_workbook.py \
    --base "$D" \
    --source ~/PROJECTS/ai-adoption-survey/backup/render-results-latest.xlsx \
    --out "$D" --max-level 7

# stage 3 - the gate
python3 $S/validate_workbook.py "$D" --expect-max-level 7
```

Run `build_workbook.py --dry-run` first on any cycle you have not seen: it
reports the merge, names every person who moves, and writes nothing.

Three bands, in order:

| Band | What it catches |
|---|---|
| 1. sheets and columns | the page's own `REQUIRED` table |
| 2. dynamic rules | what `buildModel()` demands next — the ladder, the per-level column pairs, a stale `Gap to Level N` |
| 3. integrity | duplicate people, membership rows naming nobody, a `Level` the ladder never declared, somebody recorded at a level they are not marked as reaching |

**Band 3 is the reason to run this at all.** Bands 1 and 2 only tell you what
the browser would have told you anyway — in front of whoever opened the page.
Band 3 catches the workbooks that render beautifully and are wrong, which no
amount of looking at the dashboard will reveal.

Exit 2 means the workbook is not publishable. Fix it and run again. Do not
copy it into place "to see how it looks" — that is how a bad file reaches a
commit.

## Stage 4 — publishing

**Local first, every time.** The image bakes the workbook at build time; there
is no live mount, so editing the file on disk changes nothing until the
container is rebuilt **and recreated**. Look at the rendered page before
anything else happens.

**Then production**, and only after the page has been reviewed:

- the workbook must be committed on **`master`**. It is not on every branch —
  it arrived in a single commit, so a feature branch cut earlier does not carry
  it and `git ls-files` there will not find it. Check on the branch you are
  actually on.
- rebuild the frontend image.
- **deploy the API before the UI.** nginx puts `/ai-competency/Inputs/` behind
  `auth_request` → `/api/auth/screen-access/AI_COMPETENCY`, and `auth_request`
  treats any answer that is not 2xx/401/403 as a server error. A UI-first
  deploy makes the workbook 500 until the API lands. Blast radius is that one
  location, and it self-heals.

## Two standing cautions, every cycle

**PII.** The workbook names every assessed person with their level and score —
138 in Dec 2026 — and the repository is Internal. The nginx gate protects the
URL, not the repository. Raise it whenever repo visibility, offboarding or
data retention comes up.

**Everything in `Inputs/` ships.** `.dockerignore` excludes nothing there and
the Dockerfile copies the folder wholesale, so any working copy, tracker or
backup left in it goes into the image behind the same gate. Clear the folder
down to the one workbook before building.

## What is NOT in this skill

Two things a reader will reasonably expect to find here and will not.

**There are two generators, for two different jobs.** `analyse-role-team.js`
builds the workbook from scratch out of a Forms or tracker export - that is the
whole-population path, and it is Levels 1-4 only. `build_workbook.py` in this
folder takes an existing workbook as the BASE and overlays an assessed round on
top of it, which is what a follow-up round needs: most people were never
invited and must not move. Use the first to start a cycle from nothing, the
second to apply a round to what is already published.

**A highlight section on the page is a page change, not a cycle.** Calling out
the people who reached Levels 5-7 as named top performers means editing
`ai-competency.html` and `ai-competency.js`. Everything else here is
deliberately designed so a cycle never touches the page; this is the exception
and it is a one-off feature, done once and then inherited by every later cycle.
Treat it as its own piece of work with its own review, not as part of
publishing a quarter. Once it exists, `population.highlight_levels` in the
config is what each cycle tunes.

That ordering matters: build the feature once against the current data, see it
rendered, and only then let a cycle drive it. Building it at the same time as a
new data source means a problem in the result could be either, and you will
spend the time working out which.

## When the contract changes

If the page is ever changed to read a new column or a new sheet, change
`contract.json` in the same commit and raise its `version`. The validator is
only worth running while it describes the page that is actually deployed; a
contract that lags is a check that passes a workbook the dashboard will refuse.
