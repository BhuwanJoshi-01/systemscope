import { expect, test } from '@playwright/test';
import { E2E_TOKEN, LARGE_PORT } from '../playwright.config.ts';

const LARGE = `http://127.0.0.1:${LARGE_PORT}`;

type Recorder = { frames: number[]; recording: boolean };

test('draws a 500-node map quickly and pans smoothly', async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.goto(`${LARGE}/?token=${E2E_TOKEN}`);

  // Time from the start of navigation to the first drawn node: page load, manifest, layout, render.
  const first = await page.waitForFunction(
    () => (document.querySelector('.react-flow__node-system') ? performance.now() : 0),
    undefined,
    { polling: 'raf', timeout: 60_000 },
  );
  const drawnMs = Math.round(await first.jsonValue());
  await page.screenshot({ path: 'test-results/large-start.png' });
  const phases = await page.evaluate(() => {
    const end = (part: string) =>
      Math.round(
        (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).find((r) =>
          r.name.includes(part),
        )?.responseEnd ?? -1,
      );
    const layout = performance.getEntriesByName('systemscope:layout')[0];
    return {
      domContentLoaded: Math.round(
        (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)
          ?.domContentLoadedEventEnd ?? -1,
      ),
      workspace: end('/api/workspace'),
      elkWorker: end('elk-worker'),
      layoutStart: Math.round(layout?.startTime ?? -1),
      layout: Math.round(layout?.duration ?? -1),
    };
  });
  const map = page.getByTestId('map');
  const rendered = await map.locator('.react-flow__node').count();

  // Frame intervals while dragging the map, starting from the empty corner (fit view leaves padding).
  const box = await map.boundingBox();
  if (!box) throw new Error('map not found');
  await page.evaluate(() => {
    const w = window as unknown as Recorder;
    w.frames = [];
    w.recording = true;
    let last = performance.now();
    const tick = (now: number) => {
      w.frames.push(now - last);
      last = now;
      if (w.recording) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const x = box.x + 12;
  const y = box.y + 12;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 60; i++) {
    await page.mouse.move(x + i * 8, y + i * 4);
  }
  await page.mouse.up();
  const frames = await page.evaluate(() => {
    const w = window as unknown as Recorder;
    w.recording = false;
    return w.frames.slice(1).sort((a, b) => a - b);
  });
  const p95 = Math.round(frames[Math.floor(frames.length * 0.95)] ?? 0);
  const worst = Math.round(frames.at(-1) ?? 0);

  info.annotations.push({
    type: 'perf',
    description: `first node drawn ${drawnMs} ms (${JSON.stringify(phases)}); ${rendered} nodes in the DOM; pan frames p95 ${p95} ms, worst ${worst} ms over ${frames.length} frames`,
  });
  console.log(info.annotations.at(-1)?.description);
  // Measured on a 4-core laptop: first node about 1.4 to 1.7 s, pan frames p95 33 ms. The
  // bounds here are loose enough for shared CI machines and tight enough to catch the kind of
  // regression this test was written for (one big hierarchical layout took 48 s).
  expect(drawnMs).toBeLessThan(5_000);
  expect(p95).toBeLessThan(100);
  expect(rendered).toBeGreaterThan(0);
  // Only what is on screen is drawn; the minimap shows the whole map, and F fits all of it.
  expect(rendered).toBeLessThan(512);
  await expect(page.getByRole('img', { name: 'Overview of the whole map' })).toBeVisible();
  await page.keyboard.press('f');
  await expect(map.locator('.react-flow__node')).toHaveCount(512);
  await page.screenshot({ path: 'test-results/large-fit.png' });
});
