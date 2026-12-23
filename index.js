'use strict';

const { sendRepMessage } = require('./src/rep-messages');
const { card, formatDate, postDetails } = require('./src/message-layout');

/**
 * index.js — WhatsApp Birthday Bot (Baileys)
 * University of Colombo, Faculty of Technology — 22/23 Batch
 */

require('dotenv').config();
require('./src/safe-logging').protectSessionLogs();

const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestWaWebVersion,
  downloadMediaMessage,
  getAggregateVotesInPollMessage,
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const qrcode = require('qrcode-terminal');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pino = require('pino');

const db = require('./src/database');
const { createManager } = require('./src/reliability');
const { createConnectionManager } = require('./src/connection-manager');
const { createVersionResolver } = require('./src/whatsapp-version');
const { handleCommand } = require('./src/commands');
const { extractBirthdayDetails } = require('./src/vision');
const { localDate, isRealDate, daysBetween, monthDay, nearestDate } = require('./src/dates');
const { unwrap, pictureOf, isOtherPicture, textOf, plainEmoji, isGroupAdmin } = require('./src/incoming');
const { createTelegram } = require('./src/telegram');
const { createAlerter } = require('./src/alerts');
const { createFormHandler } = require('./src/form-api');

// ─── Uptime Monitor & Health Check Server ───────────────────────────────────
const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '100kb' })); // A form is a name, a date and a link.

app.get('/ping', (req, res) => {
  res.send('pong');
});

const FORM_SECRET = process.env.FORM_SECRET?.trim();
if (!FORM_SECRET) console.warn('[Web] FORM_SECRET is not set, so new forms are refused');
app.post('/api/submit-form', createFormHandler({ db, secret: FORM_SECRET, timezone: process.env.TIMEZONE || 'Asia/Colombo',
  onNewForm: async ({ name, birthday, photoUrl }) => {
    if (!connection.getSocket()) return;
    const alertMsg = card('📥 අලුත් උපන්දින Form එකක් ලැබුණා', postDetails(name, birthday), '*මේ මාසයේ උපන්දිනයකි*\nහැකි ඉක්මනින් ෆ්ලයර් එක නිර්මාණය කර upload කරන්න.', `📷 *ඡායාරූපය*\n${photoUrl}`);
    await sendRepMessage(connection.getSocket(), REP_GROUP_ID, { text: alertMsg });
  } }));

app.listen(PORT, () => {
  console.log(`[Monitor] Uptime server running on port ${PORT}`);
});

// ─── Global Error Handlers (Crash Alerts) ───────────────────────────────────
let globalSock = null; // Used to send crash messages
const telegram = createTelegram({ token: process.env.TELEGRAM_BOT_TOKEN?.trim(), chatId: process.env.TELEGRAM_CHAT_ID?.trim() });

let crashing = false;
async function crash(kind, reason) {
  if (crashing) return;
  crashing = true;
  console.error(`[Fatal Error] ${kind}; process will exit:`, reason);
  const message = reason instanceof Error ? reason.message : String(reason);
  const alerts = [telegram.send(`🚨 Birthday Bot දෝෂයක් නිසා නතර වෙමින් පවතී\n\n${message}\n\nPM2 මඟින් නැවත ආරම්භ විය යුතුය. Server logs පරීක්ෂා කරන්න.`)];
  if (globalSock) {
    alerts.push(sendRepMessage(globalSock, REP_GROUP_ID, {
      text: card('🚨 Bot ක්‍රියාකාරීත්වයේ දෝෂයක්', 'බරපතළ දෝෂයක් නිසා Bot නතර වෙමින් පවතී.', `*දෝෂය*\n${message}`, 'පරිපාලකයා දැනුවත් කරන්න. Server logs පරීක්ෂා කළ යුතුය. ස්වයංක්‍රීය restart සකසා ඇත්නම් PM2 මඟින් නැවත ආරම්භ වේ.')
    }));
  }
  // A dying process must not wait forever for a dead connection.
  await Promise.race([Promise.allSettled(alerts), new Promise(resolve => setTimeout(resolve, 10000))]);
  process.exit(1);
}
process.on('uncaughtException', err => crash('Uncaught exception', err));
process.on('unhandledRejection', reason => crash('Unhandled rejection', reason));

