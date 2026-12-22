import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPublicQueryGuard, PublicQueryError } from '../../dist/archive/public-guard.js';

const guard = createPublicQueryGuard([]);
function refused(query, check = guard) {
  assert.throws(() => check(query), (error) => {
    assert.ok(error instanceof PublicQueryError);
    assert.equal(error.code, 'refused');
    assert.equal(error.message, 'Public lookup refused sensitive or uncertain query text.');
    assert.deepEqual(Object.keys(error).sort(), ['code', 'name']);
    return true;
  });
}

test('ordinary public topics normalize case and spacing without adding query syntax', () => {
  for (const [query, expected] of [
    ['  TYPESCRIPT   async iterators  ', 'typescript async iterators'],
    ['Git discussions search', 'git discussions search'],
    ['HTTP caching RFC 9111', 'http caching rfc 9111'],
    ['release notes 2026', 'release notes 2026'],
  ]) assert.equal(guard(query), expected);
});

test('all addresses are refused, including example and noreply fixtures', () => {
  for (const local of ['fixture', 'noreply', 'fixture+tag']) {
    refused(`find ${local}${String.fromCharCode(64)}example.com`);
  }
  refused(`lookup fixture ${String.fromCharCode(64)} example.com`);
});

test('Unix, macOS and Windows home paths and environment shorthand are refused', () => {
  const slash = '/';
  const backslash = String.fromCharCode(92);
  for (const path of [
    ['', 'home', 'fixture', 'notes'].join(slash), ['', 'Users', 'fixture', 'notes'].join(slash),
    ['', 'root', 'notes'].join(slash), ['~', 'notes'].join(slash), ['~fixture', 'notes'].join(slash),
    ['$HOME', 'notes'].join(slash), ['${HOME}', 'notes'].join(slash),
    ['C:', 'Users', 'fixture', 'notes'].join(backslash), ['C:', 'Users', 'fixture', 'notes'].join(slash),
    ['%USERPROFILE%', 'notes'].join(backslash), ['$env:USERPROFILE', 'notes'].join(backslash),
    ['%HOMEDRIVE%%HOMEPATH%', 'notes'].join(backslash),
  ]) refused(`find ${path}`);
});

test('secret forms, labelled values and opaque or numeric identifiers are refused', () => {
  for (const query of [
    ['ghp', 'A'.repeat(36)].join('_'), ['github', 'pat', 'a'.repeat(40)].join('_'),
    ['sk', 'fixture', 'a'.repeat(28)].join('-'), ['eyJ', 'fixture', 'signature'].join('.'),
    'Bearer fixturevalue', 'password fixturevalue', 'api key fixturevalue', 'client key fixturevalue',
    'secret fixturevalue', 'accesskey fixturevalue', 'authorization fixturevalue',
    'document fixturevalue', 'session fixturevalue', 'customer id 12', 'ID abc', 'identifier abc',
    ['12345678', '1234', '1234', '1234', '123456789abc'].join('-'),
    '0123456789abcdef0123456789abcdef', 'deadbeef', 'fixture123', '12345',
    'abcdefghijklmnopqrstuvwxy', 'QxAbCdEf', 'bcdfghjk',
    ['https:', '', 'docs.google.com', 'document', 'd', 'fixture', 'edit'].join('/'),
    ['https:', '', 'example.com', 'sessions', 'fixture'].join('/'),
  ]) refused(query);
});

