"use strict";
// Shared by forms-build.js and forms-to-results.js: which questions each
// Microsoft Form has, the people per form, and matching the Forms answers back
// to the survey's question IDs and A-E letters.

const path = require("path");
const ExcelJS = require("exceljs");
const bank = require("../data/questions.json");

const ROOT = path.join(__dirname, "..");
const PEOPLE_XLSX = process.env.PEOPLE_XLSX || path.join(ROOT, "..", "mis-dashboard", "docs", "ACSII_Employee_Master_Standard.xlsx");
// Levels in scope for the Forms check-in (Levels 5-7 come back when the scope is redefined).
const MAX_LEVEL = 4;
const LETTERS = ["A", "B", "C", "D", "E"];
const TEAM = "Central Function team";
const SUBJECT = "AI adoption check-in: your 5-minute form";

// Biggest group first, the order the forms are numbered and sent in.
const GROUPS = [
  { qset: "DEV", name: "Developer" }, { qset: "QA", name: "QA and SDET" }, { qset: "TL", name: "Tech Lead" },
  { qset: "PM", name: "Delivery and Project Manager" }, { qset: "ARC", name: "Architect" }, { qset: "DE", name: "Data Engineer" }
];
const formTitle = g => `AI adoption check-in: ${g.name}`;
const INTRO = `This check-in shows how you use AI in your work today. There are no right or wrong answers, and it is not a test of you: pick the option that is true for you now. It takes about 5 minutes.`;

// A form's questions: the role questions and the shared ones up to MAX_LEVEL, level by level.
// `col` is the results workbook column (R01-R20 role, C01-C10 shared), by position as on the survey.
function formQuestions(qset) {
  const role = bank.questionnaires[qset].questions.map((q, i) => ({ ...q, col: "R" + String(i + 1).padStart(2, "0") }));
  const cross = bank.cross.map((q, i) => ({ ...q, col: "C" + String(i + 1).padStart(2, "0") }));
  const out = [];
  for (let l = 1; l <= MAX_LEVEL; l++) out.push(...role.filter(q => q.level === l), ...cross.filter(q => q.level === l));
  return out.map(q => ({ ...q, options: bank.scales[String(q.level)] }));
}

function emailText(g, deadline) {
  return `Hi,

Please take the AI adoption check-in for your role (${g.name}). It has ${formQuestions(g.qset).length} multiple-choice questions and takes about 5 minutes.

[form link]

Open the link and sign in with your company account if asked; the form records your name, so you do not need to enter it. Please answer by ${deadline}.

There are no right or wrong answers: pick the option that is true for you today.

Thank you,
${TEAM}`;
}

const cellText = v => (v && typeof v === "object" ? (v.text || v.result || (v.richText || []).map(t => t.text).join("") || "") : String(v ?? "")).trim();

// The standard master sheet, with the questionnaire for each person's role.
async function readPeople(file = PEOPLE_XLSX) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.getWorksheet("Employees");
  if (!ws) throw new Error(`no "Employees" tab in ${file}`);
  const h = ws.getRow(1).values.map(cellText);
  const col = n => h.indexOf(n);
  for (const n of ["Employee ID", "Full Name", "Work Email", "Role"]) if (col(n) < 1) throw new Error(`column "${n}" missing in ${file}`);
  const out = [];
  ws.eachRow((r, i) => {
    if (i === 1) return;
    const v = n => (col(n) > 0 ? cellText(r.getCell(col(n)).value) : "");
    const p = { empId: v("Employee ID"), name: v("Full Name"), email: v("Work Email").toLowerCase(), role: v("Role"), manager: v("Reporting Manager") };
    if (!p.name || !p.email) return;
    const teamRole = (bank.roleAliases || {})[p.role] || p.role;
    const m = bank.roleMap.find(x => x.teamRole === teamRole);
    out.push({ ...p, teamRole: m ? m.teamRole : "", qset: m ? m.questionnaire : "" });
  });
  return out;
}

// Matching Forms text back to the survey: exact after tidying, else the closest by shared words.
const norm = s => String(s || "").toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z0-9]+/g, " ").trim();
function similarity(a, b) {
  const A = new Set(norm(a).split(" ").filter(Boolean)), B = new Set(norm(b).split(" ").filter(Boolean));
  if (!A.size || !B.size) return 0;
  let n = 0; for (const w of A) if (B.has(w)) n++;
  return (2 * n) / (A.size + B.size);
}
function bestMatch(text, candidates, key = x => x, min = 0.8) {
  const t = norm(text);
  const exact = candidates.find(c => norm(key(c)) === t);
  if (exact) return exact;
  let best = null, score = 0;
  for (const c of candidates) { const s = similarity(text, key(c)); if (s > score) { score = s; best = c; } }
  return score >= min ? best : null;
}
// "Weekly" -> "D" for a level-2 question.
function letterFor(q, answer) {
  const a = String(answer || "").trim();
  if (!a) return "";
  if (/^[A-E]$/i.test(a)) return a.toUpperCase();
  const hit = bestMatch(a, q.options, x => x, 0.85);
  return hit ? LETTERS[q.options.indexOf(hit)] : null;
}

module.exports = { bank, MAX_LEVEL, LETTERS, TEAM, SUBJECT, GROUPS, INTRO, PEOPLE_XLSX, formTitle, formQuestions, emailText, readPeople, bestMatch, letterFor, norm, cellText };