// ─── Config validation ────────────────────────────────────────────────────────

const REQUIRED_ENV = ['GROQ_API_KEY', 'REP_GROUP_ID', 'MAIN_GROUP_ID'];
const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
if (missing.length) {
  console.error('❌ Missing required environment variables:', missing.join(', '));
  process.exit(1);
}

const REP_GROUP_ID = process.env.REP_GROUP_ID.trim();
const MAIN_GROUP_ID = process.env.MAIN_GROUP_ID.trim();
const TIMEZONE = process.env.TIMEZONE || 'Asia/Colombo';

// ─── Caption Builder Helper ───────────────────────────────────────────────────

function buildCaption(name, birthday) {
  const parts = name.trim().split(/\s+/);
  let firstName = parts[0];

  for (const part of parts) {
    if (part.length > 2 && !part.includes('.')) {
      firstName = part;
      break;
    }
  }

  const template =
    process.env.BIRTHDAY_CAPTION ||
    'Happy Birthday, {name}! 🎊\n' +
    'May your day be as bright and inspiring as your journey at the university. ' +
    'Wishing you success in your studies, joy in every moment, and strength to achieve all your dreams. ' +
    'We’re proud to celebrate this special day with you at the university.';

  return template.replace(/\{name\}/gi, firstName).replace(/\{date\}/gi, birthday);
}

// ─── Baileys connection ───────────────────────────────────────────────────────

let sock;
const whatsappVersion = createVersionResolver({ fetchVersion: fetchLatestWaWebVersion });

const connection = createConnectionManager({
  loggedOutCode: DisconnectReason.loggedOut,
  createSocket: async () => {
    const version = await whatsappVersion.get();
    const { state, saveCreds } = await useMultiFileAuthState('.baileys_auth');
    return { socket: makeWASocket({ version, auth: state, printQRInTerminal: false, logger: pino({ level: 'silent' }) }), saveCreds };
  },
  onUpdate: ({ qr, lastDisconnect }) => {
    if (lastDisconnect?.error?.output?.statusCode === 405) whatsappVersion.invalidate();
    if (qr) qrcode.generate(qr, { small: true });
  },
  onReady: async (activeSocket) => { sock = activeSocket; globalSock = activeSocket; await schedulerManager.check(); },
  onMessage: async (activeSocket, { messages, type }) => {
    sock = activeSocket;
    if (type !== 'notify') return;

    for (const msg of messages) {
      // Handle emoji reactions for urgent dispatches
      if (msg.message?.reactionMessage) {
        if (msg.key.remoteJid !== REP_GROUP_ID || msg.key.fromMe) continue;
        try {
          await handleReaction(msg.message.reactionMessage);
        } catch (err) {
          console.error('[Bot] Unhandled error in reaction handler:', err);
        }
        continue; // Skip further processing for reactions
      }

      try {
        await handleIncomingMessage(msg);
      } catch (err) {
        console.error('[Bot] Unhandled error in message handler:', err);
      }
    }
  },
});
const schedulerManager = createManager({ db, getSocket: connection.getSocket,
  mainGroupId: MAIN_GROUP_ID, repGroupId: REP_GROUP_ID, timezone: TIMEZONE,
  adminAlertJid: process.env.ADMIN_ALERT_JID?.trim(),
  updateNoticeAt: process.env.UPDATE_NOTICE_AT?.trim(),
  previewWindowMinutes: Number(process.env.PREVIEW_RECOVERY_MINUTES || 180) });
global.__dispatchNow = schedulerManager.dispatchTodaysPosts;
const alerter = telegram.configured ? createAlerter({ db, send: telegram.send, connectionHealth: connection.health }) : null;
if (!alerter) console.warn('[Alerts] Telegram is not set up, so nobody is told when WhatsApp disconnects');
async function startBot() { schedulerManager.start(); alerter?.start(); await connection.start(); }
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  schedulerManager.stop(); alerter?.stop(); connection.stop();
  await Promise.race([schedulerManager.drain(), new Promise(resolve => setTimeout(resolve, 5000))]);
  process.exit(0);
});
// Health details require a secret bearer token; never expose session information.
app.get('/health', (req, res) => {
  const token = process.env.HEALTH_TOKEN;
  if (!token || req.headers.authorization !== 'Bearer ' + token) return res.sendStatus(401);
  res.json({ ...schedulerManager.health(), connection: connection.health?.() });
});

