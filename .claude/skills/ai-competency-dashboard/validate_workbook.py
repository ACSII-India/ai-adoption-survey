#!/usr/bin/env python3
"""Check a workbook against the AI Competency dashboard's contract, offline.

WHY THIS EXISTS
---------------
The dashboard's only interface is one .xlsx. When it does not match, the page
says so in the browser - which means the discovery happens after the file has
been copied into Inputs/, often after it has been committed, and sometimes in
front of the person it was built for. This runs the same checks at the desk and
refuses the file instead.

It checks three bands, in order, and stops being useful if you skip one:

  1. Sheets and columns          - the page's own REQUIRED table
  2. The dynamic rules           - what buildModel() demands AFTER that passes.
                                   A workbook can carry every required column
                                   and still refuse to render, because each
                                   level the ladder declares needs its own
                                   'L{n} in place' / 'L{n} reached' pair.
  3. Integrity                   - things the page does NOT check and will
                                   render wrongly without complaint: duplicate
                                   people, membership rows for nobody, a Level
                                   the ladder has never heard of.

Band 3 is the reason to run this at all. Bands 1 and 2 only tell you what the
browser would have told you anyway.

The contract lives in contract.json beside this file, transcribed from
ai-competency.js. One machine-readable copy, so the validator and the
documentation cannot drift.

USAGE
    python3 validate_workbook.py <workbook.xlsx> [--contract contract.json]
                                 [--expect-people N] [--expect-max-level N]
                                 [--quiet]

EXIT CODES
    0  every check passed (warnings may still be printed)
    2  at least one check FAILED - do not publish this workbook
    3  the file could not be read at all
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

try:
    import openpyxl
except ImportError:
    print("openpyxl is required: pip install openpyxl", file=sys.stderr)
    raise SystemExit(3) from None

HERE = Path(__file__).resolve().parent


class Report:
    """Collects results so every check runs, rather than stopping at the first.

    A validator that exits on the first failure makes you re-run it once per
    problem. These workbooks tend to have several at once - a missing level
    pair usually comes with a stale 'Gap to Level N' - so they are all
    collected and printed together.
    """

    def __init__(self, quiet: bool = False):
        self.rows: list[tuple[str, str, str]] = []
        self.quiet = quiet

    def add(self, band: str, what: str, ok: bool | None, detail: str = "") -> None:
        status = "PASS" if ok else ("WARN" if ok is None else "FAIL")
        self.rows.append((band, f"[{status}] {what}", detail))
        if not self.quiet:
            pad = "" if not detail else f"  {detail}"
            print(f"  [{status}] {what}{pad}")

    @property
    def failed(self) -> list[tuple[str, str, str]]:
        return [r for r in self.rows if r[1].startswith("[FAIL]")]

    @property
    def warned(self) -> list[tuple[str, str, str]]:
        return [r for r in self.rows if r[1].startswith("[WARN]")]


def headers(ws) -> list[str]:
    return [str(c.value).strip() if c.value is not None else "" for c in ws[1]]


def rows_of(ws, hdr: list[str]) -> list[dict]:
    out = []
    for r in ws.iter_rows(min_row=2, values_only=True):
        if not any(v not in (None, "") for v in r):
            continue
        out.append({h: (r[i] if i < len(r) else None) for i, h in enumerate(hdr) if h})
    return out


def whole(v):
    """A level, or None. '3', 3 and 3.0 are all Level 3; '3.5' and 'x' are not."""
    if v is None or str(v).strip() == "":
        return None
    try:
        f = float(str(v).strip())
    except ValueError:
        return None
    return int(f) if f == int(f) else None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("workbook", type=Path)
    ap.add_argument("--contract", type=Path, default=HERE / "contract.json")
    ap.add_argument("--expect-people", type=int, default=None,
                    help="refuse if the Individual sheet does not hold exactly this many people")
    ap.add_argument("--expect-max-level", type=int, default=None,
                    help="refuse if the ladder's top level is not this")
    ap.add_argument("--quiet", action="store_true")
    a = ap.parse_args()

    contract = json.loads(a.contract.read_text())
    required = contract["required_sheets"]
    optional = contract.get("optional_sheets", [])
    max_designed = contract.get("level_colours", {}).get("max_designed_level", 7)

    if not a.workbook.exists():
        print(f"workbook not found: {a.workbook}", file=sys.stderr)
        return 3
    try:
        wb = openpyxl.load_workbook(a.workbook, data_only=True)
    except Exception as exc:
        print(f"cannot read {a.workbook}: {exc}", file=sys.stderr)
        return 3

    r = Report(a.quiet)
    if not a.quiet:
        print(f"workbook : {a.workbook}")
        print(f"contract : v{contract.get('version')} from {a.contract.name}\n")
        print("-- 1. sheets and columns (the page's REQUIRED table) --")

    # ---- band 1 : sheets and columns -------------------------------------
    present = set(wb.sheetnames)
    for name, cols in required.items():
        if name not in present:
            r.add("sheets", f"sheet {name!r} present", False, "missing")
            continue
        hdr = headers(wb[name])
        missing = [c for c in cols if c not in hdr]
        r.add("sheets", f"sheet {name!r} has its {len(cols)} required columns",
              not missing, "" if not missing else f"missing: {', '.join(missing)}")
    for name in optional:
        r.add("sheets", f"optional sheet {name!r}", True if name in present else None,
              "" if name in present else "absent - every cycle so far has written it")

    if r.failed:
        # buildModel() is never reached when the column check fails, so the
        # dynamic rules below would report noise rather than the real cause.
        if not a.quiet:
            print("\n-- 2 and 3 skipped: fix the sheets and columns first --")
        return finish(r, a.quiet)

    # ---- band 2 : the dynamic rules --------------------------------------
    if not a.quiet:
        print("\n-- 2. dynamic rules (what buildModel() demands next) --")

    lad = wb["Level ladder"]
    lad_rows = rows_of(lad, headers(lad))
    all_rows = [x for x in lad_rows if str(x.get("Role group", "")).strip().lower() == "all"]
    source = all_rows or lad_rows
    levels: dict[int, str] = {}
    for x in source:
        lv = whole(x.get("Level"))
        if lv is not None and lv not in levels:
            levels[lv] = str(x.get("Level name") or f"Level {lv}")
    r.add("rules", "ladder declares at least one whole-number Level", bool(levels),
          "" if levels else "the page stops here and renders nothing")
    if not levels:
        return finish(r, a.quiet)

    lmin, lmax = min(levels), max(levels)
    r.add("rules", f"ladder runs Level {lmin} to Level {lmax}", True,
          f"{len(levels)} levels, from {'All rows' if all_rows else 'every row (no All rows found)'}")
    if lmax > max_designed:
        r.add("rules", f"ladder top is within the {max_designed} designed colours", None,
              f"Level {lmax} falls back to a generated hue")

    ind = wb["Individual"]
    ind_hdr = headers(ind)
    ind_rows = rows_of(ind, ind_hdr)

    missing_pairs = []
    for lv in sorted(levels):
        if lv == lmin:
            continue
        for c in (f"L{lv} in place", f"L{lv} reached"):
            if c not in ind_hdr:
                missing_pairs.append(c)
    r.add("rules", "Individual has an 'in place'/'reached' pair for every level above the floor",
          not missing_pairs,
          "" if not missing_pairs else f"missing: {', '.join(missing_pairs)}")

    r.add("rules", "Individual holds at least one person", bool(ind_rows),
          f"{len(ind_rows)} rows" if ind_rows else "the page reports an empty dataset")

    gap = [h for h in ind_hdr if re.fullmatch(r"Gap to Level \d+", h or "")]
    if gap:
        target = int(gap[0].rsplit(" ", 1)[1])
        r.add("rules", f"optional {gap[0]!r} points at the ladder top",
              target == lmax or None,
              "" if target == lmax else f"ladder top is {lmax}; this still targets {target}")

    # ---- band 3 : integrity, which the page does NOT check ---------------
    if not a.quiet:
        print("\n-- 3. integrity (the page renders these wrongly, in silence) --")

    ids = [str(x.get("Employee ID") or "").strip() for x in ind_rows]
    real = [i for i in ids if i]
    dupes = sorted({i for i in real if real.count(i) > 1})
    r.add("integrity", "Employee IDs on Individual are unique", not dupes,
          "" if not dupes else f"{len(dupes)} duplicated: {', '.join(dupes[:6])}")
    if len(real) != len(ids):
        r.add("integrity", "every Individual row carries an Employee ID", None,
              f"{len(ids) - len(real)} blank - they cannot be joined to membership or the roster")

    # A duplicate EMPLOYEE ID is the obvious case and the check above catches
    # it. The one that actually happened is subtler: the survey issues a
    # provisional id (PROB-ahon2) to somebody who is already on the dashboard
    # under a real one (ACSIN-038), so a generator matching on the id alone
    # writes the SAME PERSON TWICE, at two different levels, with two ids that
    # are each unique. Nothing above would notice. Email is the one key both
    # sides agree on, so it is what finds them.
    mails = [(str(x.get("Email") or "").strip().lower(),
              str(x.get("Employee ID") or "").strip() or str(x.get("Name") or "?"))
             for x in ind_rows]
    seen_mail: dict[str, list[str]] = {}
    for m, who in mails:
        if m:
            seen_mail.setdefault(m, []).append(who)
    dup_mail = sorted((m, ids) for m, ids in seen_mail.items() if len(ids) > 1)
    r.add("integrity", "email addresses on Individual are unique", not dup_mail,
          "" if not dup_mail else
          f"{len(dup_mail)} shared: " + "; ".join(f"{m} = {', '.join(ids)}" for m, ids in dup_mail[:4]))
    blank_mail = sum(1 for m, _ in mails if not m)
    if blank_mail:
        r.add("integrity", "every Individual row carries an email", None,
              f"{blank_mail} blank - these rows cannot be checked for a duplicate person")

    known = set(real)
    pm = wb["Project membership"]
    pm_rows = rows_of(pm, headers(pm))
    orphan = sorted({str(x.get("Employee ID") or "").strip() for x in pm_rows
                     if str(x.get("Employee ID") or "").strip() and
                     str(x.get("Employee ID") or "").strip() not in known})
    r.add("integrity", "every Project membership row names someone on Individual", not orphan,
          "" if not orphan else f"{len(orphan)} unknown: {', '.join(orphan[:6])}")

    bad_lv = sorted({str(x.get("Level")) for x in ind_rows
                     if whole(x.get("Level")) is not None and whole(x.get("Level")) not in levels})
    r.add("integrity", "every Level on Individual is one the ladder declares", not bad_lv,
          "" if not bad_lv else f"not in the ladder: {', '.join(bad_lv)}")

    # A person recorded at level N must actually have reached N. A generator
    # that fills Level from one source and the pairs from another drifts here
    # first, and nothing on the page would show it.
    def truthy(v) -> bool:
        return str(v).strip().lower() in {"yes", "y", "true", "1"}

    inconsistent = []
    for x in ind_rows:
        lv = whole(x.get("Level"))
        if lv is None or lv <= lmin or lv not in levels:
            continue
        col = f"L{lv} reached"
        if col in ind_hdr and not truthy(x.get(col)):
            inconsistent.append(f"{x.get('Employee ID') or x.get('Name')}@L{lv}")
    r.add("integrity", "nobody is recorded at a level they are not marked as reaching",
          not inconsistent,
          "" if not inconsistent else f"{len(inconsistent)}: {', '.join(inconsistent[:6])}")

    # ---- cycle expectations, if the caller stated any ---------------------
    if a.expect_people is not None:
        r.add("cycle", f"Individual holds exactly {a.expect_people} people",
              len(ind_rows) == a.expect_people, f"found {len(ind_rows)}")
    if a.expect_max_level is not None:
        r.add("cycle", f"ladder top is Level {a.expect_max_level}",
              lmax == a.expect_max_level, f"found {lmax}")

    return finish(r, a.quiet)


def finish(r: Report, quiet: bool) -> int:
    bad, warn = r.failed, r.warned
    if not quiet:
        print(f"\n{'VERDICT: PASS' if not bad else 'VERDICT: FAIL'}"
              f"  -  {len(r.rows) - len(bad) - len(warn)} passed,"
              f" {len(warn)} warning(s), {len(bad)} failed")
        if bad:
            print("\nDo not publish this workbook. Failing checks:")
            for _, what, detail in bad:
                print(f"  {what}" + (f"  {detail}" if detail else ""))
    return 2 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
