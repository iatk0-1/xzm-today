const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness(file, { save, record, defaults = {}, manager = false, product, promotions, useVideoCover, extractVideoCover } = {}) {
  let definition;
  const events = [];
  const wx = {
    showToast: value => events.push(['toast', value.title]),
    showLoading() {}, hideLoading() {},
    showModal: options => events.push(['modal', options]),
    getStorageSync() {}, setStorageSync() {},
    enableAlertBeforeUnload: options => events.push(['guard', options.message]),
    disableAlertBeforeUnload: () => events.push(['unguard']),
    navigateBack: options => events.push(['back', options]),
    reLaunch: options => events.push(['home', options]),
    pageScrollTo() {}, vibrateShort() {}
  };
  const api = {
    get: async url => {
      if (url === '/notice-defaults') return defaults;
      if (url === '/pricing-rules') return [];
      if (url.endsWith('/preference/mine')) return {};
      if (url === '/sizes/categories') return [{ id: '7', name: '默认尺码', sizes: [{ id: '8', name: '均码' }] }];
      if (url === '/stall-managers/mine') return { active: true };
      if (url.startsWith('/products/')) return { useVideoCover, promotions, product: product || { name: '原商品', stallIds: [] },
        skus: [{ id: '20', spec: '白', size: '均码', retailPrice: '20', costPrice: '10', stockMain: 5 }] };
      return [];
    },
    post: async url => url.endsWith('/preview') ? { price: '20' } : {},
    put: async (url, body) => { events.push(['put', url, body]);
      defaults[url.endsWith('/sample') ? 'sampleNotice' : 'purchaseNotice'] = body.content;
      return defaults;
    }
  };
  const draft = {
    createKey: require('../../utils/draft').createKey,
    formatTime: require('../../utils/draft').formatTime,
    editorOptions: require('../../utils/draft').editorOptions,
    context: async options => ({ token: 'test-context', sessionId: options.sessionId }),
    summary: async () => ({ total: record ? 1 : 0 }),
    list: async options => ({ content: record && String(record.relatedId) === String(options.relatedId)
      && record.draftType === options.draftType ? [{ ...record, id: 'draft-1', version: 1 }] : [] }),
    isRemoteUrl: require('../../utils/draft').isRemoteUrl,
    loadDraft: async () => record ? { id: 'draft-1', version: 1, contextToken: 'test-context', ...record } : null,
    removeDraft: async () => events.push(['delete']),
    saveDraft: async (data, upload, opts) => { events.push(['save', structuredClone(data), opts]); if (save) await save(data, upload, opts);
      return { id: opts.id || 'draft-1', version: Number(opts.version || 0) + 1, draftData: data, savedAt: '2026-10-17T12:00:00+08:00' }; }
  };
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Page: page => { definition = page; },
      console: { log() {}, warn() {}, error() {} }, getCurrentPages: () => [{}, {}],
      setTimeout: () => 0, clearTimeout() {},
      require(name) {
        if (name.endsWith('/videoCover')) return { extractVideoCover };
        if (name.endsWith('/productPromotions')) return require('../../utils/productPromotions');
        if (name.endsWith('/error')) return require('../../utils/error');
        if (name.endsWith('/productImage')) return require('../../utils/productImage');
        if (name.endsWith('/api') || name === './api') return api;
        if (name.endsWith('/draft') || name === './draft') return draft;
        if (name.endsWith('/auth') || name === './auth') return {
          ensureAuthenticated: async () => {}, isAdmin: () => !manager, isStallManager: () => manager,
          getUserInfo: () => ({ userId: '42' })
        };
        if (name.endsWith('/productPricing') || name.endsWith('/productDraftExit') || name.endsWith('/managerFinance') || name.endsWith('/productSchedule') || name.endsWith('/purchaseNotice')) {
          return load(path.resolve(path.dirname(filename), name + '.js'));
        }
        if (name.endsWith('/stock')) return { UNLIMITED_THRESHOLD: 999999999 };
        return {};
      }
    }, { filename });
    cache.set(filename, module.exports);
    return module.exports;
  }
  load(path.resolve(__dirname, file));
  const page = { ...definition, data: structuredClone(definition.data),
    setData(patch, callback) { Object.assign(this.data, patch); if (callback) callback(); } };
  page.uploadFile = async () => 'https://example.com/image.jpg';
  return { page, events };
}

