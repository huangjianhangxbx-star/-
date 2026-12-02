import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {_electron} from 'playwright';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const evidence = await fs.mkdtemp(path.join(root, 'validation', 'vfx-shortcuts-'));
const profile = path.join(evidence, 'profile');
const checks = [];
const errors = [];
let app, page;

async function start() {
  app = await _electron.launch({
    executablePath: require('electron'),
    cwd: root,
    args: [root, '--test-hidden', '--test-profile=' + profile],
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({BrowserWindow}) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.webContents.setBackgroundThrottling(false);
    window.setContentSize(760, 640);
    window.showInactive();
  });
  await page.locator('#vfx-flow').click();
  await page.waitForFunction(() =>
    document.querySelector('#vf-frames').childElementCount > 0 &&
    !document.querySelector('#vfx-workspace').inert);
}

const tool = name => page.locator('[data-tool="' + name + '"]');
const control = name => page.locator('#vfx-shortcuts-' + name);
const binding = name => page.locator('#vfx-shortcuts [data-bind="' + name + '"]');
const assertTool = async name =>
  assert.equal(await tool(name).getAttribute('aria-pressed'), 'true', 'Expected active tool ' + name);
async function press(key, expected) {
  await page.keyboard.press(key);
  await assertTool(expected);
}

try {
  await start();
  await tool('brush').dblclick();
  await page.locator('#vfx-shortcuts[open]').waitFor();
  const modal = page.locator('#vfx-shortcuts');
  const fits = await modal.evaluate(dialog => {
    const r = dialog.getBoundingClientRect();
    const save = dialog.querySelector('#vfx-shortcuts-save').getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth &&
      r.bottom <= innerHeight && save.bottom <= r.bottom &&
      dialog.scrollWidth === dialog.clientWidth;
  });
  assert.ok(fits, 'Minimum-sized window should display binding rows and save without horizontal overflow');
  assert.equal(await binding('brush').evaluate(button => button === document.activeElement), true);
  await page.screenshot({path:path.join(evidence, 'tool-shortcuts.png')});
  // Double click should arm the corresponding tool without requiring a second click.
  await page.keyboard.press('g');
  assert.match(await control('status').textContent(), /填充/, 'Conflict identifies the tool already assigned to G');
  await binding('brush').click();
  await page.keyboard.press('q');
  await control('save').click();
  await tool('eraser').click();
  await press('b', 'eraser');
  await press('q', 'brush');
  await press('g', 'fill');
  checks.push('画笔改键，旧键解除，冲突保留已有分配');

  await tool('pick').dblclick();
  await page.keyboard.press('Shift+k');
  await control('save').click();
  await tool('eraser').click();
  await press('k', 'eraser');
  await press('Shift+k', 'pick');
  checks.push('双击取色直接录入带 Shift 的快捷键');

  await tool('pick').dblclick();
  await page.keyboard.press('Tab');
  await page.keyboard.press('u');
  assert.equal(await binding('pick').textContent(), 'Shift+K');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() =>
    !document.querySelector('#vfx-shortcuts').open &&
    document.activeElement?.dataset.tool === 'pick');
  checks.push('最小窗容纳设置，Tab 离开录键和 Esc 返回原工具');

  await control('open').click();
  await binding('pick').click();
  await page.keyboard.press('Backspace');
  await control('cancel').click();
  await tool('eraser').click();
  await press('Shift+k', 'pick');
  checks.push('取消编辑保留已保存映射');

  await app.close();
  app = null;
  await start();
  await tool('eraser').click();
  await press('q', 'brush');
  await press('Shift+k', 'pick');
  checks.push('同一隔离 profile 真实重启恢复配置');

  const originalName = await page.locator('#vf-layer-name').inputValue();
  await page.locator('#vf-layer-name').focus();
  await page.keyboard.press('End');
  await press('q', 'pick');
  assert.equal(await page.locator('#vf-layer-name').inputValue(), originalName + 'q');
  await page.locator('#vf-layer-name').fill(originalName);
  await page.locator('#ordinary-flow').click();
  await press('q', 'pick');
  await page.locator('#vfx-flow').click();
  checks.push('文字输入与其他工作区保持各自键盘行为');

  await control('open').click();
  await control('defaults').click();
  await control('save').click();
  await tool('eraser').click();
  await press('q', 'eraser');
  await press('Shift+k', 'eraser');
  await press('b', 'brush');
  await press('i', 'pick');
  checks.push('恢复默认后 B 和 I 生效');
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify({checks, errors}, null, 2));
  console.log(JSON.stringify({evidence, checks}));
} catch (error) {
  if (page) await page.screenshot({path:path.join(evidence, 'failure.png')}).catch(() => {});
  throw error;
} finally {
  if (app) await app.evaluate(({app}) => app.exit(0)).catch(() => {});
}
