#!/usr/bin/env python3
"""Merge an assessed survey round into the dashboard workbook.

Stage 2 of the skill. Takes the workbook the dashboard reads today as the BASE,
overlays the levels a new round confirmed, and writes a workbook carrying both.

THE MERGE RULE
--------------
Per person, in this order:

  * on the dashboard at Level 3 or 4 AND has a submission -> take the new level
  * anybody else                                          -> keep what is shown
  * submitted but not on the dashboard                    -> added (--add-new)

That is deliberately narrow. The round invited people already assessed at
Level 3 or 4; someone below that was never asked, so their row must not move.
Leaving them alone is what makes the dashboard "the same except where the new
round says otherwise".

WHAT COUNTS AS A SUBMISSION
---------------------------
The source carries one row per SUBMISSION, not per person, and people retake.
Reading it as a person list double-counts: on the Dec 2026 file that read 105
rows as 105 people and reported 10 disqualified, when the truth was 90 people
and none. So:

  * join Assessment to Responses on Submission ID and keep only `Submitted` -
    never Test, Inactive, Superseded or Reopened;
  * then keep the LATEST submission per person.

WHAT THE FLAG IS FOR
--------------------
`Responded` on the base workbook means "answered the FIRST round", and this
overlay leaves it alone. So it cannot tell you whether a person's level was
confirmed by this round or merely left where the earlier one put it. The
merge writes a second column, `Advanced round` (Yes/No), which can. The page
reads it if it is there and ignores it if it is not, so an earlier cycle's
workbook still renders.

NEVER RE-SCORES ANYBODY. Levels, scores and the evidence rubric are decided by
the survey's own assessment engine. This moves numbers from one workbook to
another and recomputes group rollups from them, nothing else.

USAGE
    python3 build_workbook.py --base <current.xlsx> --source <results.xlsx>
                              --out <workbook.xlsx> [--max-level 7]
                              [--floor] [--no-add-new] [--dry-run]

    --floor      a person can only move UP. Suppresses every decline.
                 Off by default: the round is a harder test than the one before
                 it, so declines are real results, and hiding them by default
                 would be a reporting decision taken by a script.
"""
from __future__ import annotations

import argparse
import re
import shutil
import sys
from collections import Counter, defaultdict
from pathlib import Path

try:
    import openpyxl
except ImportError:
    print("openpyxl is required: pip install openpyxl", file=sys.stderr)
    raise SystemExit(2) from None

#: "L5 (needs 2 of 4)" -> level 5, needs 2, of 4.
LCOL = re.compile(r"^L(\d+)\s*\(needs\s*(\d+)\s*of\s*(\d+)\)\s*$")
BAND = (3, 4)          #: the levels this round invited. Nobody else moves.


def tab(wb, name):
    rows = list(wb[name].iter_rows(values_only=True))
    hdr = [str(c).strip() if c is not None else "" for c in rows[0]]
    out = []
    for r in rows[1:]:
        if not any(v not in (None, "") for v in r):
            continue
        out.append({h: (r[i] if i < len(r) else None) for i, h in enumerate(hdr) if h})
    return hdr, out


def ival(v):
    try:
        f = float(str(v).strip())
        return int(f) if f == int(f) else None
    except (TypeError, ValueError):
        return None


def stamp(iso: str) -> str:
    """'2026-12-05T16:07:28.959Z' -> '2026-12-05 16:07', the base's own format."""
    t = str(iso or "").strip()
    return f"{t[:10]} {t[11:16]}" if len(t) >= 16 and t[10] in "T " else t


