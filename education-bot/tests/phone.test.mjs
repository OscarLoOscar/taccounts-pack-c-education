import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatLocalPhone,
  normalizeSenderPhone,
} from '../src/bridge/router/lib/phone.mjs';

test('strips WhatsApp LID device suffixes before extracting digits', () => {
  assert.equal(
    normalizeSenderPhone('85266771933:0@s.whatsapp.net'),
    '85266771933',
  );
  assert.equal(normalizeSenderPhone('85291850572:0'), '85291850572');
  assert.equal(normalizeSenderPhone('85291600966'), '85291600966');
});

test('shows HK phone without +852 or device suffix', () => {
  assert.equal(formatLocalPhone('85266771933'), '66771933');
  assert.equal(formatLocalPhone('85291850572'), '91850572');
  assert.equal(formatLocalPhone('85291600966'), '91600966');
  assert.equal(formatLocalPhone('15550009007'), '15550009007');
});
