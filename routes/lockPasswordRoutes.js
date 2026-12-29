// App Settings → Lock password. Only the admin role can change it; managers
// are who the locks guard against.
import express from "express";
import { requireAdmin, logAudit } from "../server.js";
import {
  lockPasswordSource, verifyLockPassword, setLockPassword, LOCK_PASSWORD_MIN,
} from "./lockPassword.js";

const router = express.Router();
const isAdmin = req => req.session?.adminRole === "admin";

router.get("/status", requireAdmin, async (req, res, next) => {
  try {
    const src = await lockPasswordSource(req.schoolId);
    res.json({
      success: true,
      source: src.source,           // 'app' | 'env' | 'none'
      updated_at: src.updated_at || null,
      can_change: isAdmin(req),
      min_length: LOCK_PASSWORD_MIN,
    });
  } catch (err) { next(err); }
});

router.put("/", requireAdmin, async (req, res, next) => {
  if (!isAdmin(req)) {
    return res.status(403).json({ success: false, error: "Only an admin can change the lock password" });
  }
  const { current_password, new_password } = req.body || {};
  try {
    const src = await lockPasswordSource(req.schoolId);
    // No password anywhere yet: the first one can be set without a current one.
    if (src.source !== "none") {
      const v = await verifyLockPassword(req, current_password);
      if (!v.ok) {
        return res.json({ success: false, error: v.missing ? "Enter the current lock password" : v.error.replace(/^Incorrect password/, "Current password is incorrect") });
      }
    }
    if (typeof new_password !== "string" || new_password.length < LOCK_PASSWORD_MIN) {
      return res.json({ success: false, error: `The new password must be at least ${LOCK_PASSWORD_MIN} characters` });
    }
    if (Buffer.byteLength(new_password) > 72) {
      return res.json({ success: false, error: "The new password is too long (max 72 characters)" });
    }
    if (new_password.trim() !== new_password) {
      return res.json({ success: false, error: "The new password can't start or end with a space" });
    }
    await setLockPassword(req, new_password);
    await logAudit(req, { action: "lock_password.change", entityType: "school", entityId: req.schoolId, details: { previous_source: src.source } });
    res.json({ success: true });
  } catch (err) { next(err); }
});

export default router;
