const usable = (v) => typeof v === 'string' && v.trim() && !/^(0|null|unknown|n\/?a|none|-)$/i.test(v.trim());
export const isLand = (type) => /\b(land|plot)\b|أرض|ارض|أراض|اراض/i.test(String(type || ''));

// Preserve the complete source identifier, including its prefix, hyphens and suffix.
// An area name such as "JVC" or "JVT" on its own is not a property number.
export function extractMunicipalityNumber(raw, propertyType) {
  if (!isLand(propertyType)) return null;
  const preferred = [], other = [];
  const walk = (object, depth = 0) => {
    if (!object || typeof object !== 'object' || depth > 3) return;
    for (const [key, value] of Object.entries(object)) {
      if (value && typeof value === 'object') { walk(value, depth + 1); continue; }
      if (!usable(value) || value.length > 2000) continue;
      const target = /municipal|property.*(?:no|number)|plot|land.*no|dld.*no|dm.*no/i.test(key) ? preferred : other;
      target.push(value.trim());
    }
  };
  walk(raw);
  for (const text of preferred) {
    if (/^(?:JVT|JVC|RC-)/i.test(text) && /\d/.test(text) && /^[A-Z0-9 ./-]{4,120}$/i.test(text)) return text;
  }
  for (const text of [...preferred, ...other]) {
    const matches = text.match(/\b(?:JVT|JVC)(?: ?[A-Z0-9]+)?(?:[-/.][A-Z0-9]+)*\b|\bRC-[A-Z0-9]+(?:[-/.][A-Z0-9]+)*\b/gi) || [];
    const value = matches.find((m) => /\d/.test(m) && m.length > 3);
    if (value) return value;
  }
  return null;
}
