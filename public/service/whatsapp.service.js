import crypto from "crypto";
import dotenv from "dotenv";
import { dbPool } from "../../server.js";

dotenv.config();

// Meta WhatsApp Cloud API. Credentials come from Meta Business Suite >
// WhatsApp Manager / developers.facebook.com > your app > WhatsApp > API Setup.
//   WHATSAPP_TOKEN            permanent System User access token
//   WHATSAPP_PHONE_NUMBER_ID  the sending number's id (not the number itself)
//   WHATSAPP_WABA_ID          WhatsApp Business Account id (templates live here)
//   WHATSAPP_APP_SECRET       app secret, used to verify webhook signatures
//   WHATSAPP_VERIFY_TOKEN     any string you choose; paste the same in Meta's webhook setup
const API_VERSION = process.env.WHATSAPP_API_VERSION || "v23.0";
const GRAPH = `https://graph.facebook.com/${API_VERSION}`;

export function isWhatsAppConfigured() {
  return Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_WABA_ID);
}

// Bookings/enquiries store numbers however they were typed ("98250 12345",
// "+91-9825012345", "09825012345"). Meta wants digits only with country code.
export function normalizePhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 10) d = "91" + d;
  if (d.length < 11 || d.length > 15) return null;
  return d;
}

async function graph(pathname, { method = "GET", body } = {}) {
  if (!isWhatsAppConfigured()) throw new Error("WhatsApp is not configured — set the WHATSAPP_* variables in .env");
  const res = await fetch(`${GRAPH}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    const e = json.error || {};
    throw new Error(e.error_user_msg || e.message || `Meta API HTTP ${res.status}`);
  }
  return json;
}

export async function isOptedOut(schoolId, phone) {
  const [[row]] = await dbPool.query(
    `SELECT id FROM whatsapp_opt_outs WHERE school_id = ? AND phone = ? LIMIT 1`,
    [schoolId, phone]
  );
  return Boolean(row);
}

// Turns a template's body text plus the values we filled in into the text the
// customer actually saw, so the Messages log is readable.
function renderPreview(bodyText, params) {
  if (!bodyText) return params.length ? params.join(" | ") : null;
  return bodyText.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1] ?? "");
}

// Sends an approved template. Business-initiated messages must be templates —
// free text only works within 24h of the customer's last message (sendText).
// Always logs a row, including failures, and never throws for opt-outs.
export async function sendTemplate({
  schoolId = 1, to, contactName = null, templateName, language = "en",
  bodyParams = [], bodyText = null, eventKey = null, campaignId = null, refId = null,
}) {
  const phone = normalizePhone(to);
  const log = async (status, { waId = null, error = null } = {}) => {
    await dbPool.query(
      `INSERT INTO whatsapp_messages
         (school_id, direction, phone, contact_name, template_name, body, wa_message_id, status, error, event_key, campaign_id, ref_id)
       VALUES (?, 'out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [schoolId, phone || String(to || "").slice(0, 20), contactName, templateName,
       renderPreview(bodyText, bodyParams), waId, status, error, eventKey, campaignId, refId]
    );
  };

  if (!phone) {
    await log("failed", { error: "Invalid phone number" });
    return { ok: false, error: "Invalid phone number" };
  }
  if (await isOptedOut(schoolId, phone)) {
    await log("skipped", { error: "Opted out" });
    return { ok: false, error: "Opted out" };
  }

  const components = bodyParams.length
    ? [{ type: "body", parameters: bodyParams.map(v => ({ type: "text", text: String(v ?? "-") || "-" })) }]
    : [];

  try {
    const json = await graph(`/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
      method: "POST",
      body: {
        messaging_product: "whatsapp",
        to: phone,
        type: "template",
        template: { name: templateName, language: { code: language }, components },
      },
    });
    const waId = json.messages?.[0]?.id || null;
    await log("sent", { waId });
    return { ok: true, id: waId };
  } catch (err) {
    await log("failed", { error: err.message });
    return { ok: false, error: err.message };
  }
}

// Free-text reply. Meta rejects it unless the customer messaged us in the last 24h.
export async function sendText({ schoolId = 1, to, text }) {
  const phone = normalizePhone(to);
  if (!phone) throw new Error("Invalid phone number");
  const json = await graph(`/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    body: { messaging_product: "whatsapp", to: phone, type: "text", text: { body: text } },
  });
  const waId = json.messages?.[0]?.id || null;
  await dbPool.query(
    `INSERT INTO whatsapp_messages (school_id, direction, phone, body, wa_message_id, status)
     VALUES (?, 'out', ?, ?, ?, 'sent')`,
    [schoolId, phone, text, waId]
  );
  return { id: waId };
}

