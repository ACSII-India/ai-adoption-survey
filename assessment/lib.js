"use strict";
// Shared logic for the one-time assessment: reading the results workbook,
// the quality filter, scoring (RUBRIC.md Part A), evidence decisions (Part B3)
// and next-level gaps. prepare.js and report.js both use this file.

const fs = require("fs");
const path = require("path");
const ExcelJS = require("exceljs");
const Scoring = require("../src/scoring.js");

const ROOT = path.join(__dirname, "..");
const bank = require(path.join(ROOT, "data", "questions.json"));
const rules = JSON.parse(fs.readFileSync(path.join(__dirname, "rules.json"), "utf8"));
const LETTERS = ["A", "B", "C", "D", "E"];
const LEVELS = [1, 2, 3, 4, 5, 6, 7];

const CRITERIA_LABELS = {
  TASK: "Real task", AGENTIC: "AI did the steps", CHECKED: "Checked the output", REPEATED: "Done regularly",
  REUSABLE: "Reusable command or workflow",
  SHARED: "Shared thing", USERS: "Who uses it", WHERE: "Where it lives", IMPACT: "What changed for others",
  STANDARD: "Adopted as a team standard",
  BEFORE_AFTER: "Before and after", ADOPTED: "Who adopted it", MEASURED: "Measured result", OWNED: "Owner or guardrails",
  BEYOND_TEAM: "Adopted beyond the team"
};
const CRITERIA_HINTS = {
  TASK: "the specific piece of work you did", AGENTIC: "how the AI carried out the steps or used tools and data (agent, MCP, API)",
  CHECKED: "how you checked the output (tests, review, comparing results)", REPEATED: "how often you do it",
  SHARED: "what you shared (guide, library, standard, session)", USERS: "who uses it (at least 2 colleagues or a team)",
  WHERE: "where it lives (repository, wiki, link) or when the session ran", IMPACT: "what changed for the people using it",
  BEFORE_AFTER: "how the process worked before and how it works now", ADOPTED: "who runs the new process",
  MEASURED: "a measured result with a number", OWNED: "who owns it and what guardrails apply"
};

// ---------- reading the results workbook ----------
const clean = v => {
  if (v && typeof v === "object" && !(v instanceof Date)) v = v.result ?? v.text ?? (v.richText ? v.richText.map(t => t.text).join("") : "");
  if (typeof v === "string" && v.startsWith("'")) v = v.slice(1);
  return v ?? "";
};

