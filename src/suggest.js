// Turns an owner's rate card into a SUGGESTED quote. Pure maths, no AI, so it is predictable.
// The owner always sees it and decides: nothing here is ever shown to the client.
const norm = s => String(s || '').trim().toLowerCase();
const round = n => Math.round(Number(n) * 100) / 100;

function suggestQuote(rc, { from, to, distance_km, days = 1 } = {}) {
  if (!rc) return null;
  const parts = [];
  let basis = null;
  let amount = 0;

  const fixed = (rc.fixed_routes || []).find(r =>
    (norm(r.from) === norm(from) && norm(r.to) === norm(to)) ||
    (r.two_way && norm(r.from) === norm(to) && norm(r.to) === norm(from)));

  if (fixed) {
    amount = Number(fixed.price);
    basis = 'fixed_route';
    parts.push({ label: `Fixed route ${fixed.from} to ${fixed.to}`, amount: round(amount) });
    if (days > 1 && rc.per_day) {            // extra days are charged at the daily minimum
      const extra = Number(rc.per_day) * (days - 1);
      amount += extra;
      parts.push({ label: `${days - 1} extra day(s) at daily minimum`, amount: round(extra) });
    }
  } else {
    const km = Number(distance_km) > 0 ? Number(distance_km) : 0;
    const byKm = km && rc.per_km ? km * Number(rc.per_km) : 0;
    const byDay = rc.per_day ? Number(rc.per_day) * days : 0;
    if (!byKm && !byDay) return null;        // not enough information to suggest anything
    if (byKm >= byDay) {
      amount = byKm; basis = 'distance';
      parts.push({ label: `${km} km at ${rc.per_km} per km`, amount: round(byKm) });
    } else {
      amount = byDay; basis = 'daily_minimum';
      parts.push({ label: `${days} day(s) at daily minimum ${rc.per_day}`, amount: round(byDay) });
    }
  }
  if (rc.min_charge && amount < Number(rc.min_charge)) {
    parts.push({ label: 'Raised to minimum charge', amount: round(Number(rc.min_charge) - amount) });
    amount = Number(rc.min_charge);
  }
  return { amount: round(amount), basis, breakdown: parts };
}

module.exports = { suggestQuote };
