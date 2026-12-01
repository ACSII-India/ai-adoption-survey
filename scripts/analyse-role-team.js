"use strict";
// AI adoption assessment by individual, role, project team, tech lead team and BU,
// from the Microsoft Forms responses, for a dashboard.
//
//   node scripts/analyse-role-team.js [--responses <xlsx>] [--roles <xlsx>] [--pmo <xlsx>] [--out <xlsx>]
//
// Levels use the standard rule engine (assessment/lib.js, RUBRIC.md, rules.json):
// a practice counts at C+ (Levels 1-2) or D+ (Levels 3-4); a level is reached when at
// least half its practices count, without skipping. This phase assesses Levels 1-4
// only: answers to the Level 5-7 questions are not used (a later phase).
// A person on several projects counts as a full member of each project team.

const fs = require("fs");
const path = require("path");
const ExcelJS = require("exceljs");
const lib = require("../assessment/lib");
const forms = require("./forms-lib");
const { bank, rules, LETTERS } = lib;

const ROOT = path.join(__dirname, "..");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const RESP = arg("--responses", path.join(ROOT, "backup", "AI_Adoption_Responses_by_Role.xlsx"));
const ROLES = arg("--roles", path.join(ROOT, "backup", "ACSII_Role-wise_Employee_List.xlsx"));
const PMO = arg("--pmo", (() => {
  const d = path.join(ROOT, "..", "mis-dashboard", "docs");
  const f = fs.readdirSync(d).filter(x => /^PMO_Mastersheet_\d{8}-\d{6}\.xlsx$/.test(x)).sort().pop();
  return path.join(d, f);
})());
const OUT = arg("--out", path.join(ROOT, "backup", "AI Adoption Assessment - Role, Individual, Project.xlsx"));

const ct = v => (v && typeof v === "object" ? (v instanceof Date ? v.toISOString() : v.text || (v.result !== undefined ? String(v.result) : "") || (v.richText || []).map(t => t.text).join("")) : String(v ?? "")).trim();
const rowVals = r => Array.from(r.values, ct);
const tidy = s => String(s || "").replace(/\s+/g, " ").trim();
const BU_FIX = s => tidy(s).replace(/Enterprsise/i, "Enterprise").replace(/infrastrusture/i, "Infrastructure");
const pct = (a, b) => (b ? a / b : null);
const round1 = x => (x === null || x === undefined ? null : Math.round(x * 10) / 10);
const avg = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const issues = [];
const issue = (area, who, what, action) => issues.push({ area, who, what, action });

const FORM_QSET = { "dev": "DEV", "tl": "TL", "qa/sdet": "QA", "dm/pm": "PM", "architect": "ARC", "de": "DE" };
const QSET_LABEL = { DEV: "Developer", TL: "Tech Lead", QA: "QA / SDET", PM: "DM / PM", ARC: "Architect", DE: "Data Engineer" };
const ROLE_ORDER = ["Developer", "Tech Lead", "QA / SDET", "DM / PM", "Architect", "Data Engineer"];
const LEVEL_NAME = L => rules.levelNames[String(L)];
const CONFIRM_MAX = 4;
const PLURAL = { "Developer": "Developers", "Tech Lead": "Tech Leads", "QA / SDET": "QA / SDETs", "DM / PM": "DMs / PMs", "Architect": "Architects", "Data Engineer": "Data Engineers", "All": "people" };

// ---------- 1. Invited people (role-wise list) ----------
async function readRoleList() {
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(ROLES);
  const ws = wb.getWorksheet("Role-wise List");
  const out = []; let role = "";
  ws.eachRow((r, i) => {
    const v = rowVals(r);
    if (/^\d+ people$/i.test(v[5] || "") || (v[1] && !v[2] && ROLE_ORDER.includes(tidy(v[1])))) { role = tidy(v[1]); return; }
    if (!/^\d+$/.test(v[1] || "") || !role) return;
    out.push({ empId: tidy(v[2]).toUpperCase(), name: tidy(v[3]), email: tidy(v[4]).toLowerCase(), roleGroup: role, response: tidy(v[5]), formUsed: tidy(v[6]) });
  });
  return out;
}

// ---------- 2. Responses (one tab per role group, blocks per form used) ----------
async function readResponses() {
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(RESP);
  const people = [];
  for (const ws of wb.worksheets) {
    if (["Summary", "Duplicates Removed"].includes(ws.name)) continue;
    let head = null;
    ws.eachRow((r, i) => {
      const v = rowVals(r);
      if (v[3] === "Form used") { head = v; return; }
      if (!head || !v[8] || !/^[A-Z]{4,5}-\d+$/i.test(v[1] || "")) return;
      const form = (v[3] || "").toLowerCase().replace(/\s+/g, "");
      const qset = FORM_QSET[form];
      if (!qset) { issue("Responses", `${v[8]} (${v[1]})`, `Unknown form "${v[3]}"`, "Left out"); return; }
      // Answer columns: the question headers, in form order (not Points / Feedback columns,
      // not the extra GQ- question about the manager, which is not part of the levels).
      const cols = head.map((h, j) => ({ h, j })).filter(x => x.j > 8 && /^(?!points|feedback|GQ)[A-Z]{2,3}\s*-\s*[RC]\s*\d/i.test(x.h));
      const gq = head.findIndex((h, j) => j > 8 && /^GQ-/i.test(h));
      const qs = lib.bank.questionnaires[qset].questions.concat(bank.cross);
      const blk = blockCheck(ws.name, head, cols, qset, qs);
      const answers = {}, unmatched = [];
      qs.forEach((q, k) => {
        const c = cols[k]; if (!c || q.level > CONFIRM_MAX || blk.dropped.has(q.id)) return;
        const raw = tidy(v[c.j]);
        if (!raw) return;
        const opts = bank.scales[String(q.level)];
        const hit = forms.bestMatch(raw, opts, x => x, 0.75);
        if (hit) answers[q.id] = LETTERS[opts.indexOf(hit)];
        else unmatched.push(`${q.id} "${raw}"`);
      });
      people.push({ empId: tidy(v[1]).toUpperCase(), name: tidy(v[8]), email: tidy(v[7]).toLowerCase(), roleGroupTab: tidy(v[2]), formUsed: v[3], qset,
        completed: v[6] || v[5], answers, unmatched, tab: ws.name, dropped: blk.dropped, relabel: blk.relabel, managerConnect: gq > 0 ? tidy(v[gq]) : "" });
    });
  }
  return people;
}

