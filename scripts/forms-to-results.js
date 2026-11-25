"use strict";
// Combines the Microsoft Forms downloads (Responses > Open in Excel, one file per
// form) into one results workbook in the survey's format, so the assessment
// skill runs on it unchanged.
//
//   node scripts/forms-to-results.js --cycle "AI check-in Nov 2026" --out "backup/forms-results.xlsx" <form1.xlsx> <form2.xlsx> ...
//
// - Works out which form each file is from its questions; the options chosen become A-E.
// - Finds each person on the standard master sheet by the email Forms recorded:
//   Employee ID (people on probation: PROB-<email name>, as on the survey), role.
// - One check-in per person: if someone answered twice (or on two forms), the latest
//   counts and the others are kept as "Superseded".
// - Lists everything that needs a look: unknown emails, people on another group's form,
//   answers that could not be matched. Questions above Level 4 stay empty.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const ExcelJS = require("exceljs");
const Scoring = require("../src/scoring");
const forms = require("./forms-lib");
const { bank, cellText } = forms;

const arg = n => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : ""; };
const CYCLE = arg("--cycle");
const OUTFILE = arg("--out");
const inputs = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !["--cycle", "--out"].includes(all[i - 1]));

const R_COLS = Array.from({ length: 20 }, (_, i) => "R" + String(i + 1).padStart(2, "0"));
const C_COLS = Array.from({ length: 10 }, (_, i) => "C" + String(i + 1).padStart(2, "0"));
const RESPONSE_HEADERS = ["Respondent ID (Employee ID)", "Name", "Department", "Role", "Date"].concat(R_COLS, C_COLS, ["Email", "Team role", "Status",
  "Answered", "Total score", "Score %", "Current level", "Level name", "Level score", "Provisional tier", "Examples", "Examples accepted",
  "Examples to review", "Cycle", "Submission ID", "Submitted at (UTC)", "Source", "Notes"]);
const EVIDENCE_HEADERS = ["Submission ID", "Cycle", "Employee ID", "Name", "Email", "Department", "Team role", "Questionnaire", "Question ID", "Level",
  "Use case", "Answer", "Example", "Follow-up question", "Follow-up answer", "Link", "AI rating", "AI summary", "AI reason", "Reviewer decision",
  "Reviewer notes", "Reviewed by", "Reviewed on (UTC)"];
const probationId = email => "PROB-" + email.split("@")[0].replace(/[^A-Za-z0-9._-]/g, "").slice(0, 34);
const asDate = v => {
  if (v instanceof Date) return v;
  const s = cellText(v); if (!s) return null;
  const d = new Date(s); return isNaN(d) ? null : d;
};

async function readForm(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const head = Array.from(ws.getRow(1).values, cellText);
  const find = (...names) => head.findIndex(h => names.some(n => h.toLowerCase() === n));
  const c = { id: find("id"), email: find("email", "email address"), name: find("name"), done: find("completion time", "end time"), start: find("start time") };
  if (c.email < 1) throw new Error(`${path.basename(file)}: no Email column. Was "Record name" on in the form's settings?`);
  // Which form: the group whose questions match the most columns.
  let best = null;
  for (const g of forms.GROUPS) {
    const qs = forms.formQuestions(g.qset);
    const cols = new Map();
    for (const q of qs) { const i = head.findIndex((h, j) => j > 0 && forms.bestMatch(h, [q.text]) && ![...cols.values()].includes(j)); if (i > 0) cols.set(q.id, i); }
    if (!best || cols.size > best.cols.size) best = { g, qs, cols };
  }
  const missing = best.qs.filter(q => !best.cols.has(q.id));
  if (missing.length) throw new Error(`${path.basename(file)}: looks like the ${best.g.name} form, but ${missing.length} question(s) were not found: ${missing.map(q => `"${q.text}"`).join("; ")}`);
  const rows = [];
  ws.eachRow((r, i) => {
    if (i === 1) return;
    const v = j => (j > 0 ? r.getCell(j).value : "");
    const email = cellText(v(c.email)).toLowerCase();
    if (!email) return;
    const answers = {}, bad = [];
    for (const q of best.qs) {
      const raw = cellText(v(best.cols.get(q.id)));
      const l = forms.letterFor(q, raw);
      if (l === null) bad.push(`${q.id} "${raw}"`); else answers[q.id] = l;
    }
    rows.push({ file: path.basename(file), formId: cellText(v(c.id)) || String(i - 1), email, formName: cellText(v(c.name)),
      at: asDate(v(c.done)) || asDate(v(c.start)), qset: best.g.qset, group: best.g.name, answers, bad });
  });
  return { file: path.basename(file), group: best.g, rows };
}

