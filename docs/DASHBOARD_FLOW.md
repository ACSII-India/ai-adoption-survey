# How the AI Competency dashboard is built

**Reconfigured 5 December 2026.** This records what changed, why, and how to
run the next cycle. Written for whoever runs the quarter after this one.

---

## 1. What the dashboard actually is

A static page in the other repository, `mis-dashboard/ai-competency/`. No API,
no database. `ai-competency.js` fetches **one workbook** and parses it in the
browser with SheetJS, then draws everything with Chart.js:

    mis-dashboard/ai-competency/Inputs/AI_Adoption_Assessment.xlsx

That filename is hardcoded in the page. Everything a reader sees comes out of
that one file, so **producing the file correctly is the whole job**.

The page is **level-agnostic**. It reads the scale from the workbook's
`Level ladder` sheet and renders whatever it finds, provided the `Individual`
sheet carries an `L{n} in place` / `L{n} reached` column pair for every level
above the lowest. That is why this round could go from a 4-level dashboard to a
7-level one **without touching the page**.

---

## 2. What the old flow was

    Microsoft Forms
      -> Geeta's AI_Adoption_Response_Tracker_Updated.xlsx
      -> analyse-role-team.js                    (this repo)
      -> AI Adoption Assessment - Role, Individual, Project.xlsx
      -> renamed by hand to AI_Adoption_Assessment.xlsx
      -> dropped into mis-dashboard Inputs/
      -> committed to master, frontend image rebuilt

Objective questions only, **Levels 1 to 4**. `analyse-role-team.js` reads the
Level 5-7 answers and deliberately discards them; that was always a later
phase.

Two things about that flow were only ever in somebody's head, and both cost
time to rediscover:

- **Nothing in `mis-dashboard` points at the generator.** The workbook simply
  appeared in a gitignored folder, so it read as hand-maintained.
- **The rename step is a trap.** The generator's default `--out` is a file in
  `backup/` that is untracked and goes stale. In December it held a run with
  1,832 answer rows against the deployed file's 2,152. Generating with the
  default and renaming it across would have rolled the dashboard back by about
  320 answers, and the page would have rendered perfectly either way.

---

## 3. What the new flow is

The follow-up round is different in kind, not just in content. People already
assessed at Level 3 or 4 were invited to attempt Levels 5 to 7 by writing
**subjective examples**, which an evidence rubric judges. So:

- it covers **part** of the population, not all of it;
- the levels are **already decided** before this flow starts;
- most people on the dashboard must **not move at all**.

That makes it an overlay, not a rebuild:

    the survey app (tech-adoption.onrender.com)
      -> Download Excel file  ->  backup/render-results-latest.xlsx
      -> the assessment skill judges the examples        (unchanged, not ours)
      -> build_workbook.py   OVERLAYS it on the published workbook
      -> validate_workbook.py refuses the file if it is wrong
      -> straight into mis-dashboard Inputs/, no rename
      -> local container rebuilt, reviewed, then master + image for production

**Two generators now, for two different jobs.** `analyse-role-team.js` builds a
workbook from nothing for a whole population. `build_workbook.py` takes the
published workbook as a base and overlays an assessed round. Use the first to
start a cycle, the second to apply a round to what is already live.

### Where everything lives

All of it is in **this repository**, under
`.claude/skills/ai-competency-dashboard/`:

| File | Job |
|---|---|
| `SKILL.md` | the method, five stages |
| `contract.json` | the workbook interface, transcribed from `ai-competency.js` |
| `build_workbook.py` | stage 2, the overlay |
| `validate_workbook.py` | stage 3, the gate |
| `config.example.json` | everything that changes per cycle |
| `cycles/` | one kept config per quarter |

`mis-dashboard` keeps only the page and a README pointer. **To change what the
dashboard says, work here. To change how it looks, work there.** One file
crosses between them.

---

## 4. The rules this round runs on

### Who gets updated

Per person, in order:

1. on the dashboard at **Level 3 or 4** and has a submission -> take the new level
2. anybody else -> **keep exactly what is shown today**
3. submitted but not on the dashboard -> added

Rule 2 is the important one. The round invited people at Levels 3 and 4;
somebody at Level 1 was never asked, so their row must not move. That is what
makes the dashboard "the same, except where the new round says otherwise".

### What counts as a submission

The results file holds one row per **submission**, not per person, and people
retake. Reading it as a person list is wrong and silently so:

> On the December file, reading 105 rows as 105 people reported **10
> disqualified**. Joining to the `Responses` sheet on Submission ID, keeping
> only `Submitted`, and taking the **latest per person** gives **90 people and
> none disqualified** — because the admin had already deactivated the failed
> attempts and most of those people had refilled.

Ten people would have been removed from the dashboard who did not belong
anywhere near a removal list. `build_workbook.py` does the join and the
latest-per-person reduction itself; never shortcut it.

### Who sat the round, and the flag that says so

Rule 2 creates a reporting hole, and it is worth understanding before anybody
reads a number off the page.

`Responded` on the base workbook means **answered the first round**. The
overlay does not touch it. So on its own it cannot separate:

| | |
|---|---|
| someone shown at Level 4 because **this round confirmed it** with written evidence | |
| someone shown at Level 4 because **nobody asked them again** | |

On this cycle that was **20 people** - 16 at Level 4, 4 at Level 3 - out of the
106 who were invited. They are indistinguishable from confirmed Level 4s, and
they are the ones a manager most needs to find.

`build_workbook.py` therefore writes a second column, **`Advanced round`**
(Yes/No), set from whether the person has a submitted assessment in the source.
The page reads it if present and ignores it if absent, so an earlier cycle's
workbook still renders. Where it is present you get a chip on the person card,
an honest label under the date, a line of prose, a `Earlier round` option in
the status filter, and a column in the CSV export.