// ---------- 2b. Response tracker format (AI_Adoption_Response_Tracker*.xlsx) ----------
// "Response Tracker" tab: everyone invited, with role group (headers on row 4).
// One tab per form ("Dev form", "TL form", ...): the responses kept after removing
// duplicates (headers on row 4; 2 Employee ID, 3 Name, 4 Email, 5 Role in list,
// 6 Cross-role, 7 Response ID, 8 Submitted on, then the 30 questions and GQ-C11).
const TRACKER_TAB_QSET = { "dev form": "DEV", "tl form": "TL", "qa-sdet form": "QA", "dm-pm form": "PM", "architect form": "ARC", "de form": "DE" };
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const trackerDate = s => { const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{1,2}):(\d{2})/.exec(s || ""); return m ? `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, "0")}-${m[1].padStart(2, "0")} ${m[4].padStart(2, "0")}:${m[5]}` : s; };
const isTracker = wb => !!wb.getWorksheet("Response Tracker");
function headerRow(ws, first) { let n = 0; ws.eachRow((r, i) => { if (!n && tidy(ct(r.getCell(1).value)) === first) n = i; }); return n; }

function readTracker(wb) {
  const rt = wb.getWorksheet("Response Tracker");
  const h0 = headerRow(rt, "Sr. No");
  const H = rowVals(rt.getRow(h0)).map(tidy), c = n => H.indexOf(n);
  const invited = [];
  rt.eachRow((r, i) => {
    if (i <= h0) return; const v = rowVals(r);
    const id = tidy(v[c("Employee ID")]).toUpperCase(); if (!id) return;
    invited.push({ empId: id, name: tidy(v[c("Employee Name")]), email: tidy(v[c("Employee Email ID")]).toLowerCase(), roleGroup: tidy(v[c("Role")]), response: tidy(v[c("Response")]), formUsed: tidy(v[c("Form used")]) });
  });
  const people = [];
  for (const ws of wb.worksheets) {
    const qset = TRACKER_TAB_QSET[ws.name.trim().toLowerCase()]; if (!qset) continue;
    const hr = headerRow(ws, "Sr. No"); if (!hr) { issue("Responses", `${ws.name} tab`, "No header row (Sr. No)", "Tab left out"); continue; }
    const head = rowVals(ws.getRow(hr)), hc = n => head.findIndex(x => tidy(x) === n);
    const cols = head.map((h, j) => ({ h, j })).filter(x => x.j > 8 && /^(?!points|feedback|GQ)[A-Z]{2,3}\s*-\s*[RC]\s*\d/i.test(x.h));
    const gq = head.findIndex((h, j) => j > 8 && /^GQ-/i.test(h));
    const qs = bank.questionnaires[qset].questions.concat(bank.cross);
    const blk = blockCheck(ws.name, head, cols, qset, qs);
    ws.eachRow((r, i) => {
      if (i <= hr) return; const v = rowVals(r);
      const id = tidy(v[hc("Employee ID")]).toUpperCase(); if (!/^[A-Z]{4,5}-\d+$/.test(id)) return;
      const answers = {}, unmatched = [];
      qs.forEach((q, k) => {
        const col = cols[k]; if (!col || q.level > CONFIRM_MAX || blk.dropped.has(q.id)) return;
        const raw = tidy(v[col.j]); if (!raw) return;
        const opts = bank.scales[String(q.level)];
        const hit = forms.bestMatch(raw, opts, x => x, 0.75);
        if (hit) answers[q.id] = LETTERS[opts.indexOf(hit)]; else unmatched.push(`${q.id} "${raw}"`);
      });
      people.push({ empId: id, name: tidy(v[hc("Employee Name")]), email: tidy(v[hc("Email")]).toLowerCase(), roleGroupTab: tidy(v[hc("Role in list")]), formUsed: ws.name, qset,
        completed: trackerDate(tidy(v[hc("Submitted on")])), answers, unmatched, tab: ws.name, dropped: blk.dropped, relabel: blk.relabel, managerConnect: gq > 0 ? tidy(v[gq]) : "" });
    });
  }
  // Record what the tracker already cleaned up.
  const dup = wb.getWorksheet("Duplicates removed");
  if (dup) {
    const dh = headerRow(dup, "Sr. No"); let n = 0;
    dup.eachRow((r, i) => { if (i > dh && tidy(ct(r.getCell(2).value))) n++; });
    if (n) issue("Responses", `${n} duplicate responses`, `Removed in the source file (${tidy(ct(dup.getRow(2).getCell(1).value))})`, "Not read: only the kept responses are assessed");
  }
  return { invited, people };
}

