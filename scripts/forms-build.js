"use strict";
// Microsoft Forms version of the check-in (Levels 1-4 only, while the survey
// site cannot be reached from the company network).
//
//   node scripts/forms-build.js [--deadline "5 December 2026"]
//
// Writes to backup/forms/ (not in git: the email lists hold work emails):
//   1. Form - <group> (Quick import).docx  one per role group: the Level 1-4 questions of that
//                                         group's questionnaire plus the shared ones, options word
//                                         for word as on the survey. Forms > New > Quick import.
//   Form email lists.xlsx                 who gets which form (from the standard master sheet),
//                                         and the email text for each group
//   How to build and send the forms.docx  step-by-step guide for whoever builds and sends them
//
// The answers come back with scripts/forms-to-results.js, which turns the Forms
// Excel downloads into the usual results workbook for the assessment skill.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const ExcelJS = require("exceljs");
const forms = require("./forms-lib");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "backup", "forms");
const arg = n => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : ""; };
const DEADLINE = arg("--deadline") || "[deadline]";

(async () => {
  const people = await forms.readPeople();
  const groups = forms.GROUPS.map(g => ({ ...g, questions: forms.formQuestions(g.qset), people: people.filter(p => p.qset === g.qset) }));
  const unmapped = people.filter(p => !p.qset);
  fs.mkdirSync(OUT, { recursive: true, mode: 0o700 });

  // 1. The forms, as Word files for Forms' Quick import (python-docx).
  const spec = {
    out: OUT,
    forms: groups.map((g, i) => ({
      file: `${i + 1}. Form - ${g.name} (Quick import).docx`,
      title: forms.formTitle(g),
      intro: forms.INTRO,
      questions: g.questions.map(q => ({ text: q.text, options: q.options }))
    })),
    guide: {
      file: "How to build and send the forms.docx",
      groups: groups.map((g, i) => ({ n: i + 1, name: g.name, title: forms.formTitle(g), people: g.people.length, questions: g.questions.length })),
      total: people.length, deadline: DEADLINE, subject: forms.SUBJECT, team: forms.TEAM
    }
  };
  const specFile = path.join(OUT, ".spec.json");
  fs.writeFileSync(specFile, JSON.stringify(spec), { mode: 0o600 });
  try { execFileSync("python3", [path.join(__dirname, "forms-docx.py"), specFile], { stdio: "inherit" }); }
  finally { fs.unlinkSync(specFile); }

  // 2. Email lists: a summary with the email text, then one tab per form.
  const wb = new ExcelJS.Workbook();
  const sum = wb.addWorksheet("Summary");
  sum.columns = [{ header: "Form", key: "form", width: 30 }, { header: "People", key: "n", width: 8 }, { header: "Questions", key: "q", width: 10 },
    { header: "Subject", key: "subject", width: 44 }, { header: "Email text (paste the form's link where it says [form link])", key: "body", width: 100 }];
  groups.forEach((g, i) => {
    const row = sum.addRow({ form: `${i + 1}. ${forms.formTitle(g)}`, n: g.people.length, q: g.questions.length, subject: forms.SUBJECT, body: forms.emailText(g, DEADLINE) });
    row.alignment = { wrapText: true, vertical: "top" };
  });
  sum.addRow({ form: "Total", n: groups.reduce((a, g) => a + g.people.length, 0) }).font = { bold: true };
  sum.getRow(1).font = { bold: true }; sum.views = [{ state: "frozen", ySplit: 1 }];
  groups.forEach((g, i) => {
    const s = wb.addWorksheet(`${i + 1}. ${g.name}`.slice(0, 31));
    s.columns = [{ header: "Name", key: "name", width: 28 }, { header: "Email", key: "email", width: 34 }, { header: "Employee ID", key: "empId", width: 14 },
      { header: "Role (master sheet)", key: "role", width: 30 }, { header: "Manager", key: "manager", width: 24 }];
    g.people.forEach(p => s.addRow({ ...p, empId: p.empId || "(on probation)" }));
    s.addRow({});
    s.addRow({ name: "All emails, to paste into Bcc:" }).font = { bold: true };
    s.addRow({ name: g.people.map(p => p.email).join("; ") });
    s.getRow(1).font = { bold: true }; s.views = [{ state: "frozen", ySplit: 1 }];
  });
  const listFile = path.join(OUT, "Form email lists.xlsx");
  await wb.xlsx.writeFile(listFile);
  for (const f of fs.readdirSync(OUT)) if (!f.startsWith(".")) fs.chmodSync(path.join(OUT, f), 0o600);

  console.log(`${people.length} people on the standard sheet. Files in backup/forms/:`);
  groups.forEach((g, i) => console.log(`  ${i + 1}. ${g.name}: ${g.people.length} people, ${g.questions.length} questions`));
  if (unmapped.length) console.log(`  NOT ON ANY FORM (role has no questionnaire): ${unmapped.map(p => `${p.name} (${p.role})`).join("; ")}`);
  for (const f of fs.readdirSync(OUT).sort()) if (!f.startsWith(".")) console.log("  " + f);
})().catch(e => { console.log(`error: ${e.message}`); process.exit(1); });