for (const [label, file, options] of [
  ['普通商品新增', '../../pages/admin/admin.js', {}],
  ['普通商品编辑', '../../pages/admin/admin.js', { editId: '10' }],
  ['直播商品新增', '../../pages/liveRoomPublish/publish.js', { sessionId: '9' }],
  ['直播商品编辑', '../../pages/liveRoomPublish/publish.js', { sessionId: '9', productId: '10' }]
]) {
  test(label + '默认内容和加载资料不算改动，未编辑直接返回且卸载不保存', async () => {
    const { page, events } = harness(file);
    await page.onLoad(options);
    assert.equal(page.hasUnsavedDraftChanges(), false);
    page.requestEditorExit();
    page.onUnload();
    assert.equal(events.filter(event => event[0] === 'back').length, 1);
    assert.equal(events.filter(event => event[0] === 'save').length, 0);
  });

  test(label + '改动返回三选项，取消保留输入、不保存退出不覆盖草稿', async () => {
    const { page, events } = harness(file);
    await page.onLoad(options);
    page.onInput({ currentTarget: { dataset: { field: 'title' } }, detail: { value: '修改内容' } });
    page.requestEditorExit();
    assert.equal(page.data.showExitConfirm, true);
    page.cancelEditorExit();
    assert.equal(page.data.showExitConfirm, false);
    assert.equal(page.data.title, '修改内容');
    assert.equal(events.filter(event => event[0] === 'back').length, 0);
    page.requestEditorExit();
    page.discardDraftAndExit();
    page.onUnload();
    assert.equal(events.filter(event => event[0] === 'back').length, 1);
    assert.equal(events.filter(event => event[0] === 'save' || event[0] === 'delete').length, 0);
  });

  test(label + '主动保存只保存，保存后没再修改返回不询问', async () => {
    const { page, events } = harness(file);
    await page.onLoad(options);
    page.setData({ title: '半成品' });
    assert.equal(await page.saveDraft(), true);
    assert.equal(page.hasUnsavedDraftChanges(), false);
    assert.equal(events.filter(event => event[0] === 'back').length, 0);
    page.requestEditorExit();
    assert.equal(page.data.showExitConfirm, false);
    assert.equal(events.filter(event => event[0] === 'back').length, 1);
  });

  test(label + '保存并退出只在保存成功后返回，重复点击只保存一次', async () => {
    let complete;
    const { page, events } = harness(file, { save: () => new Promise(resolve => { complete = resolve; }) });
    await page.onLoad(options);
    page.setData({ title: '待保存' });
    page.requestEditorExit();
    const saving = page.saveDraftAndExit();
    await page.saveDraftAndExit();
    page.discardDraftAndExit();
    page.cancelEditorExit();
    assert.equal(page.data.showExitConfirm, true);
    assert.equal(events.filter(event => event[0] === 'save').length, 1);
    assert.equal(events.filter(event => event[0] === 'back').length, 0);
    complete();
    await saving;
    page.onUnload();
    assert.equal(events.filter(event => event[0] === 'save').length, 1);
    assert.equal(events.filter(event => event[0] === 'back').length, 1);
  });

  test(label + '保存失败留在当前页且保留内容，可以重试', async () => {
    let fail = true;
    const { page, events } = harness(file, { save: async () => { if (fail) throw new Error('图片上传失败'); } });
    await page.onLoad(options);
    page.setData({ title: '不能丢' });
    page.requestEditorExit();
    await page.saveDraftAndExit();
    assert.equal(page.data.draftSaving, false);
    assert.equal(page.data.showExitConfirm, true);
    assert.equal(page.data.title, '不能丢');
    assert.equal(page.hasUnsavedDraftChanges(), true);
    assert.equal(events.filter(event => event[0] === 'back').length, 0);
    fail = false;
    await page.saveDraftAndExit();
    assert.equal(events.filter(event => event[0] === 'back').length, 1);
  });

  test(label + '原样还原修改关闭退出提醒，系统卸载也绝不保存', async () => {
    const { page, events } = harness(file);
    await page.onLoad(options);
    const title = page.data.title;
    page.setData({ title: '新内容' });
    assert.equal(page._alertEnabled, true);
    page.setData({ title });
    assert.equal(page.hasUnsavedDraftChanges(), false);
    assert.equal(page._alertEnabled, false);
    page.setData({ title: '没保存的内容' });
    page.onUnload();
    assert.equal(events.filter(event => event[0] === 'save').length, 0);
  });
}

