import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const readText = (relPath) => fs.readFileSync(path.join(rootDir, relPath), 'utf8');

test('main.css keeps desktop interview-no-scroll lock with 100vh fallback and 100dvh support', () => {
  const css = readText('src/styles/main.css');
  assert.match(css, /body\.interview-no-scroll,\s*html\.interview-no-scroll\s*\{[\s\S]*?overflow:\s*hidden\s*!important;/);
  assert.match(css, /height:\s*100vh\s*!important;\s*height:\s*100dvh\s*!important;/);
  assert.match(css, /max-height:\s*100vh\s*!important;\s*max-height:\s*100dvh\s*!important;/);
});

test('main.css unlocks vertical scrolling on narrow and short viewports without horizontal overflow', () => {
  const css = readText('src/styles/main.css');
  const mediaMatch = css.match(/@media\s*\(max-width:\s*900px\),\s*\(max-height:\s*760px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(mediaMatch, 'Expected responsive @media (max-width: 900px), (max-height: 760px) block');
  const block = mediaMatch[1];

  assert.match(block, /overflow-y:\s*auto\s*!important;/);
  assert.match(block, /overflow-x:\s*hidden\s*!important;/);
  assert.match(block, /max-height:\s*none\s*!important;/);
  assert.match(block, /min-height:\s*100dvh\s*!important;/);
  assert.match(block, /\.demo-interview-viewport\s*\{[\s\S]*?height:\s*auto\s*!important;/);
  assert.match(block, /\.demo-interview-viewport\s*\{[\s\S]*?overflow-y:\s*visible\s*!important;/);
  assert.match(block, /#active-manual-input/);
  assert.match(block, /#demo-manual-input/);
  assert.match(block, /\.active-actions-bar/);
});

test('activeInterview.js and demoInterview.js both clean up interview-no-scroll on exit', () => {
  const active = readText('src/modules/activeInterview.js');
  const demo = readText('src/modules/demoInterview.js');

  assert.match(active, /document\.body\.classList\.add\('interview-no-scroll'\)/);
  assert.match(active, /document\.body\.classList\.remove\('interview-no-scroll'\)/);
  assert.match(active, /document\.documentElement\.classList\.remove\('interview-no-scroll'\)/);

  assert.match(demo, /document\.body\.classList\.remove\('interview-no-scroll'\)/);
  assert.match(demo, /document\.documentElement\.classList\.remove\('interview-no-scroll'\)/);
});