function readSheet(wb, name) {
  const ws = wb.getWorksheet(name);
  if (!ws) throw new Error(`Sheet "${name}" not found. Is this the results workbook from the survey?`);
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

const qsetByName = Object.fromEntries(Object.entries(bank.questionnaires).map(([k, v]) => [v.name, k]));
const deptKey = d => String(d).toLowerCase().replace(/[\s.,;:\-_]+$/g, "").replace(/\s+/g, " ").trim();

// People with their answers and evidence, active submissions only.
async function loadResults(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const responses = readSheet(wb, "Responses");
  const evidence = readSheet(wb, "Evidence");

  const canonDept = new Map((bank.departments || []).map(d => [deptKey(d), d]));
  const people = [];
  const skipped = [];
  for (const r of responses) {
    const name = String(r.Name || "");
    if (rules.excludeStatuses.includes(r.Status)) { skipped.push({ name, reason: r.Status }); continue; }
    if (rules.excludeNamePrefixes.some(p => name.startsWith(p))) { skipped.push({ name, reason: "Test entry" }); continue; }
    const qset = qsetByName[r.Role] || (bank.roleMap.find(m => m.teamRole === r["Team role"]) || {}).questionnaire;
    if (!qset) { skipped.push({ name, reason: `Unknown role "${r.Role}"` }); continue; }
    // Only the questions this check-in was asked (20 when the shared questions were off).
    const qs = Scoring.questionsForRow(bank, qset, r);
    const answers = {};
    qs.forEach((q, i) => {
      const col = i < 20 ? "R" + String(i + 1).padStart(2, "0") : "C" + String(i - 19).padStart(2, "0");
      const a = String(r[col] || "").toUpperCase();
      answers[q.id] = LETTERS.includes(a) ? a : "";
    });
    const k = deptKey(r.Department || "");
    if (k && !canonDept.has(k)) canonDept.set(k, String(r.Department).trim().replace(/[\s.,;:\-_]+$/g, ""));
    people.push({
      submissionId: String(r["Submission ID"]), empId: String(r["Respondent ID (Employee ID)"] ?? ""), name,
      email: String(r.Email || ""), department: canonDept.get(k) || "", teamRole: String(r["Team role"] || ""),
      qset, role: bank.questionnaires[qset].name, cycle: String(r.Cycle || ""), submittedAt: String(r["Submitted at (UTC)"] || ""),
      questions: qs, answers, evidence: []
    });
  }
  const byId = new Map(people.map(p => [p.submissionId, p]));
  for (const e of evidence) {
    const p = byId.get(String(e["Submission ID"]));
    if (!p) continue;
    const q = p.questions.find(x => x.id === e["Question ID"]);
    if (!q) continue;
    p.evidence.push({
      // Employee ID + question: stable across exports and readable. Only one
      // active submission per person is counted (earlier ones are Superseded).
      key: `${p.empId}|${q.id}`, questionId: q.id, level: q.level, useCase: q.useCase, question: q.text,
      answer: String(e.Answer || p.answers[q.id] || ""), example: String(e.Example || ""),
      followupQ: String(e["Follow-up question"] || ""), followupA: String(e["Follow-up answer"] || ""), link: String(e.Link || "")
    });
  }
  return { people, skipped, cycle: [...new Set(people.map(p => p.cycle).filter(Boolean))].join(", ") };
}

// ---------- rubric text per question (RUBRIC.md Part E) ----------
function lookForLines() {
  const text = fs.readFileSync(path.join(__dirname, "RUBRIC.md"), "utf8");
  const out = {};
  for (const m of text.matchAll(/^- \*\*([A-Z]+-[RC]\d+) [^*]+\*\* (.+)$/gm)) out[m[1]] = m[2].trim();
  return out;
}

// ---------- Part C: quality filter ----------
function qualityCheck(ev) {
  const text = `${ev.example} ${ev.followupA}`.trim();
  const words = text.split(/\s+/).filter(Boolean);
  const real = w => {
    const s = w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
    if (!s) return false;
    if (/^\d+[.)]?$/.test(s) || /^[A-Z0-9]{2,6}$/.test(s)) return true; // numbers, acronyms (MCP, PR, CI)
    if (!/^[A-Za-z][A-Za-z'’\-]*$/.test(s) || s.length > 20) return false;
    if (!/[aeiouy]/i.test(s) || /[bcdfghjklmnpqrstvwxz]{5,}/i.test(s)) return false;
    if (/(.{2,4})\1\1/i.test(s)) return false; // "sdfsdfsdf"
    return true;
  };
  const realCount = words.filter(real).length;
  const junkShare = words.length ? 1 - realCount / words.length : 1;
  if (realCount < rules.qualityFilter.minRealWords)
    return { ok: false, reason: `Too little to assess: ${realCount} real words (at least ${rules.qualityFilter.minRealWords} needed).` };
  if (junkShare > rules.qualityFilter.maxShareOfJunkWords)
    return { ok: false, reason: `Mostly placeholder or random text (${Math.round(junkShare * 100)}% of words).` };
  return { ok: true };
}

// ---------- Part C: answer checks (same text, copied, off-topic) ----------
// Two texts are "the same" when at least rules.answerChecks.similarAt of the
// shorter one's word triples also appear in the other. That catches a pasted
// text with a word or two changed, and a short text pasted inside a longer one.
const AC = rules.answerChecks || { similarAt: 0.8, minWordsToCompare: 12, disqualifyWhen: {} };
function fingerprint(text) {
  const w = String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  const set = new Set();
  for (let i = 0; i + 2 < w.length; i++) set.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  return { n: w.length, set };
}
function sameText(a, b) {
  if (a.n < AC.minWordsToCompare || b.n < AC.minWordsToCompare) return false;
  const [small, large] = a.set.size <= b.set.size ? [a.set, b.set] : [b.set, a.set];
  if (!small.size) return false;
  let k = 0; for (const t of small) if (large.has(t)) k++;
  return k / small.size >= AC.similarAt;
}

// Groups of a person's questions (2 or more) whose examples are the same text,
// each group in question order.
function sameTextGroups(person) {
  const order = new Map(person.questions.map((q, i) => [q.id, i]));
  const ev = person.evidence.filter(e => e.example).slice().sort((a, b) => order.get(a.questionId) - order.get(b.questionId));
  const fp = ev.map(e => fingerprint(e.example));
  const parent = ev.map((_, i) => i), find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < ev.length; i++) for (let j = i + 1; j < ev.length; j++) if (sameText(fp[i], fp[j])) parent[find(j)] = find(i);
  const groups = new Map();
  ev.forEach((e, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(e.questionId); });
  return [...groups.values()].filter(g => g.length > 1);
}

// Examples that match another person's example. The later check-in is the
// copy ("copied"); the earlier one is only told about it ("copiedBy").
// Returns Map submissionId -> { copied: [...], copiedBy: [...] }.
function copiedExamples(people) {
  const all = [];
  for (const p of people) for (const e of p.evidence) if (e.example) all.push({ p, e, fp: fingerprint(e.example) });
  const out = new Map(people.map(p => [p.submissionId, { copied: [], copiedBy: [] }]));
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i], b = all[j];
    if (a.p.empId === b.p.empId || !sameText(a.fp, b.fp)) continue;
    const [first, later] = String(a.p.submittedAt) <= String(b.p.submittedAt) ? [a, b] : [b, a];
    const who = x => ({ name: x.p.name, empId: x.p.empId, submissionId: x.p.submissionId, questionId: x.e.questionId });
    out.get(later.p.submissionId).copied.push({ questionId: later.e.questionId, from: who(first) });
    out.get(first.p.submissionId).copiedBy.push({ questionId: first.e.questionId, by: who(later) });
  }
  return out;
}

