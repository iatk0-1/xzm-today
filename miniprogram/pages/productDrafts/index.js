const auth = require('../../utils/auth');
const draft = require('../../utils/draft');
const { getErrorMessage } = require('../../utils/error');
const { publishDraft } = require('../../utils/productDraftPublisher');
const { createDraftPricingEditor, quickDraftFields } = require('./productDraftPricing');
const { createDraftKeyboardTrace } = require('./draftKeyboardTrace');
const { measureSkylineReveal, querySkylineNode } = require('../../utils/skylineKeyboard');

const TYPES = [
  { value: '', label: '全部' }, { value: 'create', label: '普通新增' },
  { value: 'edit', label: '普通编辑' }, { value: 'convert', label: '直播转普通' },
  { value: 'live_create', label: '直播新增' }, { value: 'live_edit', label: '直播编辑' }
];
const SORT_ORDERS = [
  { value: 'source', label: '一手顺序' },
  { value: 'desc', label: '创建时间倒序' },
  { value: 'asc', label: '创建时间正序' }
];
const KEYBOARD_HEIGHT_SETTLE_MS = 80;
const KEYBOARD_FOCUS_FALLBACK_MS = 280;
const KEYBOARD_SCROLL_SETTLE_WINDOW_MS = 1000;
const KEYBOARD_TRACE_WINDOW_MS = 1800;
const SKYLINE_KEYBOARD_SETTLE_MS = 220;
const SKYLINE_KEYBOARD_FALLBACK_MS = 420;
const DRAFT_INPUT_FIELDS = {
  article: { label: '货号', valueKey: 'articleNo' },
  price: { label: '售价', valueKey: 'priceInput' },
  cost: { label: '统一成本', valueKey: 'costInput' },
  search: { label: '搜索' }
};

function compareSourceOrder(a, b) {
  const leftStall = a.importStall || '';
  const rightStall = b.importStall || '';
  if (leftStall !== rightStall) {
    if (!leftStall) return 1;
    if (!rightStall) return -1;
    return leftStall < rightStall ? -1 : 1;
  }
  const position = (a.importPosition ?? Infinity) - (b.importPosition ?? Infinity);
  const created = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  return position || created || a.id.length - b.id.length || a.id.localeCompare(b.id);
}

function hasPendingEdits(model) {
  return model.costChanged || model.ruleChanged || model.articleChanged || model.priceChanged || model.pendingSave;
}

function isSameDraftInput(focus, { id, field }) {
  return !!focus && focus.id === id && focus.field === field;
}

