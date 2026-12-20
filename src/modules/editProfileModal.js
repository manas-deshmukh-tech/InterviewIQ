import { authState } from './auth.js';
import { INTERVIEW_ROLES } from '../data/questionBank.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const DEFAULT_AVATAR_URL = 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150';
const AVATAR_BG_COLORS = ['0284c7', '4f46e5', '7c3aed', '0891b2', '059669', '2563eb'];
export const MAX_AVATAR_FILE_BYTES = 2 * 1024 * 1024;
export const ALLOWED_AVATAR_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const ALLOWED_AVATAR_EXTENSIONS = /\.(png|jpe?g|webp)$/i;

export const OTHER_CAREER_TRACK_VALUE = '__other__';
export const MAX_CAREER_TRACK_LENGTH = 100;
export const CAREER_TRACK_OPTIONS = INTERVIEW_ROLES
  .filter((role) => role.id !== 'custom_role')
  .map((role) => role.title);

export function resolveCareerTrackSelection(savedTrack) {
  const trimmed = String(savedTrack || '').trim();
  if (!trimmed) {
    return { selectedOption: '', customTrack: '', isCustom: false };
  }
  if (CAREER_TRACK_OPTIONS.includes(trimmed)) {
    return { selectedOption: trimmed, customTrack: '', isCustom: false };
  }
  return { selectedOption: OTHER_CAREER_TRACK_VALUE, customTrack: trimmed, isCustom: true };
}

export function resolveCareerTrackSubmitValue(selectedOption, customInputValue) {
  const optionVal = String(selectedOption || '').trim();
  if (optionVal === OTHER_CAREER_TRACK_VALUE) {
    const customVal = String(customInputValue || '').trim();
    if (!customVal) {
      return { valid: false, value: null, error: 'Please enter your target career track.' };
    }
    if (customVal.length > MAX_CAREER_TRACK_LENGTH) {
      return { valid: false, value: null, error: `Target career track must be ${MAX_CAREER_TRACK_LENGTH} characters or fewer.` };
    }
    return { valid: true, value: customVal, error: null };
  }

  if (!optionVal) {
    return { valid: true, value: null, error: null };
  }
  if (optionVal.length > MAX_CAREER_TRACK_LENGTH) {
    return { valid: false, value: null, error: `Target career track must be ${MAX_CAREER_TRACK_LENGTH} characters or fewer.` };
  }
  return { valid: true, value: optionVal, error: null };
}

export function validateAvatarFile(file) {
  if (!file) return { valid: false, error: 'No image file selected.' };
  const mime = String(file.type || '').toLowerCase();
  const name = String(file.name || '');
  const hasAllowedMime = mime ? ALLOWED_AVATAR_MIME_TYPES.has(mime) : ALLOWED_AVATAR_EXTENSIONS.test(name);
  if (!hasAllowedMime) {
    return { valid: false, error: 'Unsupported file type. Please upload a PNG, JPG, or WebP image.' };
  }
  if (typeof file.size === 'number' && file.size > MAX_AVATAR_FILE_BYTES) {
    return { valid: false, error: 'Selected image exceeds the 2 MB limit. Please choose a smaller file.' };
  }
  return { valid: true, error: null };
}

export function buildInitialsAvatarUrl(name, bgColor = '0284c7') {
  const safeName = String(name || '').trim() || 'Candidate';
  return `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(safeName)}&backgroundColor=${encodeURIComponent(bgColor)}`;
}

