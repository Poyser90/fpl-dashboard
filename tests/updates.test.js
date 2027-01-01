'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { dashboardBuild, setupUpdates } = require('../fpl');

const current = { teamId: 42, gw: 19, season: 2026, generated: 1000 };
const url = 'https://example.org/fpl-dashboard/?build=1&view=week#top';

// Run the same self-contained function that is embedded in the HTML.
function page(fetch, href = url) {
  const button = { hidden: true }, status = {}, load = { hidden: true };
  const elements = { 'check-updates': button, 'update-status': status, 'load-update': load };
  const location = new URL(href);
  vm.runInNewContext('(' + setupUpdates + ')(current)', {
    current, location, URL, fetch, AbortSignal, document: { getElementById: id => elements[id] },
  });
  return { button, status, load, location };
}
const reply = changes => ({ ok: true, json: async () => ({ ...current, ...changes }) });

test('the published build identifies the specific dashboard, including same-week rebuilds', () => {
  const ctx = { entry: { id: 42 }, next: { id: 19 }, season: 2026 };
  assert.deepEqual(dashboardBuild({ ctx, generated: new Date(1000) }), current);
});

test('checks a small uncached file under the project path only on demand', async () => {
  let request;
  const { button, status, load } = page((url, options) => {
    request = { url, options };
    return reply({});
  });
  assert.equal(button.hidden, false);
  assert.equal(request, undefined);
  const checking = button.onclick();
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /Checking/);
  await checking;
  assert.equal(request.url.pathname, '/fpl-dashboard/build.json');
  assert.equal(request.url.origin, new URL(url).origin);
  assert.ok(request.url.searchParams.has('check'));
  assert.equal(request.options.cache, 'no-store');
  assert.equal(request.options.mode, 'same-origin');
  assert.equal(button.disabled, false);
  assert.equal(load.hidden, true);
  assert.match(status.textContent, /latest published/);
});

test('offers a versioned link without navigating for newer builds, weeks and seasons', async () => {
  for (const changes of [{}, { gw: 20 }, { season: 2027, gw: 1 }]) {
    const { button, status, load, location } = page(() => reply({ ...changes, generated: 1100 }));
    await button.onclick();
    assert.equal(location.href, url);
    assert.equal(load.hidden, false);
    assert.equal(load.href, url.replace('build=1', 'build=1100'));
    assert.match(status.textContent, new RegExp('GW' + (changes.gw || current.gw)));
  }
});

test('a cached page already at the new URL still gets a fresh link', async () => {
  const { button, location, load } = page(() => reply({ generated: 1100 }), url.replace('build=1', 'build=1100'));
  await button.onclick();
  assert.notEqual(load.href, location.href);
  assert.ok(new URL(load.href).searchParams.has('retry'));
});

test('stale, unrelated, failed and invalid responses remove any previous offer and allow retry', async () => {
  for (const response of [
    () => reply({ generated: 900 }), () => reply({ gw: 18, generated: 1200 }),
    () => reply({ season: 2025, generated: 1200 }), () => reply({ teamId: 43, generated: 1200 }),
    () => reply({ generated: '1200' }), () => ({ ok: false }),
    () => ({ ok: true, json: async () => null }), async () => { throw Error('offline'); },
  ]) {
    let result = () => reply({ generated: 1100 });
    const { button, status, load, location } = page(() => result());
    await button.onclick();
    assert.equal(load.hidden, false);
    result = response;
    await button.onclick();
    assert.equal(location.href, url);
    assert.equal(load.hidden, true);
    assert.equal(button.disabled, false);
    assert.match(status.textContent, /Try again/);
  }
});

test('local files do not offer a web update check', () => {
  const { button } = page(assert.fail, 'file:///fpl/dashboard.html');
  assert.equal(button.hidden, true);
  assert.equal(button.onclick, undefined);
});
