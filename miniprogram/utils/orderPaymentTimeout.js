const { dateTimestamp } = require('./date');

function hasReadyStock(order) {
  return !!order && Array.isArray(order.items) && order.items.some(item => Number(item.readyStockQty) > 0
    || (Array.isArray(item.bundleConfig) && item.bundleConfig.some(sub => Number(sub.readyStockQty) > 0)));
}

function paymentTimeoutMinutes(order) { return hasReadyStock(order) ? 3 : 30; }

function paymentDeadline(order, createdAt) {
  return order && order.specialOfferPaymentDeadline
    ? dateTimestamp(order.specialOfferPaymentDeadline)
    : dateTimestamp(createdAt) + paymentTimeoutMinutes(order) * 60000;
}

function cancelPaymentMessage(order) {
  if (order && order.specialOfferPaymentDeadline) {
    return paymentDeadline(order) > Date.now()
      ? '特价订单仅保留30秒，到期将自动取消，请尽快支付哦～'
      : '特价订单的30秒支付时间已到，系统正在核对支付状态。';
  }
  return hasReadyStock(order)
    ? '含现货的订单只保留3分钟，到期将自动取消订单，请尽快支付哦~'
    : '订单只保留30分钟，到期将自动取消订单，请尽快支付哦~';
}

async function specialOfferCancellationNotice(api, order) {
  if (!order || !order.specialOfferPaymentDeadline) return '';
  try {
    const response = await api.get('/orders/' + encodeURIComponent(String(order.id)) + '/special-offer-cancellation-notice');
    if (response && response.message) return response.message;
  } catch (_) {
    // 网络异常时仍提示跑单规则。
  }
  return '对于特价商品，如果未支付取消订单，会记录跑单行为哦～';
}

async function showCancelledPayment(wx, api, order, onClose) {
  const notice = await specialOfferCancellationNotice(api, order);
  const content = cancelPaymentMessage(order) + (notice ? '\n\n' + notice : '');
  wx.showModal({ title: '支付已取消', content, showCancel: false, success: onClose });
}

async function cancelOrderMessage(api, order) {
  const notice = await specialOfferCancellationNotice(api, order);
  return '确定要取消该订单吗？取消后库存将释放' + (notice ? '\n\n' + notice : '');
}

module.exports = { hasReadyStock, paymentTimeoutMinutes, paymentDeadline, cancelPaymentMessage, showCancelledPayment, cancelOrderMessage };