export async function listTemplates() {
  const out = [];
  let next = `/${process.env.WHATSAPP_WABA_ID}/message_templates?fields=name,status,category,language,components,rejected_reason&limit=100`;
  while (next) {
    const json = await graph(next);
    out.push(...(json.data || []));
    next = json.paging?.next ? json.paging.next.replace(GRAPH, "") : null;
  }
  return out.map(t => {
    const body = (t.components || []).find(c => c.type === "BODY");
    return {
      name: t.name,
      status: t.status,
      category: t.category,
      language: t.language,
      rejected_reason: t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : null,
      body: body?.text || "",
      variable_count: new Set((body?.text || "").match(/\{\{\d+\}\}/g) || []).size,
      components: t.components || [],
    };
  });
}

// Submits a new template for Meta review (usually approved within minutes to
// a few hours). Variables are {{1}}, {{2}}... and Meta requires a sample value
// for each.
export async function createTemplate({ name, category, language, headerText, bodyText, footerText, examples = [], buttons = [] }) {
  const components = [];
  if (headerText) components.push({ type: "HEADER", format: "TEXT", text: headerText });
  const body = { type: "BODY", text: bodyText };
  if (examples.length) body.example = { body_text: [examples] };
  components.push(body);
  if (footerText) components.push({ type: "FOOTER", text: footerText });
  if (buttons.length) components.push({ type: "BUTTONS", buttons });
  return graph(`/${process.env.WHATSAPP_WABA_ID}/message_templates`, {
    method: "POST",
    body: { name, category, language, components },
  });
}

// Template body text, cached briefly, so logged messages show the full text
// the customer received rather than just the filled-in values.
let templateCache = { at: 0, list: [] };
async function getTemplateBody(name, language) {
  try {
    if (Date.now() - templateCache.at > 10 * 60 * 1000) templateCache = { at: Date.now(), list: await listTemplates() };
    return templateCache.list.find(t => t.name === name && t.language === language)?.body || null;
  } catch {
    return null;
  }
}

export function clearTemplateCache() {
  templateCache = { at: 0, list: [] };
}

export async function deleteTemplate(name) {
  return graph(`/${process.env.WHATSAPP_WABA_ID}/message_templates?name=${encodeURIComponent(name)}`, { method: "DELETE" });
}

export function verifyWebhookSignature(rawBody, header) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) return false;
  if (!rawBody || !header?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const given = header.slice(7);
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

// ---------------------------------------------------------------------------
// Automations — each event offers a set of fields the admin can map onto the
// template's {{1}}, {{2}}... in the WhatsApp > Automations screen.
// ---------------------------------------------------------------------------

function fmtDate(d) {
  if (!d) return "-";
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }).format(new Date(d));
}

