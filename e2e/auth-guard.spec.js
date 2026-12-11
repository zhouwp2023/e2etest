import { expect, test } from '@playwright/test';

import { DEV_USER, expectEmptyState, login } from './helpers.js';

test('AC-1.4 / tc-1796953866854568000-3 (A): 登录未成功时停留在登录流程，不渲染空状态', async ({ page }) => {
  await page.goto('/login');
  await page.getByTestId('login-username').fill(DEV_USER);
  await page.getByTestId('login-password').fill('wrong-password');
  await page.getByTestId('login-submit').click();

  await expect(page.getByTestId('login-error')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByTestId('home')).toHaveCount(0);
  await expect(page.getByTestId('empty-state')).toHaveCount(0);
});

test('AC-1.4 / tc-1796953866854568000-3 (B): 未登录直接访问受保护页面被拦截', async ({ page }) => {
  await page.goto('/');

  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByTestId('login-submit')).toBeVisible();
  await expect(page.getByTestId('home')).toHaveCount(0);
  await expect(page.getByTestId('empty-state')).toHaveCount(0);
});

test('AC-1.4 / QR-7 (B): 未登录访问受保护页面时一秒都不出现空状态', async ({ page }) => {
  // Watch the DOM from the very first script onward, so a transient flash is caught.
  await page.addInitScript(() => {
    window.__emptyStateSeen = false;
    const check = () => {
      if (document.querySelector('[data-testid="empty-state"]')) window.__emptyStateSeen = true;
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true, attributes: true });
    check();
  });

  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await page.waitForLoadState('networkidle');

  expect(await page.evaluate(() => window.__emptyStateSeen)).toBe(false);
});

test('QR-1: 数据加载失败呈现错误态，且不呈现空状态', async ({ page }) => {
  await login(page);
  await expectEmptyState(page);

  await page.goto('/?simulate=error');

  await expect(page.getByTestId('error-state')).toBeVisible();
  await expect(page.getByTestId('home')).toHaveAttribute('data-state', 'error');
  await expect(page.getByTestId('empty-state')).toHaveCount(0);
  await expect(page.getByTestId('data-item')).toHaveCount(0);
});
