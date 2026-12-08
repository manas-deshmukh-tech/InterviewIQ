import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  renderTelemetryMetricsHTML,
  setTranscriptBoxState
} from '../src/modules/liveInterviewUI.js';

const rootDir = process.cwd();
const activeInterviewSrc = fs.readFileSync(
  path.join(rootDir, 'src/modules/activeInterview.js'),
  'utf8'
);
const demoInterviewSrc = fs.readFileSync(
  path.join(rootDir, 'src/modules/demoInterview.js'),
  'utf8'
);
const liveUiSrc = fs.readFileSync(
  path.join(rootDir, 'src/modules/liveInterviewUI.js'),
  'utf8'
);
const mainCss = fs.readFileSync(
  path.join(rootDir, 'src/styles/main.css'),
  'utf8'
);

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean;
  const num = parseInt(full, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255
  };
}

function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const normalize = (v) => {
    const srgb = v / 255;
    return srgb <= 0.03928
      ? srgb / 12.92
      : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * normalize(r) + 0.7152 * normalize(g) + 0.0722 * normalize(b);
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

test('▶ InterviewIQ — Active & Demo Live Interview Light Mode Design & Dark Mode Parity', async (t) => {
  await t.test('1. activeInterview.js & demoInterview.js both use shared semantic classes without dark/cyan inline overrides', () => {
    const requiredClasses = [
      'active-interview-role-title',
      'active-interview-timer-box',
      'active-interview-timer-label',
      'active-abort-btn',
      'active-interview-progress-track',
      'active-interviewer-card',
      'active-card-heading',
      'active-avatar-wave',
      'active-interviewer-name',
      'active-interviewer-title',
      'active-video-stream-card',
      'active-stream-status-pill',
      'active-stream-status-dot',
      'active-stream-status-text',
      'active-qnum-circle',
      'active-question-count-badge',
      'active-flow-pill',
      'active-flow-label',
      'active-question-title',
      'active-transcription-panel',
      'active-panel-kicker',
      'active-filler-badge',
      'active-transcript-content',
      'active-speaking-status',
      'active-actions-bar'
    ];

    for (const cls of requiredClasses) {
      assert.ok(
        activeInterviewSrc.includes(cls),
        `Expected "${cls}" in src/modules/activeInterview.js`
      );
      assert.ok(
        demoInterviewSrc.includes(cls),
        `Expected "${cls}" in src/modules/demoInterview.js`
      );
    }

    const metricClasses = [
      'active-metric-card',
      'active-metric-header',
      'active-metric-label',
      'active-metric-value',
      'active-metric-state',
      'active-metric-track',
      'active-metric-fill',
      'active-metric-footer'
    ];
    for (const cls of metricClasses) {
      assert.ok(liveUiSrc.includes(cls), `Expected "${cls}" in liveInterviewUI.js`);
    }

    const forbiddenPatterns = [
      'rgba(0,0,0,0.3)',
      'rgba(0,0,0,0.35)',
      'rgba(15,23,42,0.85)',
      'rgba(15,23,42,0.65)',
      'color: #fda4af',
      'color: #bae6fd',
      'color: #34d399',
      "transcriptBox.style.color = '#38bdf8'",
      'width: ${stabilityVal}%'
    ];

    const demoLiveInterviewSrc = demoInterviewSrc.slice(
      0,
      demoInterviewSrc.indexOf('function renderReport(')
    );
    for (const [label, src] of [
      ['activeInterview.js', activeInterviewSrc],
      ['demoInterview.js (live interview view)', demoLiveInterviewSrc]
    ]) {
      for (const bad of forbiddenPatterns) {
        assert.ok(
          !src.includes(bad),
          `Found regression-prone pattern "${bad}" in ${label}`
        );
      }
    }
  });

  await t.test('2. main.css implements blue/teal Light Mode palette and preserves Dark Mode + dark interviewer card', () => {
    const mainCssLower = mainCss.toLowerCase();
    const requiredRules = [
      'background: #eaf6fa;',
      'border: 1.5px solid #b8dde8;',
      'color: #244b5b;',
      'color: #123b4b;',
      'color: #1b4d5e;',
      'color: #526b78;',
      'background: #d1fae5;',
      'color: #047857;',
      'background: #ffe4e6;',
      'color: #be123c;',
      'background: #f4f9fc;',
      'border-color: #cbe0eb;',
      'background: #dceaf2;',
      '[data-theme="light"] .active-interviewer-card .active-card-heading',
      '[data-theme="light"] .active-actions-bar',
      '[data-theme="light"] .badge-cyan',
      '[data-theme="light"] .badge-emerald',
      '[data-theme="light"] .badge-purple',
      '[data-theme="light"] .badge-amber'
    ];

    for (const snippet of requiredRules) {
      assert.ok(
        mainCssLower.includes(snippet),
        `Expected CSS rule fragment "${snippet}" in src/styles/main.css`
      );
    }

    for (const tone of ['emerald', 'cyan', 'purple', 'amber', 'rose', 'muted']) {
      assert.ok(mainCss.includes(`.active-metric-value.is-tone-${tone}`));
      assert.ok(mainCss.includes(`[data-theme="light"] .active-metric-value.is-tone-${tone}`));
    }
  });

  await t.test('3. Runtime helpers strip inline cyan colors and render semantic metric cards', () => {
    const fakeEl = {
      className: 'active-transcript-content is-standby',
      style: { color: '#38bdf8', fontStyle: 'italic' },
      textContent: ''
    };

    setTranscriptBoxState(fakeEl, 'listening', 'Direct auto-listening active...');
    assert.equal(fakeEl.className, 'active-transcript-content is-listening');
    assert.equal(fakeEl.style.color, '');
    assert.equal(fakeEl.style.fontStyle, '');

    setTranscriptBoxState(fakeEl, 'live', 'Hello');
    assert.equal(fakeEl.className, 'active-transcript-content is-live-transcript');
    assert.equal(fakeEl.style.color, '');
    assert.equal(fakeEl.textContent, 'Hello');

    const metricsHtml = renderTelemetryMetricsHTML({
      faceDetected: true,
      detectionConfidence: 0.96,
      composureScore: 88,
      dominantState: 'Confident & Composed',
      dominantColor: '#10b981',
      eyeContactScore: 84,
      stabilityScore: 91,
      facePresencePct: 98
    });

    assert.ok(metricsHtml.includes('Face Verified (96%)'));
    assert.ok(metricsHtml.includes('is-tone-emerald'));
    assert.ok(metricsHtml.includes('is-tone-cyan'));
    assert.ok(metricsHtml.includes('is-tone-purple'));
    assert.ok(!metricsHtml.includes('rgba(0,0,0,0.35)'));
  });

  await t.test('4. Light Mode foreground/background color pairs exceed >= 4.5:1 WCAG AA contrast', () => {
    const pairs = [
      { label: 'Main live transcription text on #EAF6FA', fg: '#123B4B', bg: '#EAF6FA' },
      { label: 'SPOKEN TRANSCRIPTION heading on #EAF6FA', fg: '#244B5B', bg: '#EAF6FA' },
      { label: 'Listening prompt on #EAF6FA', fg: '#1B4D5E', bg: '#EAF6FA' },
      { label: 'Standby secondary text on #EAF6FA', fg: '#526B78', bg: '#EAF6FA' },
      { label: 'Auto-Listening emerald badge', fg: '#047857', bg: '#D1FAE5' },
      { label: 'Speaking Question cyan badge', fg: '#0369A1', bg: '#E0F2FE' },
      { label: 'Listening purple badge', fg: '#6D28D9', bg: '#F3E8FF' },
      { label: 'Adaptive follow-up amber badge', fg: '#92400E', bg: '#FEF3C7' },
      { label: '0 fillers rose badge', fg: '#BE123C', bg: '#FFE4E6' },
      { label: 'End Simulation button on rose tint', fg: '#BE123C', bg: '#FFF1F2' },
      { label: 'Metric card label on #F4F9FC', fg: '#244B5B', bg: '#F4F9FC' },
      { label: 'Face Verified emerald value on #F4F9FC', fg: '#047857', bg: '#F4F9FC' },
      { label: 'Eye Contact cyan value on #F4F9FC', fg: '#0369A1', bg: '#F4F9FC' },
      { label: 'Posture Stability purple value on #F4F9FC', fg: '#6D28D9', bg: '#F4F9FC' },
      { label: 'Movement warning amber value on #F4F9FC', fg: '#B45309', bg: '#F4F9FC' },
      { label: 'No Face rose value on #F4F9FC', fg: '#BE123C', bg: '#F4F9FC' },
      { label: 'Timer label on #EAF6FA', fg: '#244B5B', bg: '#EAF6FA' },
      { label: 'Interviewer white text on dark gradient', fg: '#FFFFFF', bg: '#0F172A' },
      { label: 'Interviewer subtitle on dark gradient', fg: '#CBD5E1', bg: '#0F172A' }
    ];

    for (const { label, fg, bg } of pairs) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `${label} (${fg} on ${bg}) contrast ratio ${ratio.toFixed(2)}:1 is below 4.5:1`
      );
    }
  });
});
