"use strict";
// Checks that every check-in the assessment job has finished really has its
// rows in the results workbook, and can put back any that are missing.
//
//   node scripts/verify-assessment-rows.js [--repair] [--in <file.xlsx>]
//
// Why this exists: assessment/auto/run-auto.js marks a person done in
// state.json even when the upload came back savedToWorkbook:false, and
// syncReports() only re-sends a report the survey has lost - not rows the
// workbook never received. Without this check such a person keeps their report
// but never appears in the Assessment tabs, and nothing retries.
//
// --repair re-uploads the payload kept in assessment/auto/reports/<id>.json,
// which re-saves both Assessment tabs. Safe to run repeatedly: the save
// replaces that submission's rows rather than adding more.
// Needs RESULTS_TOKEN (environment or assessment/auto/results-token.txt) and RENDER_URL.

const fs = require("fs");
const path = require("path");
const ExcelJS = require("exceljs");

const ROOT = path.join(__dirname, "..");
const url = (process.env.RENDER_URL || "https://tech-adoption.onrender.com").replace(/\/$/, "");
const repair = process.argv.includes("--repair");
const inArg = process.argv.indexOf("--in") >= 0 ? process.argv[process.argv.indexOf("--in") + 1] : null;

function token() {
  if (process.env.RESULTS_TOKEN) return process.env.RESULTS_TOKEN.trim();
  try { return fs.readFileSync(path.join(ROOT, "assessment", "auto", "results-token.txt"), "utf8").trim(); } catch (_) { return ""; }
}

const clean = v => String(v ?? "").replace(/^'/, "").trim();

function sheetRows(wb, name) {
  const ws = wb.getWorksheet(name);
  if (!ws) return [];
  const H = ws.getRow(1).values.slice(1).map(v => String(v ?? ""));
  const out = [];
  for (let n = 2; n <= ws.rowCount; n++) {
    const r = ws.getRow(n), o = {};
    H.forEach((h, i) => o[h] = r.getCell(i + 1).value);
    if (Object.values(o).some(v => clean(v) !== "")) out.push(o);
  }
  return out;
}

(async () => {
  const tok = token();
  let file = inArg;
  if (!file) {
    if (!tok) { console.log("no RESULTS_TOKEN"); process.exit(2); }
    const r = await fetch(`${url}/api/results/download`, { headers: { Authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(150000) });
    if (!r.ok) { console.log(`download failed: HTTP ${r.status}`); process.exit(2); }
    file = path.join(require("os").tmpdir(), `verify-${process.pid}.xlsx`);
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);

  const responses = sheetRows(wb, "Responses");
  const assessed = new Set(sheetRows(wb, "Assessment").map(r => clean(r["Submission ID"])));
  const evidenceBySub = {};
  for (const r of sheetRows(wb, "Assessment evidence")) {
    const id = clean(r["Submission ID"]);
    evidenceBySub[id] = (evidenceBySub[id] || 0) + 1;
  }

  // Only live check-ins are expected to carry an assessment.
  const live = responses.filter(r => clean(r.Status) === "Submitted");
  const state = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "assessment", "auto", "state.json"), "utf8")); } catch (_) { return {}; } })();
  const doneIds = new Set();
  for (const cycle of Object.values(state)) for (const v of Object.values(cycle || {})) if (v && v.submissionId) doneIds.add(v.submissionId);

  console.log(`workbook: ${responses.length} response rows, ${live.length} Submitted, ${assessed.size} with Assessment rows\n`);

  const gaps = [];
  for (const r of live) {
    const id = clean(r["Submission ID"]);
    const name = clean(r.Name), examples = Number(clean(r.Examples) || 0);
    const hasA = assessed.has(id), nEv = evidenceBySub[id] || 0;
    const jobDone = doneIds.has(id);
    let verdict;
    if (hasA && (examples === 0 || nEv > 0)) verdict = "OK";
    else if (!jobDone) verdict = "waiting for the job";
    else { verdict = "GAP"; gaps.push({ id, name, hasA, nEv, examples }); }
    console.log(`  ${verdict.padEnd(20)} ${id}  ${name}  (examples ${examples}, assessment row ${hasA ? "yes" : "NO"}, evidence rows ${nEv})`);
  }

  if (!gaps.length) { console.log("\nAll finished check-ins have their assessment rows in the workbook."); process.exit(0); }

  console.log(`\n${gaps.length} check-in(s) finished by the job but missing rows in the workbook.`);
  if (!repair) { console.log("Re-run with --repair to put them back from assessment/auto/reports/."); process.exit(1); }

  let fixed = 0;
  for (const g of gaps) {
    const kept = path.join(ROOT, "assessment", "auto", "reports", `${g.id}.json`);
    if (!fs.existsSync(kept)) { console.log(`  ${g.id}: no kept payload, cannot repair (re-run the assessment for this person)`); continue; }
    const r = await fetch(`${url}/api/results/upload`, {
      method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
      body: fs.readFileSync(kept), signal: AbortSignal.timeout(120000)
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.savedToWorkbook) { console.log(`  ${g.id}: rows restored`); fixed++; }
    else console.log(`  ${g.id}: repair failed (HTTP ${r.status}, savedToWorkbook ${j.savedToWorkbook})`);
  }
  console.log(`\nrepaired ${fixed} of ${gaps.length}`);
  process.exit(fixed === gaps.length ? 0 : 1);
})().catch(e => { console.log(`error: ${e.message}`); process.exit(2); });