`Completed (UTC)` is rewritten for anyone this round assessed, so the date
under the label matches the round the label names.

**Disqualified people read as `No`**, because they carry no confirmed level and
never enter the merge. That is consistent with excluding them from the page,
but it does mean "No" covers two different situations: did not sit it, and sat
it and was disqualified. The admin AI check tab is where the second lives.

### Decisions taken 5 December, and why

| Decision | Setting |
|---|---|
| People who did not submit keep the level shown today | `non_submitters: keep_existing` |
| Disqualified people are not shown in the application; they stay in the admin AI check tab | `disqualified: exclude` |
| **Declines are shown as they are** | no `--floor` |
| Interns who submitted are added | 3 on this round |
| Who sat the round is recorded, not inferred | `Advanced round` column |

**On declines.** Fourteen people scored lower on the new round than the level
they are shown at. The round is a harder test — written evidence judged against
a rubric, rather than multiple choice — so the declines are real results, not
noise.

A `--floor` option exists that would suppress them, and it was considered and
**rejected**. The reason is worth recording, because it will come up again:
**these are the people who need to be worked on.** A dashboard that quietly
holds everyone at their best-ever level stops being a development tool and
becomes a scoreboard that only goes one way. The fourteen are the most useful
rows on the page.

What that costs, so nobody is surprised by it: these are named, visible
reductions on a page colleagues can open, and they include a reporting manager.
Expect to explain the instrument before you explain the numbers — the first
round asked people to rate themselves, this one asked them to show evidence,
and the gap between the two is the finding.

`--floor` remains available for a cycle where that trade-off lands differently.
Both sets of numbers are printed by every run, floored or not.

---

## 5. Running a cycle

```bash
S=~/PROJECTS/ai-adoption-survey/.claude/skills/ai-competency-dashboard
D=~/PROJECTS/mis-dashboard/ai-competency/Inputs/AI_Adoption_Assessment.xlsx

# 0. read the cycle first - it writes nothing and names everyone who moves
python3 $S/build_workbook.py --base "$D" \
    --source ~/PROJECTS/ai-adoption-survey/backup/render-results-latest.xlsx \
    --out "$D" --max-level 7 --dry-run

# 1. generate, straight to the live path. NEVER the default --out, then rename
python3 $S/build_workbook.py --base "$D" \
    --source ~/PROJECTS/ai-adoption-survey/backup/render-results-latest.xlsx \
    --out "$D" --max-level 7

# 2. the gate. Non-zero exit means do not publish
python3 $S/validate_workbook.py "$D" --expect-max-level 7
```

**`--base` must be the workbook currently published.** Re-running the overlay
on an already-overlaid file is wrong: the "Level 3 or 4" test then reads the
new levels rather than the published ones. Keep a copy before you start, or
take it from `master` in the other repository.

Then rebuild and **recreate** the local container — the image bakes the
workbook at build time, there is no live mount — look at the page, and only
then commit the workbook to `master` and rebuild the production image.

**Deploy the API before the UI.** nginx puts `/ai-competency/Inputs/` behind
`auth_request` -> `/api/auth/screen-access/AI_COMPETENCY`, and `auth_request`
treats any answer that is not 2xx/401/403 as a server error, so a UI-first
deploy makes the workbook 500 until the API lands.

### The validator is not optional

Three bands: the page's own column table, then what `buildModel()` demands
after that passes, then integrity the page never checks — duplicate people,
membership rows naming nobody, a `Level` the ladder never declared.

The third band is the reason it exists. The first two only repeat what the
browser would have said, in front of whoever opened the page. The third catches
workbooks that **render beautifully and are wrong**.

> **It checks duplicate emails as well as duplicate Employee IDs**, and the
> difference matters. The survey issues a provisional id — `PROB-ahon2` — to
> somebody who has no Employee ID on file, while the same person may already be
> on the dashboard under a real one, `ACSIN-038`. A generator matching on the id
> alone then writes **the same person twice, at two different levels**, with two
> ids that are each perfectly unique. That happened on this cycle, three times,
> and the id check saw nothing wrong. Email is the one key both sides agree on.
> `build_workbook.py` matches on it, and the validator refuses a file that
> still carries a duplicate.

---

## 6. What the page gained

One addition, and it is deliberately small: a **round medallion** under the
KPIs showing how many people are above Proficient, which opens a dialog
listing them.

It is not a list on the dashboard. The people above Level 4 are few — seven of
138 — and seven names sitting above the charts reads as a leaderboard rather
than as a finding. The medallion states that the group exists and how big it
is; seeing who is in it is a deliberate click. It hides itself entirely when
nobody in the current filter is above the threshold, which is also what happens
against every earlier cycle's workbook.

Threshold is `PROFICIENT_LEVEL + 1`, not a literal 5, so it follows the ladder
if the scale is re-cut.

---

## 7. Standing cautions

**PII.** The workbook names every assessed person with their level and score —
138 rows — and `mis-dashboard` is an Internal repository. The nginx gate
protects the URL, not the repository.

**Everything in `Inputs/` ships.** `.dockerignore` excludes nothing there and
the Dockerfile copies the folder wholesale, so any working copy or backup left
in it goes into the image behind the same gate. Clear it down to the one
workbook before building.

**The roster join is live.** `analyse-role-team.js` picks the newest published
`PMO_Mastersheet_<stamp>.xlsx`, so a rebuild also refreshes roster, project and
BU attribution. When presenting figures, separate what moved because people
were assessed from what moved because the roster did.