// ─── Reactions to a same-day post ─────────────────────────────────────────────

async function handleReaction(reaction) {
  const prompt = db.getApprovalPrompt(reaction.key.id);
  const post = prompt && db.getPostById(prompt.postId);
  if (!post || post.status !== 'pending') return;
  const emoji = plainEmoji(reaction.text);

  if (emoji === '👍') {
    console.log(`[Bot] Reaction approved for ID: ${post.id}`);
    await dispatchApprovedPost(sock, post.id, REP_GROUP_ID, prompt.messageKey);
  } else if (emoji === '❌') {
    console.log(`[Bot] Reaction canceled for ID: ${post.id}`);
    if (!db.cancelPost(post.id)) return;
    if (post.image_path && fs.existsSync(post.image_path)) {
      try { fs.unlinkSync(post.image_path); } catch (e) {}
    }
    const deletedMsg = card('🗑️ පෝස්ටුව අවලංගු කළා', postDetails(post.name, post.birthday, post.id), 'යැවීමේ ලැයිස්තුවෙන් ඉවත් කළා. මෙම පෝස්ටුව යැවෙන්නේ නැත.');
    await sendRepMessage(sock, REP_GROUP_ID, { text: deletedMsg, edit: prompt.messageKey });
  }
}

// ─── Dispatch helper for Polls ────────────────────────────────────────────────

async function dispatchApprovedPost(sock, postId, repChatId, editKey = null) {
  const post = db.getPostById(postId);
  if (!post || post.status !== 'pending') return;

  try {
    if (!await schedulerManager.sendPost(postId)) throw new Error('Delivery needs review or is paused');

    const dispatchMsg = card('✅ උපන්දින පෝස්ටුව යැවුවා', postDetails(post.name, post.birthday, postId), 'Main Group එකට සාර්ථකව යැවුවා.');
    if (editKey) {
      await sendRepMessage(sock, repChatId, { text: dispatchMsg, edit: editKey });
    } else {
      await sendRepMessage(sock, repChatId, { text: dispatchMsg });
    }
  } catch (err) {
    // Two reps can approve at the same moment; the other one may have just sent it.
    // An uncertain result gets its own warning. Only a post still waiting can be approved again.
    if (db.getPostById(postId)?.status !== 'pending' || schedulerManager.isUncertain(postId)) return;
    console.error('[Bot] Poll dispatch failed:', err);
    const failureMsg = card('⚠️ පෝස්ටුව තවම යවා නැත', postDetails(post.name, post.birthday, postId), db.isBotPaused() ? 'Bot එක තාවකාලිකව නවතා ඇත. පළමුව `/resume` භාවිත කරන්න.' : 'WhatsApp සම්බන්ධතාවය නොතිබුණි.', 'නැවත උත්සාහ කිරීමට 👍 ඉවත් කර නැවත react කරන්න, නැතහොත් පෝස්ටුව manually යවන්න.');
    if (editKey) {
      await sendRepMessage(sock, repChatId, { text: failureMsg, edit: editKey });
    } else {
      await sendRepMessage(sock, repChatId, { text: failureMsg });
    }
  }
}

// ─── Dates on flyers ──────────────────────────────────────────────────────────

// Flyers often show no year, and the AI then fills in the current one. Keep a
// date that is coming up; otherwise take the occurrence closest to today.
function flyerDate(value, today) {
  if (isRealDate(value) && value >= today && daysBetween(today, value) <= 366) return value;
  return monthDay(value) ? nearestDate(value, today) : value;
}

