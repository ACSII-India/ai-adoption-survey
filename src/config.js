"use strict";
// All settings come from environment variables (App Service application
// settings in Azure, or a local .env file used with `npm run dev`).

const env = process.env;
const bool = (name, dflt) => String(env[name] ?? dflt).trim().toLowerCase() === "true";
const mock = bool("DEV_MOCK", false);

if (mock && env.NODE_ENV === "production") {
  throw new Error("DEV_MOCK=true is for local testing only and cannot run with NODE_ENV=production.");
}

function required(name) {
  const v = env[name];
  if (mock) return v || "";
  if (!v) throw new Error(`Missing required setting: ${name}. See SETUP.md, section "Configure settings".`);
  return v;
}

const port = Number(env.PORT || 3000);

module.exports = {
  mock,
  port,
  // Optional: the network address to listen on. HOST=127.0.0.1 keeps a local
  // copy reachable from this computer only (its trial sign-in opens for any
  // visitor when BASE_URL is localhost). Unset: all addresses, as on Render.
  host: (env.HOST || "").trim(),
  baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/$/, ""),
  sessionSecret: mock ? (env.SESSION_SECRET || "dev-only-secret-change-me") : required("SESSION_SECRET"),

  // Microsoft Entra ID (one app registration for sign-in and Graph)
  tenantId: required("ENTRA_TENANT_ID"),
  clientId: required("ENTRA_CLIENT_ID"),
  clientSecret: required("ENTRA_CLIENT_SECRET"),
  adminRole: env.ADMIN_APP_ROLE || "Survey.Admin",
  reviewerRole: env.REVIEWER_APP_ROLE || "Survey.Reviewer",

  // The shared Excel workbook in OneDrive or SharePoint
  driveId: required("EXCEL_DRIVE_ID"),
  itemId: required("EXCEL_ITEM_ID"),
  // Optional: read and write a local .xlsx file directly instead of Graph.
  // Useful for local trials without Microsoft 365 (still works with DEV_MOCK).
  localExcelPath: env.EXCEL_LOCAL_PATH || "",

  // Email (sent through Microsoft Graph from this mailbox)
  mailSender: required("MAIL_SENDER"),
  resultsEmailEnabled: bool("ENABLE_RESULTS_EMAIL", true),
  // Optional alternative transports (see src/mailer.js). MAIL_METHOD:
  // "outlook" (local Outlook profile), "console" (log only), or unset.
  mailMethod: (env.MAIL_METHOD || "").trim().toLowerCase(),
  smtpHost: env.SMTP_HOST || "",
  smtpPort: Number(env.SMTP_PORT || 587),
  smtpSecure: bool("SMTP_SECURE", false),
  smtpUser: env.SMTP_USER || "",
  smtpPass: env.SMTP_PASS || "",

  // Claude API for evidence follow-ups
  anthropicApiKey: env.ANTHROPIC_API_KEY || "",
  anthropicModel: env.ANTHROPIC_MODEL || "claude-sonnet-5-5",

  // Shared secret for the assessment job to upload confirmed reports (POST /api/results/upload)
  resultsToken: env.RESULTS_TOKEN || "",
  // Trial mode (DEV_MOCK) only: the passcode for the admin page, known only to the surveyor (ADMIN_PASSCODE, or PASSCODE).
  // Without it, trial sign-in works only on this machine (BASE_URL on localhost).
  adminPasscode: env.ADMIN_PASSCODE || env.PASSCODE || "",
  // Optional second passcode for a reviewer: sees all submissions, scores and
  // examples, but cannot change statuses or approve new check-ins.
  reviewerPasscode: env.REVIEWER_PASSCODE || "",
  reviewerName: (env.REVIEWER_NAME || "Reviewer").trim(),
  // Employee list (from the standard master sheet), uploaded by the backup job and kept here.
  peoplePath: env.PEOPLE_PATH || require("path").join(require("os").tmpdir(), "ai-survey-people.json"),

  // Survey rules
  cycleName: env.CYCLE_NAME || "Baseline",
  // Named in the "already submitted" message: the person who approves a new check-in.
  surveyOwner: env.SURVEY_OWNER || "the survey owner",
  // Optional: how to find the survey owner in Teams (for example their work email), shown in brackets.
  surveyOwnerContact: env.SURVEY_OWNER_CONTACT || "",
  allowResubmit: bool("ALLOW_RESUBMIT", false),
  // Retake links open with the earlier answers filled in (RETAKE_PREFILL=off: start empty).
  retakePrefill: (env.RETAKE_PREFILL || "on").trim().toLowerCase() !== "off",
  allowedEmailDomains: (env.ALLOWED_EMAIL_DOMAINS || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean),
  requireEmailCode: bool("REQUIRE_EMAIL_CODE", false),
  // TEMPORARY for the round opened in December 2026.
  // See docs/TEMPORARY_ROUND_SETTINGS.md for why, and how to put them back.
  //   checkinCodes  false -> nobody is asked for a per-person check-in code.
  //   crossQuestions false -> the 10 shared cross-role questions are not asked
  //                           or scored, so only the role questions count.
  // Both default to OFF for this round. Set the variable to "on" to restore.
  checkinCodes: (env.CHECKIN_CODES || "off").trim().toLowerCase() === "on",
  crossQuestions: (env.CROSS_QUESTIONS || "off").trim().toLowerCase() === "on",
  //   showResults   false -> the respondent never sees their report. It is still
  //                          computed, still stored, and still written to the
  //                          results workbook by the assessment job; the page
  //                          just says it will be shared later.
  showResults: (env.SHOW_RESULTS || "off").trim().toLowerCase() === "on",
  levelThreshold: Number(env.LEVEL_THRESHOLD || 0.6),
  metScore: Number(env.MET_SCORE || 3)
};
