import test from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(String(key), String(value)),
    removeItem: (key) => store.delete(String(key)),
    clear: () => store.clear()
  };
}

const {
  isMediaStreamLive,
  describeCameraError,
  acquireWebcamStream,
  attachVideoStreamToElement,
  stopAndClearMediaStream
} = await import('../src/modules/liveInterviewUI.js');

const { renderDemoInterview } = await import('../src/modules/demoInterview.js');

function createClassListStub() {
  const classes = new Set();
  return {
    add: (...items) => items.forEach((c) => classes.add(c)),
    remove: (...items) => items.forEach((c) => classes.delete(c)),
    contains: (c) => classes.has(c)
  };
}

function createFakeDemoEnv() {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const origUtt = globalThis.SpeechSynthesisUtterance;
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  const headNodes = new Map();
  const bodyChildren = [];

  function makeElement(tag = 'DIV', id = '') {
    const children = [];
    const handlers = {};
    const node = {
      tagName: tag.toUpperCase(),
      id,
      innerHTML: '',
      _textContent: '',
      get textContent() {
        return this._textContent;
      },
      set textContent(v) {
        this._textContent = String(v ?? '');
      },
      value: '',
      className: '',
      style: {},
      classList: createClassListStub(),
      muted: false,
      autoplay: false,
      playsInline: false,
      srcObject: null,
      videoWidth: 0,
      videoHeight: 0,
      paused: true,
      readyState: 0,
      children,
      appendChild(child) {
        children.push(child);
        if (child) child.parentNode = node;
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
      },
      setAttribute() {},
      addEventListener(type, fn) {
        if (!handlers[type]) handlers[type] = [];
        handlers[type].push(fn);
      },
      removeEventListener(type, fn) {
        if (!handlers[type]) return;
        handlers[type] = handlers[type].filter((f) => f !== fn);
      },
      dispatch(type, ev = {}) {
        (handlers[type] || []).forEach((fn) => fn(ev));
      },
      click() {
        this.dispatch('click', { target: this });
      },
      focus() {},
      getContext: () => ({
        drawImage() {},
        getImageData: () => ({ data: new Uint8ClampedArray(64 * 48 * 4) })
      }),
      play: () => {
        node.paused = false;
        return Promise.resolve();
      },
      querySelector(sel) {
        return findSelector(node, sel);
      },
      querySelectorAll() {
        return [];
      }
    };
    return node;
  }

  function findSelector(root, sel) {
    if (!root) return null;
    if (sel.startsWith('#')) {
      const targetId = sel.slice(1);
      if (root.id === targetId) return root;
      for (const ch of root.children || []) {
        const found = findSelector(ch, sel);
        if (found) return found;
      }
    }
    return null;
  }

  const bodyEl = {
    classList: createClassListStub(),
    appendChild(child) {
      bodyChildren.push(child);
      if (child) child.parentNode = bodyEl;
      return child;
    },
    removeChild(child) {
      const idx = bodyChildren.indexOf(child);
      if (idx >= 0) bodyChildren.splice(idx, 1);
    },
    querySelector(sel) {
      for (const ch of bodyChildren) {
        const f = findSelector(ch, sel);
        if (f) return f;
      }
      return null;
    }
  };

  globalThis.document = {
    hidden: false,
    visibilityState: 'visible',
    getElementById: (id) => headNodes.get(id) || bodyEl.querySelector(`#${id}`) || null,
    createElement: (tag) => makeElement(tag),
    head: {
      appendChild: (node) => {
        if (node?.id) headNodes.set(node.id, node);
      }
    },
    body: bodyEl,
    documentElement: { classList: createClassListStub() },
    addEventListener() {},
    removeEventListener() {}
  };

  globalThis.SpeechSynthesisUtterance = function SpeechSynthesisUtterance(text) {
    this.text = text;
    this.voice = null;
  };
  globalThis.window = {
    speechSynthesis: {
      getVoices: () => [{ name: 'Google US English', lang: 'en-US' }],
      cancel: () => {},
      speak: (utt) => {
        setTimeout(() => {
          if (typeof utt.onstart === 'function') utt.onstart();
          if (typeof utt.onend === 'function') utt.onend();
        }, 5);
      }
    },
    addEventListener() {},
    removeEventListener() {}
  };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};

  function createContainerStub() {
    const els = new Map();
    const idMap = [
      '#demo-start-btn',
      '#demo-back-btn',
      '#demo-replay-btn',
      '#demo-end-btn',
      '#btn-mode-auto',
      '#btn-mode-manual',
      '#demo-webcam-box',
      '#demo-webcam-video',
      '#demo-webcam-fallback',
      '#demo-webcam-fallback-title',
      '#demo-webcam-fallback-detail',
      '#demo-retry-cam-btn',
      '#demo-video-metrics',
      '#demo-mic-status-pill',
      '#demo-speech-warning',
      '#demo-transcript-box',
      '#demo-actions-container',
      '#demo-manual-input',
      '#demo-edit-transcript-btn',
      '#demo-speech-lang',
      '#demo-filler-count',
      '#demo-focus-status-pill',
      '#demo-timer'
    ];
    function seedNodes() {
      els.clear();
      idMap.forEach((sel) => {
        const el = makeElement('DIV', sel.slice(1));
        els.set(sel, el);
      });
      // Wire fallback children cleanly
      const fallback = els.get('#demo-webcam-fallback');
      fallback.appendChild(els.get('#demo-webcam-fallback-title'));
      fallback.appendChild(els.get('#demo-webcam-fallback-detail'));
      fallback.appendChild(els.get('#demo-retry-cam-btn'));
      els.get('#demo-webcam-box').appendChild(els.get('#demo-webcam-video'));
      els.get('#demo-webcam-box').appendChild(fallback);
    }
    seedNodes();

    let html = '';
    return {
      get innerHTML() {
        return html;
      },
      set innerHTML(val) {
        html = String(val);
        seedNodes();
      },
      querySelector(sel) {
        if (els.has(sel)) return els.get(sel);
        if (sel.startsWith('#')) {
          const el = makeElement('DIV', sel.slice(1));
          els.set(sel, el);
          return el;
        }
        if (sel === '.avatar-live-status-badge' || sel === '.avatar-glow-ring' || sel === '.avatar-frame-wrapper') {
          if (!els.has(sel)) els.set(sel, makeElement('DIV'));
          return els.get(sel);
        }
        return null;
      },
      querySelectorAll() {
        return [];
      }
    };
  }

  return {
    createContainerStub,
    bodyEl,
    restore() {
      globalThis.document = origDoc;
      globalThis.window = origWin;
      if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
      globalThis.SpeechSynthesisUtterance = origUtt;
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  };
}