// ---------- Part B3: decision from criteria ----------
function decide(level, judgement) {
  if (!judgement) return { decision: "Not assessed", missing: [], shown: [] };
  if (judgement.qualityRejected) return { decision: "Does not meet", missing: rules.evidenceCriteria[level], shown: [] };
  const must = rules.evidenceCriteria[level];
  const shown = must.filter(c => judgement.criteria && judgement.criteria[c] && judgement.criteria[c].met === true);
  const missing = must.filter(c => !shown.includes(c));
  let decision = missing.length === 0 ? "Meets" : missing.length === 1 ? "Needs more evidence" : "Does not meet";
  if (judgement.lowerLevel === true) decision = "Does not meet";
  // Not about the practice the question asks about (B6): never counts.
  const offTopic = judgement.relevant === false;
  if (offTopic) decision = "Does not meet";
  // Saying plainly "I have not done this" is not the same failure as writing
  // about something else. Both fail to evidence the practice, so both are
  // "Does not meet" - but only one is a reason to distrust the whole
  // check-in. Mohit Waghela was disqualified on 6 Dec 2026 with "I have not
  // used AI agent directly in a CI/CD pipeline" as his third strike.
  const statesNonUse = judgement.statesNonUse === true;
  return { decision, missing, shown, offTopic, statesNonUse };
}

// ---------- Part A: scoring ----------
const need = n => Math.ceil(n / 2);