Page({
  data: { types: TYPES, typeIndex: 0, keyword: '', sessionId: '', box: '', items: [], total: 0, limit: 100,
    sortOrders: SORT_ORDERS, sortIndex: 0, importStall: '', stallChoices: ['全部档口'], stallIndex: 0,
    loading: false, refreshing: false, refreshGestureActive: false, deleting: false, hasMore: false, error: '', moreError: '',
    selecting: false, selectedCount: 0, allSelected: false, selectingAll: false,
    inputFocused: false, keyboardSpace: 0, keyboardTraceEnabled: false,
    navigationTitle: '商品草稿', statusBarHeight: 0, navigationRowHeight: 44, navigationHeight: 44, isSkyline: false,
    publishing: false, publishProgress: '', authorized: false },

  onLoad(options) {
    this._page = 0; this._generation = 0; this._selected = new Map();
    this._publishErrors = new Map();
    this._sourceRows = new Map();
    this._pricingEditor = createDraftPricingEditor();
    this._pricingModels = new Map(); this._pricingLoads = new Map(); this._pricingSaves = new Map();
    const { windowHeight, statusBarHeight = 0 } = wx.getWindowInfo();
    const capsule = wx.getMenuButtonBoundingClientRect?.();
    const navigationRowHeight = capsule?.height > 0 && capsule.top >= statusBarHeight
      ? capsule.height + 2 * (capsule.top - statusBarHeight) : 44;
    this._draftWindowHeight = windowHeight;
    this._draftScrollTop = 0;
    this._draftSkylineKeyboardHeights = new Map();
    this._draftKeyboardListener = event => this.onDraftKeyboardHeightChange(event);
    wx.onKeyboardHeightChange(this._draftKeyboardListener);
    const box = options.box === 'public' ? 'public' : '';
    if (box) this._draftKeyboardTrace = createDraftKeyboardTrace(this, wx);
    this.setData({ box, sessionId: box ? '' : options.sessionId || '', types: box ? TYPES.slice(0, 2) : TYPES,
      navigationTitle: box ? '公共草稿箱' : '商品草稿', statusBarHeight, navigationRowHeight,
      navigationHeight: statusBarHeight + navigationRowHeight, isSkyline: this.renderer === 'skyline',
      keyboardTraceEnabled: !!this._draftKeyboardTrace });
    this.writeDraftKeyboardTrace('键盘诊断已开启', { baselineWindowHeight: windowHeight, renderer: this.renderer });
  },
  onDraftNavigateBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/user/user' }) });
  },
  async onShow() {
    this._draftPageHidden = false;
    this.writeDraftKeyboardTrace('页面显示');
    try {
      await auth.ensureAuthenticated({ silent: true });
      if (!auth.isAdmin() && !auth.isStallManager()) throw new Error('请切换到商品管理身份后查看草稿');
      if (this.data.box && !auth.canAccessMenu('publicProductDrafts')) throw new Error('当前角色未获授权使用公共草稿箱');
      this.setData({ authorized: true });
      const openedDraftId = this._openedDraftId;
      this._openedDraftId = null;
      if (openedDraftId) return await this.refreshOpenedDraft(openedDraftId);
      await this.reload();
    } catch (error) {
      this._openedDraftId = null;
      this.setData({ authorized: false, error: getErrorMessage(error, '加载草稿失败') });
    }
  },
  onHide() {
    this.writeDraftKeyboardTrace('页面隐藏');
    this._draftKeyboardTrace?.stop();
    this._draftTraceUntil = 0;
    this._draftTraceTarget = null;
    this._draftInputTouch = null;
    this._draftTraceKeyboardSeq = undefined;
    this._draftTraceTouchSeq = undefined;
    this._draftPageHidden = true;
    this._draftKeyboardHeight = 0;
    this._draftKeyboardFallback = null;
    clearTimeout(this._draftKeyboardCheck);
  },
  onUnload() {
    this._draftKeyboardTrace?.stop();
    this._unloaded = true;
    this._generation++;
    clearTimeout(this._keyboardReset);
    clearTimeout(this._draftKeyboardCheck);
    wx.offKeyboardHeightChange(this._draftKeyboardListener);
    const id = this._draftInputFocus?.id;
    if (id !== undefined) this.saveCardPricing(String(id)).catch(() => {});
  },
  onResize(e) {
    if (!this.isDraftKeyboardTraceActive()) return;
    const { windowWidth, windowHeight } = e.size || {};
    this.writeDraftKeyboardTrace('页面视口变化', { windowWidth, windowHeight });
    this._draftKeyboardTrace.track(this._draftTraceTarget, '页面视口变化');
  },
  writeDraftKeyboardTrace(event, details) {
    return this._draftKeyboardTrace?.write(event, details);
  },
  isDraftKeyboardTraceActive() {
    return this._draftKeyboardTrace && !this._draftPageHidden && !this._unloaded && Date.now() <= this._draftTraceUntil;
  },
  describeDraftInput({ id, field }, value) {
    const config = DRAFT_INPUT_FIELDS[field];
    if (!config) return {};
    if (field === 'search') return { field, fieldLabel: config.label };
    const index = this.data.items.findIndex(item => item.id === String(id));
    const row = this.data.items[index];
    return { draftId: id, productTitle: row?.title, cardNumber: index >= 0 ? index + 1 : undefined,
      field, fieldLabel: config.label, value: value ?? row?.pricing?.[config.valueKey] };
  },
  trackDraftInput(target, trigger) {
    if (!this._draftKeyboardTrace) return;
    this._draftTraceUntil = Date.now() + KEYBOARD_TRACE_WINDOW_MS;
    this._draftKeyboardTrace.track(target, trigger);
  },
  async copyDraftKeyboardTrace() {
    if (!this._draftKeyboardTrace) return;
    const copied = await this._draftKeyboardTrace.copy();
    wx.showToast({ title: copied ? '诊断日志已复制' : '诊断日志复制失败', icon: 'none' });
  },
  async onDraftListRefresh() {
    if (this.data.refreshGestureActive) return;
    this.setData({ refreshGestureActive: true });
    try {
      if (!this.data.refreshing) await this.reload();
    } finally {
      if (!this._unloaded) this.setData({ refreshGestureActive: false });
    }
  },
  onKeywordInput(e) { this.setData({ keyword: e.detail.value }); },
  search() { this.reload(); },
  clearSearch() { this.setData({ keyword: '' }); this.reload(); },
  selectType(e) { if (this.isBatchBusy()) return; this.setData({ typeIndex: Number(e.detail.value) }); this.reload(); },
  selectSortOrder(e) {
    if (!this.data.box || this.data.refreshing || this.isBatchBusy()) return;
    const sortIndex = Number(e.detail.value);
    if (!SORT_ORDERS[sortIndex] || sortIndex === this.data.sortIndex) return;
    return this.reload({ sortIndex });
  },
  selectImportStall(e) {
    if (!this.data.box || this.data.refreshing || this.isBatchBusy()) return;
    const stallIndex = Number(e.detail.value);
    if (!this.data.stallChoices[stallIndex] || stallIndex === this.data.stallIndex) return;
    return this.reload({ importStall: stallIndex ? this.data.stallChoices[stallIndex] : '', stallIndex });
  },
  clearSession() { if (this.isBatchBusy()) return; this.setData({ sessionId: '' }); this.reload(); },
  isBatchBusy() { return this.data.deleting || this.data.publishing || this.data.selectingAll; },

  async reload({ sortIndex, importStall, stallIndex } = {}) {
    if (!this.data.authorized || this.isBatchBusy()) return;
    this._draftInputTouch = null;
    const focus = this._draftInputFocus;
    if (focus?.id !== undefined) {
      focus.userScrolling = true;
      clearTimeout(this._draftKeyboardCheck);
      wx.hideKeyboard({});
    }
    try { await this.flushPricingChanges(); }
    catch (_) { return; }
    if (this._unloaded) return;
    this._pricingEditor.resetRules();
    this._pricingModels.clear(); this._pricingLoads.clear();
    this._generation++;
    this._backfillPage = false;
    this._page = 0; this._selected.clear(); this._publishErrors.clear();
    this._sourceRows.clear();
    this.setData({ sortIndex: sortIndex ?? this.data.sortIndex, importStall: importStall ?? this.data.importStall,
      stallIndex: stallIndex ?? this.data.stallIndex, items: [], selectedCount: 0, allSelected: false, hasMore: false,
      error: '', moreError: '', refreshing: true, keyboardSpace: 0 });
    const generation = this._generation;
    const count = this.loadSummary().then(value => {
      if (this._unloaded || generation !== this._generation) return;
      const stalls = [...(value.importStalls || [])];
      if (this.data.importStall && !stalls.includes(this.data.importStall)) stalls.push(this.data.importStall);
      this.setData({ total: Number(value.total), limit: value.limit ?? null, stallChoices: ['全部档口', ...stalls],
        stallIndex: this.data.importStall ? stalls.indexOf(this.data.importStall) + 1 : 0 });
    }).catch(error => {
      if (!this._unloaded && generation === this._generation) this.setData({ error: getErrorMessage(error, '读取草稿数量失败，请重试') });
    });
    await Promise.all([this.fetchPage(1, generation), count]);
    if (!this._unloaded && generation === this._generation) this.setData({ refreshing: false });
  },

  loadSummary() {
    return draft.summary({ sessionId: this.data.sessionId, box: this.data.box,
      ...(this.data.importStall ? { importStall: this.data.importStall } : {}) });
  },

  toDraftRow(item) {
    const id = String(item.id);
    const { draftData, contextToken, clientDraftKey, ...metadata } = item;
    return { ...metadata, id,
      typeLabel: (TYPES.find(type => type.value === item.draftType) || {}).label || '历史草稿',
      savedText: draft.formatTime(item.savedAt), selected: this._selected.has(id),
      stallsText: (item.summary?.stalls || []).map(stall => stall.name).join('、'),
      warningText: [this._publishErrors.get(id), ...(item.warnings || [])].filter(Boolean).join('；'),
      pricing: { loading: true, ready: false, costInput: '', articleNo: item.summary?.articleNo || '', ruleName: '加载中…', rules: [] } };
  },
  rememberSourceRow({ id, title, importStall, importPosition, createdAt }) {
    if (this.data.box) this._sourceRows.set(id, { id, title, importStall, importPosition, createdAt });
  },

  async fetchPage(page, generation, backfill = false) {
    this.setData({ loading: true, moreError: '' });
    try {
      const value = await draft.list({ page, size: 20, keyword: this.data.keyword.trim(),
        draftType: this.data.types[this.data.typeIndex].value, sessionId: this.data.sessionId, box: this.data.box,
        ...(this.data.box ? { sortOrder: SORT_ORDERS[this.data.sortIndex].value } : {}),
        ...(this.data.importStall ? { importStall: this.data.importStall } : {}) });
      if (this._unloaded || generation !== this._generation) return;
      const existing = backfill ? new Set(this.data.items.map(item => item.id)) : null;
      const rows = (value.content || []).filter(item => !existing?.has(String(item.id))).map(item => this.toDraftRow(item));
      rows.forEach(row => this.rememberSourceRow(row));
      const merged = page === 1 && !backfill ? rows : this.data.items.concat(rows);
      this._page = page;
      if (backfill || page === 1) this._backfillPage = false;
      this.setData({ items: merged.filter((row, i, all) => all.findIndex(item => item.id === row.id) === i),
        hasMore: !!value.hasNext });
      this.syncSelection();
      this.hydratePricing(rows);
    } catch (error) {
      if (!this._unloaded && generation === this._generation) this.setData(page === 1 && !backfill
        ? { error: getErrorMessage(error, '加载草稿失败，请重试') }
        : { moreError: getErrorMessage(error, '加载更多失败，请重试') });
    } finally {
      if (!this._unloaded && generation === this._generation) this.setData({ loading: false });
    }
  },
  onDraftInputFocus(e) {
    clearTimeout(this._keyboardReset);
    clearTimeout(this._draftKeyboardCheck);
    const { id, field } = e.currentTarget.dataset;
    const type = field === 'price' || field === 'cost' ? 'digit' : 'text';
    const touch = this._draftInputTouch;
    this._draftInputTouch = null;
    // iOS 可能先回滑，再派发 focus。用手指按下时的位置做基准。
    const anchor = !this.data.isSkyline && isSameDraftInput(touch, { id, field }) && Date.now() - touch.at <= KEYBOARD_SCROLL_SETTLE_WINDOW_MS
      ? touch.scrollTop : undefined;
    const focus = { id, field, value: e.detail?.value, height: 0, revision: 0, anchor, keyboardType: type };
    this._draftInputFocus = focus;
    if (!this.data.inputFocused) this.setData({ inputFocused: true });
    const previous = this._draftKeyboardFallback;
    const reportedHeight = Math.max(0, Number(e.detail?.height) || 0);
    const globalHeight = this._draftKeyboardHeight ?? 0;
    const freshHeight = globalHeight > 0 && (this._draftSkylineKeyboardType === type
      || (isSameDraftInput(touch, focus) && this._draftKeyboardHeightAt >= touch.at));
    const skylineFallback = this.data.isSkyline && !freshHeight && reportedHeight > 0;
    if (this.data.isSkyline) {
      this._draftSkylineKeyboardType = type;
      if (freshHeight) this._draftSkylineKeyboardHeights.set(type, globalHeight);
    }
    const height = this.data.isSkyline ? (freshHeight ? globalHeight
      : skylineFallback ? this._draftSkylineKeyboardHeights.get(type) || reportedHeight : 0)
      : this._draftKeyboardHeight || reportedHeight || (previous?.type === type ? previous.height : 0);
    if (this._draftKeyboardTrace) {
      const input = { id, field };
      this._draftTraceTarget = input;
      focus.traceSeq = this.writeDraftKeyboardTrace('输入框聚焦', { ...this.describeDraftInput(input, e.detail?.value),
        keyboardType: type, reportedHeight, globalHeight: this._draftKeyboardHeight ?? 0,
        fallbackHeight: skylineFallback ? height : previous?.height, heightUsed: height, scrollTop: this._draftScrollTop, anchor,
        alwaysEmbed: true, scrollSurface: '卡片列表', renderer: this.renderer });
      this.trackDraftInput(input, '输入框聚焦');
    }
    if (!this.data.isSkyline && reportedHeight && !this._draftKeyboardHeight) {
      this._draftKeyboardFallback = { type, height: reportedHeight };
    }
    if (height > 0) {
      const delay = this.data.isSkyline ? (skylineFallback ? SKYLINE_KEYBOARD_FALLBACK_MS : SKYLINE_KEYBOARD_SETTLE_MS)
        : KEYBOARD_FOCUS_FALLBACK_MS;
      this.updateDraftKeyboardHeight(focus, height, delay, skylineFallback ? '等待键盘实际高度，保留兜底' : '输入框聚焦');
    }
  },
  onDraftKeyboardHeightChange(e) {
    if (this._unloaded || this._draftPageHidden) return;
    const height = Math.max(0, Number(e.height) || 0);
    const previousHeight = this._draftKeyboardHeight;
    // 键盘高度可能先于新输入框的 focus，也可能落在两个输入框的交接间隙。
    this._draftKeyboardHeight = height;
    if (previousHeight !== height) this._draftKeyboardHeightAt = Date.now();
    this._draftKeyboardFallback = null;
    const focus = this._draftInputFocus;
    if (this.data.isSkyline && height > 0 && focus
      && (!this._draftInputTouch || isSameDraftInput(focus, this._draftInputTouch))) {
      this._draftSkylineKeyboardHeights.set(focus.keyboardType, height);
    }
    if (this._draftKeyboardTrace) {
      this._draftTraceKeyboardSeq = this.writeDraftKeyboardTrace('微信报告键盘高度', { fromHeight: previousHeight ?? 0, toHeight: height,
        delta: height - (previousHeight ?? 0), duration: e.duration, focusSeq: focus?.traceSeq, field: focus?.field,
        decision: !focus ? '焦点交接中，记住新高度' : (previousHeight === height && focus.height === height ? '相同高度，略过' : '更新当前焦点') });
      if (this.isDraftKeyboardTraceActive()) this.trackDraftInput(focus || this._draftTraceTarget, '微信报告键盘高度');
    }
    if (!focus || (previousHeight === height && focus.height === height)) return;
    this.updateDraftKeyboardHeight(focus, height, KEYBOARD_HEIGHT_SETTLE_MS, '微信报告键盘高度');
  },
  updateDraftKeyboardHeight(focus, height, delay, trigger) {
    clearTimeout(this._draftKeyboardCheck);
    focus.height = height;
    focus.checkUntil = Date.now() + KEYBOARD_SCROLL_SETTLE_WINDOW_MS;
    if (!height) {
      focus.revision++;
      focus.userScrolling = false;
      focus.anchor = undefined;
      this.writeDraftKeyboardTrace('取消待执行测量', { trigger: '键盘高度归零', focusSeq: focus.traceSeq });
    } else if (!focus.userScrolling) {
      this.queueDraftKeyboardCheck(focus, delay, trigger);
    } else {
      this.writeDraftKeyboardTrace('略过测量', { trigger, reason: '用户正在拖动', focusSeq: focus.traceSeq, height });
    }
  },
  queueDraftKeyboardCheck(focus, delay = KEYBOARD_HEIGHT_SETTLE_MS, trigger) {
    clearTimeout(this._draftKeyboardCheck);
    if (this.data.isSkyline) delay = Math.max(SKYLINE_KEYBOARD_SETTLE_MS, delay);
    const revision = ++focus.revision;
    this.writeDraftKeyboardTrace('安排避让测量', { trigger, focusSeq: focus.traceSeq, revision, delay, height: focus.height });
    this._draftKeyboardCheck = setTimeout(() => this.revealDraftInput(focus, revision, false, trigger), delay);
  },
  revealDraftInput(focus, revision, spaceAdded = false, trigger) {
    const generation = this._generation;
    const lastScrollTop = this._draftScrollTop;
    const isCurrent = () => !this._unloaded && !this._draftPageHidden && generation === this._generation && this._draftInputFocus === focus
      && focus.revision === revision && !focus.userScrolling
      && (!this.data.isSkyline || !this._draftInputTouch || isSameDraftInput(focus, this._draftInputTouch));
    if (!isCurrent()) {
      this.writeDraftKeyboardTrace('略过测量', { trigger, focusSeq: focus.traceSeq, revision, reason: '焦点、页面或测量已变更' });
      return;
    }
    if (this.data.isSkyline) {
      this.revealSkylineDraftInput(focus, revision, isCurrent, spaceAdded, trigger);
      return;
    }
    const selector = focus.field === 'search' ? '#draft-search-input' : `#draft-${focus.field}-${focus.id}-input`;
    const query = wx.createSelectorQuery();
    query.select(selector).boundingClientRect();
    query.select('#draft-content').boundingClientRect();
    query.select('#draft-list').fields({ rect: true, scrollOffset: true });
    query.select('#draft-list').node();
    this.writeDraftKeyboardTrace('开始测量', { trigger, focusSeq: focus.traceSeq, revision, selector, spaceAdded, lastScrollTop });
    query.exec(([input, content, list, scroller]) => {
      if (!isCurrent() || !input || !content || !list || !scroller?.node) {
        this.writeDraftKeyboardTrace('测量结果弃用', { trigger, focusSeq: focus.traceSeq, revision,
          current: isCurrent(), inputTop: input?.top, inputBottom: input?.bottom, contentBottom: content?.bottom,
          measuredScrollTop: list?.scrollTop, inputFound: !!input, listFound: !!list, scrollNodeFound: !!scroller?.node });
        return;
      }
      const windowHeight = wx.getWindowInfo().windowHeight;
      const keyboardTop = Math.min(list.bottom, windowHeight, this._draftWindowHeight - focus.height);
      const covered = input.bottom - keyboardTop;
      const scrollTop = Math.max(0, list.scrollTop);
      // 以点下时的列表位置为基准。只增加在那个位置会被键盘挡住的距离。
      const restoreDistance = (focus.anchor ?? scrollTop) - scrollTop;
      const distance = Math.max(-scrollTop, Math.min(Math.max(Math.ceil(covered), restoreDistance),
        Math.max(0, Math.floor(input.top - list.top))));
      const canScroll = Math.abs(distance) >= 1 && Number.isFinite(list.scrollTop);
      this.writeDraftKeyboardTrace('避让测量结果', { trigger, focusSeq: focus.traceSeq, revision,
        inputTop: input.top, inputBottom: input.bottom, contentBottom: content.bottom, listTop: list.top, listBottom: list.bottom,
        measuredScrollTop: list.scrollTop,
        lastReportedScrollTop: this._draftScrollTop, baselineWindowHeight: this._draftWindowHeight, windowHeight,
        keyboardHeight: focus.height, keyboardTop, covered, anchor: focus.anchor, restoreDistance, distance,
        keyboardSpace: this.data.keyboardSpace, canScroll,
        decision: canScroll ? (restoreDistance >= Math.ceil(covered) ? '恢复点击前的位置' : '输入框被挡，计算滚动')
          : (covered <= 0 ? '输入框露出，页面不动' : '测量不足以安全滚动') });
      if (!canScroll) return;
      // 查询返回前页面位置可能已变，先抛掉旧坐标，避免旧目标把页面往回拉。
      if (lastScrollTop !== this._draftScrollTop && Math.abs(this._draftScrollTop - list.scrollTop) > 1) {
        this.writeDraftKeyboardTrace('测量结果弃用', { trigger, focusSeq: focus.traceSeq, revision, reason: '查询期间列表滚动位置已变' });
        if (Date.now() <= focus.checkUntil) this.queueDraftKeyboardCheck(focus, undefined, '测量期间列表滚动');
        return;
      }
      // 只在自然页尾不够滚时留空间，且按收键盘后的视口算，避免收起时夹回去。
      const extra = Math.ceil(list.bottom + distance - content.bottom);
      if (!spaceAdded && distance > 0 && extra > 0) {
        const keyboardSpace = this.data.keyboardSpace + extra;
        this.writeDraftKeyboardTrace('增加页底留白', { focusSeq: focus.traceSeq, fromSpace: this.data.keyboardSpace, toSpace: keyboardSpace });
        this.setData({ keyboardSpace }, () => this.revealDraftInput(focus, revision, true, '页底留白渲染完成'));
      } else {
        this.scrollDraftInput(focus, scroller.node, list.scrollTop, scrollTop + distance, trigger);
      }
    });
  },
  queryDraftSkylineNode(selector, method, callback) {
    querySkylineNode(this, wx, selector, method, callback);
  },
  revealSkylineDraftInput(focus, revision, isCurrent, spaceAdded, trigger) {
    const { height, id, field } = focus;
    if (!(height > 0) || focus.skylineHandledHeight === height) return;
    const scrollTop = this._draftScrollTop;
    const windowHeight = wx.getWindowInfo().windowHeight;
    const keyboardTop = Math.min(windowHeight, this._draftWindowHeight - height);
    const listTop = this.data.navigationHeight;
    const selector = field === 'search' ? '#draft-search-slot' : `#draft-${field}-${id}-slot`;
    const retry = reason => {
      this.writeDraftKeyboardTrace('测量结果弃用', { trigger, focusSeq: focus.traceSeq, revision,
        renderer: 'skyline', reason, measuredScrollTop: scrollTop, lastReportedScrollTop: this._draftScrollTop });
      if (Date.now() <= focus.checkUntil) this.queueDraftKeyboardCheck(focus, undefined, '重新测量输入框位置');
    };
    const isAtMeasuredPosition = () => {
      if (!isCurrent()) return false;
      if (Math.abs(this._draftScrollTop - scrollTop) <= 1) return true;
      retry('测量期间列表位置变化');
      return false;
    };
    this.queryDraftSkylineNode(selector, 'boundingClientRect', (input, error) => {
      if (!isAtMeasuredPosition()) return;
      if (!Number.isFinite(input?.bottom) || !Number.isFinite(input?.top)) {
        retry(error || '输入框容器缺少坐标');
        return;
      }
      const { covered, distance } = measureSkylineReveal(input, listTop, keyboardTop);
      this.writeDraftKeyboardTrace('避让测量结果', { trigger, focusSeq: focus.traceSeq, revision, renderer: 'skyline',
        inputTop: input.top, inputBottom: input.bottom, listTop, listBottom: windowHeight,
        measuredScrollTop: scrollTop, keyboardHeight: height, keyboardTop, covered, distance,
        keyboardSpace: this.data.keyboardSpace, canScroll: distance > 0,
        decision: distance > 0 ? '输入框被挡，计算向上避让' : '保持列表位置' });
      if (!(distance > 0)) return;

      const scroll = scroller => {
        if (!isAtMeasuredPosition()) return;
        focus.skylineHandledHeight = height;
        this.scrollDraftInput(focus, scroller, scrollTop, scrollTop + distance, trigger);
      };
      this.queryDraftSkylineNode('#draft-content', 'boundingClientRect', (content, contentError) => {
        if (!isAtMeasuredPosition()) return;
        if (!Number.isFinite(content?.bottom)) {
          retry(contentError || '列表内容缺少高度');
          return;
        }
        const extra = Math.ceil(windowHeight + distance - content.bottom);
        if (!spaceAdded && extra > 0) {
          const keyboardSpace = this.data.keyboardSpace + extra;
          this.writeDraftKeyboardTrace('增加页底留白', { focusSeq: focus.traceSeq,
            fromSpace: this.data.keyboardSpace, toSpace: keyboardSpace });
          this.setData({ keyboardSpace }, () => this.revealDraftInput(focus, revision, true, '页底留白渲染完成'));
        } else if (this._draftSkylineScroller) {
          scroll(this._draftSkylineScroller);
        } else {
          this.queryDraftSkylineNode('#draft-list', 'node', (result, nodeError) => {
            if (!isAtMeasuredPosition()) return;
            if (typeof result?.node?.scrollTo !== 'function') {
              retry(nodeError || '没有可用的滚动控制器');
              return;
            }
            this._draftSkylineScroller = result.node;
            scroll(result.node);
          });
        }
      });
    });
  },
  scrollDraftInput(focus, scroller, fromScrollTop, toScrollTop, trigger) {
    const at = Date.now();
    const command = { at, focus, from: fromScrollTop, to: toScrollTop };
    this._draftScrollCommand = command;
    if (this._draftKeyboardTrace) {
      command.seq = this.writeDraftKeyboardTrace('程序请求滚动', { trigger, focusSeq: focus.traceSeq,
        fromScrollTop, toScrollTop, delta: toScrollTop - fromScrollTop, duration: 0, surface: '卡片列表' });
      this.trackDraftInput(focus, '程序请求滚动');
    }
    scroller.scrollTo({ top: toScrollTop, animated: false });
  },
  onPageScroll(e) {
    if (this.isDraftKeyboardTraceActive()) this.writeDraftKeyboardTrace('页面根滚动', { scrollTop: e.scrollTop });
  },
  onDraftListScroll(e) {
    const top = e.detail?.scrollTop;
    if (Number.isFinite(top)) {
      const previous = this._draftScrollTop;
      this._draftScrollTop = top;
      const focus = this._draftInputFocus;
      const delta = Number.isFinite(previous) ? top - previous : undefined;
      const command = this._draftScrollCommand;
      const recentCommand = command && command.focus === focus && Date.now() - command.at <= 300;
      const commandMatches = recentCommand && Math.sign(delta) === Math.sign(command.to - command.from)
        && top >= Math.min(command.from, command.to) - 1 && top <= Math.max(command.from, command.to) + 1;
      if (this.isDraftKeyboardTraceActive()) {
        this.writeDraftKeyboardTrace('页面实际滚动', { focusSeq: focus?.traceSeq, target: this._draftTraceTarget,
          fromScrollTop: previous, toScrollTop: top, delta, direction: delta < 0 ? '卡片向下' : delta > 0 ? '卡片向上' : '无位移或首帧',
          trigger: focus?.userScrolling ? '检测到手指拖动' : commandMatches ? '与最近程序请求同向' : '未匹配程序请求或拖动',
          latestCommandSeq: recentCommand ? command.seq : undefined, latestKeyboardSeq: this._draftTraceKeyboardSeq,
          latestTouchSeq: this._draftTraceTouchSeq, keyboardHeight: this._draftKeyboardHeight ?? 0, surface: '卡片列表' });
      }
      if (!this.data.isSkyline && focus?.height && !focus.userScrolling && !this._draftPageHidden
        && Date.now() <= focus.checkUntil && !commandMatches) {
        if (delta < -1 || (delta && Math.abs(focus.anchor - top) >= 1)) {
          this.queueDraftKeyboardCheck(focus, undefined, '列表在键盘切换时移动');
        }
      }
    }
    this.trimDraftKeyboardSpace();
  },
  trimDraftKeyboardSpace() {
    const space = this.data.keyboardSpace;
    if (!space || this.data.inputFocused || this._checkingKeyboardSpace || this._unloaded) return;
    const generation = this._generation;
    this._checkingKeyboardSpace = true;
    const scrollTop = this._draftScrollTop;
    const finish = (content, list) => {
      this._checkingKeyboardSpace = false;
      const canTrim = !this._unloaded && generation === this._generation && !this.data.inputFocused && scrollTop === this._draftScrollTop
        && space === this.data.keyboardSpace && content?.bottom - space >= list?.bottom;
      this.writeDraftKeyboardTrace('检查页底留白', { space, contentBottom: content?.bottom, listBottom: list?.bottom,
        naturalContentBottom: content ? content.bottom - space : undefined, canTrim });
      if (canTrim) {
        this.writeDraftKeyboardTrace('清除页底留白', { fromSpace: space, toSpace: 0, scrollTop: this._draftScrollTop });
        this.setData({ keyboardSpace: 0 });
      }
    };
    if (this.data.isSkyline) {
      this.queryDraftSkylineNode('#draft-content', 'boundingClientRect', content => finish(content,
        { bottom: wx.getWindowInfo().windowHeight }));
    } else {
      const query = wx.createSelectorQuery();
      query.select('#draft-content').boundingClientRect();
      query.select('#draft-list').boundingClientRect();
      query.exec(([content, list]) => finish(content, list));
    }
  },
  onDraftInputBlur(e) {
    const input = e.currentTarget.dataset;
    const focus = this._draftInputFocus;
    const current = isSameDraftInput(focus, input);
    if (this._draftKeyboardTrace) {
      this.writeDraftKeyboardTrace('输入框失焦', { ...this.describeDraftInput(input, e.detail?.value), current,
        focusSeq: current ? focus.traceSeq : undefined, scrollTop: this._draftScrollTop });
      if (current && !this._draftInputTouch) this.trackDraftInput(input, '输入框失焦');
    }
    if (!current) return;
    this._draftInputFocus = null;
    clearTimeout(this._draftKeyboardCheck);
    // 原生输入框可能先失焦，刚点的按钮随后才收到 tap。
    clearTimeout(this._keyboardReset);
    this._keyboardReset = setTimeout(() => {
      if (!this._unloaded && !this._draftInputFocus) {
        this.writeDraftKeyboardTrace('失焦后清理输入状态');
        this._draftKeyboardFallback = null;
        this.setData({ inputFocused: false });
        this.trimDraftKeyboardSpace();
      }
    }, 120);
  },
  onDraftTouchStart(e) {
    this._draftTouchStartY = e.touches?.[0]?.clientY;
    const input = e.target.dataset;
    this._dismissDraftOnTap = this.data.inputFocused && !input?.draftInput;
    const target = input?.draftInput && DRAFT_INPUT_FIELDS[input.field] ? { id: input.id, field: input.field } : null;
    this._draftInputTouch = target ? { ...target, at: Date.now(), scrollTop: Math.max(0, this._draftScrollTop ?? 0) } : null;
    if (!this._draftKeyboardTrace) return;
    if (target) {
      this._draftTraceTarget = target;
      this._draftTraceTouchSeq = this.writeDraftKeyboardTrace('手指点输入框', {
        ...this.describeDraftInput(target), y: this._draftTouchStartY, scrollTop: this._draftScrollTop });
      this.trackDraftInput(target, '手指点输入框');
    } else if (this.isDraftKeyboardTraceActive()) {
      this._draftTraceTouchSeq = this.writeDraftKeyboardTrace('手指碰到输入框外', { y: this._draftTouchStartY, scrollTop: this._draftScrollTop });
    }
  },
  onDraftTouchMove(e) {
    const y = e.touches?.[0]?.clientY;
    if (!(Math.abs(y - this._draftTouchStartY) >= 8)) return;
    this._draftInputTouch = null;
    const focus = this._draftInputFocus;
    if (!focus || focus.userScrolling) return;
    focus.userScrolling = true;
    focus.anchor = undefined;
    clearTimeout(this._draftKeyboardCheck);
    this._draftTraceTouchSeq = this.writeDraftKeyboardTrace('手指拖动，取消待执行测量', {
      focusSeq: focus.traceSeq, trigger: '触摸位移', fromY: this._draftTouchStartY, toY: y });
  },
  onDraftListDragStart(e) {
    // iOS 增强列表会在点输入框时也派发 dragstart，实际手势由 touchmove 确认。
    if (this.isDraftKeyboardTraceActive()) {
      this.writeDraftKeyboardTrace('列表报告拖动开始', { focusSeq: this._draftInputFocus?.traceSeq,
        scrollTop: e.detail?.scrollTop ?? this._draftScrollTop, latestTouchSeq: this._draftTraceTouchSeq });
    }
  },
  dismissDraftKeyboardOnTap(e) {
    if (e.target.dataset?.draftInput || (!this._dismissDraftOnTap && !this.data.inputFocused)) return false;
    this._dismissDraftOnTap = false;
    const focus = this._draftInputFocus;
    this.writeDraftKeyboardTrace('程序请求收键盘', { trigger: '点击输入框外', focusSeq: focus?.traceSeq });
    wx.hideKeyboard({ success: () => {
      const stale = this._unloaded || !!(this._draftInputFocus && this._draftInputFocus !== focus);
      this.writeDraftKeyboardTrace('收键盘接口成功', { focusSeq: focus?.traceSeq, stale });
      if (stale) return;
      this._draftInputFocus = null;
      this._draftInputTouch = null;
      this._draftKeyboardHeight = 0;
      this._draftKeyboardFallback = null;
      clearTimeout(this._draftKeyboardCheck);
      clearTimeout(this._keyboardReset);
      this.setData({ inputFocused: false });
      this.trimDraftKeyboardSpace();
    } });
    return true;
  },
  onDraftAction(e) {
    if (this.dismissDraftKeyboardOnTap(e)) return;
    return this[e.currentTarget.dataset.action](e);
  },
  async hydratePricing(rows) {
    const generation = this._generation;
    let next = 0;
    const worker = async () => {
      while (next < rows.length && !this._unloaded && generation === this._generation) {
        const row = rows[next++];
        if (row.capabilities && !row.capabilities.edit) continue;
        try { await this.ensurePricing(row); } catch (_) { /* 错误显示在对应草稿卡片。 */ }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  },
  renderPricing(id) {
    if (this._unloaded) return;
    const model = this._pricingModels.get(id);
    const index = this.data.items.findIndex(item => item.id === id);
    if (!model || index < 0) return;
    const pricing = { ready: true, loading: false, costInput: String(model.costInput ?? ''), mixedCosts: model.mixedCosts,
      articleNo: model.articleNo, priceInput: model.priceInput, priceEditable: model.priceEditable,
      mixedPrices: model.mixedPrices, priceText: model.priceText,
      ruleName: model.ruleName || '未选择', rules: model.rules.map(rule => ({ id: rule.id, name: rule.name })),
      ruleIndex: Math.max(0, model.rules.findIndex(rule => rule.id === model.ruleId)),
      saving: !!model.saving, dirty: !!hasPendingEdits(model),
      saved: model.saved, error: model.error || '' };
    const previousCursors = this.data.items[index].pricing.cursors || {};
    pricing.cursors = {};
    for (const [field, value] of [['article', pricing.articleNo], ['price', pricing.priceInput], ['cost', pricing.costInput]]) {
      const cursor = isSameDraftInput(this._draftInputFocus, { id, field }) ? previousCursors[field] : undefined;
      pricing.cursors[field] = cursor ?? String(value ?? '').length;
    }
    if (this.isDraftKeyboardTraceActive()) {
      const previous = this.data.items[index].pricing;
      const status = state => ({ loading: !!state.loading, saving: !!state.saving, dirty: !!state.dirty,
        saved: !!state.saved, hasError: !!state.error });
      const before = status(previous);
      const after = status(pricing);
      if (Object.keys(after).some(key => before[key] !== after[key])) {
        this.writeDraftKeyboardTrace('卡片状态渲染', { draftId: id, cardNumber: index + 1, from: before, to: after });
      }
    }
    this.setData({ [`items[${index}].pricing`]: pricing });
  },
  async ensurePricing(row, detail) {
    const id = String(row.id);
    const generation = this._generation;
    const current = this.data.items.find(item => item.id === id);
    if (!current || current.version !== row.version) return;
    const model = this._pricingModels.get(id);
    if (model && String(model.record.version) === String(row.version)) { this.renderPricing(id); return model; }
    if (this._pricingLoads.has(id)) return this._pricingLoads.get(id);
    const isCurrent = () => !this._unloaded && generation === this._generation && this._pricingLoads.get(id) === loading;
    const loading = this._pricingEditor.load(row, detail).then(value => {
      if (isCurrent()) { this._pricingModels.set(id, value); this.renderPricing(id); }
      return value;
    }).catch(error => {
      if (isCurrent()) {
        const index = this.data.items.findIndex(item => item.id === id);
        if (index >= 0) this.setData({ [`items[${index}].pricing`]: {
          ready: false, loading: false, error: getErrorMessage(error, '加载成本和规则失败') } });
      }
      throw error;
    }).finally(() => { if (this._pricingLoads.get(id) === loading) this._pricingLoads.delete(id); });
    this._pricingLoads.set(id, loading);
    return loading;
  },
  retryPricing(e) {
    if (this.isBatchBusy()) return;
    const row = this.data.items.find(item => item.id === String(e.currentTarget.dataset.id));
    if (row) return this.ensurePricing(row).catch(() => {});
  },
  onDraftCostInput(e) {
    if (this.isBatchBusy()) return;
    const id = String(e.currentTarget.dataset.id), model = this._pricingModels.get(id);
    const focus = this._draftInputFocus;
    if (isSameDraftInput(focus, e.currentTarget.dataset)) focus.value = e.detail.value;
    if (!model || String(model.costInput ?? '') === e.detail.value) return;
    if (this._draftKeyboardTrace) this.writeDraftKeyboardTrace('输入内容变化', {
      ...this.describeDraftInput({ id, field: 'cost' }, e.detail.value), focusSeq: focus?.traceSeq, cursor: e.detail.cursor });
    model.costInput = e.detail.value; model.costChanged = true; model.mixedCosts = false;
    model.revision++; model.error = ''; model.saved = false;
    this.renderPricing(id);
  },
  onDraftFieldInput(e) {
    if (this.isBatchBusy()) return;
    const { id, field } = e.currentTarget.dataset;
    const model = this._pricingModels.get(String(id));
    if (!model || (field !== 'article' && (field !== 'price' || !model.priceEditable))) return;
    const focus = this._draftInputFocus;
    if (isSameDraftInput(focus, e.currentTarget.dataset)) focus.value = e.detail.value;
    const key = field === 'article' ? 'articleNo' : 'priceInput';
    if (model[key] === e.detail.value) return;
    if (this._draftKeyboardTrace) this.writeDraftKeyboardTrace('输入内容变化', {
      ...this.describeDraftInput({ id, field }, e.detail.value), focusSeq: focus?.traceSeq, cursor: e.detail.cursor });
    model[key] = e.detail.value;
    model[field + 'Changed'] = true;
    model.revision++; model.error = ''; model.saved = false;
    this.renderPricing(String(id));
  },
  onDraftCardInputBlur(e) {
    const { id, field } = e.currentTarget.dataset;
    const focus = this._draftInputFocus;
    const lastValue = isSameDraftInput(focus, { id, field }) ? focus.value : undefined;
    this.onDraftInputBlur(e);
    if (typeof e.detail?.value === 'string' && e.detail.value !== lastValue) {
      if (field === 'cost') this.onDraftCostInput(e);
      else this.onDraftFieldInput(e);
    }
    this.renderPricing(String(id));
    return this.saveCardPricing(String(id)).catch(() => {});
  },
  onDraftRuleChange(e) {
    if (this.isBatchBusy()) return;
    const id = String(e.currentTarget.dataset.id), model = this._pricingModels.get(id);
    const rule = model && model.rules[Number(e.detail.value)];
    if (!rule) return;
    model.ruleId = rule.id; model.ruleName = rule.name; model.ruleChanged = true;
    model.revision++; model.error = ''; model.saved = false;
    this.renderPricing(id);
    return this.saveCardPricing(id).catch(() => {});
  },
  retrySavePricing(e) { return this.saveCardPricing(String(e.currentTarget.dataset.id)).catch(() => {}); },
  async saveCardPricing(id) {
    const model = this._pricingModels.get(id);
    if (!model || !hasPendingEdits(model)) return;
    if (this._pricingSaves.has(id)) {
      if (model.revision !== model.savingRevision) model.saveRequested = true;
      return this._pricingSaves.get(id);
    }
    model.saveRequested = true;
    const saving = (async () => {
      model.saving = true;
      this.renderPricing(id);
      try {
        while (model.saveRequested) {
          model.saveRequested = false;
          const revision = model.revision;
          model.savingRevision = revision;
          const changes = { costInput: model.costInput, ruleId: model.ruleId,
            costChanged: model.costChanged, ruleChanged: model.ruleChanged, articleNo: model.articleNo,
            articleChanged: !!model.articleChanged, priceInput: model.priceInput, priceChanged: !!model.priceChanged };
          const record = await this._pricingEditor.save(model, changes);
          if (model.revision === revision) {
            model.costChanged = false; model.ruleChanged = false; model.saved = true;
            model.articleChanged = false; model.priceChanged = false;
            Object.assign(model, quickDraftFields(record.draftData));
            if (changes.costChanged) model.costInput = record.draftData.costPrice;
          }
          model.error = '';
          this._publishErrors.delete(id);
          if (this._selected.has(id)) this._selected.set(id, record.version);
          if (!this._unloaded) {
            const index = this.data.items.findIndex(item => item.id === id);
            if (index >= 0) this.setData({ [`items[${index}].version`]: record.version,
              [`items[${index}].savedText`]: draft.formatTime(record.savedAt),
              [`items[${index}].warningText`]: (record.warnings || []).join('；') });
          }
        }
      } catch (error) {
        model.error = getErrorMessage(error, '商品信息未保存，请重试');
        throw error;
      } finally {
        model.saving = false;
        this.renderPricing(id);
      }
    })();
    this._pricingSaves.set(id, saving);
    try { return await saving; }
    finally { if (this._pricingSaves.get(id) === saving) this._pricingSaves.delete(id); }
  },
  async flushPricingChanges() {
    for (const [id, model] of this._pricingModels) {
      if (hasPendingEdits(model) || model.saving) await this.saveCardPricing(id);
    }
  },
  loadMore() { if (!this.isBatchBusy() && !this.data.loading && this.data.hasMore) return this.loadNextPage(); },
  async loadNextPage() {
    const generation = this._generation;
    if (this._backfillPage) {
      // 草稿在编辑页发布后，下一次翻页先补上移入已加载范围的草稿。
      await this.fetchPage(this._page, generation, true);
      if (generation !== this._generation || this.data.moreError || !this.data.hasMore) return;
    }
    return this.fetchPage(this._page + 1, generation);
  },
  syncSelection() {
    const items = this.data.items.map(item => ({ ...item, selected: this._selected.has(item.id) }));
    this.setData({ items, selectedCount: this._selected.size,
      allSelected: !!items.length && !this.data.hasMore && items.every(item => item.selected) });
  },
  toggleSelectMode() {
    if (this.isBatchBusy()) return;
    this._selected.clear();
    this.setData({ selecting: !this.data.selecting });
    this.syncSelection();
  },
  toggleSelect(e) {
    if (this.isBatchBusy()) return;
    const id = String(e.currentTarget.dataset.id), row = this.data.items.find(item => item.id === id);
    if (!row) return;
    if (this._selected.has(id)) this._selected.delete(id); else this._selected.set(id, row.version);
    this.syncSelection();
  },
  async toggleSelectAll() {
    if (this.isBatchBusy() || this.data.loading || !this.data.selecting) return;
    if (this.data.allSelected) { this._selected.clear(); this.syncSelection(); return; }
    this.setData({ selectingAll: true });
    try {
      // 全选覆盖当前筛选的全部分页，避免只选中屏幕上已加载的草稿。
      while (this.data.hasMore && !this._unloaded) {
        await this.loadNextPage();
        if (this.data.moreError) throw new Error(this.data.moreError);
      }
      if (this._unloaded) return;
      this.data.items.forEach(item => this._selected.set(item.id, item.version));
      this.syncSelection();
    } catch (error) {
      if (!this._unloaded) wx.showToast({ title: getErrorMessage(error, '全选失败，请重试'), icon: 'none' });
    } finally { if (!this._unloaded) this.setData({ selectingAll: false }); }
  },
  async publishSelected() {
    if (this.isBatchBusy() || this.data.loading || !this.data.authorized || !this._selected.size) return;
    const selected = [...this._selected].map(([id, version]) => {
      const source = this._sourceRows.get(id);
      const title = source?.title || this.data.items.find(item => item.id === id)?.title || '商品草稿';
      return { ...source, id, version, title };
    });
    if (this.data.box) selected.sort((a, b) => compareSourceOrder(b, a));
    return this.publishItems(selected);
  },
  publishOne(e) {
    if (this.data.box) return;
    const row = this.data.items.find(item => item.id === String(e.currentTarget.dataset.id));
    if (row) return this.publishItems([{ id: row.id, version: row.version, title: row.title }]);
  },
  async publishItems(selected) {
    if (this.isBatchBusy() || this.data.loading || !this.data.authorized || !selected.length) return;
    this.setData({ publishing: true, publishProgress: '准备发布…' });
    const failures = [];
    let succeeded = 0;
    try {
      for (let index = 0; index < selected.length && !this._unloaded; index++) {
        const item = selected[index];
        this.setData({ publishProgress: '正在发布 ' + (index + 1) + '/' + selected.length });
        let result;
        try {
          await this.saveCardPricing(item.id);
          if (this._unloaded) break;
          const model = this._pricingModels.get(item.id);
          result = await publishDraft({ ...item, version: model ? model.record.version : item.version,
            ...(this.data.box ? { box: this.data.box } : {}) });
        }
        catch (error) {
          const message = getErrorMessage(error, '发布失败，请重试');
          failures.push(item.title + '：' + message);
          this._publishErrors.set(item.id, '发布失败：' + message);
          if (this.data.box) break;
          continue;
        }
        succeeded++;
        this._selected.delete(item.id);
        this._publishErrors.delete(item.id);
        this._pricingModels.delete(item.id);
        this._sourceRows.delete(item.id);
        if (this._unloaded) break;
        this.setData({ items: this.data.items.filter(row => row.id !== item.id), total: Math.max(0, this.data.total - 1) });
        this.syncSelection();
        const opener = this.getOpenerEventChannel && this.getOpenerEventChannel();
        try { if (opener && opener.emit) opener.emit('productUpdated', result.product || result); }
        catch (error) { console.warn('通知商品更新失败:', error); }
      }
      if (this._unloaded) return;
      // 商品发布后列表位置已变化，从第一页刷新，失败项继续保持选中。
      this._generation++;
      this._page = 0;
      await this.fetchPage(1, this._generation);
      try {
        const count = await this.loadSummary();
        if (!this._unloaded) this.setData({ total: Number(count.total), limit: count.limit ?? null });
      } catch (error) { console.warn('刷新草稿数量失败:', error); }
      if (this._unloaded) return;
      if (failures.length) wx.showModal({ title: '已发布 ' + succeeded + ' 份，失败 ' + failures.length + ' 份',
        content: failures.slice(0, 5).join('\n') + (failures.length > 5 ? '\n其余失败原因可在草稿列表查看。' : '')
          + (this.data.box ? '\n已暂停发布以保留一手顺序。处理失败草稿后，可继续发布剩余草稿。' : '\n失败草稿已保留，可继续编辑或重试。'), showCancel: false });
      else wx.showToast({ title: '已发布 ' + succeeded + ' 份商品', icon: 'success' });
    } finally { if (!this._unloaded) this.setData({ publishing: false, publishProgress: '' }); }
  },
  async openDraft(e) {
    if (this.data.selecting) return this.toggleSelect(e);
    if (this.isBatchBusy() || this._openedDraftId) return;
    let row = this.data.items.find(item => item.id === String(e.currentTarget.dataset.id));
    if (row && this._pricingModels.has(row.id)) {
      try { await this.saveCardPricing(row.id); } catch (_) { return; }
      if (this._unloaded) return;
      row = this.data.items.find(item => item.id === row.id);
    }
    if (!row || this._openedDraftId) return;
    const url = draft.editorUrl(row);
    if (this.data.box) this._openedDraftId = row.id;
    wx.navigateTo({ url, fail: () => { this._openedDraftId = null; }, events: { productUpdated: product => {
      const opener = this.getOpenerEventChannel && this.getOpenerEventChannel();
      if (opener && opener.emit) opener.emit('productUpdated', product);
    } } });
  },
  async refreshOpenedDraft(id) {
    const generation = this._generation;
    const current = this.data.items.find(item => item.id === id);
    if (!current) return;
    try {
      const record = await draft.loadDraft(id, this.data.box);
      if (this._unloaded || generation !== this._generation || String(record.version) === String(current.version)) return;
      const index = this.data.items.findIndex(item => item.id === id);
      const model = this._pricingModels.get(id);
      if (index < 0 || this.data.items[index].version !== current.version || (model && hasPendingEdits(model))) return;
      this._pricingModels.delete(id);
      this._pricingLoads.delete(id);
      this._publishErrors.delete(id);
      if (this._selected.has(id)) this._selected.set(id, record.version);
      const row = this.toDraftRow(record);
      this.rememberSourceRow(row);
      this.setData({ [`items[${index}]`]: row });
      if (!row.capabilities || row.capabilities.edit) await this.ensurePricing(row, record).catch(() => {});
    } catch (error) {
      if (this._unloaded || generation !== this._generation) return;
      if (error.code === 'DRAFT_COMPLETED' || error.code === 'DRAFT_NOT_FOUND') {
        this._pricingModels.delete(id);
        this._pricingLoads.delete(id);
        this._publishErrors.delete(id);
        this._sourceRows.delete(id);
        this._selected.delete(id);
        this._backfillPage = this.data.hasMore;
        this.setData({ items: this.data.items.filter(item => item.id !== id), total: Math.max(0, this.data.total - 1) });
        this.syncSelection();
      } else wx.showToast({ title: getErrorMessage(error, '更新草稿失败，请稍后重试'), icon: 'none' });
    }
  },
  async deleteOne(e) {
    let row = this.data.items.find(item => item.id === String(e.currentTarget.dataset.id));
    if (row && this._pricingModels.has(row.id)) {
      try { await this.saveCardPricing(row.id); } catch (_) { return; }
      if (this._unloaded) return;
      row = this.data.items.find(item => item.id === row.id);
    }
    if (row) this.confirmDelete([{ id: row.id, version: row.version }]);
  },
  async deleteSelected() {
    if (this.isBatchBusy()) return;
    for (const id of this._selected.keys()) {
      const model = this._pricingModels.get(id);
      if (model && (hasPendingEdits(model) || model.saving)) {
        try { await this.saveCardPricing(id); } catch (_) { return; }
      }
    }
    if (!this._unloaded) this.confirmDelete([...this._selected].map(([id, version]) => ({ id, version })));
  },
  confirmDelete(items) {
    if (!items.length || this.isBatchBusy()) return;
    wx.showModal({ title: items.length > 1 ? '删除 ' + items.length + ' 份草稿' : '删除草稿',
      content: '删除后无法恢复，确定删除选中的草稿吗？', confirmText: '删除', confirmColor: '#c53929',
      success: async res => {
        if (!res.confirm || this.isBatchBusy()) return;
        this.setData({ deleting: true });
        let deleted = 0;
        try {
          for (let index = 0; index < items.length; index += 100) {
            const batch = items.slice(index, index + 100);
            await draft.batchDelete(batch, this.data.box);
            deleted += batch.length;
          }
          wx.showToast({ title: '草稿已删除', icon: 'success' });
          this.setData({ deleting: false });
          await this.reload();
        } catch (error) {
          if (deleted && !this._unloaded) {
            this.setData({ deleting: false });
            await this.reload();
          }
          wx.showModal({ title: deleted ? '已删除 ' + deleted + ' 份' : '删除失败',
            content: getErrorMessage(error, '剩余草稿未删除，请刷新后重试'), showCancel: false });
        } finally { if (!this._unloaded) this.setData({ deleting: false }); }
      } });
  },
  async createProduct() {
    if (this.data.box || this.isBatchBusy()) return;
    try { await this.flushPricingChanges(); } catch (_) { return; }
    if (this._unloaded) return;
    const url = this.data.sessionId && auth.isAdmin()
      ? '/pages/liveRoomPublish/publish?sessionId=' + encodeURIComponent(this.data.sessionId) : '/pages/admin/admin';
    wx.navigateTo({ url });
  }
});
