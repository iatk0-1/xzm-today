const { parseDate } = require('../../utils/date');
const { getErrorMessage } = require('../../utils/error');
const pageSync = require('../../utils/pageSync');
// miniprogram/pages/orderList/orderList.js
const api = require('../../utils/api');
const promotionDisplay = require('../../utils/skuPromotionDisplay');
const auth = require('../../utils/auth');
const clipboard = require('../../utils/clipboard');
const orderNavigation = require('../../utils/orderNavigation');
const customerServiceOrder = require('../../utils/customerServiceOrder');
const customerServiceNavigation = require('../../utils/customerServiceNavigation');
const afterSaleEligibility = require('../../utils/afterSaleEligibility');
const paymentTimeout = require('../../utils/orderPaymentTimeout');

// 状态映射（前端中文 -> 后端英文）
const STATUS_MAP = {
  '全部': null,
  '待付款': 'pending',
  '备货中': 'stocking',
  '待发货': 'paid',
  '部分发货': 'partial_shipped',
  '已发货': 'shipped',
  '已完成': 'completed',
  '退款/售后': 'after_sale',
  '已关闭': 'cancelled'
};

// 后端状态 -> 前端中文显示
const STATUS_DISPLAY_MAP = {
  'pending': '待付款',
  'stocking': '备货中',
  'paid': '待发货',
  'partial_shipped': '部分发货',
  'shipped': '已发货',
  'completed': '已完成',
  'cancelled': '已关闭'
};