test('compound and plural ID and secret labels refuse otherwise ordinary short values', () => {
  for (const query of [
    'sessionid abcd', 'documentid abcd', 'customerid 1234', 'SESSIONIDS abcd',
    'documentidentifiers abcd', 'customerids 1234', 'requestid abcd', 'accountid abcd',
    'userid 1234', 'clientid abcd', 'tenantids 1234', 'workspaceidentifier abcd',
    'employeeid 1234', 'companyid abcd', 'documentguid abcd', 'sessionuuid abcd',
    'employeeids 1234', 'companyidentifiers abcd', 'documentguids abcd', 'sessionuuids abcd',
    'valid', 'solid', 'grid layout',
    'sessions abcd', 'documents abcd', 'clientsecret abcd', 'clientsecrets abcd',
    'accesstoken abcd', 'refreshtokens abcd', 'servicecredentials abcd', 'userpassword abcd',
    'passphrases abcd', 'secretkey abcd', 'privatekeys abcd', 'api keys abcd',
  ]) refused(query);
});

test('recognizable alphabetic access key IDs are refused without needing digits', () => {
  for (const prefix of ['AKIA', 'ASIA']) {
    const synthetic = prefix + 'A'.repeat(16);
    refused(synthetic);
    refused(`lookup ${synthetic.toLowerCase()}`);
  }
});

test('encoded, nonliteral, Unicode and control input fail closed without stripping', () => {
  for (const query of [
    'fixture%40example.com', 'fixture%2540example.com', 'fixture&#64;example.com',
    String.raw`fixture\u0040example.com`, String.raw`fixture\x40example.com`, 'cHVibGlj',
    'ＦＩＸＴＵＲＥ', 'fixture\u200bvalue', 'fixture\u202evalue', 'fixture\u00a0value',
    'fixture\nvalue', 'fixture\rvalue', 'fixture\tvalue', 'fixture\0value', 'fixture\u001bvalue',
    'fixture\ud800', 'repo:example', 'safe OR private', 'safe and private', 'NOT private',
    'safe (query)', 'safe "query"', 'safe-query', 'safe/query', 'version 1.2', 'safe + query',
  ]) refused(query);
});

test('private terms match normalized case, separators and spacing and remain snapshotted', () => {
  const terms = ['  Project   Zephyr  ', 'Copper-Lantern', 'Ｆｉｘｔｕｒｅ'];
  const check = createPublicQueryGuard(terms);
  terms.splice(0, terms.length, 'replacement');
  for (const query of [
    'PROJECT ZEPHYR plans', 'project   zephyr plans', 'projectzephyr plans',
    'project z e p h y r plans', 'copper lantern plans', 'copperlantern plans', 'fixture plans',
  ]) refused(query, check);
  assert.equal(check('public parser examples'), 'public parser examples');
});

test('invalid, sparse or excessive configuration fails closed with a fixed error', () => {
  for (const terms of [
    undefined, null, 'fixture', {}, [undefined], [null], [42], [''], ['   '], ['---'],
    ['fixture\nvalue'], ['fixture\u200bvalue'], ['fixture\ud800'], new Array(1),
    ['a'.repeat(257)], Array(129).fill('fixture'), Array(33).fill('a'.repeat(256)),
    Object.defineProperty([], '0', { get() { throw new Error('fixture configuration detail'); } }),
    new Proxy([], { get(target, key) { return key === 'length' ? NaN : Reflect.get(target, key); } }),
  ]) {
    assert.throws(() => createPublicQueryGuard(terms), (error) => {
      assert.ok(error instanceof PublicQueryError);
      assert.equal(error.code, 'invalid-config');
      assert.equal(error.message, 'Use a bounded list of nonempty private terms for public lookup.');
      assert.equal(error.stack.includes('fixture configuration detail'), false);
      return true;
    });
  }
  assert.equal(createPublicQueryGuard(Array(128).fill('privatefixture'))('public topics'), 'public topics');
});

test('query bounds and input types reject before coercion', () => {
  let coercions = 0;
  for (const query of [undefined, null, 12, [], {}, '', '   ', 'a '.repeat(129), {
    toString() { coercions++; throw new Error('fixture query detail'); },
  }]) refused(query);
  assert.equal(coercions, 0);
  assert.equal(guard('a '.repeat(127) + 'ab'), 'a '.repeat(127) + 'ab');
});
