import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const raw = await readFile(new URL('../runtime/catalogue-state.ts', import.meta.url), 'utf8');
const stripped = stripTypeScriptTypes(raw).replace(/^\s*import\s+type\b.*$/gm, '');
const {
  wrapIndex,
  nextTheme,
  parseRouteToState,
  buildRouteUrl,
  stepVerticalShelf,
  applyEscapeStep,
} = await import(moduleUrl(stripped));

const spec = {
  basePath: '/press/',
  slugs: ['surfaces', 'geometry', 'interaction', 'routing', 'integration'],
};

test('wrapIndex cycles smoothly in both directions', () => {
  assert.equal(wrapIndex(0, 5), 0);
  assert.equal(wrapIndex(-1, 5), 4);
  assert.equal(wrapIndex(5, 5), 0);
  assert.equal(wrapIndex(-6, 5), 4);
});

test('nextTheme cycles Morning -> Noon -> Night -> Morning', () => {
  assert.equal(nextTheme('morning'), 'noon');
  assert.equal(nextTheme('noon'), 'night');
  assert.equal(nextTheme('night'), 'morning');
});

test('parseRouteToState handles root, catalogue view, details, and open spreads', () => {
  assert.deepEqual(parseRouteToState('/press/', '', spec), {
    activeIndex: 0,
    shelfMode: 'featured',
    detailOpen: false,
    bookOpen: false,
    spreadIndex: 0,
  });

  assert.deepEqual(parseRouteToState('/press/geometry/', '?view=catalogue', spec), {
    activeIndex: 1,
    shelfMode: 'catalogue',
    detailOpen: false,
    bookOpen: false,
    spreadIndex: 0,
  });

  assert.deepEqual(parseRouteToState('/press/routing/', '?page=3', spec), {
    activeIndex: 3,
    shelfMode: 'catalogue',
    detailOpen: false,
    bookOpen: true,
    spreadIndex: 2,
  });

  assert.deepEqual(parseRouteToState('/press/interaction/', '?page=2&view=details', spec), {
    activeIndex: 2,
    shelfMode: 'featured',
    detailOpen: true,
    bookOpen: true,
    spreadIndex: 1,
  });
});

test('buildRouteUrl produces clean shareable URLs for featured and catalogue views', () => {
  assert.equal(
    buildRouteUrl({ activeIndex: 0, shelfMode: 'featured', detailOpen: false, bookOpen: false, spreadIndex: 0 }, spec),
    '/press/'
  );
  assert.equal(
    buildRouteUrl({ activeIndex: 1, shelfMode: 'featured', detailOpen: false, bookOpen: false, spreadIndex: 0 }, spec),
    '/press/geometry/?view=shelf'
  );
  assert.equal(
    buildRouteUrl({ activeIndex: 3, shelfMode: 'catalogue', detailOpen: false, bookOpen: false, spreadIndex: 0 }, spec),
    '/press/routing/?view=catalogue'
  );
  assert.equal(
    buildRouteUrl({ activeIndex: 3, shelfMode: 'catalogue', detailOpen: false, bookOpen: true, spreadIndex: 2 }, spec),
    '/press/routing/?page=3'
  );
});

test('stepVerticalShelf steps Featured 0 -> 1 -> 2 -> Full Catalogue and reverses on ArrowUp', () => {
  let state = {
    activeIndex: 0,
    shelfMode: 'featured',
    detailOpen: false,
    bookOpen: false,
    spreadIndex: 0,
    highlighter: 'none',
    magnifier: false,
    menuOpen: false,
    theme: 'morning',
  };

  let res = stepVerticalShelf(state, 1, 5);
  assert.equal(res.changed, true);
  assert.equal(res.next.shelfMode, 'featured');
  assert.equal(res.next.activeIndex, 1);
  state = res.next;

  res = stepVerticalShelf(state, 1, 5);
  assert.equal(res.next.shelfMode, 'featured');
  assert.equal(res.next.activeIndex, 2);
  state = res.next;

  // Next ArrowDown transitions into [ FULL CATALOGUE ] keeping index 2 centered for seamless spine morph
  res = stepVerticalShelf(state, 1, 5);
  assert.equal(res.changed, true);
  assert.equal(res.next.shelfMode, 'catalogue');
  assert.equal(res.next.activeIndex, 2);
  state = res.next;

  // ArrowUp returns smoothly to last Featured edition (index 2)
  res = stepVerticalShelf(state, -1, 5);
  assert.equal(res.changed, true);
  assert.equal(res.next.shelfMode, 'featured');
  assert.equal(res.next.activeIndex, 2);
});

test('applyEscapeStep dismisses layered overlays in priority order', () => {
  let state = {
    activeIndex: 1,
    shelfMode: 'catalogue',
    detailOpen: true,
    bookOpen: true,
    spreadIndex: 2,
    highlighter: 'pink',
    magnifier: true,
    menuOpen: true,
    theme: 'noon',
  };

  let step = applyEscapeStep(state);
  assert.equal(step.changed, true);
  assert.equal(step.next.menuOpen, false);
  state = step.next;

  step = applyEscapeStep(state);
  assert.equal(step.next.magnifier, false);
  state = step.next;

  step = applyEscapeStep(state);
  assert.equal(step.next.bookOpen, false);
  state = step.next;

  step = applyEscapeStep(state);
  assert.equal(step.next.detailOpen, false);
  assert.equal(step.next.shelfMode, 'catalogue');
  state = step.next;

  step = applyEscapeStep(state);
  assert.equal(step.changed, false);
});
