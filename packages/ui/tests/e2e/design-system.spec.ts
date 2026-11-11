import { expect, test } from '@playwright/test';

import { deployments, sessionUser, VRT_NOW } from './fixtures';
import { json, mockAppsRoutes, mockClustersRoutes, mockDeploymentsRoutes, SCREENSHOTS_DIR, setupAuth, setupBaseMocks } from './helpers';

test('theme menu supports keyboard selection, persistence and returning to the system preference', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await json(page, '**/api/session/status', { isConfigured: true });
    await page.goto('/login');

    const theme = page.getByRole('button', { name: 'Theme', exact: true });
    await theme.click();
    await page.getByRole('menuitemradio', { name: 'Light', exact: true }).click();
    await theme.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitemradio', { name: 'Light', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveClass('dark');
    await expect(theme).toBeFocused();
    await expect(page.getByRole('menu')).toHaveCount(0);

    await page.reload();
    await expect(page.locator('html')).toHaveClass('dark');
    const persisted = await page.context().newPage();
    await json(persisted, '**/api/session/status', { isConfigured: true });
    await persisted.goto('/login');
    await expect(persisted.locator('html')).toHaveClass('dark');

    await persisted.getByRole('button', { name: 'Theme', exact: true }).click();
    await persisted.getByRole('menuitemradio', { name: 'System', exact: true }).click();
    await expect(persisted.locator('html')).not.toHaveClass('dark');
    await expect(page.locator('html')).not.toHaveClass('dark');
    await persisted.emulateMedia({ colorScheme: 'dark' });
    await expect(persisted.locator('html')).toHaveClass('dark');
    // The theme menu fades out after selection; capture only once it is gone so the
    // screenshot doesn't depend on how far the transition got.
    await expect(persisted.getByRole('menu')).toHaveCount(0);
    await persisted.screenshot({ path: `${SCREENSHOTS_DIR}/login-dark.png`, fullPage: true, animations: 'disabled' });
    await persisted.close();
});

test('infrastructure menu supports keyboard navigation and closes after routing', async ({ page }) => {
    await setupAuth(page);
    await setupBaseMocks(page);
    await mockAppsRoutes(page);
    await mockClustersRoutes(page);
    await page.goto('/apps');

    const infrastructure = page.getByRole('button', { name: 'Infrastructure', exact: true });
    await infrastructure.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Clusters', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'IaC repositories', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(infrastructure).toBeFocused();
    await expect(infrastructure).toHaveAttribute('aria-expanded', 'false');

    await infrastructure.click();
    await page.getByRole('menuitem', { name: 'Clusters', exact: true }).click();
    await expect(page).toHaveURL('/clusters');
    await expect(page.getByRole('heading', { name: 'Clusters', exact: true })).toBeVisible();
    await expect(infrastructure).toHaveAttribute('aria-expanded', 'false');
});

test('read-only users keep account actions without infrastructure controls', async ({ page }) => {
    await setupAuth(page);
    await setupBaseMocks(page);
    await json(page, '**/api/iacs', []);
    await mockAppsRoutes(page);
    await json(page, '**/api/session/logout', {});
    await json(page, '**/api/session/status', { isConfigured: true });
    await page.goto('/apps');
    await expect(page.getByRole('heading', { name: 'Apps', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Infrastructure', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Account menu', exact: true }).click();
    await expect(page.getByRole('menu')).toContainText(sessionUser.name);
    await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Sign in with GitLab' })).toBeVisible();
});

test('mobile app creation fits the viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupAuth(page);
    await setupBaseMocks(page);
    await mockAppsRoutes(page);
    await mockClustersRoutes(page);
    await page.goto('/apps');
    await expect(page.getByRole('heading', { name: 'Apps', exact: true })).toBeVisible();
    const pageFits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(pageFits).toBe(true);
    await expect(page.locator('.app')).toHaveCount(3);
    await page.screenshot({ path: `${SCREENSHOTS_DIR}/apps-mobile.png`, fullPage: true });
    await page.getByRole('button', { name: 'Add app', exact: true }).click();
    const modal = page.locator('.vf-modal');
    await expect(modal).toBeVisible();
    const bounds = await modal.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
    await page.getByLabel('App name', { exact: true }).fill('mobile-service');
    await expect(page.getByRole('button', { name: 'Add target', exact: true })).toBeVisible();
    await modal.screenshot({ path: `${SCREENSHOTS_DIR}/apps-add-modal-mobile.png` });
    await modal.getByRole('button', { name: 'Create app', exact: true }).scrollIntoViewIfNeeded();
    await expect(modal.getByRole('button', { name: 'Create app', exact: true })).toBeVisible();
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(modal).toHaveCount(0);
});

test('dark deployments preserve readable status chips and filter menus on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupAuth(page);
    await setupBaseMocks(page);
    await page.clock.install({ time: VRT_NOW });
    await mockDeploymentsRoutes(page);
    await page.route(/\/api\/deployments(\?.*)?$/, route => {
        const status = new URL(route.request().url()).searchParams.get('status');
        const rows = status ? deployments.filter(deployment => deployment.status === status) : deployments;
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(rows) });
    });
    await page.goto('/deployments');
    await expect(page.locator('tbody tr')).toHaveCount(3);
    await page.getByRole('button', { name: 'Theme', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Dark', exact: true }).click();
    await expect(page.locator('html')).toHaveClass('dark');
    // The unfiltered table is the widest; it must scroll inside its card, not widen the page.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.locator('.filters label').last().locator('input').click();
    const options = page.locator('.vf-smart-select-options');
    await expect(options).toBeVisible();
    await options.getByText('failed', { exact: true }).click();
    await expect(options).toBeHidden();
    await expect(page.locator('.filters label').last().locator('input')).toHaveValue('failed');
    const pageFits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(pageFits).toBe(true);
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(page.locator('.status-chip')).toHaveText('failed');
    await page.screenshot({ path: `${SCREENSHOTS_DIR}/deployments-dark-mobile.png`, fullPage: true });
});
