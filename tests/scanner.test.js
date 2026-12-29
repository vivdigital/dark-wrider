'use strict';
// Wrider Scanner in the popup header: a smooth back-and-forth sweep, one full
// left-to-right-to-left cycle every 1.6-2.0s, with a trailing glow. When the
// system asks for reduced motion the sweep stops and the center LED stays lit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'popup.css'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'popup.html'), 'utf8');

function keyframes(name) {
  const m = css.match(new RegExp('@keyframes ' + name + '\\s*\\{([\\s\\S]*?)\\n\\}'));
  assert.ok(m, 'missing @keyframes ' + name);
  const stops = [];
  for (const s of m[1].matchAll(/([\d.]+)%\s*\{\s*background:\s*(#[0-9a-f]{6})/gi)) stops.push([parseFloat(s[1]), s[2].toLowerCase()]);
  return stops;
}
const lum = (hex) => parseInt(hex.slice(1, 3), 16);

test('popup header has the 9-LED Wrider Scanner', () => {
  const m = html.match(/<span class="wrider-scanner"[^>]*>(.*?)<\/span>/);
  assert.ok(m, 'scanner element');
  assert.equal((m[1].match(/<i><\/i>/g) || []).length, 9);
});

test('every scanner LED has its own animation lasting 1.6-2.0s and looping forever', () => {
  const base = css.match(/\.wrider-scanner i \{[^}]*animation:\s*([\w-]+) ([\d.]+)s ([^;]*);/);
  assert.ok(base, 'base animation');
  const dur = parseFloat(base[2]);
  assert.ok(dur >= 1.6 && dur <= 2.0, 'cycle ' + dur + 's');
  assert.ok(/infinite/.test(base[3]), 'loops');
  for (let n = 1; n <= 9; n++) {
    if (n > 1) assert.ok(css.includes('.wrider-scanner i:nth-child(' + n + ') { animation-name: wrider-scan-' + n + '; }'), 'LED ' + n + ' animation');
    assert.ok(keyframes('wrider-scan-' + n).length > 4, 'LED ' + n + ' keyframes');
  }
});

test('the lit spot travels left to right and then back right to left', () => {
  const frames = [];
  for (let n = 1; n <= 9; n++) frames.push(keyframes('wrider-scan-' + n));
  const pcts = frames[0].map((s) => s[0]);
  const brightest = pcts.map((p) => {
    let best = 0;
    for (let n = 0; n < 9; n++) {
      const s = frames[n].find((x) => x[0] === p);
      const b = frames[best].find((x) => x[0] === p);
      if (s && b && lum(s[1]) > lum(b[1])) best = n;
    }
    return best;
  });
  const peakRight = brightest.indexOf(8);
  assert.equal(brightest[0], 0, 'starts at the left LED');
  assert.ok(peakRight > 0, 'reaches the right LED');
  for (let k = 1; k <= peakRight; k++) assert.ok(brightest[k] >= brightest[k - 1], 'forward pass moves right');
  for (let k = peakRight + 1; k < brightest.length; k++) assert.ok(brightest[k] <= brightest[k - 1], 'return pass moves left');
  assert.equal(brightest[brightest.length - 1], 0, 'ends back at the left LED');
});

test('reduced motion stops the sweep and keeps the center LED lit', () => {
  const m = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/);
  assert.ok(m, 'reduced-motion block');
  assert.ok(/\.wrider-scanner i \{ animation: none; \}/.test(m[1]));
  assert.ok(/\.wrider-scanner i:nth-child\(5\) \{ background: #e62932;/.test(m[1]));
});
