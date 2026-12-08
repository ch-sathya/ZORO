'use strict';

const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function check() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/chromium',
    args: ['--no-sandbox', '--disk-cache-size=1'],
  });
  try {
    const page = await browser.newPage({ permissions: ['clipboard-read', 'clipboard-write'] });
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    page.on('response', response => {
      if (response.status() >= 400) faults.push(response.status() + ' ' + response.url());
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const click = id => page.locator('#' + id).click();
    const waiting = page.getByRole('button', { name:'Copy reply', exact:true });
    if (process.env.ONI_FIXTURE_CHAT === '1') {
      let requests = 0;
      await page.route('**/api/chat', async route => {
        requests++;
        if (requests === 3) await new Promise(resolve => setTimeout(resolve, 1200));
        await route.fulfill({ json:{reply:'A test reply.', notes:[]} }).catch(error => {
          if (requests !== 3) throw error;
        });
      });
    }
    await page.goto(process.env.ONI_TEST_ORIGIN || 'http://localhost:3000');
    await page.locator('#prompt').fill('Say hello.');
    await page.locator('#prompt').press('Enter');
    await waiting.waitFor({ timeout:90000 });
    await waiting.click();
    assert(await page.evaluate(() => navigator.clipboard.readText()));
    await button('Like').click();
    await click('thread-options');
    await page.locator('#chat-name').fill('QA conversation');
    await button('Rename').click();
    await click('thread-options');
    await click('chat-archive');
    await click('reopen');
    await click('archive-view');
    await page.getByLabel('Options for QA conversation').click();
    await click('chat-archive');
    await click('archive-view');
    await page.locator('#chat-search').fill('QA');
    await page.locator('.history').click();
    for (const [opener, dialog] of [
      ['profile-open', 'profile-dialog'], ['workspace-open', 'workspace-dialog'],
      ['studio-open', 'studio-dialog'], ['library-open', 'library-dialog'],
    ]) {
      await click(opener);
      assert(await page.locator('#' + dialog).isVisible());
      await page.locator('[data-close="' + dialog + '"]').click();
    }
    await click('settings');
    for (const tab of await page.locator('[data-settings-panel]').all()) {
      await tab.click();
      assert(await page.locator('#' + await tab.getAttribute('aria-controls')).isVisible());
    }
    await button('Preferences').click();
    await page.locator('#pref-theme').selectOption('light');
    await page.locator('#pref-instructions').fill('Answer briefly.');
    await button('Save settings').click();
    await page.reload();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await button('Edit message').click();
    await page.locator('#edit-message').fill('Say bye.');
    await button('Save and resend').click();
    await waiting.waitFor({ timeout:90000 });
    await button('Retry reply').click();
    await click('stop-response');
    await page.locator('#file').setInputFiles({name:'sample.txt', mimeType:'text/plain', buffer:Buffer.from('hello')});
    await page.getByLabel('Remove attachment').click();
    await click('thread-options');
    await click('chat-delete');
    await click('chat-undo');
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height:800 });
      await click('reopen');
      await click('collapse');
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.evaluate(() => window.zoroMarkdown.render(document.querySelector('#thread'),
      '| A | B |\n| --- | --- |\n| x | y |\n\n$x^2$', () => document.createElement('button'), () => {}));
    assert(await page.locator('.markdown-body table').count());
    assert(await page.locator('math').count());
    assert.deepEqual(faults, []);
    console.log('Chat UI checks passed.');
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
