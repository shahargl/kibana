/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { escape } from 'lodash';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator, ScoutPage } from '@kbn/scout';
import { spaceTest as test } from '../../../scout/ui/fixtures';

interface Introduction {
  id: string;
  scenario: string;
  expected: string;
}

interface Scene {
  title: string;
  caption: string;
  check: () => Promise<Locator[]>;
}

const timestamp = (elapsedMs: number): string => {
  const seconds = Math.floor(elapsedMs / 1000);
  return [Math.floor(seconds / 60), seconds % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
};

const writtenScript = ({ id, scenario, expected }: Introduction, steps: string[]): string =>
  `# Run as · ${id}

**What we’re testing:** ${scenario}

**Expected result:** ${expected}

## Walkthrough

${steps.join('\n\n')}
`;

const focusRing = async (locator: Locator): Promise<string> => {
  // Wait for Playwright's stability check before measuring a control in a sliding dialog.
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Cannot highlight a hidden control: ${locator}`);
  return `<div style="position:fixed;left:${box.x - 5}px;top:${box.y - 5}px;
    width:${box.width + 10}px;height:${box.height + 10}px;box-sizing:border-box;
    border:3px solid #00877c;border-radius:9px;box-shadow:0 0 0 2px white"></div>`;
};

const openingSlide = ({ id, scenario, expected }: Introduction): string => `
  <div style="position:fixed;inset:0;background:#0b2035;color:white;display:grid;
    place-items:center;pointer-events:none;font-family:system-ui,sans-serif">
    <div style="width:76vw;max-width:980px">
      <div style="font-size:18px;letter-spacing:2px;font-weight:700;color:#62e6d5">
        RUN AS &nbsp; / &nbsp; ${escape(id)}
      </div>
      <div style="font-size:24px;font-weight:600;color:#bacfe2;margin-top:38px">What we’re testing</div>
      <div style="font-size:40px;line-height:1.25;font-weight:650;margin-top:8px">${escape(scenario)}</div>
      <div style="border-left:5px solid #48d6c5;margin-top:44px;padding:4px 0 4px 24px">
        <div style="font-size:24px;font-weight:600;color:#62e6d5">Expected result</div>
        <div style="font-size:30px;line-height:1.4;margin-top:8px">${escape(expected)}</div>
      </div>
    </div>
  </div>`;

/** Run normal Scout steps, optionally recording an introduction and each verified state. */
export const walkthrough = async (
  page: ScoutPage,
  intro: Introduction,
  scenes: Scene[]
): Promise<void> => {
  const { id } = intro;
  const recording = process.env.SCOUT_WALKTHROUGH === id;
  const directory = join(__dirname, '../.scout/walkthrough');
  const path = join(directory, `${id}.webm`);
  const steps: string[] = [];
  const { screencast } = page;
  if (recording) {
    await mkdir(directory, { recursive: true });
    await screencast.start({ path, size: page.viewportSize() ?? undefined, quality: 95 });
  }
  const startedAt = performance.now();
  try {
    if (recording) {
      await screencast.showOverlay(openingSlide(intro), { duration: 8500 });
      await screencast.showActions({
        cursor: 'pointer',
        duration: 650,
        style: {
          title: 'display:none',
          point: 'width:20px;height:20px;border-radius:50%;background:#00bfb3aa',
        },
      });
    }
    for (const [index, scene] of scenes.entries()) {
      await test.step(scene.title, async () => {
        const elapsed = performance.now() - startedAt;
        const targets = await scene.check();
        if (!recording) return;

        steps.push(`### ${timestamp(elapsed)} · ${index + 1}. ${scene.title}\n\n${scene.caption}`);
        const rings = await Promise.all(targets.map(focusRing));
        const duration = Math.max(3800, scene.caption.split(' ').length * 300 + 900);
        await screencast.showOverlay(
          `<div style="pointer-events:none;font-family:system-ui,sans-serif">
            ${rings.join('')}
            <div style="position:fixed;top:8px;left:16px;width:720px;max-width:76vw;
              padding:9px 20px 12px;border-radius:12px;background:#0b2035;color:#fff;
              box-shadow:0 4px 20px #00142944;overflow:hidden">
              <div style="display:flex;align-items:center;gap:18px">
                <span style="color:#62e6d5;font-size:15px;font-weight:700;letter-spacing:1px">
                  ${escape(id)} &nbsp; / &nbsp; ${index + 1} of ${scenes.length}
                </span>
                <strong style="font-size:23px;line-height:30px">${escape(scene.title)}</strong>
              </div>
              <div style="margin-top:2px;font-size:19px;line-height:26px;color:#e1eaf2">
                ${escape(scene.caption)}
              </div>
              <div style="position:absolute;bottom:0;left:0;height:4px;background:#48d6c5;
                width:${((index + 1) / scenes.length) * 100}%"></div>
            </div>
          </div>`,
          { duration }
        );
      });
    }
  } finally {
    if (recording) {
      await screencast.stop();
      await test.info().attach(id, { path, contentType: 'video/webm' });
    }
  }
  if (recording) {
    const script = join(directory, `${id}.md`);
    await writeFile(script, writtenScript(intro, steps));
    await test.info().attach(`${id} script`, { path: script, contentType: 'text/markdown' });
  }
};
