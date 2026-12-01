
import { json } from "../_lib/session.js";
import {
  authorizeAdmin,
  adminAuthResponse
} from "../_lib/admin-auth.js";
import { queueMaintenanceBroadcast } from "./broadcast.js";

const DEFAULT_MESSAGE =
  "نعتذر عن الإزعاج، بوت OXIDE HUB تحت الصيانة حالياً. سنعود قريباً.";

async function ensureSiteSettingsTable(DB) {
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS site_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL DEFAULT 0
    )
  `).run();

  const columns = await DB.prepare("PRAGMA table_info(site_settings)").all();
  const names = (columns.results || []).map(column => column.name);

  if (!names.includes("setting_key") || !names.includes("setting_value")) {
    throw new Error("SITE_SETTINGS_SCHEMA_INVALID");
  }
  if (!names.includes("updated_at")) {
    await DB.prepare("ALTER TABLE site_settings ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0").run();
  }
}

async function readSettings(env) {
  await ensureSiteSettingsTable(env.DB);
  const result = await env.DB.prepare(
    "SELECT setting_key, setting_value FROM site_settings WHERE setting_key IN (?, ?)"
  ).bind(
    "maintenance_enabled",
    "maintenance_message"
  ).all();

  const settings = {};

  for (const row of result.results || []) {
    settings[row.setting_key] = row.setting_value;
  }

  return {
    maintenance: settings.maintenance_enabled === "1",
    message: settings.maintenance_message || DEFAULT_MESSAGE
  };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  try {
    if (!env.DB) {
      return json({
        success: false,
        error: "SERVER_CONFIG"
      }, 500);
    }

    const body = await request.json();

    const auth = await authorizeAdmin(
      String(body.initData || ""),
      env,
      "maintenance"
    );

    if (!auth.ok) {
      return adminAuthResponse(auth);
    }

    if (body.action === "get") {
      return json({
        success: true,
        ...(await readSettings(env))
      });
    }

    if (body.action !== "save") {
      return json({
        success: false,
        error: "INVALID_ACTION"
      }, 400);
    }

    if (typeof body.maintenance !== "boolean") {
      return json({
        success: false,
        error: "INVALID_STATUS"
      }, 400);
    }

    const message = String(body.message || "").trim();

    if (!message || message.length > 1000) {
      return json({
        success: false,
        error: "INVALID_MESSAGE"
      }, 400);
    }

    const previousSettings = await readSettings(env);
    const shouldBroadcastMaintenance = body.maintenance && !previousSettings.maintenance;
    if (shouldBroadcastMaintenance && typeof context.waitUntil !== "function") {
      return json({ success: false, error: "BACKGROUND_EXECUTION_UNAVAILABLE" }, 503);
    }

    const now = Math.floor(Date.now() / 1000);

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO site_settings (setting_key, setting_value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(setting_key) DO UPDATE SET
         setting_value = excluded.setting_value,
         updated_at = excluded.updated_at`
      ).bind(
        "maintenance_enabled",
        body.maintenance ? "1" : "0",
        now
      ),

      env.DB.prepare(
        `INSERT INTO site_settings (setting_key, setting_value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(setting_key) DO UPDATE SET
         setting_value = excluded.setting_value,
         updated_at = excluded.updated_at`
      ).bind(
        "maintenance_message",
        message,
        now
      )
    ]);

    let broadcastQueued = false;
    let broadcastJobId = null;
    if (shouldBroadcastMaintenance) {
      try {
        const queued = await queueMaintenanceBroadcast(
          context,
          "🛠️ بوت OXIDE HUB تحت الصيانة مؤقتًا.\\n\\n" + message
        );
        broadcastQueued = true;
        broadcastJobId = queued.jobId;
      } catch (broadcastError) {
        console.error("[OXIDE_MAINTENANCE_BROADCAST]", broadcastError?.message || broadcastError);
      }
    }

    return json({
      success: true,
      maintenance: body.maintenance,
      message,
      broadcastQueued,
      broadcastJobId
    });

  } catch (error) {
    console.error("Admin maintenance error:", error);

    return json({
      success: false,
      error: "MAINTENANCE_FAILED"
    }, 500);
  }
}
