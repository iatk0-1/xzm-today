const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { showCancelledPayment, confirmCancelOrder } = require('../../utils/orderPaymentTimeout');

function setup() {
  const modals = [];
  const component = { open(options, notice) { modals.push({ ...options, notice }); } };
  return {
    modals,
    page: { selectComponent(selector) {
      assert.equal(selector, '#order-cancellation-dialog');
      return component;
    } },
    wx: { showModal(options) { modals.push(options); } }
  };
}

test('取消特价订单支付和取消订单时，将跑单提醒交给独立段落', async () => {
  const order = { id: '123', specialOfferPaymentDeadline: new Date(Date.now() + 30000).toISOString() };
  const message = '您在24小时内已有一次跑单行为，再次跑单将会冻结特价商品购买权24小时';
  const api = { get: async url => {
    assert.equal(url, '/orders/123/special-offer-cancellation-notice');
    return { message };
  } };
  const { page, wx, modals } = setup();
  await showCancelledPayment(page, wx, api, order);
  await confirmCancelOrder(page, wx, api, order);
  assert.equal(modals[0].title, '支付已取消');
  assert.equal(modals[0].content, '特价订单仅保留30秒，到期将自动取消，请尽快支付');
  assert.equal(modals[0].notice, message);
  assert.equal(modals[0].showCancel, false);
  assert.equal(modals[1].title, '取消订单');
  assert.equal(modals[1].content, '确定要取消该订单吗？取消后库存将释放');
  assert.equal(modals[1].notice, message);
  assert.equal(modals[1].showCancel, true);
});

test('普通订单取消时不读取跑单提醒，特价订单断网时仍保留规则说明', async () => {
  const { page, wx, modals } = setup();
  let requests = 0;
  const api = { get: async () => { requests++; throw new Error('网络超时'); } };
  const special = { id: '123', specialOfferPaymentDeadline: new Date().toISOString() };
  await showCancelledPayment(page, wx, api, { id: '123', items: [{ readyStockQty: 1 }] });
  await confirmCancelOrder(page, wx, api, { id: '123' });
  assert.equal(requests, 0);
  assert.match(modals[0].content, /3分钟/);
  assert.equal(modals[1].content, '确定要取消该订单吗？取消后库存将释放');
  assert.equal(modals[0].notice, undefined);
  assert.equal(modals[1].notice, undefined);
  await showCancelledPayment(page, wx, api, special);
  await confirmCancelOrder(page, wx, api, special);
  assert.equal(requests, 2);
  for (const modal of modals.slice(2)) {
    assert.equal(modal.notice, '对于特价商品，如果未支付取消订单，会记录跑单行为');
  }
});

test('两段提示渲染在独立的块内，确认或取消只回调一次', () => {
  const directory = join(__dirname, '../../components/orderCancellationDialog');
  const template = readFileSync(join(directory, 'index.wxml'), 'utf8');
  assert.match(template, /<view>\{\{dialog\.content\}\}<\/view>\s*<view class="order-dialog-notice">\{\{dialog\.notice\}\}<\/view>/);

  let definition;
  runInNewContext(readFileSync(join(directory, 'index.js'), 'utf8'), { Component(value) { definition = value; } });
  const dialog = { ...definition.methods, data: { ...definition.data },
    setData(patch) { Object.assign(this.data, patch); } };
  const results = [];
  const options = { title: '取消订单', content: '取消后库存将释放', showCancel: true,
    success: result => results.push(result.confirm) };
  dialog.open(options, '会记录跑单行为');
  assert.equal(dialog.data.dialog.notice, '会记录跑单行为');
  dialog.cancel();
  dialog.confirm();
  dialog.open(options, '会记录跑单行为');
  dialog.confirm();
  assert.deepEqual(results, [false, true]);
});
