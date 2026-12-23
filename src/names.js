'use strict';

const normalizeName = name => String(name).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

/** The same name typed twice: capitals, spaces and dots do not matter. */
const sameName = (a, b) => normalizeName(a) !== '' && normalizeName(a) === normalizeName(b);

/**
 * Whether a flyer belongs to a form with the same birthday. Flyers often leave
 * out initials or a surname, so "W.A. Kasun Perera" matches "Kasun Perera".
 */
function samePerson(formName, flyerName) {
  const form = normalizeName(formName), flyer = normalizeName(flyerName);
  if (!form || !flyer) return false;
  if (form === flyer) return true;
  const words = name => name.split(' ').filter(word => word.length > 2);
  const formWords = words(form), flyerWords = words(flyer);
  const within = (some, all) => some.length > 0 && some.every(word => all.includes(word));
  if (within(flyerWords, formWords) || within(formWords, flyerWords)) return true;
  const first = flyer.split(' ')[0];
  return first.length > 2 && form.startsWith(first);
}

module.exports = { normalizeName, sameName, samePerson };
