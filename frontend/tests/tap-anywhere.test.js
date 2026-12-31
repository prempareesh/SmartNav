/**
 * Automated Tests for Accessible Full-Screen Tap-to-Speak
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function createHarness() {
  let docClickListener = null;
  let introActive = false;
  let modalActive = false;

  const mockDoc = {
    readyState: 'complete',
    documentElement: {
      classList: { contains: (c) => c === 'intro-active' && introActive }
    },
    body: {
      classList: { contains: (c) => c === 'intro-active' && introActive }
    },
    addEventListener: (ev, fn) => {
      if (ev === 'click') docClickListener = fn;
    },
    getElementById: (id) => {
      if (id === 'argus-profile-modal-overlay' && modalActive) {
        return { classList: { contains: (c) => c === 'active' } };
      }
      return null;
    }
  };

  const mockWin = {
    document: mockDoc,
    location: { href: 'http://localhost:3000/?nointro=1' },
    getSelection: () => '',
    addEventListener: () => {}
  };

  const code = fs.readFileSync(path.join(__dirname, '../assets/js/companion-controller.js'), 'utf8');
  const fn = new Function('window', 'document', 'root', code);
  fn(mockWin, mockDoc, mockWin);
  const comp = mockWin.argusCompanion;

  let taps = 0;
  comp.handleTapToSpeak = () => { taps++; };

  return {
    comp,
    fireDocClick: (target, defaultPrevented = false) => {
      assert.ok(typeof docClickListener === 'function', 'document click listener must be registered');
      docClickListener({ target, defaultPrevented });
    },
    getTaps: () => taps,
    setIntroActive: (v) => { introActive = v; },
    setModalActive: (v) => { modalActive = v; }
  };
}

describe('Full-Screen Accessible Tap-to-Speak', () => {
  test('triggers listening when clicking anywhere on non-interactive dashboard areas', () => {
    const h = createHarness();
    h.fireDocClick({ tagName: 'DIV', closest: () => null });
    assert.equal(h.getTaps(), 1);
  });

  test('ignores clicks on buttons, links, inputs, modals, intro stage, and 3D robot container', () => {
    const h = createHarness();
    // Interactive control
    h.fireDocClick({ tagName: 'BUTTON', closest: () => ({}) });
    assert.equal(h.getTaps(), 0);
    // Already handled (preventDefault)
    h.fireDocClick({ tagName: 'DIV', closest: () => null }, true);
    assert.equal(h.getTaps(), 0);
    // Intro animation active
    h.setIntroActive(true);
    h.fireDocClick({ tagName: 'MAIN', closest: () => null });
    assert.equal(h.getTaps(), 0);
    h.setIntroActive(false);
    // Modal open
    h.setModalActive(true);
    h.fireDocClick({ tagName: 'MAIN', closest: () => null });
    assert.equal(h.getTaps(), 0);
    h.setModalActive(false);
    // Empty screen click after closing modal works again
    h.fireDocClick({ tagName: 'SECTION', closest: () => null });
    assert.equal(h.getTaps(), 1);
  });

  test('debounces rapid accidental double-taps within 400ms', () => {
    const h = createHarness();
    h.fireDocClick({ tagName: 'DIV', closest: () => null });
    h.fireDocClick({ tagName: 'DIV', closest: () => null });
    assert.equal(h.getTaps(), 1);
  });
});
