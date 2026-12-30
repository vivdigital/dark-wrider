'use strict';
// Wrider Scanner in the popup header: a one-way sweep from left to right,
// restarting every 1.6s, with a trail behind the lit LED. When the
// system asks for reduced motion the sweep stops and the center LED stays lit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'popup.css'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'popup.html'), 'utf8');

test('popup header has the 9-LED Wrider Scanner', () => {
  const m = html.match(/<span class="wrider-scanner"[^>]*>(.*?)<\/span>/);
  assert.ok(m, 'scanner element');
  assert.equal((m[1].match(/<i><\/i>/g) || []).length, 9);
});

test('every scanner LED shares a 1.6s looping animation', () => {
  assert.ok(css.includes('.wrider-scanner i { width: 5px; height: 8px; border-radius: 2px; background: #2e0a0d; animation: wrider-scan 1.6s infinite; }'));
  assert.deepEqual([...css.matchAll(/@keyframes (wrider-scan[\w-]*)/g)].map((m) => m[1]), ['wrider-scan']);
  assert.ok(!/alternate|reverse|animation-direction/.test(css.slice(css.indexOf('.wrider-scanner {'), css.lastIndexOf('@media (prefers-reduced-motion: reduce)'))));
});

test('the lit spot travels left to right only, then restarts', () => {
  let previous = 0;
  const delays = [0];
  for (let n = 2; n <= 9; n++) {
    const m = css.match(new RegExp('\\.wrider-scanner i:nth-child\\(' + n + '\\) \\{ animation-delay: ([\\d.]+)s; \\}'));
    assert.ok(m, 'LED ' + n + ' delay');
    const d = parseFloat(m[1]);
    assert.ok(d > previous, 'LED ' + n + ' lights after LED ' + (n - 1));
    previous = d;
    delays.push(d);
  }
  delays.forEach((d, i) => assert.ok(Math.abs(d - i * 0.12) < 1e-9, 'LED ' + (i + 1) + ' delay ' + d));
  const m = css.match(/@keyframes wrider-scan\s*\{([\s\S]*?)\n\}/);
  assert.ok(m, 'missing @keyframes wrider-scan');
  assert.ok(/0%, 100% \{ background: #2e0a0d; box-shadow: none; \}/.test(m[1]), 'starts and ends idle');
  assert.ok(/12% \{ background: #e62932; box-shadow: 0 0 8px 2px rgba\(230, 41, 50, \.75\); \}/.test(m[1]), 'lit LED');
  assert.ok(/30% \{ background: #87161c; \}/.test(m[1]), 'trail');
  assert.equal((m[1].match(/#e62932/g) || []).length, 1, 'each LED lights once per cycle');
  // The whole sweep, including the last LED's trail, fits in one cycle.
  assert.ok(delays[8] / 1.6 + 0.30 < 1, 'last LED fades before the next cycle');
});

test('reduced motion stops the sweep and keeps the center LED lit', () => {
  const m = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/);
  assert.ok(m, 'reduced-motion block');
  assert.ok(/\.wrider-scanner i \{ animation: none; \}/.test(m[1]));
  assert.ok(/\.wrider-scanner i:nth-child\(5\) \{ background: #e62932;/.test(m[1]));
});
