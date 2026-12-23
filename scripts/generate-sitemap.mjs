#!/usr/bin/env node
/**
 * Builds public/sitemap.xml:
 * - Core interactive pages (/, simulator, csconfs, grants, jobs, nsf)
 * - Static CS research area hubs (/areas/<slug>/)
 *
 * School pages (/schools/<slug>/), submission forms, and stats stay noindex so Googlebot's
 * crawl budget stays focused on the 33 high-value canonical pages.
 *
 * Regenerate when research areas change:
 *   npm run sitemap
 */
import fs from 'node:fs/promises';
import { areaLabels, slugify } from '../src/shared.ts';

const ORIGIN = 'https://cspicks.roars.dev';
const OUTPUT = new URL('../public/sitemap.xml', import.meta.url);

const today = new Date().toISOString().slice(0, 10);
const xmlEscape = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const url = (loc, { changefreq = 'weekly', priority = '0.5' } = {}) => `  <url>
    <loc>${xmlEscape(loc)}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>${changefreq}</changefreq>
    <priority>${priority}</priority>
  </url>`;

const corePages = [
  url(`${ORIGIN}/`, { changefreq: 'daily', priority: '1.0' }),
  url(`${ORIGIN}/csconfs.html`, { changefreq: 'daily', priority: '0.8' }),
  url(`${ORIGIN}/grants.html`, { changefreq: 'weekly', priority: '0.8' }),
  url(`${ORIGIN}/jobs.html`, { changefreq: 'daily', priority: '0.8' }),
  url(`${ORIGIN}/nsf.html`, { changefreq: 'weekly', priority: '0.7' }),
  url(`${ORIGIN}/simulator.html`, { changefreq: 'weekly', priority: '0.6' }),
];

const areaPages = Object.values(areaLabels).map(name => {
  const slug = slugify(name);
  return url(`${ORIGIN}/areas/${slug}/`, { changefreq: 'weekly', priority: '0.8' });
});

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...corePages, ...areaPages].join('\n')}
</urlset>
`;

await fs.writeFile(OUTPUT, xml);
console.log(`Wrote ${corePages.length} core pages + ${areaPages.length} area pages to ${OUTPUT.pathname}`);
