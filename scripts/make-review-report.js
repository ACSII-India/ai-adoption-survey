"use strict";
// Builds a review workbook from a results workbook (the app's Responses and
// Evidence sheets). Works with the Render backup copy or a download from /admin.
//
//   node scripts/make-review-report.js [results.xlsx] [output.xlsx]
//
// Defaults: backup/render-results-latest.xlsx -> backup/AI Survey Review.xlsx
// Only active submissions are counted (Inactive, Test and Superseded rows are left out).
// Confirmed level and score come from the "Assessment" tab when it is there.
// Decisions typed into the review file stay in that file; record final
// decisions on the admin page so they are saved with the results.

const path = require("path");
const ExcelJS = require("exceljs");
const bank = require("../data/questions.json");

const root = path.join(__dirname, "..");
const src = path.resolve(process.argv[2] || path.join(root, "backup", "render-results-latest.xlsx"));
const out = path.resolve(process.argv[3] || path.join(root, "backup", "AI Survey Review.xlsx"));

const DECISIONS = ["Accepted", "Needs more evidence", "Rejected"];
const HEAD_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3864" } };
const HEAD_FONT = { bold: true, color: { argb: "FFFFFFFF" } };

// Workbooks written through Graph keep a leading apostrophe on text that
// looks like a number or formula; drop it so values read cleanly.
const clean = v => {
  if (v && typeof v === "object") v = v.result ?? v.text ?? (v.richText ? v.richText.map(t => t.text).join("") : "");
  if (typeof v === "string" && v.startsWith("'")) v = v.slice(1);
  return v ?? "";
};
const num = v => { const n = Number(clean(v)); return Number.isFinite(n) ? n : 0; };

function readSheet(wb, name) {
  const ws = wb.getWorksheet(name);
  if (!ws) throw new Error(`Sheet "${name}" not found in ${src}. Is this a results workbook?`);
  const head = ws.getRow(1).values.map(clean);
  const rows = [];
  ws.eachRow((row, i) => {
    if (i === 1) return;
    const o = {};
    head.forEach((h, c) => { if (h) o[h] = clean(row.getCell(c).value); });
    if (Object.values(o).some(v => v !== "")) rows.push(o);
  });
  return rows;
}

