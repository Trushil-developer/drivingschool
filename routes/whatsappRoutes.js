import express from "express";
import { dbPool, requireAdmin } from "../server.js";
import {
  isWhatsAppConfigured, normalizePhone, sendTemplate, sendText, listTemplates, createTemplate,
  deleteTemplate, clearTemplateCache, verifyWebhookSignature, WHATSAPP_EVENTS, WHATSAPP_FIELDS,
  parseParamMap, resolveAudience, runCampaign,
} from "../public/service/whatsapp.service.js";

const router = express.Router();

// Incoming messages carry no session; this deployment has one WhatsApp
// number, owned by this school.
const WEBHOOK_SCHOOL_ID = Number(process.env.WHATSAPP_SCHOOL_ID) || 1;
const STOP_WORDS = ["stop", "unsubscribe", "stop all", "cancel"];
const START_WORDS = ["start", "subscribe", "unstop"];

/* =============================
   WEBHOOK — Meta verification handshake (GET) and events (POST)
   Callback URL to give Meta: https://www.dwarkeshdrivingschool.com/api/whatsapp/webhook
============================= */
router.get("/webhook", (req, res) => {
  if (req.query["hub.mode"] === "subscribe" && process.env.WHATSAPP_VERIFY_TOKEN &&
      req.query["hub.verify_token"] === process.env.WHATSAPP_VERIFY_TOKEN) {
    return res.status(200).send(req.query["hub.challenge"]);
  }
  res.sendStatus(403);
});

router.post("/webhook", async (req, res) => {
  if (!verifyWebhookSignature(req.rawBody, req.get("x-hub-signature-256"))) {
    return res.sendStatus(401);
  }
  // Acknowledge straight away — Meta retries anything slower than a few seconds.
  res.sendStatus(200);

  try {
    for (const entry of req.body.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};

        for (const s of value.statuses || []) {
          // Statuses can arrive out of order; never move 'read' back to 'delivered'.
          const rank = { sent: 1, delivered: 2, read: 3, failed: 4 };
          const error = s.errors?.[0] ? `${s.errors[0].title || ""} ${s.errors[0].error_data?.details || ""}`.trim() : null;
          const [[row]] = await dbPool.query(`SELECT id, status FROM whatsapp_messages WHERE wa_message_id = ?`, [s.id]);
          if (!row) continue;
          if ((rank[s.status] || 0) <= (rank[row.status] || 0)) continue;
          await dbPool.query(`UPDATE whatsapp_messages SET status = ?, error = COALESCE(?, error) WHERE id = ?`, [s.status, error, row.id]);
          if (s.status === "failed") {
            await dbPool.query(
              `UPDATE whatsapp_campaigns c JOIN whatsapp_messages m ON m.campaign_id = c.id
               SET c.sent = GREATEST(c.sent - 1, 0), c.failed = c.failed + 1 WHERE m.id = ?`,
              [row.id]
            );
          }
        }

        const names = Object.fromEntries((value.contacts || []).map(c => [c.wa_id, c.profile?.name || null]));
        for (const m of value.messages || []) {
          const phone = normalizePhone(m.from);
          if (!phone) continue;
          const text = m.text?.body || m.button?.text || m.interactive?.button_reply?.title || `[${m.type}]`;
          await dbPool.query(
            `INSERT IGNORE INTO whatsapp_messages (school_id, direction, phone, contact_name, body, wa_message_id, status)
             VALUES (?, 'in', ?, ?, ?, ?, 'received')`,
            [WEBHOOK_SCHOOL_ID, phone, names[m.from] || null, text, m.id]
          );
          const word = text.trim().toLowerCase();
          if (STOP_WORDS.includes(word)) {
            await dbPool.query(`INSERT IGNORE INTO whatsapp_opt_outs (school_id, phone) VALUES (?, ?)`, [WEBHOOK_SCHOOL_ID, phone]);
          } else if (START_WORDS.includes(word)) {
            await dbPool.query(`DELETE FROM whatsapp_opt_outs WHERE school_id = ? AND phone = ?`, [WEBHOOK_SCHOOL_ID, phone]);
          }
        }
      }
    }
  } catch (err) {
    console.error("WHATSAPP WEBHOOK ERROR:", err);
  }
});

/* =============================
   SETUP STATUS
============================= */
router.get("/status", requireAdmin, async (req, res) => {
  res.json({
    success: true,
    configured: isWhatsAppConfigured(),
    webhook_secret_set: Boolean(process.env.WHATSAPP_APP_SECRET),
    verify_token_set: Boolean(process.env.WHATSAPP_VERIFY_TOKEN),
    webhook_url: `${req.protocol}://${req.get("host")}/api/whatsapp/webhook`,
  });
});