(async () => {
  if (!CYCLE || !OUTFILE || !inputs.length) { console.log('usage: node scripts/forms-to-results.js --cycle "<cycle name>" --out <results.xlsx> <form download.xlsx> ...'); process.exit(1); }
  const people = await forms.readPeople();
  const byEmail = new Map(people.map(p => [p.email, p]));
  const notes = [], all = [];
  const seen = new Set();
  for (const f of inputs) {
    const r = await readForm(f);
    if (seen.has(r.group.qset)) notes.push(`Two files are both the ${r.group.name} form: ${r.file}. Both are read.`);
    seen.add(r.group.qset);
    console.log(`  ${r.file}: ${r.group.name} form, ${r.rows.length} responses`);
    all.push(...r.rows);
  }
  for (const g of forms.GROUPS) if (!seen.has(g.qset)) notes.push(`No file for the ${g.name} form.`);

  // One check-in per person: the latest counts.
  const latest = new Map();
  for (const r of all) { const cur = latest.get(r.email); if (!cur || (r.at && cur.at && r.at > cur.at)) latest.set(r.email, r); }

  const responses = [], unknown = [];
  for (const r of all) {
    const p = byEmail.get(r.email);
    if (!p) { unknown.push(r); continue; }
    const qs = Scoring.questionsFor(bank, r.qset);
    const row = { "Respondent ID (Employee ID)": p.empId || probationId(p.email), Name: p.name, Department: "", Role: bank.questionnaires[r.qset].name,
      Date: r.at ? r.at.toISOString().slice(0, 10) : "", Email: p.email, "Team role": p.teamRole || p.role, Cycle: CYCLE, Source: `Microsoft Forms: ${r.file} #${r.formId}` };
    qs.forEach((q, i) => { row[i < 20 ? R_COLS[i] : C_COLS[i - 20]] = r.answers[q.id] || ""; });
    const s = Scoring.score(bank, r.qset, r.answers);
    Object.assign(row, { Answered: s.answered, "Total score": s.total, "Score %": Math.round(s.pct * 1000) / 10, "Current level": s.level, "Level name": s.levelName,
      "Level score": s.levelScore, "Provisional tier": s.tier, Examples: 0, "Examples accepted": 0, "Examples to review": 0 });
    row["Submission ID"] = "S-F" + crypto.createHash("sha256").update(`${CYCLE}|${r.file}|${r.formId}|${r.email}`).digest("hex").slice(0, 7).toUpperCase();
    row["Submitted at (UTC)"] = r.at ? r.at.toISOString() : "";
    const n = [];
    const isLatest = latest.get(r.email) === r;
    row.Status = isLatest ? "Submitted" : "Superseded";
    if (!isLatest) n.push("an earlier answer; the latest one counts");
    if (p.qset && p.qset !== r.qset) { n.push(`answered the ${r.group} form; the master sheet role "${p.role}" belongs to the ${forms.GROUPS.find(g => g.qset === p.qset).name} form`); }
    if (!p.qset) n.push(`master sheet role "${p.role}" has no questionnaire`);
    if (r.bad.length) n.push(`answers not recognised (left empty): ${r.bad.join(", ")}`);
    if (r.formName && forms.norm(r.formName) !== forms.norm(p.name) && !forms.norm(p.name).split(" ").some(w => w.length > 2 && forms.norm(r.formName).includes(w))) n.push(`Forms recorded the name "${r.formName}"`);
    row.Notes = n.join("; ");
    if (n.length && isLatest) notes.push(`${p.name}: ${row.Notes}`);
    responses.push(row);
  }
  for (const r of unknown) notes.push(`${r.email} (${r.file} #${r.formId}) is not on the standard master sheet: left out.`);

  const wb = new ExcelJS.Workbook();
  const s1 = wb.addWorksheet("Responses");
  s1.columns = RESPONSE_HEADERS.map(h => ({ header: h, key: h, width: /^[RC]\d\d$/.test(h) ? 5 : Math.min(40, Math.max(10, h.length + 2)) }));
  responses.sort((a, b) => a.Name.localeCompare(b.Name)).forEach(r => s1.addRow(r));
  s1.getRow(1).font = { bold: true }; s1.views = [{ state: "frozen", ySplit: 1 }];
  const s2 = wb.addWorksheet("Evidence");
  s2.columns = EVIDENCE_HEADERS.map(h => ({ header: h, key: h, width: 14 }));
  s2.getRow(1).font = { bold: true };
  fs.mkdirSync(path.dirname(path.resolve(OUTFILE)), { recursive: true });
  await wb.xlsx.writeFile(OUTFILE);
  fs.chmodSync(OUTFILE, 0o600);

  const counted = responses.filter(r => r.Status === "Submitted");
  console.log(`\n${counted.length} of ${people.length} people answered (${Math.round(counted.length / people.length * 100)}%), written to ${OUTFILE}`);
  for (const g of forms.GROUPS) {
    const want = people.filter(p => p.qset === g.qset).length, got = counted.filter(r => r.Role === bank.questionnaires[g.qset].name).length;
    console.log(`  ${g.name}: ${got} answered, ${want} on the master sheet`);
  }
  if (notes.length) { console.log(`\nTo look at (${notes.length}):`); notes.forEach(n => console.log("  - " + n)); }
})().catch(e => { console.log(`error: ${e.message}`); process.exit(1); });
