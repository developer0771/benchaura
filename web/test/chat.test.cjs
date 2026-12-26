const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node').register({ skipProject: true, compilerOptions: { module: 'CommonJS' } });
const { unreadCounter } = require('../src/lib/chatUnread');

function snapshot(fromCache, ...changes) {
  return {
    metadata: { fromCache },
    docChanges: () => changes.map(([type, uid]) => ({ type, doc: { get: () => uid } })),
  };
}

test('history and self-authored messages do not notify', () => {
  const count = unreadCounter('me');
  assert.equal(count(snapshot(true, ['added', 'guest'])), 0);
  assert.equal(count(snapshot(false, ['added', 'guest'])), 0);
  assert.equal(count(snapshot(false, ['added', 'me'])), 0);
});

test('a rolling chat window counts incoming batches despite removals', () => {
  const count = unreadCounter('me');
  count(snapshot(false));
  assert.equal(count(snapshot(false, ['removed', 'a'], ['removed', 'b'],
    ['modified', 'a'], ['added', 'a'], ['added', 'b'])), 2);
  assert.equal(count(snapshot(false)), 0);
});