def read_source(path: Path) -> dict[str, dict]:
    """Latest SUBMITTED assessment per person."""
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    _, resp = tab(wb, "Responses")
    sid_key = next(k for k in resp[0] if "Submission ID" in k)
    status = {str(r[sid_key]): str(r.get("Status", "")) for r in resp if r.get(sid_key)}
    answered = {str(r[sid_key]): r.get("Answered") for r in resp if r.get(sid_key)}

    hdr, rows = tab(wb, "Assessment")
    pairs = {}                       # level -> (needs, of), per person
    for h in hdr:
        m = LCOL.match(h or "")
        if m:
            pairs.setdefault(int(m.group(1)), []).append((h, int(m.group(2)), int(m.group(3))))

    latest: dict[str, dict] = {}
    for r in rows:
        eid = str(r.get("Employee ID") or "").strip()
        if not eid:
            continue
        if status.get(str(r.get("Submission ID") or "")) != "Submitted":
            continue
        when = str(r.get("Submitted at (UTC)") or "")
        if eid in latest and when <= latest[eid]["_when"]:
            continue
        lv = ival(r.get("Confirmed level"))
        if lv is None:               # disqualified rows carry no level
            continue
        per = {}
        for level, cands in pairs.items():
            for col, need, of in cands:
                got = ival(r.get(col))
                if got is not None:  # the set that applies to this person's form
                    per[level] = (got, of, need)
                    break
        latest[eid] = {"_when": when, "level": lv, "name": str(r.get("Level name") or ""),
                       "flags": str(r.get("Flags") or "").strip(),
                       "answered": answered.get(str(r.get("Submission ID") or "")),
                       "score": r.get("Score"), "next": r.get("Next level"),
                       "person": str(r.get("Name") or ""), "role": str(r.get("Team role") or ""),
                       "email": str(r.get("Email") or "").strip().lower(),
                       "pairs": per}
    wb.close()
    return latest


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", type=Path, required=True)
    ap.add_argument("--source", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--max-level", type=int, default=7)
    ap.add_argument("--floor", action="store_true", help="suppress declines; people may only move up")
    ap.add_argument("--no-add-new", action="store_true", help="do not add submitters absent from the base")
    ap.add_argument("--roles-from", type=Path, default=None,
                    help="parent roster (PMO_Mastersheet_V5.xlsx) to re-derive Role group from")
    ap.add_argument("--take-new", default="",
                    help="comma-separated emails or Employee IDs of people BELOW the invited "
                         "band who sat the round anyway and whose assessed level should be "
                         "shown. Named one by one, never a blanket rule: the band exists so "
                         "that a round nobody asked you to sit cannot move your level.")
    ap.add_argument("--not-invited", default="",
                    help="comma-separated emails or Employee IDs who reached the invited "
                         "band only AFTER the advanced round went out, so the link never "
                         "reached them. Their `Advanced round` stays BLANK instead of "
                         "\"No\": they did not decline a round, they were never asked. "
                         "Named one by one, like --take-new.")
    ap.add_argument("--on-leave", default="",
                    help="comma-separated emails or Employee IDs of people who are away "
                         "and cannot respond (maternity, sabbatical, long sick leave). "
                         "They stay on the dashboard and in every count; they are only "
                         "kept off the chase list, because chasing them is wrong.")
    ap.add_argument("--dry-run", action="store_true", help="report the merge, write nothing")
    a = ap.parse_args()

    new = read_source(a.source)
    print(f"source : {len(new)} people with a submitted assessment")

    wb = openpyxl.load_workbook(a.base)
    ws = wb["Individual"]
    hdr = [str(c.value).strip() if c.value is not None else "" for c in ws[1]]
    col = {h: i + 1 for i, h in enumerate(hdr) if h}

    # ---- add the L{n} column pairs the contract needs -------------------
    names = {}                       # level -> level name, for the ladder
    for r in new.values():
        names.setdefault(r["level"], r["name"])
    base_levels = sorted({ival(ws.cell(x, col["Level"]).value) for x in range(2, ws.max_row + 1)}
                         - {None})
    top = max([a.max_level] + list(names) + base_levels)
    for lv in range(1, top + 1):
        for suffix in ("in place", "reached"):
            h = f"L{lv} {suffix}"
            if h not in col:
                ws.cell(1, ws.max_column + 1, h)
                col[h] = ws.max_column
                for x in range(2, ws.max_row + 1):      # blank, not a guess
                    ws.cell(x, col[h], "")

    # ---- the flag that separates this round from the one before ----------
    # `Responded` means "answered the FIRST round", and the overlay must not
    # touch it. Without a second flag, a person shown at Level 4 because this
    # round confirmed it with written evidence is indistinguishable from one
    # shown at Level 4 because nobody asked them again - and the second is the
    # person a manager needs to find.
    #
    # THREE STATES, not two, and the third is the one that matters:
    #
    #   Yes     sat the round
    #   No      was INVITED and did not sit it  -> level carried forward
    #   blank   was never invited               -> the round does not apply
    #
    # Two states put "did not submit the advanced round" on 27 people who were
    # never asked to. Somebody at Level 2 was outside the band by design, so
    # saying their level was not re-confirmed is noise about a test that was
    # never in play for them.
    ADV = "Advanced round"
    if ADV not in col:
        ws.cell(1, ws.max_column + 1, ADV)
        col[ADV] = ws.max_column
    for x in range(2, ws.max_row + 1):
        ws.cell(x, col[ADV], "")

    # ---- who is away, and so must not be chased --------------------------
    # Somebody on maternity leave has not "failed to respond"; they are not
    # there. They stay in the population and in every percentage - leaving
    # them out would quietly flatter the response rate - but the chase list
    # is a list of people to contact, and they do not belong on it.
    LEAVE = "On leave"
    away = {t.strip().lower() for t in (a.on_leave or "").split(",") if t.strip()}
    if LEAVE not in col:
        ws.cell(1, ws.max_column + 1, LEAVE)
        col[LEAVE] = ws.max_column
    marked = []
    for x in range(2, ws.max_row + 1):
        eid = str(ws.cell(x, col["Employee ID"]).value or "").strip()
        mail = str(ws.cell(x, col["Email"]).value or "").strip().lower() if "Email" in col else ""
        if away and (eid.lower() in away or mail in away):
            ws.cell(x, col[LEAVE], "Yes")
            marked.append(str(ws.cell(x, col["Name"]).value or eid))
        else:
            ws.cell(x, col[LEAVE], "")
    if away:
        known = set()
        for x in range(2, ws.max_row + 1):
            for c in ("Employee ID", "Email"):
                if c in col:
                    v = str(ws.cell(x, col[c]).value or "").strip().lower()
                    if v:
                        known.add(v)
        unmatched = sorted(away - known)
    else:
        unmatched = []
    if marked:
        print(f"  on leave, kept off the chase list: {len(marked)}")
        for nm in sorted(marked):
            print(f"      {nm}")
    if unmatched:
        # Naming somebody who is not on the dashboard is almost always a typo,
        # and a silent miss would leave them being chased anyway.
        print(f"  --on-leave named {len(unmatched)} nobody on the dashboard matches: "
              + ", ".join(unmatched))

    # ---- the merge -------------------------------------------------------
    # Employee ID alone is not an identity. The survey issues a provisional id
    # to anybody without one yet - PROB-ahon2 - while the same person may
    # already be on the dashboard under a real one. Matching on the id alone
    # added three duplicate rows on the Dec 2026 run: the same person twice,
    # once per identifier, at two different levels. Email is the one key both
    # sides agree on, so it is the fallback.
    by_email = {r["email"]: r for r in new.values() if r.get("email")}

    take_new = {t.strip().lower() for t in (a.take_new or "").split(",") if t.strip()}
    not_invited = {t.strip().lower() for t in (a.not_invited or "").split(",") if t.strip()}
    promotions = []
    moved, kept, updated, declines, took, uninvited = [], 0, 0, [], 0, []
    never_asked = []
    seen, matched_emails = set(), set()
    for x in range(2, ws.max_row + 1):
        eid = str(ws.cell(x, col["Employee ID"]).value or "").strip()
        if not eid:
            continue
        seen.add(eid)
        was = ival(ws.cell(x, col["Level"]).value)
        mail = str(ws.cell(x, col["Email"]).value or "").strip().lower() if "Email" in col else ""
        src = new.get(eid) or (by_email.get(mail) if mail else None)
        if src and src.get("email"):
            matched_emails.add(src["email"])
        # THE OVERLAY TOUCHES THE INVITED BAND AND NOBODY ELSE. The link went
        # to people at Level 3 and 4; anybody else was not eligible, so their
        # row stays exactly as the earlier round left it - level, score, date
        # and flags alike.
        #
        # A handful below the band submitted anyway. Writing their new date and
        # flags while holding their old level produced a card reading
        # "Advanced round, 4 December" above a Level 1 from 26 November: three
        # fields from the new round and the one that matters from the old. The
        # whole row is left alone instead, and they are reported by name.
        # Named on --take-new: outside the band, sat the round anyway, and we
        # have decided to show what it assessed. Balachander Srinivasalu was
        # the case that prompted this - a Competency Lead shown at Level 2
        # while holding written Level 4 evidence nobody was going to look at.
        promoted = src is not None and (eid.lower() in take_new or (mail and mail in take_new))
        if was not in BAND and not promoted:
            if src is not None:
                uninvited.append((eid, src["person"], was))
            kept += 1
            continue
        if src is None:
            # Invited, did not sit it. This is the only case the page calls
            # "carried forward", because it is the only one where a level was
            # put up for re-confirmation and did not get it.
            #
            # Unless they reached the band after the link went out. Somebody
            # whose Level 3 was recorded a week into the advanced round was
            # never sent it, so "did not sit it" would put them on a chase
            # list for a round nobody asked them to take, and inflate the
            # denominator of "x of 106" with people who never had the chance.
            if eid.lower() in not_invited or (mail and mail in not_invited):
                never_asked.append((eid, str(ws.cell(x, col["Name"]).value or ""), was))
                kept += 1
                continue
            ws.cell(x, col[ADV], "No")
            kept += 1
            continue
        if promoted and was not in BAND:
            # ADV stays BLANK. They sat it, but they were never invited, and
            # "103 of 106" counts the invited cohort's completion. Writing Yes
            # here would quietly add them to the denominator and make the
            # headline mean something else.
            promotions.append((eid, src["person"], was, src["level"]))
        else:
            ws.cell(x, col[ADV], "Yes")
            took += 1
        # Everything on the card that DESCRIBES THE SUBMISSION has to come from
        # the submission whose level is being shown, or the card contradicts
        # itself. `Flags` is the one that bit: a reviewer flag raised on the
        # first round sat beside a level the second round awarded, so somebody
        # whose new answers raised nothing at all still read as "Same answer
        # everywhere". It was wrong on 42 of the 91 people this round assessed.
        # Blank clears it, which is the point - a flag the new round did not
        # raise must not survive it.
        if "Flags" in col:
            ws.cell(x, col["Flags"], src["flags"])
        if "Questions answered" in col and src["answered"] is not None:
            ws.cell(x, col["Questions answered"], src["answered"])
        if "Completed (UTC)" in col and src["_when"]:
            ws.cell(x, col["Completed (UTC)"], stamp(src["_when"]))
        lv = src["level"]
        if a.floor and was is not None and lv < was:
            kept += 1
            declines.append((eid, src["person"], was, lv, "suppressed by --floor"))
            continue
        updated += 1
        if was is not None and lv != was:
            moved.append((eid, src["person"], was, lv))
            if lv < was:
                declines.append((eid, src["person"], was, lv, "applied"))
        ws.cell(x, col["Level"], lv)
        ws.cell(x, col["Level name"], src["name"])
        if src["score"] is not None:
            ws.cell(x, col["Score"], src["score"])
        if "Next level" in col:
            ws.cell(x, col["Next level"], src["next"])
        # "Gap to Level N" counts practices still missing for level N, and was
        # computed by the ROUND BEFORE this one. For anybody this round moved it
        # is now stale, and a stale gap reads as fact on the person card. Where
        # the new level settles it - at or above the target, the gap is zero -
        # say so; otherwise blank it, which the page renders as a dash. Blank is
        # honest about not knowing; the old number is not.
        for gcol in [h for h in col if re.fullmatch(r"Gap to Level \d+", h)]:
            target = int(gcol.rsplit(" ", 1)[1])
            ws.cell(x, col[gcol], 0 if lv >= target else "")
        for level, (got, of, need) in src["pairs"].items():
            if f"L{level} in place" in col:
                ws.cell(x, col[f"L{level} in place"], f"{got} of {of} (needs {need})")
                ws.cell(x, col[f"L{level} reached"], "Yes" if got >= need else "No")

    # ---- people the round assessed who are not on the dashboard ----------
    added = []
    if not a.no_add_new:
        for eid, src in sorted(new.items()):
            if eid in seen or (src.get("email") and src["email"] in matched_emails):
                continue
            x = ws.max_row + 1
            ws.cell(x, col["Employee ID"], eid)
            ws.cell(x, col["Name"], src["person"])
            ws.cell(x, col["Role group"], src["role"])
            ws.cell(x, col["Level"], src["level"])
            ws.cell(x, col["Level name"], src["name"])
            ws.cell(x, col["Score"], src["score"])
            if "Responded" in col:
                ws.cell(x, col["Responded"], "Yes")
            ws.cell(x, col[ADV], "Yes")
            if "Flags" in col:
                ws.cell(x, col["Flags"], src["flags"])
            if "Questions answered" in col and src["answered"] is not None:
                ws.cell(x, col["Questions answered"], src["answered"])
            if "Completed (UTC)" in col and src["_when"]:
                ws.cell(x, col["Completed (UTC)"], stamp(src["_when"]))
            for level, (got, of, need) in src["pairs"].items():
                if f"L{level} in place" in col:
                    ws.cell(x, col[f"L{level} in place"], f"{got} of {of} (needs {need})")
                    ws.cell(x, col[f"L{level} reached"], "Yes" if got >= need else "No")
            added.append((eid, src["person"], src["level"]))

    # Roster corrections BEFORE the rollups, so a person who moves group is
    # counted in the group they end up in.
    if a.roles_from:
        rg_moved, rg_held = resync_role_groups(wb, a.roles_from)
        print(f"  role group from roster : {len(rg_moved)} moved, {len(rg_held)} held back")
        for e, nm, cur, want, form in rg_moved:
            print(f"      {e:12}{nm:26}{cur} -> {want}")
        for e, nm, cur, want, form in rg_held:
            print(f"      HELD {e:7}{nm:26}{cur} (roster says {want}, but answered the {form} form)")

    # ---- rollups, recomputed from the merged Individual sheet -------------
    people = []
    for x in range(2, ws.max_row + 1):
        eid = str(ws.cell(x, col["Employee ID"]).value or "").strip()
        if not eid:
            continue
        people.append({
            "id": eid,
            "level": ival(ws.cell(x, col["Level"]).value),
            "score": ws.cell(x, col["Score"]).value,
            "role": str(ws.cell(x, col["Role group"]).value or ""),
            "bu": str(ws.cell(x, col["Business unit"]).value or "") if "Business unit" in col else "",
        })
    by_id = {p["id"]: p for p in people}
    ladder = {lv: names.get(lv, "") for lv in range(0, top + 1)}
    for x in range(2, wb["Level ladder"].max_row + 1):
        lv = ival(wb["Level ladder"].cell(x, 2).value)
        nm = wb["Level ladder"].cell(x, 3).value
        if lv is not None and not ladder.get(lv):
            ladder[lv] = str(nm or f"Level {lv}")
    for lv in ladder:
        ladder[lv] = ladder[lv] or f"Level {lv}"

    rewrite_ladder(wb, ladder, people, top)
    rewrite_group(wb, "Role", "Role group", lambda p: [p["role"]], people, top, ladder)
    rewrite_group(wb, "Business unit", "Business unit", lambda p: [p["bu"]], people, top, ladder)
    rewrite_membership(wb, by_id)
    rewrite_project_team(wb, by_id, top, ladder)

    invited_not_taken = sum(1 for x in range(2, ws.max_row + 1)
                            if str(ws.cell(x, col[ADV]).value or "") == "No")
    print(f"  took the advanced round: {took + len(added)}"
          f"  ({took} already on the base, {len(added)} new)")
    print(f"  invited, did not sit it: {invited_not_taken}  (level carried forward)")
    if promotions:
        print(f"  NOT INVITED, shown at the level the round assessed: {len(promotions)}"
              "  (--take-new; they stay OUT of the invited-cohort count)")
        for e, nm, lv, newlv in sorted(promotions, key=lambda u: str(u[1])):
            print(f"      {e:<12} {nm:<26} Level {lv} -> {newlv}")
    if never_asked:
        print(f"  in the band but never asked: {len(never_asked)}"
              "  (--not-invited; Advanced round left blank, not \"No\")")
        for e, nm, lv in never_asked:
            print(f"      {e:12}{nm:28}Level {lv}")
    if uninvited:
        print(f"  submitted but NOT INVITED: {len(uninvited)}  (row left untouched)")
        for e, nm, lv in sorted(uninvited, key=lambda u: -(u[2] or 0)):
            print(f"      {e:12}{nm:26}stays at Level {lv}")
    print(f"  updated from the round : {updated}")
    print(f"  kept as they are       : {kept}")
    print(f"  added (not on the base): {len(added)}  {[e for e, _, _ in added]}")
    print(f"  people who moved       : {len(moved)}  (up {sum(1 for m in moved if m[3] > m[2])},"
          f" down {sum(1 for m in moved if m[3] < m[2])})")
    dist = Counter(p["level"] for p in people)
    print("  level distribution     :",
          {k: dist[k] for k in sorted(dist, key=lambda v: (v is None, v))})
    if declines:
        word = "SUPPRESSED" if a.floor else "APPLIED"
        print(f"\n  declines ({word}):")
        for eid, nm, was, now, how in sorted(declines, key=lambda d: d[2] - d[3], reverse=True):
            print(f"    {eid:12}{nm:26}{was} -> {now}")
    high = sorted([p for p in people if (p["level"] or 0) >= 5], key=lambda p: -p["level"])
    print(f"\n  at Level 5 or above    : {len(high)}")

    if a.dry_run:
        print("\n  DRY RUN - nothing written.")
        return 0
    a.out.parent.mkdir(parents=True, exist_ok=True)
    wb.save(a.out)
    print(f"\n  written: {a.out}")
    print("  now run validate_workbook.py against it before publishing.")
    return 0



def resync_role_groups(wb, sheet_path: Path) -> list[tuple]:
    """Re-derive Role group from the parent roster, where that is safe.

    `Role group` is one of six QUESTIONNAIRE groups. The roster's `Role` is
    free text - fifteen values on the Dec 2026 sheet - that maps into those
    six. Copying one onto the other would wreck every role rollup, so the
    mapping is learned from the workbook itself: for each roster Role, which
    group do the people holding it actually sit in.

    Two guards, because a correction here moves somebody between rollups:

      * a roster Role is only trusted when at least 90% of the people holding
        it agree on one group. `Domain Lead` splits evenly between Tech Lead
        and QA / SDET and is genuinely ambiguous, so it is left alone.
      * nobody is moved into a group whose QUESTIONNAIRE they did not answer.
        A person the roster now calls a Developer, who answered the Tech Lead
        form, keeps their Tech Lead practices and their Tech Lead group - the
        roster being newer does not retrofit a different set of questions.

    Moving somebody whose form now matches also clears `Own role form`, which
    flagged them for having taken the wrong questionnaire when the fault was
    in the roster.
    """
    import collections
    wsx = openpyxl.load_workbook(sheet_path, data_only=True, read_only=True)["ACSII"]
    rows = wsx.iter_rows(values_only=True)
    hdr = list(next(rows))
    je, jr = hdr.index("Employee ID"), hdr.index("Role")
    roster = {str(r[je]).strip(): str(r[jr] or "").strip() for r in rows if r[je]}

    ws = wb["Individual"]
    H = [str(c.value).strip() if c.value is not None else "" for c in ws[1]]
    C = {h: i + 1 for i, h in enumerate(H) if h}
    seen = collections.defaultdict(collections.Counter)
    for x in range(2, ws.max_row + 1):
        e = str(ws.cell(x, C["Employee ID"]).value or "").strip()
        if roster.get(e):
            seen[roster[e]][str(ws.cell(x, C["Role group"]).value or "")] += 1
    trusted = {}
    for role, tally in seen.items():
        total = sum(tally.values()); best, n = tally.most_common(1)[0]
        if n / total >= 0.9:
            trusted[role] = best

    moved, held = [], []
    for x in range(2, ws.max_row + 1):
        e = str(ws.cell(x, C["Employee ID"]).value or "").strip()
        # The copied roster text follows the roster: a correction on the master
        # sheet (Suraj Khobragade, QA -> Developer, Dec 2026) must not keep
        # showing the old role beside the corrected group.
        if "Role on master sheet" in C and roster.get(e) and roster[e] != str(ws.cell(x, C["Role on master sheet"]).value or ""):
            ws.cell(x, C["Role on master sheet"], roster[e])
        cur = str(ws.cell(x, C["Role group"]).value or "")
        want = trusted.get(roster.get(e, ""))
        if not want or want == cur:
            continue
        form = str(ws.cell(x, C["Form used"]).value or "") if "Form used" in C else ""
        name = str(ws.cell(x, C["Name"]).value or "")
        if form and form != want:
            held.append((e, name, cur, want, form))
            continue
        ws.cell(x, C["Role group"], want)
        if "Own role form" in C:
            ws.cell(x, C["Own role form"], "Yes")
        moved.append((e, name, cur, want, form))
    return moved, held


def band_cols(top: int) -> list[str]:
    return [f"At L{i}" for i in range(0, top + 1)]


def group_stats(members: list[dict], top: int, ladder: dict) -> dict:
    """Level counts and the group level, from the rule book: a group is at the
    highest level at least half of it has reached."""
    lv = [m["level"] for m in members if m["level"] is not None]
    out = {f"At L{i}": sum(1 for v in lv if v == i) for i in range(0, top + 1)}
    out["Members"] = len(members)
    out["Responded"] = len(lv)
    sc = [float(m["score"]) for m in members
          if m["score"] not in (None, "") and str(m["score"]).replace(".", "", 1).isdigit()]
    out["Average score"] = round(sum(sc) / len(sc), 2) if sc else None
    out["Lowest level"] = min(lv) if lv else None
    out["Highest level"] = max(lv) if lv else None
    team = None
    for i in range(top, -1, -1):
        if lv and sum(1 for v in lv if v >= i) >= len(lv) / 2:
            team = i
            break
    out["Team level"] = team
    out["Team level name"] = ladder.get(team, "") if team is not None else ""
    out["% at Level 3+"] = round(sum(1 for v in lv if v >= 3) / len(lv), 4) if lv else None
    out["% at Level 4"] = round(sum(1 for v in lv if v == 4) / len(lv), 4) if lv else None
    out["% at Level 5+"] = round(sum(1 for v in lv if v >= 5) / len(lv), 4) if lv else None
    return out


def ensure_cols(ws, wanted: list[str]) -> dict:
    hdr = [str(c.value).strip() if c.value is not None else "" for c in ws[1]]
    col = {h: i + 1 for i, h in enumerate(hdr) if h}
    for w in wanted:
        if w not in col:
            ws.cell(1, ws.max_column + 1, w)
            col[w] = ws.max_column
    return col


def rewrite_ladder(wb, ladder: dict, people: list[dict], top: int) -> None:
    ws = wb["Level ladder"]
    hdr = [str(c.value).strip() if c.value is not None else "" for c in ws[1]]
    groups = defaultdict(list)
    for p in people:
        groups[p["role"] or "(none)"].append(p)
    ws.delete_rows(2, ws.max_row)
    x = 2
    for name, members in [("All", people)] + sorted(groups.items()):
        lv = [m["level"] for m in members if m["level"] is not None]
        for i in range(0, top + 1):
            n = sum(1 for v in lv if v == i)
            row = {"Role group": name, "Level": i, "Level name": ladder.get(i, f"Level {i}"),
                   "Respondents": len(lv), "At this level": n,
                   "% at this level": (n / len(lv)) if lv else 0}
            for j, h in enumerate(hdr, start=1):
                if h in row:
                    ws.cell(x, j, row[h])
            x += 1


def rewrite_group(wb, sheet: str, key: str, keys_of, people: list[dict], top: int, ladder: dict) -> None:
    ws = wb[sheet]
    col = ensure_cols(ws, band_cols(top) + ["% at Level 5+"])
    groups = defaultdict(list)
    for p in people:
        for k in keys_of(p):
            if k:
                groups[k].append(p)
    for x in range(2, ws.max_row + 1):
        k = str(ws.cell(x, col[key]).value or "").strip()
        if k not in groups:
            continue
        for h, v in group_stats(groups[k], top, ladder).items():
            if h in col and h not in ("Members", "Responded"):
                ws.cell(x, col[h], v)


def rewrite_membership(wb, by_id: dict) -> None:
    ws = wb["Project membership"]
    col = ensure_cols(ws, [])
    for x in range(2, ws.max_row + 1):
        p = by_id.get(str(ws.cell(x, col["Employee ID"]).value or "").strip())
        if not p:
            continue
        if "Level" in col:
            ws.cell(x, col["Level"], p["level"])
        if "Score" in col:
            ws.cell(x, col["Score"], p["score"])


def rewrite_project_team(wb, by_id: dict, top: int, ladder: dict) -> None:
    """Project rollups come from Project membership, which is the only place
    that says who is on what."""
    pm = wb["Project membership"]
    pcol = ensure_cols(pm, [])
    teams = defaultdict(list)
    for x in range(2, pm.max_row + 1):
        name = str(pm.cell(x, pcol["Project name"]).value or "").strip()
        p = by_id.get(str(pm.cell(x, pcol["Employee ID"]).value or "").strip())
        if name and p:
            teams[name].append(p)
    ws = wb["Project team"]
    col = ensure_cols(ws, band_cols(top) + ["% at Level 5+"])
    for x in range(2, ws.max_row + 1):
        k = str(ws.cell(x, col["Project name"]).value or "").strip()
        if k not in teams:
            continue
        for h, v in group_stats(teams[k], top, ladder).items():
            if h in col and h not in ("Members", "Responded"):
                ws.cell(x, col[h], v)


if __name__ == "__main__":
    raise SystemExit(main())
