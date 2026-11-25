"""Word files for the Microsoft Forms check-in (called by forms-build.js).

    python3 forms-docx.py <spec.json>

Each form file is laid out for Forms' Quick import (Forms > New > Quick import):
title, a description paragraph, then numbered questions, each followed by its
options as a bulleted list. The guide explains building, sending and collecting.
"""
import json
import os
import sys
from docx import Document
from docx.shared import Pt, RGBColor

spec = json.load(open(sys.argv[1], encoding="utf-8"))
out = spec["out"]


def base():
    d = Document()
    st = d.styles["Normal"]
    st.font.name = "Calibri"
    st.font.size = Pt(11)
    return d


for f in spec["forms"]:
    d = base()
    d.add_heading(f["title"], level=0)
    d.add_paragraph(f["intro"])
    for i, q in enumerate(f["questions"], 1):
        d.add_paragraph(f"{i}. {q['text']}")
        for o in q["options"]:
            d.add_paragraph(o, style="List Bullet")
    d.save(os.path.join(out, f["file"]))

g = spec["guide"]
d = base()
d.add_heading("AI adoption check-in on Microsoft Forms: build and send", level=0)
d.add_paragraph(
    f"You build {len(g['groups'])} forms, one per role group, and send each group one email with its form's link. "
    f"{g['total']} people in total. Each form has only multiple-choice questions (Levels 1 to 4). "
    "Answers come back to the Central Function team as one Excel download per form.")


def steps(items, style="List Number"):
    for s in items:
        d.add_paragraph(s, style=style)


d.add_heading("The forms", level=1)
t = d.add_table(rows=1, cols=4)
t.style = "Light Grid Accent 1"
for c, h in zip(t.rows[0].cells, ["File", "Form title", "People", "Questions"]):
    c.text = h
for x in g["groups"]:
    r = t.add_row().cells
    r[0].text = f"{x['n']}. Form - {x['name']} (Quick import).docx"
    r[1].text = x["title"]
    r[2].text = str(x["people"])
    r[3].text = str(x["questions"])

d.add_heading("1. Build each form (about 10 minutes each)", level=1)
steps([
    "Go to forms.office.com and sign in with the account the forms should belong to (the Central Function team's account if there is one).",
    "Click the arrow next to New Form and choose Quick import, then Upload from this device, and pick the form's Word file. Choose Form (not Quiz) if asked.",
    "When the import finishes, check the form against the Word file: the title, the number of questions (see the table above) and that every question is a Choice question with all 5 options in the same order. Fix any question that came in as text.",
    "Do not reword the questions or the options, and do not change their order. The answers are matched back by their wording.",
    "Make every question Required: click each question and switch Required on.",
])
d.add_heading("2. Settings for each form", level=1)
d.add_paragraph("Click the three dots at the top right, then Settings, and set:")
steps([
    "Only people in my organization can respond: on.",
    "Record name: on. This records who answered from their company sign-in, so nobody can answer for someone else.",
    "One response per person: on.",
    "Accept responses: on. Optionally set an end date (the deadline).",
    "Show results automatically / Allow receipt of responses: leave off.",
], style="List Bullet")
d.add_heading("3. Test each form", level=1)
steps([
    "Click Collect responses, copy the link, and open it in a private browser window. Check it asks you to sign in and shows your name.",
    "If you submit a test answer, delete it before sending the emails: Responses tab, three dots, Delete all responses.",
])
d.add_heading("4. Send the emails", level=1)
steps([
    "Open Form email lists.xlsx. The Summary tab has the email text for each form; each numbered tab lists that group's people, with all their emails in one cell at the bottom.",
    "For each form: start a new email from the agreed mailbox, paste that group's emails into Bcc (not To), use the subject below, paste the email text and replace [form link] with that form's link.",
    "Send one email per group, 6 in total. Check each group got the right form's link: a person who opens another group's form answers the wrong questions.",
])
d.add_paragraph(f"Subject: {g['subject']}")
d.add_paragraph(f"Deadline in the email: {g['deadline']}")
d.add_heading("5. Follow up and collect", level=1)
steps([
    "Each form's Responses tab shows how many have answered. Compare with the People column in the table above and send one reminder before the deadline to those who have not answered (the group tab lists everyone).",
    "After the deadline, for each form: Responses tab, then Open in Excel, and download the file. Keep the file names as Forms gives them.",
    f"Send the 6 Excel files to the {g['team']} privately (OneDrive link to them only, not to a group). They hold everyone's answers.",
    "Delete your downloaded copies afterwards.",
])
note = d.add_paragraph()
r = note.add_run("Questions or a problem with a form: message the " + g["team"] + " on Microsoft Teams.")
r.italic = True
r.font.color.rgb = RGBColor(0x55, 0x55, 0x55)
d.save(os.path.join(out, g["file"]))