Page(pageSync.wrap({
  onOrderTouchStart: orderNavigation.onTouchStart,
  onOrderTouchMove: orderNavigation.onTouchMove,
  onOrderTouchEnd: orderNavigation.onTouchEnd,
  onOrderTouchCancel: orderNavigation.onTouchCancel,

  data: {
    tabs: ['全部', '待付款', '备货中', '待发货', '部分发货', '已发货', '已完成', '退款/售后', '已关闭'],
    currentTab: '全部',
    orders: [],
    isLoading: true
  },

  refreshOrder: async function(id) {
    await pageSync.updateList(this, [{ entity: 'orders', id: String(id) }], {
      entity: 'orders', field: 'orders', url: id => '/orders/' + id,
      normalize: order => ({ ...order, ...afterSaleEligibility.applicationState(order), items: promotionDisplay.orderItemPrices(order, null), statusDisplay: STATUS_DISPLAY_MAP[order.status] || order.status, createdAtDisplay: this.formatTime(order.createdAt), latestShippedAtDisplay: this.formatTime(order.latestShippedAt), customerServiceCard: customerServiceOrder.orderCard(order) }),
      matches: order => !STATUS_MAP[this.data.currentTab] || STATUS_MAP[this.data.currentTab] === 'after_sale'
        || order.status === STATUS_MAP[this.data.currentTab]
    });
  },

  onLoad: function(options) {
    const statusMap = {
      'all': '全部',
      'pay': '待付款',
      'stocking': '备货中',
      'paid': '待发货',
      'shipped': '已发货',
      'completed': '已完成',
      'refund': '退款/售后',
      'closed': '已关闭'
    };

    if (options.status && statusMap[options.status]) {
      this.setData({ currentTab: statusMap[options.status] });
    }
    this.loadOrders();
  },

  switchTab: function(e) {
    const tab = e.currentTarget.dataset.tab;
    this.setData({ currentTab: tab }, () => {
      this.loadOrders();
    });
  },

  goToDetail: function(e) {
    if (!orderNavigation.canNavigate(this, e)) return;
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({
      url: `/pages/orderDetail/orderDetail?id=${id}`
    });
  },

  // 客服按钮位于可点击的订单卡片内，拦住 tap 冒泡。
  stopCardTap: function() {},

  handleCustomerServiceContact: function(e) {
    customerServiceNavigation.openFromContact(e);
  },

  copyOrderNo: function(e) {
    clipboard.copyText(e.currentTarget.dataset.orderNo, '订单号');
  },

  // 查看物流轨迹
  viewLogistics: function(e) {
    const shipmentId = e.currentTarget.dataset.shipmentId;
    const orderId = e.currentTarget.dataset.orderId || '';
    if (!shipmentId) {
      wx.showToast({ title: '暂无发货单信息', icon: 'none' });
      return;
    }

    wx.navigateTo({
      url: `/pages/shipmentTraceDetail/shipmentTraceDetail?shipmentId=${shipmentId}&orderId=${orderId}`
    });
  },

  // 改造：从后端 API 获取订单列表
  loadOrders: async function() {
    this.setData({ isLoading: true, orders: [] });
    wx.showLoading({ title: '加载订单中...' });

    try {
      await auth.ensureAuthenticated({ silent: true });

      const backendStatus = STATUS_MAP[this.data.currentTab];
      const params = {};
      if (backendStatus) {
        params.status = backendStatus;
      }
      params.page = 1;
      params.size = 20;

      const res = await api.get('/orders/query', params);

      // 后端返回格式：{ items: [...], total: N, page: 1, size: 20 }
      const orders = (res.content || res.items || []).map(order => ({
        ...order,
        ...afterSaleEligibility.applicationState(order),
        items: promotionDisplay.orderItemPrices(order, null),
        statusDisplay: STATUS_DISPLAY_MAP[order.status] || order.status,
        createdAtDisplay: this.formatTime(order.createdAt), latestShippedAtDisplay: this.formatTime(order.latestShippedAt),
        customerServiceCard: customerServiceOrder.orderCard(order)
      }));

      wx.hideLoading();
      this.setData({ orders, isLoading: false });
    } catch (err) {
      wx.hideLoading();
      console.error('获取订单失败:', err);
      wx.showToast({ title: getErrorMessage(err, '获取订单失败'), icon: 'none' });
    }
  },

  formatTime: function(raw) {
    if (!raw) return '';

    try {
      var date;
      if (typeof raw === 'number') {
        date = new Date(raw < 1e10 ? raw * 1000 : raw);
      } else if (raw instanceof Array) {
        date = new Date(raw[0], raw[1] - 1, raw[2], raw[3] || 0, raw[4] || 0, raw[5] || 0);
      } else {
        date = parseDate(String(raw));
      }

      if (isNaN(date.getTime())) return String(raw);

      var pad = function(value) { return value < 10 ? '0' + value : '' + value; };
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
        + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
    } catch (err) {
      return String(raw);
    }
  },

  // 确认收货：优先调微信组件，不可用时降级弹框
  confirmReceipt: async function(e) {
    var orderId = e.currentTarget.dataset.id;
    var order = (this.data.orders || []).find(function(o) { return String(o.id) === String(orderId); });
    if (!order) return;

    var app = getApp();
    if (order.payAmount != null && Number(order.payAmount) === 0 && !order.payTxnId) {
      app.pendingConfirmOrderId = null;
      this.fallbackConfirm(orderId);
      return;
    }
    app.pendingConfirmOrderId = orderId;
    var self = this;

    if (typeof wx.openBusinessView !== 'function') {
      app.pendingConfirmOrderId = null;
      this.fallbackConfirm(orderId);
      return;
    }

    wx.openBusinessView({
      businessType: 'weappOrderConfirm',
      extraData: {
        merchant_id: order.merchantId || '',
        merchant_trade_no: order.outTradeNo || '',
        transaction_id: order.payTxnId || ''
      },
      fail: function(err) {
        console.error('[确认收货-列表] 组件打开失败:', JSON.stringify(err));
        app.pendingConfirmOrderId = null;
        self.fallbackConfirm(orderId);
      }
    });
  },

  fallbackConfirm: function(orderId) {
    var self = this;
    wx.showModal({
      title: '确认收货',
      content: '确认已收到商品？',
      confirmColor: '#111111',
      success: function(modalRes) {
        if (!modalRes.confirm) return;
        wx.showLoading({ title: '处理中...' });
        api.post('/orders/' + orderId + '/receive')
          .then(function() {
            wx.hideLoading();
            wx.showToast({ title: '交易完成', icon: 'success' });
            self.refreshOrder(orderId);
          })
          .catch(function(err) {
            wx.hideLoading();
            wx.showToast({ title: getErrorMessage(err, '操作失败'), icon: 'none' });
          });
      }
    });
  },

  requestRefund: function(e) {
    const orderId = e.currentTarget.dataset.id;
    const order = (this.data.orders || []).find(item => String(item.id) === String(orderId));
    if (!afterSaleEligibility.canApply(order)) return;
    wx.navigateTo({
      url: `/pages/afterSaleApply/afterSaleApply?orderId=${orderId}`
    });
  },

  // 立即支付
  payOrder: async function(e) {
    const orderId = e.currentTarget.dataset.id;
    const order = this.data.orders.find(item => String(item.id) === String(orderId));
    try {
      const payRes = await api.post(`/orders/${orderId}/pay/wechat`);
      if (payRes && payRes.paid === true) {
        wx.showToast({ title: '支付成功', icon: 'success' });
        this.refreshOrder(orderId);
        return;
      }
      // 后端返回字段是 package，不是 packageValue
      const packageValue = payRes.package || payRes.packageValue;
      if (payRes && packageValue) {
        wx.requestPayment({
          timeStamp: payRes.timeStamp.toString(),
          nonceStr: payRes.nonceStr,
          package: packageValue,
          signType: payRes.signType || 'RSA',
          paySign: payRes.paySign,
          success: () => {
            wx.showToast({ title: '支付成功', icon: 'success' });
            this.refreshOrder(orderId);
          },
          fail: (err) => {
            if (err.errMsg === 'requestPayment:fail cancel') {
              if (order && order.specialOfferPaymentDeadline) {
                paymentTimeout.showCancelledPayment(wx, api, order, () => this.refreshOrder(orderId));
              }
            } else {
              wx.showModal({ title: '支付失败', content: getErrorMessage(err, '支付未完成，请在订单列表核对支付状态后继续支付'), showCancel: false });
            }
          }
        });
      }
    } catch (err) {
      wx.showModal({ title: '支付准备失败', content: getErrorMessage(err, '支付准备失败，请稍后重试'), showCancel: false });
    }
  },

  // 取消订单
  cancelOrder: async function(e) {
    const orderId = e.currentTarget.dataset.id;
    const order = this.data.orders.find(item => String(item.id) === String(orderId));

    wx.showModal({
      title: '取消订单',
      content: await paymentTimeout.cancelOrderMessage(api, order),
      confirmColor: '#111111',
      success: async (res) => {
        if (res.confirm) {
          wx.showLoading({ title: '处理中...' });
          try {
            await api.post(`/orders/${orderId}/cancel`);
            wx.hideLoading();
            wx.showToast({ title: '订单已取消', icon: 'success' });
            this.refreshOrder(orderId);
          } catch (err) {
            wx.hideLoading();
            wx.showToast({ title: getErrorMessage(err, '操作失败'), icon: 'none' });
          }
        }
      }
    });
  }
}, async function(changes) {
  for (const change of changes.filter(item => item.entity === 'orders')) await this.refreshOrder(change.id);
}));