// opts.copied / opts.copiedBy: this person's entries from copiedExamples(),
// which needs every check-in, so the caller works it out (report.js), or reads
// it back from the Assessment tab (the survey's result page).
function score(person, judgements, opts = {}) {
  const evByQ = Object.fromEntries(person.evidence.map(e => [e.questionId, e]));
  const practices = person.questions.map(q => {
    const a = person.answers[q.id];
    const barLetter = rules.practiceCountsAt[q.level];
    const claimed = LETTERS.indexOf(a) >= LETTERS.indexOf(barLetter);
    const needsProof = rules.evidenceLevels.includes(q.level);
    const ev = evByQ[q.id];
    const j = ev ? judgements[ev.key] : null;
    const d = needsProof && claimed ? decide(q.level, j) : null;
    return {
      id: q.id, level: q.level, useCase: q.useCase, answer: a, answerText: a ? Scoring.scaleFor(bank, q.level)[LETTERS.indexOf(a)] : "Not answered",
      barLetter, barText: Scoring.scaleFor(bank, q.level)[LETTERS.indexOf(barLetter)], claimed, confirmed: false, needsProof,
      evidence: ev || null, judgement: j || null, decision: d,
      sameTextAs: [], copiedFrom: null, copiedBy: [], aiWritten: j && j.aiWritten && j.aiWritten.likely === true ? String(j.aiWritten.signs || "") : ""
    };
  });
  const byQ = Object.fromEntries(practices.map(p => [p.id, p]));

  // Answer checks (Part C). The same text may be used for up to
  // sameTextAllowedFor questions (2): it counts for each one where it is about
  // that question and meets its checks (the judge decides relevance per
  // question). Used more often, it counts for none of them (and disqualifies).
  // A copy of another person's example never counts.
  const groups = sameTextGroups(person);
  const allowed = AC.sameTextAllowedFor || 2;
  for (const g of groups) {
    for (const id of g) {
      const p = byQ[id]; if (!p) continue;
      p.sameTextAs = g.filter(x => x !== id);
      if (g.length > allowed && p.decision) p.decision = { ...p.decision, decision: "Does not meet", sameTextTooOften: g.length };
    }
  }
  for (const c of opts.copied || []) {
    const p = byQ[c.questionId]; if (!p) continue;
    p.copiedFrom = c.from;
    if (p.decision) p.decision = { ...p.decision, decision: "Does not meet", copied: true };
  }
  for (const c of opts.copiedBy || []) { const p = byQ[c.questionId]; if (p) p.copiedBy.push(c.by); }
  practices.forEach(p => { p.confirmed = p.claimed && (!p.needsProof || (p.decision && p.decision.decision === "Meets")); });

  // Disqualified: the answers cannot be relied on; the person takes the check-in again.
  const dq = AC.disqualifyWhen || {};
  const reasons = [];
  const big = groups.filter(g => dq.sameTextForQuestions && g.length >= dq.sameTextForQuestions);
  if (big.length) reasons.push(`The same text was given as the example for ${big.map(g => g.length).join(" and ")} different questions (${big.map(g => g.join(", ")).join("; ")}). Each question needs its own example.`);
  const nCopied = practices.filter(p => p.copiedFrom).length;
  if (dq.copiedFromAnotherPerson && nCopied >= dq.copiedFromAnotherPerson)
    reasons.push(`${nCopied === 1 ? "One example is" : `${nCopied} examples are`} the same as an example in another person's check-in (${practices.filter(p => p.copiedFrom).map(p => p.id).join(", ")}). Examples must describe your own work.`);
  const offTopic = practices.filter(p => p.decision && p.decision.offTopic);
  // An honest "I do not do this" does not count towards disqualification
  // unless rules.json says it should.
  const countable = AC.statedNonUseCountsAsOffTopic
    ? offTopic
    : offTopic.filter(p => !(p.decision && p.decision.statesNonUse));
  if (dq.offTopicExamples && countable.length >= dq.offTopicExamples)
    reasons.push(`${countable.length} examples are not about the practice their question asks about (${countable.map(p => p.id).join(", ")}).`);
  const disqualified = reasons.length ? { reasons } : null;

  // For the surveyor and reviewers (names included; never shown to the person).
  const checks = [];
  for (const g of groups) checks.push({ type: "Same text", questions: g, detail: `Same example text for ${g.length} questions: ${g.join(", ")}` });
  for (const p of practices.filter(x => x.copiedFrom)) checks.push({ type: "Copied", questions: [p.id], detail: `${p.id} is the same as ${p.copiedFrom.name} (${p.copiedFrom.empId}), ${p.copiedFrom.questionId}, submitted earlier` });
  for (const p of practices.filter(x => x.copiedBy.length)) checks.push({ type: "Copied by", questions: [p.id], detail: `${p.id} was later given by ${p.copiedBy.map(b => `${b.name} (${b.empId}), ${b.questionId}`).join("; ")}` });
  for (const p of offTopic) checks.push({
    type: (p.decision && p.decision.statesNonUse) ? "States they do not do this" : "Not about the question",
    questions: [p.id],
    detail: `${p.id} ${p.useCase}: ${(p.judgement && p.judgement.relevanceNote) || "the example is about something else"}` });
  for (const p of practices.filter(x => x.aiWritten)) checks.push({ type: "Possibly AI-written", questions: [p.id], detail: `${p.id}: ${p.aiWritten || "reads as generated text"}` });

  const ladder = mode => {
    const per = LEVELS.map(L => {
      const ps = practices.filter(p => p.level === L);
      const count = ps.filter(p => (mode === "self" ? p.claimed : p.confirmed)).length;
      return { level: L, total: ps.length, count, needed: need(ps.length), reached: count >= need(ps.length) };
    });
    let level = 0;
    for (const p of per) { if (p.reached) level = p.level; else break; }
    const next = per[level]; // undefined at Level 7
    const s = level === 7 ? 7 : level + (next && next.total ? next.count / next.total : 0);
    // Exact to two decimals (4 + 1/4 = 4.25, 4 + 1/3 = 4.33), never one: a
    // one-decimal score rounds 4.25 up to 4.3.
    return { per, level, score: Math.round(s * 100) / 100 };
  };
  const self = ladder("self"), conf = ladder("confirmed");

  // Next-level gap (confirmed view)
  let nextLevel = null;
  if (conf.level < 7) {
    const L = conf.level + 1, row = conf.per[L - 1];
    const ps = practices.filter(p => p.level === L);
    const have = ps.filter(p => p.confirmed);
    const missing = ps.filter(p => !p.confirmed);
    // Closest first: claimed but not proven, then by answer, highest first
    const rank = p => (p.claimed ? 10 : LETTERS.indexOf(p.answer));
    missing.sort((a, b) => rank(b) - rank(a));
    nextLevel = { level: L, name: rules.levelNames[L], needed: row.needed, total: row.total, have, missing, stillNeeded: Math.max(0, row.needed - have.length) };
  }
  const aboveNext = practices.filter(p => p.confirmed && p.level > conf.level + 1);

  // Flags (Part C)
  const letters = Object.values(person.answers).filter(Boolean);
  const top = Math.max(0, ...LETTERS.map(l => letters.filter(x => x === l).length));
  const flags = [];
  if (letters.length && top / letters.length >= rules.flags.sameAnswerShare) flags.push("Same answer everywhere");
  const highClaims = practices.filter(p => p.level >= 5 && p.claimed).length;
  if (highClaims >= rules.flags.ladderJumpMinHighClaims && !self.per[2].reached) flags.push("Ladder jump");
  if (disqualified) flags.push("Disqualified");
  if (groups.length) flags.push("Same text for several questions");
  if (nCopied) flags.push("Copied from another person");
  if (practices.some(p => p.copiedBy.length)) flags.push("Copied by another person");
  if (offTopic.length) flags.push("Example not about the question");
  if (practices.some(p => p.aiWritten)) flags.push("Possibly AI-written");
  const crossTotal = practices.filter(p => p.id.startsWith("CR-")).length;
  const crossCount = practices.filter(p => p.id.startsWith("CR-") && p.confirmed).length;

  return { practices, self, conf, nextLevel, aboveNext, flags, disqualified, checks, crossScore: crossTotal ? crossCount / crossTotal : 0 };
}