test('保存上传期间继续修改不会被当成已保存，保存并退出保留页面', async () => {
  let complete;
  const { page, events } = harness('../../pages/admin/admin.js', { save: () => new Promise(resolve => { complete = resolve; }) });
  await page.onLoad({});
  page.setData({ title: '保存版本A' });
  page.requestEditorExit();
  const saving = page.saveDraftAndExit();
  page.setData({ title: '后改版本B' });
  complete();
  await saving;
  assert.equal(events.find(event => event[0] === 'save')[1].title, '保存版本A');
  assert.equal(page.hasUnsavedDraftChanges(), true);
  assert.equal(events.filter(event => event[0] === 'back').length, 0);
});

for (const file of ['../../pages/admin/admin.js', '../../pages/liveRoomPublish/publish.js']) {
  test(file + '切换查看套装子项不算修改，另一子项成本改动仍会提示', async () => {
    const { page } = harness(file);
    await page.onLoad({ sessionId: '9' });
    const groups = ['上衣', '裤子'].map(name => ({ name, colors: ['白'], sizeCategoryId: '7',
      sizeOptions: [{ id: '8', name: '均码', selected: true }],
      skuList: [{ color: '白', size: '均码', costPrice: '10', price: '20', stock: '5' }] }));
    page.setData({ isBundleMode: true, bundleGroups: groups, activeGroupIndex: 0 });
    page.loadGroupState(0);
    page.captureDraftBaseline();
    page.selectBundleGroup({ currentTarget: { dataset: { index: 1 } } });
    assert.equal(page.hasUnsavedDraftChanges(), false);
    page.setData({ skuList: [{ ...page.data.skuList[0], costPrice: '15' }] });
    page.selectBundleGroup({ currentTarget: { dataset: { index: 0 } } });
    assert.equal(page.hasUnsavedDraftChanges(), true);
    page.requestEditorExit();
    assert.equal(page.data.showExitConfirm, true);
  });

  test(file + '发布成功后退出不询问、不重存草稿，退出失败恢复提醒', async () => {
    const { page, events } = harness(file);
    await page.onLoad({ sessionId: '9' });
    page.setData({ title: '有改动' });
    page._submitted = true;
    page.requestEditorExit();
    assert.equal(page.data.showExitConfirm, false);
    assert.equal(events.some(event => event[0] === 'save'), false);
    const other = harness(file);
    await other.page.onLoad({ sessionId: '9' });
    other.page.setData({ title: '有改动' });
    other.page.discardDraftAndExit();
    other.events.find(event => event[0] === 'back')[1].fail(new Error('路由失败'));
    assert.equal(other.page._draftExiting, false);
    assert.equal(other.page._alertEnabled, true);
  });
}

test('管理员恢复草稿保留手填价格，不自动改成规则价', async () => {
  const { page } = harness('../../pages/admin/admin.js');
  await page.onLoad({});
  await page.restoreDraft({ title: '手填价格', costPrice: '10', pricingRuleId: '30',
    pricingRuleSegments: [{ lower: 0, upper: null, formula: 'x+5' }],
    skuList: [{ price: '88.88', costPrice: '10' }] });
  assert.equal(page.data.skuList[0].price, '88.88');
  assert.equal(page.hasUnsavedDraftChanges(), false);
});

test('草稿恢复只匹配当前商品，忽略保留草稿，恢复后未改动不询问', async () => {
  const record = { draftType: 'edit', relatedId: '10', draftData: { title: '已存草稿', skuList: [], selectedStalls: [] } };
  const { page, events } = harness('../../pages/admin/admin.js', { record });
  await page.onLoad({ editId: '10' });
  const modal = events.find(event => event[0] === 'modal')[1];
  modal.success({ confirm: false });
  assert.equal(events.some(event => event[0] === 'delete'), false);
  modal.success({ confirm: true });
  await page._draftRestorePromise;
  assert.equal(page.data.title, '已存草稿');
  assert.equal(page.hasUnsavedDraftChanges(), false);
  const other = harness('../../pages/admin/admin.js', { record });
  await other.page.onLoad({ editId: '11' });
  assert.equal(other.events.some(event => event[0] === 'modal'), false);
});

