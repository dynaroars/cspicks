import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const UPSTREAM_BASE = 'https://raw.githubusercontent.com/emeryberger/CSrankings/gh-pages';
const REQUIRED_FILES = ['csrankings.csv', 'generated-author-info.csv', 'institutions.csv'];
const OPTIONAL_FILES = ['turing.csv', 'acm-fellows.csv', 'countries.csv', 'dblp-aliases.csv', 'name-changes.csv'];

const outDir = resolve(process.cwd(), 'dist/csrankings');
await mkdir(outDir, { recursive: true });

async function fetchWithRetry(url, attempts = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url);
      const retryable = response.status >= 500 || response.status === 429;
      if (response.ok || !retryable || attempt >= attempts) return response;
    } catch (error) {
      if (attempt >= attempts) throw error;
    }
    await new Promise(r => setTimeout(r, 500 * 2 ** (attempt - 1)));
  }
}

async function download(filename, required) {
  const url = `${UPSTREAM_BASE}/${filename}`;
  const response = await fetchWithRetry(url);
  if (!response.ok) {
    if (required) throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
    console.warn(`Optional CSRankings mirror file skipped (${response.status}): ${filename}`);
    return;
  }
  const text = await response.text();
  await writeFile(resolve(outDir, filename), text, 'utf8');
  console.log(`Mirrored ${filename} (${(Buffer.byteLength(text, 'utf8') / 1024).toFixed(1)} KB)`);
}

await Promise.all([
  ...REQUIRED_FILES.map(file => download(file, true)),
  ...OPTIONAL_FILES.map(file => download(file, false)),
]);

// Inject same-origin preloads into dist/index.html so the two largest CSVs start
// downloading immediately in parallel with JS/CSS on production page loads.
const indexPath = resolve(process.cwd(), 'dist/index.html');
const html = await readFile(indexPath, 'utf8');
const preloads = [
  '  <link rel="preload" as="fetch" href="/csrankings/csrankings.csv" crossorigin>',
  '  <link rel="preload" as="fetch" href="/csrankings/generated-author-info.csv" crossorigin>',
].join('\n');

if (!html.includes('/csrankings/generated-author-info.csv')) {
  const updated = html.replace('</head>', `${preloads}\n</head>`);
  await writeFile(indexPath, updated, 'utf8');
  console.log('Injected /csrankings/ preload hints into dist/index.html');
}
