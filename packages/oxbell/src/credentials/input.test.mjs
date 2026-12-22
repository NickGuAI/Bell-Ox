import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import { readCredentialInput } from '../../dist/credentials/command.js';

test('piped input preserves spaces and interior newlines, removing one final line ending', async () => {
  const value = ` ${randomBytes(24).toString('hex')}\nmore `;
  assert.ok(await readCredentialInput(Readable.from([value, '\r\n'])) === value);
});

function terminal() {
  const input = new PassThrough();
  input.isTTY = true;
  input.isRaw = false;
  const modes = [];
  input.setRawMode = (mode) => { modes.push(mode); input.isRaw = mode; return input; };
  return { input, modes };
}

test('hidden prompt reads without echo and restores terminal mode and listeners', async () => {
  const value = randomBytes(24).toString('hex');
  const { input, modes } = terminal();
  const shown = [];
  const read = readCredentialInput(input, (text) => {
    shown.push(text);
    process.nextTick(() => input.write(`${value}x\u007f\r`));
  });
  assert.ok(await read === value);
  assert.deepEqual(modes, [true, false]);
  assert.equal(input.listenerCount('data'), 0);
  assert.equal(input.isPaused(), true);
  assert.equal(shown.join('').includes(value), false);
  input.destroy();
});

test('cancel, end, read errors and oversized values fail without echo and restore mode', async () => {
  for (const action of ['cancel', 'end', 'error', 'oversize', 'control']) {
    const value = randomBytes(24).toString('hex');
    const { input, modes } = terminal();
    const shown = [];
    const read = readCredentialInput(input, (text) => {
      shown.push(text);
      process.nextTick(() => {
        if (action === 'control') input.write(`${value}\t`);
        if (action === 'cancel') input.write(`${value}\u0003`);
        if (action === 'end') input.end(value);
        if (action === 'error') input.destroy(new Error(value));
        if (action === 'oversize') input.write(randomBytes(32769).toString('hex'));
      });
    });
    let rejectedSafely = false;
    try { await read; } catch (error) { rejectedSafely = error.code === 'input' && !error.message.includes(value); }
    assert.ok(rejectedSafely);
    assert.deepEqual(modes, [true, false]);
    assert.equal(shown.join('').includes(value), false);
    input.destroy();
  }
  let rejectedSafely = false;
  try { await readCredentialInput(Readable.from([randomBytes(32769).toString('hex')])); } catch (error) { rejectedSafely = error.code === 'input'; }
  assert.ok(rejectedSafely);
});

test('piped input accepts 8192 bytes plus a line ending and refuses larger values', async () => {
  const value = randomBytes(4096).toString('hex');
  assert.ok(await readCredentialInput(Readable.from([value, '\r\n'])) === value);
  let rejectedSafely = false;
  try { await readCredentialInput(Readable.from([value, value.slice(0, 1)])); } catch (error) { rejectedSafely = error.code === 'input' && !error.message.includes(value); }
  assert.ok(rejectedSafely);
});

test('the hidden prompt preserves a multibyte UTF-8 character split across chunks', async () => {
  const value = `${randomBytes(16).toString('hex')}${String.fromCodePoint(0x1f642)}`;
  const bytes = Buffer.from(value);
  const { input, modes } = terminal();
  const read = readCredentialInput(input, () => {
    process.nextTick(() => {
      input.write(bytes.subarray(0, bytes.length - 2));
      input.write(bytes.subarray(bytes.length - 2));
      input.write('\n');
    });
  });
  assert.ok(await read === value);
  assert.deepEqual(modes, [true, false]);
  input.destroy();
});
