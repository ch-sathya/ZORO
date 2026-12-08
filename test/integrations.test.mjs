import assert from 'node:assert/strict';
import test from 'node:test';

test('search returns canonical web links without embedded credentials', async t => {
  delete process.env.DATABASE_URL;
  delete process.env.ZORO_PRODUCTION;
  process.env.SEARXNG_URL = 'http://search.invalid';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.hostname, 'search.invalid');
    assert.equal(options.redirect, 'error');
    return Response.json({results: [
      {url: 'https://example.org', title: 'Reference'},
      {url: 'https://EXAMPLE.ORG/', title: 'Duplicate'},
      {url: 'https://user:password@example.org/'},
      {url: 'javascript:alert(0)'},
      {url: 'https://'},
      null,
    ]});
  });
  const {searchWeb} = await import('../integrations.mjs');
  const citations = await searchWeb('fixture question', new AbortController().signal);
  assert.deepEqual(citations.map(({url, title}) => ({url, title})), [
    {url: 'https://example.org/', title: 'Reference'},
  ]);
});
