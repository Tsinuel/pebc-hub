// Small shared helpers. No dependencies.
export const DAY = 86400000;

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function ulid(now = Date.now()) {
  let time = "", t = now;
  for (let i = 0; i < 10; i++) { time = B32[t % 32] + time; t = Math.floor(t / 32); }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return time + Array.from(bytes, b => B32[b % 32]).join("");
}

export function randomId(length = 8) {
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), b => B32[b % 32]).join("").toLowerCase();
}

const pad = n => String(n).padStart(2, "0");
// Local calendar day as YYYY-MM-DD.
export function dayKey(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function monthKey(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}
export function parseDay(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}
export function addDays(key, n) {
  const [y, m, d] = key.split("-").map(Number);
  return dayKey(new Date(y, m - 1, d + n).getTime());
}
export function daysBetween(fromKey, toKey) {
  return Math.round((parseDay(toKey) - parseDay(fromKey)) / DAY);
}
// Monday = 0 … Sunday = 6.
export function weekday(key) { return (new Date(parseDay(key)).getDay() + 6) % 7; }
// Monday of the week containing the day, as a day key.
export function weekOf(key) { return addDays(key, -weekday(key)); }
export function weekKey(ms = Date.now()) { return weekOf(dayKey(ms)); }
export function daysUntil(target, now = Date.now()) {
  return target ? daysBetween(dayKey(now), target) : null;
}
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function shortDate(key) {
  const [, m, d] = key.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}
export function longDate(key) {
  return new Date(parseDay(key)).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
export function base64ToUtf8(b64) {
  const binary = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
}

export function plural(n, word, many = word + "s") { return `${n} ${n === 1 ? word : many}`; }
export function minutesLabel(min) {
  min = Math.round(min);
  if (min < 60) return `${min} min`;
  if (min >= 600) return `${Math.round(min / 60)} h`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
export function hoursLabel(min) {
  const h = min / 60;
  return `${h >= 10 || Number.isInteger(h) ? Math.round(h) : h.toFixed(1)} h`;
}
// "2 months 13 days" from one day to a later one: whole calendar months first, then the remaining days.
export function untilLabel(fromKey, toKey) {
  const [fy, fm, fd] = fromKey.split("-").map(Number), [ty, tm, td] = toKey.split("-").map(Number);
  if (toKey < fromKey) return "";
  let months = (ty - fy) * 12 + (tm - fm);
  if (td < fd) months--;
  const lastOf = (y, m) => new Date(y, m, 0).getDate();            // m is 1-12
  const at = (n) => { const t = new Date(fy, fm - 1 + n, 1); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(Math.min(fd, lastOf(t.getFullYear(), t.getMonth() + 1)))}`; };
  const days = daysBetween(at(Math.max(0, months)), toKey);
  const parts = [months > 0 ? plural(months, "month") : "", days > 0 ? plural(days, "day") : ""].filter(Boolean);
  return parts.join(" ") || "today";
}
export const pct = x => `${Math.round(x * 100)}%`;
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