function table(ws, columns, rows, { widths = {}, wrap = [] } = {}) {
  ws.columns = columns.map(c => ({ header: c, key: c, width: widths[c] || Math.max(12, c.length + 2) }));
  rows.forEach(r => ws.addRow(r));
  const head = ws.getRow(1);
  head.font = HEAD_FONT; head.fill = HEAD_FILL; head.alignment = { vertical: "middle", wrapText: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  wrap.forEach(c => { ws.getColumn(c).alignment = { wrapText: true, vertical: "top" }; });
}

function section(ws, title) {
  if (ws.rowCount) ws.addRow([]);
  const r = ws.addRow([title]);
  r.font = { bold: true, size: 13, color: { argb: "FF1F3864" } };
}

function headerRow(ws, cells) {
  const r = ws.addRow(cells);
  r.eachCell(c => { c.font = HEAD_FONT; c.fill = HEAD_FILL; });
}

async function main() {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(src);
  const responses = readSheet(wb, "Responses");
  const evidence = readSheet(wb, "Evidence");
  // Confirmed results from the assessment job ("Assessment" tab, one row per
  // Submission ID). The levels in Responses come from the answers alone, before
  // any example is judged; the confirmed level is the real result.
  const assessed = new Map(wb.getWorksheet("Assessment") ? readSheet(wb, "Assessment").map(a => [a["Submission ID"], a]) : []);

  // Group departments that differ only in case, spacing or trailing
  // punctuation ("Central Function." = "central  function"). Names from the
  // department list win; otherwise the first spelling seen is used.
  const deptKey = d => String(d).toLowerCase().replace(/[\s.,;:\-_]+$/g, "").replace(/\s+/g, " ").trim();
  const canon = new Map((bank.departments || []).map(d => [deptKey(d), d]));
  responses.forEach(r => {
    const k = deptKey(r.Department || "");
    if (!k) return;
    if (!canon.has(k)) canon.set(k, String(r.Department).trim().replace(/[\s.,;:\-_]+$/g, ""));
    r.Department = canon.get(k);
  });
  evidence.forEach(e => { const k = deptKey(e.Department || ""); if (canon.has(k)) e.Department = canon.get(k); });

  // Inactive (was "Deleted") and Test check-ins are not results; leave them out.
  const active = responses.filter(r => !["Deleted", "Inactive", "Test", "Superseded"].includes(r.Status));
  const activeIds = new Set(active.map(r => r["Submission ID"]));
  const ev = evidence.filter(e => activeIds.has(e["Submission ID"]));
  const pending = ev.filter(e => !e["Reviewer decision"]);
  const levelName = Object.fromEntries(bank.levels.map(l => [l.level, l.name]));
  const avg = a => a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length * 10) / 10 : "";
  const pct = (n, d) => d ? n / d : 0;
  const avg2 = a => a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length * 100) / 100 : "";
  // Exact score, as on the admin page: level + share of the next level's
  // practices confirmed (4 + 1/4 = 4.25), never rounded to one decimal.
  const exactScore = a => {
    const level = Number(a["Confirmed level"]);
    if (!Number.isFinite(level)) return a.Score;
    if (level >= 7) return 7;
    const col = Object.keys(a).find(k => new RegExp(`^L${level + 1} \\(needs \\d+ of \\d+\\)$`).test(k) && String(a[k] ?? "").trim() !== "");
    const total = col ? Number(col.match(/of (\d+)\)$/)[1]) : 0, count = col ? Number(a[col]) : NaN;
    if (!total || !Number.isFinite(count)) return a.Score;
    return Math.round((level + count / total) * 100) / 100;
  };
  active.forEach(r => {
    const a = assessed.get(r["Submission ID"]);
    const lv = a && String(a["Confirmed level"]) !== "" ? Number(a["Confirmed level"]) : NaN;
    r["Confirmed level"] = Number.isFinite(lv) ? lv : "";
    r["Confirmed level name"] = Number.isFinite(lv) ? (a["Level name"] || levelName[lv] || "") : "Not assessed yet";
    r["Confirmed score"] = Number.isFinite(lv) ? Number(exactScore(a)) : "";
  });
  const confirmed = active.filter(r => r["Confirmed level"] !== "");

  const rep = new ExcelJS.Workbook();
  rep.creator = "AI adoption survey";

  // ---- Summary
  const sum = rep.addWorksheet("Summary");
  sum.columns = [{ width: 34 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }];
  const t = sum.addRow(["AI adoption check-in: review report"]);
  t.font = { bold: true, size: 16, color: { argb: "FF1F3864" } };
  const cycles = [...new Set(active.map(r => r.Cycle).filter(Boolean))].join(", ") || "-";
  [["Generated", new Date().toLocaleString()], ["Source file", src], ["Cycle", cycles],
   ["Submissions (active)", active.length], ["Left out (inactive, test or superseded)", responses.length - active.length],
   ["Average score %", avg(active.map(r => num(r["Score %"])))], ["Average level from answers (not confirmed)", avg(active.map(r => num(r["Current level"])))],
   ["Assessed (confirmed level)", confirmed.length], ["Not assessed yet", active.length - confirmed.length],
   ["Average confirmed score", avg2(confirmed.map(r => r["Confirmed score"]))],
   ["Evidence examples", ev.length], ["Examples awaiting review", pending.length]]
    .forEach(([k, v]) => { const r = sum.addRow([k, v]); r.getCell(1).font = { bold: true }; });

  section(sum, "Confirmed level distribution (assessed check-ins)");
  headerRow(sum, ["Level", "People", "Share"]);
  [0, ...bank.levels.map(l => l.level)].forEach(lv => {
    const n = confirmed.filter(r => r["Confirmed level"] === lv).length;
    if (lv === 0 && !n) return;
    const r = sum.addRow([`${lv} ${levelName[lv] || "No level"}`, n, pct(n, confirmed.length)]);
    r.getCell(3).numFmt = "0%";
  });

  section(sum, "Level from answers only (before examples are judged)");
  headerRow(sum, ["Level", "People", "Share"]);
  bank.levels.forEach(l => {
    const n = active.filter(r => num(r["Current level"]) === l.level).length;
    const r = sum.addRow([`${l.level} ${l.name}`, n, pct(n, active.length)]);
    r.getCell(3).numFmt = "0%";
  });

  const groupBy = (key, title) => {
    section(sum, title);
    headerRow(sum, [key, "People", "Assessed", "Avg confirmed score", "Avg level from answers", "Avg score %", ...bank.levels.map(l => `Confirmed L${l.level}`)]);
    const groups = [...new Set(active.map(r => r[key] || "(blank)"))].sort();
    groups.forEach(g => {
      const rs = active.filter(r => (r[key] || "(blank)") === g);
      const rc = rs.filter(r => r["Confirmed level"] !== "");
      const row = sum.addRow([g, rs.length, rc.length, avg2(rc.map(r => r["Confirmed score"])), avg(rs.map(r => num(r["Current level"]))), avg(rs.map(r => num(r["Score %"]))),
        ...bank.levels.map(l => rc.filter(r => r["Confirmed level"] === l.level).length)]);
      row.getCell(4).numFmt = "0.0#";
    });
    if (!groups.length) sum.addRow(["No submissions yet"]);
  };
  if (active.some(r => r.Department)) groupBy("Department", "By department");
  groupBy("Role", "By role questionnaire");
  groupBy("Team role", "By team role");

  section(sum, "Evidence review status");
  headerRow(sum, ["Status", "Examples"]);
  [["Awaiting review", pending.length], ...DECISIONS.map(d => [d, ev.filter(e => e["Reviewer decision"] === d).length])]
    .forEach(r => sum.addRow(r));
  section(sum, "AI rating of examples (a guide for reviewers, not a decision)");
  headerRow(sum, ["AI rating", "Examples"]);
  const ratings = [...new Set(ev.map(e => e["AI rating"] || "Not assessed"))].sort();
  ratings.forEach(x => sum.addRow([x, ev.filter(e => (e["AI rating"] || "Not assessed") === x).length]));
  if (!ratings.length) sum.addRow(["No examples yet"]);

  // ---- People
  const people = active
    .map(r => ({ ...r, "Level name": r["Level name"] || levelName[num(r["Current level"])] || "",
      "Level from answers": r["Current level"] }))
    .sort((a, b) => String(a.Department).localeCompare(String(b.Department)) || String(a.Name).localeCompare(String(b.Name)));
  const pws = rep.addWorksheet("People");
  table(pws,
    ["Employee ID", "Name", "Email", "Department", "Team role", "Role", "Status", "Confirmed score", "Confirmed level",
     "Confirmed level name", "Level from answers", "Level name", "Score %",
     "Provisional tier", "Examples", "Examples accepted", "Examples to review", "Submitted at (UTC)", "Submission ID"],
    people.map(r => ({ ...r, "Employee ID": String(r["Respondent ID (Employee ID)"] ?? "") })),
    { widths: { Name: 24, Email: 30, Department: 18, "Team role": 22, Role: 22, "Submitted at (UTC)": 22, "Confirmed level name": 20 } });
  pws.getColumn("Confirmed score").numFmt = "0.0#";
  pws.getColumn("Confirmed score").font = { bold: true };
  pws.getRow(1).font = HEAD_FONT;
  pws.getCell(1, pws.getColumn("Level from answers").number).note = "From the A-E answers alone, before the examples are judged. Not the result.";
  pws.getCell(1, pws.getColumn("Level name").number).value = "Level name (answers)";

  // ---- Review queue
  const qws = rep.addWorksheet("Review queue");
  const qcols = ["Submission ID", "Name", "Department", "Questionnaire", "Question ID", "Level", "Use case", "Answer",
    "Example", "Follow-up question", "Follow-up answer", "Link", "AI rating", "AI summary", "AI reason",
    "Reviewer decision", "Reviewer notes"];
  table(qws, qcols, pending.sort((a, b) => num(b.Level) - num(a.Level)), {
    widths: { Name: 22, "Use case": 30, Example: 60, "Follow-up question": 36, "Follow-up answer": 50, "AI summary": 40,
      "AI reason": 36, "Reviewer decision": 20, "Reviewer notes": 36, Link: 30 },
    wrap: ["Use case", "Example", "Follow-up question", "Follow-up answer", "AI summary", "AI reason", "Reviewer notes"]
  });
  const dcol = qcols.indexOf("Reviewer decision") + 1;
  for (let r = 2; r <= pending.length + 1; r++) {
    qws.getRow(r).getCell(dcol).dataValidation = { type: "list", allowBlank: true, formulae: [`"${DECISIONS.join(",")}"`] };
  }

  // ---- All evidence (including reviewed)
  table(rep.addWorksheet("All evidence"),
    ["Submission ID", "Name", "Department", "Question ID", "Level", "Use case", "Answer", "Example", "AI rating",
     "Reviewer decision", "Reviewer notes", "Reviewed by", "Reviewed on (UTC)"],
    ev, { widths: { Name: 22, "Use case": 30, Example: 60, "Reviewer notes": 36 }, wrap: ["Use case", "Example", "Reviewer notes"] });

  await rep.xlsx.writeFile(out);
  console.log(`Review report: ${out}`);
  console.log(`  ${active.length} submission(s), ${ev.length} example(s), ${pending.length} awaiting review`);
}

main().catch(e => {
  console.error(e.code === "ENOENT" || /File not found/.test(e.message) ? `Results file not found: ${src}` : e.message);
  process.exit(1);
});