test('InterviewIQ — Media Helpers, Free Demo Camera Init, Voice Failure Sync & Cleanup', async (t) => {
  await t.test('1. acquireWebcamStream falls back cleanly on OverconstrainedError and validates availability', async () => {
    await assert.rejects(
      () => acquireWebcamStream({ navigatorObj: {} }),
      (err) => err.name === 'MediaDevicesUnsupportedError'
    );

    const calls = [];
    const fakeStream = { active: true, getVideoTracks: () => [{ readyState: 'live', stop() {} }], getTracks: () => [{ stop() {} }] };
    const stream = await acquireWebcamStream({
      navigatorObj: {
        mediaDevices: {
          async getUserMedia(constraints) {
            calls.push(constraints);
            if (calls.length === 1) {
              const err = new Error('Constraint unsupported');
              err.name = 'OverconstrainedError';
              throw err;
            }
            return fakeStream;
          }
        }
      }
    });
    assert.equal(stream, fakeStream);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { video: true, audio: false });
  });

  await t.test('2. isMediaStreamLive, describeCameraError, attachVideoStreamToElement & stopAndClearMediaStream', () => {
    assert.equal(isMediaStreamLive(null), false);
    assert.equal(isMediaStreamLive({ active: false, getVideoTracks: () => [{ readyState: 'live' }] }), false);
    assert.equal(isMediaStreamLive({ active: true, getVideoTracks: () => [{ readyState: 'ended' }] }), false);
    assert.equal(isMediaStreamLive({ active: true, getVideoTracks: () => [{ readyState: 'live' }] }), true);

    assert.equal(describeCameraError({ name: 'NotAllowedError' }, { mediaDevices: { getUserMedia() {} } }).title, 'Camera permission blocked');
    assert.equal(describeCameraError({ name: 'NotFoundError' }, { mediaDevices: { getUserMedia() {} } }).title, 'No camera detected');
    assert.equal(describeCameraError({ name: 'NotReadableError' }, { mediaDevices: { getUserMedia() {} } }).title, 'Camera in use or busy');

    const videoEl = { style: { display: 'none' }, srcObject: null, readyState: 0, videoWidth: 0, play: () => Promise.resolve(), addEventListener() {} };
    const fallbackEl = { style: { display: 'flex' } };
    let stopped = false;
    const stream = {
      active: true,
      getTracks: () => [{ readyState: 'live', stop: () => { stopped = true; } }]
    };

    attachVideoStreamToElement(videoEl, stream, fallbackEl);
    assert.equal(videoEl.style.display, 'block');
    assert.equal(fallbackEl.style.display, 'none');
    assert.equal(videoEl.srcObject, stream);

    stopAndClearMediaStream(stream, videoEl);
    assert.equal(stopped, true);
    assert.equal(videoEl.srcObject, null);
  });

  await t.test('3. Free Demo issues single getUserMedia video call (no double race), shows Camera Offline on error, recovers on Retry & releases tracks on cleanup', async (subT) => {
    const env = createFakeDemoEnv();
    let session = null;
    subT.after(() => {
      try { if (session) session.cleanup(); } catch {}
      env.restore();
    });

    let videoCalls = 0;
    let shouldAllowCamera = false;
    let videoTrackStopped = false;

    Object.defineProperty(globalThis, 'navigator', {
      value: {
        language: 'en-IN',
        languages: ['en-IN'],
        mediaDevices: {
          async getUserMedia(constraints) {
            if (constraints.video) {
              videoCalls++;
              await new Promise((r) => setTimeout(r, 15));
              if (!shouldAllowCamera) {
                const err = new Error('Permission denied');
                err.name = 'NotAllowedError';
                throw err;
              }
              return {
                active: true,
                getVideoTracks: () => [{ readyState: 'live', stop: () => { videoTrackStopped = true; } }],
                getTracks: () => [{ readyState: 'live', stop: () => { videoTrackStopped = true; } }]
              };
            }
            const micErr = new Error('Mic blocked');
            micErr.name = 'NotAllowedError';
            throw micErr;
          }
        }
      },
      configurable: true
    });

    const container = env.createContainerStub();
    session = renderDemoInterview(container, () => {}, () => {}, {
      fetchFn: async () => ({ ok: true, json: async () => ({ success: false }) })
    });

    // Click Start Free Demo
    container.querySelector('#demo-start-btn').click();
    await new Promise((r) => setTimeout(r, 40));

    // Critically: must have called getUserMedia({ video }) ONLY ONCE (not twice!)
    assert.equal(videoCalls, 1);

    // Fallback visible + telemetry reports Camera Offline (never false No Face Detected)
    assert.equal(container.querySelector('#demo-webcam-video').style.display, 'none');
    assert.equal(container.querySelector('#demo-webcam-fallback').style.display, 'flex');
    assert.equal(container.querySelector('#demo-webcam-fallback-title').textContent, 'Camera permission blocked');
    assert.ok(container.querySelector('#demo-video-metrics').innerHTML.includes('Camera Offline'));
    assert.equal(container.querySelector('#demo-video-metrics').innerHTML.includes('No Face Detected'), false);

    // Wait for 500ms introSpeechTimer + TTS (~5ms) -> Auto-Listen attempts startRecording -> SpeechRecognition unsupported here
    // Must exit RECORDING cleanly and show explicit warning instead of false "Auto-Listening (Speak Now)"
    await new Promise((r) => setTimeout(r, 540));
    assert.equal(
      container.querySelector('#demo-mic-status-pill').textContent.includes('Auto-Listening'),
      false,
      'Must NOT falsely show Auto-Listening active when SpeechRecognition/mic fails'
    );
    assert.equal(container.querySelector('#demo-speech-warning').style.display, 'block');

    // Grant camera permission and click Retry Camera
    shouldAllowCamera = true;
    container.querySelector('#demo-retry-cam-btn').click();
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(videoCalls, 2);
    assert.equal(container.querySelector('#demo-webcam-video').style.display, 'block');
    assert.equal(container.querySelector('#demo-webcam-fallback').style.display, 'none');
    assert.ok(container.querySelector('#demo-webcam-video').srcObject !== null);

    // Cleanup releases video stream tracks cleanly
    session.cleanup();
    assert.equal(videoTrackStopped, true);
    assert.equal(container.querySelector('#demo-webcam-video').srcObject, null);
  });
});
