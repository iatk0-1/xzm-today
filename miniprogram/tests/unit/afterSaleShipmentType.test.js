const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
let captured;
global.Page = config => { captured = config; };
const requests = [];
const toasts = [];
let getHandler;
const originalLoad = Module._load;
Module._load = function(request, ...args) {
  if (request.endsWith('utils/api')) return {
    get: async (url, params) => getHandler(url, params),
    post: async (url, data) => { requests.push({ url, data }); return {}; }
  };
  if (request.endsWith('utils/auth')) return { ensureAuthenticated: async () => {} };
  if (request.endsWith('utils/clipboard')) return {};
  return originalLoad.call(this, request, ...args);
};
require('../../pages/adminAfterSaleDetail/adminAfterSaleDetail.js');
const reviewConfig = captured;
require('../../pages/afterSaleApply/afterSaleApply.js');
const applyConfig = captured;
Module._load = originalLoad;

test('售后详情和审核弹窗保留申请匹配，整单三件发一件不混进本次两件', () => {
  const detail = page(reviewConfig);
  const formatted = detail.formatAfterSaleDetail({ status: 'pending', items: [
    { id: 'a', orderItemId: 'b', qty: 2, afterSaleType: 'refund', status: 'pending',
      fulfillment: { unreportedQty: 1, transitQty: 1, stockQty: 0, shippedQty: 0 } }
  ], orderDetail: { status: 'partial_shipped', items: [{ id: 'b', qty: 3, shippedQty: 1 }] } });
  detail.data.afterSale = formatted;
  detail.showReviewModal();
  assert.match(formatted.items[0].fulfillmentText, /未报单 1 件.*已备货未发 1 件.*已发货 0 件/);
  assert.equal(detail.data.reviewItems[0].fulfillmentText, formatted.items[0].fulfillmentText);
});

function page(config) {
  const value = { ...config, data: JSON.parse(JSON.stringify(config.data)) };
  value.setData = (patch, callback) => {
    for (const [key, next] of Object.entries(patch)) {
      const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.');
      let target = value.data;
      for (const part of parts.slice(0, -1)) target = target[part];
      target[parts.at(-1)] = next;
    }
    if (callback) callback();
  };
  return value;
}

function reviewPage(shippedQty = 0, type = 'refund', qty = 1, orderQty = 2) {
  const review = page(reviewConfig);
  review.data.afterSaleId = '365599949821317120';
  review.data.afterSale = review.formatAfterSaleDetail({
    id: review.data.afterSaleId, status: 'pending', type,
    items: [{ id: '365599949825511424', orderItemId: '23', status: 'pending', afterSaleType: type,
      qty, requestedQty: qty, requestedRefundAmount: (0.01 * qty).toFixed(2), refundAmount: (0.01 * qty).toFixed(2),
      salePrice: '0.01', shippedQty: type === 'return_refund' ? qty : 0, unshippedQty: type === 'refund' ? qty : 0 }],
    orderDetail: { status: shippedQty === 0 ? 'paid' : 'partial_shipped', items: [{ id: '23', qty: orderQty, shippedQty, salePrice: '0.01' }] }
  });
  review.loadAfterSaleDetail = () => {};
  review.showReviewModal();
  return review;
}

test.beforeEach(() => {
  requests.length = 0; toasts.length = 0;
  global.wx = { showLoading() {}, hideLoading() {}, showToast: value => toasts.push(value.title) };
});

test('待发货商品不能改成退货退款，返回报单选项保留，按仅退款提交剩余一件', async () => {
  const review = reviewPage();
  assert.equal(review.data.reviewItems[0].reviewReturnQtyLimit, 0);
  review.chooseReviewType({ currentTarget: { dataset: { index: 0, type: 'return_refund' } } });
  assert.equal(review.data.reviewItems[0].reviewType, 'refund');
  assert.match(toasts[0], /尚未发货/);
  review.changeReturnPurchaseOrder({ detail: { value: ['return'] } });
  await review.submitReview();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].data, {
    decision: 'approve', rejectReason: null, returnPurchaseOrder: true,
    itemResults: [{ afterSaleItemId: '365599949825511424', orderItemId: '23', decision: 'approve',
      rejectReason: null, qty: 1, refundAmount: '0.01', afterSaleType: 'refund' }]
  });
});