test('草稿媒体上传失败拒绝整次保存，不提交缺失图片的草稿，视频按视频类型上传', async () => {
  const events = [];
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../utils/draft.js'), 'utf8'), {
    module, exports: module.exports, console,
    require: () => ({ post: async (url, body) => events.push([url, body]) })
  });
  await assert.rejects(module.exports.saveDraft({ mediaList: [{ url: 'wx://tmp/image' }] },
    async () => { throw new Error('上传失败'); }, {}), /上传失败/);
  assert.equal(events.length, 0);
  const types = [];
  await module.exports.saveDraft({ videoUrl: 'wx://tmp/video', mediaList: [{ url: 'https://tmp/image' }] },
    async (file, type) => { types.push(type); return 'https://example.com/' + types.length; }, {});
  assert.deepEqual(types, ['video/mp4', 'image/jpeg']);
  assert.equal(events.length, 1);
});


test('购买须知改动参与草稿保存与退出保护，旧草稿恢复默认文案', async () => {
  const { DEFAULT_PURCHASE_NOTICE } = require('../../utils/purchaseNotice');
  const { page, events } = harness('../../pages/admin/admin.js');
  page.setData({ colors: [] });
  assert.equal(page.hasFormContent(), false);
  await page.onLoad({});
  assert.equal(page.data.purchaseNotice, DEFAULT_PURCHASE_NOTICE);
  page.onInput({ currentTarget: { dataset: { field: 'purchaseNotice' } }, detail: { value: '自定义购买须知' } });
  assert.equal(page.hasUnsavedDraftChanges(), true);
  assert.equal(page.hasFormContent(), true);
  await page.saveDraft();
  assert.equal(events.find(event => event[0] === 'save')[1].purchaseNotice, '自定义购买须知');
  await page.restoreDraft({ purchaseNotice: '恢复的购买须知' });
  assert.equal(page.data.purchaseNotice, '恢复的购买须知');
  await page.restoreDraft({ title: '旧草稿' });
  assert.equal(page.data.purchaseNotice, DEFAULT_PURCHASE_NOTICE);
});

for (const selected of [true, false]) {
  test(`视频封面选择${selected}在编辑和草稿恢复时保留，封面不重复混入图片池`, async () => {
    const product = { name: '视频商品', videoUrl: 'https://example.com/video.mp4',
      coverUrl: 'https://example.com/cover.jpg', bannerImages: ['https://example.com/banner.jpg'] };
    const { page } = harness('../../pages/admin/admin.js', { product, useVideoCover: selected });
    await page.onLoad({ editId: '10' });
    assert.equal(page.data.useVideoCover, selected);
    assert.equal(page.data.videoThumbPath, selected ? product.coverUrl : '');
    assert.deepEqual(Array.from(page.data.mediaList, row => row.url),
      selected ? product.bannerImages : [product.coverUrl, ...product.bannerImages]);
    assert.equal(page.hasUnsavedDraftChanges(), false);
    const saved = page.collectDraftData();
    page.restoreDraft(saved);
    assert.equal(page.data.useVideoCover, selected);
    assert.equal(page.data.videoThumbPath, selected ? product.coverUrl : '');
  });
}

for (const type of ['lookbook', 'detail']) {
  test(`${type}图片排序和删除进入草稿，另一组图片不受影响`, async () => {
    const { page } = harness('../../pages/admin/admin.js');
    await page.onLoad({});
    page.setData({ lookbookImgs: ['l1', 'l2'], detailImgs: ['d1', 'd2'] });
    const images = type === 'lookbook' ? ['l2', 'l1'] : ['d2', 'd1'];
    const other = type === 'lookbook' ? 'detailImgs' : 'lookbookImgs';
    const unchanged = page.data[other].slice();
    page.onExtraImagesChange({ currentTarget: { dataset: { type } }, detail: { images } });
    assert.deepEqual(page.collectDraftData()[`${type}Imgs`], images);
    assert.deepEqual(page.data[other], unchanged);
    assert.equal(page.hasUnsavedDraftChanges(), true);
    page.onExtraImagesChange({ currentTarget: { dataset: { type } }, detail: { images: images.slice(1) } });
    assert.deepEqual(page.collectDraftData()[`${type}Imgs`], images.slice(1));
  });
}

