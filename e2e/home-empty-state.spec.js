import { expect, test } from '@playwright/test';

import { expectEmptyState, login } from './helpers.js';

test('AC-1.1 / tc-1796951238424809000: 登录并进入首页后展示空状态', async ({ page }) => {
  await login(page);
  await expectEmptyState(page);
});

test('AC-1.2 / tc-1796953866854568000-1: 登录成功后进入应用即看到空状态（不做任何额外操作）', async ({ page }) => {
  await login(page);

  // No reload, no click, no navigation from here on.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('login-submit')).toHaveCount(0);
  await expectEmptyState(page);
});

test('AC-1.3 / tc-1796953866854568000-2: 已登录会话刷新后空状态仍正确呈现', async ({ page }) => {
  await login(page);
  await expectEmptyState(page);

  const response = await page.reload();
  expect(response?.status()).toBe(200);

  // Still authenticated: not bounced to the login page, no blank/error page.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('login-submit')).toHaveCount(0);
  await expect(page.getByTestId('home')).toBeVisible();
  await expectEmptyState(page);
});
