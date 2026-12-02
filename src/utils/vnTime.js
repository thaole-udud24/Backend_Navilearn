const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

// Calendar-day bounds in Vietnam timezone (UTC+7) so early-morning sessions (< 07:00 VN)
// stay on the student's actual calendar day instead of drifting to the previous UTC day.
function dayRange(date) {
  const vn = new Date(new Date(date).getTime() + VN_OFFSET_MS);
  const startUtcMs = Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate()) - VN_OFFSET_MS;
  return { start: new Date(startUtcMs), end: new Date(startUtcMs + 86400000) };
}

module.exports = { VN_OFFSET_MS, dayRange };