export function renderEditProfileModal(currentUser, onProfileUpdated, defaultTab = 'info') {
  const existing = document.getElementById('edit-profile-modal-root');
  if (existing) existing.remove();

  const triggerEl = document.activeElement;
  const root = document.createElement('div');
  root.id = 'edit-profile-modal-root';
  root.className = 'modal-overlay';

  let currentTab = defaultTab; // 'info' | 'edit' | 'manage'
  let selectedAvatar = currentUser.avatar || DEFAULT_AVATAR_URL;
  let avatarBgIdx = 0;
  let isGeneratingAvatar = false;
  let pendingGenerateConfirm = false;
  let emailVerificationPending = false;
  let pendingNewEmail = '';
  let isSendingEmail = false;
  let isVerifyingEmail = false;
  let resendCooldown = 0;
  let cooldownInterval = null;

  function cleanupCooldown() {
    if (cooldownInterval) {
      clearInterval(cooldownInterval);
      cooldownInterval = null;
    }
  }

  function startCooldown(seconds = 60) {
    cleanupCooldown();
    resendCooldown = seconds;
    cooldownInterval = setInterval(() => {
      resendCooldown -= 1;
      const resendBtn = root.querySelector('#btn-resend-email-otp');
      if (resendCooldown <= 0) {
        cleanupCooldown();
        resendCooldown = 0;
        if (resendBtn) {
          resendBtn.disabled = false;
          resendBtn.textContent = 'Resend Code';
        }
      } else if (resendBtn) {
        resendBtn.disabled = true;
        resendBtn.textContent = `Resend in ${resendCooldown}s`;
      }
    }, 1000);
  }

  function getFocusableElements() {
    return Array.from(
      root.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(el => el.style?.display !== 'none' && el.type !== 'hidden');
  }

  function closeModal() {
    if (typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', handleKeydown);
    }
    cleanupCooldown();
    root.remove();
    if (triggerEl && triggerEl.isConnected && typeof triggerEl.focus === 'function') {
      triggerEl.focus();
    }
  }

  function handleKeydown(e) {
    if (!root.isConnected) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (pendingGenerateConfirm) {
        pendingGenerateConfirm = false;
        render();
        const genBtn = root.querySelector('#btn-generate-avatar');
        if (genBtn && typeof genBtn.focus === 'function') genBtn.focus();
        return;
      }
      closeModal();
      return;
    }
    if (e.key === 'Tab') {
      const focusable = getFocusableElements();
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || !root.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !root.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', handleKeydown);
  }

  function render() {
    root.innerHTML = `
      <div class="modal-content glass-card" role="dialog" aria-modal="true" aria-labelledby="profile-modal-title" style="padding: 2.2rem; max-width: 600px; position: relative;">
        <!-- Header with Title & Top-Right Action Options -->
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.5rem; padding-bottom: 1rem; border-bottom: 1px solid var(--border-subtle); gap: 1rem; flex-wrap: wrap;">
          <div>
            <h2 id="profile-modal-title" style="font-size: 1.5rem; font-weight: 700; color: var(--text-main); margin: 0;">
              My Profile
            </h2>
            <p style="font-size: 0.82rem; color: var(--text-secondary); margin-top: 0.2rem; margin-bottom: 0;">
              Candidate account details, credentials & security
            </p>
          </div>

          <!-- Top-Right Actions: Edit Profile & Manage Account -->
          <div style="display: flex; align-items: center; gap: 0.6rem; margin-left: auto;">
            <button type="button" class="btn btn-sm ${currentTab === 'edit' ? 'btn-primary' : 'btn-secondary'}" id="tab-edit-profile" style="padding: 0.45rem 0.85rem; font-size: 0.85rem;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
              Edit Profile
            </button>
            <button type="button" class="btn btn-sm ${currentTab === 'manage' ? 'btn-primary' : 'btn-secondary'}" id="tab-manage-account" style="padding: 0.45rem 0.85rem; font-size: 0.85rem;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2a5 5 0 0 1 5 5v3h1a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h1V7a5 5 0 0 1 5-5z"></path></svg>
              Manage Account
            </button>
            <button type="button" id="close-profile-modal" aria-label="Close profile dialog" style="background: none; border: none; color: var(--text-muted); cursor: pointer; font-size: 1.4rem; padding: 0.2rem 0.4rem; line-height: 1; margin-left: 0.25rem;">✕</button>
          </div>
        </div>

        <div id="profile-modal-alert" style="display: none; padding: 0.75rem 1rem; border-radius: var(--radius-sm); margin-bottom: 1.2rem; font-size: 0.85rem;"></div>

        <!-- Tab Body -->
        <div id="profile-modal-body">
          ${renderTabContent()}
        </div>
      </div>
    `;

    bindTabEvents();
  }

  function renderTabContent() {
    const displayName = currentUser.name || (currentUser.email ? currentUser.email.split('@')[0] : 'Candidate');
    if (currentTab === 'info') {
      return `
        <div class="fade-in">
          <!-- User Summary Header -->
          <div class="profile-summary-card">
            <img src="${escapeHtml(currentUser.avatar || selectedAvatar)}" alt="${escapeHtml(displayName)}" class="profile-avatar-preview" style="width: 72px; height: 72px;" />
            <div class="profile-summary-meta">
              <div class="profile-summary-header">
                <h3 class="profile-summary-name">${escapeHtml(displayName)}</h3>
                <span class="role-pill ${escapeHtml(currentUser.role || 'Candidate')}">${escapeHtml(currentUser.role || 'Candidate')}</span>
              </div>
              <div class="profile-summary-email">${escapeHtml(currentUser.email || '')}</div>
              <div class="profile-summary-badges">
                <span class="badge badge-emerald profile-verified-badge">Verified Candidate</span>
              </div>
            </div>
          </div>

          <!-- Info Details Grid -->
          <div class="profile-info-grid">
            <div class="profile-info-item">
              <div class="label">Full Name</div>
              <div class="value">${escapeHtml(displayName)}</div>
            </div>
            <div class="profile-info-item">
              <div class="label">Email Address</div>
              <div class="value" style="font-size: 0.9rem; word-break: break-all;">${escapeHtml(currentUser.email)}</div>
            </div>
            <div class="profile-info-item">
              <div class="label">Target Career Track</div>
              <div class="value">${currentUser.targetRole ? escapeHtml(currentUser.targetRole) : 'Not set'}</div>
            </div>
            <div class="profile-info-item">
              <div class="label">Experience Level</div>
              <div class="value">${currentUser.level ? escapeHtml(currentUser.level) : 'Not set'}</div>
            </div>
          </div>
        </div>
      `;
    }

    const isUploadedPhoto = typeof selectedAvatar === 'string' && selectedAvatar.startsWith('data:image/');
    const trackState = resolveCareerTrackSelection(currentUser.targetRole);

    if (currentTab === 'edit') {
      return `
        <form id="edit-profile-form" class="fade-in">
          <!-- Profile Photo Section -->
          <div class="profile-avatar-wrapper">
            <img src="${escapeHtml(selectedAvatar)}" alt="${escapeHtml(currentUser.name || 'Candidate')}" id="profile-avatar-img" class="profile-avatar-preview" />
            <div class="profile-avatar-actions">
              <div style="font-size: 0.85rem; font-weight: 600; color: var(--text-main);">Profile Photo</div>
              <div class="profile-avatar-btn-row" style="display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center;">
                <label class="btn ${!isUploadedPhoto ? 'btn-primary' : 'btn-secondary'} btn-sm btn-upload-label" for="avatar-file-input" id="btn-upload-avatar-label" tabindex="0" role="button" aria-label="Upload custom profile photo">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
                  Upload Photo
                </label>
                <input type="file" id="avatar-file-input" accept="image/png,image/jpeg,image/webp" style="display: none;" />
                <button
                  type="button"
                  id="btn-generate-avatar"
                  class="btn btn-secondary btn-sm profile-generate-avatar-btn"
                  title="Generate a colorful initials avatar from your Full Name"
                  aria-label="Generate initials avatar"
                  ${isGeneratingAvatar ? 'disabled' : ''}
                  style="font-size: 0.78rem; padding: 0.45rem 0.85rem; display: inline-flex; align-items: center; gap: 0.35rem;"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8L12 3z"></path><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"></path></svg>
                  <span class="generate-avatar-label">${isGeneratingAvatar ? 'Generating...' : 'Generate Avatar'}</span>
                </button>
              </div>
              <div id="avatar-helper-text" style="font-size: 0.72rem; color: var(--text-muted);">Upload a PNG, JPG, or WebP photo (max 2 MB) or generate an initials avatar. Changes apply when you click Save Changes.</div>
              ${pendingGenerateConfirm && isUploadedPhoto ? `
                <div id="avatar-replace-confirm" class="profile-avatar-confirm" role="alertdialog" aria-live="polite">
                  <span>Replace your uploaded photo with a generated initials avatar?</span>
                  <div style="display: flex; gap: 0.4rem; flex-wrap: wrap;">
                    <button type="button" id="btn-confirm-generate-avatar" class="btn btn-primary btn-sm" style="font-size: 0.72rem; padding: 0.25rem 0.6rem;">Confirm Replace</button>
                    <button type="button" id="btn-cancel-generate-avatar" class="btn btn-secondary btn-sm" style="font-size: 0.72rem; padding: 0.25rem 0.6rem;">Keep Photo</button>
                  </div>
                </div>
              ` : ''}
            </div>
          </div>

          <div class="input-group">
            <label class="input-label" for="edit-profile-name">Full Name</label>
            <input type="text" id="edit-profile-name" class="input-text" value="${escapeHtml(currentUser.name || '')}" placeholder="e.g. John Doe" required />
          </div>

          <div class="input-group">
            <label class="input-label" for="edit-profile-target-role">Target Career Track</label>
            <select id="edit-profile-target-role" class="input-select">
              <option value="" ${!trackState.selectedOption ? 'selected' : ''}>Select your target career track</option>
              ${CAREER_TRACK_OPTIONS.map((track) => `
                <option value="${escapeHtml(track)}" ${trackState.selectedOption === track ? 'selected' : ''}>${escapeHtml(track)}</option>
              `).join('')}
              <option value="${OTHER_CAREER_TRACK_VALUE}" ${trackState.selectedOption === OTHER_CAREER_TRACK_VALUE ? 'selected' : ''}>Other</option>
            </select>
          </div>

          <div class="input-group" id="custom-target-role-group" style="display: ${trackState.isCustom ? 'flex' : 'none'};" aria-hidden="${trackState.isCustom ? 'false' : 'true'}">
            <label class="input-label" for="edit-profile-target-role-custom">Enter your target career track</label>
            <input
              type="text"
              id="edit-profile-target-role-custom"
              class="input-text"
              value="${escapeHtml(trackState.customTrack)}"
              placeholder="e.g. Cloud Solutions Architect"
              maxlength="${MAX_CAREER_TRACK_LENGTH}"
            />
          </div>

          <div class="input-group">
            <label class="input-label" for="edit-profile-level">Experience Level</label>
            <select id="edit-profile-level" class="input-select">
              <option value="" ${!currentUser.level ? 'selected' : ''}>Not set</option>
              <option value="Entry Level" ${currentUser.level === 'Entry Level' ? 'selected' : ''}>Entry Level (0-2 yrs)</option>
              <option value="Mid Level" ${currentUser.level === 'Mid Level' ? 'selected' : ''}>Mid Level (3-5 yrs)</option>
              <option value="Senior Level" ${currentUser.level === 'Senior Level' ? 'selected' : ''}>Senior Level (5+ yrs)</option>
              ${currentUser.level && !['Entry Level', 'Mid Level', 'Senior Level'].includes(currentUser.level)
                ? `<option value="${escapeHtml(currentUser.level)}" selected>${escapeHtml(currentUser.level)}</option>`
                : ''}
            </select>
          </div>

          <div style="display: flex; gap: 0.8rem; margin-top: 1.8rem;">
            <button type="button" id="btn-cancel-edit-profile" class="btn btn-secondary" style="flex: 1;">Cancel</button>
            <button type="submit" class="btn btn-primary" style="flex: 1;">Save Changes</button>
          </div>
        </form>
      `;
    }

    if (currentTab === 'manage') {
      return `
        <div class="fade-in">
          <!-- Change Password Card -->
          <div class="manage-account-card">
            <h3 style="font-size: 1rem; font-weight: 700; color: var(--text-main); margin-bottom: 0.3rem; display: flex; align-items: center; gap: 0.5rem;">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--primary-light)" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
              Change Password
            </h3>
            <p style="font-size: 0.78rem; color: var(--text-secondary); margin-bottom: 1rem;">
              Passwords are cryptographically secured using SHA-256. Minimum 6 characters required.
            </p>

            <form id="form-change-password">
              <div class="input-group" style="margin-bottom: 0.75rem;">
                <label class="input-label">Current Password</label>
                <input type="password" id="input-curr-pass" class="input-text" placeholder="••••••••" required />
              </div>
              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem;">
                <div class="input-group" style="margin-bottom: 0;">
                  <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.2rem;">
                    <label class="input-label" style="margin-bottom: 0;">New Password</label>
                    <span style="font-size: 0.7rem; color: var(--text-muted);">Min. 8 chars</span>
                  </div>
                  <input type="password" id="input-new-pass" class="input-text" placeholder="••••••••••••" required />
                </div>
                <div class="input-group" style="margin-bottom: 0;">
                  <label class="input-label" style="margin-bottom: 0.2rem;">Confirm New Password</label>
                  <input type="password" id="input-confirm-pass" class="input-text" placeholder="••••••••••••" required />
                </div>
              </div>
              <button type="submit" class="btn btn-primary btn-sm" style="margin-top: 1rem;">
                Update Password
              </button>
            </form>
          </div>

          <!-- Change & Verify Email Card -->
          <div class="manage-account-card">
            <h3 style="font-size: 1rem; font-weight: 700; color: var(--text-main); margin-bottom: 0.3rem; display: flex; align-items: center; gap: 0.5rem;">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--secondary)" stroke-width="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path><polyline points="22,6 12,13 2,6"></polyline></svg>
              Change & Verify Email
            </h3>
            <p style="font-size: 0.78rem; color: var(--text-secondary); margin-bottom: 1rem;">
              Current Email: <strong style="color: var(--text-main);">${escapeHtml(currentUser.email)}</strong>
            </p>

            ${!emailVerificationPending ? `
              <form id="form-request-email">
                <div class="input-group" style="margin-bottom: 0.75rem;">
                  <label class="input-label" for="input-new-email">New Email Address</label>
                  <input type="email" id="input-new-email" class="input-text" placeholder="new.email@university.edu" required ${isSendingEmail ? 'disabled' : ''} />
                </div>
                <button type="submit" id="btn-request-email-submit" class="btn btn-secondary btn-sm" ${isSendingEmail ? 'disabled' : ''}>
                  ${isSendingEmail ? 'Sending Verification Code...' : 'Send Verification Code'}
                </button>
              </form>
            ` : `
              <div style="background: rgba(6,182,212,0.08); border: 1px solid rgba(6,182,212,0.25); border-radius: var(--radius-sm); padding: 0.85rem; margin-bottom: 1rem;">
                <div style="font-size: 0.82rem; color: var(--text-main); font-weight: 600; margin-bottom: 0.25rem; display: flex; align-items: center; gap: 0.4rem;">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--secondary)" stroke-width="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path><polyline points="22,6 12,13 2,6"></polyline></svg>
                  Verification Code Dispatched
                </div>
                <p style="font-size: 0.78rem; color: var(--text-secondary); margin: 0; line-height: 1.4;">
                  A genuine 6-digit verification code has been dispatched via Gmail to <strong style="color: var(--secondary);">${escapeHtml(pendingNewEmail)}</strong>. Code expires in 10 minutes.
                </p>
              </div>

              <form id="form-verify-email">
                <div class="input-group" style="margin-bottom: 0.75rem;">
                  <label class="input-label" for="input-email-otp">Enter 6-Digit Code</label>
                  <input type="text" id="input-email-otp" class="input-text" maxlength="6" pattern="[0-9]{6}" inputmode="numeric" placeholder="••••••" style="font-family: var(--font-mono); letter-spacing: 0.25em; text-align: center;" required ${isVerifyingEmail ? 'disabled' : ''} />
                </div>
                <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
                  <button type="submit" id="btn-verify-email-submit" class="btn btn-primary btn-sm" ${isVerifyingEmail ? 'disabled' : ''}>
                    ${isVerifyingEmail ? 'Verifying...' : 'Verify & Update Email'}
                  </button>
                  <button type="button" id="btn-resend-email-otp" class="btn btn-secondary btn-sm" ${resendCooldown > 0 || isSendingEmail ? 'disabled' : ''}>
                    ${resendCooldown > 0 ? `Resend Code (${resendCooldown}s)` : 'Resend Code'}
                  </button>
                  <button type="button" id="btn-cancel-email-change" class="btn btn-secondary btn-sm" ${isVerifyingEmail ? 'disabled' : ''}>Cancel</button>
                </div>
              </form>
            `}
          </div>

          <div style="display: flex; justify-content: flex-end; margin-top: 1rem;">
            <button type="button" id="btn-back-to-info" class="btn btn-secondary btn-sm">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
              Back to Profile Info
            </button>
          </div>
        </div>
      `;
    }
  }

  function showAlert(message, type = 'error') {
    const alertBox = root.querySelector('#profile-modal-alert');
    if (!alertBox) return;
    alertBox.textContent = message;
    alertBox.style.display = 'block';
    if (type === 'success') {
      alertBox.style.background = 'rgba(52, 211, 153, 0.15)';
      alertBox.style.border = '1px solid rgba(52, 211, 153, 0.3)';
      alertBox.style.color = '#34d399';
    } else {
      alertBox.style.background = 'rgba(239, 68, 68, 0.15)';
      alertBox.style.border = '1px solid rgba(239, 68, 68, 0.3)';
      alertBox.style.color = '#f87171';
    }
  }

  function bindTabEvents() {
    const closeBtn = root.querySelector('#close-profile-modal');
    const close = () => closeModal();
    if (closeBtn) closeBtn.addEventListener('click', close);
    root.addEventListener('click', (e) => {
      if (e.target === root) close();
    });

    const tabEdit = root.querySelector('#tab-edit-profile');
    const tabManage = root.querySelector('#tab-manage-account');

    if (tabEdit) {
      tabEdit.addEventListener('click', () => {
        if (currentTab === 'edit') {
          selectedAvatar = currentUser.avatar || DEFAULT_AVATAR_URL;
          pendingGenerateConfirm = false;
          currentTab = 'info';
        } else {
          pendingGenerateConfirm = false;
          currentTab = 'edit';
        }
        render();
      });
    }
    if (tabManage) {
      tabManage.addEventListener('click', () => {
        selectedAvatar = currentUser.avatar || DEFAULT_AVATAR_URL;
        pendingGenerateConfirm = false;
        currentTab = currentTab === 'manage' ? 'info' : 'manage';
        render();
      });
    }

    // Edit Profile Tab Handlers
    if (currentTab === 'edit') {
      const form = root.querySelector('#edit-profile-form');
      const fileInput = root.querySelector('#avatar-file-input');
      const uploadLabel = root.querySelector('#btn-upload-avatar-label');
      const avatarImg = root.querySelector('#profile-avatar-img');
      const generateAvatarBtn = root.querySelector('#btn-generate-avatar');
      const confirmGenerateBtn = root.querySelector('#btn-confirm-generate-avatar');
      const cancelGenerateBtn = root.querySelector('#btn-cancel-generate-avatar');
      const cancelBtn = root.querySelector('#btn-cancel-edit-profile');
      const targetRoleSelect = root.querySelector('#edit-profile-target-role');
      const customTargetRoleGroup = root.querySelector('#custom-target-role-group');
      const customTargetRoleInput = root.querySelector('#edit-profile-target-role-custom');

      if (targetRoleSelect && customTargetRoleGroup) {
        targetRoleSelect.addEventListener('change', () => {
          const isOther = targetRoleSelect.value === OTHER_CAREER_TRACK_VALUE;
          customTargetRoleGroup.style.display = isOther ? 'flex' : 'none';
          customTargetRoleGroup.hidden = !isOther;
          customTargetRoleGroup.setAttribute('aria-hidden', isOther ? 'false' : 'true');
          if (isOther && customTargetRoleInput && typeof customTargetRoleInput.focus === 'function') {
            customTargetRoleInput.focus();
          }
        });
      }

      if (cancelBtn) {
        cancelBtn.addEventListener('click', () => {
          selectedAvatar = currentUser.avatar || DEFAULT_AVATAR_URL;
          pendingGenerateConfirm = false;
          currentTab = 'info';
          render();
        });
      }

      if (uploadLabel && fileInput) {
        uploadLabel.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (typeof fileInput.click === 'function') fileInput.click();
          }
        });
      }

      if (fileInput) {
        fileInput.addEventListener('change', (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          const validation = validateAvatarFile(file);
          if (!validation.valid) {
            fileInput.value = '';
            showAlert(validation.error);
            return;
          }
          const reader = new FileReader();
          reader.onload = (event) => {
            const result = String(event.target?.result || '');
            if (!/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(result)) {
              fileInput.value = '';
              showAlert('Unsupported image encoding. Please choose a valid PNG, JPG, or WebP file.');
              return;
            }
            selectedAvatar = result;
            pendingGenerateConfirm = false;
            if (avatarImg) avatarImg.src = selectedAvatar;
            const confirmBox = root.querySelector('#avatar-replace-confirm');
            if (confirmBox) confirmBox.remove();
          };
          reader.onerror = () => {
            fileInput.value = '';
            showAlert('Could not read the selected image file. Please try again.');
          };
          reader.readAsDataURL(file);
        });
      }

      const executeGenerateAvatar = () => {
        const nameInput = root.querySelector('#edit-profile-name');
        const nameVal = (nameInput ? nameInput.value.trim() : '') || currentUser.name || 'Candidate';
        let color = AVATAR_BG_COLORS[avatarBgIdx % AVATAR_BG_COLORS.length];
        avatarBgIdx += 1;
        let nextUrl = buildInitialsAvatarUrl(nameVal, color);
        if (nextUrl === selectedAvatar) {
          color = AVATAR_BG_COLORS[avatarBgIdx % AVATAR_BG_COLORS.length];
          avatarBgIdx += 1;
          nextUrl = buildInitialsAvatarUrl(nameVal, color);
        }

        const setGenerateBtnLoading = (loading) => {
          isGeneratingAvatar = loading;
          if (generateAvatarBtn) {
            generateAvatarBtn.disabled = loading;
            const labelSpan = generateAvatarBtn.querySelector('.generate-avatar-label');
            if (labelSpan) labelSpan.textContent = loading ? 'Generating...' : 'Generate Avatar';
          }
        };

        const applyGenerated = (url) => {
          selectedAvatar = url;
          pendingGenerateConfirm = false;
          setGenerateBtnLoading(false);
          if (avatarImg) avatarImg.src = selectedAvatar;
          const confirmBox = root.querySelector('#avatar-replace-confirm');
          if (confirmBox) confirmBox.remove();
        };

        if (typeof Image === 'function') {
          setGenerateBtnLoading(true);
          const loader = new Image();
          let settled = false;
          const finishError = () => {
            if (settled) return;
            settled = true;
            setGenerateBtnLoading(false);
            pendingGenerateConfirm = false;
            const confirmBox = root.querySelector('#avatar-replace-confirm');
            if (confirmBox) confirmBox.remove();
            showAlert('Could not generate initials avatar right now. Please check your internet connection or upload a photo.');
          };
          const timer = setTimeout(finishError, 6000);
          loader.onload = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            applyGenerated(nextUrl);
          };
          loader.onerror = () => {
            clearTimeout(timer);
            finishError();
          };
          loader.src = nextUrl;
        } else {
          applyGenerated(nextUrl);
        }
      };

      if (generateAvatarBtn) {
        generateAvatarBtn.addEventListener('click', () => {
          if (isGeneratingAvatar) return;
          if (typeof selectedAvatar === 'string' && selectedAvatar.startsWith('data:image/') && !pendingGenerateConfirm) {
            pendingGenerateConfirm = true;
            render();
            return;
          }
          executeGenerateAvatar();
        });
      }

      if (confirmGenerateBtn) {
        confirmGenerateBtn.addEventListener('click', () => {
          executeGenerateAvatar();
        });
      }

      if (cancelGenerateBtn) {
        cancelGenerateBtn.addEventListener('click', () => {
          pendingGenerateConfirm = false;
          render();
        });
      }

      if (form) {
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const newName = root.querySelector('#edit-profile-name').value.trim();
          const selectedTrackOption = root.querySelector('#edit-profile-target-role')?.value ?? '';
          const customTrackValue = root.querySelector('#edit-profile-target-role-custom')?.value ?? '';
          const trackResolution = resolveCareerTrackSubmitValue(selectedTrackOption, customTrackValue);
          const newLevel = root.querySelector('#edit-profile-level').value.trim() || null;

          if (!newName) {
            showAlert('Full Name is required.');
            return;
          }

          if (!trackResolution.valid) {
            showAlert(trackResolution.error);
            const customInput = root.querySelector('#edit-profile-target-role-custom');
            if (customInput && typeof customInput.focus === 'function') {
              customInput.focus();
            }
            return;
          }
          const newTargetRole = trackResolution.value;

          try {
            const updated = await authState.updateUser(currentUser.id, {
              name: newName,
              targetRole: newTargetRole,
              level: newLevel,
              avatar: selectedAvatar
            });

            currentUser = updated;
            if (typeof onProfileUpdated === 'function') {
              onProfileUpdated(updated);
            }
            currentTab = 'info';
            render();
            showAlert('Profile updated successfully!', 'success');
          } catch (err) {
            showAlert(err.message || 'Error updating profile.');
          }
        });
      }
    }

    // Manage Account Tab Handlers
    if (currentTab === 'manage') {
      const passForm = root.querySelector('#form-change-password');
      if (passForm) {
        passForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const curr = root.querySelector('#input-curr-pass').value;
          const next = root.querySelector('#input-new-pass').value;
          const confirm = root.querySelector('#input-confirm-pass').value;

          if (!next || !next.trim()) {
            showAlert('New password cannot be empty or contain only whitespace.');
            return;
          }
          if (next.length < 8) {
            showAlert('New password must be at least 8 characters long.');
            return;
          }
          if (next.length > 128) {
            showAlert('New password cannot exceed 128 characters.');
            return;
          }
          if (next !== confirm) {
            showAlert('New password and confirmation do not match.');
            return;
          }

          try {
            await authState.changePassword(currentUser.id, curr, next);
            passForm.reset();
            showAlert('Password changed successfully!', 'success');
          } catch (err) {
            showAlert(err.message || 'Failed to update password.');
          }
        });
      }

      const reqEmailForm = root.querySelector('#form-request-email');
      if (reqEmailForm) {
        reqEmailForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const emailInput = root.querySelector('#input-new-email');
          const newEmail = emailInput ? emailInput.value.trim() : '';
          if (!newEmail || newEmail.toLowerCase() === currentUser.email.toLowerCase()) {
            showAlert('Please enter a different email address from your current one.');
            return;
          }

          isSendingEmail = true;
          render();

          try {
            await authState.requestEmailChange(currentUser.id, newEmail);
            pendingNewEmail = newEmail;
            emailVerificationPending = true;
            isSendingEmail = false;
            startCooldown(60);
            render();
            showAlert(`Verification code dispatched to ${newEmail}. Please check your inbox.`, 'success');
          } catch (err) {
            isSendingEmail = false;
            render();
            showAlert(err.message || 'Failed to dispatch verification code.');
          }
        });
      }

      const resendEmailBtn = root.querySelector('#btn-resend-email-otp');
      if (resendEmailBtn) {
        resendEmailBtn.addEventListener('click', async () => {
          if (resendCooldown > 0 || isSendingEmail) return;
          isSendingEmail = true;
          render();
          try {
            await authState.requestEmailChange(currentUser.id, pendingNewEmail);
            isSendingEmail = false;
            startCooldown(60);
            render();
            showAlert(`A fresh verification code has been dispatched to ${pendingNewEmail}.`, 'success');
          } catch (err) {
            isSendingEmail = false;
            render();
            showAlert(err.message || 'Failed to resend verification code.');
          }
        });
      }

      const verifyEmailForm = root.querySelector('#form-verify-email');
      if (verifyEmailForm) {
        verifyEmailForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const otpInput = root.querySelector('#input-email-otp');
          const otp = otpInput ? otpInput.value.trim() : '';
          if (!otp || otp.length !== 6) {
            showAlert('Please enter the full 6-digit verification code.');
            return;
          }

          isVerifyingEmail = true;
          render();

          try {
            const updated = await authState.verifyNewEmail(currentUser.id, otp);
            currentUser = updated;
            emailVerificationPending = false;
            isVerifyingEmail = false;
            cleanupCooldown();
            resendCooldown = 0;
            if (typeof onProfileUpdated === 'function') {
              onProfileUpdated(updated);
            }
            render();
            showAlert(`Email address successfully updated to ${updated.email}!`, 'success');
          } catch (err) {
            isVerifyingEmail = false;
            render();
            showAlert(err.message || 'Failed to verify email address.');
          }
        });

        const cancelEmailBtn = root.querySelector('#btn-cancel-email-change');
        if (cancelEmailBtn) {
          cancelEmailBtn.addEventListener('click', () => {
            emailVerificationPending = false;
            isSendingEmail = false;
            isVerifyingEmail = false;
            cleanupCooldown();
            resendCooldown = 0;
            render();
          });
        }
      }

      const backToInfoBtn = root.querySelector('#btn-back-to-info');
      if (backToInfoBtn) {
        backToInfoBtn.addEventListener('click', () => {
          currentTab = 'info';
          render();
        });
      }
    }
  }

  document.body.appendChild(root);
  render();
}
