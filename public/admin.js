"use strict";
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let me = null, data = { responses: [], evidence: [] }, codeFails = [], tab = "people", sel = null, showAll = false;

  async function post(path, body) {
    const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "fetch" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || "The request failed.");
    return j;
  }

  async function load() {
    const r = await fetch("/admin/api/data");
    if (r.status === 401) return signInPage();
    const j = await r.json();
    if (!r.ok) { $("main").innerHTML = `<p class="err">${esc(j.message)}</p>`; return; }
    data = j;
    codeFails = [];
    if (me && me.role === "admin") { try { const c = await fetch("/admin/api/code-failures"); if (c.ok) codeFails = (await c.json()).failures || []; } catch (e) {} }
    render();
  }

  function signInPage() {
    $("main").className = "narrow";
    $("main").innerHTML = '<h1>Surveyor sign-in</h1><p>This page is only for the surveyor. Participants do not need to sign in; they use the <a href="/">check-in page</a>.</p><p><a class="btn" href="/auth/signin">Sign in</a></p>';
  }

  const visible = () => data.responses.filter(r => showAll || r.Status === "Submitted");
  const evFor = id => data.evidence.filter(e => e["Submission ID"] === id);

  function render() {
    const rows = visible().sort((a, b) => String(a.Name).localeCompare(String(b.Name)));
    const submitted = data.responses.filter(r => r.Status === "Submitted");
    const pending = data.evidence.filter(e => !e["Reviewer decision"] && submitted.some(r => r["Submission ID"] === e["Submission ID"])).length;
    let h = `<div class="panel"><h2>Responses, ${esc(me.cycle)}</h2><p class="hint" style="margin-top:0">Signed in as ${esc(me.name)} (${me.role}). ${submitted.length} submitted, ${pending} examples waiting for review.</p>
      <div class="row" style="margin-top:0">${me.mock ? "" : '<a class="btn" href="/admin/api/download">Download Excel file</a><button class="btn ghost" id="open" type="button">Open in Excel online</button>'}<button class="btn ghost" id="reload" type="button">Refresh</button></div>
      <div class="row"><button class="chip" type="button" data-tab="people" aria-pressed="${tab === "people"}">People</button><button class="chip" type="button" data-tab="sheet" aria-pressed="${tab === "sheet"}">Spreadsheet view</button><button class="chip" type="button" data-tab="queue" aria-pressed="${tab === "queue"}">Review queue (${pending})</button><button class="chip" type="button" data-tab="checks" aria-pressed="${tab === "checks"}">Answer checks (${flagged().filter(r => !confirmedOf(r).disqualified).length + disqualifiedAll().length})</button>
      <label style="display:inline-flex;gap:6px;align-items:center;margin-left:8px"><input type="checkbox" id="all" style="width:auto" ${showAll ? "checked" : ""}> Include inactive, test and superseded</label></div>`;
    const asks = data.responses.filter(r => r.Status === "Submitted" && r["New check-in requested (UTC)"]);
    if (asks.length && me.role === "admin") h += `<div class="panel" style="margin:12px 0 0;border-left:4px solid #b45309"><h3 style="margin-top:0">New check-in requests waiting for approval (${asks.length})</h3>
      <p class="hint" style="margin-top:0">These people tried to submit again. Open each one and choose Approve a new check-in, or Mark as test entry if the earlier one was a trial.</p>
      <div class="tw"><table><tbody>${asks.map(r => `<tr class="click" tabindex="0" data-id="${esc(r["Submission ID"])}"><td>${esc(r.Name)}</td><td>${esc(r["Respondent ID (Employee ID)"])}</td><td>first check-in ${esc(String(r["Submitted at (UTC)"]).slice(0, 10))}</td><td>asked ${esc(r["New check-in requested (UTC)"])} UTC</td></tr>`).join("")}</tbody></table></div></div>`;
    if (codeFails.length) {
      // Wrong check-in codes, grouped by the Employee ID (or email) that was tried.
      const by = new Map();
      for (const f of codeFails) { const g = by.get(f.key) || { key: f.key, name: f.name, known: f.known, n: 0, last: f.at, locked: false }; g.n++; if (f.at > g.last) g.last = f.at; g.locked = g.locked || f.locked; by.set(f.key, g); }
      const groups = [...by.values()].sort((a, b) => b.n - a.n);
      h += `<div class="panel" style="margin:12px 0 0;border-left:4px solid #b45309"><h3 style="margin-top:0">Wrong check-in codes (${codeFails.length} since the last restart)</h3>
        <p class="hint" style="margin-top:0">Several wrong codes for someone else's Employee ID can mean a colleague is trying to check in as them. After 5 wrong codes the ID is locked for 15 minutes.</p>
        <div class="tw"><table><thead><tr><th>Tried</th><th>Person</th><th class="n">Wrong codes</th><th>Last try (UTC)</th><th>Locked</th></tr></thead><tbody>${groups.map(g => `<tr><td>${esc(g.key)}</td><td>${g.known ? esc(g.name) : '<span class="hint">not on the list</span>'}</td><td class="n">${g.n}</td><td>${esc(String(g.last).slice(0, 16).replace("T", " "))}</td><td>${g.locked ? "Yes" : ""}</td></tr>`).join("")}</tbody></table></div></div>`;
    }
    if (!rows.length) h += '<p>No responses yet.</p>';
    else if (tab === "checks") {
      // Every disqualified check-in stays listed, whatever its status now (Inactive for a retake,
      // or replaced by a new check-in), so the reason can be explained to the person later.
      const dq = disqualifiedAll().sort((a, b) => String(a.Name).localeCompare(String(b.Name)));
      const nowOf = r => {
        const emp = String(r["Respondent ID (Employee ID)"]).trim().toLowerCase();
        const n = data.responses.find(x => x !== r && x.Status === "Submitted" && x.Cycle === r.Cycle && String(x["Respondent ID (Employee ID)"]).trim().toLowerCase() === emp);
        if (n) { const c = confirmedOf(n); return `New check-in ${esc(String(n["Submitted at (UTC)"]).slice(0, 10))}: ${!c ? "not assessed yet" : c.disqualified ? '<b style="color:#b42318">Disqualified again</b>' : `Level ${esc(c.level)}, ${esc(scoreText(c.score))}`}`; }
        return r.Status === "Submitted" ? "Still the current check-in (no level)" : "No new check-in yet";
      };
      h += `<h3 style="margin:12px 0 4px">Disqualified check-ins (${dq.length})</h3><p class="hint" style="margin:0 0 6px">Kept here for good, including after the person takes the check-in again, so you can tell them why. Open a row for each example and its reason.</p>`;
      h += dq.length ? `<div class="tw"><table><thead><tr><th>Name</th><th>Employee ID</th><th>Submitted</th><th>Why it was disqualified</th><th>Now</th></tr></thead><tbody>${dq.map(r => { const c = confirmedOf(r); return `<tr class="click" tabindex="0" data-id="${esc(r["Submission ID"])}"><td>${esc(r.Name)}<br><span class="hint">${esc(r["Submission ID"])}, ${esc(r.Status)}</span></td><td>${esc(r["Respondent ID (Employee ID)"])}</td><td>${esc(String(r["Submitted at (UTC)"]).slice(0, 10))}</td><td style="white-space:pre-line">${esc([c.reasons, c.answerChecks].filter(Boolean).join("\n"))}</td><td>${nowOf(r)}</td></tr>`; }).join("")}</tbody></table></div>` : "<p>None.</p>";
      h += '<h3 style="margin:16px 0 4px">Other answer checks</h3>';
      const f = flagged().filter(r => rows.includes(r) && !confirmedOf(r).disqualified).sort((a, b) => String(a.Name).localeCompare(String(b.Name)));
      h += `<p class="hint" style="margin:12px 0 6px">Found by the assessment: the same text for several questions, examples copied from another person's check-in, examples not about their question, and examples that read as AI-written (a flag only). <b>Disqualified</b> check-ins have no level; approve a new check-in for them and ask them to take it again. The person never sees other people's names.</p>`;
      h += f.length ? `<div class="tw"><table><thead><tr><th>Name</th><th>Employee ID</th><th>Result</th><th>What was found</th></tr></thead><tbody>${f.map(r => { const c = confirmedOf(r); return `<tr class="click" tabindex="0" data-id="${esc(r["Submission ID"])}"><td>${esc(r.Name)}</td><td>${esc(r["Respondent ID (Employee ID)"])}</td><td>${c.disqualified ? '<b style="color:#b42318">Disqualified</b>' : `Level ${esc(c.level)}, ${esc(scoreText(c.score))}`}</td><td style="white-space:pre-line">${esc(c.answerChecks)}</td></tr>`; }).join("")}</tbody></table></div>` : "<p>Nothing found.</p>";
    } else if (tab === "sheet") {
      const cols = Object.keys(rows[0]);
      h += `<div class="tw" style="margin-top:12px;max-height:70vh"><table class="sheet"><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${cols.map(c => `<td>${esc(r[c])}</td>`).join("")}</tr>`).join("")}</tbody></table></div><p class="hint">The same rows and columns as the Responses table in the Excel file.</p>`;
    } else if (tab === "queue") {
      const q = data.evidence.filter(e => !e["Reviewer decision"] && rows.some(r => r["Submission ID"] === e["Submission ID"]));
      h += q.length ? '<div style="margin-top:12px">' + q.map(evCard).join("") + "</div>" : "<p>Nothing waiting for review.</p>";
    } else {
      h += `<div class="tw" style="margin-top:12px"><table><thead><tr><th>Name</th><th>Employee ID</th><th>Team role</th><th>Status</th><th class="n" title="From the assessment: level plus the share of the next level already in place">Confirmed score</th><th class="n">To review</th></tr></thead><tbody>${rows.map(r => `<tr class="click" tabindex="0" data-id="${esc(r["Submission ID"])}"><td>${esc(r.Name)}<br><span class="hint">${esc(r.Department)}</span></td><td>${esc(r["Respondent ID (Employee ID)"])}</td><td>${esc(r["Team role"])}</td><td>${esc(r.Status)}</td><td class="n">${confirmedCell(r)}</td><td class="n">${r.Examples ? esc(r["Examples to review"]) + " of " + esc(r.Examples) : ""}</td></tr>`).join("")}</tbody></table></div>`;
    }
    h += '</div><div id="detail"></div>';
    $("main").innerHTML = h;
    document.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => { tab = b.dataset.tab; render(); });
    $("all").onchange = e => { showAll = e.target.checked; render(); };
    $("reload").onclick = load;
    if ($("open")) $("open").onclick = async () => { const r = await fetch("/admin/api/file-link"); const j = await r.json(); if (j.webUrl) window.open(j.webUrl, "_blank", "noopener"); else alert(j.message || "No link available."); };
    document.querySelectorAll("tr.click").forEach(tr => { const go = () => { sel = tr.dataset.id; detail(); $("detail").scrollIntoView({ block: "start" }); }; tr.onclick = go; tr.onkeydown = e => { if (e.key === "Enter") go(); }; });
    bindReviews($("main"));
    if (tab === "people") detail();
  }

  // Confirmed result from the assessment job (the "Assessment" tab). The
  // answers-only Score %, Level and Tier saved at submission are not shown:
  // they come before any example is judged and use an older rule, so they
  // mislead either way. They stay in the Excel (Spreadsheet view).
  const confirmedOf = r => (data.confirmed || {})[r["Submission ID"]];
  // Check-ins with answer checks (same text, copied, off-topic, possibly AI-written) or disqualified.
  const flagged = () => visible().filter(r => { const c = confirmedOf(r); return c && (c.disqualified || c.answerChecks); });
  const disqualifiedAll = () => data.responses.filter(r => r.Status !== "Test" && (confirmedOf(r) || {}).disqualified);
  // The exact confirmed score (level + share of the next level, to two decimals
  // at most: 4.25, 4.33, 4.5); a whole number shows as 4.0.
  const scoreText = v => (v === "" || v == null || isNaN(Number(v))) ? String(v ?? "") : Number.isInteger(Number(v)) ? Number(v).toFixed(1) : String(Number(v));
  function confirmedCell(r) {
    const c = confirmedOf(r);
    if (c && c.disqualified) return '<b style="color:#b42318">Disqualified</b><br><span class="hint">take the check-in again</span>';
    if (c) return `<b>${esc(scoreText(c.score))}</b><br><span class="hint">Level ${esc(c.level)} ${esc(c.name)}</span>`;
    return r.Status === "Submitted" ? '<span class="hint">Not assessed yet</span>' : "";
  }
  function confirmedLine(r) {
    const c = confirmedOf(r);
    if (c && c.disqualified) return `<b style="color:#b42318">Disqualified: ${esc(c.reasons)}</b> `;
    return c ? `<b>Confirmed score ${esc(scoreText(c.score))} (Level ${esc(c.level)} ${esc(c.name)}).</b> ` : (r.Status === "Submitted" ? "Not assessed yet. " : "");
  }

  // The assessment's decision on the example when there is one; otherwise the
  // instant check made while the person typed (on the trial site that check
  // only looks at length, so it is labelled as such and never called a review).
  function evAssessed(e) {
    const a = (data.decisions || {})[`${e["Submission ID"]}|${e["Question ID"]}`];
    if (a && a.decision) return `<br><em>Assessment:</em> <b style="color:${a.decision === "Meets" ? "#1a7f37" : a.decision === "Needs more evidence" ? "#9a6700" : "#b42318"}">${esc(a.decision)}</b>${a.reason ? ". " + esc(a.reason) : ""}${a.check ? `<br><b style="color:#b42318;white-space:pre-line">Answer check: ${esc(a.check)}</b>` : ""}`;
    const mock = /mock review|length only/i.test(String(e["AI reason"] || ""));
    return `<br><em>${mock ? "Instant check (length only, not an assessment)" : "Instant check while typing"}:</em> ${esc(e["AI rating"] || "none")}${e["AI reason"] && !mock ? ". " + esc(e["AI reason"]) : ""}`;
  }

  function evCard(e) {
    const d = e["Reviewer decision"];
    return `<div class="ev"><strong>${esc(e.Name)}: ${esc(e["Question ID"])} ${esc(e["Use case"])}</strong> (Level ${esc(e.Level)}, answered ${esc(e.Answer)})<br>
      <em>Example:</em> ${esc(e.Example)}${e["Follow-up question"] ? `<br><em>Follow-up:</em> ${esc(e["Follow-up question"])}<br><em>Answer:</em> ${esc(e["Follow-up answer"] || "(skipped)")}` : ""}${e.Link ? `<br><em>Link:</em> <a href="${esc(e.Link)}" target="_blank" rel="noopener noreferrer">${esc(e.Link)}</a>` : ""}
      ${evAssessed(e)}
      <div class="revrow"><select data-sub="${esc(e["Submission ID"])}" data-q="${esc(e["Question ID"])}" aria-label="Reviewer decision"><option value="">Not reviewed</option>${["Accepted", "Needs more evidence", "Rejected"].map(o => `<option${d === o ? " selected" : ""}>${o}</option>`).join("")}</select>
      <input type="text" maxlength="500" placeholder="Reviewer notes" value="${esc(e["Reviewer notes"])}" aria-label="Reviewer notes">
      <button class="btn ghost" type="button" data-save>Save review</button><span class="hint">${d ? "Saved by " + esc(e["Reviewed by"]) + ", " + esc(e["Reviewed on (UTC)"]) : ""}</span></div></div>`;
  }

  function bindReviews(root) {
    root.querySelectorAll("[data-save]").forEach(b => b.onclick = async () => {
      const row = b.closest(".revrow"), s = row.querySelector("select"), n = row.querySelector("input");
      b.disabled = true; b.textContent = "Saving…";
      try { await post("/admin/api/review", { submissionId: s.dataset.sub, questionId: s.dataset.q, decision: s.value, notes: n.value }); await load(); }
      catch (e) { alert(e.message); b.disabled = false; b.textContent = "Save review"; }
    });
  }

  function detail() {
    const box = $("detail"); if (!box) return;
    const r = data.responses.find(x => x["Submission ID"] === sel);
    if (!r) { box.innerHTML = ""; return; }
    const answers = Object.keys(r).filter(k => /^[RC]\d\d$/.test(k)).map(k => `<td>${k}: <strong>${esc(r[k])}</strong></td>`);
    let h = `<div class="panel"><h2>${esc(r.Name)}</h2><p class="hint" style="margin-top:0">Employee ID ${esc(r["Respondent ID (Employee ID)"])}, ${esc(r.Email)}${r.Department ? ", " + esc(r.Department) : ""}<br>${esc(r["Team role"])}, ${esc(r.Role)} questionnaire. ${confirmedLine(r)} Submitted ${esc(String(r["Submitted at (UTC)"]).slice(0, 16).replace("T", " "))} UTC. Status: ${esc(r.Status)}.</p>`;
    const cf = confirmedOf(r);
    if (cf && (cf.disqualified || cf.answerChecks)) h += `<div style="border-left:4px solid #b42318;background:#fdecea;padding:8px 12px;margin:8px 0"><h3 style="margin:0 0 4px;color:#b42318">${cf.disqualified ? "Disqualified: take the check-in again" : "Answer checks"}</h3>${cf.disqualified ? `<p style="margin:0 0 6px">${esc(cf.reasons)}</p>` : ""}<p class="hint" style="margin:0;white-space:pre-line">${esc(cf.answerChecks)}</p>${cf.disqualified && me.role === "admin" ? '<p class="hint" style="margin:6px 0 0">To let them take it again, use <b>Approve a new check-in</b> below, then tell them on Teams.</p>' : ""}</div>`;
    h += `<h3>Result report</h3><div id="rlinkbox"><p class="hint">Loading…</p></div>`;
    const evs = evFor(sel);
    if (evs.length) h += "<h3>Evidence</h3>" + evs.map(evCard).join("");
    h += `<h3>Answers</h3><div class="tw"><table><tbody>${[0, 10, 20].map(i => `<tr>${answers.slice(i, i + 10).join("")}</tr>`).join("")}</tbody></table></div>`;
    if (me.role === "admin") {
      h += `<h3>Check-in status</h3><p class="hint" style="margin-top:0">${{
        Submitted: r["New check-in requested (UTC)"] ? `<strong>This person asked to send a new check-in (${esc(r["New check-in requested (UTC)"])} UTC).</strong> Approve it, or mark this one as a test entry if it was a trial.` : "Counts in the assessment. While it does, this person cannot send another check-in in this cycle.",
        Reopened: "You approved a new check-in. This one no longer counts; the person can submit again.",
        Test: "Marked as a test entry. It does not count, and the person can send their real check-in.",
        Inactive: "Inactive. It does not count, and the person can submit again.",
        Deleted: "Inactive. It does not count, and the person can submit again.",
        Superseded: "Replaced by this person's newer check-in. It does not count."
      }[r.Status] || ""}${r["Status changed by"] ? ` <br>Changed to ${esc(r.Status)} by ${esc(r["Status changed by"])} on ${esc(r["Status changed on (UTC)"])} UTC.` : ""}</p><div class="row">`;
      if (r.Status === "Submitted") h += '<button class="btn" id="reopen" type="button">Approve a new check-in</button><button class="btn ghost" id="test" type="button">Mark as test entry</button><button class="btn ghost" id="del" type="button">Mark as inactive</button>';
      else h += '<button class="btn ghost" id="restore" type="button">Count this check-in again</button>';
      h += '<span class="hint">Admin only. The row always stays in the Excel file.</span></div>';
      if (["Inactive", "Deleted", "Reopened"].includes(r.Status) && (confirmedOf(r) || {}).disqualified) h += '<h3>Retake link</h3><div id="retakebox"><p class="hint">Loading…</p></div>';
    }
    box.innerHTML = h + "</div>";
    bindReviews(box);
    // Report status and the personal link, for someone who lost theirs.
    (async () => {
      const lb = $("rlinkbox"); if (!lb) return;
      try {
        const res = await fetch(`/admin/api/result-link?id=${encodeURIComponent(sel)}`); const j = await res.json();
        if (!res.ok) throw new Error(j.message || "Could not load the result link.");
        lb.innerHTML = `<p style="margin:0 0 6px">${j.status === "ready" ? '<span class="yes">Ready</span>: the person sees their report at this link.' : "Waiting for the example review: the link shows a “being assessed” message until the report is ready."}</p>
          <p class="hint" style="margin:0 0 6px"><code id="rlinktext" style="word-break:break-all">${esc(j.link)}</code></p>
          <div class="row" style="margin-top:0"><button class="btn ghost" id="copyrlink" type="button">Copy result link</button><span class="hint" id="rlinkmsg" role="status"></span></div>`;
        $("copyrlink").onclick = async () => {
          try { await navigator.clipboard.writeText(j.link); $("rlinkmsg").textContent = "Copied. Send it to the person by Teams or email."; }
          catch (e) { const s = getSelection(), g = document.createRange(); g.selectNodeContents($("rlinktext")); s.removeAllRanges(); s.addRange(g); $("rlinkmsg").textContent = "Press Ctrl+C to copy."; }
        };
      } catch (e) { lb.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    })();
    // Retake link: opens a new check-in with this one's answers filled in; the
    // examples that failed an answer check must be written again.
    (async () => {
      const tb = $("retakebox"); if (!tb) return;
      try {
        const res = await fetch(`/admin/api/retake-link?id=${encodeURIComponent(sel)}`); const j = await res.json();
        if (!res.ok) throw new Error(j.message || "Could not load the retake link.");
        tb.innerHTML = `<p style="margin:0 0 6px">Send this to the person on Teams. It opens a new check-in with these answers filled in; examples that did not count (not about the question, the same text for 3 or more questions, copied) are asked again, with the reason. Without the link they start empty.</p>
          <p class="hint" style="margin:0 0 6px"><code id="retaketext" style="word-break:break-all">${esc(j.link)}</code></p>
          <div class="row" style="margin-top:0"><button class="btn ghost" id="copyretake" type="button">Copy retake link</button><span class="hint" id="retakemsg" role="status"></span></div>`;
        $("copyretake").onclick = async () => {
          try { await navigator.clipboard.writeText(j.link); $("retakemsg").textContent = "Copied."; }
          catch (e) { const s = getSelection(), g = document.createRange(); g.selectNodeContents($("retaketext")); s.removeAllRanges(); s.addRange(g); $("retakemsg").textContent = "Press Ctrl+C to copy."; }
        };
      } catch (e) { tb.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    })();
    const setStatus = async status => { try { await post("/admin/api/status", { submissionId: sel, status }); await load(); } catch (e) { alert(e.message); } };
    if ($("del")) $("del").onclick = () => { if (confirm(`Mark the check-in from ${r.Name} as inactive? It stays in the Excel file, stops counting, and they can submit again.`)) setStatus("Inactive"); };
    if ($("reopen")) $("reopen").onclick = () => { if (confirm(`Approve a new check-in for ${r.Name}? This check-in will stop counting and they can submit again.`)) setStatus("Reopened"); };
    if ($("test")) $("test").onclick = () => { if (confirm(`Mark the check-in from ${r.Name} as a test entry? It will stop counting and they can send their real check-in.`)) setStatus("Test"); };
    if ($("restore")) $("restore").onclick = () => setStatus("Submitted");
  }

  (async function init() {
    const r = await fetch("/admin/api/me");
    if (r.status === 401) return signInPage();
    me = await r.json();
    $("who").textContent = `${me.name} (${me.role})`;
    $("signout").hidden = false;
    load();
  })();
})();
