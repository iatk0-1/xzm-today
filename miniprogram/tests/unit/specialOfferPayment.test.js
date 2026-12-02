const test = require('node:test');
const assert = require('node:assert/strict');
const { showCancelledPayment, cancelOrderMessage } = require('../../utils/orderPaymentTimeout');

test('取消特价订单支付时显示后端返回的跑单提醒', async () => {
  const order = { id: '123', specialOfferPaymentDeadline: new Date(Date.now() + 30000).toISOString() };
  const message = '您在24小时内已有一次跑单行为，再次跑单将会冻结特价商品购买权24小时';
  const api = { get: async url => {
    assert.equal(url, '/orders/123/special-offer-cancellation-notice');
    return { message };
  } };
  const modals = [];
  await showCancelledPayment({ showModal: modal => modals.push(modal) }, api, order);
  assert.equal(modals[0].content, '特价订单仅保留30秒，到期将自动取消，请尽快支付\n\n' + message);
  assert.equal(await cancelOrderMessage(api, order), '确定要取消该订单吗？取消后库存将释放\n\n' + message);
});

test('普通订单取消时不读取跑单提醒，特价订单断网时仍保留规则说明', async () => {
  const messages = [];
  const wx = { showModal: modal => messages.push(modal.content) };
  let requests = 0;
  const api = { get: async () => { requests++; throw new Error('网络超时'); } };
  await showCancelledPayment(wx, api, { id: '123', items: [{ readyStockQty: 1 }] });
  assert.equal(requests, 0);
  assert.match(messages[0], /3分钟/);
  await showCancelledPayment(wx, api, { id: '123', specialOfferPaymentDeadline: new Date().toISOString() });
  assert.equal(requests, 1);
  assert.ok(messages[1].endsWith('对于特价商品，如果未支付取消订单，会记录跑单行为'));
  assert.equal(await cancelOrderMessage(api, { id: '123' }), '确定要取消该订单吗？取消后库存将释放');
  assert.equal(await cancelOrderMessage(api, { id: '123', specialOfferPaymentDeadline: new Date().toISOString() }),
    '确定要取消该订单吗？取消后库存将释放\n\n对于特价商品，如果未支付取消订单，会记录跑单行为');
});
