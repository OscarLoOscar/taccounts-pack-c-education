import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCents,
  parseHKDToCents,
  sumCents,
} from '../src/lib/money.ts';

test('parses HKD strings into integer cents', () => {
  assert.equal(parseHKDToCents('HK$1,234.56'), 123456);
  assert.equal(parseHKDToCents('$0.50'), 50);
  assert.equal(parseHKDToCents('1000'), 100000);
  assert.equal(parseHKDToCents('(40,000)'), -4000000);
  assert.equal(parseHKDToCents('-12.3'), -1230);
});

test('rejects ambiguous or over-precise amounts', () => {
  assert.throws(() => parseHKDToCents('12.345'));
  assert.throws(() => parseHKDToCents('abc'));
  assert.throws(() => parseHKDToCents(''));
});

test('formats cents without floating point drift', () => {
  assert.equal(formatCents(123456), '1,234.56');
  assert.equal(formatCents(-4000000), '-40,000.00');
  assert.equal(formatCents(5), '0.05');
});

test('sums cents safely', () => {
  assert.equal(sumCents([100, 250, -50]), 300);
  assert.throws(() => sumCents([1.5]));
});
