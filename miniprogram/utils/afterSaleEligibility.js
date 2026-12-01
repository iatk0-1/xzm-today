const EXHAUSTED_MESSAGE = '售后次数已用尽，请联系客服协商处理';
const SHIPPED_MESSAGE = '订单已发货，无法申请售后，请联系客服协商处理';
const STOCKING_ONLY_MESSAGE = '只有备货中的订单可以申请售后，请联系客服协商处理';
const QUICK_ORDER_MESSAGE = '快捷开单的售后请联系客服，由商家协商处理';

function applicationState(order) {
  const visible = !!order && order.status === 'stocking' && !order.quickOrder;
  const count = Number(order && order.afterSaleSummary && order.afterSaleSummary.applicationCount) || 0;
  return { afterSaleVisible: visible, afterSaleExhausted: count >= 2 };
}

function blockedMessage(order) {
  if (order && order.quickOrder) return QUICK_ORDER_MESSAGE;
  const state = applicationState(order);
  if (!state.afterSaleVisible) {
    return order && ['shipped', 'completed'].includes(order.status)
      ? SHIPPED_MESSAGE : STOCKING_ONLY_MESSAGE;
  }
  return state.afterSaleExhausted ? EXHAUSTED_MESSAGE : '';
}

function canApply(order) {
  const message = blockedMessage(order);
  if (!message) return true;
  wx.showModal({ title: '售后提示', content: message, showCancel: false, confirmColor: '#111111' });
  return false;
}

module.exports = { applicationState, blockedMessage, canApply, EXHAUSTED_MESSAGE };
