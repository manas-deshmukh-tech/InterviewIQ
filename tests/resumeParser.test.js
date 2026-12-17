import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectCareerTrackFromResume,
  parseResumeFile,
  analyzeResumeText,
} from '../src/modules/resumeParser.js';

test('Resume Parser — detects supported career tracks from multi-keyword resume context', () => {
  const py = detectCareerTrackFromResume('Built REST APIs using Python, FastAPI, SQLAlchemy, and Pytest.');
  assert.equal(py.matched, true);
  assert.equal(py.trackKey, 'Python');
  assert.equal(py.roleTitle, 'Python Developer');

  const fs = detectCareerTrackFromResume('Developed full stack web apps with React, Node.js, Express, and PostgreSQL.');
  assert.equal(fs.matched, true);
  assert.equal(fs.trackKey, 'Full Stack');

  const da = detectCareerTrackFromResume('Created executive KPI dashboards using SQL, Power BI, and Tableau.');
  assert.equal(da.matched, true);
  assert.equal(da.trackKey, 'Data Analyst');
});

test('Resume Parser — falls back to Other (General Fresher Interview) when no track matches or only 1 keyword appears', () => {
  const singleKw = detectCareerTrackFromResume('Managed retail store inventory and wrote one python script.');
  assert.equal(singleKw.matched, false);
  assert.equal(singleKw.trackKey, 'Other');
  assert.equal(singleKw.roleTitle, 'General Fresher Interview');
});

test('Resume Parser — rejects empty, unsupported, or unreadable files without fake fallback', async () => {
  await assert.rejects(
    () => parseResumeFile({ name: 'resume.exe', size: 100, text: async () => '' }),
    /Unsupported file format/
  );

  await assert.rejects(
    () => parseResumeFile({ name: 'empty.txt', size: 5, text: async () => 'hi' }),
    /Could not extract readable text/
  );
});

test('Resume Parser — analyzeResumeText grounds skills, projects, and detectedTrack', () => {
  const analysis = analyzeResumeText(
    'Skills: Python, FastAPI, Docker, PostgreSQL. Projects: Real-Time Fraud Detection Engine.',
    'candidate_cv.pdf'
  );
  assert.ok(analysis.skills.includes('Python'));
  assert.ok(analysis.generatedQuestions.length > 0);
  assert.equal(analysis.detectedTrack.trackKey, 'Python');
});
