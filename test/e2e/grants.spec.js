import { expect, test } from '@playwright/test';
import { useDataFixtures } from './helpers/data-fixtures.js';

test.beforeEach(async ({ page }) => {
  // Annual deadlines roll forward from "today", so pin it.
  await page.clock.setFixedTime(new Date('2026-10-29T12:00:00Z'));
  await useDataFixtures(page, ['grants']);
});

test('Grants page loads, displays awards, and provides search and filters', async ({ page }) => {
  await page.goto('grants.html');

  // Verify header and navigation
  await expect(page.getByRole('link', { name: '💰 Awards & Grants' })).toHaveAttribute('aria-current', 'page');

  // Check search input
  const input = page.locator('#grants-search');
  await expect(input).toBeEnabled();
  await expect(input).toHaveAttribute('placeholder', /Search awards/);

  // Check cards rendering
  const cards = page.locator('.grant-card');
  const initialCount = await cards.count();
  expect(initialCount).toBeGreaterThanOrEqual(40);

  // Check key badges on cards
  await expect(page.locator('.grant-cat-badge').first()).toBeVisible();
  await expect(page.locator('.grant-title').first()).toBeVisible();

  // Test Search Filter: Sloan Research
  await input.fill('Sloan Research');
  await expect(page.locator('.grant-card')).toHaveCount(1);
  await expect(page.locator('.grant-title')).toContainText('Sloan Research');

  // Estimated annual deadlines remain discoverable and visibly marked.
  await input.fill('ONR CNR Fellows');
  await expect(page.locator('.grant-card')).toHaveCount(1);
  await expect(page.locator('.grant-estimated-badge')).toHaveText('Estimated');
  await expect(page.locator('.grant-meta-val').filter({ hasText: /Estimated July 3, 2027/ })).toBeVisible();

  // State names are indexed for location-specific programs.
  await input.fill('California Space Grant');
  await expect(page.locator('.grant-card')).toHaveCount(1);
  await expect(page.locator('.grant-title')).toContainText('NASA State Space Grant');

  // Test Search Suggestions
  const suggestionsBox = page.locator('#universal-suggestions');
  await input.fill('Google');
  await expect(suggestionsBox).toBeVisible();
  await expect(suggestionsBox).toContainText('Google');

  // Clear search
  await input.press('Escape');

  // Historical programs are clearly labeled and independently filterable.
  await input.fill('status: historical');
  const historicalCards = page.locator('.grant-card');
  expect(await historicalCards.count()).toBeGreaterThanOrEqual(6);
  await expect(page.locator('.grant-status-badge').first()).toHaveText('Historical');
  await expect(page).toHaveURL(/q=status/);

  await input.fill('audience: faculty');
  const facultyCount = await page.locator('.grant-card').count();
  expect(facultyCount).toBeGreaterThan(0);
  expect(facultyCount).toBeLessThan(initialCount);

  await input.fill('audience: faculty category: industry');
  const indCount = await page.locator('.grant-card').count();
  expect(indCount).toBeGreaterThan(0);

  // Test Examples Chip Click
  await page.keyboard.press('Escape');
  const exampleBtn = page.locator('#grants-examples button').first();
  await exampleBtn.click();
  expect(await input.getAttribute('data-query')).not.toBe('');

  // Test Empty State and Reset All Filters Button
  await input.fill('nonexistentawardxyz12345');
  await expect(page.locator('.grant-card')).toHaveCount(0);
  const resetBtn = page.locator('#reset-grants-filters');
  await expect(resetBtn).toBeVisible();
  await resetBtn.click();
  await expect(input).toHaveAttribute('data-query', '');
  await expect(page.locator('.grant-card')).toHaveCount(initialCount);
});

test('awards keyword help fits mobile, audience dropdown filters and syncs URL, and legacy filters become editable search text', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('grants.html?audience=phd&sponsor=industry');
  const input = page.locator('#grants-search');
  const audienceSelect = page.locator('#audience-select');
  await expect(audienceSelect).toHaveValue('phd');
  await expect(input).toHaveAttribute('data-query', 'category: industry');
  await expect(page.locator('.grant-card').first()).toBeVisible();
  await expect(page.locator('.search-filters select')).toHaveCount(3);
  await page.reload();
  await expect(audienceSelect).toHaveValue('phd');
  await expect(input).toHaveAttribute('data-query', 'category: industry');

  await audienceSelect.selectOption('faculty');
  await expect(page).toHaveURL(/audience=faculty/);
  await audienceSelect.selectOption('all');
  await expect(page).not.toHaveURL(/audience=/);

  const help = page.getByRole('button', { name: 'Search keywords and examples' });
  await help.click();
  const panel = page.locator('#search-help-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('deadline: soon');
  await expect(panel).toContainText('citizenship: international');
  const bounds = await panel.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Close help' }).click();
  await expect(panel).toBeHidden();

  await input.fill('audience: phd sponsor: Goo');
  await page.getByRole('option', { name: /Google/ }).first().click();
  await expect(input).toHaveAttribute('data-query', 'audience: phd sponsor: Google');
  await expect(page.locator('.grant-card').first()).toBeVisible();
  await input.press('Escape');
  await expect(page.locator('.grant-card').nth(40)).toBeVisible();
});

test('award actions and shared links use the same compact result menu as Jobs', async ({ page }) => {
  await page.goto('grants.html');
  await expect(page.locator('.grant-card').first()).toBeVisible();
  await expect(page.locator('#favorites-select')).toHaveCount(0);
  const card = page.locator('.grant-card').first();
  await card.locator('.result-actions summary').click();
  await expect(card.getByRole('link', { name: 'Suggest update' })).toBeVisible();
  await expect(card.getByRole('link', { name: /Official Program/ })).toHaveCount(0);
  const name = await card.locator('.grant-title').textContent();
  const link = await card.locator('[data-copy-result-url]').getAttribute('data-copy-result-url');
  await page.goto(link);
  await expect(page.locator('.grant-card')).toHaveCount(1);
  await expect(page.locator('.grant-title')).toContainText(name.trim());
});

test('Grants view select groups awards by sponsor, like Jobs by school', async ({ page }) => {
  await page.goto('grants.html');
  await expect(page.locator('.grant-card').first()).toBeVisible();
  await expect(page.locator('#sort-select')).toBeVisible();
  await expect(page.locator('#view-select')).toHaveValue('award');
  await expect(page.locator('.grant-sponsor-group')).toHaveCount(0);

  await page.locator('#view-select').selectOption('sponsor');
  await expect(page).toHaveURL(/view=sponsor/);
  const acm = page.locator('.grant-sponsor-group[aria-label="Association for Computing Machinery (ACM)"]');
  await expect(acm).toBeVisible();
  expect(await acm.locator('.grant-card').count()).toBeGreaterThan(1);

  // The sponsor heading narrows the search to that sponsor.
  await acm.locator('h2 button').click();
  await expect(page.locator('#grants-search')).toHaveAttribute('data-query', /sponsor: .*ACM/);
  await expect(page.locator('.grant-sponsor-group')).toHaveCount(1);

  // The view survives a reload through the URL.
  await page.reload();
  await expect(page.locator('#view-select')).toHaveValue('sponsor');
});
