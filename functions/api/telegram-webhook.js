import { ensureSupportTables } from "./_lib/support.js";

function getBotLanguage() {
  // Russian is the default language for every new bot conversation.
  return "ru";
}

const botTexts = {
  ar: {
    adminTitle: "🔐 لوحة إدارة OXIDE HUB",
    adminBody: "اضغط على الزر لفتح لوحة التحكم داخل تيليجرام.",
    adminButton: "فتح لوحة الإدارة 🔐",
    adminCommand: "لوحة الإدارة",
    welcome: "🚀 مرحبًا بك في OXIDE HUB!\n💎 أنجز المهام، اجمع العملات، وادعُ أصدقاءك لتربح المزيد!\n🔥 رحلتك نحو المكافآت تبدأ الآن!",
    open: "فتح OXIDE HUB"
  },
  en: {
    adminTitle: "🔐 OXIDE HUB Admin Panel",
    adminBody: "Tap the button to open the control panel inside Telegram.",
    adminButton: "Open Admin Panel 🔐",
    adminCommand: "Admin panel",
    welcome: "🚀 Welcome to OXIDE HUB!\n💎 Complete tasks, collect coins, and invite friends to earn more!\n🔥 Your rewards journey starts now!",
    open: "Open OXIDE HUB"
  },
  ru: {
    adminTitle: "🔐 Панель администратора OXIDE HUB",
    adminBody: "Нажмите кнопку, чтобы открыть панель управления в Telegram.",
    adminButton: "Открыть панель 🔐",
    adminCommand: "Панель администратора",
    welcome: "🚀 Добро пожаловать в OXIDE HUB!\n💎 Выполняйте задания, собирайте монеты и приглашайте друзей, чтобы зарабатывать больше!\n🔥 Ваш путь к наградам начинается сейчас!",
    open: "Открыть OXIDE HUB"
  }
};


async function stableUserUuid(telegramId) {
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode("OXIDE-HUB-TELEGRAM:" + String(telegramId))
  ));
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

