import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('P0 Fix — authModal.js uses #forgot-submit-btn selector consistently', () => {
  const src = fs.readFileSync(new URL('../src/modules/authModal.js', import.meta.url), 'utf8');
  assert.ok(src.includes('id="forgot-submit-btn"'));
  assert.ok(src.includes("root.querySelector('#forgot-submit-btn')"));
  assert.equal(src.includes('#btn-forgot-submit'), false);
});

test('P0 Fix — activeInterview.js and demoInterview.js have a single unified onStateChange callback', () => {
  for (const rel of ['../src/modules/activeInterview.js', '../src/modules/demoInterview.js']) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    const matches = src.match(/onStateChange\s*:/g) || [];
    assert.equal(matches.length, 1, `${rel} should define onStateChange exactly once`);
    assert.ok(src.includes("state === 'LISTENING'"), `${rel} should handle LISTENING state`);
  }
});

test('P0 Fix — scoringEngine.js sends JWT or Demo session headers on /api/evaluate', () => {
  const src = fs.readFileSync(new URL('../src/modules/scoringEngine.js', import.meta.url), 'utf8');
  assert.ok(src.includes("headers['Authorization']"));
  assert.ok(src.includes("headers['X-Demo-Session-Id']"));
  assert.ok(src.includes("headers['X-Demo-Session-Token']"));
});

test('P0 Fix — feedbackReport.js and appLayout.js escape secondary dynamic HTML fields', () => {
  const reportSrc = fs.readFileSync(new URL('../src/modules/feedbackReport.js', import.meta.url), 'utf8');
  assert.ok(reportSrc.includes('escapeHtml(report.feedbackSummary)'));
  assert.ok(reportSrc.includes('escapeHtml(tip.action || tip)'));
  assert.ok(reportSrc.includes('escapeHtml(q)'));
  assert.ok(reportSrc.includes('escapeHtml(m)'));
  assert.ok(reportSrc.includes('escapeHtml(report.title'));

  const layoutSrc = fs.readFileSync(new URL('../src/modules/appLayout.js', import.meta.url), 'utf8');
  assert.ok(layoutSrc.includes('escapeHtml(series.title)'));
  assert.ok(layoutSrc.includes('escapeHtml(series.category)'));
  assert.ok(layoutSrc.includes('escapeHtml(series.level)'));
});
