const { dateTimestamp } = require('../../utils/date');
const { getErrorMessage } = require('../../utils/error');
// miniprogram/pages/admin/admin.js
const api = require('../../utils/api');
const { extractVideoCover } = require('../../utils/videoCover');
const auth = require('../../utils/auth');
const config = require('../../utils/config');
const stockUtils = require('../../utils/stock');
const { compressImage, compressVideo } = require('../../utils/media');
const { normalizeProductImages, productImageUrl } = require('../../utils/productImage');
const draft = require('../../utils/draft');
const { integrateProductPricing } = require('../../utils/productPricing');
const finance = require('../../utils/managerFinance');
const { binding: promotionBinding, fromSelection: promotionsFromSelection } = require('../../utils/productPromotions');
const { scheduleSummary } = require('../../utils/productSchedule');
const { DEFAULT_SAMPLE_NOTICE, DEFAULT_PURCHASE_NOTICE, getPurchaseNotice } = require('../../utils/purchaseNotice');
const { createSkylineKeyboard } = require('../../utils/skylineKeyboard');

// 拖拽网格配置
const ITEM_SIZE = 105;
const COLUMNS = 3;
const MAX_PRODUCT_IMAGES = 99;
const MAX_MEDIA_PICK_COUNT = 20;
const EDITOR_SCROLL_SURFACES = {
  form: { scroll: '#editor-form-scroll', content: '#editor-form-content',
    getBounds: page => ({ top: page.data.editorNavigationHeight, bottom: wx.getWindowInfo().windowHeight }),
    scrollTopKey: 'editorFormScrollTop' },
  batch: { scroll: '#editor-batch-scroll', content: '#editor-batch-content', scrollTopKey: 'editorBatchScrollTop' },
  size: { scroll: '#editor-size-scroll', content: '#editor-size-content', scrollTopKey: 'editorSizeScrollTop' },
};

function titleMeasureLines(title) {
  return String(title ?? '').split(/\r\n?|\n/);
}

