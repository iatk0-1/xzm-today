const auth = require('../../utils/auth');
const draft = require('../../utils/draft');
const { getErrorMessage } = require('../../utils/error');
const { publishDraft } = require('../../utils/productDraftPublisher');
const { createDraftPricingEditor, quickDraftFields } = require('./productDraftPricing');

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

Page({
  data: { types: TYPES, typeIndex: 0, keyword: '', sessionId: '', box: '', items: [], total: 0, limit: 100,
    sortOrders: SORT_ORDERS, sortIndex: 0, importStall: '', stallChoices: ['全部档口'], stallIndex: 0,
    loading: false, refreshing: false, deleting: false, hasMore: false, error: '', moreError: '',
    selecting: false, selectedCount: 0, allSelected: false, selectingAll: false,
    publishing: false, publishProgress: '', authorized: false },

  onLoad(options) {
    this._page = 0; this._generation = 0; this._selected = new Map();
    this._publishErrors = new Map();
    this._sourceRows = new Map();
    this._pricingEditor = createDraftPricingEditor();
    this._pricingModels = new Map(); this._pricingLoads = new Map(); this._pricingSaves = new Map();
    const box = options.box === 'public' ? 'public' : '';
    this.setData({ box, sessionId: box ? '' : options.sessionId || '', types: box ? TYPES.slice(0, 2) : TYPES });
    if (box) wx.setNavigationBarTitle({ title: '公共草稿箱' });
  },
  async onShow() {
    try {
      await auth.ensureAuthenticated({ silent: true });
      if (!auth.isAdmin() && !auth.isStallManager()) throw new Error('请切换到商品管理身份后查看草稿');
      if (this.data.box && !auth.canAccessMenu('publicProductDrafts')) throw new Error('当前角色未获授权使用公共草稿箱');
      this.setData({ authorized: true });
      await this.reload();
    } catch (error) { this.setData({ authorized: false, error: getErrorMessage(error, '加载草稿失败') }); }
  },
  onUnload() { this._unloaded = true; this._generation++; },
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
    try { await this.flushPricingChanges(); }
    catch (_) { return; }
    if (this._unloaded) return;
    this._pricingEditor.resetRules();
    this._pricingModels.clear(); this._pricingLoads.clear();
    this._generation++;
    this._page = 0; this._selected.clear(); this._publishErrors.clear();
    this._sourceRows.clear();
    this.setData({ sortIndex: sortIndex ?? this.data.sortIndex, importStall: importStall ?? this.data.importStall,
      stallIndex: stallIndex ?? this.data.stallIndex, items: [], selectedCount: 0, allSelected: false, hasMore: false,
      error: '', moreError: '', refreshing: true });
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

  async fetchPage(page, generation) {
    this.setData({ loading: true, moreError: '' });
    try {
      const value = await draft.list({ page, size: 20, keyword: this.data.keyword.trim(),
        draftType: this.data.types[this.data.typeIndex].value, sessionId: this.data.sessionId, box: this.data.box,
        ...(this.data.box ? { sortOrder: SORT_ORDERS[this.data.sortIndex].value } : {}),
        ...(this.data.importStall ? { importStall: this.data.importStall } : {}) });
      if (this._unloaded || generation !== this._generation) return;
      const rows = (value.content || []).map(item => ({ ...item, id: String(item.id),
        typeLabel: (TYPES.find(type => type.value === item.draftType) || {}).label || '历史草稿',
        savedText: draft.formatTime(item.savedAt), selected: this._selected.has(String(item.id)),
        stallsText: ((item.summary || {}).stalls || []).map(stall => stall.name).join('、'),
        warningText: [this._publishErrors.get(String(item.id)), ...(item.warnings || [])].filter(Boolean).join('；'),
        pricing: { loading: true, ready: false, costInput: '', articleNo: item.summary?.articleNo || '', ruleName: '加载中…', rules: [] } }));
      if (this.data.box) rows.forEach(({ id, title, importStall, importPosition, createdAt }) => {
        this._sourceRows.set(id, { id, title, importStall, importPosition, createdAt });
      });
      const merged = page === 1 ? rows : this.data.items.concat(rows);
      this._page = page;
      this.setData({ items: merged.filter((row, i, all) => all.findIndex(item => item.id === row.id) === i),
        hasMore: !!value.hasNext });
      this.syncSelection();
      this.hydratePricing(rows);
    } catch (error) {
      if (!this._unloaded && generation === this._generation) this.setData(page === 1
        ? { error: getErrorMessage(error, '加载草稿失败，请重试') }
        : { moreError: getErrorMessage(error, '加载更多失败，请重试') });
    } finally {
      if (!this._unloaded && generation === this._generation) this.setData({ loading: false });
    }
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
    if (!model) return;
    const pricing = { ready: true, loading: false, costInput: model.costInput, mixedCosts: model.mixedCosts,
      articleNo: model.articleNo, priceInput: model.priceInput, priceEditable: model.priceEditable,
      mixedPrices: model.mixedPrices, priceText: model.priceText,
      ruleName: model.ruleName || '未选择', rules: model.rules.map(rule => ({ id: rule.id, name: rule.name })),
      ruleIndex: Math.max(0, model.rules.findIndex(rule => rule.id === model.ruleId)),
      saving: !!model.saving, dirty: !!hasPendingEdits(model),
      saved: model.saved, error: model.error || '' };
    this.setData({ items: this.data.items.map(row => row.id === id ? { ...row, pricing } : row) });
  },
  async ensurePricing(row) {
    const id = String(row.id);
    const generation = this._generation;
    const model = this._pricingModels.get(id);
    if (model && String(model.record.version) === String(row.version)) { this.renderPricing(id); return model; }
    if (this._pricingLoads.has(id)) return this._pricingLoads.get(id);
    const loading = this._pricingEditor.load(row).then(value => {
      if (!this._unloaded && generation === this._generation) { this._pricingModels.set(id, value); this.renderPricing(id); }
      return value;
    }).catch(error => {
      if (!this._unloaded && generation === this._generation) this.setData({ items: this.data.items.map(item => item.id === id
        ? { ...item, pricing: { ready: false, loading: false, error: getErrorMessage(error, '加载成本和规则失败') } } : item) });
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
    if (!model) return;
    model.costInput = e.detail.value; model.costChanged = true; model.mixedCosts = false;
    model.revision++; model.error = ''; model.saved = false;
    this.renderPricing(id);
  },
  onDraftCostBlur(e) {
    const id = String(e.currentTarget.dataset.id), model = this._pricingModels.get(id);
    if (!model) return;
    if (!this.isBatchBusy() && String(model.costInput) !== e.detail.value) this.onDraftCostInput(e);
    return this.saveCardPricing(id).catch(() => {});
  },
  onDraftFieldInput(e) {
    if (this.isBatchBusy()) return;
    const { id, field } = e.currentTarget.dataset;
    const model = this._pricingModels.get(String(id));
    if (!model || (field !== 'article' && (field !== 'price' || !model.priceEditable))) return;
    const key = field === 'article' ? 'articleNo' : 'priceInput';
    if (model[key] === e.detail.value) return;
    model[key] = e.detail.value;
    model[field + 'Changed'] = true;
    model.revision++; model.error = ''; model.saved = false;
    this.renderPricing(String(id));
  },
  onDraftFieldBlur(e) {
    this.onDraftFieldInput(e);
    return this.saveCardPricing(String(e.currentTarget.dataset.id)).catch(() => {});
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
          if (!this._unloaded) this.setData({ items: this.data.items.map(row => row.id === id
            ? { ...row, version: record.version, savedText: draft.formatTime(record.savedAt),
              warningText: (record.warnings || []).join('；') } : row) });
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
  loadMore() { if (!this.isBatchBusy() && !this.data.loading && this.data.hasMore) return this.fetchPage(this._page + 1, this._generation); },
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
        await this.fetchPage(this._page + 1, this._generation);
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
    if (this.isBatchBusy()) return;
    let row = this.data.items.find(item => item.id === String(e.currentTarget.dataset.id));
    if (row && this._pricingModels.has(row.id)) {
      try { await this.saveCardPricing(row.id); } catch (_) { return; }
      if (this._unloaded) return;
      row = this.data.items.find(item => item.id === row.id);
    }
    if (row) wx.navigateTo({ url: draft.editorUrl(row), events: { productUpdated: product => {
      const opener = this.getOpenerEventChannel && this.getOpenerEventChannel();
      if (opener && opener.emit) opener.emit('productUpdated', product);
    } } });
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
