import { expect } from '@playwright/test';

export const DEV_USER = process.env.APP_TEST_USER || 'demo';
export const DEV_PASSWORD = process.env.APP_TEST_PASSWORD || 'demo1234';

/** Drive the real login form; resolves once the app has navigated to `/`. */
export async function login(page) {
  await page.goto('/login');
  await page.getByTestId('login-username').fill(DEV_USER);
  await page.getByTestId('login-password').fill(DEV_PASSWORD);
  await Promise.all([
    page.waitForURL((url) => url.pathname === '/'),
    page.getByTestId('login-submit').click(),
  ]);
}

/**
 * Empty-state assertions (QR-3: testids + data-state only, never copy).
 * The 5s expect timeout doubles as the QR-2 budget.
 */
export async function expectEmptyState(page) {
  await expect(page.getByTestId('home')).toHaveAttribute('data-state', 'empty');
  await expect(page.getByTestId('empty-state')).toBeVisible();
  await expect(page.getByTestId('data-item')).toHaveCount(0);
  await expect(page.getByTestId('error-state')).toHaveCount(0);
  await expect(page.getByTestId('loading-state')).toHaveCount(0);
}
