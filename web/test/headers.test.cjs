const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../next.config');

test('private navigation avoids referrers and indexing without hiding public pages', async () => {
  const groups = await config.headers();
  for (const path of ['/join', '/room/:path*', '/profile']) {
    const headers = Object.fromEntries(groups.filter(g => g.source === path)
      .flatMap(g => g.headers.map(h => [h.key, h.value])));
    assert.equal(headers['Referrer-Policy'], 'no-referrer');
    assert.match(headers['X-Robots-Tag'], /noindex/);
  }
  assert.ok(!groups.find(g => g.source === '/(.*)').headers.some(h => h.key === 'X-Robots-Tag'));
});

test('camera, microphone and screen capture are available on room documents only', async () => {
  const groups = await config.headers();
  for (const path of ['/', '/join', '/profile', '/privacy', '/room/:path*']) {
    const policy = groups.filter(g => g.source === path).flatMap(g => g.headers)
      .find(h => h.key === 'Permissions-Policy').value;
    for (const device of ['camera', 'microphone', 'display-capture']) {
      assert.ok(policy.includes(device + (path.startsWith('/room') ? '=(self)' : '=()')));
    }
  }
});
