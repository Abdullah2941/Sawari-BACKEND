// Pure helpers (no dependencies) so they can be tested easily.
const normPlate = p => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const NUMBER_WORDS = /\b(zero|sifar|ek|aik|do|teen|char|chaar|paanch|panch|chhe|chay|saat|aath|nau)\b/gi;
const CONTACT_WORDS = /@|https?:|www\.|wa\.me|whatsapp|whatsap|\.com|\.pk|facebook|instagram|telegram/i;

// True if a chat message tries to share a phone number, email or outside link.
function contactBlocked(text) {
  const t = String(text || '');
  if (t.replace(/\D/g, '').length >= 9) return true;      // 03001234567, +92 300 1234567
  if (CONTACT_WORDS.test(t)) return true;                 // email, link, whatsapp
  const w = t.match(NUMBER_WORDS);                        // "zero teen zero zero ek do teen"
  return !!(w && w.length >= 7);
}

module.exports = { normPlate, contactBlocked };
