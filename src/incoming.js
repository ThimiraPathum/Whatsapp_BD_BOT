'use strict';

// WhatsApp wraps a message when the group uses disappearing messages, or when a
// document has a caption. associatedChildMessage is left alone on purpose: it is
// the HD copy of a photo that has already arrived, and would be handled twice.
const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'documentWithCaptionMessage'];

function unwrap(message) {
  let content = message;
  for (let depth = 0; content && depth < 5; depth++) {
    const wrapper = WRAPPERS.find(name => content[name]?.message);
    if (!wrapper) break;
    content = content[wrapper].message;
  }
  return content;
}

/** The picture in a message, whether it was sent as a photo or as a file. */
function pictureOf(content) {
  if (content?.imageMessage) return content.imageMessage;
  return /^image\/(jpe?g|png)$/i.test(content?.documentMessage?.mimetype || '') ? content.documentMessage : null;
}

/** A picture file in a format that WhatsApp does not show as a photo, such as HEIC or WebP. */
const isOtherPicture = content => !pictureOf(content) && /^image\//i.test(content?.documentMessage?.mimetype || '');

function textOf(content) {
  return (content?.conversation || content?.extendedTextMessage?.text || content?.imageMessage?.caption || content?.documentMessage?.caption || '').trim();
}

/** The plain emoji, without a skin tone or a variation mark. */
const plainEmoji = emoji => String(emoji || '').replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, '');

const withoutDevice = jid => String(jid).replace(/:\d+@/, '@');

/** WhatsApp may name the sender by phone number or by a private ID, so compare every form of both. */
function isGroupAdmin(metadata, key) {
  const sender = [key.participant, key.participantAlt].filter(Boolean).map(withoutDevice);
  return (metadata?.participants || []).some(person => person.admin &&
    [person.id, person.lid, person.phoneNumber].filter(Boolean).map(withoutDevice).some(id => sender.includes(id)));
}

module.exports = { unwrap, pictureOf, isOtherPicture, textOf, plainEmoji, isGroupAdmin };