test('提交时再次拦截未发货退货退款，兼容旧售后单手动改回仅退款', async () => {
  const review = reviewPage(0, 'return_refund');
  await review.submitReview();
  assert.equal(requests.length, 0);
  assert.match(toasts[0], /尚未发货/);
  review.chooseReviewType({ currentTarget: { dataset: { index: 0, type: 'refund' } } });
  await review.submitReview();
  assert.equal(requests[0].data.itemResults[0].afterSaleType, 'refund');
});

test('部分发货切换退货退款时只允许已发数量，并按新数量调整金额', async () => {
  const review = reviewPage(1, 'refund', 2, 3);
  review.chooseReviewType({ currentTarget: { dataset: { index: 0, type: 'return_refund' } } });
  const item = review.data.reviewItems[0];
  assert.equal(item.reviewQtyLimit, 1);
  assert.equal(item.reviewQty, '1');
  assert.equal(item.reviewAmount, '0.01');
  review.increaseReviewQty({ currentTarget: { dataset: { index: 0 } } });
  assert.equal(item.reviewQty, '1');
  await review.submitReview();
  assert.equal(requests[0].data.itemResults[0].afterSaleType, 'return_refund');
  assert.equal(requests[0].data.itemResults[0].qty, 1);
});

test('全部已发商品只允许退货退款，当前发货信息缺失时阻止审核', async () => {
  const review = reviewPage(2, 'return_refund', 1, 2);
  assert.equal(review.data.reviewItems[0].reviewRefundQtyLimit, 0);
  review.chooseReviewType({ currentTarget: { dataset: { index: 0, type: 'refund' } } });
  assert.equal(review.data.reviewItems[0].reviewType, 'return_refund');
  await review.submitReview();
  assert.equal(requests.length, 1);
  requests.length = 0;
  review.showReviewModal();
  review.data.reviewItems[0].currentShippedQty = null;
  review.data.reviewItems[0].currentUnshippedQty = null;
  await review.submitReview();
  assert.equal(requests.length, 0);
  assert.match(toasts.at(-1), /发货信息缺失/);
});

test('备货中的订单已退款一件后，未备货数量不会重复扣减', async () => {
  getHandler = url => url.startsWith('/orders/')
    ? { status: 'stocking', items: [{ id: '23', qty: 2, unpreparedQty: 1, salePrice: '0.01' }] }
    : { items: [{ status: 'refunded', items: [{ orderItemId: '23', status: 'refunded', qty: 1,
      shippedQty: 0, unshippedQty: 1, refundAmount: '0.01', afterSaleType: 'refund' }] }] };
  const application = page(applyConfig);
  await application.loadOrderDetail('10');
  assert.deepEqual(application.data.splitItems.map(item => [item.type, item.qty]), [['refund', 1]]);
});

test('只展示未备货商品，同一规格的数量上限按未备货件数', async () => {
  getHandler = url => url.startsWith('/orders/')
    ? { status: 'stocking', items: [
      { id: '23', qty: 3, unpreparedQty: 2, salePrice: '10.00' },
      { id: '24', qty: 1, unpreparedQty: 0, salePrice: '10.00' }
    ] }
    : { items: [] };
  const application = page(applyConfig);
  await application.loadOrderDetail('10');
  assert.deepEqual(application.data.splitItems.map(item => [item.orderItemId, item.type, item.qty, item.maxRefundAmount]),
    [['23', 'refund', 2, 20]]);
  application.toggleSelectAll();
  application.increaseRefundQty({ currentTarget: { dataset: { index: 0 } } });
  assert.equal(application.data.selectedItems[0].selectedQty, '2');
});


