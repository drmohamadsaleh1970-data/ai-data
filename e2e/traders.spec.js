import { test, expect } from '@playwright/test';
import { signIn } from './helpers.js';

test('Arabic Trader search, property numbers, follow-up, split files and investor report work in the browser', async ({ page }, testInfo) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page, 'owner');
  const headers = { 'x-aihome-csrf': '1' };
  const { code } = await (await page.request.get('/api/test/totp')).json();
  expect((await page.request.post('/api/me/mfa/verify', { data: { code }, headers })).ok()).toBeTruthy();
  const csv = [
    'TransactionID,Country,City,Area,PropertyType,Client Role,Client name,Email,Mobile,Phone2,Registration_Date,Price,Size,PropertyNumber',
    ...['A', 'B', 'Bank'].flatMap((name, i) => [
      `TRADER-UI-${i}-buy,UAE,Dubai,Trader UI (TEST),Land,Buyer,Trader ${name} (TEST),ui-trader-${i}@example.invalid,050123457${i},+44770090012${i},2020-01-01,5000000,1000,JVC-TST-${i}-A/2`,
      `TRADER-UI-${i}-sell,UAE,Dubai,Trader UI (TEST),Land,Seller,Trader ${name} (TEST),ui-trader-${i}@example.invalid,050123457${i},,2022-01-01,6000000,1000,JVC-TST-${i}-A/2`,
    ]),
  ].join('\n');
  const imported = await page.request.post('/api/owner/source/import', { headers, data: { file_name: 'trader-ui.csv', file_base64: Buffer.from(csv).toString('base64') } });
  expect(imported.ok(), await imported.text()).toBeTruthy();
  await page.addInitScript(() => localStorage.setItem('aih_lang', 'ar'));
  await page.goto('/#/traders');
  await expect(page.getByRole('heading', { name: 'Trader', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.locator('[data-form="trader-search"] [name="property_number"]').fill('JVC-TST');
  await page.locator('[data-form="trader-search"] button[type="submit"], [data-form="trader-search"] .cf-go button').click();
  const rows = page.locator('tr[data-trader-id]');
  await expect(rows).toHaveCount(2);
  await expect(page.locator('.trader-table')).not.toContainText('Trader Bank');
  await expect(page.locator('.trader-table')).toContainText('JVC-TST-0-A/2');
  await expect(page.locator('.trader-table a[href^="tel:+"]')).toHaveCount(4);
  await rows.first().locator('[data-act="trader-note"]').click();
  await page.locator('[data-form="trader-note"] [name="broker_name"]').fill('وسيط تجريبي');
  await page.locator('[data-form="trader-note"] [name="comment"]').fill('تم الاتصال — متابعة الأسبوع القادم');
  await page.getByRole('dialog').getByRole('button', { name: 'حفظ', exact: true }).click();
  await expect(page.locator('.trader-table')).toContainText('وسيط تجريبي');
  await page.reload();
  await page.locator('[data-form="trader-search"] [name="property_number"]').fill('JVC-TST');
  await page.locator('[data-form="trader-search"] .cf-go button').click();
  await expect(page.locator('.trader-table')).toContainText('وسيط تجريبي');
  await page.locator('[data-act="trader-export"]').click();
  await page.locator('[data-form="trader-export-files"] [name="mode"]').selectOption('SPLIT');
  await page.locator('[data-form="trader-export-files"] [name="max_names"]').fill('1');
  const zipDownload = page.waitForEvent('download');
  await page.getByRole('dialog').getByRole('button', { name: 'تحميل', exact: true }).click();
  expect((await zipDownload).suggestedFilename()).toMatch(/split.*\.zip$/);
  await rows.first().locator('[data-act="trader-report"]').click();
  await expect(page.getByRole('dialog')).toContainText('مؤشر النفس العقاري');
  await expect(page.getByRole('dialog').locator('svg')).toHaveCount(1);
  await expect(page.getByRole('dialog')).toContainText('مباع');
  const dossier = page.waitForEvent('download');
  await page.locator('[data-act="trader-profile-export"]').click();
  expect((await dossier).suggestedFilename()).toMatch(/^ai-data-trader-\d+-.*\.xlsx$/);
  await page.getByRole('dialog').locator('[data-act="close"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.side')).not.toBeInViewport();
  await expect(page.locator('[data-form="trader-search"] [name="property_number"]')).toBeVisible();
  expect(await page.locator('.trader-table-wrap').evaluate((el) => el.scrollWidth > el.clientWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('trader-arabic-mobile.png'), fullPage: true });
  expect(errors).toEqual([]);
});
