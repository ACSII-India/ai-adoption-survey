# Temporary settings: the round opened in December 2026

**These two settings are temporary. They are expected to be put back.**

Asked for by Satish Javalekar on 2 December 2026, for the follow-up round that
invites everyone already assessed at Level 3 or Level 4 to attempt Levels 5 to 7.

| Setting | Value for this round | Restore with |
|---|---|---|
| `CHECKIN_CODES` | `off` (the default in code) | `CHECKIN_CODES=on` |
| `CROSS_QUESTIONS` | `off` (the default in code) | `CROSS_QUESTIONS=on` |

Both default to **off** in `src/config.js`, so deploying this code is enough to
apply them and no dashboard change is needed on Render. Setting either variable
to `on` restores the original behaviour immediately, with no data migration.

The server prints a banner naming both at every start, so an environment that is
still running them cannot pass unnoticed.

## 1. Check-in codes are off

Nobody is asked for a per-person check-in code. An Employee ID that exists on
the employee list is enough to begin.

- `people.codeMode()` returns `"off"`, so the browser never renders the code box.
- `people.requiresCodeFor(p)` returns `false`, so neither the lookup gate
  (`src/server.js`, `/api/people/lookup`) nor the per-request identity check
  (`personFrom`) demands a code or the token that a successful code exchange issues.

**The stored code hashes are not deleted.** `codeSalt` and `codeHash` stay on
every person, so turning the setting back on restores the previous behaviour for
everyone at once. Codes do not need reissuing.

**Understand what this gives up.** The check-in code was the only thing stopping
one person from submitting as another, because an Employee ID is not a secret.
While this is off, a response is attributable only as far as the ID that was
typed. That is an accepted trade for a short, chased round; it is not a
reasonable standing posture. The rate limit and the employee-list check still
apply, so an ID that is not on the list is still refused and enumeration is
still slow.

## 2. The 10 shared cross-role questions are off

Only the 20 role questions are asked, and only those 20 are scored. The shared
cross-role set is withheld.

- `src/server.js` builds a `liveBank`, which is the question bank with
  `cross: []` and a `crossOff` marker, and uses it for the browser bootstrap
  (`/api/config`) and for scoring a new submission.
- `Scoring.questionsFor()` in `src/scoring.js` returns role questions alone when
  it sees `bank.crossOff`.
- The browser copy adapts on its own: it reports however many questions it is
  actually given, rather than the hard-coded "20 for the role and 10 shared".

### What was deliberately left alone

Anything that regenerates an **already submitted** result keeps using the full
30-question bank (`bank`, not `liveBank`). A result scored over 30 questions
therefore re-reports over 30 questions and does not move. Only submissions taken
while this setting is off are scored over 20.

This matters: dropping 10 questions changes the per-level denominators, so the
same answers can produce a different level. Mixing the two in one dataset
without knowing which is which would be a reporting error. The `Answered` column
on each response row records how many questions that submission actually used,
which is the reliable way to tell the two populations apart.

### Scope: why this is global rather than per role

The request was to withhold the shared questions for the roles on the Level 3
and Level 4 distribution list. That list was checked against the assessment
workbook: of its 106 people, 24 carry master-sheet titles that map to no
questionnaire at all ("Domain Lead", "Technical Lead II", "Architecture",
"Team Lead", and blanks). Scoping by role would have silently missed them and
served those people the old 30-question form.

The setting is therefore global for the duration of the round, which is also
what the covering email states ("The general questions that everyone answered
have been taken out"). The round is understood to be for the Level 3 and Level 4
cohort, so nobody else is expected to be taking it meanwhile.

## Putting it back

1. Set `CHECKIN_CODES=on` and `CROSS_QUESTIONS=on`, or revert the commit that
   introduced them.
2. Confirm the startup banner no longer appears.
3. Confirm `/api/config` reports `codeBox: true` and a `bank.cross` of 10.
4. No data migration is needed in either direction.