test('优惠订单没有人工改价版本，也必须按优惠成交额而不是原价申请退款', async () => {
  const reads = [];
  getHandler = url => {
    reads.push(url);
    if (url.endsWith('/pricing')) return { promotions: { discountAmount: 15 }, items: [{ orderItemId: '23', settlementAmount: '85.00' }] };
    if (url.startsWith('/orders/')) return { status: 'stocking', priceRevision: 0, promotionDiscount: '15.00', items: [{ id: '23', qty: 1, unpreparedQty: 1, salePrice: '100.00' }] };
    return { items: [] };
  };
  const application = page(applyConfig);await application.loadOrderDetail('10');
  assert.ok(reads.includes('/orders/10/pricing'));
  assert.equal(application.data.splitItems[0].maxRefundAmount, 85);
  assert.equal(application.data.splitItems[0].salePrice, 85);
});


test('优惠后均摊单价含半分时，部分退款后的最后一件按剩余成交额82.60元申请', async () => {
  getHandler = url => {
    if (url.endsWith('/pricing')) return { items: [{ orderItemId: '23', settlementAmount: '165.21' }] };
    if (url.startsWith('/orders/')) return { status: 'stocking', priceRevision: 0, promotionDiscount: '43.45', items: [{ id: '23', qty: 2, unpreparedQty: 1, salePrice: '99.99' }] };
    return { items: [{ status: 'refunded', items: [{ orderItemId: '23', status: 'refunded', qty: 1,
      shippedQty: 0, unshippedQty: 1, refundAmount: '82.61', afterSaleType: 'refund' }] }] };
  };
  const application = page(applyConfig);await application.loadOrderDetail('10');
  assert.equal(application.data.splitItems.length, 1);
  assert.equal(application.data.splitItems[0].type, 'refund');
  assert.equal(application.data.splitItems[0].maxRefundAmount, 82.60);
});

test('申请原因和补充说明共同提交到原 reason 字段，不增加接口参数', async () => {
  const application = page(applyConfig);
  const item = { orderItemId: '23', productId: '24', type: 'refund', qty: 1, selectedQty: 1,
    salePrice: 198, inputAmount: '198.00', maxRefundAmount: 198 };
  Object.assign(application.data, { orderId: '10', order: {}, splitItems: [item], selectedItems: [item],
    reason: '尺码不符', reasonText: ' 上身偏大，申请退货 ' });
  global.wx.showModal = () => {};
  await application.submitAfterSale();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/after-sales');
  assert.equal(requests[0].data.reason, '尺码不符\n上身偏大，申请退货');
  assert.deepEqual(Object.keys(requests[0].data).sort(), ['evidenceUrls', 'items', 'orderId', 'reason', 'refundQuoteToken']);
});

test('验收加减遵守已合格、已处置和实收边界，不能重复增加已处置库存', () => {
  const inspection = page(reviewConfig);
  inspection.data.inspectionItems = [{ qty: 5, receivedQty: 4, acceptedQty: 2, minimumAcceptedQty: 2, disposedQty: 1 }];
  const change = (field, delta) => inspection.adjustInspectionQty({ currentTarget: { dataset: { index: 0, field, delta } } });
  change('acceptedQty', -1);
  assert.equal(inspection.data.inspectionItems[0].acceptedQty, 2);
  change('receivedQty', -1);
  change('receivedQty', -1);
  assert.equal(inspection.data.inspectionItems[0].receivedQty, 3);
  change('acceptedQty', 1);
  assert.equal(inspection.data.inspectionItems[0].acceptedQty, 2);
  inspection.data.inspectionSaving = true;
  change('receivedQty', 1);
  assert.equal(inspection.data.inspectionItems[0].receivedQty, 3);
});