test('一手旧草稿恢复时移除横滑图中重复的尺码和成分图并保留 SKU 图片', () => {
  const { page } = harness('../../pages/admin/admin.js');
  const sizeChart = 'https://example.com/size.jpg';
  const composition = 'https://example.com/composition.jpg';
  const detail = 'https://example.com/detail.jpg';
  const color = 'https://example.com/color.jpg';
  page.restoreDraft({
    lookbookImgs: [sizeChart, composition],
    detailImgs: [detail, sizeChart, composition],
    skuList: [{ color: '蓝色', size: 'M', image: color }, { color: '白色', size: 'M', image: '' }],
    yishouSource: { sizeChartImages: [sizeChart], compositionImages: [composition] }
  });
  assert.deepEqual(page.collectDraftData().lookbookImgs, [sizeChart, composition]);
  assert.deepEqual(page.collectDraftData().detailImgs, [detail]);
  assert.deepEqual(Array.from(page.collectDraftData().skuList, sku => sku.image), [color, '']);
});

test('视频封面固定首位，普通图片删除和排序不取消勾选，删除视频同时清空封面并释放首位', async () => {
  const { page } = harness('../../pages/admin/admin.js');
  await page.onLoad({});
  page.setData({ useVideoCover: true, videoUrl: 'https://example.com/video.mp4',
    videoThumbPath: 'https://example.com/cover.jpg' });
  page.refreshGrid([{ id: 'a', url: 'a' }, { id: 'b', url: 'b' }]);
  assert.equal(page.data.mediaList[0].x, 105);
  page.onDragStart({ currentTarget: { dataset: { index: 1 } } });
  page.onDragMove({ detail: { x: 0, y: 0 } });
  page.onDragEnd();
  assert.equal(page.data.mediaList[0].url, 'b');
  assert.equal(page.data.mediaList[0].x, 105);
  assert.equal(page.data.useVideoCover, true);
  page.removeMedia({ currentTarget: { dataset: { index: 0 } } });
  assert.equal(page.data.useVideoCover, true);
  page.toggleVideoCover();
  assert.equal(page.data.useVideoCover, false);
  assert.equal(page.data.mediaList[0].x, 0);
  page.toggleVideoCover();
  assert.equal(page.data.mediaList[0].x, 105);
  page.removeVideo();
  assert.equal(page.data.videoUrl, '');
  assert.equal(page.data.videoThumbPath, '');
  assert.equal(page.data.useVideoCover, false);
  assert.equal(page.data.videoCoverLoading, false);
  assert.equal(page.data.mediaList[0].x, 0);
});

test('Skyline 主图拖动保留视频首位，松手和取消都解锁表单滚动', () => {
  const { page } = harness('../../pages/admin/admin.js');
  page.setData({ editorSkyline: true, editorImageDragging: false, useVideoCover: true });
  page.refreshGrid([{ id: 'a', url: 'a' }, { id: 'b', url: 'b' }, { id: 'c', url: 'c' }]);
  page.captureDraftBaseline();
  const photo = index => ({ currentTarget: { dataset: { index } } });
  const touch = (clientX, clientY) => ({ identifier: 5, clientX, clientY });

  page.onSkylineImageTouchStart({ ...photo(2), changedTouches: [touch(40, 240)] });
  page.onDragStart(photo(2));
  assert.equal(page.data.editorImageDragging, true);
  page.onSkylineImageTouchMove({ touches: [touch(145, 135)] });
  assert.equal(page.data.tempMoveX, 105);
  assert.equal(page.data.tempMoveY, 0);
  page.onDragEnd({ changedTouches: [touch(145, 135)] });
  assert.equal(page.data.editorImageDragging, false);
  assert.equal(page.data.useVideoCover, true);
  assert.deepEqual(Array.from(page.data.mediaList, item => item.url), ['c', 'a', 'b']);
  assert.equal(page.data.mediaList[0].x, 105);
  assert.equal(page.data.draftDirty, true);

  page.onDragStart({ ...photo(1), detail: { x: 210, y: 135 } });
  page.onSkylineImageTouchMove({ touches: [touch(105, 240)] });
  page.onDragCancel();
  assert.equal(page.data.editorImageDragging, false);
  assert.equal(page.data.dragIndex, -1);
  assert.deepEqual(Array.from(page.data.mediaList, item => item.url), ['c', 'a', 'b']);
});