/* =============================
   TEMPLATES (live from Meta)
============================= */
router.get("/templates", requireAdmin, async (req, res) => {
  try {
    res.json({ success: true, templates: await listTemplates() });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

router.post("/templates", requireAdmin, async (req, res) => {
  const { name, category, language, headerText, bodyText, footerText, examples, buttons } = req.body;
  if (!/^[a-z0-9_]{1,512}$/.test(name || "")) {
    return res.json({ success: false, error: "Name: lowercase letters, numbers and underscores only" });
  }
  if (!["MARKETING", "UTILITY"].includes(category)) return res.json({ success: false, error: "Invalid category" });
  if (!bodyText?.trim()) return res.json({ success: false, error: "Message body is required" });
  const varCount = new Set(bodyText.match(/\{\{\d+\}\}/g) || []).size;
  const ex = Array.isArray(examples) ? examples.slice(0, varCount) : [];
  if (ex.length < varCount || ex.some(v => !String(v).trim())) {
    return res.json({ success: false, error: `Give a sample value for each of the ${varCount} variables` });
  }
  try {
    const out = await createTemplate({
      name, category, language: language || "en", headerText: headerText?.trim() || null,
      bodyText: bodyText.trim(), footerText: footerText?.trim() || null, examples: ex,
      buttons: Array.isArray(buttons) ? buttons : [],
    });
    clearTemplateCache();
    res.json({ success: true, id: out.id, status: out.status });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

router.delete("/templates/:name", requireAdmin, async (req, res) => {
  try {
    await deleteTemplate(req.params.name);
    clearTemplateCache();
    res.json({ success: true });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

router.post("/send-test", requireAdmin, async (req, res, next) => {
  try {
    const { to, templateName, language, params } = req.body;
    if (!to || !templateName) return res.json({ success: false, error: "Phone and template are required" });
    const r = await sendTemplate({
      schoolId: req.schoolId, to, templateName, language: language || "en",
      bodyParams: Array.isArray(params) ? params : [], eventKey: "test",
    });
    res.json(r.ok ? { success: true } : { success: false, error: r.error });
  } catch (err) {
    next(err);
  }
});

/* =============================
   AUTOMATIONS
============================= */
router.get("/automations", requireAdmin, async (req, res, next) => {
  try {
    const [rows] = await dbPool.query(`SELECT * FROM whatsapp_automations WHERE school_id = ?`, [req.schoolId]);
    const byKey = Object.fromEntries(rows.map(r => [r.event_key, r]));
    const automations = Object.entries(WHATSAPP_EVENTS).map(([key, ev]) => ({
      event_key: key,
      label: ev.label,
      description: ev.description,
      fields: ev.fields.map(f => ({ key: f, label: WHATSAPP_FIELDS[f] })),
      enabled: Boolean(byKey[key]?.enabled),
      template_name: byKey[key]?.template_name || "",
      language: byKey[key]?.language || "en",
      param_map: parseParamMap(byKey[key]?.param_map),
    }));
    res.json({ success: true, automations });
  } catch (err) {
    next(err);
  }
});

router.put("/automations/:eventKey", requireAdmin, async (req, res, next) => {
  try {
    const ev = WHATSAPP_EVENTS[req.params.eventKey];
    if (!ev) return res.status(404).json({ success: false, error: "Unknown event" });
    const { enabled, template_name, language, param_map } = req.body;
    const map = (Array.isArray(param_map) ? param_map : []).filter(k => ev.fields.includes(k));
    if (enabled && !template_name) return res.json({ success: false, error: "Pick a template before turning this on" });
    await dbPool.query(
      `INSERT INTO whatsapp_automations (school_id, event_key, enabled, template_name, language, param_map)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), template_name = VALUES(template_name),
         language = VALUES(language), param_map = VALUES(param_map)`,
      [req.schoolId, req.params.eventKey, enabled ? 1 : 0, template_name || null, language || "en", JSON.stringify(map)]
    );
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

/* =============================
   CAMPAIGNS
============================= */
function cleanAudience(a = {}) {
  return {
    source: ["students", "enquiries", "both"].includes(a.source) ? a.source : "students",
    statuses: Array.isArray(a.statuses) ? a.statuses.map(String).slice(0, 10) : [],
    branch: String(a.branch || "").slice(0, 100),
    created_within_days: Math.max(0, Math.min(Number(a.created_within_days) || 0, 3650)),
  };
}

router.post("/audience-preview", requireAdmin, async (req, res, next) => {
  try {
    const list = await resolveAudience(req.schoolId, cleanAudience(req.body));
    res.json({ success: true, count: list.length, sample: list.slice(0, 5).map(r => ({ name: r.name, phone: r.phone })) });
  } catch (err) {
    next(err);
  }
});

router.get("/campaigns", requireAdmin, async (req, res, next) => {
  try {
    const [rows] = await dbPool.query(
      `SELECT c.*,
              (SELECT COUNT(*) FROM whatsapp_messages m WHERE m.campaign_id = c.id AND m.status = 'delivered') AS delivered,
              (SELECT COUNT(*) FROM whatsapp_messages m WHERE m.campaign_id = c.id AND m.status = 'read') AS read_count
       FROM whatsapp_campaigns c WHERE c.school_id = ? ORDER BY c.id DESC LIMIT 100`,
      [req.schoolId]
    );
    res.json({ success: true, campaigns: rows });
  } catch (err) {
    next(err);
  }
});

router.post("/campaigns", requireAdmin, async (req, res, next) => {
  try {
    const { name, template_name, language, param_map, audience, scheduled_at } = req.body;
    if (!name?.trim() || !template_name) return res.json({ success: false, error: "Name and template are required" });
    const when = scheduled_at ? new Date(scheduled_at) : new Date();
    if (isNaN(when)) return res.json({ success: false, error: "Invalid schedule time" });
    const allowed = Object.keys(WHATSAPP_FIELDS);
    const map = (Array.isArray(param_map) ? param_map : []).filter(k => allowed.includes(k));
    const [r] = await dbPool.query(
      `INSERT INTO whatsapp_campaigns (school_id, name, template_name, language, param_map, audience, scheduled_at, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [req.schoolId, name.trim().slice(0, 150), template_name, language || "en", JSON.stringify(map),
       JSON.stringify(cleanAudience(audience)), when, req.session?.adminId || null]
    );
    // Due now → start immediately rather than waiting for the next cron tick.
    if (when <= new Date()) runCampaign(r.insertId).catch(err => console.error("[WHATSAPP] Campaign start failed:", err));
    res.json({ success: true, id: r.insertId });
  } catch (err) {
    next(err);
  }
});

router.post("/campaigns/:id/cancel", requireAdmin, async (req, res, next) => {
  try {
    const [r] = await dbPool.query(
      `UPDATE whatsapp_campaigns SET status = 'cancelled', finished_at = NOW()
       WHERE id = ? AND school_id = ? AND status IN ('scheduled','sending')`,
      [req.params.id, req.schoolId]
    );
    res.json(r.affectedRows ? { success: true } : { success: false, error: "Campaign already finished" });
  } catch (err) {
    next(err);
  }
});

/* =============================
   MESSAGES LOG, REPLIES, OPT-OUTS
============================= */
router.get("/messages", requireAdmin, async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = 50;
    const cond = ["school_id = ?"];
    const params = [req.schoolId];
    if (req.query.direction === "in" || req.query.direction === "out") { cond.push("direction = ?"); params.push(req.query.direction); }
    if (req.query.status) { cond.push("status = ?"); params.push(req.query.status); }
    if (req.query.search) {
      cond.push("(phone LIKE ? OR contact_name LIKE ? OR body LIKE ?)");
      const s = `%${req.query.search}%`;
      params.push(s, s, s);
    }
    const where = cond.join(" AND ");
    const [[{ total }]] = await dbPool.query(`SELECT COUNT(*) AS total FROM whatsapp_messages WHERE ${where}`, params);
    const [rows] = await dbPool.query(
      `SELECT * FROM whatsapp_messages WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    res.json({ success: true, messages: rows, total, page, limit });
  } catch (err) {
    next(err);
  }
});

router.post("/reply", requireAdmin, async (req, res) => {
  const { to, text } = req.body;
  if (!to || !text?.trim()) return res.json({ success: false, error: "Phone and message are required" });
  try {
    await sendText({ schoolId: req.schoolId, to, text: text.trim().slice(0, 4096) });
    res.json({ success: true });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

router.get("/opt-outs", requireAdmin, async (req, res, next) => {
  try {
    const [rows] = await dbPool.query(
      `SELECT phone, created_at FROM whatsapp_opt_outs WHERE school_id = ? ORDER BY id DESC`,
      [req.schoolId]
    );
    res.json({ success: true, optOuts: rows });
  } catch (err) {
    next(err);
  }
});

router.post("/opt-outs", requireAdmin, async (req, res, next) => {
  try {
    const phone = normalizePhone(req.body.phone);
    if (!phone) return res.json({ success: false, error: "Invalid phone number" });
    await dbPool.query(`INSERT IGNORE INTO whatsapp_opt_outs (school_id, phone) VALUES (?, ?)`, [req.schoolId, phone]);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.delete("/opt-outs/:phone", requireAdmin, async (req, res, next) => {
  try {
    await dbPool.query(`DELETE FROM whatsapp_opt_outs WHERE school_id = ? AND phone = ?`, [req.schoolId, req.params.phone]);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

export default router;