const pageDefinition = {
  data: {
    editorSkyline: false,
    editorNavigationHeight: 64,
    editorImageDragging: false,
    editorKeyboardSpaces: { form: 0, batch: 0, size: 0 },
    videoUrl: '',
    videoThumbPath: '',
    useVideoCover: false,
    videoCoverLoading: false,
    mediaList: [],
    maxProductImages: MAX_PRODUCT_IMAGES,
    dragIndex: -1,
    dragAreaHeight: ITEM_SIZE,
    uploadBtnX: 0,
    uploadBtnY: 0,
    tempMoveX: 0,
    tempMoveY: 0,

    shippingInfo: '付款后按排单顺序发货',
    publishOnSale: false,
    showProductSchedule: false,
    productSchedule: null,
    productScheduleDirty: false,
    productScheduleSummary: '',
    description: '',
    fabricCare: '',
    sizeChartTip: '',
    warmTips: '',
    purchaseNotice: DEFAULT_PURCHASE_NOTICE,
    sampleProduct: false,
    autoShipment: false,
    sampleNotice: DEFAULT_SAMPLE_NOTICE,
    noticeDefaultSaving: false,

    title: '',
    articleNo: '',
    promotions: null,
    titleContentHeight: 0,
    titleMaxHeight: 150,
    titleLines: [''],
    selectedStalls: [],
    selectedTags: [],
    stallSearchKeyword: '',
    tagSearchKeyword: '',
    stallSearchResults: [],
    tagSearchResults: [],
    showStallSearch: false,
    showTagSearch: false,
    showStallCreate: false,
    showTagCreate: false,
    // 历史档口和标签
    recentStalls: [],
    recentTags: [],
    historyTags: ['春装新款', '半身裙', '外套', '内搭'],

    // 尺码相关
    sizeCategoryList: [],  // 所有尺码类型
    currentSizeCategoryId: null,  // 当前选中的尺码类型 ID
    currentSizeCategoryName: '',  // 当前选中的尺码类型名称
    sizeOptions: [],  // 当前尺码类型下的尺码列表

    // 尺码配置弹窗相关
    showSizeModal: false,
    newSizeCategoryName: '',
    newCategoryName: '',
    newSizeName: '',
    colors: ['图片色'],
    colorInput: '',
    skuList: [],
    batchCost: '',
    batchPrice: '',
    batchStock: '',
    batchImage: '',
    quickCost: '',
    quickPrice: '',
    quickStock: '',
    quickImage: '',
    syncReadyStock: false,
    // 与后端一致：达到该库存值时按无限库存展示。
    unlimitedStockThreshold: stockUtils.UNLIMITED_THRESHOLD,

    // 批量设置弹窗相关
    showBatchModal: false,
    batchSelectedColors: [],
    batchSelectedSizes: [],

    // 套装模式
    isBundleMode: false,
    bundleGroups: [],           // [{name, colors, sizeOptions, skuList}]
    activeGroupIndex: -1,       // 当前编辑的子项索引，-1表示非套装或未选中

    lookbookImgs: [],
    detailImgs: [],

    manualRelated: [],
    showRelatedModal: false,
    searchKeyword: '',
    filteredProducts: [],
    relatedStalls: [],
    relatedTags: [],
    relatedStall: '',
    relatedTag: '',
    relatedSelection: [],
    relatedPage: 1,
    relatedLoading: false,
    relatedHasMore: true,
    relatedError: '',

    // 档口/标签管理弹窗相关
    showStallManageModal: false,
    showTagManageModal: false,
    allStalls: [],  // 所有档口（含已删除）
    allTags: [],    // 所有标签（含已删除）
    filteredStalls: [],  // 过滤后的档口列表（用于搜索）
    filteredTags: [],    // 过滤后的标签列表（用于搜索）
    manageStallSearchKeyword: '',  // 管理弹窗 - 档口搜索关键词
    manageTagSearchKeyword: '',    // 管理弹窗 - 标签搜索关键词
    newStallName: '',
    newTagName: '',

    // 子项名称输入框聚焦
    bundleGroupNameFocus: false
  },

  onPromotionsChange(e) {
    if (!this._pricingSubmitting && !this.data.draftSaving) this.setData({ promotions: e.detail.value });
  },

  async onLoad(options) {
    if (options.convertFromLiveProductId || options.sessionId) {
      this._productLoadFailed = true;
      wx.showToast({ title: '直播功能已下线', icon: 'none' });
      return;
    }
    if (this.renderer === 'skyline') {
      const { statusBarHeight = 20 } = wx.getWindowInfo();
      const capsule = wx.getMenuButtonBoundingClientRect?.();
      const navigationHeight = capsule?.height > 0 && capsule.top >= statusBarHeight
        ? capsule.height + 2 * (capsule.top - statusBarHeight) : 44;
      this.setData({ editorSkyline: true, editorNavigationHeight: statusBarHeight + navigationHeight });
      const environment = wx.getAccountInfoSync?.()?.miniProgram?.envVersion;
      const shouldTrace = environment === 'develop' || environment === 'trial';
      this._editorKeyboard = createSkylineKeyboard(this, wx, EDITOR_SCROLL_SURFACES, {
        onTrace: shouldTrace ? (event, details) => console.log('[商品编辑键盘]', event, details) : undefined
      });
      this._editorKeyboardHeightListener = e => {
        if (!this._editorKeyboardHidden) this._editorKeyboard.heightChanged(e);
      };
      wx.onKeyboardHeightChange(this._editorKeyboardHeightListener);
    }
    this._productLoadFailed = false;
    try {
      await auth.ensureAuthenticated({ silent: true });
    } catch (err) {
      this._productLoadFailed = true;
      console.error('管理员页面认证恢复失败:', err);
      wx.showToast({ title: getErrorMessage(err, '登录状态恢复失败，请稍后重试'), icon: 'none' });
      return;
    }

    try {
      const defaults = await api.get('/notice-defaults');
      this._defaultPurchaseNotice = getPurchaseNotice(defaults.purchaseNotice);
      this._defaultSampleNotice = defaults.sampleNotice || DEFAULT_SAMPLE_NOTICE;
      if (!options.editId) this.setData({ purchaseNotice: this._defaultPurchaseNotice, sampleNotice: this._defaultSampleNotice });
    } catch (err) {
      this._productLoadFailed = true;
      wx.showToast({ title: getErrorMessage(err, '默认提示加载失败，请重新打开商品页面'), icon: 'none' });
      return;
    }
    this.setData({ isStallManager: auth.isStallManager() });
    if (auth.isStallManager() || this.data.isStallScoped) {
      try {
        const stalls = await api.get(auth.isStallManager() ? '/stall-managers/stalls/mine' : '/stalls/all');
        this.setData({ assignedStalls: stalls || [], recentStalls: stalls || [] });
      } catch (err) {
        this._productLoadFailed = true;
        wx.showToast({ title: getErrorMessage(err, '加载负责档口失败'), icon: 'none' });
        return;
      }
    }
    let history = wx.getStorageSync('historyTags');
    if (history) this.setData({ historyTags: history });
    this.refreshGrid();
    // 加载历史档口和标签
    if (!auth.isStallManager() && !this.data.isStallScoped) this.loadRecentStallsAndTags();
    // 加载尺码类型和尺码
    await this.loadSizeCategories();

    // 设置草稿类型（用于保存时标记到后端）
    if (options && options.editId) {
      this._draftType = 'edit';
      this._relatedId = options.editId;
      this.setData({ editId: options.editId });
      await this.loadProductForEdit(options.editId);
    } else if (options && options.convertFromLiveProductId) {
      this._draftType = 'convert';
      this._relatedId = options.convertFromLiveProductId;
      this.setData({
        convertFromLiveProductId: options.convertFromLiveProductId,
        sessionId: options.sessionId
      });
      await this.loadLiveProductForConvert(options.convertFromLiveProductId);
    } else {
      this._draftType = 'create';
      this._relatedId = null;
      // 创建模式：恢复上次的档口选择（仅当天有效）
      this._loadLastStallSelection();
      // 初始化默认 SKU（图片色 × 均码）
      this.generateSkuMatrix();
      // 检测是否有未完成的草稿
      this.checkDraft();
    }
  },

  onShow() {
    this._editorKeyboardHidden = false;
  },
  onHide() {
    this._editorKeyboardHidden = true;
    this._editorKeyboard?.hide();
  },

  onUnload() {
    this._editorKeyboard?.dispose();
    if (this._editorKeyboardHeightListener) wx.offKeyboardHeightChange(this._editorKeyboardHeightListener);
    clearTimeout(this._bundleGroupFocusTimer);
    this._videoCoverDisposed = true;
    this.closeRelatedModal();
    // 页面卸载只清理退出提醒，草稿只能由用户主动保存。
    if (this._alertEnabled) {
      wx.disableAlertBeforeUnload();
      this._alertEnabled = false;
    }
  },

  onEditorInputFocus(e) { this._editorKeyboard?.focus(e); },
  onEditorInputBlur(e) {
    this._editorKeyboard?.blur(e);
    const action = e.currentTarget.dataset.editorBlur;
    if (action === 'onBundleGroupNameBlur') return this.onBundleGroupNameBlur(e);
    if (action === 'onSkuCostBlur') return this.onSkuCostBlur(e);
  },
  onEditorInputKeyboardHeightChange(e) { this._editorKeyboard?.heightChanged(e); },
  onEditorTouchStart(e) { this._editorKeyboard?.touchStart(e); },
  onEditorTouchMove(e) { this._editorKeyboard?.touchMove(e); },
  onEditorFormScroll(e) { this._editorKeyboard?.scroll('form', e); },
  onEditorBatchScroll(e) { this._editorKeyboard?.scroll('batch', e); },
  onEditorSizeScroll(e) { this._editorKeyboard?.scroll('size', e); },

  // 加载历史档口和标签
  loadRecentStallsAndTags: async function() {
    if (auth.isStallManager()) return;
    try {
      // 并行加载
      const [stallsRes, tagsRes] = await Promise.all([
        api.get('/stalls/recent?limit=10'),
        api.get('/tags/recent?limit=10')
      ]);

      this.setData({
        recentStalls: stallsRes || [],
        recentTags: tagsRes || []
      });
    } catch (err) {
      console.error('加载历史记录失败:', err);
    }
  },

  // 加载商品详情用于编辑
  loadProductForEdit: async function(productId) {
    this._productLoadFailed = false;
    wx.showLoading({ title: '加载中...' });
    try {
      const res = await api.get(`/products/${productId}?manage=true`);
      if ((res.bundleGroups || []).length || res.productType === 'live' || res.liveSessionId) {
        throw new Error('直播和套装商品功能已下线');
      }

      // 后端返回格式：{ product: {...}, skus: [{id, spec, size, ...}] }
      const product = normalizeProductImages(res.product || res);
      const skusFromApi = res.skus || [];

      // 商品编辑使用全部库存；售出、锁定和可用库存只作数据库统计展示。
      const skuMatrix = skusFromApi.map(sku => ({
        skuId: sku.id,
        color: sku.spec || '默认',
        size: sku.size || '均码',
        price: sku.retailPrice,
        costPrice: sku.costPrice == null ? '' : String(sku.costPrice),
        stock: sku.unlimitedStock ? '' : sku.stockMain,
        soldMain: Number(sku.soldMain || 0),
        lockedMain: Number(sku.lockedMain || 0),
        availableMain: sku.unlimitedStock
          ? sku.stockMain
          : Number(sku.availableMain != null
            ? sku.availableMain
            : Math.max(0, Number(sku.stockMain || 0) - Number(sku.soldMain || 0) - Number(sku.lockedMain || 0))),
        image: productImageUrl(sku.imageUrl) || '',
        sizeId: sku.sizeId || null
      }));

      // 处理尺码类型：优先使用商品的 sizeCategoryId，如果没有则从 SKU 的 sizeId 推断
      let currentSizeCategoryId = product.sizeCategoryId || null;
      let currentSizeCategoryName = '';

      // 如果有 sizeCategoryId，查找对应的类型名称
      if (currentSizeCategoryId && this.data.sizeCategoryList.length > 0) {
        const category = this.data.sizeCategoryList.find(c => c.id === currentSizeCategoryId);
        if (category) {
          currentSizeCategoryName = category.name;
        } else {
          // 类型不存在（可能已被删除），清除 sizeCategoryId
          currentSizeCategoryId = null;
        }
      }

      // 如果没有 sizeCategoryId 但有 SKU 数据，尝试从 SKU 的 sizeId 推断
      if (!currentSizeCategoryId && skuMatrix.length > 0 && skuMatrix.some(s => s.sizeId)) {
        // 收集所有有效的 sizeId
        const sizeIds = skuMatrix.filter(s => s.sizeId).map(s => s.sizeId);
        // 遍历所有尺码类型，找到包含这些 sizeId 的类型
        for (const category of this.data.sizeCategoryList) {
          const categorySizeIds = (category.sizes || []).map(s => s.id);
          const matchCount = sizeIds.filter(id => categorySizeIds.includes(id)).length;
          if (matchCount > 0) {
            currentSizeCategoryId = category.id;
            currentSizeCategoryName = category.name;
            break;
          }
        }
      }

      // 填充基本信息
      const formData = {
        title: product.name || '',
        titleLines: titleMeasureLines(product.name),
        articleNo: product.articleNo || '',
        promotions: promotionsFromSelection(res.promotions),
        productSchedule: res.schedule || null,
        productScheduleDirty: false,
        productScheduleSummary: scheduleSummary(res.schedule),
        publishOnSale: product.status !== 'off',
        videoUrl: product.videoUrl || '',
        videoThumbPath: res.useVideoCover ? (product.coverUrl || '') : '',
        useVideoCover: !!res.useVideoCover,
        shippingInfo: product.shippingInfo || '',
        description: product.description || '',
        fabricCare: product.fabricCare || '',
        sizeChartTip: product.sizeChartTip || '',
        warmTips: product.warmTips || '',
        purchaseNotice: getPurchaseNotice(product.purchaseNotice),
        sampleProduct: product.sampleProduct === true,
        autoShipment: product.autoShipment === true,
        sampleNotice: product.sampleNotice || this._defaultSampleNotice || DEFAULT_SAMPLE_NOTICE,
        selectedStalls: [],
        selectedTags: [],
        lookbookImgs: product.lookbookImages || [],
        detailImgs: product.detailImages || [],
        manualRelated: []
      };

      // 加载档口和标签的完整信息
      const stallIds = product.stallIds || [];
      const relateTagIds = product.relateTagIds || [];

      if (stallIds.length > 0) {
        const stallsRes = await api.get(auth.isStallManager() ? '/stall-managers/stalls/mine' : '/stalls/all');
        formData.selectedStalls = stallsRes
          .filter(s => stallIds.slice(0, 1).some(id => String(id) === String(s.id)))
          .map(s => ({ id: s.id, name: s.name }));
      }

      if (relateTagIds.length > 0) {
        const tagsRes = await api.get('/tags/all');
        formData.selectedTags = tagsRes
          .filter(t => relateTagIds.includes(t.id))
          .map(t => ({ id: t.id, name: t.name }));
      }

      // 加载关联商品的完整信息
      const relatedIds = product.relatedProductIds || [];
      if (relatedIds.length > 0) {
        const relatedProducts = await Promise.all(
          relatedIds.map(id => api.get(`/products/${id}`).catch(err => null))
        );
        formData.manualRelated = relatedProducts
          .filter(r => r !== null && r.product)
          .map(r => ({
            id: r.product.id,
            name: r.product.name,
            coverUrl: r.product.coverUrl,
            retailPrice: r.product.retailPrice,
            displayPrice: r.product.displayPrice
          }));
      }

      // 处理封面图和轮播图
      let mediaList = [];
      if (product.coverUrl && !formData.useVideoCover) {
        mediaList.push({
          id: 'cover_' + Date.now(),
          url: product.coverUrl,
          x: 0, y: 0
        });
      }
      if (product.bannerImages && product.bannerImages.length > 0) {
        product.bannerImages.forEach((url, index) => {
          mediaList.push({
            id: 'banner_' + index + '_' + Date.now(),
            url: url,
            x: 0, y: 0
          });
        });
      }

      // 处理尺码和颜色
      let sizeOptions = [];
      let colors = [];
      let skuList = [];

      if (skuMatrix && skuMatrix.length > 0) {
        // 从 SKU 矩阵中提取尺码和颜色
        const sizes = [...new Set(skuMatrix.map(s => s.size))];
        const colors_set = [...new Set(skuMatrix.map(s => s.color))];

        // 如果有尺码类型，使用该类型下的尺码列表
        if (currentSizeCategoryId) {
          const category = this.data.sizeCategoryList.find(c => c.id === currentSizeCategoryId);
          if (category) {
            sizeOptions = (category.sizes || []).map(size => ({
              id: size.id,
              name: size.name,
              selected: sizes.includes(size.name)
            }));
          }
        }

        // 如果没有尺码类型或尺码类型下没有匹配的尺码，使用 SKU 中的实际尺码值
        if (sizeOptions.length === 0) {
          sizeOptions = sizes.map(sizeName => ({
            name: sizeName,
            selected: true
          }));
        }

        // 设置颜色（过滤掉"图片色"）
        colors = colors_set.filter(c => c && c !== '图片色');

        // 填充 SKU 列表（保留 skuId 和 sizeId 用于更新）
        skuList = skuMatrix.map(sku => ({
          skuId: sku.skuId || null,
          color: sku.color,
          size: sku.size,
          price: String(sku.price),
          costPrice: sku.costPrice || '',
          stock: String(sku.stock),
          soldMain: sku.soldMain,
          lockedMain: sku.lockedMain,
          availableMain: sku.availableMain,
          image: sku.image || '',
          sizeId: sku.sizeId || null
        }));
      } else {
        // 如果没有 SKU 数据，保持默认的尺码选项
        sizeOptions = this.data.sizeOptions;
      }

      this.setData({
        ...formData,
        mediaList: mediaList,
        currentSizeCategoryId,
        currentSizeCategoryName,
        sizeOptions: sizeOptions,
        colors: colors,
        skuList: skuList,
        colorInput: '',
        tagInput: ''
      });

      this.setData({
        costPrice: res.costPrice == null ? '' : String(res.costPrice),
        pricingRuleId: res.pricingRuleId == null ? '' : String(res.pricingRuleId),
        pricingRuleName: res.pricingRuleName || '',
        pricingRuleVersion: res.pricingRuleVersion || '',
        pricingRuleSegments: finance.segmentsWithLabels(res.pricingRuleSegments || []),
        ruleSource: '商品已保存规则'
      });

      // 套装商品：恢复 bundleGroups
      if (res.bundleGroups && res.bundleGroups.length > 0) {
        var bgs = res.bundleGroups.map(function(bg) {
          return {
            id: bg.id,
            name: bg.name,
            colors: [...new Set((bg.skus || []).map(function(s) { return s.spec; }))],
            sizeOptions: sizeOptions.slice(),
            skuList: (bg.skus || []).map(function(sku) {
              return {
                skuId: sku.id,
                sizeId: sku.sizeId,
                color: sku.spec || '默认',
                size: sku.size || '均码',
                price: String(sku.retailPrice || ''),
                costPrice: sku.costPrice == null ? '' : String(sku.costPrice),
                bundleGroupId: bg.id,
                stock: sku.unlimitedStock ? '' : String(sku.stockMain == null ? '' : sku.stockMain),
                soldMain: Number(sku.soldMain || 0),
                lockedMain: Number(sku.lockedMain || 0),
                availableMain: sku.unlimitedStock
                  ? sku.stockMain
                  : Number(sku.availableMain != null
                    ? sku.availableMain
                    : Math.max(0, Number(sku.stockMain || 0) - Number(sku.soldMain || 0) - Number(sku.lockedMain || 0))),
                image: productImageUrl(sku.imageUrl) || ''
              };
            })
          };
        });
        this.setData({
          isBundleMode: true,
          bundleGroups: bgs,
          activeGroupIndex: 0
        });
        this.loadGroupState(0);
      }

      this.refreshGrid(mediaList);
      wx.hideLoading();
      this.checkDraft();
    } catch (err) {
      this._productLoadFailed = true;
      console.error('加载商品失败:', err);
      wx.hideLoading();
      wx.showToast({ title: getErrorMessage(err, '加载失败'), icon: 'none' });
    }
  },

  // 加载直播商品详情用于转换
  loadLiveProductForConvert: async function(liveProductId) {
    this._productLoadFailed = false;
    wx.showLoading({ title: '加载中...' });
    try {
      // 调用直播商品详情接口
      const res = await api.get(`/products/${liveProductId}?manage=true`);

      const product = normalizeProductImages(res.product || res);
      const skusFromApi = res.skus || [];

      // 从 skus 数组中提取 SKU 数据，注意：不清除 skuId 和 sizeId，因为需要保留规格信息
      const skuMatrix = skusFromApi.map(sku => ({
        skuId: null, // 新商品的 SKU ID 需要置空，由后端生成
        color: sku.spec || '默认',
        size: sku.size || '均码',
        price: sku.retailPrice,
        costPrice: sku.costPrice == null ? '' : String(sku.costPrice),
        stock: sku.unlimitedStock ? '' : sku.stockMain,
        image: productImageUrl(sku.imageUrl) || '',
        sizeId: sku.sizeId || null // 保留 sizeId，使用相同的规格
      }));

      // 处理尺码类型：优先使用商品的 sizeCategoryId
      let currentSizeCategoryId = product.sizeCategoryId || null;
      let currentSizeCategoryName = '';

      // 如果有 sizeCategoryId，查找对应的类型名称
      if (currentSizeCategoryId && this.data.sizeCategoryList.length > 0) {
        const category = this.data.sizeCategoryList.find(c => c.id === currentSizeCategoryId);
        if (category) {
          currentSizeCategoryName = category.name;
        } else {
          currentSizeCategoryId = null;
        }
      }

      // 填充基本信息
      const formData = {
        title: product.name || '',
        titleLines: titleMeasureLines(product.name),
        articleNo: product.articleNo || '',
        videoUrl: product.videoUrl || '',
        videoThumbPath: res.useVideoCover ? (product.coverUrl || '') : '',
        useVideoCover: !!res.useVideoCover,
        shippingInfo: product.shippingInfo || '',
        description: product.description || '',
        fabricCare: product.fabricCare || '',
        sizeChartTip: product.sizeChartTip || '',
        warmTips: product.warmTips || '',
        purchaseNotice: getPurchaseNotice(product.purchaseNotice),
        sampleProduct: product.sampleProduct === true,
        autoShipment: product.autoShipment === true,
        sampleNotice: product.sampleNotice || this._defaultSampleNotice || DEFAULT_SAMPLE_NOTICE,
        selectedStalls: [],
        selectedTags: [],
        lookbookImgs: product.lookbookImages || [],
        detailImgs: product.detailImages || [],
        manualRelated: []
      };

      // 加载档口和标签的完整信息
      const stallIds = product.stallIds || [];
      const relateTagIds = product.relateTagIds || [];

      if (stallIds.length > 0) {
        const stallsRes = await api.get(auth.isStallManager() ? '/stall-managers/stalls/mine' : '/stalls/all');
        formData.selectedStalls = stallsRes
          .filter(s => stallIds.slice(0, 1).some(id => String(id) === String(s.id)))
          .map(s => ({ id: s.id, name: s.name }));
      }

      if (relateTagIds.length > 0) {
        const tagsRes = await api.get('/tags/all');
        formData.selectedTags = tagsRes
          .filter(t => relateTagIds.includes(t.id))
          .map(t => ({ id: t.id, name: t.name }));
      }

      // 加载关联商品的完整信息
      const relatedIds = product.relatedProductIds || [];
      if (relatedIds.length > 0) {
        const relatedProducts = await Promise.all(
          relatedIds.map(id => api.get(`/products/${id}`).catch(err => null))
        );
        formData.manualRelated = relatedProducts
          .filter(r => r !== null && r.product)
          .map(r => ({
            id: r.product.id,
            name: r.product.name,
            coverUrl: r.product.coverUrl,
            retailPrice: r.product.retailPrice,
            displayPrice: r.product.displayPrice
          }));
      }

      // 处理封面图和轮播图
      let mediaList = [];
      if (product.coverUrl && !formData.useVideoCover) {
        mediaList.push({
          id: 'cover_' + Date.now(),
          url: product.coverUrl,
          x: 0, y: 0
        });
      }
      if (product.bannerImages && product.bannerImages.length > 0) {
        product.bannerImages.forEach((url, index) => {
          mediaList.push({
            id: 'banner_' + index + '_' + Date.now(),
            url: url,
            x: 0, y: 0
          });
        });
      }

      // 处理尺码和颜色
      let sizeOptions = [];
      let colors = [];
      let skuList = [];

      if (skuMatrix && skuMatrix.length > 0) {
        // 从 SKU 矩阵中提取尺码和颜色
        const sizes = [...new Set(skuMatrix.map(s => s.size))];
        const colors_set = [...new Set(skuMatrix.map(s => s.color))];

        // 如果有尺码类型，使用该类型下的尺码列表
        if (currentSizeCategoryId) {
          const category = this.data.sizeCategoryList.find(c => c.id === currentSizeCategoryId);
          if (category) {
            sizeOptions = (category.sizes || []).map(size => ({
              id: size.id,
              name: size.name,
              selected: sizes.includes(size.name)
            }));
          }
        }

        // 如果没有尺码类型或尺码类型下没有匹配的尺码，使用 SKU 中的实际尺码值
        if (sizeOptions.length === 0) {
          sizeOptions = sizes.map(sizeName => ({
            name: sizeName,
            selected: true
          }));
        }

        // 设置颜色（过滤掉"图片色"）
        colors = colors_set.filter(c => c && c !== '图片色');

        // 填充 SKU 列表（skuId 置空，由后端生成新 ID）
        skuList = skuMatrix.map(sku => ({
          skuId: null, // 新商品 SKU ID 置空
          color: sku.color,
          size: sku.size,
          price: String(sku.price),
          costPrice: sku.costPrice || '',
          stock: String(sku.stock),
          image: sku.image || '',
          sizeId: sku.sizeId // 保留 sizeId
        }));
      } else {
        // 如果没有 SKU 数据，保持默认的尺码选项
        sizeOptions = this.data.sizeOptions;
      }

      this.setData({
        ...formData,
        mediaList: mediaList,
        currentSizeCategoryId,
        currentSizeCategoryName,
        sizeOptions: sizeOptions,
        colors: colors,
        skuList: skuList,
        colorInput: '',
        tagInput: ''
      });

      this.setData({
        costPrice: res.costPrice == null ? '' : String(res.costPrice),
        pricingRuleId: res.pricingRuleId == null ? '' : String(res.pricingRuleId),
        pricingRuleName: res.pricingRuleName || '', pricingRuleVersion: res.pricingRuleVersion || '',
        pricingRuleSegments: finance.segmentsWithLabels(res.pricingRuleSegments || []),
        ruleSource: '复制直播商品规则'
      });
      if (res.bundleGroups && res.bundleGroups.length) {
        const groups = res.bundleGroups.map(group => ({
          id: null, name: group.name,
          colors: [...new Set((group.skus || []).map(sku => sku.spec || '图片色'))],
          sizeOptions: sizeOptions.map(size => ({ ...size, selected: (group.skus || []).some(sku => sku.size === size.name) })),
          skuList: (group.skus || []).map(sku => ({
            skuId: null, sizeId: sku.sizeId || null, bundleGroupId: null,
            color: sku.spec || '图片色', size: sku.size || '均码',
            costPrice: sku.costPrice == null ? '' : String(sku.costPrice), price: String(sku.retailPrice || ''),
            stock: sku.unlimitedStock ? '' : String(sku.stockMain == null ? '' : sku.stockMain),
            image: productImageUrl(sku.imageUrl) || ''
          }))
        }));
        this.setData({ isBundleMode: true, bundleGroups: groups, activeGroupIndex: 0 });
        this.loadGroupState(0);
      }

      this.refreshGrid(mediaList);
      wx.hideLoading();
      this.checkDraft();

      // 提示用户
      wx.showToast({
        title: '已加载直播商品数据',
        icon: 'success'
      });
    } catch (err) {
      this._productLoadFailed = true;
      console.error('加载直播商品失败:', err);
      wx.hideLoading();
      wx.showToast({ title: getErrorMessage(err, '加载失败'), icon: 'none' });
    }
  },

  // 标记表单已变更，检查是否需要启用退出拦截
  _markDirty: function() {
    this._lastEditTime = Date.now();
    this._updateExitGuard();
  },

  onReady() {
    // 以商品详情输入框的实际高度为上限，保持两个输入框的最大高度一致。
    this.createSelectorQuery().select('#desc-input').boundingClientRect(rect => {
      if (rect && rect.height > 0) {
        this.setData({ titleMaxHeight: rect.height });
      }
    }).exec();
  },

  onTitleLineChange(e) {
    if (this.data.editorSkyline) return;
    // 原生事件包含自动折行、手动换行后的实际文本高度，也适用于商品和草稿回填。
    const height = Number(e.detail.height);
    if (Number.isFinite(height) && height >= 0 && height !== this.data.titleContentHeight) {
      this.setData({ titleContentHeight: height });
    }
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    const value = e.detail.value;
    const patch = { [field]: value };
    if (field === 'title') patch.titleLines = titleMeasureLines(value);
    this.setData(patch);
    this._markDirty();
  },

  // ================= 拖拽媒体池 =================
  refreshGrid(list = this.data.mediaList) {
    const offset = this.data.useVideoCover ? 1 : 0;
    let positionedList = list.map((item, index) => {
      if (index !== this.data.dragIndex) {
        item.x = ((index + offset) % COLUMNS) * ITEM_SIZE;
        item.y = Math.floor((index + offset) / COLUMNS) * ITEM_SIZE;
      }
      return item;
    });

    let btnIndex = list.length + offset;
    let btnX = (btnIndex % COLUMNS) * ITEM_SIZE;
    let btnY = Math.floor(btnIndex / COLUMNS) * ITEM_SIZE;
    let rows = Math.ceil((btnIndex + (list.length < MAX_PRODUCT_IMAGES ? 1 : 0)) / COLUMNS);
    rows = Math.max(rows, 1);

    this.setData({
      mediaList: positionedList,
      uploadBtnX: btnX,
      uploadBtnY: btnY,
      dragAreaHeight: rows * ITEM_SIZE
    });
  },

  chooseMedia() {
    this._markDirty();
    const remaining = MAX_PRODUCT_IMAGES - this.data.mediaList.length;
    if (remaining <= 0) {
      return wx.showToast({ title: '商品图片最多99张', icon: 'none' });
    }
    wx.chooseMedia({
      count: Math.min(MAX_MEDIA_PICK_COUNT, remaining),
      mediaType: ['image'],
      sourceType: ['camera', 'album'],
      sizeType: ['compressed'],
      success: (res) => {
        let newItems = res.tempFiles.map((file, i) => ({
          id: 'img_' + Date.now() + i,
          url: file.tempFilePath,
          x: 0, y: 0
        }));
        let list = this.data.mediaList.concat(newItems);
        this.refreshGrid(list);

      },
      fail: (err) => {
        console.error('选择图片失败:', err);
      }
    });
  },

  removeMedia(e) {
    this._markDirty();
    const index = e.currentTarget.dataset.index;
    let list = this.data.mediaList;
    list.splice(index, 1);
    this.refreshGrid(list);
  },

  onSkylineImageTouchStart(e) {
    if (this._skylineImageDrag) return;
    const touch = e.changedTouches?.[0] || e.touches?.[0];
    this._skylineImageTouch = touch && { index: Number(e.currentTarget.dataset.index), touch };
  },

  onDragStart(e) {
    if (this.data.dragIndex >= 0 || this.data.editorImageDragging) return;
    const index = Number(e.currentTarget.dataset.index);
    const item = this.data.mediaList[index];
    if (!item) return;
    const patch = { dragIndex: index, tempMoveX: item.x, tempMoveY: item.y };
    if (this.data.editorSkyline) {
      const start = this._skylineImageTouch;
      const touch = (start?.index === index ? start.touch : null) || e.changedTouches?.[0] || e.touches?.[0];
      const x = touch?.clientX ?? e.detail?.x;
      const y = touch?.clientY ?? e.detail?.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      this._skylineImageDrag = { identifier: touch?.identifier, x, y, itemX: item.x, itemY: item.y };
      patch.editorImageDragging = true;
    }
    this.setData(patch);
    wx.vibrateShort();
  },

  onDragMove(e) {
    if (this.data.dragIndex === -1) return;
    this.data.tempMoveX = e.detail.x;
    this.data.tempMoveY = e.detail.y;
  },

  getSkylineImagePosition(touches) {
    const drag = this._skylineImageDrag;
    if (!drag) return null;
    const touch = drag.identifier == null ? touches?.[0] : touches?.find(point => point.identifier === drag.identifier);
    if (!Number.isFinite(touch?.clientX) || !Number.isFinite(touch?.clientY)) return null;
    return {
      tempMoveX: drag.itemX + touch.clientX - drag.x,
      tempMoveY: drag.itemY + touch.clientY - drag.y
    };
  },

  onSkylineImageTouchMove(e) {
    const position = this.getSkylineImagePosition(e.touches?.length ? e.touches : e.changedTouches);
    if (position) this.setData(position);
  },

  onDragEnd(e) {
    this._skylineImageTouch = null;
    if (this.data.dragIndex === -1) return;
    const drag = this._skylineImageDrag;
    const position = this.getSkylineImagePosition(e?.changedTouches);
    if (drag?.identifier != null && e?.changedTouches?.length && !position) return;
    if (!drag) this._markDirty();
    const { tempMoveX, tempMoveY } = position || this.data;
    let dragIdx = this.data.dragIndex;
    let list = [...this.data.mediaList];

    let dropCol = Math.round(tempMoveX / ITEM_SIZE);
    let dropRow = Math.round(tempMoveY / ITEM_SIZE);

    if (dropCol < 0) dropCol = 0;
    if (dropCol >= COLUMNS) dropCol = COLUMNS - 1;
    if (dropRow < 0) dropRow = 0;

    let targetIdx = Math.max(0, dropRow * COLUMNS + dropCol - (this.data.useVideoCover ? 1 : 0));
    if (targetIdx >= list.length) targetIdx = list.length - 1;

    const reordered = targetIdx !== dragIdx;
    if (reordered) {
      let movingItem = list.splice(dragIdx, 1)[0];
      list.splice(targetIdx, 0, movingItem);
    }

    this.finishImageDrag(() => {
      this.refreshGrid(list);
      if (drag && reordered) this._markDirty();
    });
  },

  onDragCancel() {
    this._skylineImageTouch = null;
    if (this.data.dragIndex >= 0) this.finishImageDrag(() => this.refreshGrid());
  },

  finishImageDrag(callback) {
    const patch = { dragIndex: -1 };
    if (this._skylineImageDrag) {
      this._skylineImageDrag = null;
      this._suppressSkylineImageTapUntil = Date.now() + 300;
      patch.editorImageDragging = false;
    }
    this.setData(patch, callback);
  },

  previewSkylineGridImage(e) {
    if (!this._skylineImageDrag && Date.now() >= (this._suppressSkylineImageTapUntil || 0)) this.previewMediaImage(e);
  },

  removeSkylineGridImage(e) {
    if (!this._skylineImageDrag && Date.now() >= (this._suppressSkylineImageTapUntil || 0)) this.removeMedia(e);
  },

  onExtraImageDragState(e) {
    this.setData({ editorImageDragging: e.detail.dragging });
  },

  // ================= 视频上传 =================
  previewEditorVideo: function() {
    if (!this.data.videoUrl) return;
    wx.previewMedia({
      sources: [{ url: this.data.videoUrl, type: 'video', poster: this.data.videoThumbPath || '' }],
      current: 0,
      fail: () => wx.showToast({ title: '视频预览失败，请稍后重试', icon: 'none' })
    });
  },

  uploadVideo() {
    if (this.data.useVideoCover) {
      return wx.showToast({ title: '请先取消视频封面勾选，再更换视频', icon: 'none' });
    }
    this._markDirty();
    wx.chooseMedia({
      count: 1,
      mediaType: ['video'],
      sourceType: ['camera', 'album'],
      compressed: true,
      success: (res) => {
        const tempFile = res.tempFiles[0];
        // 时长校验：最长 60 秒
        if (tempFile.duration && tempFile.duration > 60) {
          wx.showToast({ title: '视频最长1分钟，请重新选择', icon: 'none' });
          return;
        }
        this.setData({
          videoUrl: tempFile.tempFilePath,
          videoThumbPath: '',
          useVideoCover: false
        });
      },
      fail: (err) => {
        console.error('选择视频失败:', err);
        wx.showToast({ title: '选择失败', icon: 'none' });
      }
    });
  },

  removeVideo() {
    this._markDirty();
    this._videoCoverTask = null;
    this._videoCoverSource = null;
    this.setData({
      videoUrl: '',
      videoThumbPath: '',
      useVideoCover: false,
      videoCoverLoading: false
    });
    this.refreshGrid();
  },

  toggleVideoCover() {
    this._markDirty();
    const selected = !this.data.useVideoCover;
    this.setData({ useVideoCover: selected });
    this.refreshGrid();
    if (selected) this.ensureVideoCover().catch(() => {});
  },

  previewVideoCover() {
    if (this.data.videoThumbPath) this.previewImageSafe(this.data.videoThumbPath, [this.data.videoThumbPath]);
  },

  retryVideoCover() {
    this.ensureVideoCover().catch(() => {});
  },

  ensureVideoCover() {
    if (this.data.videoThumbPath) return Promise.resolve(this.data.videoThumbPath);
    const source = this.data.videoUrl;
    if (this._videoCoverTask && this._videoCoverSource === source) return this._videoCoverTask;
    if (!source) return Promise.reject(new Error('请先选择商品视频'));
    this._videoCoverSource = source;
    this.setData({ videoCoverLoading: true });
    const task = extractVideoCover(source).then(path => {
      if (!this._videoCoverDisposed && this._videoCoverTask === task && this.data.videoUrl === source) {
        this.setData({ videoThumbPath: path });
      }
      return path;
    }).catch(error => {
      if (!this._videoCoverDisposed && this._videoCoverTask === task && this.data.useVideoCover && this.data.videoUrl === source) {
        wx.showToast({ title: getErrorMessage(error, '视频封面生成失败，请重试'), icon: 'none' });
      }
      throw error;
    }).finally(() => {
      if (this._videoCoverTask === task) {
        this._videoCoverTask = null;
        if (!this._videoCoverDisposed) this.setData({ videoCoverLoading: false });
      }
    });
    this._videoCoverTask = task;
    return task;
  },

  // ================= 通用文件上传（COS 直传） =================
  uploadFile: async function(filePath, contentType) {

    const isVideo = filePath.toLowerCase().endsWith('.mp4');
    const isImage = contentType && contentType.startsWith('image/');
    try {
      if (isVideo) {
        const compressResult = await compressVideo(filePath);
        filePath = compressResult.path;
      } else if (isImage || !isVideo) {
        const compressResult = await compressImage(filePath);
        filePath = compressResult.path;
      }
    } catch (e) {
      console.warn('压缩异常，使用原文件:', e);
    }

    // 二次确认文件路径有效（macOS 上压缩后的 temp 路径可能已失效）
    try {
      var fs = wx.getFileSystemManager();
      fs.accessSync(filePath);
    } catch (e) {
      throw new Error('图片文件已失效，请重新选择图片');
    }

    const cosUpload = require('../../utils/cos-upload');
    return cosUpload.uploadFile(filePath, 'products');
  },

  // ================= 选填图上传 =================
  syncProductImagesToLookbook() {
    const images = this.data.mediaList.map(item => item.url).filter(Boolean);
    if (images.length === 0) {
      wx.showToast({ title: '请先添加商品图片', icon: 'none' });
      return;
    }

    this.setData({ lookbookImgs: images });
    this._markDirty();
    wx.showToast({ title: '图片已同步', icon: 'success' });
  },

  chooseExtraImage(e) {
    this._markDirty();
    const type = e.currentTarget.dataset.type;
    let currentList = this.data[`${type}Imgs`];
    wx.chooseMedia({
      count: 9,
      mediaType: ['image'],
      sizeType: ['compressed'],
      success: (res) => {
        const newPaths = res.tempFiles.map(file => file.tempFilePath);
        this.setData({ [`${type}Imgs`]: currentList.concat(newPaths) });
      }
    });
  },

  removeExtraImage(e) {
    this._markDirty();
    const { type, index } = e.currentTarget.dataset;
    let list = this.data[`${type}Imgs`];
    list.splice(index, 1);
    this.setData({ [`${type}Imgs`]: list });
  },

  onExtraImagesChange(e) {
    const type = e.currentTarget.dataset.type;
    if (type !== 'lookbook' && type !== 'detail') return;
    this.setData({ [`${type}Imgs`]: e.detail.images });
    this._markDirty();
  },

  // ================= 分类、尺码、颜色、SKU =================
  removeTag(e) {
    this._markDirty();
    let id = e.currentTarget.dataset.id;
    this.setData({ selectedTags: this.data.selectedTags.filter(t => t.id !== id) });
  },

  // ================= 选择历史档口 =================
  selectRecentStall(e) {
    this._markDirty();
    const item = e.currentTarget.dataset.item;
    const exists = this.data.selectedStalls.find(s => s.id === item.id);
    if (!exists) {
      this.setData({
        selectedStalls: [item]
      });
      this._saveLastStallSelection();
    }
  },

  // ================= 选择历史标签 =================
  selectRecentTag(e) {
    this._markDirty();
    const item = e.currentTarget.dataset.item;
    const exists = this.data.selectedTags.find(t => t.id === item.id);
    if (!exists) {
      this.setData({
        selectedTags: [...this.data.selectedTags, item]
      });
    }
  },

  // ================= 档口搜索与选择 =================
  onStallSearchInput(e) {
    const keyword = e.detail.value.trim();
    this.setData({ stallSearchKeyword: keyword });
    if (keyword.length > 0) {
      this.searchStalls(keyword);
    } else {
      this.setData({ showStallSearch: false, showStallCreate: false, stallSearchResults: [] });
    }
  },

  searchStalls: async function(keyword) {
    if (auth.isStallManager() || this.data.isStallScoped) {
      const matches = (this.data.assignedStalls || []).filter(s => s.name.includes(keyword.trim()));
      const selectedIds = (this.data.selectedStalls || []).map(s => String(s.id));
      this.setData({ stallSearchResults: matches.filter(s => !selectedIds.includes(String(s.id))),
        showStallSearch: matches.length > 0, showStallCreate: false });
      return;
    }
    try {
      const res = await api.get(`/stalls/search?keyword=${encodeURIComponent(keyword)}`);
      // 过滤掉已选择的档口
      const selectedIds = this.data.selectedStalls.map(s => s.id);
      const filtered = (res.results || []).filter(s => !selectedIds.includes(s.id));
      // 如果没有精确匹配，显示新增按钮
      const hasExactMatch = res.exactMatch || false;
      this.setData({
        showStallSearch: filtered.length > 0,
        stallSearchResults: filtered,
        showStallCreate: !hasExactMatch && keyword.trim()
      });
    } catch (err) {
      console.error('搜索档口失败:', err);
      this.setData({ showStallSearch: false, showStallCreate: false });
    }
  },

  selectStall(e) {
    const item = e.currentTarget.dataset.item;
    const exists = this.data.selectedStalls.find(s => s.id === item.id);
    if (!exists) {
      this.setData({
        selectedStalls: [item],
        showStallSearch: false,
        showStallCreate: false,
        stallSearchKeyword: '',
        stallSearchResults: []
      });
      this._saveLastStallSelection();
    }
  },

  removeStall(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ selectedStalls: this.data.selectedStalls.filter(s => s.id !== id) });
    this._saveLastStallSelection();
  },

  // 保存当前档口选择到本地（记忆功能，当天有效）
  _saveLastStallSelection: function() {
    try {
      var today = new Date();
      var dateStr = today.getFullYear() + '-' +
        String(today.getMonth() + 1).padStart(2, '0') + '-' +
        String(today.getDate()).padStart(2, '0');
      wx.setStorageSync('last_stall_selection', {
        date: dateStr,
        userId: (auth.getUserInfo() || {}).userId,
        stalls: this.data.selectedStalls
      });
    } catch (e) {
      // ignore
    }
  },

  // 加载上次的档口选择（仅当天有效，仅创建模式使用）
  _loadLastStallSelection: function() {
    try {
      var saved = wx.getStorageSync('last_stall_selection');
      if (!saved || !saved.date || !Array.isArray(saved.stalls)) return;
      const userId = (auth.getUserInfo() || {}).userId;
      // 兼容旧缓存；新缓存按账号校验，避免切换账号后串用选择。
      if (saved.userId != null && String(saved.userId) !== String(userId)) return;

      var today = new Date();
      var dateStr = today.getFullYear() + '-' +
        String(today.getMonth() + 1).padStart(2, '0') + '-' +
        String(today.getDate()).padStart(2, '0');

      if (saved.date !== dateStr) {
        wx.removeStorageSync('last_stall_selection');
        return;
      }

      let stalls = saved.stalls;
      if (auth.isStallManager() || this.data.isStallScoped) {
        // 使用当前分配名单里的资料，过滤已收回的档口并更新名称。
        const selectedIds = new Set(stalls.filter(Boolean).map(stall => String(stall.id)));
        stalls = (this.data.assignedStalls || []).filter(stall => selectedIds.has(String(stall.id)));
      }
      if (stalls.length > 0) {
        this.setData({ selectedStalls: stalls.slice(0, 1) });
      }
    } catch (e) {
      // ignore
    }
  },

  // ================= 标签搜索与选择 =================
  onTagSearchInput(e) {
    const keyword = e.detail.value.trim();
    this.setData({ tagSearchKeyword: keyword });
    if (keyword.length > 0) {
      this.searchTags(keyword);
    } else {
      this.setData({ showTagSearch: false, showTagCreate: false, tagSearchResults: [] });
    }
  },

  searchTags: async function(keyword) {
    try {
      const res = await api.get(`/tags/search?keyword=${encodeURIComponent(keyword)}`);
      // 过滤掉已选择的标签
      const selectedIds = this.data.selectedTags.map(t => t.id);
      const filtered = (res.results || []).filter(t => !selectedIds.includes(t.id));
      // 如果没有精确匹配，显示新增按钮
      const hasExactMatch = res.exactMatch || false;
      this.setData({
        showTagSearch: filtered.length > 0,
        tagSearchResults: filtered,
        showTagCreate: !hasExactMatch && keyword.trim()
      });
    } catch (err) {
      console.error('搜索标签失败:', err);
      this.setData({ showTagSearch: false, showTagCreate: false });
    }
  },

  selectTag(e) {
    const item = e.currentTarget.dataset.item;
    const exists = this.data.selectedTags.find(t => t.id === item.id);
    if (!exists) {
      this.setData({
        selectedTags: [...this.data.selectedTags, item],
        showTagSearch: false,
        showTagCreate: false,
        tagSearchKeyword: '',
        tagSearchResults: []
      });
    }
  },

  // ================= 新增档口/标签 =================
  createStall: async function() {
    const name = this.data.stallSearchKeyword.trim();
    if (!name) return;

    wx.showLoading({ title: '创建中...' });
    try {
      const res = await api.post('/stalls', { name });
      wx.hideLoading();
      wx.showToast({ title: '添加成功', icon: 'success' });

      // 添加到已选择列表
      const newItem = { id: res.stall.id, name: res.stall.name };
      this.setData({
        selectedStalls: [newItem],
        showStallSearch: false,
        showStallCreate: false,
        stallSearchKeyword: '',
        stallSearchResults: []
      });
      this._saveLastStallSelection();
    } catch (err) {
      wx.hideLoading();
      console.error('创建档口失败:', err);
      wx.showToast({ title: getErrorMessage(err, '创建失败'), icon: 'none' });
    }
  },

  createTag: async function() {
    const name = this.data.tagSearchKeyword.trim();
    if (!name) return;

    wx.showLoading({ title: '创建中...' });
    try {
      const res = await api.post('/tags', { name });
      wx.hideLoading();
      wx.showToast({ title: '添加成功', icon: 'success' });

      // 添加到已选择列表
      const newItem = { id: res.tag.id, name: res.tag.name };
      this.setData({
        selectedTags: [...this.data.selectedTags, newItem],
        showTagSearch: false,
        showTagCreate: false,
        tagSearchKeyword: '',
        tagSearchResults: []
      });
    } catch (err) {
      wx.hideLoading();
      console.error('创建标签失败:', err);
      wx.showToast({ title: getErrorMessage(err, '创建失败'), icon: 'none' });
    }
  },

  // ================= 尺码配置相关 =================
  // 加载尺码类型和尺码
  loadSizeCategories: async function() {
    try {
      const res = await api.get('/sizes/categories');

      // 默认选择第一个尺码类型
      let currentSizeCategoryId = null;
      let currentSizeCategoryName = '';
      let sizeOptions = [];

      if (res && res.length > 0) {
        currentSizeCategoryId = res[0].id;
        currentSizeCategoryName = res[0].name;
        sizeOptions = (res[0].sizes || []).map(size => ({
          id: size.id,
          name: size.name,
          selected: false
        }));
      }

      this.setData({
        sizeCategoryList: res || [],
        currentSizeCategoryId,
        currentSizeCategoryName,
        sizeOptions
      });
    } catch (err) {
      console.error('加载尺码类型失败:', err);
    }
  },

  // 打开尺码配置弹窗
  openSizeModal: function() {
    this.setData({
      showSizeModal: true,
      newSizeCategoryName: '',
      newCategoryName: '',
      newSizeName: ''
    });
  },

  // 关闭尺码配置弹窗
  closeSizeModal: function() {
    this.setData({ showSizeModal: false });
  },

  // 切换尺码类型
  switchSizeCategory: function(e) {
    this._markDirty();
    const categoryId = e.currentTarget.dataset.id;
    const category = this.data.sizeCategoryList.find(c => c.id === categoryId);

    if (category) {
      const sizeOptions = (category.sizes || []).map(size => ({
        id: size.id,
        name: size.name,
        selected: this.data.sizeOptions.find(s => s.name === size.name)?.selected || false
      }));

      this.setData({
        currentSizeCategoryId: categoryId,
        currentSizeCategoryName: category.name,
        sizeOptions
      });
    }
  },

  // 新增尺码类型
  addSizeCategory: async function() {
    const name = this.data.newCategoryName.trim();
    if (!name) {
      wx.showToast({ title: '请输入类型名称', icon: 'none' });
      return;
    }

    try {
      await api.post('/sizes/categories', { name });
      wx.showToast({ title: '添加成功', icon: 'success' });

      // 重新加载尺码类型
      await this.loadSizeCategories();
      this.setData({ newCategoryName: '' });
    } catch (err) {
      console.error('创建尺码类型失败:', err);
      wx.showToast({ title: getErrorMessage(err, '创建失败'), icon: 'none' });
    }
  },

  // 删除尺码类型
  deleteSizeCategory: async function(e) {
    const categoryId = e.currentTarget.dataset.id;

    wx.showModal({
      title: '确认删除',
      content: '删除后将同时删除该类型下的所有尺码，确定吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            await api.delete(`/sizes/categories/${categoryId}`);
            wx.showToast({ title: '删除成功', icon: 'success' });

            // 重新加载尺码类型
            await this.loadSizeCategories();
          } catch (err) {
            console.error('删除尺码类型失败:', err);
            wx.showToast({ title: getErrorMessage(err, '删除失败'), icon: 'none' });
          }
        }
      }
    });
  },

  // 新增尺码
  addSize: async function() {
    const name = this.data.newSizeName.trim();
    if (!name) {
      wx.showToast({ title: '请输入尺码名称', icon: 'none' });
      return;
    }

    // 检查是否已存在
    const exists = this.data.sizeOptions.find(s => s.name === name);
    if (exists) {
      wx.showToast({ title: '该尺码已存在', icon: 'none' });
      return;
    }

    try {
      const res = await api.post(`/sizes/categories/${this.data.currentSizeCategoryId}/sizes`, { name });
      wx.showToast({ title: '添加成功', icon: 'success' });

      // 添加新尺码到列表
      const newSize = {
        id: res.size.id,
        name: res.size.name,
        selected: false
      };
      this.setData({
        sizeOptions: [...this.data.sizeOptions, newSize],
        newSizeName: ''
      });

      // 更新当前尺码类型的 sizes 列表
      const categoryIndex = this.data.sizeCategoryList.findIndex(c => c.id === this.data.currentSizeCategoryId);
      if (categoryIndex !== -1) {
        const category = this.data.sizeCategoryList[categoryIndex];
        category.sizes = [...(category.sizes || []), res.size];
        const sizeCategoryList = [...this.data.sizeCategoryList];
        sizeCategoryList[categoryIndex] = category;
        this.setData({ sizeCategoryList });
      }
    } catch (err) {
      console.error('创建尺码失败:', err);
      wx.showToast({ title: getErrorMessage(err, '创建失败'), icon: 'none' });
    }
  },

  // 删除尺码
  deleteSize: async function(e) {
    const sizeId = e.currentTarget.dataset.id;
    const sizeName = e.currentTarget.dataset.name;

    wx.showModal({
      title: '确认删除',
      content: `确定要删除尺码"${sizeName}"吗？`,
      success: async (res) => {
        if (res.confirm) {
          try {
            await api.delete(`/sizes/sizes/${sizeId}`);
            wx.showToast({ title: '删除成功', icon: 'success' });

            // 从列表中移除
            const sizeOptions = this.data.sizeOptions.filter(s => s.id !== sizeId);
            this.setData({ sizeOptions });

            // 同时更新当前尺码类型的 sizes 列表
            const categoryIndex = this.data.sizeCategoryList.findIndex(c => c.id === this.data.currentSizeCategoryId);
            if (categoryIndex !== -1) {
              const category = this.data.sizeCategoryList[categoryIndex];
              category.sizes = (category.sizes || []).filter(s => s.id !== sizeId);
              const sizeCategoryList = [...this.data.sizeCategoryList];
              sizeCategoryList[categoryIndex] = category;
              this.setData({ sizeCategoryList });
            }
          } catch (err) {
            console.error('删除尺码失败:', err);
            wx.showToast({ title: getErrorMessage(err, '删除失败'), icon: 'none' });
          }
        }
      }
    });
  },

  // ================= SKU 删除 =================
  removeSku(e) {
    this._markDirty();
    const index = e.currentTarget.dataset.index;
    const skuList = this.data.skuList;
    skuList.splice(index, 1);
    this.setData({ skuList });
  },

  toggleSize(e) {
    const index = e.currentTarget.dataset.index;
    const key = `sizeOptions[${index}].selected`;
    this.setData({ [key]: !this.data.sizeOptions[index].selected }, () => {
      this.generateSkuMatrix();
    });
  },

  // ====== 修复：颜色输入为空时，默认赋值“图片色” ======
  addColor() {
    this._markDirty();
    let val = this.data.colorInput.trim();
    
    // 🚀 核心逻辑：如果什么都不填，默认赋予“图片色”
    if (!val) {
      val = '图片色';
    }

    // 防御机制：防止重复添加同一个颜色标签
    if (!this.data.colors.includes(val)) {
      this.setData({ 
        colors: [...this.data.colors, val], 
        colorInput: '' 
      }, () => {
        // 标签加好后，立刻向下触发，渲染出 SKU 列表
        this.generateSkuMatrix();
      });
    } else {
      // 如果已经有这个颜色了，默默清空输入框，不弹报错，保持高级体验
      this.setData({ colorInput: '' });
    }
  },

  removeColor(e) {
    this._markDirty();
    const index = e.currentTarget.dataset.index;
    let colors = this.data.colors;
    colors.splice(index, 1);
    this.setData({ colors }, () => {
      this.generateSkuMatrix();
    });
  },

  generateSkuMatrix() {
    let activeSizes = this.data.sizeOptions.filter(s => s.selected).map(s => s.name);
    let activeColors = this.data.colors;
    // 不选尺码默认"均码"，不选颜色默认"图片色"
    let sizes = activeSizes.length > 0 ? activeSizes : ['均码'];
    let colors = activeColors.length > 0 ? activeColors : ['图片色'];
    let newSkuList = [];
    let oldSkuList = this.data.skuList;

    colors.forEach(c => {
      sizes.forEach(s => {
        // 根据颜色 + 尺码匹配原有的 SKU（使用 spec+size 组合作为匹配键）
        let existItem = oldSkuList.find(old => old.color === c && old.size === s);
        newSkuList.push({
          skuId: existItem ? existItem.skuId : null,  // 保留 skuId，新增组合为 null
          sizeId: existItem ? existItem.sizeId : null,  // 保留 sizeId
          color: c,
          size: s,
          price: existItem ? existItem.price : '',
          costPrice: existItem ? existItem.costPrice : this.data.costPrice,
          stock: existItem ? existItem.stock : '',
          soldMain: existItem ? Number(existItem.soldMain || 0) : 0,
          lockedMain: existItem ? Number(existItem.lockedMain || 0) : 0,
          availableMain: existItem ? Number(existItem.availableMain || 0) : 0,
          image: existItem ? (existItem.image || '') : ''
        });
      });
    });

    // 关键修复：收集不在新矩阵中但存在于旧列表中的 SKU（有 skuId 的）
    // 这些 SKU 可能已被业务单据（库存流水、采购单）引用，必须保留
    // 将它们添加到 skuList 末尾，标记为 _toBeRemoved，前端会隐藏但提交时后端会将其标记为 disabled
    const newKeys = new Set(newSkuList.map(item => `${item.color}-${item.size}`));
    oldSkuList.forEach(oldItem => {
      const oldKey = `${oldItem.color}-${oldItem.size}`;
      if (!newKeys.has(oldKey) && oldItem.skuId) {
        // 这个 SKU 不在新矩阵中，但有 skuId（可能已被引用），需要保留
        newSkuList.push({
          skuId: oldItem.skuId,
          sizeId: oldItem.sizeId || null,
          color: oldItem.color,
          size: oldItem.size,
          price: oldItem.price,
          costPrice: oldItem.costPrice,
          stock: oldItem.stock,
          soldMain: Number(oldItem.soldMain || 0),
          lockedMain: Number(oldItem.lockedMain || 0),
          availableMain: Number(oldItem.availableMain || 0),
          image: oldItem.image || '',
          _toBeRemoved: true  // 标记：前端隐藏，提交后端时会被标记为 disabled
        });
      }
    });

    this.setData({ skuList: newSkuList });
    this._afterBundleSkuChange();
  },

  applyBatch() {
    // 打开批量设置弹窗
    const { skuList, colors, sizeOptions } = this.data;
    const selectedSizes = sizeOptions.filter(s => s.selected).map(s => s.name);

    this.setData({
      batchCost: '',
      batchPrice: '',
      batchStock: '',
      batchImage: '',
      batchSelectedColors: colors.map(c => ({ name: c, selected: false })),
      batchSelectedSizes: selectedSizes.map(s => ({ name: s, selected: false })),
      showBatchModal: true
    });
  },

  // 批量设置弹窗相关方法
  toggleBatchColor(e) {
    const index = e.currentTarget.dataset.index;
    const key = `batchSelectedColors[${index}].selected`;
    this.setData({ [key]: !this.data.batchSelectedColors[index].selected });
  },

  toggleBatchSize(e) {
    const index = e.currentTarget.dataset.index;
    const key = `batchSelectedSizes[${index}].selected`;
    this.setData({ [key]: !this.data.batchSelectedSizes[index].selected });
  },

  // 全选/取消全选颜色
  toggleSelectAllColors() {
    const allSelected = this.data.batchSelectedColors.every(c => c.selected);
    const updatedColors = this.data.batchSelectedColors.map(c => ({
      ...c,
      selected: !allSelected
    }));
    this.setData({ batchSelectedColors: updatedColors });
  },

  // 全选/取消全选尺码
  toggleSelectAllSizes() {
    const allSelected = this.data.batchSelectedSizes.every(s => s.selected);
    const updatedSizes = this.data.batchSelectedSizes.map(s => ({
      ...s,
      selected: !allSelected
    }));
    this.setData({ batchSelectedSizes: updatedSizes });
  },

  closeBatchModal() {
    this.setData({ showBatchModal: false });
  },

  // 编辑全部库存时，实时预估可用库存；清空库存则恢复接口返回的旧值。
  getExpectedAvailableStock(sku, stock) {
    const stockText = String(stock == null ? '' : stock).trim();
    if (stockText === '') {
      return Number(sku.availableMain || 0);
    }

    const totalStock = Number(stockText);
    if (!Number.isFinite(totalStock)) {
      return Number(sku.availableMain || 0);
    }

    return Math.max(0, totalStock - Number(sku.soldMain || 0) - Number(sku.lockedMain || 0));
  },

  confirmBatch() {
    this._markDirty();
    const { batchCost, batchStock, batchImage, batchSelectedColors, batchSelectedSizes, skuList } = this.data;
    const batchPrice = this.canManuallyPrice() ? this.data.batchPrice : '';

    if (!batchCost && !batchPrice && !batchStock && !batchImage) {
      return wx.showToast({ title: '请输入值', icon: 'none' });
    }

    // 获取选中的颜色和尺码
    const selectedColors = batchSelectedColors.filter(c => c.selected).map(c => c.name);
    const selectedSizes = batchSelectedSizes.filter(s => s.selected).map(s => s.name);

    if (selectedColors.length === 0 && selectedSizes.length === 0) {
      return wx.showToast({ title: '请选择要批量设置的 SKU', icon: 'none' });
    }

    // 匹配符合条件的 SKU 并更新
    let newList = skuList.map(item => {
      const colorMatch = selectedColors.length === 0 || selectedColors.includes(item.color);
      const sizeMatch = selectedSizes.length === 0 || selectedSizes.includes(item.size);

      if (colorMatch && sizeMatch) {
        const nextStock = batchStock || item.stock;
        return {
          ...item,
          costPrice: batchCost || item.costPrice,
          price: batchPrice !== '' ? batchPrice : item.price,
          stock: nextStock,
          availableMain: batchStock ? this.getExpectedAvailableStock(item, nextStock) : item.availableMain,
          image: batchImage || item.image
        };
      }
      return item;
    });

    this.setData({ skuList: newList, showBatchModal: false });
    wx.showToast({ title: '批量设置成功', icon: 'success' });
    return true;
  },

  onSkuInput(e) {
    const { index, field } = e.currentTarget.dataset;
    const key = `skuList[${index}].${field}`;
    const value = e.detail.value;
    const updates = { [key]: value };
    if (field === 'stock') {
      updates[`skuList[${index}].availableMain`] = this.getExpectedAvailableStock(this.data.skuList[index], value);
    }
    this.setData(updates);
    this._markDirty();
  },

  // 上传 SKU 图片
  uploadSkuImage(e) {
    this._markDirty();
    const index = e.currentTarget.dataset.index;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['camera', 'album'],
      sizeType: ['compressed'],
      success: (res) => {
        const tempFilePath = res.tempFiles[0].tempFilePath;
        // 直接保存临时文件路径，等提交时再统一上传
        const key = `skuList[${index}].image`;
        this.setData({ [key]: tempFilePath });
      },
      fail: (err) => {
        console.error('选择图片失败:', err);
      }
    });
  },

  removeSkuImage(e) {
    this._markDirty();
    const index = e.currentTarget.dataset.index;
    const key = `skuList[${index}].image`;
    this.setData({ [key]: '' });
  },

  // 批量设置弹窗图片选择
  chooseBatchImage() {
    this._markDirty();
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['camera', 'album'],
      sizeType: ['compressed'],
      success: (res) => {
        const tempFilePath = res.tempFiles[0].tempFilePath;
        // 直接保存临时文件路径，等提交时再统一上传
        this.setData({ batchImage: tempFilePath });
      },
      fail: (err) => {
        console.error('选择图片失败:', err);
      }
    });
  },

  // ================= 关联商品 =================
  async openRelatedModal() {
    if (this.data.showRelatedModal) return;
    this.setData({ showRelatedModal: true, searchKeyword: '', relatedStall: '', relatedTag: '',
      relatedSelection: this.data.manualRelated.slice() });
    const optionsVersion = this._relatedOptionsVersion = (this._relatedOptionsVersion || 0) + 1;
    const productTask = this.loadRelatedProducts(true);
    try {
      const [stalls, tags] = await Promise.all([
        api.get(auth.isStallManager() ? '/stall-managers/stalls/mine' : '/stalls/all'),
        api.get('/tags/all')
      ]);
      if (optionsVersion !== this._relatedOptionsVersion) return;
      this.setData({ relatedStalls: Array.isArray(stalls) ? stalls : [], relatedTags: Array.isArray(tags) ? tags : [] });
    } catch (err) {
      if (optionsVersion === this._relatedOptionsVersion) {
        wx.showToast({ title: getErrorMessage(err, '加载档口和标签失败，请重新打开选择窗口'), icon: 'none' });
      }
    }
    await productTask;
  },

  closeRelatedModal() {
    clearTimeout(this._relatedSearchTimer);
    this._relatedSearchTimer = null;
    this._relatedQueryVersion = (this._relatedQueryVersion || 0) + 1;
    this._relatedOptionsVersion = (this._relatedOptionsVersion || 0) + 1;
    this.setData({ showRelatedModal: false, relatedLoading: false });
  },

  onSearchInput(e) {
    this.setData({ searchKeyword: e.detail.value || '', filteredProducts: [], relatedLoading: false });
    clearTimeout(this._relatedSearchTimer);
    this._relatedQueryVersion = (this._relatedQueryVersion || 0) + 1;
    this._relatedSearchTimer = setTimeout(() => this.searchRelatedProducts(), 350);
  },

  searchRelatedProducts() {
    clearTimeout(this._relatedSearchTimer);
    this._relatedSearchTimer = null;
    return this.loadRelatedProducts(true);
  },

  selectRelatedStall(e) {
    this.setData({ relatedStall: e.currentTarget.dataset.stall === 'all' ? '' : String(e.currentTarget.dataset.stall) });
    return this.searchRelatedProducts();
  },

  selectRelatedTag(e) {
    this.setData({ relatedTag: e.currentTarget.dataset.tag === 'all' ? '' : String(e.currentTarget.dataset.tag) });
    return this.searchRelatedProducts();
  },

  loadMoreRelatedProducts() {
    if (this._relatedSearchTimer) return;
    return this.loadRelatedProducts(false);
  },

  async loadRelatedProducts(reset) {
    if (!this.data.showRelatedModal || (!reset && (this.data.relatedLoading || !this.data.relatedHasMore))) return;
    const version = this._relatedQueryVersion = (this._relatedQueryVersion || 0) + 1;
    const page = reset ? 1 : this.data.relatedPage;
    const params = { page, size: 20, status: 'all', manage: true, sort: 'newest' };
    if (this.data.searchKeyword.trim()) params.keyword = this.data.searchKeyword.trim();
    if (this.data.relatedStall) params.stallId = this.data.relatedStall;
    if (this.data.relatedTag) params.tagId = this.data.relatedTag;
    this.setData({ relatedLoading: true, relatedError: '', ...(reset ? { filteredProducts: [], relatedHasMore: true } : {}) });
    try {
      const res = await api.get('/products/query', params);
      if (version !== this._relatedQueryVersion) return;
      const raw = res.content || [];
      const selectedIds = new Set(this.data.relatedSelection.map(item => String(typeof item === 'object' ? item.id : item)));
      const list = raw.filter(item => item && item.name && String(item.id) !== String(this.data.editId || ''))
        .map(item => ({ ...item, selected: selectedIds.has(String(item.id)) }));
      this.setData({ filteredProducts: reset ? list : this.data.filteredProducts.concat(list), relatedPage: page + 1,
        relatedHasMore: res.hasNext !== undefined ? res.hasNext : raw.length === 20 });
    } catch (err) {
      if (version === this._relatedQueryVersion) this.setData({ relatedError: getErrorMessage(err, '商品加载失败') });
    } finally {
      if (version === this._relatedQueryVersion) this.setData({ relatedLoading: false });
    }
  },

  toggleRelated(e) {
    const item = this.data.filteredProducts.find(product => String(product.id) === String(e.currentTarget.dataset.id));
    if (!item) return;
    const selected = this.data.relatedSelection.slice();
    const index = selected.findIndex(product => String(typeof product === 'object' ? product.id : product) === String(item.id));
    if (index >= 0) selected.splice(index, 1);
    else selected.push(item);
    this.setData({ relatedSelection: selected, filteredProducts: this.data.filteredProducts.map(product =>
      String(product.id) === String(item.id) ? { ...product, selected: index < 0 } : product) });
  },

  confirmRelated() {
    this._markDirty();
    this.setData({ manualRelated: this.data.relatedSelection.slice() });
    this.closeRelatedModal();
  },

  removeRelated(e) {
    this._markDirty();
    let id = e.currentTarget.dataset.id;
    let newList = this.data.manualRelated.filter(item => item.id !== id);
    this.setData({ manualRelated: newList });
  },

  // ================= 提交商品 =================
  togglePublishStatus: function(e) {
    this.setData({ publishOnSale: !!e.detail.value });
  },

  toggleSampleProduct(e) {
    if (this._pricingSubmitting || this.data.draftSaving) return;
    const enabled = !!e.detail.value;
    this.setData({ sampleProduct: enabled, ...(enabled ? { autoShipment: true } : {}) });
  },

  toggleAutoShipment(e) {
    if (!this._pricingSubmitting && !this.data.draftSaving) this.setData({ autoShipment: !!e.detail.value });
  },

  async saveNoticeDefault(e) {
    if (this.data.noticeDefaultSaving || this._pricingSubmitting || this.data.draftSaving) return;
    const kind = e.currentTarget.dataset.kind;
    const content = kind === 'sample' ? this.data.sampleNotice : this.data.purchaseNotice;
    if (!String(content || '').trim()) {
      wx.showToast({ title: '默认提示信息不能为空', icon: 'none' }); return;
    }
    this.setData({ noticeDefaultSaving: true });
    try {
      const result = await api.put('/notice-defaults/' + kind, { content });
      this._defaultPurchaseNotice = result.purchaseNotice;
      this._defaultSampleNotice = result.sampleNotice;
      wx.showToast({ title: '已设为全后台默认', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: getErrorMessage(error, '设置默认提示失败，请重试'), icon: 'none' });
    } finally { this.setData({ noticeDefaultSaving: false }); }
  },

  openProductSchedule() { this.setData({ showProductSchedule: true }); },
  closeProductSchedule() { this.setData({ showProductSchedule: false }); },
  confirmProductSchedule(e) {
    const schedule = e.detail;
    this.setData({ productSchedule: schedule, productScheduleDirty: true,
      productScheduleSummary: scheduleSummary(schedule), showProductSchedule: false });
    wx.showToast({ title: '请保存商品使设置生效', icon: 'none' });
  },

  toggleSyncReadyStock(e) {
    if (!this._pricingSubmitting && !this.data.draftSaving && !this.data.managerInactive) {
      this.setData({ syncReadyStock: !!e.detail.value });
    }
  },

  submitProduct: async function() {
    if (this.data.sampleProduct && !String(this.data.sampleNotice || '').trim()) {
      wx.showToast({ title: '请填写样衣/瑕疵品提示信息', icon: 'none' }); return;
    }
    const { mediaList, title, selectedStalls, selectedTags, skuList, lookbookImgs, detailImgs, manualRelated,
            videoUrl, videoThumbPath, useVideoCover, shippingInfo, description, fabricCare, sizeChartTip, warmTips, purchaseNotice, sampleProduct, sampleNotice, autoShipment,
            publishOnSale, editId } = this.data;

    const schedule = this.data.productSchedule;
    if (this.data.productScheduleDirty && schedule && !schedule.cancelled
      && (!Number.isFinite(dateTimestamp(schedule.executeAt)) || dateTimestamp(schedule.executeAt) <= Date.now())) {
      return wx.showToast({ title: '定时时间已过，请重新设置', icon: 'none' });
    }

    var isBundle = this.data.isBundleMode && this.data.bundleGroups.length > 0;
    if (isBundle) this.saveActiveGroupState();
    if (this.data.syncReadyStock) {
      const rows = isBundle ? this.data.bundleGroups.reduce((all, group) => all.concat(group.skuList || []), []) : skuList;
      const invalid = rows.filter(sku => !sku._toBeRemoved).some(sku => {
        const value = String(sku.stock == null ? '' : sku.stock).trim();
        return !/^\d+$/.test(value) || Number(value) > 999999999;
      });
      if (invalid) return wx.showToast({ title: '开启同步现货后，每个SKU须填写具体库存（可填0）', icon: 'none' });
    }
    var hasSkus = isBundle
      ? this.data.bundleGroups.some(function(g) { return g.skuList && g.skuList.length > 0; })
      : skuList.length > 0;

    // 提交时等待正在生成的封面；失败保留勾选，允许原视频直接重试。
    if (useVideoCover && !videoThumbPath) {
      try { await this.ensureVideoCover(); } catch (error) { return; }
      if (!this.data.useVideoCover || this.data.videoUrl !== videoUrl) return;
      return this.submitProduct();
    }

    // 校验：如果勾选了"使用视频封面"，可以不上传图片（视频缩略图作为封面）
    // 否则必须至少上传一张图片
    const hasMediaOrVideoCover = mediaList.length > 0 || (useVideoCover && videoUrl && videoThumbPath);
    if (!hasMediaOrVideoCover || !title || !hasSkus) {
      return wx.showToast({ title: '封面/名称/尺码颜色不能为空', icon: 'none' });
    }
    if (this.data.isStallScoped && !selectedStalls.length) {
      return wx.showToast({ title: '请选择已分配给您的档口', icon: 'none' });
    }
    if ((this.data.isStallManager || this.data.isStallScoped) && selectedStalls.some(s =>
      !(this.data.assignedStalls || []).some(a => String(a.id) === String(s.id)))) {
      return wx.showToast({ title: '请选择已分配给您的档口', icon: 'none' });
    }

    // 计算价格范围
    let prices = (isBundle ? this.data.bundleGroups.reduce((all, group) => all.concat(group.skuList || []), []) : skuList).filter(item => !item._toBeRemoved).map(item => Number(item.price)).filter(p => !isNaN(p) && p > 0);
    if (prices.length === 0) {
      return wx.showToast({ title: '请填写正确的 SKU 价格', icon: 'none' });
    }
    let minPrice = Math.min(...prices);
    let maxPrice = Math.max(...prices);
    let displayPrice = (minPrice === maxPrice) ? String(minPrice) : `${minPrice} - ${maxPrice}`;

    wx.showLoading({ title: '上传中...', mask: true });

    try {
      // 1. 上传所有图片
      const uploadedMediaUrls = await this.uploadMediaList(mediaList);
      const uploadedLookbookUrls = await this.uploadImageList(lookbookImgs);
      const uploadedDetailUrls = await this.uploadImageList(detailImgs);

      // 2. 上传所有 SKU 图片
      wx.showLoading({ title: '上传 SKU 图片...', mask: true });
      const skuImageMap = await this.uploadSkuImages(skuList.filter(sku => !sku._toBeRemoved));

      // 2.5. 上传视频（如果有）
      let uploadedVideoUrl = null;
      if (videoUrl && this.isTemporaryPath(videoUrl)) {
        wx.showLoading({ title: '上传视频...', mask: true });
        uploadedVideoUrl = await this.uploadFile(videoUrl, 'video/mp4');
      } else {
        uploadedVideoUrl = videoUrl || null;
      }

      // 2.6. 上传视频封面缩略图（如果勾选了"使用视频封面"）
      let uploadedVideoThumbUrl = null;
      if (useVideoCover && videoThumbPath) {
        wx.showLoading({ title: '上传视频封面...', mask: true });
        uploadedVideoThumbUrl = this.isTemporaryPath(videoThumbPath)
          ? await this.uploadFile(videoThumbPath, 'image/jpeg') : videoThumbPath;
        if (!uploadedVideoThumbUrl) {
          throw new Error('视频封面上传失败，请重试');
        }
      }

      // 3. 构造封面图和轮播图（视频封面逻辑）
      let coverUrl, bannerImages;
      if (useVideoCover && uploadedVideoThumbUrl) {
        // 勾选了"使用视频封面" → 视频缩略图作封面，所有图片作 banner
        coverUrl = uploadedVideoThumbUrl;
        bannerImages = uploadedMediaUrls;  // 可能为空数组（用户只上传了视频）
      } else if (uploadedMediaUrls.length > 0) {
        // 未勾选 + 有图片 → 首图作封面，其余作 banner
        coverUrl = uploadedMediaUrls[0];
        bannerImages = uploadedMediaUrls.slice(1);
      } else {
        // 没有图片也没有勾选视频封面 → 不应该走到这里（前面已校验）
        throw new Error('封面图片缺失');
      }

      // 3. 构造后端要求的 SKU 格式
      // 过滤掉 _toBeRemoved 标记的 SKU，这些是用户已删除的规格，不应该提交给后端
      const skus = skuList.filter(sku => !sku._toBeRemoved).map((sku, index) => {
        const stockStr = String(sku.stock == null ? '' : sku.stock).trim();
        const isUnlimited = stockStr === '';
        const stockNum = isUnlimited ? 0 : (Number(stockStr) || 0);
        if (!isUnlimited && stockNum > 999999999) {
          wx.showToast({ title: '库存不能超过999999999', icon: 'none' });
          throw new Error('库存超出范围');
        }
        const skuData = {
          spec: sku.color || '默认',
          size: sku.size || '均码',
          barcode: '',
          retailPrice: Number(sku.price),
          costPrice: this.skuCost(sku.costPrice || this.data.costPrice),
          stockMain: stockNum,
          isUnlimitedStock: isUnlimited,
          imageUrl: skuImageMap[index] || null,
          sizeId: sku.sizeId || null
        };
        // 编辑模式下，如果有 skuId，需要传递给后端
        if (editId && sku.skuId) {
          skuData.id = sku.skuId;
        }
        return skuData;
      });

      // 4. 构造商品请求数据
      const productData = {
        name: title,
        syncReadyStock: !!this.data.syncReadyStock,
        articleNo: this.data.articleNo.trim(),
        promotions: promotionBinding(this.data.promotions),
        schedule: this.data.productScheduleDirty ? this.data.productSchedule : undefined,
        costPrice: this.productCost(this.data.costPrice),
        pricingRuleId: this.data.pricingRuleId ? String(this.data.pricingRuleId) : null,
        coverUrl: coverUrl,
        bannerImages: bannerImages,
        stallIds: selectedStalls.map(s => s.id),
        relateTagIds: selectedTags.map(t => t.id),
        status: publishOnSale ? 'on' : 'off',
        retailPrice: minPrice,
        displayPrice: displayPrice,
        lookbookImages: uploadedLookbookUrls,
        detailImages: uploadedDetailUrls,
        // relatedProductIds 可能是 ID 列表或对象列表，需要正确处理
        relatedProductIds: manualRelated.map(item => typeof item === 'object' ? item.id : item),
        videoUrl: uploadedVideoUrl,
        useVideoCover: !!useVideoCover,
        shippingInfo: shippingInfo || null,
        description: description || null,
        fabricCare: fabricCare || null,
        sizeChartTip: sizeChartTip || null,
        warmTips: warmTips || null,
        purchaseNotice: getPurchaseNotice(purchaseNotice),
        sampleProduct: sampleProduct === true,
        autoShipment: autoShipment === true,
        sampleNotice: sampleNotice,
        sizeCategoryId: this.data.currentSizeCategoryId || null,
        skus: skus,
        bundleGroups: null
      };

      // 套装模式：构建 bundleGroups 数据
      if (this.data.isBundleMode && this.data.bundleGroups.length > 0) {
        this.saveActiveGroupState();
        const uploadedGroups = [];
        for (const group of this.data.bundleGroups) {
          const rows = (group.skuList || []).filter(sku => !sku._toBeRemoved);
          const images = await this.uploadSkuImages(rows);
          uploadedGroups.push({ ...group, skuList: rows.map((sku, index) => ({ ...sku, image: images[index] || null })) });
        }
        var defaultCost = this.data.costPrice;
        const skuCost = value => this.skuCost(value);
        var bundleGroupsData = uploadedGroups.map(function(bg, gi) {
          var bgSkus = (bg.skuList || []).filter(function(s) { return !s._toBeRemoved; }).map(function(sku) {
            var s = String(sku.stock == null ? '' : sku.stock).trim();
            if (s && (!/^\d+$/.test(s) || Number(s) > 999999999)) throw new Error('库存必须为0到999999999的整数');
            return {
              spec: sku.color || '默认',
              size: sku.size || '均码',
              barcode: '',
              retailPrice: Number(sku.price) || 0,
              costPrice: skuCost(sku.costPrice || defaultCost),
              id: editId ? sku.skuId : undefined,
              bundleGroupId: editId ? bg.id : undefined,
              imageUrl: sku.image || null,
              stockMain: s === '' ? 0 : (Number(s) || 0),
              isUnlimitedStock: s === '',
              sizeId: sku.sizeId || null
            };
          });
          return { name: bg.name || ('子项' + (gi + 1)), sortOrder: gi, skus: bgSkus };
        });
        productData.bundleGroups = bundleGroupsData;
        productData.skus = editId ? bundleGroupsData.reduce(function(all, group) { return all.concat(group.skus); }, []) : [];
        if (editId) productData.bundleGroups = undefined;
      }

      if (editId) {
        // 编辑模式：调用更新接口
        wx.showLoading({ title: '保存修改...', mask: true });
        const updateRes = await this.submitDraftProduct(productData);
        const eventChannel = this.getOpenerEventChannel && this.getOpenerEventChannel();
        if (eventChannel && eventChannel.emit) {
          eventChannel.emit('productUpdated', { ...(updateRes.product || updateRes), schedule: updateRes.schedule || null,
            promotions: updateRes.promotions });
        }
        wx.hideLoading();
      } else {
        // 创建模式：调用创建接口
        wx.showLoading({ title: '创建商品...', mask: true });
        await this.submitDraftProduct(productData);
        wx.hideLoading();
      }

      // 发布成功时再记一次，确保从草稿恢复的档口也能用于下次发布。
      if (!editId) this._saveLastStallSelection();
      // 成功后清除草稿并标记已提交（跳过退出拦截）
      this._submitted = true;
      // 解除退出拦截
      if (this._alertEnabled) {
        wx.disableAlertBeforeUnload();
        this._alertEnabled = false;
      }
      // 草稿已由后端在商品保存事务中消费。

      wx.showToast({ title: editId ? '修改成功!' : '发布成功!', icon: 'success' });
      setTimeout(() => {
        wx.navigateBack();
      }, 1500);

    } catch (err) {
      wx.hideLoading();
      wx.showModal({
        title: editId ? '保存失败' : '创建失败',
        content: getErrorMessage(err, '保存失败，请稍后重试'),
        showCancel: false
      });
    }
  },

  uploadMediaList: async function(list) {
    const urls = [];
    for (const item of list) {
      // 微信临时文件路径（如 http://tmp/... 或 http://127.0.0.1:59208/__tmp__/...）需要上传
      // 只有真正的 http(s) 远程 URL 才直接使用
      if (this.isRemoteUrl(item.url)) {
        urls.push(item.url);
      } else {
        const url = await this.uploadFile(item.url, 'image/jpeg');
        urls.push(url);
      }
    }
    return urls;
  },

  // 判断是否是远程 URL（http:// 或 https:// 开头，且不是微信临时文件路径）
  isRemoteUrl: function(url) {
    if (!url) return false;
    // 使用 isTemporaryPath 判断，如果不是临时路径则视为远程 URL
    return !this.isTemporaryPath(url);
  },

  uploadImageList: async function(list) {
    const urls = [];
    for (const url of list) {
      // 微信临时文件路径需要上传到 MinIO
      if (this.isRemoteUrl(url)) {
        urls.push(url);
      } else {
        const uploadedUrl = await this.uploadFile(url, 'image/jpeg');
        urls.push(uploadedUrl);
      }
    }
    return urls;
  },

  // 上传所有 SKU 图片，返回按索引对应的 URL 数组（没有图片的 SKU 对应 null）
  uploadSkuImages: async function(skuList) {
    const uploadedUrls = [];
    for (const sku of skuList) {
      if (sku.image && this.isTemporaryPath(sku.image)) {
        // 需要上传的临时图片
        const url = await this.uploadFile(sku.image, 'image/jpeg');
        uploadedUrls.push(url);
      } else {
        // 已经是正式 URL 或没有图片
        uploadedUrls.push(sku.image || null);
      }
    }
    return uploadedUrls;
  },

  // 判断是否是临时文件路径
  isTemporaryPath: function(path) {
    if (!path) return false;
    // 微信临时文件路径特征
    if (path.startsWith('wx://')) return true;
    if (path.includes('__tmp__')) return true;
    if (path.includes('/_tmp/')) return true;
    // http://tmp/ 格式的临时文件
    if (path.startsWith('http://tmp/')) return true;
    if (path.startsWith('https://tmp/')) return true;
    // 本地文件路径（不以 http 或 https 开头）
    if (!path.startsWith('http://') && !path.startsWith('https://')) return true;
    // 检查是否是 127.0.0.1 或 localhost 的临时文件服务
    if (path.includes('127.0.0.1') && path.includes('__tmp__')) return true;
    if (path.includes('localhost') && path.includes('__tmp__')) return true;
    return false;
  },

  // 选择填充用的统一图片
  chooseQuickImage: function() {
    this._markDirty();
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      success: (res) => {
        // 建议此处调用你现有的上传接口，获取后端 URL 赋值给 quickImage
        // 这里简化处理，直接展示本地图
        this.setData({ quickImage: res.tempFilePaths[0] });
      }
    });
  },

  removeQuickImage: function() {
    this._markDirty();
    this.setData({ quickImage: '' });
  },

  // 一键填充核心逻辑
  // ====== 核心重构：一键填充 + 状态自动重置 ======
  applyQuickFillAll: function() {
    this._markDirty();
    const { skuList, quickCost, quickStock, quickImage } = this.data;
    const quickPrice = this.canManuallyPrice() ? this.data.quickPrice : '';

    if (!skuList || skuList.length === 0) {
      wx.showToast({ title: '请先添加规格', icon: 'none' });
      return;
    }

    // 检查是否有任何输入，避免空填充
    if (quickCost === '' && quickPrice === '' && quickStock === '' && quickImage === '') {
      wx.showToast({ title: '请填写填充内容', icon: 'none' });
      return;
    }

    // 执行填充逻辑
    const newList = skuList.map(sku => {
      const nextStock = quickStock !== '' ? quickStock : sku.stock;
      return {
        ...sku,
        costPrice: quickCost !== '' ? quickCost : sku.costPrice,
        price: quickPrice !== '' ? quickPrice : sku.price,
        stock: nextStock,
        availableMain: quickStock !== '' ? this.getExpectedAvailableStock(sku, nextStock) : sku.availableMain,
        image: quickImage !== '' ? quickImage : sku.image
      };
    });

    // 🚀 关键修改：在 setData 中同步清空控制台输入源
    this.setData({
      skuList: newList,
      quickCost: '',
      quickPrice: '',    // 填充后自动清空价格
      quickStock: '',    // 填充后自动清空库存
      quickImage: ''     // 填充后自动清空图片
    }, () => {
      wx.showToast({ title: '已同步至明细', icon: 'success' });
    });
    return true;
  },

  // ================= 档口/标签管理弹窗 =================

  // 打开档口管理弹窗
  openStallManageModal: function() {
    this.setData({ 
      showStallManageModal: true,
      manageStallSearchKeyword: '',
      filteredStalls: this.data.allStalls
    });
    this.loadAllStalls();
  },

  // 关闭档口管理弹窗
  closeStallManageModal: function() {
    this.setData({ 
      showStallManageModal: false,
      manageStallSearchKeyword: '',
      newStallName: ''
    });
  },

  // 打开标签管理弹窗
  openTagManageModal: function() {
    this.setData({ 
      showTagManageModal: true,
      manageTagSearchKeyword: '',
      filteredTags: this.data.allTags
    });
    this.loadAllTags();
  },

  // 关闭标签管理弹窗
  closeTagManageModal: function() {
    this.setData({ 
      showTagManageModal: false,
      manageTagSearchKeyword: '',
      newTagName: ''
    });
  },

  // 加载所有档口（含已删除）
  loadAllStalls: async function() {
    try {
      const res = await api.get('/stalls/all?includeDeleted=true');
      const stalls = res || [];
      this.setData({ 
        allStalls: stalls,
        filteredStalls: this.data.manageStallSearchKeyword 
          ? this.filterStallsByKeyword(stalls, this.data.manageStallSearchKeyword)
          : stalls
      });
    } catch (err) {
      console.error('加载档口列表失败:', err);
      wx.showToast({ title: getErrorMessage(err, '加载失败'), icon: 'none' });
    }
  },

  // 加载所有标签（含已删除）
  loadAllTags: async function() {
    try {
      const res = await api.get('/tags/all?includeDeleted=true');
      const tags = res || [];
      this.setData({ 
        allTags: tags,
        filteredTags: this.data.manageTagSearchKeyword 
          ? this.filterTagsByKeyword(tags, this.data.manageTagSearchKeyword)
          : tags
      });
    } catch (err) {
      console.error('加载标签列表失败:', err);
      wx.showToast({ title: getErrorMessage(err, '加载失败'), icon: 'none' });
    }
  },

  // 按关键词过滤档口
  filterStallsByKeyword: function(stalls, keyword) {
    if (!keyword) return stalls;
    const lowerKeyword = keyword.toLowerCase();
    return stalls.filter(stall => 
      stall.name.toLowerCase().includes(lowerKeyword)
    );
  },

  // 按关键词过滤标签
  filterTagsByKeyword: function(tags, keyword) {
    if (!keyword) return tags;
    const lowerKeyword = keyword.toLowerCase();
    return tags.filter(tag => 
      tag.name.toLowerCase().includes(lowerKeyword)
    );
  },

  // 从弹窗新增档口
  createStallFromModal: async function() {
    const name = this.data.manageStallSearchKeyword.trim();
    if (!name) {
      wx.showToast({ title: '请输入档口名称', icon: 'none' });
      return;
    }

    wx.showLoading({ title: '创建中...' });
    try {
      const res = await api.post('/stalls', { name });
      wx.hideLoading();
      wx.showToast({ title: '添加成功', icon: 'success' });

      // 刷新列表
      await this.loadAllStalls();
      this.setData({ manageStallSearchKeyword: '' });

      // 同时刷新历史档口列表
      this.loadRecentStallsAndTags();
    } catch (err) {
      wx.hideLoading();
      console.error('创建档口失败:', err);
      wx.showToast({ title: getErrorMessage(err, '创建失败'), icon: 'none' });
    }
  },

  // 从弹窗新增标签
  createTagFromModal: async function() {
    const name = this.data.manageTagSearchKeyword.trim();
    if (!name) {
      wx.showToast({ title: '请输入标签名称', icon: 'none' });
      return;
    }

    wx.showLoading({ title: '创建中...' });
    try {
      const res = await api.post('/tags', { name });
      wx.hideLoading();
      wx.showToast({ title: '添加成功', icon: 'success' });

      // 刷新列表
      await this.loadAllTags();
      this.setData({ manageTagSearchKeyword: '' });

      // 同时刷新历史标签列表
      this.loadRecentStallsAndTags();
    } catch (err) {
      wx.hideLoading();
      console.error('创建标签失败:', err);
      wx.showToast({ title: getErrorMessage(err, '创建失败'), icon: 'none' });
    }
  },

  // 删除档口
  deleteStall: function(e) {
    const id = e.currentTarget.dataset.id;
    const item = this.data.allStalls.find(s => s.id === id);

    wx.showModal({
      title: '确认删除',
      content: `确定要删除档口"${item.name}"吗？删除后可在已删除列表中恢复。`,
      success: async (res) => {
        if (res.confirm) {
          try {
            await api.delete(`/stalls/${id}`);
            wx.showToast({ title: '删除成功', icon: 'success' });
            this.loadAllStalls();
            // 同时刷新历史档口列表
            this.loadRecentStallsAndTags();
          } catch (err) {
            console.error('删除档口失败:', err);
            wx.showToast({ title: getErrorMessage(err, '删除失败'), icon: 'none' });
          }
        }
      }
    });
  },

  // 恢复档口
  restoreStall: function(e) {
    const id = e.currentTarget.dataset.id;

    wx.showLoading({ title: '恢复中...' });
    try {
      api.post(`/stalls/${id}/restore`).then(() => {
        wx.hideLoading();
        wx.showToast({ title: '恢复成功', icon: 'success' });
        this.loadAllStalls();
        // 同时刷新历史档口列表
        this.loadRecentStallsAndTags();
      });
    } catch (err) {
      wx.hideLoading();
      console.error('恢复档口失败:', err);
      wx.showToast({ title: getErrorMessage(err, '恢复失败'), icon: 'none' });
    }
  },

  // 删除标签
  deleteTag: function(e) {
    const id = e.currentTarget.dataset.id;
    const item = this.data.allTags.find(t => t.id === id);

    wx.showModal({
      title: '确认删除',
      content: `确定要删除标签"${item.name}"吗？删除后可在已删除列表中恢复。`,
      success: async (res) => {
        if (res.confirm) {
          try {
            await api.delete(`/tags/${id}`);
            wx.showToast({ title: '删除成功', icon: 'success' });
            this.loadAllTags();
            // 同时刷新历史标签列表
            this.loadRecentStallsAndTags();
          } catch (err) {
            console.error('删除标签失败:', err);
            wx.showToast({ title: getErrorMessage(err, '删除失败'), icon: 'none' });
          }
        }
      }
    });
  },

  // 恢复标签
  restoreTag: function(e) {
    const id = e.currentTarget.dataset.id;

    wx.showLoading({ title: '恢复中...' });
    try {
      api.post(`/tags/${id}/restore`).then(() => {
        wx.hideLoading();
        wx.showToast({ title: '恢复成功', icon: 'success' });
        this.loadAllTags();
        // 同时刷新历史标签列表
        this.loadRecentStallsAndTags();
      });
    } catch (err) {
      wx.hideLoading();
      console.error('恢复标签失败:', err);
      wx.showToast({ title: getErrorMessage(err, '恢复失败'), icon: 'none' });
    }
  },

  // ================= 管理弹窗滚动处理（防止滚动穿透）=================
  onManageScrollToUpper: function() {
    // 滚动到顶部，阻止默认行为
  },

  onManageScrollToLower: function() {
    // 滚动到底部，阻止默认行为
  },

  // ================= 管理弹窗 - 档口搜索功能 =================
  onManageStallSearchInput: function(e) {
    const keyword = e.detail.value.trim();
    this.setData({ manageStallSearchKeyword: keyword });
    this.filterStalls(keyword);
  },

  filterStalls: function(keyword) {
    let filtered = this.data.allStalls;
    if (keyword) {
      const lowerKeyword = keyword.toLowerCase();
      filtered = this.data.allStalls.filter(stall => 
        stall.name.toLowerCase().includes(lowerKeyword)
      );
    }
    this.setData({ filteredStalls: filtered });
  },

  // ================= 管理弹窗 - 标签搜索功能 =================
  onManageTagSearchInput: function(e) {
    const keyword = e.detail.value.trim();
    this.setData({ manageTagSearchKeyword: keyword });
    this.filterTags(keyword);
  },

  filterTags: function(keyword) {
    let filtered = this.data.allTags;
    if (keyword) {
      const lowerKeyword = keyword.toLowerCase();
      filtered = this.data.allTags.filter(tag => 
        tag.name.toLowerCase().includes(lowerKeyword)
      );
    }
    this.setData({ filteredTags: filtered });
  },

  // ================= 套装子项管理 =================

  toggleBundleMode() {
    var isBundle = !this.data.isBundleMode;
    if (isBundle) {
      // 切换到套装模式：保存当前状态为空组，创建第一个子项
      this.setData({
        isBundleMode: true,
        bundleGroups: [],
        activeGroupIndex: 0
      });
      this.addBundleGroup();
    } else {
      // 切回普通模式：保存当前组状态，恢复
      if (this.data.activeGroupIndex >= 0) {
        this.saveActiveGroupState();
      }
      this.setData({
        isBundleMode: false,
        bundleGroups: [],
        activeGroupIndex: -1,
        colors: [], skuList: []
      });
    }
  },

  saveActiveGroupState() {
    var idx = this.data.activeGroupIndex;
    if (idx < 0 || idx >= this.data.bundleGroups.length) return;
    var groups = this.data.bundleGroups;
    groups[idx] = Object.assign({}, groups[idx], {
      colors: this.data.colors.slice(),
      sizeOptions: this.data.sizeOptions.map(function(s) { return { id: s.id, name: s.name, selected: s.selected }; }),
      skuList: this.data.skuList.slice(),
      sizeCategoryId: this.data.currentSizeCategoryId,
      sizeCategoryName: this.data.currentSizeCategoryName
    });
    this.setData({ bundleGroups: groups });
  },

  loadGroupState(idx) {
    var group = this.data.bundleGroups[idx];
    if (!group) return;
    this.setData({
      activeGroupIndex: idx,
      currentSizeCategoryId: group.sizeCategoryId || null,
      currentSizeCategoryName: group.sizeCategoryName || '',
      colors: group.colors || [],
      sizeOptions: group.sizeOptions || [],
      skuList: group.skuList || [],
      colorInput: ''
    });
  },

  selectBundleGroup(e) {
    this.saveActiveGroupState();
    this.loadGroupState(e.currentTarget.dataset.index);
  },

  addBundleGroup() {
    this._markDirty();
    var groups = this.data.bundleGroups.slice();
    // 新建子项继承当前主商品的尺码类型和尺码列表
    var data = this.data;
    groups.push({
      name: '',
      colors: ['图片色'],
      sizeOptions: data.sizeOptions.map(function(s) { return { id: s.id, name: s.name, selected: s.selected }; }),
      sizeCategoryId: data.currentSizeCategoryId,
      sizeCategoryName: data.currentSizeCategoryName,
      skuList: []
    });
    var newIdx = groups.length - 1;
    this.setData({ bundleGroups: groups });
    this.loadGroupState(newIdx);
    // 初始化新子项的默认 SKU（图片色 × 均码）
    this.generateSkuMatrix();
    // 自动滚动到子项名称输入框并聚焦
    if (this.data.editorSkyline) {
      this.setData({ bundleGroupNameFocus: false }, () => {
        this._editorKeyboard?.revealField('form', 'editor-bundle-name', () => {
          this.setData({ bundleGroupNameFocus: true });
        });
      });
    } else {
      wx.pageScrollTo({ selector: '#bundleGroupNameInput', duration: 200 });
      clearTimeout(this._bundleGroupFocusTimer);
      this._bundleGroupFocusTimer = setTimeout(() => this.setData({ bundleGroupNameFocus: true }), 250);
    }
    wx.showToast({ title: '已添加子项 ' + (newIdx + 1), icon: 'none' });
  },

  onBundleGroupNameBlur: function() {
    this.setData({ bundleGroupNameFocus: false });
  },

  removeBundleGroup(e) {
    this._markDirty();
    var idx = e.currentTarget.dataset.index;
    var groups = this.data.bundleGroups.slice();
    groups.splice(idx, 1);
    var newIdx = groups.length > 0 ? Math.min(idx, groups.length - 1) : -1;
    this.setData({ bundleGroups: groups, activeGroupIndex: newIdx });
    if (newIdx >= 0) {
      this.loadGroupState(newIdx);
    } else {
      this.setData({ colors: ['图片色'], skuList: [], sizeOptions: [] });
    }
  },

  onBundleGroupNameInput(e) {
    this._markDirty();
    var idx = this.data.activeGroupIndex;
    if (idx < 0) return;
    var groups = this.data.bundleGroups;
    groups[idx] = Object.assign({}, groups[idx], { name: e.detail.value });
    this.setData({ bundleGroups: groups });
  },

  // Override: in bundle mode, colors/sizes/SKUs belong to active group. After any change, auto-save.
  _afterBundleSkuChange() {
    if (this.data.isBundleMode && this.data.activeGroupIndex >= 0) {
      this.saveActiveGroupState();
    }
  },

  // ================= 草稿功能（后端数据库存储） =================
  // 向下兼容：恢复时对草稿中缺失的字段使用默认空值，多余的字段自动忽略

  collectDraftData() {
    var data = this.data;
    return {
      title: data.title,
      articleNo: data.articleNo,
      promotions: data.promotions,
      costPrice: data.costPrice,
      pricingRuleId: data.pricingRuleId,
      pricingRuleName: data.pricingRuleName,
      pricingRuleVersion: data.pricingRuleVersion,
      pricingRuleSegments: data.pricingRuleSegments,
      videoUrl: data.videoUrl || '',
      videoThumbPath: data.videoThumbPath || '',
      useVideoCover: data.useVideoCover || false,
      shippingInfo: data.shippingInfo,
      publishOnSale: data.publishOnSale,
      syncReadyStock: !!data.syncReadyStock,
      productSchedule: data.productSchedule,
      productScheduleDirty: data.productScheduleDirty,
      description: data.description,
      fabricCare: data.fabricCare,
      sizeChartTip: data.sizeChartTip,
      warmTips: data.warmTips,
      purchaseNotice: data.purchaseNotice,
      sampleProduct: data.sampleProduct,
      autoShipment: data.autoShipment,
      sampleNotice: data.sampleNotice,
      mediaList: data.mediaList,
      lookbookImgs: data.lookbookImgs,
      detailImgs: data.detailImgs,
      selectedStalls: data.selectedStalls,
      selectedTags: data.selectedTags,
      currentSizeCategoryId: data.currentSizeCategoryId,
      currentSizeCategoryName: data.currentSizeCategoryName,
      sizeOptions: data.sizeOptions,
      colors: data.colors,
      skuList: data.skuList.map(function(sku) {
        return {
          skuId: sku.skuId, sizeId: sku.sizeId, color: sku.color, size: sku.size,
          price: sku.price, costPrice: sku.costPrice, bundleGroupId: sku.bundleGroupId, stock: sku.stock,
          soldMain: Number(sku.soldMain || 0),
          lockedMain: Number(sku.lockedMain || 0),
          availableMain: Number(sku.availableMain || 0),
          image: sku.image || '', _toBeRemoved: sku._toBeRemoved
        };
      }),
      manualRelated: data.manualRelated,
      displayPrice: data.displayPrice,
      // 套装模式
      isBundleMode: data.isBundleMode,
      activeGroupIndex: data.activeGroupIndex,
      bundleGroups: (data.bundleGroups || []).map(function(bg) {
        return {
          id: bg.id,
            name: bg.name,
          colors: bg.colors,
          sizeOptions: bg.sizeOptions,
          sizeCategoryId: bg.sizeCategoryId,
          sizeCategoryName: bg.sizeCategoryName,
          skuList: (bg.skuList || []).map(function(sku) {
            return {
              skuId: sku.skuId, sizeId: sku.sizeId, color: sku.color, size: sku.size,
              price: sku.price, costPrice: sku.costPrice, bundleGroupId: sku.bundleGroupId, stock: sku.stock,
              soldMain: Number(sku.soldMain || 0),
              lockedMain: Number(sku.lockedMain || 0),
              availableMain: Number(sku.availableMain || 0),
              image: sku.image || '', _toBeRemoved: sku._toBeRemoved
            };
          })
        };
      })
    };
  },

  // 保存草稿到后端：先上传所有临时图片到 CDN，再将 JSON 存入数据库
  saveDraft: function() {
    return this.saveProductDraft();
  },
  // 草稿恢复、保存和发布清理由 productDraftExit 统一管理。

  // 恢复草稿：向下兼容 — 缺失字段用默认值，多余字段自动忽略
  restoreDraft: function(draftData) {
    var data = this.data;
    // 安全取值辅助：draftData 中取不到时用默认值
    var safeGet = function(obj, key, defaultVal) {
      return (obj && obj[key] !== undefined) ? obj[key] : defaultVal;
    };

    // 图片已是 CDN URL，无需 validatePersistedUrls
    var mediaList = safeGet(draftData, 'mediaList', []);
    // mediaList 中的对象格式向下兼容：确保 {id, url, x, y} 结构
    mediaList = (mediaList || []).map(function(m) {
      if (typeof m === 'string') return { id: 'legacy_' + Date.now(), url: m, x: 0, y: 0 };
      return { id: m.id || ('legacy_' + Date.now()), url: m.url || '', x: m.x || 0, y: m.y || 0 };
    });

    var lookbookImgs = safeGet(draftData, 'lookbookImgs', []);
    var detailImgs = safeGet(draftData, 'detailImgs', []);
    var source = draftData.yishouSource;
    if (source && Array.isArray(lookbookImgs) && Array.isArray(detailImgs)) {
      var supplementalImages = new Set([
        ...(source.sizeChartImages || []),
        ...(source.compositionImages || [])
      ]);
      detailImgs = detailImgs.filter(url => !supplementalImages.has(url) || !lookbookImgs.includes(url));
    }

    var restored = {
      title: safeGet(draftData, 'title', ''),
      titleLines: titleMeasureLines(draftData.title),
      articleNo: safeGet(draftData, 'articleNo', ''),
      promotions: safeGet(draftData, 'promotions', this.data.promotions),
      videoUrl: safeGet(draftData, 'videoUrl', ''),
      videoThumbPath: draft.isRemoteUrl(draftData.videoThumbPath) ? draftData.videoThumbPath : '',
      useVideoCover: safeGet(draftData, 'useVideoCover', false),
      shippingInfo: safeGet(draftData, 'shippingInfo', '付款后按排单顺序发货'),
      publishOnSale: safeGet(draftData, 'publishOnSale', false),
      syncReadyStock: safeGet(draftData, 'syncReadyStock', false) === true,
      productSchedule: safeGet(draftData, 'productSchedule', null),
      productScheduleDirty: safeGet(draftData, 'productScheduleDirty', false),
      productScheduleSummary: scheduleSummary(safeGet(draftData, 'productSchedule', null)),
      description: safeGet(draftData, 'description', ''),
      fabricCare: safeGet(draftData, 'fabricCare', ''),
      sizeChartTip: safeGet(draftData, 'sizeChartTip', ''),
      warmTips: safeGet(draftData, 'warmTips', ''),
      purchaseNotice: safeGet(draftData, 'purchaseNotice', this._defaultPurchaseNotice || DEFAULT_PURCHASE_NOTICE),
      sampleProduct: safeGet(draftData, 'sampleProduct', false) === true,
      autoShipment: safeGet(draftData, 'autoShipment', false) === true,
      sampleNotice: safeGet(draftData, 'sampleNotice', this._defaultSampleNotice || DEFAULT_SAMPLE_NOTICE),
      mediaList: mediaList,
      lookbookImgs: lookbookImgs,
      detailImgs: detailImgs,
      selectedStalls: safeGet(draftData, 'selectedStalls', []).slice(0, 1),
      selectedTags: safeGet(draftData, 'selectedTags', []),
      currentSizeCategoryId: safeGet(draftData, 'currentSizeCategoryId', data.currentSizeCategoryId),
      currentSizeCategoryName: safeGet(draftData, 'currentSizeCategoryName', data.currentSizeCategoryName),
      sizeOptions: safeGet(draftData, 'sizeOptions', data.sizeOptions),
      colors: safeGet(draftData, 'colors', []),
      skuList: safeGet(draftData, 'skuList', []),
      manualRelated: safeGet(draftData, 'manualRelated', []),
      displayPrice: safeGet(draftData, 'displayPrice', ''),
      isBundleMode: safeGet(draftData, 'isBundleMode', false),
      activeGroupIndex: safeGet(draftData, 'activeGroupIndex', -1),
      bundleGroups: safeGet(draftData, 'bundleGroups', [])
    };

    // 恢复套装子项到主字段
    if (restored.isBundleMode && restored.bundleGroups.length > 0) {
      if (restored.activeGroupIndex >= 0 && restored.activeGroupIndex < restored.bundleGroups.length) {
        var ag = restored.bundleGroups[restored.activeGroupIndex];
        restored.colors = ag.colors || [];
        restored.skuList = ag.skuList || [];
        restored.sizeOptions = ag.sizeOptions || [];
        restored.currentSizeCategoryId = ag.sizeCategoryId || null;
        restored.currentSizeCategoryName = ag.sizeCategoryName || '';
      }
    }

    this.setData(restored);
    this.refreshGrid(restored.mediaList);
    // 恢复后记录快照，关闭退出拦截
    this._lastSavedSnapshot = JSON.stringify(this.collectDraftData());
    if (this._alertEnabled) {
      wx.disableAlertBeforeUnload();
      this._alertEnabled = false;
    }
    wx.showToast({ title: '草稿已恢复', icon: 'success', duration: 1500 });
  },

  hasFormContent() {
    var d = this.data;
    return !!(d.title || d.articleNo || (d.mediaList && d.mediaList.length > 0) ||
      (d.skuList && d.skuList.length > 0) ||
      (d.selectedStalls && d.selectedStalls.length > 0) ||
      (d.selectedTags && d.selectedTags.length > 0) ||
      (d.colors && d.colors.length > 0) ||
      d.description || d.fabricCare || d.sizeChartTip || d.warmTips || d.sampleProduct || d.autoShipment ||
      (d.purchaseNotice && d.purchaseNotice !== DEFAULT_PURCHASE_NOTICE) ||
      (d.manualRelated && d.manualRelated.length > 0) ||
      (d.lookbookImgs && d.lookbookImgs.length > 0) ||
      (d.isBundleMode && d.bundleGroups && d.bundleGroups.length > 0) ||
      (d.detailImgs && d.detailImgs.length > 0));
  },

  // ========== 图片全屏预览 ==========

  // 通用安全预览：过滤空 URL，避免黑屏无法退出
  previewImageSafe: function(url, urlList) {
    var validUrls = (urlList || [url]).filter(function(u) { return u && u !== ''; });
    if (validUrls.length === 0) {
      return wx.showToast({ title: '图片已丢失，请重新上传', icon: 'none' });
    }
    // 确保 current 在有效列表中
    var current = (url && url !== '') ? url : validUrls[0];
    wx.previewImage({ current: current, urls: validUrls });
  },

  // A: 商品主图预览（支持左右滑动切换）
  previewMediaImage(e) {
    var index = e.currentTarget.dataset.index;
    var urls = this.data.mediaList.map(function(m) { return m.url; }).filter(function(u) { return u && u !== ''; });
    if (urls.length === 0) return this.previewImageSafe('', []);
    this.previewImageSafe(urls[index], urls);
  },

  // B: SKU 明细图预览
  previewSkuImage(e) {
    var index = e.currentTarget.dataset.index;
    var skuList = this.data.skuList;
    var urls = skuList.filter(function(s) { return s.image && s.image !== ''; }).map(function(s) { return s.image; });
    this.previewImageSafe(skuList[index].image, urls);
  },

  // C: 一键填充预览图（单张）
  previewQuickImage() {
    this.previewImageSafe(this.data.quickImage, [this.data.quickImage]);
  },

  // D: 批量设置预览图（单张）
  previewBatchImage() {
    this.previewImageSafe(this.data.batchImage, [this.data.batchImage]);
  },

  // E+F: Lookbook / Detail 图片预览
  previewExtraImage(e) {
    var type = e.currentTarget.dataset.type;
    var index = e.detail.index == null ? e.currentTarget.dataset.index : e.detail.index;
    var urls = (type === 'lookbook' ? this.data.lookbookImgs : this.data.detailImgs).filter(function(u) { return u && u !== ''; });
    if (urls.length === 0) return this.previewImageSafe('', []);
    this.previewImageSafe(urls[index], urls);
  },

  // G: 搭配商品图片预览
  previewRelatedImage(e) {
    var index = e.currentTarget.dataset.index;
    var urls = this.data.manualRelated.map(function(r) { return r.coverUrl; }).filter(function(u) { return u && u !== ''; });
    if (urls.length === 0) return this.previewImageSafe('', []);
    this.previewImageSafe(urls[index], urls);
  },
};
integrateProductPricing(pageDefinition, { allowAdminManualPricing: true, rememberEditorChoices: true });
Page(pageDefinition);