/** Why a post with this date would never be sent, or null when the date is fine. */
function dateProblem(birthday, today) {
  const retry = '*ඊළඟ පියවර*\nනිවැරදි දිනය සමඟ ෆ්ලයර් එක නැවත upload කරන්න:\n`/add Kasun Perera | 2027-01-20`';
  if (!isRealDate(birthday)) {
    return card('⚠️ දිනය වැරදියි', `\`${birthday}\` යනු වලංගු දිනයක් නොවේ. පෝස්ටුව ඇතුළත් කර නැත.`, 'දිනය YYYY-MM-DD ආකාරයට සඳහන් කරන්න.', retry);
  }
  if (birthday < today) {
    return card('⚠️ මෙම දිනය දැනටමත් පසු වී ඇත', `📅 ${formatDate(birthday)}`, 'පෝස්ටුව ඇතුළත් කර නැත.', retry);
  }
  if (daysBetween(today, birthday) > 366) {
    return card('⚠️ වර්ෂය පරීක්ෂා කරන්න', `📅 ${formatDate(birthday)}`, 'මෙම දිනයට වසරකට වඩා තිබේ. පෝස්ටුව ඇතුළත් කර නැත.', retry);
  }
  return null;
}

// ─── Message handler ──────────────────────────────────────────────────────────