test('勾选已有视频自动取帧不上传，取消时隐藏封面，完成后重新勾选复用结果', async () => {
  let complete;
  let extracted = 0;
  let uploads = 0;
  const source = 'https://example.com/video.mp4';
  const { page } = harness('../../pages/admin/admin.js', {
    extractVideoCover: url => {
      assert.equal(url, source);
      extracted += 1;
      return new Promise(resolve => { complete = resolve; });
    }
  });
  await page.onLoad({});
  page.uploadFile = async () => { uploads += 1; };
  page.setData({ videoUrl: source });
  page.toggleVideoCover();
  assert.equal(page.data.useVideoCover, true);
  assert.equal(page.data.videoCoverLoading, true);
  const pending = page.ensureVideoCover();
  assert.equal(extracted, 1);
  page.toggleVideoCover();
  complete('wx://frame.jpg');
  await pending;
  assert.equal(page.data.useVideoCover, false);
  assert.equal(page.data.videoCoverLoading, false);
  page.toggleVideoCover();
  assert.equal(page.data.useVideoCover, true);
  assert.equal(page.data.videoThumbPath, 'wx://frame.jpg');
  assert.equal(extracted, 1);
  assert.equal(uploads, 0);
});

test('取帧失败保留视频封面首位与勾选，原视频可以直接重试', async () => {
  let calls = 0;
  const { page } = harness('../../pages/admin/admin.js', {
    extractVideoCover: async () => {
      if (++calls === 1) throw new Error('视频读取失败');
      return 'wx://retry-frame.jpg';
    }
  });
  await page.onLoad({});
  page.setData({ videoUrl: 'https://example.com/video.mp4' });
  page.toggleVideoCover();
  await assert.rejects(page.ensureVideoCover(), /视频读取失败/);
  assert.equal(page.data.useVideoCover, true);
  assert.equal(page.data.videoCoverLoading, false);
  assert.equal(page.data.uploadBtnX, 105);
  await page.ensureVideoCover();
  assert.equal(page.data.videoThumbPath, 'wx://retry-frame.jpg');
  assert.equal(page.data.useVideoCover, true);
});

test('货号参与编辑回显、草稿保存、恢复与退出保护，旧草稿默认空值', async () => {
  const { page, events } = harness('../../pages/admin/admin.js', { product: { name: '花棉袄', articleNo: 'HN-001', stallIds: [] } });
  await page.onLoad({ editId: '10' });
  assert.equal(page.data.articleNo, 'HN-001');
  assert.equal(page.hasUnsavedDraftChanges(), false);
  page.onInput({ currentTarget: { dataset: { field: 'articleNo' } }, detail: { value: 'HN-002' } });
  assert.equal(page.hasUnsavedDraftChanges(), true);
  await page.saveDraft();
  assert.equal(events.find(event => event[0] === 'save')[1].articleNo, 'HN-002');
  await page.restoreDraft({ articleNo: 'HN-003' });
  assert.equal(page.data.articleNo, 'HN-003');
  await page.restoreDraft({ title: '旧草稿' });
  assert.equal(page.data.articleNo, '');
});


test('商品优惠回显、修改、草稿保存与恢复保留首单和互斥方案及凑单设置', async () => {
  const promotions = { binding: { firstSchemeId: '101', otherSchemeId: '102', combine: true },
    firstScheme: { name: '首单减5' }, otherScheme: { name: '满200减10', type: 'AMOUNT' }, firstActivatedAt: '2026-10-31T08:00:00+08:00' };
  const { page, events } = harness('../../pages/admin/admin.js', { promotions });
  await page.onLoad({ editId: '10' });
  assert.equal(page.data.promotions.firstSchemeId, '101');assert.equal(page.data.promotions.otherName, '满200减10');
  page.onPromotionsChange({ detail: { value: { ...page.data.promotions, combine: false } } });
  const draftData = page.collectDraftData();assert.equal(draftData.promotions.combine, false);
  page.setData({ promotions: null });await page.restoreDraft(draftData);
  assert.equal(page.data.promotions.firstSchemeId, '101');assert.equal(page.data.promotions.combine, false);
  page.setData({ title: '带优惠的商品', mediaList: [{ id: 'cover', url: 'https://example.com/cover.jpg' }] });
  await page.saveDraft();
  const saved = events.filter(e => e[0] === 'save').at(-1);
  assert.equal(saved[1].promotions.otherSchemeId, '102');
});


