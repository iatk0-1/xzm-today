const test = require('node:test');
const assert = require('node:assert/strict');
const { createSkylineKeyboard } = require('../../utils/skylineKeyboard');

const surfaces = {
  form: { scroll: '#editor-form-scroll', content: '#editor-form-content' },
  batch: { scroll: '#editor-batch-scroll', content: '#editor-batch-content' }
};

function editorKeyboard(t, { form = surfaces.form, hasScrollNode = true } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const geometry = new Map();
  const commands = [];
  const deferred = new Map();
  const queries = [];
  const page = {
    renderer: 'skyline',
    data: {},
    setData(patch, callback) { Object.assign(this.data, patch); callback?.(); },
    createSelectorQuery() {
      let selector;
      let operation;
      return {
        select(id) {
          assert.equal(selector, undefined, 'Skyline 每次只查询一个节点');
          selector = id;
          return {
            boundingClientRect() { operation = 'rect'; },
            fields() { operation = 'rect'; },
            node() { operation = 'node'; }
          };
        },
        exec(callback) {
          queries.push([selector, operation]);
          const result = operation === 'node'
            ? (hasScrollNode ? { node: { scrollTo(options) { commands.push({ selector, ...options }); } } } : null)
            : geometry.get(selector);
          if (deferred.has(selector)) deferred.set(selector, () => callback([result]));
          else callback([result]);
        }
      };
    }
  };
  const wx = { getWindowInfo: () => ({ windowHeight: 700 }) };
  const controller = createSkylineKeyboard(page, wx, { ...surfaces, form }, {});
  t.after(() => controller.dispose());
  for (const surface of Object.values(surfaces)) {
    geometry.set(surface.scroll, { top: 44, bottom: 700 });
    geometry.set(surface.content, { top: -200, bottom: 1400 });
  }
  controller.scroll('form', { detail: { scrollTop: 200 } });
  controller.scroll('batch', { detail: { scrollTop: 75 } });
  return { controller, geometry, commands, deferred, queries, page };
}

function field(editorSurface, editorSlot, editorKeyboard = 'text', height = 0) {
  const target = { dataset: { editorSurface, editorSlot, editorKeyboard } };
  return { target, currentTarget: target, detail: { height } };
}

test('Skyline 编辑器只避让当前输入框被键盘覆盖的距离', t => {
  const { controller, geometry, commands } = editorKeyboard(t);
  const title = field('form', 'editor-title-slot');
  geometry.set('#editor-title-slot', { top: 370, bottom: 414 });
  controller.focus(title);
  controller.heightChanged({ height: 270 });
  t.mock.timers.tick(220);
  assert.deepEqual(commands, []);

  controller.heightChanged({ height: 300 });
  t.mock.timers.tick(219);
  assert.deepEqual(commands, []);
  t.mock.timers.tick(1);
  assert.deepEqual(commands, [{ selector: surfaces.form.scroll, top: 216, animated: false }]);

  controller.heightChanged({ height: 300 });
  t.mock.timers.tick(450);
  assert.equal(commands.length, 1);
});

test('Skyline 编辑器换焦点及真实拖动都会淘汰原来的键盘测量', t => {
  const { controller, geometry, commands, deferred } = editorKeyboard(t);
  const title = field('form', 'editor-title-slot');
  const price = field('batch', 'editor-batch-price-slot', 'digit');
  geometry.set('#editor-title-slot', { top: 570, bottom: 614 });
  geometry.set('#editor-batch-price-slot', { top: 420, bottom: 464 });
  deferred.set('#editor-title-slot', null);

  controller.focus(title);
  controller.heightChanged({ height: 300 });
  t.mock.timers.tick(220);
  controller.touchStart({ ...price, touches: [{ clientY: 435 }] });
  controller.blur(title);
  controller.focus(price);
  deferred.get('#editor-title-slot')();
  assert.deepEqual(commands, []);

  controller.heightChanged({ height: 310 });
  controller.touchMove({ touches: [{ clientY: 425 }] });
  t.mock.timers.tick(450);
  assert.deepEqual(commands, []);
});

test('Skyline 无全局高度回报时延迟采用输入框报告的键盘高度', t => {
  const { controller, geometry, commands } = editorKeyboard(t);
  const price = field('batch', 'editor-batch-price-slot', 'digit', 280);
  geometry.set('#editor-batch-price-slot', { top: 410, bottom: 446 });
  controller.focus(price);
  t.mock.timers.tick(419);
  assert.deepEqual(commands, []);
  t.mock.timers.tick(1);
  assert.deepEqual(commands, [{ selector: surfaces.batch.scroll, top: 103, animated: false }]);
});

test('Skyline 保留点下后同一字段提前报告的高度，忽略上一字段的迟到高度', t => {
  const { controller, geometry, commands } = editorKeyboard(t);
  const article = field('form', 'editor-article-slot');
  const price = field('form', 'editor-price-slot', 'digit');
  geometry.set('#editor-article-slot', { top: 150, bottom: 190 });
  geometry.set('#editor-price-slot', { top: 385, bottom: 425 });
  controller.focus(article);
  controller.touchStart({ ...price, touches: [{ clientY: 415 }] });
  controller.heightChanged({ ...price, detail: { height: 300 } });
  controller.heightChanged({ ...article, detail: { height: 374 } });
  controller.blur(article);
  controller.focus(price);

  t.mock.timers.tick(219);
  assert.deepEqual(commands, []);
  t.mock.timers.tick(1);
  assert.deepEqual(commands, [{ selector: surfaces.form.scroll, top: 227, animated: false }]);
});

test('Skyline 表单可使用已知视口，滚动节点不可用时用绑定值避让', t => {
  const { controller, geometry, commands, queries, page } = editorKeyboard(t, {
    form: { ...surfaces.form, getBounds: page => ({ top: page.data.formTop, bottom: 700 }), scrollTopKey: 'editorFormScrollTop' },
    hasScrollNode: false
  });
  page.data.formTop = 44;
  geometry.delete(surfaces.form.scroll);
  geometry.set('#editor-title-slot', { top: 370, bottom: 414 });
  controller.focus(field('form', 'editor-title-slot'));
  controller.heightChanged({ height: 300 });

  t.mock.timers.tick(220);
  assert.deepEqual(commands, []);
  assert.deepEqual(queries, [['#editor-title-slot', 'rect'], [surfaces.form.content, 'rect'], [surfaces.form.scroll, 'node']]);
  assert.equal(page.data.editorFormScrollTop, 216);
});

test('Skyline 文本框比键盘上方空间更高时，也会把底部的编辑区带上来', t => {
  const { controller, geometry, commands } = editorKeyboard(t);
  const detail = field('form', 'editor-detail-slot');
  detail.currentTarget.dataset.editorMultiline = true;
  geometry.set('#editor-detail-slot', { top: 44, bottom: 432 });
  controller.focus(detail);
  controller.heightChanged({ height: 300 });

  t.mock.timers.tick(220);
  assert.deepEqual(commands, [{ selector: surfaces.form.scroll, top: 234, animated: false }]);
});