// Question wording check, once per block of the responses file: each Level 1-4 column's
// question text against the questionnaire at that position.
//  - the text is another question of the form (a repeat): dropped, not scored;
//  - the text is a different question not in the questionnaire: scored as asked, relabelled.
const blocks = new Map();
const qtext = h => h.replace(/^[A-Z]{2,3}\s*-\s*[RC]\s*\d+\s*-?\s*[^:\n]*[:\n]\s*/, "").replace(/\s+/g, " ").trim();
function blockCheck(tab, head, cols, qset, qs) {
  if (blocks.has(head)) return blocks.get(head);
  const out = { dropped: new Set(), relabel: {} };
  if (cols.length !== 30) issue("Question headers", `${tab} tab, ${QSET_LABEL[qset]} form`, `${cols.length} question columns (30 expected)`, "Read by position");
  qs.forEach((q, k) => {
    if (q.level > CONFIRM_MAX || !cols[k]) return;
    const t = qtext(cols[k].h);
    if (forms.bestMatch(t, [q.text], x => x, 0.7)) return;
    const other = forms.bestMatch(t, qs.filter(x => x.id !== q.id), x => x.text, 0.8);
    if (other) {
      out.dropped.add(q.id);
      issue("Question wording", `${tab} tab, ${QSET_LABEL[qset]} form, ${q.id} (${q.useCase}, Level ${q.level})`, `The form asked ${other.id} here instead ("${t.slice(0, 90)}"), so ${q.id} was not asked`, `Not scored: Level ${q.level} has one practice fewer for these people (the number needed is half of what was asked)`);
    } else if (forms.bestMatch(t, [q.text], x => x, 0.45)) {
      issue("Question wording", `${tab} tab, ${QSET_LABEL[qset]} form, ${q.id} (${q.useCase}, Level ${q.level})`, `Small wording difference: "${t.slice(0, 110)}"`, "Same practice: scored as normal");
    } else {
      out.relabel[q.id] = `${q.useCase} (form asked: ${t.replace(/^How often do you (use AI to )?/i, "").replace(/\?$/, "").slice(0, 60)})`;
      issue("Question wording", `${tab} tab, ${QSET_LABEL[qset]} form, ${q.id} (${q.useCase}, Level ${q.level})`, `The form's wording differs: "${t.slice(0, 110)}"`, `Scored as asked (same level and answer scale), labelled "${out.relabel[q.id]}"`);
    }
  });
  blocks.set(head, out);
  return out;
}

// ---------- 3. PMO master sheet ----------
async function readPmo() {
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(PMO);
  const names = {};
  const jk = wb.getWorksheet("JIRA_Key");
  if (jk) jk.eachRow((r, i) => { const v = rowVals(r); if (i > 1 && v[3]) names[tidy(v[3]).toUpperCase()] = tidy(v[4]); });
  const ws = wb.getWorksheet("ACSII");
  const h = rowVals(ws.getRow(1)).map(tidy);
  const c = n => h.findIndex(x => x.toLowerCase() === n.toLowerCase());
  const out = new Map();
  ws.eachRow((r, i) => {
    if (i === 1) return;
    const v = rowVals(r), g = n => tidy(v[c(n)]);
    const id = g("Employee ID").toUpperCase(); if (!id) return;
    const keys = g("Jira Project Key").split(/[,;]\s*/).map(k => k.trim().toUpperCase()).filter(k => k && k !== "NA");
    const pnames = g("Jira Project Name").split(/,\s*/);
    const alloc = {};
    for (const m of g("% Allocation").matchAll(/([A-Z0-9]+)\s*(\d+(?:\.\d+)?)\s*%/gi)) alloc[m[1].toUpperCase()] = Number(m[2]);
    const projects = keys.map((k, n) => ({ key: k, name: names[k] || pnames[n] || "", alloc: alloc[k] ?? (keys.length === 1 ? 100 : Math.round(100 / keys.length)) }));
    out.set(id, { empId: id, name: g("Full Name"), email: g("Work Email").toLowerCase(), jobTitle: g("Job Title"), manager: g("ACSII Reporting Manager"),
      bu: BU_FIX(g("Business Unit")), masterRole: tidy(g("Role")), vertical: tidy(g("BU verticals")), techLead: /^(NA|N\/A|-)?$/i.test(g("ACSII Tech Team Lead")) ? "" : g("ACSII Tech Team Lead"), projects });
  });
  return out;
}

// ---------- group measures ----------
function groupStats(members, respondedIds, byId) {
  const resp = members.filter(id => respondedIds.has(id)).map(id => byId.get(id));
  const n = members.length, r = resp.length;
  const conf = resp.map(p => p.conf.level);
  const dist = L => resp.filter(p => p.conf.level === L).length;
  const reliable = r >= rules.groups.minPeopleForGroupLevel && pct(r, n) >= rules.groups.minCoverageForGroupLevel;
  const why = [r < rules.groups.minPeopleForGroupLevel ? `fewer than ${rules.groups.minPeopleForGroupLevel} responses` : "", pct(r, n) < rules.groups.minCoverageForGroupLevel ? `coverage below ${rules.groups.minCoverageForGroupLevel * 100}%` : ""].filter(Boolean).join("; ");
  const gl = lib.median(conf);
  return {
    "Members": n, "Responded": r, "Coverage %": pct(r, n), "Reliability": !r ? "No responses" : reliable ? "Reliable" : `Indicative (${why})`,
    "Team level": gl, "Team level name": gl === null ? "" : LEVEL_NAME(gl), "Average score": round1(avg(resp.map(p => p.conf.score))),
    "Lowest level": r ? Math.min(...conf) : null, "Highest level": r ? Math.max(...conf) : null,
    "At L0": dist(0), "At L1": dist(1), "At L2": dist(2), "At L3": dist(3), "At L4": dist(4),
    "% at Level 3+": pct(resp.filter(p => p.conf.level >= 3).length, r), "% at Level 4": pct(resp.filter(p => p.conf.level >= 4).length, r),
    "Gap to Level 4 (avg practices still needed)": round1(avg(resp.map(p => p.gap4))),
    "Shared practices in place %": avg(resp.map(p => p.crossScore)),
    _resp: resp
  };
}

