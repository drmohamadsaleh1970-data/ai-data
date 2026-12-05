import { parsePhoneNumberFromString, isSupportedCountry } from 'libphonenumber-js';
import { iso } from './util.js';

const asciiDigits = (v) => String(v).replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) - (c <= '٩' ? 1632 : 1776)));

export function phoneValues(value, defaultCountry = null) {
  if (value == null) return [];
  if (Array.isArray(value)) return [...new Set(value.flatMap((v) => phoneValues(v, defaultCountry)))];
  const text = asciiDigits(typeof value === 'object' ? value.text ?? '' : value);
  const country = defaultCountry && isSupportedCountry(String(defaultCountry).toUpperCase()) ? String(defaultCountry).toUpperCase() : undefined;
  return [...new Set(text.split(/[,;|\n\r/]+|\s+(?=\+)/).map((v) => {
    let raw = v.trim().replace(/[^\d+]/g, '');
    if (raw.startsWith('00')) raw = '+' + raw.slice(2);
    if (!raw.startsWith('+') && !country) {
      // No default country guessing: accept only a possible complete international
      // number, already including its calling code. Short local numbers need review.
      if (raw.startsWith('0') || raw.length < 10) return null;
      raw = '+' + raw;
    }
    let phone = parsePhoneNumberFromString(raw, country);
    // Source exports often omit '+' from an already-complete foreign number.
    // Only try international parsing after local parsing fails; never prefix a
    // guessed country to an incomplete local number.
    if (!phone?.isValid() && country && !raw.startsWith('+') && !raw.startsWith('0') && raw.length >= 10) {
      const international = parsePhoneNumberFromString('+' + raw);
      if (international?.isPossible()) phone = international;
    }
    return phone?.isPossible() && !/0{6,}/.test(phone.nationalNumber) ? phone.number : null;
  }).filter(Boolean))];
}

export function emailValues(value) {
  if (value == null) return [];
  if (Array.isArray(value)) return [...new Set(value.flatMap(emailValues))];
  return [...new Set(String(value).split(/[,;|\n\r]+/).map((v) => v.trim().toLowerCase())
    .filter((v) => v.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)))];
}

export function saveContactPoints(conn, investorId, record) {
  const insert = conn.prepare(`INSERT INTO investor_contact_point (investor_id, kind, value, created_at)
    VALUES (?,?,?,?) ON CONFLICT (investor_id, kind, value) DO NOTHING`);
  const stamp = iso();
  for (const phone of phoneValues([record.phone, ...(record.phones || [])])) insert.run(investorId, 'PHONE', phone, stamp);
  for (const email of emailValues([record.email, ...(record.emails || [])])) insert.run(investorId, 'EMAIL', email, stamp);
}

// Include the legacy primary fields without a bulk rewrite of historical records.
export function contactPointsFor(conn, investors) {
  const out = new Map(investors.map((r) => [r.id, { phones: phoneValues(r.phone), emails: emailValues(r.email) }]));
  if (!investors.length) return out;
  const rows = conn.prepare(`SELECT investor_id, kind, value FROM investor_contact_point
    WHERE investor_id IN (${investors.map(() => '?').join(',')}) ORDER BY investor_id, kind, value`).all(...investors.map((r) => r.id));
  for (const row of rows) {
    const target = out.get(row.investor_id);
    const name = row.kind === 'PHONE' ? 'phones' : 'emails';
    const values = row.kind === 'PHONE' ? phoneValues(row.value) : emailValues(row.value);
    for (const value of values) if (!target[name].includes(value)) target[name].push(value);
  }
  return out;
}