test('新增使用后台默认文案，样衣开关和提示参与草稿、恢复和退出保护，设默认单独写配置', async () => {
  const defaults = { purchaseNotice: '全后台购买须知', sampleNotice: '全后台样衣提示' };
  const { page, events } = harness('../../pages/admin/admin.js', { defaults });
  await page.onLoad({});
  assert.equal(page.data.purchaseNotice, defaults.purchaseNotice);
  assert.equal(page.data.sampleNotice, defaults.sampleNotice);
  assert.equal(page.data.sampleProduct, false);
  assert.equal(page.hasUnsavedDraftChanges(), false);
  page.toggleSampleProduct({ detail: { value: true } });
  page.onInput({ currentTarget: { dataset: { field: 'sampleNotice' } }, detail: { value: '本商品修改后的样衣提示' } });
  assert.equal(page.hasUnsavedDraftChanges(), true);
  await page.saveDraft();
  const saved = events.find(event => event[0] === 'save')[1];
  assert.equal(saved.sampleProduct, true);
  assert.equal(saved.sampleNotice, '本商品修改后的样衣提示');
  await page.saveNoticeDefault({ currentTarget: { dataset: { kind: 'sample' } } });
  assert.equal(events.find(event => event[0] === 'put')[1], '/notice-defaults/sample');
  assert.equal(defaults.sampleNotice, '本商品修改后的样衣提示');
  assert.equal(page.hasUnsavedDraftChanges(), false);
  await page.restoreDraft({ sampleProduct: true, sampleNotice: '草稿自己的提示', purchaseNotice: '草稿规则' });
  assert.equal(page.data.sampleNotice, '草稿自己的提示');
  await page.saveNoticeDefault({ currentTarget: { dataset: { kind: 'purchase' } } });
  assert.equal(defaults.purchaseNotice, '草稿规则');
  assert.equal(events.filter(event => event[0] === 'put').length, 2);
});

test('编辑商品沿用已保存的提示，不被最新全后台默认文案覆盖', async () => {
  const { page } = harness('../../pages/admin/admin.js', { defaults: { purchaseNotice: '新默认规则', sampleNotice: '新默认提示' },
    product: { name: '样衣', purchaseNotice: '商品自己的购买须知', sampleProduct: true, sampleNotice: '商品自己的样衣提示', stallIds: [] } });
  await page.onLoad({ editId: '10' });
  assert.equal(page.data.sampleProduct, true);
  assert.equal(page.data.sampleNotice, '商品自己的样衣提示');
  assert.equal(page.data.purchaseNotice, '商品自己的购买须知');
});


test('样衣开启联动自动发货，两个开关之后可以独立修改，草稿保留独立选择', async () => {
  const { page } = harness('../../pages/admin/admin.js');
  await page.onLoad({});
  assert.equal(page.data.autoShipment, false);
  page.toggleSampleProduct({ detail: { value: true } });
  assert.equal(page.data.sampleProduct, true);
  assert.equal(page.data.autoShipment, true);
  page.toggleAutoShipment({ detail: { value: false } });
  assert.equal(page.data.sampleProduct, true);
  assert.equal(page.data.autoShipment, false);
  page.toggleSampleProduct({ detail: { value: false } });
  page.toggleAutoShipment({ detail: { value: true } });
  assert.equal(page.data.sampleProduct, false);
  assert.equal(page.collectDraftData().autoShipment, true);
  await page.restoreDraft({ sampleProduct: true, autoShipment: false });
  assert.equal(page.data.autoShipment, false);
  assert.equal(page.data.sampleProduct, true);
  await page.restoreDraft({ title: '旧草稿', sampleProduct: true });
  assert.equal(page.data.autoShipment, false);
});