(async () => {
  const respWb = new ExcelJS.Workbook(); await respWb.xlsx.readFile(RESP);
  const TRACKER = isTracker(respWb);
  const { invited, people: responses } = TRACKER ? readTracker(respWb) : { invited: await readRoleList(), people: await readResponses() };
  const pmo = await readPmo();
  const invitedById = new Map(invited.map(p => [p.empId, p]));

  // One response per person (the source file already removed one duplicate).
  const byId = new Map();
  for (const r of responses) {
    if (byId.has(r.empId)) { issue("Responses", `${r.name} (${r.empId})`, "Answered twice in the responses file", "Later row ignored"); continue; }
    byId.set(r.empId, r);
  }

  // Score each respondent with the standard engine.
  for (const p of byId.values()) {
    const qs = bank.questionnaires[p.qset].questions.concat(bank.cross).filter(q => !p.dropped.has(q.id)).map(q => (p.relabel[q.id] ? { ...q, useCase: p.relabel[q.id] } : q));
    const s = lib.score({ questions: qs, answers: p.answers, evidence: [] }, {});
    p.questions = qs; p.practices = s.practices.filter(x => x.level <= CONFIRM_MAX);
    p.conf = { ...s.conf, level: Math.min(s.conf.level, CONFIRM_MAX) };
    p.conf.score = p.conf.level >= CONFIRM_MAX ? CONFIRM_MAX : s.conf.score;
    const shared = p.practices.filter(x => x.id.startsWith("CR-"));
    p.crossScore = shared.length ? shared.filter(x => x.confirmed).length / shared.length : 0;
    const letters = p.practices.map(x => x.answer).filter(Boolean);
    const top = Math.max(0, ...LETTERS.map(l => letters.filter(x => x === l).length));
    p.flags = letters.length && top / letters.length >= rules.flags.sameAnswerShare ? ["Same answer everywhere"] : [];
    // Practices still needed to reach Level 4 (sum over Levels 1-4 not yet reached).
    p.gap4 = s.conf.per.slice(0, 4).reduce((a, x) => a + Math.max(0, x.needed - x.count), 0);
    const nl = p.conf.level < CONFIRM_MAX ? s.conf.per[p.conf.level] : null;
    p.next = nl ? { level: nl.level, still: Math.max(0, nl.needed - nl.count), missing: s.practices.filter(x => x.level === nl.level && !x.confirmed).sort((a, b) => LETTERS.indexOf(b.answer) - LETTERS.indexOf(a.answer)).map(x => x.useCase) } : null;
    const inv = invitedById.get(p.empId);
    p.roleGroup = inv ? inv.roleGroup : p.roleGroupTab;
    p.ownForm = QSET_LABEL[p.qset] === p.roleGroup;
    p.answered = p.practices.filter(x => x.answer).length;
    if (!inv) issue("People", `${p.name} (${p.empId})`, "Responded but not on the role-wise list", `Role group taken from the responses tab: ${p.roleGroupTab}`);
    if (p.answered < p.practices.length) issue("Responses", `${p.name} (${p.empId})`, `${p.practices.length - p.answered} of the ${p.practices.length} Level 1-4 questions not answered`, "Counted as not in place");
    if (p.unmatched.length) issue("Responses", `${p.name} (${p.empId})`, `Answer not recognised: ${p.unmatched.join(", ")}`, "Counted as not answered");
    if (!p.ownForm) issue("Form used", `${p.name} (${p.empId})`, `${p.roleGroup} who answered the ${QSET_LABEL[p.qset]} form`, "Level from that form (all forms share the same level ladder); kept in the role group of the list");
    if (!pmo.has(p.empId)) issue("Projects", `${p.name} (${p.empId})`, "Not on the PMO master sheet (ACSII tab)", "No project, tech lead or BU");
    else if (!pmo.get(p.empId).projects.length) issue("Projects", `${p.name} (${p.empId})`, "No Jira project on the PMO master sheet", "Not in any project team");
  }
  const respondedIds = new Set(byId.keys());

  // Everyone: invited (role list) plus any respondent not on it.
  const everyone = [...invited.map(p => p.empId), ...[...byId.keys()].filter(id => !invitedById.has(id))];

  // ---------- workbook ----------
  const wb = new ExcelJS.Workbook();
  wb.creator = "AI adoption assessment";
  const HEAD = { font: { bold: true, color: { argb: "FFFFFFFF" } }, fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E79" } } };
  function sheet(name, columns, rows, opts = {}) {
    const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1, xSplit: opts.xSplit || 0 }] });
    ws.columns = columns.map(c => ({ header: c.h, key: c.h, width: c.w || Math.min(36, Math.max(10, c.h.length + 2)) }));
    rows.forEach(r => ws.addRow(r));
    const hr = ws.getRow(1); hr.font = HEAD.font; hr.fill = HEAD.fill; hr.alignment = { wrapText: true, vertical: "middle" }; hr.height = 32;
    columns.forEach((c, i) => { if (c.fmt) ws.getColumn(i + 1).numFmt = c.fmt; });
    if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
    // Level columns: a colour scale from red (0) to green (4).
    columns.forEach((c, i) => {
      if (!c.level || !rows.length) return;
      const col = ws.getColumn(i + 1).letter;
      ws.addConditionalFormatting({ ref: `${col}2:${col}${rows.length + 1}`, rules: [{ type: "colorScale", priority: 1, cfvo: [{ type: "num", value: 0 }, { type: "num", value: 2 }, { type: "num", value: c.level }], color: [{ argb: "FFF8696B" }, { argb: "FFFFEB84" }, { argb: "FF63BE7B" }] }] });
    });
    return ws;
  }
  const P = "0%", D1 = "0.0";

  // Read me and parameters
  const rm = wb.addWorksheet("Read me & parameters");
  rm.columns = [{ width: 34 }, { width: 110 }];
  const line = (a, b, bold) => { const r = rm.addRow([a, b]); r.alignment = { wrapText: true, vertical: "top" }; if (bold) r.font = { bold: true, size: bold === 2 ? 14 : 11 }; };
  const counts = ROLE_ORDER.map(g => `${[...byId.values()].filter(p => p.roleGroup === g).length} ${PLURAL[g]}`).join(", ");
  line("AI adoption assessment: individual, role and project team", "", 2);
  line("Scope", "Levels 1 to 4 (Aware to Proficient). Levels 5 to 7 are a later phase: their questions were asked, but their answers are not used here.");
  line("Role assessment across", `${counts}: ${byId.size} people in all.`);
  line("Responses", `${byId.size} people of ${invited.length} invited (${Math.round(byId.size / invited.length * 100)}%). Microsoft Forms, one form per role group. Assessed: the 17 Level 1-4 questions of each form, 11 for the role and 6 shared by everyone.`);
  line("Sources", `${TRACKER ? `${path.basename(RESP)} (answers, kept after removing duplicates; who was invited and role groups from its Response Tracker tab)` : `${path.basename(RESP)} (answers), ${path.basename(ROLES)} (who was invited, role groups)`}, ${path.basename(PMO)} ACSII tab (projects, allocation, tech lead, BU, manager).`);
  line("");
  line("How a person's level is set", "", 1);
  line("Practice", "Each question is one practice at one level. It counts as in place when the answer is at or above the bar for its level (below).");
  line("Level reached", "When at least half of that level's practices are in place (rounded up). Levels are climbed in order: a person's level is the highest level reached without a gap below it. Not reaching Level 1 is Level 0.");
  line("Level (0-4)", "The highest level reached, from 0 (Not started) to 4 (Proficient), the top of this phase.");
  line("Score (0-4)", "Level plus the share of the next level's practices already in place (e.g. 2.5 = Level 2 and half of Level 3). 4.0 = Level 4 reached.");
  line("Gap to Level 4", "How many more practices a person needs in place to reach Level 4 (0 = at Level 4).");
  line("Shared practices in place", "Share of the 6 shared Level 1-4 questions (the same for every role) that are in place: compares everyone on the same questions.");
  line("Flags", `"Same answer everywhere": ${Math.round(rules.flags.sameAnswerShare * 100)}%+ of the Level 1-4 answers identical. Worth a conversation, not an error.`);
  line("");
  line("How a group's level is set (role, project team, business unit)", "", 1);
  line("Team level", "The level at least half of the group's respondents have reached (the median, rounded down to a whole level).");
  line("Reliability", `Reliable when the group has at least ${rules.groups.minPeopleForGroupLevel} responses and at least ${rules.groups.minCoverageForGroupLevel * 100}% of its members responded; otherwise Indicative (shown, but read with care).`);
  line("Project teams", "From the Jira project keys on the PMO master sheet. A person on several projects counts as a full member of every one of them, so project teams overlap and their totals add up to more than the number of people. Allocation % is shown in the Project membership tab, and the allocation-weighted score on each team.");
  line("Coverage", "Responded / members. Role groups: members are the people on the role-wise list. Project teams and business units: members are the people on the PMO master sheet.");
  line("Role group", "The role group on the role-wise list. Some people answered another role group's form: their level is still comparable (every form has the same level ladder and the same shared questions), but their role practices are that form's practices.");
  line("");
  line("Levels and the bar for each practice", "", 1);
  const lv = rm.addRow(["Level", "What it means, the bar for a practice to count, practices per form (role + shared), and how many are needed"]); lv.font = { bold: true };
  const qsAny = bank.questionnaires.DEV.questions.concat(bank.cross);
  for (let L = 1; L <= CONFIRM_MAX; L++) {
    const n = qsAny.filter(q => q.level === L).length, bar = rules.practiceCountsAt[L];
    line(`Level ${L}: ${LEVEL_NAME(L)}`, `${bank.levels[L - 1].definition}. Counts at "${bank.scales[String(L)][LETTERS.indexOf(bar)]}" or above. ${n} practices, ${Math.ceil(n / 2)} needed.`);
  }
  line("");
  line("Tabs", "", 1);
  [["Individual", "One row per invited person (and any respondent not on the list): level, score, per-level progress, next steps, project and team."],
    ["Role", "One row per role group."], ["Project team", "One row per Jira project."],
    ["Business unit", "One row per business unit."], ["Level ladder", "How many reached each level, by role group and overall (for funnel charts)."],
    ["Practice by role", "For each Level 1-4 practice: how many have it in place, by role group (for heatmaps)."], ["Project membership", "Person x project, with allocation: the link table for a dashboard."],
    ["Answers", "Every Level 1-4 answer, one row per person and question: the raw data for a dashboard."], ["Data quality", "Every correction, exclusion and check made on the source files."]]
    .forEach(([a, b]) => line(a, b));

  // Individual
  const indCols = [{ h: "Employee ID", w: 12 }, { h: "Name", w: 26 }, { h: "Email", w: 30 }, { h: "Role group", w: 14 }, { h: "Responded", w: 10 }, { h: "Form used", w: 12 },
    { h: "Own role form", w: 9 }, { h: "Questions answered", w: 9 }, { h: "Level", w: 8, level: 4 }, { h: "Level name", w: 12 }, { h: "Score", w: 8, fmt: D1 },
    { h: "Gap to Level 4", w: 8 }, { h: "Next level", w: 8 }, { h: "Practices still needed for next level", w: 10 }, { h: "Closest practices to add", w: 50 },
    ...[1, 2, 3, 4].flatMap(L => [{ h: `L${L} in place`, w: 9 }, { h: `L${L} reached`, w: 7 }]),
    { h: "Shared practices in place %", w: 9, fmt: P },
    { h: "Flags", w: 22 }, { h: "Connected with manager (extra question, not scored)", w: 12 }, { h: "Projects", w: 26 }, { h: "Project names", w: 40 }, { h: "Number of projects", w: 8 }, { h: "Tech lead", w: 22 }, { h: "Reporting manager", w: 22 },
    { h: "Business unit", w: 30 }, { h: "BU vertical", w: 22 }, { h: "Role on master sheet", w: 22 }, { h: "Job title", w: 22 }, { h: "Completed (UTC)", w: 18 }];
  const indRows = everyone.map(id => {
    const inv = invitedById.get(id) || {}, p = byId.get(id), m = pmo.get(id);
    const r = { "Employee ID": id, Name: (p && p.name) || inv.name || (m && m.name), Email: (p && p.email) || inv.email || (m && m.email), "Role group": p ? p.roleGroup : inv.roleGroup,
      Responded: p ? "Yes" : "No" };
    if (p) Object.assign(r, { "Form used": QSET_LABEL[p.qset], "Own role form": p.ownForm ? "Yes" : "No", "Questions answered": p.answered, Level: p.conf.level, "Level name": LEVEL_NAME(p.conf.level),
      Score: p.conf.score, "Gap to Level 4": p.gap4, "Next level": p.next ? p.next.level : "", "Practices still needed for next level": p.next ? p.next.still : "",
      "Closest practices to add": p.next ? p.next.missing.slice(0, Math.max(p.next.still, 1) + 1).join("; ") : "",
      ...Object.fromEntries([1, 2, 3, 4].flatMap(L => { const x = p.conf.per[L - 1]; return [[`L${L} in place`, `${x.count} of ${x.total} (needs ${x.needed})`], [`L${L} reached`, x.reached ? "Yes" : "No"]]; })),
      "Shared practices in place %": p.crossScore,
      Flags: p.flags.join("; "), "Connected with manager (extra question, not scored)": p.managerConnect, "Completed (UTC)": p.completed });
    if (m) Object.assign(r, { Projects: m.projects.map(x => x.key).join(", "), "Project names": m.projects.map(x => x.name).join("; "), "Number of projects": m.projects.length,
      "Tech lead": m.techLead, "Reporting manager": m.manager, "Business unit": m.bu, "BU vertical": m.vertical, "Role on master sheet": m.masterRole, "Job title": m.jobTitle });
    return r;
  }).sort((a, b) => (a.Responded === b.Responded ? 0 : a.Responded === "Yes" ? -1 : 1) || ROLE_ORDER.indexOf(a["Role group"]) - ROLE_ORDER.indexOf(b["Role group"]) || String(a.Name).localeCompare(String(b.Name)));
  sheet("Individual", indCols, indRows, { xSplit: 2 });

  // Group tabs
  const groupCols = (keyCols) => [...keyCols, { h: "Members" }, { h: "Responded" }, { h: "Coverage %", fmt: P }, { h: "Reliability", w: 34 },
    { h: "Team level", level: 4 }, { h: "Team level name" }, { h: "Average score", fmt: D1 }, { h: "Lowest level" }, { h: "Highest level" },
    { h: "At L0", w: 7 }, { h: "At L1", w: 7 }, { h: "At L2", w: 7 }, { h: "At L3", w: 7 }, { h: "At L4", w: 7 }, { h: "% at Level 3+", fmt: P }, { h: "% at Level 4", fmt: P },
    { h: "Gap to Level 4 (avg practices still needed)", fmt: D1 }, { h: "Shared practices in place %", fmt: P }];
  const strip = s => { const o = { ...s }; delete o._resp; return o; };

  // Role: strongest / weakest practices among people who answered their own role's form.
  const roleRows = ROLE_ORDER.map(g => {
    const members = invited.filter(p => p.roleGroup === g).map(p => p.empId).concat([...byId.values()].filter(p => p.roleGroup === g && !invitedById.has(p.empId)).map(p => p.empId));
    const s = groupStats(members, respondedIds, byId);
    const own = s._resp.filter(p => p.ownForm);
    const prac = {};
    own.forEach(p => p.practices.filter(x => x.level <= 4 && !x.id.startsWith("CR-")).forEach(x => { prac[x.useCase] = prac[x.useCase] || [0, 0]; prac[x.useCase][1]++; if (x.confirmed) prac[x.useCase][0]++; }));
    const ranked = Object.entries(prac).map(([k, [a, n]]) => [k, a / n]).sort((a, b) => b[1] - a[1]);
    const fmt = xs => xs.map(([k, v]) => `${k} (${Math.round(v * 100)}%)`).join("; ");
    return { "Role group": g, "Assessed across": `${s.Responded} ${PLURAL[g]} (of ${s.Members})`, ...strip(s), "Answered own role form": own.length, "Strongest role practices, Levels 1-4": own.length ? fmt(ranked.slice(0, 3)) : "",
      "Weakest role practices, Levels 1-4": own.length ? fmt(ranked.slice(-3).reverse()) : "" };
  });
  const allS = groupStats(everyone, respondedIds, byId);
  roleRows.push({ "Role group": "All", "Assessed across": `${allS.Responded} people (of ${allS.Members})`, ...strip(allS), "Answered own role form": [...byId.values()].filter(p => p.ownForm).length });
  sheet("Role", groupCols([{ h: "Role group", w: 16 }, { h: "Assessed across", w: 26 }]).concat([{ h: "Answered own role form" }, { h: "Strongest role practices, Levels 1-4", w: 60 }, { h: "Weakest role practices, Levels 1-4", w: 60 }]), roleRows, { xSplit: 1 });

  // Project teams (overlapping: full membership in every project).
  const proj = new Map();
  for (const m of pmo.values()) for (const x of m.projects) {
    if (!proj.has(x.key)) proj.set(x.key, { name: x.name, members: [], alloc: {} });
    const t = proj.get(x.key); t.members.push(m.empId); t.alloc[m.empId] = x.alloc; if (!t.name && x.name) t.name = x.name;
  }
  const mix = resp => { const c = {}; resp.forEach(p => c[p.roleGroup] = (c[p.roleGroup] || 0) + 1); return ROLE_ORDER.filter(g => c[g]).map(g => `${g} ${c[g]}`).join(", "); };
  const projRows = [...proj.entries()].map(([key, t]) => {
    const s = groupStats(t.members, respondedIds, byId);
    const w = s._resp.reduce((a, p) => a + (t.alloc[p.empId] || 0), 0);
    const leads = [...new Set(t.members.map(id => pmo.get(id).techLead).filter(Boolean))];
    return { "Project key": key, "Project name": t.name, ...strip(s), "Allocation-weighted score": w ? round1(s._resp.reduce((a, p) => a + p.conf.score * (t.alloc[p.empId] || 0), 0) / w) : null,
      "Role mix of respondents": mix(s._resp), "Tech leads": leads.join("; "),
      "Not yet responded": t.members.filter(id => !respondedIds.has(id)).map(id => pmo.get(id).name).join("; ") };
  }).sort((a, b) => b.Members - a.Members || a["Project key"].localeCompare(b["Project key"]));
  sheet("Project team", groupCols([{ h: "Project key", w: 12 }, { h: "Project name", w: 32 }]).concat([{ h: "Allocation-weighted score", fmt: D1 }, { h: "Role mix of respondents", w: 30 }, { h: "Tech leads", w: 36 }, { h: "Not yet responded", w: 50 }]), projRows, { xSplit: 2 });

  // Tech lead teams and business units.
  const groupBy = (keyFn, label) => {
    const g = new Map();
    for (const m of pmo.values()) { const k = keyFn(m) || `(no ${label.toLowerCase()} on the master sheet)`; if (!g.has(k)) g.set(k, []); g.get(k).push(m.empId); }
    return [...g.entries()].map(([k, members]) => { const s = groupStats(members, respondedIds, byId); return { [label]: k, ...strip(s), "Role mix of respondents": mix(s._resp), "Not yet responded": members.filter(id => !respondedIds.has(id)).map(id => pmo.get(id).name).join("; ") }; })
      .sort((a, b) => b.Members - a.Members);
  };
  sheet("Business unit", groupCols([{ h: "Business unit", w: 40 }]).concat([{ h: "Role mix of respondents", w: 30 }, { h: "Not yet responded", w: 50 }]), groupBy(m => m.bu, "Business unit"), { xSplit: 1 });

  // Level ladder (funnel)
  const ladder = [];
  for (const g of [...ROLE_ORDER, "All"]) {
    const resp = [...byId.values()].filter(p => g === "All" || p.roleGroup === g);
    for (let L = 0; L <= CONFIRM_MAX; L++) {
      const reached = resp.filter(p => p.conf.level >= L).length;
      ladder.push({ "Role group": g, Level: L, "Level name": LEVEL_NAME(L), Respondents: resp.length, "At this level": resp.filter(p => p.conf.level === L).length,
        "% at this level": pct(resp.filter(p => p.conf.level === L).length, resp.length), "Reached this level or higher": reached, "% reached": pct(reached, resp.length) });
    }
  }
  sheet("Level ladder", [{ h: "Role group", w: 16 }, { h: "Level", w: 7 }, { h: "Level name", w: 12 }, { h: "Respondents" }, { h: "At this level" }, { h: "% at this level", fmt: P },
    { h: "Reached this level or higher" }, { h: "% reached", fmt: P }], ladder);

  // Practice by role
  const pr = new Map();
  for (const p of byId.values()) for (const x of p.practices) {
    const shared = x.id.startsWith("CR-");
    const k = `${p.roleGroup}|${x.id}`;
    if (!pr.has(k)) pr.set(k, { "Role group": p.roleGroup, Questionnaire: shared ? "Shared (all roles)" : QSET_LABEL[p.qset], "Question ID": x.id, Level: x.level, Practice: x.useCase,
      Question: (p.questions.find(q => q.id === x.id) || {}).text, "Counts at": x.barText, Answered: 0, "In place": 0, A: 0, B: 0, C: 0, D: 0, E: 0 });
    const r = pr.get(k);
    if (x.answer) { r.Answered++; r[x.answer]++; }
    if (x.confirmed) r["In place"]++;
  }
  const prRows = [...pr.values()].map(r => ({ ...r, "% in place": pct(r["In place"], r.Answered) }))
    .sort((a, b) => ROLE_ORDER.indexOf(a["Role group"]) - ROLE_ORDER.indexOf(b["Role group"]) || a.Questionnaire.localeCompare(b.Questionnaire) || a["Question ID"].localeCompare(b["Question ID"]));
  sheet("Practice by role", [{ h: "Role group", w: 14 }, { h: "Questionnaire", w: 16 }, { h: "Question ID", w: 10 }, { h: "Level", w: 6 }, { h: "Practice", w: 32 }, { h: "Question", w: 60 },
    { h: "Counts at", w: 26 }, { h: "Answered" }, { h: "In place" }, { h: "% in place", fmt: P }, { h: "A", w: 5 }, { h: "B", w: 5 }, { h: "C", w: 5 }, { h: "D", w: 5 }, { h: "E", w: 5 }], prRows);

  // Project membership (link table)
  const memRows = [];
  for (const m of pmo.values()) for (const x of m.projects) {
    const p = byId.get(m.empId);
    memRows.push({ "Employee ID": m.empId, Name: m.name, "Role group": p ? p.roleGroup : (invitedById.get(m.empId) || {}).roleGroup, "Project key": x.key, "Project name": x.name, "Allocation %": x.alloc / 100,
      Responded: p ? "Yes" : "No", "Level": p ? p.conf.level : null, "Score": p ? p.conf.score : null, "Tech lead": m.techLead, "Business unit": m.bu });
  }
  sheet("Project membership", [{ h: "Employee ID", w: 12 }, { h: "Name", w: 26 }, { h: "Role group", w: 14 }, { h: "Project key", w: 12 }, { h: "Project name", w: 32 }, { h: "Allocation %", fmt: P },
    { h: "Responded" }, { h: "Level", level: 4 }, { h: "Score", fmt: D1 }, { h: "Tech lead", w: 24 }, { h: "Business unit", w: 34 }], memRows);

  // Answers (long)
  const ansRows = [];
  for (const p of byId.values()) for (const x of p.practices) {
    ansRows.push({ "Employee ID": p.empId, Name: p.name, "Role group": p.roleGroup, "Form used": QSET_LABEL[p.qset], "Question ID": x.id, Shared: x.id.startsWith("CR-") ? "Yes" : "No", Level: x.level,
      Practice: x.useCase, Answer: x.answer || "", "Answer text": x.answer ? x.answerText : "Not answered", "Answer value (0-4)": x.answer ? LETTERS.indexOf(x.answer) : null, "In place": x.confirmed ? "Yes" : "No" });
  }
  sheet("Answers", [{ h: "Employee ID", w: 12 }, { h: "Name", w: 26 }, { h: "Role group", w: 14 }, { h: "Form used", w: 14 }, { h: "Question ID", w: 10 }, { h: "Shared", w: 7 }, { h: "Level", w: 6 },
    { h: "Practice", w: 32 }, { h: "Answer", w: 7 }, { h: "Answer text", w: 44 }, { h: "Answer value (0-4)", w: 8 }, { h: "In place", w: 8 }], ansRows);

  // Data quality
  const pmoRoles = [...pmo.values()].filter(m => m.masterRole !== m.masterRole.trim());
  issue("Master sheet", "Business unit names", "Spelling and spacing differ (e.g. \"Enterprsise\", \"infrastrusture\")", "Tidied for grouping");
  const noProj = [...pmo.values()].filter(m => !m.projects.length);
  if (noProj.length) issue("Projects", `${noProj.length} people on the master sheet`, `No Jira project: ${noProj.map(m => m.name).join("; ")}`, "Not in any project team");
  const notResp = invited.filter(p => !respondedIds.has(p.empId));
  issue("Coverage", `${notResp.length} invited people`, "Did not respond", "Listed in Individual (Responded = No) and in each team's \"Not yet responded\"");
  sheet("Data quality", [{ h: "Area", w: 16 }, { h: "Who / what", w: 40 }, { h: "Finding", w: 80 }, { h: "Action", w: 60 }],
    issues.map(i => ({ Area: i.area, "Who / what": i.who, Finding: i.what, Action: i.action })));
  wb.worksheets.forEach(ws => { if (ws.name !== "Read me & parameters") ws.getRow(1).alignment = { wrapText: true, vertical: "middle" }; });

  await wb.xlsx.writeFile(OUT);
  fs.chmodSync(OUT, 0o600);

  // Console summary
  console.log(`${byId.size} respondents of ${invited.length} invited; PMO: ${pmo.size} people, ${proj.size} projects. Written to ${OUT}`);
  for (const r of roleRows) console.log(`  ${r["Role group"].padEnd(14)} ${String(r.Responded).padStart(3)}/${String(r.Members).padEnd(3)} level ${r["Team level"]} avg ${r["Average score"]}  L0-4: ${[0, 1, 2, 3, 4].map(L => r["At L" + L]).join("/")}  ${r.Reliability}`);
  console.log(`  projects reliable: ${projRows.filter(r => r.Reliability === "Reliable").length} of ${projRows.length}; data quality notes: ${issues.length}`);
})().catch(e => { console.log("error: " + e.stack); process.exit(1); });