async function telegramCall(token, method, payload) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error("TELEGRAM_API_ERROR");
  return data.result;
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBAPP_URL || !env.TELEGRAM_WEBHOOK_SECRET || !(env.OXIDE_OWNER_TELEGRAM_ID || env.TELEGRAM_ADMIN_ID)) {
      return json({ ok: false, error: "SERVER_CONFIGURATION_MISSING" }, 500);
    }
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
      return json({ ok: false }, 403);
    }
    const update = await request.json();
    const message = update.message;
    if (!message?.chat?.id || !message?.from?.id) return json({ ok: true });
    const messageText = typeof message.text === "string" ? message.text.trim() : "";
    const messageCaption = typeof message.caption === "string" ? message.caption.trim() : "";

    // Handle the owner's SKIN command before optional menu-button maintenance calls.
    const skinOwnerIds = [env.OXIDE_OWNER_TELEGRAM_ID, env.TELEGRAM_ADMIN_ID]
      .filter(Boolean).map(value => String(value).trim());
    const isSkinOwnerPrivateChat = skinOwnerIds.includes(String(message.from.id)) &&
      String(message.chat.type) === "private" &&
      String(message.chat.id) === String(message.from.id);
    if (isSkinOwnerPrivateChat && /^\/skin(?:@\w+)?(?:\s|$)/i.test(messageText)) {
      const skinUrl = env.TELEGRAM_WEBAPP_URL.replace(/\/$/, "") + "/skin.html";
      await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: message.chat.id,
        text: "⚔️ SKIN — لوحة إدارة ملابس وأسلحة المحارب\nهذه اللوحة خاصة بحساب المالك فقط.",
        reply_markup: { inline_keyboard: [[{ text: "فتح لوحة SKIN ⚔️", web_app: { url: skinUrl } }]] }
      });
      return json({ ok: true, skinCommand: true });
    }

    // Keep the persistent chat menu button pointed at the OXIDE HUB Mini App.
    // Reapply both the bot-wide default and this chat's override on every update,
    // so an old /admin menu button cannot replace it later.
    const oxideMenuButton = {
      type: "web_app",
      text: "Открыть OXIDE 🚀",
      web_app: { url: env.TELEGRAM_WEBAPP_URL }
    };
    await telegramCall(env.TELEGRAM_BOT_TOKEN, "setChatMenuButton", {
      menu_button: oxideMenuButton
    });
    await telegramCall(env.TELEGRAM_BOT_TOKEN, "setChatMenuButton", {
      chat_id: message.chat.id,
      menu_button: oxideMenuButton
    });
    // Remove command-menu entries globally; /admin remains available by typing it
    // and its handler below still checks the owner Telegram ID.
    for (const scope of [
      undefined,
      { type: "all_private_chats" },
      { type: "all_group_chats" },
      { type: "all_chat_administrators" }
    ]) {
      await telegramCall(env.TELEGRAM_BOT_TOKEN, "deleteMyCommands", scope ? { scope } : {});
    }

    // An administrator can reply directly to the support notification in Telegram.
    // The reply is stored in the same conversation and appears in the user's support tab.
    if (message.reply_to_message &&
        String(message.chat.id) === String(env.TELEGRAM_ADMIN_ID) &&
        env.DB) {
      await ensureSupportTables(env.DB);
      const original = await env.DB.prepare(`
        SELECT id, conversation_id
        FROM support_messages
        WHERE telegram_chat_id = ? AND telegram_message_id = ? AND sender = 'user'
        LIMIT 1
      `).bind(String(message.chat.id), Number(message.reply_to_message.message_id)).first();

      if (original) {
        const now = Math.floor(Date.now() / 1000);
        const replyText = String(message.text || "").trim().slice(0, 2000);
        if (replyText) {
          await env.DB.prepare(`
            INSERT INTO support_messages
              (conversation_id, sender, message_type, message_text, created_at)
            VALUES (?, 'admin', 'text', ?, ?)
          `).bind(original.conversation_id, replyText, now).run();
          await env.DB.prepare(`
            UPDATE support_conversations
            SET updated_at = ?, status = 'open'
            WHERE id = ?
          `).bind(now, original.conversation_id).run();
        }
        return json({ ok: true, supportReplySaved: Boolean(replyText) });
      }
    }

    const configuredOwnerIds = [
      env.OXIDE_OWNER_TELEGRAM_ID,
      env.TELEGRAM_ADMIN_ID
    ].filter(Boolean).map(value => String(value).trim());
    const isOwnerPrivateChat = configuredOwnerIds.includes(String(message.from.id)) &&
      String(message.chat.type) === "private" &&
      String(message.chat.id) === String(message.from.id);

    // Owner-only on-demand activity report. Counts are best-effort so a missing optional table
    // never prevents the owner from receiving the rest of the report.
    if (isOwnerPrivateChat && /^\\/oxide_report(?:@\\w+)?$/i.test(messageText) && env.DB) {
      const now=Math.floor(Date.now()/1000),since=now-86400;
      const count=async(sql,...args)=>{try{const row=await env.DB.prepare(sql).bind(...args).first();return Number(row?.total||0);}catch{return 0;}};
      const [users,newUsers,pendingOrders,battles,referrals]=await Promise.all([
        count("SELECT COUNT(*) AS total FROM users WHERE status='active'"),
        count("SELECT COUNT(*) AS total FROM users WHERE created_at>=?",since),
        count("SELECT COUNT(*) AS total FROM redemption_orders WHERE status='pending'"),
        count("SELECT COUNT(*) AS total FROM oxide_battle_matches WHERE created_at>=?",since),
        count("SELECT COUNT(*) AS total FROM referrals WHERE created_at>=?",since)
      ]);
      await telegramCall(env.TELEGRAM_BOT_TOKEN,"sendMessage",{
        chat_id:message.chat.id,
        text:"📊 OXIDE HUB — تقرير آخر 24 ساعة\\n\\n👥 المستخدمون النشطون: "+users+
          "\\n🆕 مستخدمون جدد: "+newUsers+"\\n💰 طلبات السحب/الاستبدال المعلقة: "+pendingOrders+
          "\\n⚔️ المعارك التي بدأت: "+battles+"\\n🔗 إحالات جديدة: "+referrals+
          "\\n\\n🕒 "+new Date(now*1000).toISOString()+
          "\\n\\nللحصول على تقرير جديد أرسل /oxide_report."
      });
      return json({ok:true,ownerReport:true});
    }

    // When maintenance is enabled in the admin panel, pause bot replies for everyone
    // except the owner's private chat. The existing site maintenance switch controls this.
    if (!isOwnerPrivateChat && env.DB) {
      try {
        const maintenanceRows = await env.DB.prepare(
          "SELECT setting_key, setting_value FROM site_settings WHERE setting_key IN (?, ?)"
        ).bind("maintenance_enabled", "maintenance_message").all();
        const maintenanceSettings = Object.fromEntries(
          (maintenanceRows.results || []).map(row => [row.setting_key, row.setting_value])
        );
        if (maintenanceSettings.maintenance_enabled === "1") {
          const maintenanceMessage = String(maintenanceSettings.maintenance_message || "نعتذر عن الإزعاج، البوت تحت الصيانة حالياً. سنعود قريباً.");
          await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
            chat_id: message.chat.id,
            text: "🛠️ البوت تحت الصيانة مؤقتًا.\n\n" + maintenanceMessage
          });
          return json({ ok: true, maintenance: true });
        }
      } catch (maintenanceError) {
        // A missing settings table or temporary database issue must not break normal bot handling.
        console.error("[OXIDE_BOT_MAINTENANCE_CHECK]", maintenanceError?.message || maintenanceError);
      }
    }

    // Private SKIMI workspace. Keep the existing OXIDE HUB menu button and flows unchanged.
    if (isOwnerPrivateChat && /^\/SKIMI(?:@\w+)?$/i.test(messageText)) {
      const skimiUrl = env.TELEGRAM_WEBAPP_URL.replace(/\/$/, "") + "/skimi.html";
      await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: message.chat.id,
        text: "🧩 SKIMI — مساحة التطوير الخاصة\nهذه الصفحة مخصصة لحساب المالك فقط.",
        reply_markup: {
          inline_keyboard: [[{
            text: "فتح SKIMI 🧩",
            web_app: { url: skimiUrl }
          }]]
        }
      });
      return json({ ok: true });
    }

    // Owner-only channel publishing wizard: /post, then send a photo/video with caption.
    if (isOwnerPrivateChat && (/^\/post(?:@\\w+)?$/.test(messageText) || messageText === "ارسل منشور" || messageText === "أرسل منشور")) {
      if (!env.DB) {
        await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", { chat_id: message.chat.id, text: "Не удалось начать публикацию: база данных сейчас недоступна." });
        return json({ ok: true });
      }
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_channel_post_drafts (
        owner_telegram_id TEXT PRIMARY KEY,
        requested_at INTEGER NOT NULL
      )`).run();
      await env.DB.prepare("INSERT OR REPLACE INTO oxide_channel_post_drafts(owner_telegram_id,requested_at) VALUES(?,?)")
        .bind(String(message.from.id), Math.floor(Date.now() / 1000)).run();
      await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: message.chat.id,
        text: "📢 Отправьте изображение или видео с подписью (Caption). Публикация будет автоматически размещена в канале @OxideHubOfficial.\n\nОтправьте /cancel, чтобы отменить действие."
      });
      return json({ ok: true });
    }

    if (isOwnerPrivateChat && /^\/cancel(?:@\\w+)?$/.test(messageText)) {
      if (env.DB) await env.DB.prepare("DELETE FROM oxide_channel_post_drafts WHERE owner_telegram_id=?")
        .bind(String(message.from.id)).run().catch(() => {});
      await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: message.chat.id,
        text: "Подготовка публикации отменена."
      });
      return json({ ok: true });
    }

    if (isOwnerPrivateChat && env.DB) {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_channel_post_drafts (
        owner_telegram_id TEXT PRIMARY KEY,
        requested_at INTEGER NOT NULL
      )`).run();
      const draft = await env.DB.prepare("SELECT requested_at FROM oxide_channel_post_drafts WHERE owner_telegram_id=?")
        .bind(String(message.from.id)).first();
      if (draft) {
        const age = Math.floor(Date.now() / 1000) - Number(draft.requested_at || 0);
        if (age > 600) {
          await env.DB.prepare("DELETE FROM oxide_channel_post_drafts WHERE owner_telegram_id=?")
            .bind(String(message.from.id)).run();
          await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
            chat_id: message.chat.id,
            text: "Время подготовки публикации истекло. Отправьте /post, чтобы начать заново."
          });
          return json({ ok: true });
        }
        const photo = Array.isArray(message.photo) && message.photo.length ? message.photo[message.photo.length - 1] : null;
        const video = message.video || null;
        const caption = messageCaption.slice(0, 1024);
        if (photo || video) {
          const mediaType = photo ? "sendPhoto" : "sendVideo";
          const media = photo ? photo.file_id : video.file_id;
          await telegramCall(env.TELEGRAM_BOT_TOKEN, mediaType, {
            chat_id: "@OxideHubOfficial",
            [photo ? "photo" : "video"]: media,
            caption: caption || undefined,
            reply_markup: {
              inline_keyboard: [[{
                text: "🚀 Открыть бот OXIDE HUB",
                url: "https://t.me/OxideHub_bot"
              }]]
            }
          });
          await env.DB.prepare("DELETE FROM oxide_channel_post_drafts WHERE owner_telegram_id=?")
            .bind(String(message.from.id)).run();
          await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
            chat_id: message.chat.id,
            text: "✅ Публикация успешно размещена в канале @OxideHubOfficial."
          });
          return json({ ok: true, channelPostPublished: true });
        }
        await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
          chat_id: message.chat.id,
          text: "Отправьте изображение или видео с подписью (Caption). Или отправьте /cancel для отмены."
        });
        return json({ ok: true });
      }
    }

    const language = getBotLanguage(message.from.language_code);
    const words = botTexts[language];

    // Owner and active deputies can open the admin panel in a private chat.
    // The admin API independently verifies Telegram initData and enforces each deputy's permissions.
    const adminMatch = messageText.match(/^\/admin(?:@\w+)?$/);
    if (adminMatch) {
      const senderId = String(message.from.id);
      const ownerId = String(env.OXIDE_OWNER_TELEGRAM_ID || env.TELEGRAM_ADMIN_ID || "");
      const isPrivateChat = String(message.chat.type) === "private" &&
        String(message.chat.id) === senderId;
      let canOpenAdmin = isPrivateChat && senderId === ownerId;

      if (isPrivateChat && !canOpenAdmin && env.DB) {
        const deputy = await env.DB.prepare(
          "SELECT telegram_id FROM oxide_admin_deputies WHERE telegram_id = ? AND active = 1 LIMIT 1"
        ).bind(senderId).first();
        canOpenAdmin = Boolean(deputy);
      }

      if (canOpenAdmin) {
        const adminUrl = env.TELEGRAM_WEBAPP_URL.replace(/\/$/, "") + "/admin.html";
        await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
          chat_id: message.chat.id,
          text: words.adminTitle + "\n" + words.adminBody,
          reply_markup: {
            inline_keyboard: [[{
              text: words.adminButton,
              web_app: { url: adminUrl }
            }]]
          }
        });
      } else if (isPrivateChat && (env.OXIDE_OWNER_TELEGRAM_ID || env.TELEGRAM_ADMIN_ID)) {
        const ownerId = String(env.OXIDE_OWNER_TELEGRAM_ID || env.TELEGRAM_ADMIN_ID);
        await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
          chat_id: ownerId,
          text: "🚨 محاولة وصول غير مصرّح بها إلى لوحة الإدارة\n\n🆔 Telegram ID: "+senderId+
            "\n👤 الاسم: "+([message.from.first_name,message.from.last_name].filter(Boolean).join(" ") || "غير متوفر")+
            "\n🔗 Username: "+(message.from.username ? "@"+message.from.username : "غير متوفر")+
            "\n📍 الأمر: /admin\n⛔ النتيجة: تم الرفض"
        }).catch(error => console.error("[OXIDE_ADMIN_ACCESS_ALERT]", error?.message || error));
      }
      return json({ ok: true });
    }

    // Owner-only command to publish the official OXIDE HUB explainer post to the channel.
    const publishMatch = messageText.match(/^\/publish_oxide(?:@\w+)?$/);
    if (publishMatch) {
      if (String(message.from.id) === String(env.TELEGRAM_ADMIN_ID) &&
          String(message.chat.type) === "private" &&
          String(message.chat.id) === String(env.TELEGRAM_ADMIN_ID)) {
        const postText = [
          "🌌 Как работает платформа OXIDE HUB?",
          "",
          "Платформа OXIDE HUB позволяет пользователям зарабатывать баллы, выполняя задания и участвуя в различных активностях.",
          "",
          "⭐ На платформе вас ждут:",
          "",
          "- Задания и активности.",
          "- Реферальная программа.",
          "- Кошелёк баллов.",
          "- Дополнительные награды за просмотр рекламы.",
          "",
          "💜 Наша цель — сделать платформу понятной и прозрачной, с чёткими условиями получения наград и вывода средств.",
          "",
          "📢 Подписывайтесь на наш канал, чтобы не пропустить обновления.",
          "",
          "🔗https://t.me/OxideHubOfficial",
          "",
          "OXIDE HUB TEAM 🚀"
        ].join("\n");
        await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
          chat_id: "@OxideHubOfficial",
          text: postText,
          reply_markup: {
            inline_keyboard: [[{
              text: "🚀 Открыть OXIDE HUB",
              url: "https://t.me/OxideHub_bot"
            }]]
          },
          disable_web_page_preview: true
        });
        await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
          chat_id: message.chat.id,
          text: "✅ Публикация отправлена в канал @OxideHubOfficial вместе с кнопкой открытия бота."
        });
      }
      return json({ ok: true });
    }

    const startMatch = messageText.match(/^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{1,64}))?$/);
    if (!startMatch) return json({ ok: true });

    // Telegram deep-link referrals are stored until the invited user opens the Mini App.
    const startPayload = String(startMatch[1] || "");
    const referralMatch = startPayload.match(/^ref_(\d{5,20})$/);
    if (referralMatch && env.DB) {
      const referrerTelegramId = referralMatch[1];
      const invitedTelegramId = String(message.from.id);
      if (referrerTelegramId !== invitedTelegramId) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS oxide_pending_referrals (
            referred_telegram_id TEXT PRIMARY KEY,
            referrer_telegram_id TEXT NOT NULL,
            created_at INTEGER NOT NULL
          )
        `).run();
        const referrer = await env.DB.prepare(
          "SELECT user_uuid FROM telegram_identities WHERE telegram_user_id = ? LIMIT 1"
        ).bind(referrerTelegramId).first();
        const invitedAlreadyRegistered = await env.DB.prepare(
          "SELECT user_uuid FROM telegram_identities WHERE telegram_user_id = ? LIMIT 1"
        ).bind(invitedTelegramId).first();
        if (referrer && !invitedAlreadyRegistered) {
          await env.DB.prepare(`
            INSERT OR IGNORE INTO oxide_pending_referrals
              (referred_telegram_id, referrer_telegram_id, created_at)
            VALUES (?, ?, ?)
          `).bind(invitedTelegramId, referrerTelegramId, Math.floor(Date.now() / 1000)).run();
        }
      }
    }

    // Register every private-chat /start user immediately, even if they never open the Mini App.
    // This makes all bot joiners eligible for future broadcasts.
    if (env.DB && String(message.chat.type) === "private" && String(message.chat.id) === String(message.from.id)) {
      const telegramId = String(message.from.id);
      const userUuid = await stableUserUuid(telegramId);
      const now = Math.floor(Date.now() / 1000);
      const publicId = "OX-" + userUuid.replace(/-/g, "").slice(0, 8).toUpperCase();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS telegram_identities (
        telegram_user_id TEXT PRIMARY KEY,
        user_uuid TEXT NOT NULL UNIQUE REFERENCES users(user_uuid),
        created_at INTEGER NOT NULL
      )`).run();
      const previousIdentity = await env.DB.prepare(
        "SELECT user_uuid FROM telegram_identities WHERE telegram_user_id=? LIMIT 1"
      ).bind(telegramId).first();
      await env.DB.prepare(`INSERT OR IGNORE INTO users
        (user_uuid, public_id, points, status, created_at, updated_at)
        VALUES (?, ?, 0, 'active', ?, ?)`).bind(userUuid, publicId, now, now).run();
      await env.DB.prepare(`INSERT OR IGNORE INTO telegram_identities
        (telegram_user_id, user_uuid, created_at) VALUES (?, ?, ?)`)
        .bind(telegramId, userUuid, now).run();
      if (!previousIdentity) {
        const ownerId = env.OXIDE_OWNER_TELEGRAM_ID || env.TELEGRAM_ADMIN_ID;
        if (ownerId && String(ownerId) !== telegramId) {
          const fullName = [message.from.first_name, message.from.last_name].filter(Boolean).join(" ") || "غير متوفر";
          const username = message.from.username ? "@"+message.from.username : "غير متوفر";
          await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
            chat_id: String(ownerId),
            text: "🆕 مستخدم جديد انضم إلى OXIDE HUB\n\n👤 الاسم: "+fullName+
              "\n🔗 Username: "+username+"\n🆔 Telegram ID: "+telegramId+
              "\n🪪 OX ID: "+publicId+"\n📅 التاريخ: "+new Date(now*1000).toISOString()
          }).catch(error => console.error("[OXIDE_NEW_USER_NOTICE]", error?.message || error));
        }
      }
      // A fresh /start proves the private bot chat is reachable again.
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS oxide_telegram_delivery_status (
        telegram_user_id TEXT PRIMARY KEY, user_uuid TEXT, state TEXT NOT NULL,
        checked_at INTEGER NOT NULL, error_text TEXT
      )`).run();
      await env.DB.prepare(`INSERT INTO oxide_telegram_delivery_status
        (telegram_user_id,user_uuid,state,checked_at,error_text) VALUES(?,?,'reachable',?,NULL)
        ON CONFLICT(telegram_user_id) DO UPDATE SET user_uuid=excluded.user_uuid,
        state='reachable',checked_at=excluded.checked_at,error_text=NULL`)
        .bind(telegramId, userUuid, now).run();
    }

    // Do not register /admin in the public command menu. The owner can still
    // type /admin manually; the handler above enforces TELEGRAM_ADMIN_ID.

    // Send the OXIDE HUB welcome message without inline keyboard buttons.
    await telegramCall(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: message.chat.id,
      text: words.welcome,
      reply_markup: {
        inline_keyboard: [[{
          text: words.open,
          web_app: { url: env.TELEGRAM_WEBAPP_URL }
        }]]
      }
    });
    return json({ ok: true });
  } catch {
    return json({ ok: false, error: "BOT_WEBHOOK_FAILED" }, 500);
  }
}
