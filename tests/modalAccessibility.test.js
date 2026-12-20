import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const readText = (relPath) => fs.readFileSync(path.join(rootDir, relPath), 'utf8');

test('authModal.js declares dialog semantics, aria-labelledby across all steps, and close-button label', () => {
  const src = readText('src/modules/authModal.js');
  assert.match(src, /role="dialog"\s+aria-modal="true"\s+aria-labelledby="auth-modal-title"/);
  assert.match(src, /id="close-auth-modal"\s+aria-label="Close authentication dialog"/);
  const titleIds = src.match(/id="auth-modal-title"/g) || [];
  assert.equal(titleIds.length, 5, 'Expected auth-modal-title on all 5 auth step headings');
});

test('authModal.js handles Escape, Tab/Shift+Tab focus trap, focus restoration, and listener cleanup', () => {
  const src = readText('src/modules/authModal.js');
  assert.match(src, /const triggerEl = document\.activeElement;/);
  assert.match(src, /document\.addEventListener\('keydown', handleKeydown\);/);
  assert.match(src, /document\.removeEventListener\('keydown', handleKeydown\);/);
  assert.match(src, /if \(e\.key === 'Escape'\)/);
  assert.match(src, /if \(e\.key === 'Tab'\)/);
  assert.match(src, /e\.shiftKey/);
  assert.match(src, /triggerEl && triggerEl\.isConnected && typeof triggerEl\.focus === 'function'/);
});

test('editProfileModal.js declares dialog semantics, aria-labelledby, close label, and nested Escape handling', () => {
  const src = readText('src/modules/editProfileModal.js');
  assert.match(src, /role="dialog"\s+aria-modal="true"\s+aria-labelledby="profile-modal-title"/);
  assert.match(src, /id="profile-modal-title"/);
  assert.match(src, /id="close-profile-modal"\s+aria-label="Close profile dialog"/);
  assert.match(src, /document\.addEventListener\('keydown', handleKeydown\);/);
  assert.match(src, /document\.removeEventListener\('keydown', handleKeydown\);/);
  assert.match(src, /if \(pendingGenerateConfirm\)[\s\S]*?pendingGenerateConfirm = false;/);
  assert.match(src, /root\.querySelector\('#btn-generate-avatar'\)/);
  assert.match(src, /triggerEl && triggerEl\.isConnected && typeof triggerEl\.focus === 'function'/);
});
