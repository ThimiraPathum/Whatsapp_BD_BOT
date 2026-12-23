'use strict';

// Birthday dates are plain YYYY-MM-DD text. "Today" is always the date in the
// bot's own time zone, because the server's clock runs on UTC.

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function localDate(now = new Date(), timezone = 'Asia/Colombo') {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** True only for a day that exists: 2027-02-31 and 20/10/2027 are both refused. */
function isRealDate(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const addDays = (value, days) => new Date(Date.parse(value) + days * DAY_MS).toISOString().slice(0, 10);

/** The MM-DD of a birthday in any year, or null. 29 February counts as a real birthday. */
function monthDay(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return null;
  return isRealDate(`2024-${value.slice(5)}`) ? value.slice(5) : null;
}

// In years without a 29 February, that birthday is kept on the 28th.
function inYear(year, day) {
  const value = `${year}-${day}`;
  return isRealDate(value) ? value : `${year}-02-28`;
}

/** The next time this birthday comes round. A birthday today is today, not next year. */
function upcomingDate(value, today) {
  const year = Number(today.slice(0, 4));
  const thisYear = inYear(year, monthDay(value));
  return thisYear >= today ? thisYear : inYear(year + 1, monthDay(value));
}

/**
 * The occurrence closest to today, for flyers that show only a day and month.
 * A January flyer uploaded in December means next month, while one dated last
 * week is late and stays in the past.
 */
function nearestDate(value, today) {
  const year = Number(today.slice(0, 4));
  return [year - 1, year, year + 1].map(y => inYear(y, monthDay(value)))
    .reduce((best, date) => Math.abs(daysBetween(today, date)) < Math.abs(daysBetween(today, best)) ? date : best);
}

/**
 * Google Sheets sends a date cell as an instant: midnight on 4 September in
 * Sri Lanka arrives as 2003-09-03T18:00:00.000Z. Read it back in local time.
 */
function dateFromSheet(value, timezone) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/T.*(Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const instant = new Date(text);
    return Number.isNaN(instant.getTime()) ? null : localDate(instant, timezone);
  }
  const date = text.split('T')[0];
  return isRealDate(date) ? date : null;
}

module.exports = { localDate, isRealDate, daysBetween, addDays, monthDay, inYear, upcomingDate, nearestDate, dateFromSheet };
