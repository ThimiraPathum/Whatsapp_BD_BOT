'use strict';

const { formatDate, SEPARATOR } = require('./message-layout');

// Why a birthday post did not go out at midnight. It is never sent later by
// itself: the reps post it by hand, so a late automatic post would be a second one.
// "why" completes the sentence in the warning; "short" is for /list and Telegram.
const REASONS = {
  disconnected: { why: 'WhatsApp සම්බන්ධතාවය නොතිබීම හේතුවෙන්', short: 'WhatsApp සම්බන්ධතාවය නොතිබුණි' },
  bot_off: { why: 'Bot එක ක්‍රියාත්මක නොවී තිබීම හේතුවෙන්', short: 'Bot එක ක්‍රියාත්මක නොවීය' },
  paused: { why: 'Bot එක `/pause` මඟින් නවතා තිබීම හේතුවෙන්', short: 'Bot එක නවතා තිබුණි (/pause)' },
  no_image: { why: 'ෆ්ලයර් ඡායාරූපය server එකේ නොතිබීම හේතුවෙන්', short: 'ෆ්ලයර් ඡායාරූපය server එකේ නැත' },
  uncertain: { short: 'යැවුණාදැයි තහවුරු නැත. Main Group එක බලන්න' },
  not_approved: { short: '👍 අනුමැතිය ලැබුණේ නැත' },
};

const shortReason = reason => REASONS[reason]?.short || REASONS.disconnected.short;

/** The one warning the Rep Group gets for a missed post. */
function missedWarning(post, reason, { timezone = 'Asia/Colombo', sameDay = false } = {}) {
  const uncertain = reason === 'uncertain';
  const title = uncertain ? 'උපන්දින පෝස්ටුව යැවුණාදැයි තහවුරු නැත' : 'උපන්දින පෝස්ටුව යැවීමට නොහැකි විය';
  const time = sameDay ? '👍 අනුමැතියෙන් පසු යැවීමට නියමිතව තිබුණි' : `🕛 12:00 AM · ${timezone === 'Asia/Colombo' ? 'SL Time' : timezone}`;
  const details = `👤 *${post.name.trim()}*\n📅 ${formatDate(post.birthday, 'long')}\n${time}`;
  const body = uncertain
    ? ['යවන අතරතුර WhatsApp සම්බන්ධතාවයේ දෝෂයක් ඇති වූ බැවින් මෙම උපන්දින පෝස්ටුව යැවුණාද යන්න තහවුරු කළ නොහැක. එය දැනටමත් Main Group එකේ තිබිය හැක.',
      'කරුණාකර Main Group එක පරීක්ෂා කරන්න. පෝස්ටුව එහි නැත්නම් පමණක් manually යවන්න.']
    : [`${REASONS[reason].why} මෙම උපන්දින පෝස්ටුව නියමිත වේලාවට යැවීමට නොහැකි විය.`,
      'කරුණාකර Main Group එක පරීක්ෂා කර අවශ්‍ය නම් පෝස්ටුව manually යවන්න.'];
  return [`⚠️ *${title}*\n${SEPARATOR}`, details, ...body].join('\n\n');
}

module.exports = { missedWarning, shortReason };
