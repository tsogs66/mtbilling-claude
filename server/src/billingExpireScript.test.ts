/**
 * Generated mtb-billing-expire RouterOS script: dual clock-date formats,
 * no bare :return, quoted PPPoE username, and per-subscriber error logs.
 */
import assert from 'node:assert/strict';
import { buildBillingExpireScriptSource } from './mikrotik.js';

const ROS_MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

/** RouterOS `[:pick str start end]` — start inclusive, end exclusive. */
function rosPick(value: string, start: number, end: number): string {
  return value.slice(start, end);
}

/**
 * Simulate the generated script's date-normalization branch.
 * ISO `YYYY-MM-DD` (dash at index 4) and legacy `mon/DD/YYYY` both become
 * the comparable `YYYY-MM-DD` value used by `$due < $todayIso`.
 */
function parseExpireTodayIso(today: string): string | null {
  let todayIso = '';
  if (today.length === 10 && rosPick(today, 4, 5) === '-') {
    todayIso = today;
  } else {
    const mon = rosPick(today, 0, 3);
    const dd = rosPick(today, 4, 6);
    const yyyy = rosPick(today, 7, 11);
    const mm = ROS_MONTHS[mon] || '';
    if (mm.length > 0) todayIso = `${yyyy}-${mm}-${dd}`;
  }
  return todayIso.length === 10 ? todayIso : null;
}

const source = buildBillingExpireScriptSource('non-payments');

assert.ok(source.includes(':local expireProfile "non-payments"'), 'embeds the non-payment profile');
assert.ok(source.includes('[/system clock get date]'), 'reads the router clock date');

// Both clock-date formats
assert.ok(
  source.includes('[:pick $today 4 5] = "-"'),
  'detects ISO YYYY-MM-DD when the character at index 4 is "-"'
);
assert.ok(source.includes(':set todayIso $today'), 'ISO dates are used as the comparable YYYY-MM-DD value');
assert.ok(source.includes(':local mon [:pick $today 0 3]'), 'legacy mon/DD/YYYY still picks the month token');
assert.ok(source.includes('"jan"="01"') && source.includes('"dec"="12"'), 'legacy month map is present');
assert.ok(
  source.includes(':set todayIso ($yyyy . "-" . $mm . "-" . $dd)'),
  'legacy dates are normalized to YYYY-MM-DD'
);

// Unparseable dates skip the sweep without a bare :return
assert.equal(/:return\b/.test(source), false, 'generated script has no bare :return');
assert.ok(
  source.includes(':log warning ("MT-Billing expire: cannot parse date " . $today)'),
  'unparseable dates log a warning that includes the clock value'
);
assert.ok(source.includes(':if ([:len $todayIso] != 10) do={'), 'parse failure is an if, not :return');
assert.ok(source.includes('} else={'), 'successful parse continues in else');

// Cutoff stays date-only: overdue from 00:00 on the day after dueDate
assert.ok(
  source.includes('$due < $todayIso'),
  'overdue comparison remains dueDate strictly before today (midnight cutoff)'
);
assert.equal(source.includes('08:00'), false, 'cutoff is not shifted to 08:00');

// Quoted username on PPPoE disconnect
assert.ok(
  source.includes('[find name="$name"]'),
  'PPPoE active disconnect quotes the username'
);
assert.equal(
  source.includes('[find name=$name]'),
  false,
  'unquoted username find is gone'
);

// Per-subscriber on-error logs the subscriber
assert.ok(
  source.includes('on-error={ :log warning ("MT-Billing expire: error processing " . $name) }'),
  'per-subscriber on-error logs a warning naming the subscriber'
);

// Date-parsing helper: ROS 7 ISO and ROS 6 legacy agree
assert.equal(parseExpireTodayIso('2027-01-01'), '2027-01-01', 'ISO date parses');
assert.equal(parseExpireTodayIso('jan/01/2027'), '2027-01-01', 'legacy date parses');
assert.equal(
  parseExpireTodayIso('2027-01-01'),
  parseExpireTodayIso('jan/01/2027'),
  'ISO and legacy formats produce the same comparable date'
);
assert.equal(parseExpireTodayIso('dec/31/2026'), '2026-12-31');
assert.equal(parseExpireTodayIso('2026-12-31'), parseExpireTodayIso('dec/31/2026'));
assert.equal(parseExpireTodayIso('not-a-date'), null, 'garbage dates do not parse');
assert.equal(parseExpireTodayIso(''), null);

// Midnight cutoff: due 2027-01-01 is still valid on that calendar day
{
  const todayIso = parseExpireTodayIso('2027-01-01');
  assert.ok(todayIso);
  assert.equal('2027-01-01' < todayIso, false, 'due today is not overdue at 00:00 on the due date');
  assert.equal('2026-12-31' < todayIso, true, 'due yesterday is overdue from 00:00 the next day');
}

const custom = buildBillingExpireScriptSource('walled-garden');
assert.ok(custom.includes(':local expireProfile "walled-garden"'), 'custom expire profile is escaped into the script');

console.log('billingExpireScript.test.ts: all assertions passed');
