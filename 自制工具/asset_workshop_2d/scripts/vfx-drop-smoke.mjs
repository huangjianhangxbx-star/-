import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {_electron} from 'playwright';
import {unzipSync} from 'fflate';
import {PNG} from 'pngjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const evidence = await fs.mkdtemp(path.join(root, 'validation', 'vfx-drop-'));
const frameSelector = '#vf-frames button';
const checks = [];
let app, page, cdp;

async function pngFixture(name, width, height, marker) {
  const image = new PNG({width, height});
  for (let y = 2; y < height - 2; y++) {
    const i = (y * width + marker) * 4;
    image.data.set([255, marker, 190, 160], i);
  }
  const file = path.join(evidence, name);
  await fs.writeFile(file, PNG.sync.write(image));
  return file;
}

async function drop(files, target) {
  await target.scrollIntoViewIfNeeded();
  const point = await target.evaluate(node => {
    const box = node.getBoundingClientRect();
    return {x: box.left + box.width / 2, y: box.top + box.height / 2};
  });
  // Chromium supplies real disk-backed File objects, just as Explorer does.
  const data = {items: [], files, dragOperationsMask: 1};
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await cdp.send('Input.dispatchDragEvent', {type, ...point, data});
  }
}

async function frameCount(count) {
  await page.waitForFunction(n => document.querySelectorAll('#vf-frames button').length === n, count);
}

async function pause() {
  const play = page.locator('#vf-play');
  if (await play.textContent() === '暂停') await play.click();
}

async function nativeSave(file) {
  await app.evaluate(({dialog}, filePath) => {
    dialog.showSaveDialog = async () => ({canceled: false, filePath});
  }, file);
  await page.locator('#vf-saveas').click();
  await page.waitForFunction(() => !document.querySelector('#vfx-workspace').inert);
  return unzipSync(await fs.readFile(file));
}

async function assertArchiveMatches(zip, paths) {
  const project = JSON.parse(new TextDecoder().decode(zip['project.json']));
  assert.equal(project.frames.length, paths.length);
  for (const [i, sourcePath] of paths.entries()) {
    const expected = PNG.sync.read(await fs.readFile(sourcePath));
    const keys = Object.values(project.frames[i].cels);
    assert.equal(keys.length, 1, 'one file becomes one independently editable frame');
    const actual = PNG.sync.read(Buffer.from(zip[project.images[keys[0]]]));
    assert.equal(project.width, expected.width);
    assert.equal(project.height, expected.height);
    assert.equal(actual.width, expected.width);
    assert.equal(actual.height, expected.height);
    // Browser canvas round-trips can round straight RGB on semi-transparent pixels.
    // Compare alpha and visible colour on black at every original pixel.
    for (let j = 0; j < expected.data.length; j += 4) {
      const alpha = expected.data[j + 3];
      assert.equal(actual.data[j + 3], alpha, 'alpha mismatch on frame ' + (i + 1));
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs((actual.data[j+k] - expected.data[j+k]) * alpha / 255) <= 1);
      }
    }
  }
  return project;
}

async function freshProject() {
  await page.locator('#vf-new').click();
  await page.locator('#vf-new-dialog button[value=ok]').click();
  await frameCount(1);
  await page.waitForFunction(() => !document.querySelector('#vfx-workspace').inert);
}

async function importFive(paths, name) {
  const initialSize = await page.locator('#vfx-ink').evaluate(c => [c.width, c.height]);
  const shuffled = [paths[4], paths[1], paths[3], paths[0], paths[2]];
  await drop(shuffled, page.locator('#vfx-ink'));
  await frameCount(5);
  const projectFile = path.join(evidence, name + '.vfx.zip');
  const playButton = page.locator('#vf-play');
  assert.equal(await playButton.textContent(), '暂停', 'multi-file import starts preview');
  const start = await page.locator('#vf-position').textContent();
  await page.waitForFunction(first => document.querySelector('#vf-position').textContent !== first, start);
  await pause();
  const project = await assertArchiveMatches(await nativeSave(projectFile), paths);
  await page.locator('#vf-undo').click();
  await frameCount(1);
  assert.deepEqual(await page.locator('#vfx-ink').evaluate(c => [c.width, c.height]), initialSize);
  await page.locator('#vf-redo').click();
  await frameCount(5);
  assert.deepEqual(await page.locator('#vfx-ink').evaluate(c => [c.width, c.height]), [project.width, project.height]);
  checks.push(name + ': original dimensions, all five frames in numeric order, pixel and alpha readback, playback, one undo and redo');
  return projectFile;
}

