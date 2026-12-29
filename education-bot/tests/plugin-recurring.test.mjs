import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hkNowParts,
  isScheduleDue,
  parseScheduleCreate,
  recurringPeriodKey,
  recurringTargets,
  scheduleLabel,
  selectLatestInvoicePerTarget,
} from '../src/bridge/router/lib/recurring.mjs';

test('parses recurring schedules', () => {
  assert.deepEqual(parseScheduleCreate('monthly 1 09:00'), {
    frequency: 'monthly',
    time: '09:00',
    dueDays: 30,
    day: 1,
  });
  assert.deepEqual(parseScheduleCreate('monthly 1'), {
    frequency: 'monthly',
    time: '09:00',
    dueDays: 30,
    day: 1,
  });
  assert.deepEqual(parseScheduleCreate('weekly 週一 09:00'), {
    frequency: 'weekly',
    time: '09:00',
    dueDays: 30,
    weekday: 1,
  });
  assert.deepEqual(parseScheduleCreate('daily 09:00'), {
    frequency: 'daily',
    time: '09:00',
    dueDays: 30,
  });
  assert.deepEqual(parseScheduleCreate('yearly 3 1 09:00'), {
    frequency: 'yearly',
    time: '09:00',
    dueDays: 30,
    month: 3,
    day: 1,
  });
  assert.ok(parseScheduleCreate('monthly 0 09:00').error);
});

test('computes HKT dates and period keys', () => {
  const parts = hkNowParts(Date.UTC(2026, 10, 1, 1, 0));
  assert.equal(parts.date, '2026-11-01');
  assert.equal(parts.hm, '09:00');
  assert.equal(recurringPeriodKey('daily', parts), '2026-11-01');
  assert.equal(recurringPeriodKey('monthly', parts), '2026-11');
  assert.equal(recurringPeriodKey('yearly', parts), '2026');
  assert.match(recurringPeriodKey('weekly', parts), /^2026-W\d{2}$/);
});

test('matches monthly schedule once per period', () => {
  const record = {
    status: 'active',
    frequency: 'monthly',
    day: 1,
    time: '09:00',
    retryAfter: 0,
  };
  assert.equal(
    isScheduleDue(
      record,
      hkNowParts(Date.UTC(2026, 10, 1, 1, 0)),
    ),
    true,
  );
  assert.equal(
    isScheduleDue(
      record,
      hkNowParts(Date.UTC(2026, 10, 1, 0, 59)),
    ),
    false,
  );
  assert.equal(
    isScheduleDue(
      record,
      hkNowParts(Date.UTC(2026, 10, 2, 1, 0)),
    ),
    false,
  );
  assert.equal(
    isScheduleDue(
      { ...record, status: 'paused' },
      hkNowParts(Date.UTC(2026, 10, 1, 1, 0)),
    ),
    false,
  );
  assert.equal(
    scheduleLabel(record),
    '每月 1 號 09:00 HKT',
  );
});


test('sends only the latest invoice per target and period', () => {
  const deliveries = [
    { target: '+15550009009', accountId: 'test01', period: '2026-11-27', invoice: 'INV-20261127-000-01' },
    { target: '+15550009009', accountId: 'test01', period: '2026-11-27', invoice: 'INV-20261127-000-04' },
    { target: '+15550009009', accountId: 'test01', period: '2026-11-27', invoice: 'INV-20261127-000-02' },
    { target: '+15550009007', accountId: 'test01', period: '2026-11-27', invoice: 'INV-20261127-000-03' },
  ];
  const latest = selectLatestInvoicePerTarget(deliveries);
  assert.equal(latest.length, 2);
  assert.ok(
    latest.some((item) => item.invoice === 'INV-20261127-000-04'),
  );
  assert.ok(
    latest.some((item) => item.invoice === 'INV-20261127-000-03'),
  );
});

test('recurring delivery targets group first, then DM subscribers', () => {
  assert.deepEqual(
    recurringTargets({
      groupId: '120363000000000000@g.us',
      target: '+15550009009',
      dmSubscribers: ['15550009007', '+15550009007'],
    }),
    ['120363000000000000@g.us', '+15550009007'],
  );
  assert.deepEqual(
    recurringTargets({
      groupId: null,
      target: '+15550009009',
      dmSubscribers: [],
    }),
    ['+15550009009'],
  );
  assert.deepEqual(
    recurringTargets({
      target: '120363000000000001@g.us',
      dmSubscribers: [],
    }),
    ['120363000000000001@g.us'],
  );
});
