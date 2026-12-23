import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dirname, '../..');

const HTML_PAGES = [
  'index.html',
  'submit.html',
  'simulator.html',
  'csconfs.html',
  'csconfs-submit.html',
  'grants.html',
  'grants-submit.html',
  'jobs.html',
  'jobs-submit.html',
  'nsf.html',
  'stats.html'
];

const EXPECTED_NAV_ITEMS = [
  '🔎 Search',
  '☠️ Simulator',
  '📅 CS Confs',
  '💰 Awards & Grants',
  '🎓 Jobs',
  '🇺🇸 NSF Funding'
];

describe('site-wide navigation and markup consistency', () => {
  it('every HTML page has standard header branding and the full top-nav in canonical order', () => {
    for (const file of HTML_PAGES) {
      const filePath = path.join(ROOT_DIR, file);
      assert.ok(fs.existsSync(filePath), `Expected file ${file} to exist`);

      const content = fs.readFileSync(filePath, 'utf-8');

      // Check title-row branding
      assert.ok(content.includes('class="site-title-link"'), `${file} missing .site-title-link`);
      assert.ok(!content.includes('FAQ, methods and data'), `${file} still contains the removed README question-mark link`);
      // ROARS Lab, stats/health, and GitHub icons (VietProfs' order: ROARS before GitHub), sharing the .icon-link style.
      const icons = Array.from(content.matchAll(/<a class="icon-link ([a-z-]+)" href="([^"]+)"/g)).map(m => [m[1], m[2]]);
      assert.deepEqual(icons, [
        ['roars-link', 'https://roars.dev'],
        ['health-link', 'stats.html'],
        ['github-link', 'https://github.com/dynaroars/cspicks']
      ], `${file} header icons`);
      assert.ok(!/data-health|dataHealth/.test(content), `${file} still has the removed data-health popup`);

      // Extract top-nav contents
      const navMatch = content.match(/<nav class="top-nav"[^>]*>([\s\S]*?)<\/nav>/);
      assert.ok(navMatch, `${file} missing <nav class="top-nav">`);

      const navHtml = navMatch[1];
      const linkTexts = Array.from(navHtml.matchAll(/<a[^>]*>(.*?)<\/a>/g)).map(m => m[1].replace(/&amp;/g, '&').trim());

      assert.deepEqual(linkTexts, EXPECTED_NAV_ITEMS, `Navigation items in ${file} do not match expected order`);
    }
  });

  it('sitemap contains the core indexable pages and omits noindex forms and stats', () => {
    const sitemapPath = path.join(ROOT_DIR, 'public/sitemap.xml');
    assert.ok(fs.existsSync(sitemapPath), 'public/sitemap.xml must exist');
    const sitemapContent = fs.readFileSync(sitemapPath, 'utf-8');

    const INDEXED_PAGES = [
      'index.html',
      'simulator.html',
      'csconfs.html',
      'grants.html',
      'jobs.html',
      'nsf.html'
    ];
    for (const file of INDEXED_PAGES) {
      if (file === 'index.html') {
        assert.ok(sitemapContent.includes('https://cspicks.roars.dev/</loc>'), 'Sitemap missing root URL');
      } else {
        assert.ok(sitemapContent.includes(`https://cspicks.roars.dev/${file}</loc>`), `Sitemap missing ${file}`);
      }
    }
    const NOINDEX_PAGES = ['submit.html', 'csconfs-submit.html', 'grants-submit.html', 'jobs-submit.html', 'stats.html'];
    for (const file of NOINDEX_PAGES) {
      assert.ok(!sitemapContent.includes(`https://cspicks.roars.dev/${file}</loc>`), `Sitemap should omit noindex ${file}`);
      const html = fs.readFileSync(path.join(ROOT_DIR, file), 'utf-8');
      assert.match(html, /meta name="robots" content="noindex, follow"/i, `${file} should be noindex, follow`);
    }
    assert.ok(!sitemapContent.includes('?view=discoveries'), 'Sitemap should omit parameterized ?view=discoveries');
  });
});
