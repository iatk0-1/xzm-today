const { parseDate } = require('../../utils/date');
const { getErrorMessage } = require('../../utils/error');
const pageSync = require('../../utils/pageSync');
// miniprogram/pages/orderDetail/orderDetail.js
const api = require('../../utils/api');
const promotionDisplay = require('../../utils/skuPromotionDisplay');
const paymentTimeout = require('../../utils/orderPaymentTimeout');
const auth = require('../../utils/auth');
const clipboard = require('../../utils/clipboard');
const orderNavigation = require('../../utils/orderNavigation');
const { getExpressName } = require('../../utils/expressCompany');
const customerServiceOrder = require('../../utils/customerServiceOrder');
const customerServiceNavigation = require('../../utils/customerServiceNavigation');
const afterSaleEligibility = require('../../utils/afterSaleEligibility');
const specChangeHistory = require('../../utils/orderSpecChangeHistory');
const quickOrder = require('../../utils/quickOrder');

Page(pageSync.wrap({
  onOrderTouchStart: orderNavigation.onTouchStart,
  onOrderTouchMove: orderNavigation.onTouchMove,
  onOrderTouchEnd: orderNavigation.onTouchEnd,
  onOrderTouchCancel: orderNavigation.onTouchCancel,

  data: {
    specChanges: [], specChangesError: '', specChangesLoading: false,
    pricing: null,
    promotionRows: [], promotionExpanded: false,
    order: null,
    shippingSubscription: null,
    isLoading: true,
    countdownText: '',
    paymentExpired: false,
    afterSaleRecords: [],
    shipments: [],       // 多个发货单（支持分批发货）
    logisticsTraceList: [],  // 多个发货单的物流轨迹
    logisticsTraceMap: {},
    changeRequests: [],
    changeRequestSummary: ''
  },

  onLoad: function(options) {
    this._orderDetailVisible = true;
    this.fromCustomerService = options.fromCustomerService === '1';
    if (options.outTradeNo) {
      this.loadPaymentOrder(options.outTradeNo);
      return;
    }
    if (options.id) {
      this.orderId = options.id;
      this.loadOrderDetail(options.id);
    } else {
      wx.showToast({ title: '订单参数丢失', icon: 'none' });
    }
  },

  loadPaymentOrder: async function(outTradeNo) {
    try {
      await auth.ensureAuthenticated({ silent: true });
      const result = await api.get('/orders/payment-order', { outTradeNo });
      this.orderId = result.orderId;
      await this.loadOrderDetail(result.orderId);
    } catch (error) { wx.showToast({ title: getErrorMessage(error, '支付订单加载失败，请从订单列表进入'), icon: 'none' }); }
  },

  onShow: function() {
    this._orderDetailVisible = true;
    const order = this.data.order;
    if (order && order.status === 'pending' && order.createdAt) this.startCountdown(order.createdAt);
  },

  onHide: function() {
    this._orderDetailVisible = false;
    this.stopCountdown();
  },

  onUnload: function() {
    this._orderDetailVisible = false;
    this.stopCountdown();
  },

  // 改造：从后端 API 获取订单详情
  loadOrderDetail: async function(orderId, options = {}) {
    const showLoading = options.silent !== true && this._orderDetailVisible !== false;
    if (showLoading) wx.showLoading({ title: '加载中...' });

    try {
      await auth.ensureAuthenticated({ silent: true });
      if (this.fromCustomerService && auth.isAdmin()) {
        if (showLoading) wx.hideLoading();
        wx.redirectTo({ url: `/pages/adminOrderDetail/adminOrderDetail?id=${orderId}` });
        return;
      }
      const res = await api.get(`/orders/${orderId}`);
      Object.assign(res, promotionDisplay.orderAmounts(res));
      Object.assign(res, afterSaleEligibility.applicationState(res));
      if (showLoading) wx.hideLoading();
      const pricing = (Number(res.priceRevision) > 0 || Number(res.promotionDiscount) > 0) ? await api.get(`/orders/${orderId}/pricing`) : null;
      if (pricing) (pricing.items || []).forEach(row => { row.unitPriceDisplay = (Number(row.settlementAmount) / Math.max(1, Number(row.qty || 1))).toFixed(2); });
      res.items = promotionDisplay.orderItemPrices(res, pricing);
      // 附加格式化字段
      res.statusDisplay = this.getOrderStatusDisplay(res.status);
      res.createdAtDisplay = this.formatTime(res.createdAt);
      
      // 预处理商品项的实发/售后总数对比，解决套装商品主项数量与子项售后件数单位不一致的问题
      if (res && res.items) {
        res.items.forEach(item => {
          if (item.bundleConfig && item.bundleConfig.length > 0) {
            const piecesPerBundle = item.bundleConfig.reduce((sum, sub) => sum + (sub.count || 0), 0);
            item.totalOrderQty = piecesPerBundle * (item.qty || 1);
          } else {
            item.totalOrderQty = item.qty || 1;
          }
        });
      }
      
      this.setData({ pricing, promotionRows: promotionDisplay.discountRows(pricing && pricing.promotions && pricing.promotions.applied),
        order: res, customerServiceCard: customerServiceOrder.orderCard(res), isLoading: false });
      if (res.quickOrder && Number(res.payAmount) === 0) {
        quickOrder.flushSubscriptions(api, wx);
        api.get(`/quick-orders/orders/${orderId}/subscription-config`)
          .then(config => { if (this.data.order && String(this.data.order.id) === String(orderId)) this.setData({ shippingSubscription: config }); })
          .catch(() => {});
      } else this.setData({ shippingSubscription: null });

      // 加载售后记录
      specChangeHistory.load(this, api, orderId);
      this.loadAfterSaleRecords(orderId);
      this.loadChangeRequests(orderId);

      // 如果是已发货/部分发货/已支付订单，加载物流信息
      if (res.status === 'shipped'
        || res.status === 'paid'
        || res.status === 'partial_shipped'
        || res.status === 'completed') {
        this.loadShipmentInfo(orderId);
      }

      // 如果是待支付订单，启动倒计时
      if (res.status === 'pending' && res.createdAt) {
        this.startCountdown(res.createdAt);
      } else {
        this.stopCountdown();
        this.setData({ countdownText: '', paymentExpired: false });
      }
    } catch (err) {
      if (showLoading) wx.hideLoading();
      wx.showToast({ title: getErrorMessage(err, '拉取订单失败'), icon: 'none' });
      console.error(err);
    }
  },

  retrySpecChanges() { return specChangeHistory.load(this, api, this.data.order.id); },
  subscribeShipping() {
    if (this._subscribingShipping || !this.data.order || !this.data.shippingSubscription) return;
    this._subscribingShipping = true;
    const attempt = quickOrder.requestShippingSubscription(wx, this.data.shippingSubscription);
    attempt.then(result => quickOrder.saveSubscription(api, wx, this.data.order.id, result)
      .then(() => wx.showToast({ title: result && result.result === 'accept' ? '已订阅发货提醒' : '未订阅发货提醒', icon: 'none' })))
      .finally(() => { this._subscribingShipping = false; });
  },
  togglePromotionDetails: function() { this.setData({ promotionExpanded: !this.data.promotionExpanded }); },

  getOrderStatusDisplay: function(status) {
    const map = {
      'pending': '待付款',
      'stocking': '备货中',
      'paid': '待发货',
      'partial_shipped': '部分发货',
      'shipped': '已发货',
      'completed': '已完成',
      'cancelled': '已取消'
    };
    return map[status] || status;
  },

  formatTime: function(raw) {
    if (!raw) return '';
    try {
      var d;
      if (typeof raw === 'number') {
        // 秒级时间戳（< 1e10）转毫秒，否则直接当毫秒
        d = new Date(raw < 1e10 ? raw * 1000 : raw);
      } else if (raw instanceof Array) {
        // Jackson 默认序列化 LocalDateTime 为 [年,月,日,时,分,秒,纳秒]
        d = new Date(raw[0], raw[1] - 1, raw[2], raw[3] || 0, raw[4] || 0, raw[5] || 0);
      } else {
        d = parseDate(String(raw));
      }
      if (isNaN(d.getTime())) return String(raw);
      var pad = function(n) { return n < 10 ? '0' + n : '' + n; };
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    } catch (e) {
      return String(raw);
    }
  },

  // 加载售后记录
  loadAfterSaleRecords: async function(orderId) {
    try {
      const res = await api.get('/after-sales/query', { orderId: orderId, page: 1, size: 100 });
      const records = (res.content || []).map(item => ({
        ...item,
        typeDisplay: item.type === 'refund' ? '仅退款' : '退货退款',
        statusDisplay: item.status === 'cancelled' && item.rejectReason ? '已关闭' : this.getAfterSaleStatusDisplay(item.status)
      }));
      this.setData({ afterSaleRecords: records });
    } catch (err) {
      console.error('加载售后记录失败:', err);
    }
  },

  getAfterSaleStatusDisplay: function(status) {
    const map = {
      'pending': '待审核',
      'approved': '已同意',
      'rejected': '已拒绝',
      'received': '已收货',
      'refunded': '已退款',
      'cancelled': '已撤销'
    };
    return map[status] || status;
  },

  // 加载物流信息（支持分批发货）
  loadShipmentInfo: async function(orderId) {
    try {
      const shipments = await api.get(`/orders/${orderId}/shipments/detail`);
      if (shipments && shipments.length > 0) {
        // 格式化每条发货单的快递公司名称和时间
        var self = this;
        shipments.forEach(function(s) {
          s.expressName = getExpressName(s.expressCode);
          s.shippedAtDisplay = self.formatTime(s.shippedAt);
        });
        this.setData({ shipments });
        this.loadLogisticsTraceList(orderId);
      }
    } catch (err) {
      console.error('加载物流信息失败:', err);
    }
  },

  // 加载多个发货单的物流轨迹列表
  loadLogisticsTraceList: async function(orderId) {
    try {
      const traceList = await api.get(`/orders/${orderId}/shipments/trace`);
      if (traceList) {
        var self = this;
        var traceMap = {};
        traceList.forEach(function(trace) {
          var nodes = (trace.nodes || []).map(function(node, index) {
            return {
              ...node,
              timeDisplay: self.formatTime(node.time),
              isLatest: index === 0
            };
          });
          var previousTrace = self.data.logisticsTraceMap[trace.shipmentId];
          var expanded = !!(previousTrace && previousTrace.expanded);
          traceMap[trace.shipmentId] = {
            ...trace,
            nodes: nodes,
            expanded: expanded,
            visibleNodes: expanded ? nodes : nodes.slice(0, 1),
            latestNode: nodes.length > 0 ? nodes[0] : null
          };
        });
        this.setData({ logisticsTraceMap: traceMap });
      }
    } catch (err) {
      console.error('加载物流轨迹失败:', err);
    }
  },

  // 每个发货单独立展开或收缩物流轨迹
  toggleShipmentTrace: function(e) {
    const shipmentId = e.currentTarget.dataset.id;
    const trace = this.data.logisticsTraceMap[shipmentId];
    if (!trace || trace.nodes.length <= 1) return;
    const expanded = !trace.expanded;
    this.setData({
      [`logisticsTraceMap.${shipmentId}.expanded`]: expanded,
      [`logisticsTraceMap.${shipmentId}.visibleNodes`]: expanded ? trace.nodes : trace.nodes.slice(0, 1)
    });
  },

  // 进入单个发货单的物流轨迹详情页
  viewShipmentTrace: function(e) {
    const shipmentId = e.currentTarget.dataset.id;
    const orderId = this.data.order ? this.data.order.id : '';
    wx.navigateTo({
      url: `/pages/shipmentTraceDetail/shipmentTraceDetail?shipmentId=${shipmentId}&orderId=${orderId}`
    });
  },

  // 预览面单 PDF
  previewWaybill: function(e) {
    const url = e.currentTarget.dataset.url;
    if (url) {
      wx.previewImage({
        urls: [url],
        success: () => {
          wx.showToast({ title: '请尽快打印面单', icon: 'none', duration: 2000 });
        }
      });
    }
  },

  // 启动支付倒计时
  startCountdown: function(createdAt) {
    this.stopCountdown();
    if (this._orderDetailVisible === false) return;
    const deadline = paymentTimeout.paymentDeadline(this.data.order, createdAt);

    // 立即计算一次
    if (this.updateCountdown(deadline) === false) return;

    // 每秒更新一次
    this.countdownTimer = setInterval(() => {
      this.updateCountdown(deadline);
    }, 1000);
  },

  stopCountdown: function() {
    if (this.countdownTimer) clearInterval(this.countdownTimer);
    if (this._countdownRefreshTimer) clearTimeout(this._countdownRefreshTimer);
    this.countdownTimer = null;
    this._countdownRefreshTimer = null;
  },

  // 更新倒计时显示
  updateCountdown: function(deadline) {
    if (this._orderDetailVisible === false || !Number.isFinite(deadline)) return false;
    const now = new Date().getTime();
    const remaining = deadline - now;

    if (remaining <= 0) {
      // 已超时
      const specialOffer = !!(this.data.order && this.data.order.specialOfferPaymentDeadline);
      this.setData({ paymentExpired: specialOffer, countdownText: specialOffer
        ? '支付时间已到，正在核对支付状态' : '订单已超时，将自动取消' });
      if (this.countdownTimer) clearInterval(this.countdownTimer);
      this.countdownTimer = null;
      const orderId = this.data.order && this.data.order.id;
      const refreshKey = String(orderId) + ':' + deadline;
      // 后端自动取消有延迟；同一次超时只核对一次，不能由 pending 响应重新启动轮询。
      if (orderId && this._timeoutRefreshKey !== refreshKey && !this._countdownRefreshTimer) {
        this._countdownRefreshTimer = setTimeout(() => {
          this._countdownRefreshTimer = null;
          if (this._orderDetailVisible === false || !this.data.order
              || String(this.data.order.id) !== String(orderId) || this.data.order.status !== 'pending') return;
          this._timeoutRefreshKey = refreshKey;
          return this.loadOrderDetail(orderId, { silent: true });
        }, specialOffer ? 3500 : 2000);
      }
      return false;
    }

    // 计算剩余分钟和秒数
    const totalSeconds = Math.ceil(remaining / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;

    const minutesStr = minutes.toString().padStart(2, '0');
    const secondsStr = seconds.toString().padStart(2, '0');

    this.setData({
      countdownText: `剩余支付时间：${minutesStr}:${secondsStr}`,
      paymentExpired: false
    });
  },

  // 一键复制订单号
  copyOrderSn: function() {
    var order = this.data.order || {};
    clipboard.copyText(order.id, '订单号');
  },

  copyExpressNo: function(e) {
    clipboard.copyText(e.currentTarget.dataset.expressNo, '快递单号');
  },

  copyRecipientInfo: function() {
    var order = this.data.order || {};
    clipboard.copyRecipient(order);
  },

  loadChangeRequests: async function(orderId) {
    try {
      const changeRequests = await api.get(`/orders/${orderId}/change-requests`);
      const requests = changeRequests || [];
      const pendingCount = requests.filter(item => item.status === 'pending').length;
      const approvedCount = requests.filter(item => item.status === 'approved').length;
      const rejectedCount = requests.filter(item => item.status === 'rejected').length;
      const cancelledCount = requests.filter(item => item.status === 'cancelled').length;
      const summary = [
        pendingCount ? `待审批 ${pendingCount} 项` : '',
        approvedCount ? `已通过 ${approvedCount} 项` : '',
        rejectedCount ? `已拒绝 ${rejectedCount} 项` : '',
        cancelledCount ? `已关闭 ${cancelledCount} 项` : ''
      ].filter(Boolean).join('，');
      this.setData({ changeRequests: requests, changeRequestSummary: summary });
    } catch (err) { console.error('加载修改申请失败:', err); }
  },

  canSubmitChangeRequest: function() {
    const order = this.data.order || {};
    return ['pending', 'stocking', 'paid'].includes(order.status);
  },

  chooseAddressForChange: function() {
    if (!this.canSubmitChangeRequest()) {
      wx.showToast({ title: '当前订单状态不允许申请修改', icon: 'none' });
      return;
    }
    wx.chooseAddress({
      success: (address) => this.submitAddressChangeRequest(address),
      fail: (err) => {
        if (!err || !String(err.errMsg || '').includes('cancel')) {
          wx.showToast({ title: getErrorMessage(err, '获取微信收货地址失败'), icon: 'none' });
        }
      }
    });
  },

  submitAddressChangeRequest: async function(address) {
    wx.showLoading({ title: '提交中...' });
    try {
      await api.post(`/orders/${this.data.order.id}/change-requests`, {
        recipientName: address.userName,
        recipientPhone: address.telNumber,
        recipientProvince: address.provinceName,
        recipientCity: address.cityName,
        recipientDistrict: address.countyName,
        recipientDetail: address.detailInfo,
        itemRemarks: []
      });
      wx.showToast({ title: '已提交，等待管理员审批', icon: 'success' });
      this.loadChangeRequests(this.data.order.id);
    } catch (err) { wx.showToast({ title: getErrorMessage(err, '提交失败'), icon: 'none' }); }
    finally { wx.hideLoading(); }
  },

  goToProduct: function(e) {
    if (this.data.order && this.data.order.quickOrder) return;
    if (!orderNavigation.canNavigate(this, e)) return;
    const id = e.currentTarget.dataset.productId;
    if (id) wx.navigateTo({ url: `/pages/detail/detail?id=${encodeURIComponent(id)}` });
  },

  editItemRemark: function(e) {
    if (!this.canSubmitChangeRequest()) {
      wx.showToast({ title: '当前订单状态不允许申请修改', icon: 'none' });
      return;
    }
    const index = Number(e.currentTarget.dataset.index);
    const item = this.data.order.items[index];
    if (!item) return;
    wx.showModal({
      title: '修改商品备注',
      editable: true,
      content: item.remark || '',
      placeholderText: '请输入备注内容，留空表示清空',
      success: async (result) => {
        if (!result.confirm) return;
        wx.showLoading({ title: '提交中...' });
        try {
          await api.post(`/orders/${this.data.order.id}/change-requests`, {
            itemRemarks: [{ orderItemId: item.id, remark: result.content || '' }]
          });
          wx.showToast({ title: '备注申请已提交', icon: 'success' });
          this.loadChangeRequests(this.data.order.id);
        } catch (err) { wx.showToast({ title: getErrorMessage(err, '提交失败'), icon: 'none' }); }
        finally { wx.hideLoading(); }
      }
    });
  },

  // 各种按钮的操作逻辑
  payOrder: async function() {
    const order = this.data.order;
    if (this.data.paymentExpired) return;
    try {
      await auth.ensureAuthenticated({ silent: true });
      const payRes = await api.post(`/orders/${this.data.order.id}/pay/wechat`);
      if (payRes && payRes.paid === true) {
        wx.showToast({ title: '支付成功', icon: 'success' });
        this.loadOrderDetail(this.data.order.id);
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
            this.loadOrderDetail(this.data.order.id);
          },
          fail: (err) => {
            if (err.errMsg === 'requestPayment:fail cancel') {
              if (order.specialOfferPaymentDeadline) paymentTimeout.showCancelledPayment(wx, api, order);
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

  confirmReceipt: async function() {
    var order = this.data.order;
    var self = this;

    try {
      await auth.ensureAuthenticated({ silent: true });
    } catch (err) {
      wx.showToast({ title: getErrorMessage(err, '登录状态恢复失败，请稍后重试'), icon: 'none' });
      return;
    }

    // 保存当前订单 ID，供 App.onShow 回调使用
    var app = getApp();
    if (order.payAmount != null && Number(order.payAmount) === 0 && !order.payTxnId) {
      app.pendingConfirmOrderId = null;
      this.fallbackConfirmReceipt();
      return;
    }
    app.pendingConfirmOrderId = order.id;

    // 检查 wx.openBusinessView 是否可用（基础库 >= 2.6.0）
    if (typeof wx.openBusinessView !== 'function') {
      app.pendingConfirmOrderId = null;
      this.fallbackConfirmReceipt();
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
        console.error('[确认收货] 组件打开失败:', JSON.stringify(err));
        app.pendingConfirmOrderId = null;
        self.fallbackConfirmReceipt();
      }
    });
  },

  // 降级方案：弹框确认收货
  fallbackConfirmReceipt: function() {
    var order = this.data.order;
    var self = this;
    wx.showModal({
      title: '确认收货',
      content: '确认已收到商品？',
      confirmColor: '#111111',
      success: function(modalRes) {
        if (!modalRes.confirm) return;
        wx.showLoading({ title: '处理中...' });
        api.post('/orders/' + order.id + '/receive')
          .then(function() {
            wx.hideLoading();
            wx.showToast({ title: '交易完成', icon: 'success' });
            self.loadOrderDetail(order.id);
          })
          .catch(function(err) {
            wx.hideLoading();
            wx.showToast({ title: getErrorMessage(err, '操作失败'), icon: 'none' });
          });
      }
    });
  },

  requestRefund: function() {
    if (!afterSaleEligibility.canApply(this.data.order)) return;
    // 跳转到售后申请页面
    wx.navigateTo({
      url: `/pages/afterSaleApply/afterSaleApply?orderId=${this.data.order.id}`
    });
  },

  handleCustomerServiceContact: function(e) {
    customerServiceNavigation.openFromContact(e);
  },

  viewAfterSaleDetail: function(e) {
    const afterSaleId = e.currentTarget.dataset.id;
    // 跳转到售后详情页
    wx.navigateTo({
      url: `/pages/afterSaleDetail/afterSaleDetail?afterSaleId=${afterSaleId}`
    });
  },

  cancelAfterSale: function(e) {
    const id = String(e.currentTarget.dataset.id);
    const record = this.data.afterSaleRecords.find(item => String(item.id) === id);
    if (!record || record.status !== 'pending' || this._cancellingAfterSale) return;
    wx.showModal({
      title: '撤销申请',
      content: '确定要撤销该售后申请吗？',
      success: async (res) => {
        if (!res.confirm || this._cancellingAfterSale) return;
        this._cancellingAfterSale = true;
        wx.showLoading({ title: '处理中...', mask: true });
        try {
          await auth.ensureAuthenticated({ silent: true });
          await api.post(`/after-sales/${id}/cancel`);
          wx.hideLoading();
          wx.showToast({ title: '已撤销', icon: 'success' });
          await this.loadOrderDetail(this.orderId || this.data.order.id);
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: getErrorMessage(err, '撤销失败'), icon: 'none' });
        } finally {
          this._cancellingAfterSale = false;
        }
      }
    });
  },

  cancelOrder: async function() {
    const order = this.data.order;
    wx.showModal({
      title: '取消订单',
      content: await paymentTimeout.cancelOrderMessage(api, order),
      confirmColor: '#111111',
      success: async (res) => {
        if (res.confirm) {
          wx.showLoading({ title: '处理中...' });
          try {
            await api.post(`/orders/${order.id}/cancel`);
            wx.hideLoading();
            wx.showToast({ title: '订单已取消', icon: 'success' });
            this.loadOrderDetail(order.id);
          } catch (err) {
            wx.hideLoading();
            wx.showToast({ title: getErrorMessage(err, '操作失败'), icon: 'none' });
          }
        }
      }
    });
  }
}, async function(changes) {
  if (changes.some(item => item.entity === 'orders' && item.id === String(this.orderId))) await this.loadOrderDetail(this.orderId);
}));
