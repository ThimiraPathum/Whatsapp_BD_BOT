'use strict';

// Sends one test alert, to check TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env.
// It does not touch WhatsApp or the database, so it is safe while the bot runs.

require('dotenv').config({ quiet: true });
const { createTelegram } = require('../src/telegram');

const telegram = createTelegram({ token: process.env.TELEGRAM_BOT_TOKEN?.trim(), chatId: process.env.TELEGRAM_CHAT_ID?.trim() });
if (!telegram.configured) {
  console.error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env first.');
  process.exitCode = 1;
} else {
  telegram.send('✅ Birthday Bot alerts are working.').then(sent => {
    console.log(sent ? 'Sent. Check Telegram.' : 'Not sent. Check the token, the chat ID, and that you have messaged the bot first.');
    if (!sent) process.exitCode = 1;
  });
}