try {
  app = await _electron.launch({
    executablePath: require('electron'),
    cwd: root,
    args: [root, '--test-hidden', '--test-profile=' + path.join(evidence,'profile')]
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await app.evaluate(({BrowserWindow,dialog}) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setContentSize(1200, 900);
    w.webContents.setBackgroundThrottling(false);
    dialog.showMessageBox = async () => ({response: 1});
  });
  cdp = await page.context().newCDPSession(page);
  await page.locator('#vfx-flow').click();
  await page.waitForFunction(() => !document.querySelector('#vfx-workspace').inert);

  const files = await Promise.all([1,2,3,10,11].map(n => pngFixture('stroke-' + n + '.png', 73, 41, n)));
  await importFive(files, 'TEST-ONLY-numeric');

  // Drop onto an existing timeline button instead of the artboard.
  const timeline = page.locator(frameSelector);
  await timeline.nth(1).click();
  const ids = await timeline.evaluateAll(nodes => nodes.map(n => n.dataset.frame));
  await drop([files[3],files[0]], timeline.nth(1));
  await frameCount(7);
  await pause();
  const seven = await timeline.evaluateAll(nodes => nodes.map(n => n.dataset.frame));
  assert.deepEqual([...seven.slice(0,2), ...seven.slice(4)], ids);
  await assertArchiveMatches(await nativeSave(path.join(evidence, 'TEST-ONLY-insert.vfx.zip')),
    [...files.slice(0,2), files[0],files[3], ...files.slice(2)]);
  checks.push('insert after selected frame without changing existing cels');

  const invalid = path.join(evidence, 'stroke-99.png');
  await fs.writeFile(invalid, Buffer.from('invalid PNG'));
  await drop([files[0],invalid], page.locator('#vfx-ink'));
  await page.waitForFunction(() => document.querySelector('#vf-status').dataset.error === 'true');
  assert.deepEqual(await timeline.evaluateAll(nodes => nodes.map(n => n.dataset.frame)), seven);
  checks.push('mixed valid/corrupt batch rejects atomically');

  // Internal timeline moves carry a frame ID and no filesystem items.
  await timeline.evaluateAll(nodes => {
    const dataTransfer = new DataTransfer();
    const options = {bubbles: true, cancelable: true, dataTransfer};
    nodes[0].dispatchEvent(new DragEvent('dragstart', options));
    nodes[2].dispatchEvent(new DragEvent('dragover', options));
    nodes[2].dispatchEvent(new DragEvent('drop', options));
  });
  assert.deepEqual(await timeline.evaluateAll(nodes => nodes.map(n => n.dataset.frame)),
    [seven[1],seven[2],seven[0],...seven.slice(3)]);
  checks.push('internal frame reorder preserved');

  let authorProject;
  const dir = process.argv[2];
  if (dir) {
    const paths = (await fs.readdir(dir)).filter(file => /^ATK-[1-5]\.png$/i.test(file))
      .sort((a,b) => a.localeCompare(b,'en',{numeric:true})).map(file => path.resolve(dir,file));
    assert.equal(paths.length, 5, 'expected ATK-1.png through ATK-5.png in optional input folder');
    await freshProject();
    authorProject = await importFive(paths,'ATK-1-5');
    await app.evaluate(({dialog},file) => {
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:[file]});
    },authorProject);
    await page.locator('#vf-open').click();
    await page.waitForFunction(() => document.querySelector('#vf-status').textContent.includes('已打开'));
    await frameCount(5);
    checks.push('user-provided project reopened from disk');
  }
  assert.deepEqual(errors, []);
  const result = {checks,evidence,authorProject};
  await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
} catch (err) {
  console.error('Drop smoke:', await page?.url(), await page?.locator('#vf-status').textContent({timeout:500}).catch(() => ''));
  throw err;
} finally {
  if (app) await app.evaluate(({app}) => app.exit(0)).catch(() => {});
}
