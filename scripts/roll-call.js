"use strict";
// Who was invited, who checked in, and whether their assessment reached the
// workbook. Written for the 4 December 2026 round, where everyone is asked to
// submit by one deadline and nothing may be quietly missing afterwards.
//
//   node scripts/roll-call.js [--list <addresses file>] [--in <file.xlsx>] [--csv <out.csv>]
//
// The address file may be one per line or separated by ";" or "," (the mailer's
// BCC list works as it is). Default: the Level 3-4 invite list in mis-dashboard.
// Without --in it reads the live workbook, so it reports the real position.
//
// Exit 0 when every invitee who checked in has their level in the workbook,
// 1 when someone is missing one, 2 when it could not look.

const fs = require("fs");
const path = require("path");
const ExcelJS = require("exceljs");

const ROOT = path.join(__dirname, "..");
const url = (process.env.RENDER_URL || "https://tech-adoption.onrender.com").replace(/\/$/, "");
const arg = n => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
const LIST = arg("--list") || path.join(ROOT, "..", "mis-dashboard", "ai-competency", "Inputs", "mailers", "bcc_level3-4.txt");
const clean = v => String(v ?? "").replace(/^'/, "").trim();

function tok() {
  if (process.env.RESULTS_TOKEN) return process.env.RESULTS_TOKEN.trim();
  try { return fs.readFileSync(path.join(ROOT, "assessment", "auto", "results-token.txt"), "utf8").trim(); } catch (_) { return ""; }
}
function rowsOf(wb, name) {
  const ws = wb.getWorksheet(name); if (!ws) return [];
  const H = ws.getRow(1).values.slice(1).map(v => String(v ?? "")); const out = [];
  for (let n = 2; n <= ws.rowCount; n++) { const r = ws.getRow(n), o = {};
    H.forEach((h, i) => o[h] = r.getCell(i + 1).value);
    if (Object.values(o).some(v => clean(v) !== "")) out.push(o); }
  return out;
}

(async () => {
  const invited = [...new Set(fs.readFileSync(LIST, "utf8").split(/[;,\s]+/).map(s => s.trim().toLowerCase()).filter(s => s.includes("@")))];

  let file = arg("--in");
  if (!file) {
    const t = tok(); if (!t) { console.log("no RESULTS_TOKEN"); process.exit(2); }
    const r = await fetch(`${url}/api/results/download`, { headers: { Authorization: `Bearer ${t}` }, signal: AbortSignal.timeout(150000) });
    if (!r.ok) { console.log(`download failed: HTTP ${r.status}`); process.exit(2); }
    file = path.join(require("os").tmpdir(), `rollcall-${process.pid}.xlsx`);
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(file);

  const live = rowsOf(wb, "Responses").filter(r => clean(r.Status) === "Submitted");

  // Render keeps the trial workbook in memory. A download taken while it is
  // restarting comes back valid but empty, and reporting that as "nobody
  // checked in" would be worse than not reporting at all. If the local backup
  // knows of check-ins the download does not, refuse to answer.
  if (!arg("--in")) {
    try {
      const prev = new ExcelJS.Workbook();
      await prev.xlsx.readFile(path.join(ROOT, "backup", "render-results-latest.xlsx"));
      const was = rowsOf(prev, "Responses").filter(r => clean(r.Status) === "Submitted").length;
      if (was > live.length) {
        console.log(`REFUSING TO REPORT: the survey returned ${live.length} check-in(s) but the backup holds ${was}.`);
        console.log("Render is most likely restarting. Run scripts/backup-from-render.sh (it restores), then try again.");
        process.exit(2);
      }
    } catch (_) { /* no backup to compare with: report what the survey says */ }
  }
  const bySub = {}; for (const a of rowsOf(wb, "Assessment")) bySub[clean(a["Submission ID"])] = a;
  const evCount = {}; for (const e of rowsOf(wb, "Assessment evidence")) { const k = clean(e["Submission ID"]); evCount[k] = (evCount[k] || 0) + 1; }
  const byEmail = {}; for (const r of live) byEmail[clean(r.Email).toLowerCase()] = r;

  const out = [], tally = { done: 0, awaiting: 0, notIn: 0 };
  for (const em of invited) {
    const r = byEmail[em];
    if (!r) { out.push({ em, state: "NOT CHECKED IN", level: "", id: "" }); tally.notIn++; continue; }
    const id = clean(r["Submission ID"]), a = bySub[id];
    if (a) { out.push({ em, state: "assessed", level: `${clean(a["Confirmed level"])} ${clean(a["Level name"])}`.trim(), id, ev: evCount[id] || 0, name: clean(r.Name) }); tally.done++; }
    else { out.push({ em, state: "AWAITING ASSESSMENT", level: "", id, name: clean(r.Name) }); tally.awaiting++; }
  }
  const extra = live.filter(r => !invited.includes(clean(r.Email).toLowerCase()));

  console.log(`invited ${invited.length}  |  assessed ${tally.done}  |  checked in, not yet assessed ${tally.awaiting}  |  not checked in ${tally.notIn}`);
  if (extra.length) console.log(`also checked in but not on the invite list: ${extra.length} (${extra.map(r => clean(r.Email)).join(", ")})`);

  const show = out.filter(o => o.state !== "assessed");
  if (show.length) {
    console.log("\nstill outstanding:");
    for (const o of show) console.log(`  ${o.state.padEnd(22)} ${o.em}${o.id ? "  " + o.id : ""}`);
  }
  if (tally.done) {
    console.log("\nassessed:");
    for (const o of out.filter(o => o.state === "assessed")) console.log(`  Level ${o.level.padEnd(14)} ${o.em.padEnd(34)} ${o.name} (evidence rows ${o.ev})`);
  }

  const csv = arg("--csv");
  if (csv) {
    const q = s => `"${String(s ?? "").replace(/"/g, '""')}"`;
    fs.writeFileSync(csv, ["Email,Name,State,Level,Submission ID,Evidence rows",
      ...out.map(o => [o.em, o.name || "", o.state, o.level, o.id, o.ev ?? ""].map(q).join(","))].join("\n") + "\n");
    console.log(`\nwritten: ${csv}`);
  }
  process.exit(tally.awaiting ? 1 : 0);
})().catch(e => { console.log(`error: ${e.message}`); process.exit(2); });