function fmtTime(t) {
  if (!t) return "-";
  const [h, m] = String(t).slice(0, 5).split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

function bookingFields(b) {
  const total = Number(b.total_fees || 0);
  const advance = Number(b.advance || 0);
  return {
    customer_name: b.customer_name || "there",
    booking_id: String(b.id),
    mobile_no: b.mobile_no || "-",
    branch: b.branch || "-",
    car_name: b.car_name || "-",
    instructor_name: b.instructor_name || "-",
    starting_from: fmtDate(b.starting_from),
    lesson_time: [b.allotted_time, b.allotted_time2, b.allotted_time3, b.allotted_time4].filter(Boolean).map(fmtTime).join(", ") || "-",
    training_days: String(b.training_days || "-"),
    total_fees: `₹${total}`,
    advance: `₹${advance}`,
    balance_due: `₹${Math.max(0, Math.round((total - advance) * 100) / 100)}`,
  };
}

export const WHATSAPP_FIELDS = {
  customer_name: "Customer name",
  booking_id: "Booking ID (app username)",
  mobile_no: "Registered mobile (app password)",
  branch: "Branch",
  car_name: "Car",
  instructor_name: "Instructor",
  starting_from: "Course start date",
  lesson_time: "Lesson time(s)",
  training_days: "Training days",
  total_fees: "Total fees",
  advance: "Advance paid",
  balance_due: "Balance due",
  enquiry_course: "Enquiry course",
  enquiry_branch: "Enquiry branch",
  today_time: "Today's lesson time",
  cancelled_classes: "Cancelled class(es)",
};

export const WHATSAPP_EVENTS = {
  booking_created: {
    label: "New registration — welcome + app login details",
    description: "Sent when a booking is created (website or admin). Same details as the welcome email: Booking ID as username, registered mobile as password.",
    fields: ["customer_name", "booking_id", "mobile_no", "branch", "car_name", "instructor_name", "starting_from", "lesson_time", "training_days", "total_fees", "advance", "balance_due"],
  },
  enquiry_created: {
    label: "New enquiry — thank you",
    description: "Sent when someone submits the enquiry form on the website.",
    fields: ["customer_name", "enquiry_course", "enquiry_branch"],
  },
  lesson_reminder: {
    label: "Lesson reminder — 2 hours before",
    description: "Sent ~2 hours before each scheduled lesson (Mon–Sat), alongside the app push notification.",
    fields: ["customer_name", "booking_id", "today_time", "branch", "car_name", "instructor_name"],
  },
  class_cancelled: {
    label: "Classes cancelled — car under maintenance",
    description: "Sent when an admin puts a car into maintenance and chooses to cancel its classes. Alongside the app push notification and email.",
    fields: ["customer_name", "booking_id", "cancelled_classes", "branch", "car_name", "instructor_name"],
  },
  // Its own event: the template approved for class_cancelled talks about the car.
  class_cancelled_absent: {
    label: "Classes cancelled — instructor not available",
    description: "Sent when an instructor is marked absent for today and their remaining classes are cancelled. Alongside the app push notification and email.",
    fields: ["customer_name", "booking_id", "cancelled_classes", "branch", "car_name", "instructor_name"],
  },
};

export async function getAutomation(schoolId, eventKey) {
  const [[row]] = await dbPool.query(
    `SELECT * FROM whatsapp_automations WHERE school_id = ? AND event_key = ? LIMIT 1`,
    [schoolId, eventKey]
  );
  return row || null;
}

export function parseParamMap(raw) {
  try {
    const arr = JSON.parse(raw || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function fireAutomation(schoolId, eventKey, { to, contactName, fields, refId }) {
  if (!isWhatsAppConfigured()) return;
  const auto = await getAutomation(schoolId, eventKey);
  if (!auto || !auto.enabled || !auto.template_name) return;
  const params = parseParamMap(auto.param_map).map(k => fields[k] ?? "-");
  return sendTemplate({
    schoolId, to, contactName, templateName: auto.template_name, language: auto.language,
    bodyParams: params, bodyText: await getTemplateBody(auto.template_name, auto.language), eventKey, refId,
  });
}

export async function notifyBookingCreated(schoolId, bookingId) {
  const [[b]] = await dbPool.query(`SELECT * FROM bookings WHERE id = ? LIMIT 1`, [bookingId]);
  if (!b) return;
  return fireAutomation(schoolId, "booking_created", {
    to: b.whatsapp_no || b.mobile_no, contactName: b.customer_name, fields: bookingFields(b), refId: b.id,
  });
}

export async function notifyEnquiryCreated(schoolId, enquiryId) {
  const [[e]] = await dbPool.query(
    `SELECT e.id, e.full_name, e.phone, b.branch_name, c.course_name
     FROM enquiries e
     LEFT JOIN branches b ON e.branch_id = b.id
     LEFT JOIN courses c ON e.course_id = c.id
     WHERE e.id = ? LIMIT 1`,
    [enquiryId]
  );
  if (!e) return;
  return fireAutomation(schoolId, "enquiry_created", {
    to: e.phone, contactName: e.full_name, refId: e.id,
    fields: { customer_name: e.full_name || "there", enquiry_course: e.course_name || "-", enquiry_branch: e.branch_name || "-" },
  });
}

export async function notifyLessonReminder(schoolId, bookingId, time) {
  const [[b]] = await dbPool.query(`SELECT * FROM bookings WHERE id = ? LIMIT 1`, [bookingId]);
  if (!b) return;
  return fireAutomation(schoolId, "lesson_reminder", {
    to: b.whatsapp_no || b.mobile_no, contactName: b.customer_name, refId: b.id,
    fields: { ...bookingFields(b), today_time: fmtTime(time) },
  });
}

// classes: [{ date: 'YYYY-MM-DD', time: 'HH:MM' }]; reason as in
// SCHOOL_CANCEL_REASONS (routes/carMaintenanceRules.js).
export async function notifyClassesCancelled(schoolId, bookingId, classes, reason) {
  const [[b]] = await dbPool.query(`SELECT * FROM bookings WHERE id = ? LIMIT 1`, [bookingId]);
  if (!b) return;
  const list = classes.map(c => `${fmtDate(`${c.date}T00:00:00+05:30`)} ${fmtTime(c.time)}`).join(", ");
  return fireAutomation(schoolId, reason === "instructor_absent" ? "class_cancelled_absent" : "class_cancelled", {
    to: b.whatsapp_no || b.mobile_no, contactName: b.customer_name, refId: b.id,
    fields: { ...bookingFields(b), cancelled_classes: list },
  });
}

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------

// Resolves a campaign audience to one row per phone number (students win over
// enquiries when a number is in both, since they have more fields to fill in).
export async function resolveAudience(schoolId, audience = {}) {
  const source = audience.source || "students";
  const statuses = Array.isArray(audience.statuses) ? audience.statuses.filter(Boolean) : [];
  const days = Number(audience.created_within_days) || 0;
  const branch = (audience.branch || "").trim();
  const byPhone = new Map();

  if (source === "students" || source === "both") {
    const cond = ["school_id = ?"];
    const params = [schoolId];
    if (statuses.length && source === "students") { cond.push("attendance_status IN (?)"); params.push(statuses); }
    if (branch) { cond.push("TRIM(branch) = ?"); params.push(branch); }
    if (days) { cond.push("created_at >= NOW() - INTERVAL ? DAY"); params.push(days); }
    const [rows] = await dbPool.query(`SELECT * FROM bookings WHERE ${cond.join(" AND ")} ORDER BY id DESC`, params);
    for (const b of rows) {
      const phone = normalizePhone(b.whatsapp_no || b.mobile_no);
      if (phone && !byPhone.has(phone)) byPhone.set(phone, { phone, name: b.customer_name, refId: b.id, fields: bookingFields(b) });
    }
  }

  if (source === "enquiries" || source === "both") {
    const cond = ["e.school_id = ?"];
    const params = [schoolId];
    if (statuses.length && source === "enquiries") { cond.push("e.status IN (?)"); params.push(statuses); }
    if (branch) { cond.push("b.branch_name = ?"); params.push(branch); }
    if (days) { cond.push("e.created_at >= NOW() - INTERVAL ? DAY"); params.push(days); }
    const [rows] = await dbPool.query(
      `SELECT e.id, e.full_name, e.phone, b.branch_name, c.course_name
       FROM enquiries e
       LEFT JOIN branches b ON e.branch_id = b.id
       LEFT JOIN courses c ON e.course_id = c.id
       WHERE ${cond.join(" AND ")} ORDER BY e.id DESC`,
      params
    );
    for (const e of rows) {
      const phone = normalizePhone(e.phone);
      if (phone && !byPhone.has(phone)) {
        byPhone.set(phone, {
          phone, name: e.full_name, refId: e.id,
          fields: { customer_name: e.full_name || "there", enquiry_course: e.course_name || "-", enquiry_branch: e.branch_name || "-" },
        });
      }
    }
  }

  const [optOuts] = await dbPool.query(`SELECT phone FROM whatsapp_opt_outs WHERE school_id = ?`, [schoolId]);
  optOuts.forEach(o => byPhone.delete(o.phone));
  return [...byPhone.values()];
}

// Sends one campaign to completion. Resumable: recipients that already have a
// row for this campaign are skipped, so a restart mid-send never double-sends.
const SEND_DELAY_MS = 100; // ~10/sec, well under Cloud API throughput limits
// One pm2 instance (ecosystem.config.cjs), so an in-memory set is enough to
// stop the minute cron re-entering a campaign that's still mid-send.
const runningCampaigns = new Set();
export async function runCampaign(campaignId) {
  if (runningCampaigns.has(campaignId)) return;
  runningCampaigns.add(campaignId);
  try {
    await sendCampaign(campaignId);
  } finally {
    runningCampaigns.delete(campaignId);
  }
}

async function sendCampaign(campaignId) {
  const [claim] = await dbPool.query(
    `UPDATE whatsapp_campaigns SET status = 'sending' WHERE id = ? AND status IN ('scheduled','sending')`,
    [campaignId]
  );
  if (!claim.affectedRows) return;
  const [[c]] = await dbPool.query(`SELECT * FROM whatsapp_campaigns WHERE id = ?`, [campaignId]);

  try {
    const recipients = await resolveAudience(c.school_id, JSON.parse(c.audience || "{}"));
    const [done] = await dbPool.query(`SELECT phone FROM whatsapp_messages WHERE campaign_id = ?`, [c.id]);
    const already = new Set(done.map(r => r.phone));
    await dbPool.query(`UPDATE whatsapp_campaigns SET total = ? WHERE id = ?`, [recipients.length, c.id]);

    const paramKeys = parseParamMap(c.param_map);
    const bodyText = await getTemplateBody(c.template_name, c.language);
    for (const r of recipients) {
      if (already.has(r.phone)) continue;
      // Stop promptly if an admin cancelled mid-send.
      const [[{ status }]] = await dbPool.query(`SELECT status FROM whatsapp_campaigns WHERE id = ?`, [c.id]);
      if (status === "cancelled") return;

      const result = await sendTemplate({
        schoolId: c.school_id, to: r.phone, contactName: r.name, templateName: c.template_name,
        language: c.language, bodyParams: paramKeys.map(k => r.fields[k] ?? "-"), bodyText, campaignId: c.id, refId: r.refId,
      });
      await dbPool.query(
        `UPDATE whatsapp_campaigns SET ${result.ok ? "sent = sent + 1" : "failed = failed + 1"} WHERE id = ?`,
        [c.id]
      );
      await new Promise(resolve => setTimeout(resolve, SEND_DELAY_MS));
    }
    await dbPool.query(`UPDATE whatsapp_campaigns SET status = 'done', finished_at = NOW() WHERE id = ?`, [c.id]);
  } catch (err) {
    console.error("[WHATSAPP] Campaign", campaignId, "failed:", err.message);
    await dbPool.query(
      `UPDATE whatsapp_campaigns SET status = 'failed', error = ?, finished_at = NOW() WHERE id = ?`,
      [err.message, campaignId]
    );
  }
}
