import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGroupBindInput } from '../src/bridge/router/lib/group-input.mjs';

test('parses straight-quoted group company names', () => {
  assert.deepEqual(parseGroupBindInput('/group bind "AA Co."'), {
    target: 'AA Co.',
    label: '',
  });
  assert.deepEqual(
    parseGroupBindInput('/group bind "AA Co." "AA-group"'),
    { target: 'AA Co.', label: 'AA-group' },
  );
});

test('parses smart-quoted group company names', () => {
  assert.deepEqual(parseGroupBindInput('Group bind “AA Co.”'), {
    target: 'AA Co.',
    label: '',
  });
  assert.deepEqual(parseGroupBindInput('group bind ‘AA Co.’'), {
    target: 'AA Co.',
    label: '',
  });
});

test('unquoted company names keep the old target/label split', () => {
  assert.deepEqual(parseGroupBindInput('/group bind AA Co.'), {
    target: 'AA',
    label: 'Co.',
  });
});