async function handleIncomingMessage(msg) {
  if (!msg.message || msg.key.fromMe) return;

  const chatId = msg.key.remoteJid;
  const content = unwrap(msg.message);
  const body = textOf(content);

  if (body === '/id') {
    await sendRepMessage(sock, chatId, { text: card('📌 මෙම chat එකේ ID', chatId) }, { quoted: msg });
    return;
  }

  if (chatId !== REP_GROUP_ID) return;

  // Mark message as read (Blue Ticks), only here: other chats belong to the account's owner
  try {
    await sock.readMessages([msg.key]);
  } catch (err) {}

  const picture = pictureOf(content);
  const hasImage = !!picture;
  const isManualAdd = /^\/add(\s|$)/i.test(body);

  // 1. අනිත් Commands (/list, /cancel ආදිය - මේවාට ෆොටෝ අවශ්ය නැත)
  if (body.startsWith('/') && !isManualAdd) {
    await handleCommand(sock, chatId, body, global.__dispatchNow, {
      delivery: schedulerManager,
      isAdmin: async () => {
        try { return isGroupAdmin(await sock.groupMetadata(REP_GROUP_ID), msg.key); } catch { return false; }
      },
    });
    return;
  }

  if (isOtherPicture(content)) {
    await sendRepMessage(sock, chatId, { text: card('⚠️ මෙම file වර්ගය භාවිත කළ නොහැක', 'පෝස්ටුව ඇතුළත් කර නැත.', '*ඊළඟ පියවර*\nෆ්ලයර් එක ඡායාරූපයක් (Photo) ලෙස හෝ JPG / PNG file එකක් ලෙස නැවත upload කරන්න.') }, { quoted: msg });
    return;
  }

  // 2. ෆොටෝ එකක් නැතුව නිකම්ම /add ගැහුවොත් බ්ලොක් කිරීම
  if (isManualAdd && !hasImage) {
    const flyerMissingMsg = card('📸 ෆ්ලයර් එක අවශ්‍යයි', 'ෆ්ලයර් ඡායාරූපය සමඟ නම සහ උපන්දිනය caption එකේ යොදන්න.', '*Caption උදාහරණය*\n`/add Kasun Perera | 2026-10-20`', 'උදාහරණය වෙනුවට නිවැරදි නම සහ දිනය යොදන්න. ඡායාරූපයක් නොමැතිව පෝස්ටුවක් ඇතුළත් කළ නොහැක.');
    await sendRepMessage(sock, chatId, { text: flyerMissingMsg }, { quoted: msg });
    return;
  }

  // 3. ෆොටෝ එකක් නැත්නම් මෙතනින් නතර වෙනවා
  if (!hasImage) return;

  // 4. Bot Pause කරලා තියෙනවද කියලා බලනවා
  if (db.isBotPaused()) {
    await sendRepMessage(sock, chatId, { text: card('⏸️ Bot තාවකාලිකව නවතා ඇත', 'මෙම ෆ්ලයර් එක පෝස්ටුවක් ලෙස ඇතුළත් කර නැත.', '*ඊළඟ පියවර*\n`/resume` භාවිත කර ෆ්ලයර් එක නැවත upload කරන්න.') }, { quoted: msg });
    return;
  }

  // ==========================================
  // මෙතැන් සිට පහළට යන්නේ ෆොටෝ (Flyers) පමණි!
  // ==========================================

  let name, birthday;

  // Manual Override (ෆොටෝ එකේ කැප්ෂන් එකට /add ගහලා නම්)
  if (isManualAdd) {
    const parts = body.slice('/add'.length).split('|').map((p) => p.trim());
    if (parts.length < 2 || !parts[0]) {
      const invalidFormatMsg = card('⚠️ Caption ආකාරය වැරදියි', 'නම සහ දිනය අතර `|` යොදා ෆ්ලයර් එක නැවත upload කරන්න.', '*Caption උදාහරණය*\n`/add Kasun Perera | 2026-10-20`', 'උදාහරණය වෙනුවට නිවැරදි නම සහ දිනය යොදන්න. දිනය YYYY-MM-DD ආකාරයට සඳහන් කරන්න.');
      await sendRepMessage(sock, chatId, { text: invalidFormatMsg }, { quoted: msg });
      return;
    }
    name = parts[0];
    birthday = parts[1];
    const problem = dateProblem(birthday, localDate(new Date(), TIMEZONE));
    if (problem) {
      await sendRepMessage(sock, chatId, { text: problem }, { quoted: msg });
      return;
    }
  }

  console.log('[Bot] 📸 Image received in Rep Group. Downloading...');
  
  // Loading Message
  let loadingMsg;
  if (!isManualAdd) {
    loadingMsg = await sendRepMessage(sock, chatId, { text: card('🔍 ෆ්ලයර් එක පරීක්ෂා කෙරේ', 'ෆ්ලයර් එකේ සඳහන් නම සහ උපන්දිනය කියවමින් පවතී…') }, { quoted: msg });
  } else {
    loadingMsg = await sendRepMessage(sock, chatId, { text: card('⚙️ පෝස්ටුව ඇතුළත් කරමින් පවතී', 'ෆ්ලයර් එක සහ caption එකේ සඳහන් තොරතුරු සුරකිමින් පවතී…') }, { quoted: msg });
  }

  // Helper to Edit Loading Message (Prevents "Message Deleted" tombstones)
  const editLoading = async (newText) => {
    if (loadingMsg) {
      try { 
        await sendRepMessage(sock, chatId, { text: newText, edit: loadingMsg.key });
      } catch(e) {
        // Fallback if edit fails
        await sendRepMessage(sock, chatId, { text: newText }, { quoted: msg });
      }
    } else {
      await sendRepMessage(sock, chatId, { text: newText }, { quoted: msg });
    }
  };

  // ෆොටෝ එක Download කිරීම
  let imagePath;
  try {
    const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
    const uploadDir = path.join(__dirname, 'downloads');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

    imagePath = path.join(uploadDir, `birthday_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.${/png/i.test(picture.mimetype || '') ? 'png' : 'jpg'}`);
    fs.writeFileSync(imagePath, buffer);
    console.log(`[Bot] ✅ Image downloaded to: ${imagePath}`);
  } catch (err) {
    console.error('[Bot] Download failed:', err.message);
    await editLoading(card('⚠️ ඡායාරූපය ලබාගත නොහැක', 'උපන්දින පෝස්ටුව ඇතුළත් කර නැත.', '*ඊළඟ පියවර*\nෆ්ලයර් ඡායාරූපය නැවත upload කරන්න.'));
    return;
  }

  // AI එකෙන් දත්ත ගැනීම (/add නැතිව නිකම්ම ෆොටෝ එකක් දැම්මොත්)
  if (!isManualAdd) {
    try { await sock.sendPresenceUpdate('composing', chatId); } catch (e) {}
    const details = await extractBirthdayDetails(imagePath);
    try { await sock.sendPresenceUpdate('paused', chatId); } catch (e) {}
    if (!details || (details.status && details.status !== 'OK' && details.status !== 'IGNORE')) {
      if (fs.existsSync(imagePath)) fs.unlinkSync(imagePath);
      const aiFailedMsg = card('⚠️ ෆ්ලයර් එක කියවාගත නොහැක', 'මෙහි නම හෝ උපන්දිනය නිවැරදිව හඳුනාගැනීමට නොහැකි විය. පෝස්ටුව ඇතුළත් කර නැත.', '*ඊළඟ පියවර*\nපහත ආකාරයට caption එකක් සමඟ ෆ්ලයර් එක නැවත upload කරන්න:', '`/add Kasun Perera | 2026-10-20`\nඋදාහරණය වෙනුවට නිවැරදි නම සහ දිනය (YYYY-MM-DD) යොදන්න.');
      await editLoading(aiFailedMsg);
      return;
    }
    
    if (details.status === 'IGNORE') {
      if (fs.existsSync(imagePath)) fs.unlinkSync(imagePath);
      await editLoading(card('📷 මෙය සාමාන්‍ය ඡායාරූපයකි', 'මෙය නිම කළ උපන්දින ෆ්ලයර් එකක් නොවන බැවින් පෝස්ටුවක් ලෙස ඇතුළත් කර නැත.', '*ඊළඟ පියවර*\nඋපන්දින ෆ්ලයර් එක නිර්මාණය කර අවසන් වූ පසු නැවත upload කරන්න.'));
      return;
    }

    name = details.name;
    birthday = details.birthday;
  }

  const today = localDate(new Date(), TIMEZONE);
  if (!isManualAdd) {
    birthday = flyerDate(birthday, today);
    const problem = dateProblem(birthday, today);
    if (problem) {
      if (fs.existsSync(imagePath)) fs.unlinkSync(imagePath);
      await editLoading(problem);
      return;
    }
  }

  // Duplicate Check
  if (db.postExists({ name, birthday })) {
    if (fs.existsSync(imagePath)) fs.unlinkSync(imagePath);
    const duplicateMsg = card('👀 මෙම උපන්දිනය දැනටමත් ඇතුළත් කර ඇත', postDetails(name, birthday), 'මෙම නම සහ දිනයට ගැළපෙන පෝස්ටුවක් දැනටමත් ඇත. නැවත ඇතුළත් කර නැත.', 'යැවීමට ඉතිරි පෝස්ටු බැලීමට: `/list`');
    await editLoading(duplicateMsg);
    return;
  }

  // ඩේටාබේස් එකට ඇතුළත් කිරීම
  const id = db.insertPost({
    name,
    birthday,
    imagePath,
    msgId: msg.key.id,
    chatId,
  });

  // Late Dispatch (අද දවසේ උපන්දිනයක් නම්)
  if (birthday === today) {
    try {
      const urgentMsg = card('🎂 අද උපන්දිනයකි — අනුමැතිය අවශ්‍යයි', `👤 *${name.trim()}*\n📅 ${formatDate(birthday)} (අද)\n📍 Main Group · Post #${id}`, '*මෙය දැන්ම Main Group එකට යවන්නද?*\n👍 — දැන්ම යවන්න\n❌ — පෝස්ටුව අවලංගු කරන්න', 'තෝරාගැනීමට මෙම පණිවිඩයට react කරන්න. ඔබ අනුමත කරන තෙක් මෙය නොයවනු ඇත.');
      
      db.saveApprovalPrompt(loadingMsg.key, id);
      await editLoading(urgentMsg);
    } catch (err) {
      console.error('[Bot] Failed to send reaction message:', err);
      await editLoading(card('⚠️ අනුමැතිය ඉල්ලා සිටිය නොහැකි විය', `උපන්දිනය #${id} පෝස්ටුව ලෙස සුරැකී ඇත.`, 'නැවත upload කිරීමට පෙර `/list` පරීක්ෂා කර පරිපාලකයා දැනුවත් කරන්න.'));
    }
  } else {
    // අනාගත උපන්දිනයක් නම් ෂෙඩියුල් කිරීම
    const futureMsg = card('🎂 උපන්දින පෝස්ටුව සූදානම්',
      `👤 *${name.trim()}*\n📅 ${formatDate(birthday)} · 12:00 AM (${TIMEZONE === 'Asia/Colombo' ? 'SL Time' : TIMEZONE})\n📍 Main Group · Post #${id}`,
      '✅ සාර්ථකව ඇතුළත් කළා. නියමිත දින රාත්‍රී 12:00 ට ස්වයංක්‍රීයව Main Group එකට යැවේ.',
      `ඉවත් කිරීමට: \`/cancel ${id}\``
    );
    await editLoading(futureMsg);
  }
}

// ─── Start ────────────────────────────────────────────────────────────────────

console.log('🚀 Starting WhatsApp Birthday Bot (Baileys)…');
startBot();

module.exports = { getSock: () => sock };