// What would make a practice count, in plain words.
function toCount(p) {
  if (p.confirmed) return "";
  if (p.claimed && p.needsProof) {
    if (p.judgement && p.judgement.improve) return p.judgement.improve;
    if (p.decision && p.decision.decision === "Not assessed") return "Your example has not been assessed yet.";
    const miss = (p.decision ? p.decision.missing : rules.evidenceCriteria[p.level]).map(c => CRITERIA_HINTS[c]).filter(Boolean);
    return `Describe ${miss.join("; ")}.`;
  }
  const extra = p.needsProof
    ? ` Then describe it with an example showing ${rules.evidenceCriteria[p.level].map(c => CRITERIA_LABELS[c].toLowerCase()).join(", ")}.`
    : "";
  return `Reach "${p.barText}".${extra}`;
}

function statusText(p) {
  if (p.confirmed) return p.needsProof ? "In place, and your example shows it" : `In place: ${p.answerText}`;
  if (p.claimed && p.needsProof) {
    const d = p.decision ? p.decision.decision : "Not assessed";
    if (d === "Not assessed") return `You answered "${p.answerText}"; example not assessed yet`;
    return `You answered "${p.answerText}", but your example ${d === "Needs more evidence" ? "is missing one point" : "does not show it yet"}`;
  }
  return `Not yet: ${p.answerText}`;
}

function median(nums) {
  const s = [...nums].sort((a, b) => b - a);
  return s.length ? s[Math.ceil(s.length / 2) - 1] : null; // level at least half have reached
}

module.exports = {
  bank, rules, LETTERS, LEVELS, CRITERIA_LABELS, CRITERIA_HINTS, ROOT,
  loadResults, lookForLines, qualityCheck, decide, score, toCount, statusText, median, sameTextGroups, copiedExamples
};
