const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { StaircaseDecision } = require('../modules/staircase-detection/decision.js');

function response(status, direction = 'upstairs', position = 'ahead') {
  if (status === 'not_detected') {
    return { status: 'not_detected', stairs_detected: false, direction: null, position: null };
  }
  return {
    status,
    stairs_detected: status === 'observed',
    direction,
    position,
    confidence: null
  };
}

describe('Staircase temporal decision (NVIDIA + multilingual)', () => {
  test('requires 3 of the last 5 frames before announcing a direction', () => {
    const decision = new StaircaseDecision({ clock: () => 1000 });
    assert.equal(decision.update(response('observed', 'upstairs')).state, 'HYPOTHESIS');
    decision.update(response('not_detected'));
    decision.update(response('observed', 'upstairs'));
    const result = decision.update(response('observed', 'upstairs'));

    assert.equal(result.state, 'CONFIRMED');
    assert.equal(result.className, 'upstairs');
    assert.equal(result.announcement, 'Stairs may be going up ahead. Stop and check.');
  });

  test('requires stronger evidence (4 of 5) to switch from up to down', () => {
    const decision = new StaircaseDecision({ clock: () => 1000 });
    for (let i = 0; i < 3; i += 1) decision.update(response('observed', 'upstairs'));

    let result;
    for (let i = 0; i < 3; i += 1) result = decision.update(response('observed', 'downstairs'));
    assert.equal(result.className, null);
    assert.equal(result.announcement, 'Stair direction is uncertain. Stop and check carefully.');

    result = decision.update(response('observed', 'downstairs'));
    assert.equal(result.className, 'downstairs');
    assert.equal(result.announcement, 'Stairs may be going down ahead. Stop and check.');
  });

  test('treats ambiguous direction as uncertainty, not a directional claim', () => {
    const decision = new StaircaseDecision({ clock: () => 1000 });
    const result = decision.update({
      status: 'uncertain',
      stairs_detected: true,
      direction: 'unknown',
      position: 'ahead'
    });
    assert.equal(result.state, 'HYPOTHESIS');
    assert.equal(result.className, null);
    assert.equal(result.announcement, 'Stair direction is uncertain. Stop and check carefully.');
  });

  test('treats an empty uncertain frame as an unclear camera view', () => {
    const decision = new StaircaseDecision({ clock: () => 1000 });
    const result = decision.update({ status: 'uncertain', stairs_detected: false, direction: 'unknown' });
    assert.equal(result.state, 'UNCERTAIN');
    assert.equal(result.announcement, 'Camera view is unclear. Staircase detection may be unreliable.');
  });

  test('reports no stairs only after repeated not_detected results and never calls the view safe', () => {
    const decision = new StaircaseDecision({ clock: () => 1000 });
    decision.update(response('not_detected'));
    decision.update(response('not_detected'));
    const result = decision.update(response('not_detected'));
    assert.equal(result.state, 'NONE');
    assert.equal(result.announcement, 'No stairs detected in this view.');
  });

  test('treats unavailable inference as an explicit uncertain state', () => {
    const decision = new StaircaseDecision();
    const result = decision.update(null, { unavailable: true });
    assert.equal(result.state, 'UNCERTAIN');
    assert.equal(result.announcement, 'Staircase detection is unavailable. Do not rely on it.');
  });

  test('applies cooldown to repeated messages and supports English, Telugu, and Hindi announcements', () => {
    let now = 1000;
    const decision = new StaircaseDecision({ clock: () => now, lang: 'en' });
    decision.update(response('observed', 'upstairs', 'left'));
    decision.update(response('observed', 'upstairs', 'left'));
    assert.equal(
      decision.update(response('observed', 'upstairs', 'left')).announcement,
      'Stairs may be going up on your left. Stop and check.'
    );
    assert.equal(decision.update(response('observed', 'upstairs', 'left')).announcement, null);

    now += 9000;
    assert.match(decision.update(response('observed', 'upstairs', 'left'), { lang: 'te' }).announcement, /మెట్లు/);

    const hiDecision = new StaircaseDecision({ clock: () => 2000, lang: 'hi' });
    for (let i = 0; i < 3; i += 1) {
      var lastHi = hiDecision.update(response('observed', 'downstairs', 'right'));
    }
    assert.equal(lastHi.state, 'CONFIRMED');
    assert.match(lastHi.announcement, /सीढ़ियाँ/);
  });
});
