const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../next.config');

test('private navigation avoids referrers and indexing without hiding public pages', async () => {
  const groups = await config.headers();
  for (const path of ['/join', '/room/:path*', '/profile']) {
    const group = groups.find(g => g.source === path);
    const headers = Object.fromEntries(group.headers.map(h => [h.key, h.value]));
    assert.equal(headers['Referrer-Policy'], 'no-referrer');
    assert.match(headers['X-Robots-Tag'], /noindex/);
  }
  assert.ok(!groups.find(g => g.source === '/(.*)').headers.some(h => h.key === 'X-Robots-Tag'));
});
