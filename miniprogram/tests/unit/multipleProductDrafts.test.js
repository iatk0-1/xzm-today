const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness({ live = false, options = {}, saved = [], upload, submit, failSave, beforeList, beforeDetail } = {}) {
  const rows = new Map(saved.map(row => [String(row.id), structuredClone(row)]));
  const requests = [], modals = [], events = [];
  let definition, serial = 10 + saved.length;
  const wx = {
    showModal(value) { modals.push(value); }, showToast(value) { events.push(['toast', value.title]); },
    showLoading() {}, hideLoading() {}, enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {},
    navigateBack() { events.push(['back']); }, redirectTo(value) { events.push(['redirect', value.url]); },
    navigateTo(value) { events.push(['navigate', value.url]); }, reLaunch() {}
  };
  const api = {
    async get(url) {
      requests.push(['get', url]);
      if (url.includes('/context?')) return { token: 'server-context', sessionId: options.sessionId || null };
      if (url.includes('/summary')) return { total: rows.size };
      if (url.includes('/drafts/v2?')) {
        if (beforeList) await beforeList();
        const query = new URL('https://example.com' + url).searchParams;
        const filtered = [...rows.values()].filter(row => row.draftType === query.get('draftType')
          && (!query.has('relatedId') || String(row.relatedId) === query.get('relatedId'))
          && (!query.has('sessionId') || String(row.sessionId) === query.get('sessionId')))
          .sort((a, b) => Date.parse(b.savedAt || 0) - Date.parse(a.savedAt || 0));
        return { content: filtered.slice(0, Number(query.get('size') || 20)) };
      }
      if (beforeDetail) await beforeDetail();
      return rows.get(decodeURIComponent(url.split('/').at(-1)));
    },
    async post(url, body) {
      requests.push(['post', url, structuredClone(body)]);
      if (url === '/product-submissions/v2') return submit ? submit(body) : { product: { id: 'new-product' } };
      if (failSave) await failSave(body);
      const row = { ...structuredClone(body), id: String(++serial), version: 1, savedAt: '2026-10-17T04:00:00Z' };
      rows.set(row.id, row); return row;
    },
    async put(url, body) {
      requests.push(['put', url, structuredClone(body)]);
      if (failSave) await failSave(body);
      const id = url.split('/').at(-1), old = rows.get(id);
      const row = { ...old, ...structuredClone(body), id, version: Number(old.version) + 1, savedAt: '2026-10-17T05:00:00Z' };
      rows.set(id, row); return row;
    }
  };
  const draftModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../utils/draft.js'), 'utf8'), {
    module: draftModule, require: name => name === './date' ? require('../../utils/date') : api, console, URL, Map, Set
  });
  const draft = draftModule.exports;
  const exitModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../utils/productDraftExit.js'), 'utf8'), {
    module: exitModule, wx, console: { error() {}, warn() {} }, getCurrentPages: () => [{}, {}],
    require(name) { return name === './draft' ? draft : name === './auth'
      ? { ensureAuthenticated: async () => {} } : require('../../utils/error'); }
  });
  definition = {
    data: { title: '', mediaList: [], lookbookImgs: [], detailImgs: [], skuList: [], selectedStalls: [],
      selectedTags: [], bundleGroups: [], colors: [], sizeOptions: [], activeGroupIndex: -1, isBundleMode: false },
    async onLoad(value) { this.options = value; }, onUnload() {},
    collectDraftData() { const { title, mediaList, lookbookImgs, detailImgs, skuList } = this.data; return { title, mediaList, lookbookImgs, detailImgs, skuList }; },
    restoreDraft(value) { this.setData(value); },
    async loadProductForEdit() { this.setData({ title: '当前商品' }); },
    uploadFile: upload || (async local => 'https://example.com/' + encodeURIComponent(local))
  };
  if (live) definition.getDraftType = function() { return options.productId ? 'live_edit' : 'live_create'; };
  exitModule.exports.integrateProductDraftExit(definition);
  const page = { ...definition, data: structuredClone(definition.data), setData(patch) { Object.assign(this.data, patch); } };
  return { page, rows, requests, modals, events, draft, load: () => page.onLoad(options) };
}

test('独立新增流程各存一份，同页继续保存只更新原草稿', async () => {
  const env = harness(); await env.load();
  env.page.setData({ title: '棉袄A' }); assert.equal(await env.page.saveProductDraft(), true);
  const id = env.page._draftId;
  env.page.setData({ title: '棉袄A新版' }); await env.page.saveProductDraft();
  assert.equal(env.rows.size, 1); assert.equal(env.page._draftId, id); assert.equal(env.page._draftVersion, 2);
  const another = harness({ saved: [...env.rows.values()] }); await another.load();
  another.modals[0].success({ confirm: false });
  another.page.setData({ title: '棉袄B' }); await another.page.saveProductDraft();
  assert.equal(another.rows.size, 2);
  assert.equal(another.requests.filter(row => row[0] === 'post' && row[1] === '/drafts/v2').length, 1);
  assert.notEqual(another.page._clientDraftKey, env.page._clientDraftKey);
});

test('空白新增不创建草稿，错误请求不能显示为无草稿', async () => {
  const env = harness(); await env.load();
  assert.equal(await env.page.saveProductDraft(), false);
  assert.equal(env.requests.some(row => row[0] === 'post'), false);
  const failure = harness({ options: { draftId: 'missing' } }); await failure.load();
  assert.ok(failure.page.data.draftProblem);
});

test('指定草稿按服务端类型与来源打开，发布只携带当前编号和版本', async () => {
  let submission;
  const record = { id: '9007199254740993123', draftType: 'live_edit', relatedId: 'P1', sessionId: 'S1',
    version: 7, contextToken: 'original-context', capabilities: { edit: true }, draftData: { title: '直播草稿' } };
  const env = harness({ live: true, options: { draftId: record.id }, saved: [record], submit: body => { submission = body; return { product: { id: 'P1' } }; } });
  await env.load(); assert.equal(env.page.options.productId, 'P1'); assert.equal(env.page.options.sessionId, 'S1');
  assert.equal(env.page.data.title, '直播草稿'); assert.equal(env.page.hasUnsavedDraftChanges(), false);
  await env.page.submitDraftProduct({ name: '已修改的直播商品' });
  assert.equal(submission.sourceDraftId, record.id); assert.equal(submission.sourceDraftVersion, 7);
  assert.equal(submission.draftType, 'live_edit'); assert.equal(submission.contextToken, 'original-context');
  assert.equal(env.requests.some(row => row[0] === 'delete'), false);
});

test('不恢复编辑草稿仍保留它，使用当前商品提交只消费对应草稿', async () => {
  const record = { id: '31', draftType: 'edit', relatedId: 'P1', sessionId: null, version: 3,
    contextToken: 'old-context', draftData: { title: '旧草稿' } };
  const env = harness({ options: { editId: 'P1' }, saved: [record] }); await env.load();
  env.modals[0].success({ confirm: false });
  assert.equal(env.page._draftId, '31'); assert.equal(env.page._draftContextToken, 'server-context');
  assert.notEqual(env.page.data.title, '旧草稿'); assert.equal(env.rows.size, 1);
});

function newDraft(id, title, savedAt, extra = {}) {
  return { id, title, savedAt, draftType: 'create', relatedId: null, sessionId: null,
    version: 3, contextToken: 'saved-context-' + id, clientDraftKey: 'saved-key-' + id,
    capabilities: { edit: true }, draftData: { title }, ...extra };
}

test('普通新增提示最近保存的新增草稿，确认后绑定原稿编号与版本继续保存', async () => {
  const env = harness({ saved: [
    newDraft('21', '老新增', '2026-10-17T01:00:00Z'),
    newDraft('22', '最近新增', '2026-10-17T03:00:00Z'),
    newDraft('23', '其他编辑', '2026-10-17T04:00:00Z', { draftType: 'edit', relatedId: 'P1' }),
    newDraft('24', '直播新增', '2026-10-17T05:00:00Z', { draftType: 'live_create', sessionId: 'S1' })
  ] });
  await env.load();
  assert.equal(env.modals.length, 1);assert.match(env.modals[0].content, /最近新增/);
  assert.match(env.modals[0].content, /2026-10-17 11:00/);
  assert.equal(env.page._draftId, undefined);assert.equal(env.page.data.title, '');
  await env.modals[0].success({ confirm: true });
  assert.equal(env.page.data.title, '最近新增');assert.equal(env.page._draftId, '22');
  assert.equal(env.page._draftVersion, 3);assert.equal(env.page._draftContextToken, 'saved-context-22');
  assert.equal(env.page.hasUnsavedDraftChanges(), false);
  env.page.setData({ title: '接着修改' });await env.page.saveProductDraft();
  assert.equal(env.rows.size, 4);assert.equal(env.rows.get('22').draftData.title, '接着修改');
  assert.equal(env.requests.filter(row => row[0] === 'put').at(-1)[1], '/drafts/v2/22');
  assert.equal(env.rows.get('21').draftData.title, '老新增');
});

test('继续新建不绑定或删除最近草稿，保存和直接发布都不消费旧稿', async () => {
  const saved = [newDraft('21', '原草稿', '2026-10-17T01:00:00Z')];
  const env = harness({ saved });await env.load();await env.modals[0].success({ confirm: false });
  assert.equal(env.page._draftId, undefined);assert.equal(env.page._draftContextToken, 'server-context');
  env.page.setData({ title: '另一件商品' });await env.page.saveProductDraft();
  assert.equal(env.rows.size, 2);assert.equal(env.rows.get('21').draftData.title, '原草稿');
  assert.notEqual(env.page._clientDraftKey, 'saved-key-21');
  const publishing = harness({ saved });await publishing.load();await publishing.modals[0].success({ confirm: false });
  await publishing.page.submitDraftProduct({ name: '独立新建' });
  const body = publishing.requests.find(row => row[1] === '/product-submissions/v2')[2];
  assert.equal(body.sourceDraftId, null);assert.equal(body.sourceDraftVersion, null);
});

test('直播新增只提示当前场次最近草稿，不恢复普通新增或其他场次', async () => {
  const env = harness({ live: true, options: { sessionId: 'S1' }, saved: [
    newDraft('21', '本场较早', '2026-10-17T01:00:00Z', { draftType: 'live_create', sessionId: 'S1' }),
    newDraft('22', '本场最近', '2026-10-17T02:00:00Z', { draftType: 'live_create', sessionId: 'S1' }),
    newDraft('23', '其他场次', '2026-10-17T03:00:00Z', { draftType: 'live_create', sessionId: 'S2' }),
    newDraft('24', '普通新增', '2026-10-17T04:00:00Z')
  ] });
  await env.load();assert.equal(env.modals.length, 1);assert.match(env.modals[0].content, /本场最近/);
  await env.modals[0].success({ confirm: true });assert.equal(env.page._draftId, '22');
  await env.page.submitDraftProduct({ name: '发布本场草稿' });
  const body = env.requests.find(row => row[1] === '/product-submissions/v2')[2];
  assert.equal(body.sourceDraftId, '22');assert.equal(body.draftType, 'live_create');assert.equal(body.sessionId, 'S1');
  const other = harness({ live: true, options: { sessionId: 'S3' }, saved: [...env.rows.values()] });
  await other.load();assert.equal(other.modals.length, 0);
});

test('查询期间已经填写内容或退出页面，不再弹新增恢复提示', async () => {
  for (const exiting of [false, true]) {
    let release;
    const env = harness({ saved: [newDraft('21', '旧草稿', '2026-10-17T01:00:00Z')],
      beforeList: () => new Promise(resolve => { release = resolve; }) });
    const loading = env.load();
    while (!release) await Promise.resolve();
    if (exiting) env.page.onUnload();else env.page.setData({ title: '刚填写的内容' });
    release();await loading;
    assert.equal(env.modals.length, 0);assert.equal(env.page._draftId, undefined);
    if (!exiting) {
      assert.equal(env.page.data.title, '刚填写的内容');
      assert.equal(env.page.hasUnsavedDraftChanges(), true);
    }
  }
});

test('点击恢复时重新读取草稿最新版本，查询失败仍可继续新建', async () => {
  const env = harness({ saved: [newDraft('21', '初始版本', '2026-10-17T01:00:00Z')] });
  await env.load();
  env.rows.set('21', newDraft('21', '另一设备已更新', '2026-10-17T02:00:00Z', { version: 4 }));
  await env.modals[0].success({ confirm: true });
  assert.equal(env.page.data.title, '另一设备已更新');assert.equal(env.page._draftVersion, 4);
  const failed = harness({ beforeList: async () => { throw new Error('网络异常'); } });
  await failed.load();assert.equal(failed.page.data.draftProblem, '');
  assert.ok(failed.events.some(row => row[0] === 'toast' && /查询失败/.test(row[1])));
  failed.page.setData({ title: '照常新增' });assert.equal(await failed.page.saveProductDraft(), true);
});

test('恢复时草稿已删除或当前页已卸载，不绑定旧稿也不锁住新增表单', async () => {
  const removed = harness({ saved: [newDraft('21', '被删除', '2026-10-17T01:00:00Z')] });
  await removed.load();removed.rows.delete('21');await removed.modals[0].success({ confirm: true });
  assert.equal(removed.page._draftId, undefined);assert.equal(removed.page._draftRestoring, false);
  assert.equal(removed.page.data.title, '');assert.equal(removed.page.data.draftProblem, '');
  let release;
  const left = harness({ saved: [newDraft('21', '旧草稿', '2026-10-17T01:00:00Z')],
    beforeDetail: () => new Promise(resolve => { release = resolve; }) });
  await left.load();const restoring = left.modals[0].success({ confirm: true });
  while (!release) await Promise.resolve();
  left.page.onUnload();release();await restoring;
  assert.equal(left.page._draftId, undefined);assert.equal(left.page.data.title, '');
});

test('没有匹配新增草稿不提示，草稿箱指定打开也不再提示最近草稿', async () => {
  const saved = [newDraft('21', '编辑草稿', '2026-10-17T01:00:00Z', { draftType: 'edit', relatedId: 'P1' })];
  const fresh = harness({ saved });await fresh.load();assert.equal(fresh.modals.length, 0);
  const explicit = harness({ options: { draftId: '22' }, saved: [newDraft('22', '指定新增', '2026-10-17T01:00:00Z')] });
  await explicit.load();assert.equal(explicit.modals.length, 0);assert.equal(explicit.page.data.title, '指定新增');
  assert.equal(explicit.requests.some(row => row[1].startsWith('/drafts/v2?')), false);
});

test('媒体字符串数组、SKU和重复路径统一上传，保存后地址回填且不会重复上传', async () => {
  const uploads = [];
  const env = harness({ upload: async (local, type) => { uploads.push([local, type]); return 'https://example.com/' + uploads.length; } });
  await env.load(); env.page.setData({ title: '多媒体', mediaList: [{ url: 'wxfile://a' }],
    lookbookImgs: ['wxfile://b'], detailImgs: ['wxfile://b'], skuList: [{ image: 'wxfile://a' }] });
  await env.page.saveProductDraft();
  assert.equal(uploads.length, 2); assert.equal(env.page.data.mediaList[0].url, env.page.data.skuList[0].image);
  assert.equal(env.page.data.lookbookImgs[0], env.page.data.detailImgs[0]);
  assert.equal(env.page.hasUnsavedDraftChanges(), false);
  env.page.setData({ title: '只改标题' }); await env.page.saveProductDraft(); assert.equal(uploads.length, 2);
});

test('首次保存超时再试沿用流程标识，不在响应丢失时换新草稿', async () => {
  let first = true;
  const env = harness({ failSave: async () => { if (first) { first = false; throw { message: '请求超时' }; } } });
  await env.load(); env.page.setData({ title: '不能重复' });
  assert.equal(await env.page.saveProductDraft(), false); assert.equal(await env.page.saveProductDraft(), true);
  const bodies = env.requests.filter(row => row[0] === 'post').map(row => row[2]);
  assert.equal(bodies.length, 2); assert.equal(bodies[0].clientDraftKey, bodies[1].clientDraftKey);
  assert.equal(bodies[0].requestKey, bodies[1].requestKey);
});

test('商品提交超时重试同一个请求键，版本冲突保留输入和退出保护', async () => {
  let calls = 0;
  const env = harness({ submit: async () => { if (++calls === 1) throw { message: '请求超时' }; return { product: { id: '100' } }; } });
  await env.load();env.page.setData({ title: '原输入' });
  await assert.rejects(env.page.submitDraftProduct({ name: '商品' }));
  await env.page.submitDraftProduct({ name: '商品' });
  const writes = env.requests.filter(row => row[1] === '/product-submissions/v2');
  assert.equal(writes[0][2].requestKey, writes[1][2].requestKey);
  const conflict = harness({ submit: async () => { throw { statusCode: 409, code: 'DRAFT_VERSION_CONFLICT', message: '另一台设备更新了草稿' }; } });
  await conflict.load(); conflict.page.setData({ title: '保留输入' });
  await assert.rejects(conflict.page.submitDraftProduct({ name: '商品' }));
  assert.equal(conflict.page.data.title, '保留输入'); assert.equal(conflict.page.data.draftConflict, true);
  assert.equal(conflict.page.hasUnsavedDraftChanges(), true);
});

test('去草稿箱复用退出保护，放弃修改后不删除已有草稿', async () => {
  const env = harness();await env.load();env.page.setData({ title: '未保存内容' });
  env.page.openDraftBox();assert.equal(env.page.data.showExitConfirm, true);
  env.page.discardDraftAndExit();assert.equal(env.events.at(-1)[1], '/pages/productDrafts/index');
  assert.equal(env.requests.some(row => row[0] === 'delete'), false);
});

test('时间统一按北京时间显示，直播新增上下文不把场次混成商品编号', async () => {
  const env = harness({ live: true, options: { sessionId: 'S2' } });await env.load();
  env.page.setData({ title: '本场新增' });await env.page.saveProductDraft();
  const body = env.requests.find(row => row[0] === 'post')[2];
  assert.equal(body.relatedId, null);assert.equal(body.sessionId, 'S2');assert.equal(body.draftType, 'live_create');
  assert.equal(env.draft.formatTime('2026-12-31T16:01:00Z'), '2027-01-01 00:01');
});

test('超时后改了输入，先找回上次发布结果并明确保留后续修改，不另建商品', async () => {
  let calls = 0;
  const env = harness({ submit: async () => { if (++calls === 1) throw { message: '请求超时' }; return { product: { id: '100' } }; } });
  await env.load();env.page.setData({ title: '原稿' });
  await assert.rejects(env.page.submitDraftProduct({ name: '原稿' }));
  env.page.setData({ title: '超时后改动' });
  await assert.rejects(env.page.submitDraftProduct({ name: '超时后改动' }), error => error.code === 'PREVIOUS_SUBMISSION_COMPLETED');
  assert.equal(env.page.data.title, '超时后改动');assert.equal(env.page._completedProductId, '100');
  assert.equal(env.page.data.draftConflict, true);
  const requests = env.requests.filter(row => row[1] === '/product-submissions/v2');
  assert.equal(requests[0][2].requestKey, requests[1][2].requestKey);
  assert.equal(requests[1][2].productData.name, '原稿');
});

test('草稿保存结果未知时不能越过草稿直接发布，发布结果未知时不能另存草稿', async () => {
  const saving = harness({ failSave: async () => { throw { message: '请求超时' }; } });
  await saving.load();saving.page.setData({ title: '保存未确认' });await saving.page.saveProductDraft();
  await assert.rejects(saving.page.submitDraftProduct({ name: '商品' }), /保存结果尚未确认/);
  assert.equal(saving.requests.some(row => row[1] === '/product-submissions/v2'), false);
  const publishing = harness({ submit: async () => { throw { message: '提交超时' }; } });
  await publishing.load();publishing.page.setData({ title: '提交未确认' });
  await assert.rejects(publishing.page.submitDraftProduct({ name: '商品' }));
  assert.equal(await publishing.page.saveProductDraft(), false);
});

test('商品已经保存成功后再点提交复用成功结果，不重复创建', async () => {
  const env = harness();await env.load();
  await env.page.submitDraftProduct({ name: '商品' });await env.page.submitDraftProduct({ name: '商品' });
  assert.equal(env.requests.filter(row => row[1] === '/product-submissions/v2').length, 1);
});

function draftBox({ list, summary, remove, publish, loadDraft, pricingLoad, pricingSave, options = {}, keyboard = {},
  createDraftKeyboardTrace = () => null, renderer, createSelectorQuery } = {}) {
  let definition;
  const modals = [], routes = [], keyboardDismissals = [];
  let keyboardHeightListener;
  const draft = require('../../utils/draft');
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../pages/productDrafts/index.js'), 'utf8'), {
    Page: value => { definition = value; }, console, Date, setTimeout, clearTimeout,
    wx: { showModal: value => modals.push(value), showToast() {}, setNavigationBarTitle() {}, navigateTo: value => routes.push(value),
      hideKeyboard: options => { keyboardDismissals.push(options); options.success?.(); },
      onKeyboardHeightChange(listener) { keyboardHeightListener = listener; },
      offKeyboardHeightChange(listener) {
        assert.equal(listener, keyboardHeightListener);
        keyboardHeightListener = undefined;
      },
      getWindowInfo: () => ({ windowHeight: 700 }),
      pageScrollTo() { assert.fail('固定页面不能通过页面滚动避让键盘'); },
      createSelectorQuery() { assert.fail('没有键盘高度事件时不应查询布局'); }, ...keyboard },
    require(name) {
      if (name === './draftKeyboardTrace') return { createDraftKeyboardTrace };
      if (name.endsWith('/skylineKeyboard')) return require('../../utils/skylineKeyboard');
      if (name.endsWith('/auth')) return { ensureAuthenticated: async () => {}, canAccessMenu: () => true, isAdmin: () => true, isStallManager: () => false };
      if (name.endsWith('/error')) return require('../../utils/error');
      if (name.endsWith('/productDraftPublisher')) return { publishDraft: publish || (async () => ({ product: { id: 'new-product' } })) };
      if (name.endsWith('/productDraftPricing')) return { quickDraftFields: require('../../pages/productDrafts/productDraftPricing').quickDraftFields, createDraftPricingEditor: () => ({
        resetRules() {},
        load: pricingLoad || (async (row, detail) => ({ record: detail || { ...row, draftData: {} }, rules: [{ id: '30', name: '测试规则' }],
          costInput: detail?.draftData.costPrice || '', mixedCosts: false, articleNo: detail?.draftData.articleNo || '', priceInput: '', priceEditable: true,
          ruleId: '30', ruleName: '测试规则', revision: 0 })),
        save: pricingSave || (async (model, changes) => {
          model.record = { ...model.record, version: Number(model.record.version) + 1,
            draftData: { ...model.record.draftData, costPrice: changes.costInput } };
          return model.record;
        }) }) };
      return { ...draft, loadDraft: loadDraft || draft.loadDraft, list: list || (async () => ({ content: [], hasNext: false })),
        summary: summary || (async () => ({ total: '2', limit: 100 })), batchDelete: remove || (async () => {}) };
    }
  });
  const page = { ...definition, renderer, createSelectorQuery, data: structuredClone(definition.data), setData(patch, callback) {
    for (const [key, value] of Object.entries(patch)) {
      const parts = key.match(/[^.[\]]+/g);
      const parent = parts.slice(0, -1).reduce((node, part) => node[part], this.data);
      parent[parts.at(-1)] = value;
    }
    if (callback) callback();
  } };
  page.onLoad(options);page.data.authorized = true;
  return { page, modals, routes, keyboardDismissals,
    get listeningForKeyboardHeight() { return !!keyboardHeightListener; },
    changeKeyboardHeight(height) {
      assert.ok(keyboardHeightListener);
      keyboardHeightListener({ height });
    } };
}

test('卡片保持原位输入，工具栏和卡片在同一个增强滚动列表内', () => {
  const template = fs.readFileSync(path.resolve(__dirname, '../../pages/productDrafts/index.wxml'), 'utf8');
  const styles = fs.readFileSync(path.resolve(__dirname, '../../pages/productDrafts/index.wxss'), 'utf8');
  const config = require('../../pages/productDrafts/index.json');
  assert.equal(config.renderer, 'skyline');
  assert.equal(config.componentFramework, 'glass-easel');
  assert.equal(config.navigationStyle, 'custom');
  assert.equal(config.disableScroll, false);
  assert.notEqual(config.enablePullDownRefresh, true);
  assert.doesNotMatch(template, /draft-editor|bindkeyboardheightchange/);
  assert.match(template, /id="draft-page"/);
  assert.match(styles, /\.draft-page\s*\{[^}]*position\s*:\s*fixed/);
  assert.equal(template.match(/<scroll-view\b/g).length, 1);
  const [list] = /<scroll-view\b[^>]+>[\s\S]*?<\/scroll-view>/.exec(template);
  for (const attribute of ['id="draft-list"', 'type="list"', 'enhanced="{{true}}"', 'bindscroll="onDraftListScroll"',
    'binddragstart="onDraftListDragStart"',
    'bindrefresherrefresh="onDraftListRefresh"', 'refresher-triggered="{{refreshGestureActive}}"',
    'bindscrolltolower="loadMore"', 'id="draft-content"',
    'class="draft-toolbar"']) assert.ok(list.includes(attribute), attribute);
  assert.match(template, /capture-bind:touchmove="onDraftTouchMove"/);
  assert.match(list, /id="draft-search-slot"/);
  for (const field of ['article', 'price', 'cost']) assert.ok(list.includes('id="draft-' + field + '-{{item.id}}-slot"'));
  const inputs = list.match(/<input\b[^>]+>/g);
  assert.equal(inputs.length, 4);
  assert.deepEqual(inputs.map(input => /data-field="([^"]+)"/.exec(input)[1]), ['search', 'article', 'price', 'cost']);
  for (const input of inputs) {
    assert.match(input, /adjust-position="\{\{false\}\}"/);
    assert.match(input, /always-embed="\{\{true\}\}"/);
    assert.match(input, /hold-keyboard="\{\{true\}\}"/);
    assert.match(input, /bindfocus="onDraftInputFocus"/);
  }
  const [, article, price, cost] = inputs;
  assert.match(inputs[0], /id="draft-search-input"/);
  assert.match(article, /id="draft-article-\{\{item.id\}\}-input"/);
  assert.match(price, /id="draft-price-\{\{item.id\}\}-input"/);
  assert.match(cost, /id="draft-cost-\{\{item.id\}\}-input"/);
  assert.doesNotMatch(article, /type="digit"/);
  assert.match(price, /type="digit"/);
  assert.match(cost, /type="digit"/);
  for (const input of [article, price, cost]) {
    assert.match(input, /bindblur="onDraftCardInputBlur"/);
  }
});

function draftInputEvent(field, id, value, height) {
  const target = { dataset: { id, field, draftInput: true } };
  return { target, currentTarget: target, detail: { value, height } };
}

function draftKeyboardViewport({ windowHeight = 700, ...options } = {}) {
  const viewport = { windowHeight, scrollTop: 200, pageBottom: 1200, inputs: {}, scrolls: [], measurements: [] };
  const env = draftBox({ ...options, keyboard: {
    getWindowInfo: () => ({ windowHeight: viewport.windowHeight }),
    createSelectorQuery() {
      const selectors = [];
      const node = { scrollTo({ top, animated }) {
        assert.equal(animated, false);
        viewport.scrolls.push({ scrollTop: top, duration: 0 });
        moveList(top);
      } };
      const query = {
        select(selector) { return {
          boundingClientRect() { selectors.push({ selector }); return query; },
          fields(fields) { selectors.push({ selector, fields }); return query; },
          node() { selectors.push({ selector, onlyNode: true }); return query; }
        }; },
        selectViewport() { return { scrollOffset() { selectors.push({ selector: 'viewport' }); return query; } }; },
        exec(callback) {
          const result = selectors.map(({ selector, fields, onlyNode }) => {
            if (selector === 'viewport') return { scrollTop: 0 };
            if (selector === '#draft-list') {
              if (onlyNode) return { node };
              return { top: 0, bottom: windowHeight, height: windowHeight,
                ...(fields?.scrollOffset ? { scrollTop: viewport.scrollTop } : {}), ...(fields?.node ? { node } : {}) };
            }
            if (selector === '#draft-page') return { top: 0, bottom: windowHeight };
            if (selector === '#draft-content') {
              return { top: -viewport.scrollTop, bottom: viewport.pageBottom + env.page.data.keyboardSpace - viewport.scrollTop };
            }
            const input = viewport.inputs[selector];
            viewport.measurements.push(selector);
            return input ? { top: (input.top ?? input.bottom - 30) - viewport.scrollTop, bottom: input.bottom - viewport.scrollTop } : null;
          });
          if (viewport.deferMeasurement) viewport.completeMeasurement = () => callback(result);
          else callback(result);
        }
      };
      return query;
    }
  } });
  function moveList(scrollTop) {
    viewport.scrollTop = scrollTop;
    env.page.onDraftListScroll({ detail: { scrollTop } });
  }
  moveList(viewport.scrollTop);
  return Object.assign(env, { viewport, moveList });
}

test('Skyline 等全局键盘高度稳定后只量当前输入框，露出时不回拉', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const measurements = [], scrolls = [];
  let inputBottom = 444.2;
  const { page, changeKeyboardHeight } = draftBox({ renderer: 'skyline', createSelectorQuery() {
    let selector;
    let result;
    return {
      select(id) {
        assert.equal(selector, undefined, 'Skyline 每次只测一个节点');
        selector = id;
        measurements.push(id);
        return {
          boundingClientRect() { result = id === '#draft-content' ? { bottom: 1000 } : { top: inputBottom - 30, bottom: inputBottom }; },
          node() {
            assert.equal(id, '#draft-list');
            result = { node: { scrollTo({ top, animated }) { scrolls.push({ top, animated }); } } };
          }
        };
      },
      exec(callback) { callback([result]); }
    };
  } });
  t.after(() => page.onUnload());
  assert.equal(page.data.isSkyline, true);
  const price = draftInputEvent('price', '3', '', 374);
  const article = draftInputEvent('article', '3', '', 280);
  const reportListTop = scrollTop => page.onDraftListScroll({ detail: { scrollTop } });
  reportListTop(200);
  page.onDraftInputFocus(price);
  t.mock.timers.tick(80);
  assert.deepEqual(measurements, []);
  changeKeyboardHeight(280);
  t.mock.timers.tick(219);
  assert.deepEqual(measurements, []);
  t.mock.timers.tick(1);
  assert.deepEqual(measurements, ['#draft-price-3-slot', '#draft-content', '#draft-list']);
  assert.deepEqual(scrolls, [{ top: 227, animated: false }]);

  reportListTop(227);
  changeKeyboardHeight(280);
  t.mock.timers.tick(220);
  assert.equal(measurements.length, 3);
  assert.equal(scrolls.length, 1);

  page.onDraftTouchStart({ ...article, touches: [{ clientY: 390 }] });
  page.onDraftInputBlur(price);
  inputBottom = 315;
  reportListTop(260);
  page.onDraftInputFocus(article);
  changeKeyboardHeight(300);
  t.mock.timers.tick(220);
  assert.deepEqual(measurements.slice(3), ['#draft-article-3-slot']);
  assert.deepEqual(scrolls, [{ top: 227, animated: false }]);

  changeKeyboardHeight(450);
  page.onDraftTouchMove({ touches: [{ clientY: 365 }] });
  t.mock.timers.tick(450);
  assert.equal(page.data.inputFocused, true);
  assert.equal(measurements.length, 4);
  assert.equal(scrolls.length, 1);

  page.onDraftInputBlur(article);
  changeKeyboardHeight(0);
  inputBottom = 444.2;
  page.onDraftInputFocus(price);
  t.mock.timers.tick(419);
  assert.equal(measurements.length, 4);
  t.mock.timers.tick(1);
  assert.deepEqual(measurements.slice(4), ['#draft-price-3-slot', '#draft-content']);
  assert.deepEqual(scrolls, [{ top: 227, animated: false }, { top: 287, animated: false }]);
});

test('公共草稿箱日志保留原始输入，并区分实际滚动与程序滚动请求', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const template = fs.readFileSync(path.resolve(__dirname, '../../pages/productDrafts/index.wxml'), 'utf8');
  assert.match(template, /wx:if="\{\{keyboardTraceEnabled\}\}"[^>]*catchlongpress="copyDraftKeyboardTrace"/);
  const entries = [];
  let copied = 0;
  let stopped = 0;
  const createDraftKeyboardTrace = () => ({
    write(event, details) { entries.push({ event, details }); return entries.length; },
    track() {},
    stop() { stopped++; },
    copy() { copied++; return true; }
  });
  const { page, viewport, moveList, changeKeyboardHeight } = draftKeyboardViewport({ options: { box: 'public' },
    createDraftKeyboardTrace,
    list: async () => ({ content: [
      { id: '1', version: 1, title: '测试商品一' }, { id: '3', version: 1, title: '测试商品二' }
    ], hasNext: false }) });
  await page.reload();
  await Promise.all(page.data.items.map(row => page.ensurePricing(row)));
  assert.equal(page.data.keyboardTraceEnabled, true);
  viewport.inputs['#draft-cost-3-input'] = { bottom: 635 };

  page.onDraftInputFocus(draftInputEvent('cost', '3', '12', 280));
  const input = draftInputEvent('cost', '3', '12.50');
  page.onDraftCostInput(input);
  changeKeyboardHeight(280);
  page.onPageScroll({ scrollTop: 10 });
  moveList(180);
  t.mock.timers.tick(80);
  await page.onDraftCardInputBlur(input);

  for (const [event, value] of [['输入框聚焦', '12'], ['输入内容变化', '12.50'], ['输入框失焦', '12.50']]) {
    const details = entries.find(entry => entry.event === event)?.details;
    assert.ok(details, event);
    assert.deepEqual([details.draftId, details.productTitle, details.cardNumber, details.field, details.fieldLabel, details.value],
      ['3', '测试商品二', 2, 'cost', '统一成本', value]);
  }
  const focus = entries.find(entry => entry.event === '输入框聚焦').details;
  assert.equal(focus.alwaysEmbed, true);
  assert.equal(focus.scrollSurface, '卡片列表');
  const recordedMove = entries.find(entry => entry.event === '页面实际滚动' && entry.details.toScrollTop === 180)?.details;
  assert.ok(recordedMove);
  const rootMove = entries.find(entry => entry.event === '页面根滚动')?.details;
  assert.equal(rootMove?.scrollTop, 10);
  assert.deepEqual([recordedMove.fromScrollTop, recordedMove.toScrollTop, recordedMove.delta], [200, 180, -20]);
  assert.equal(recordedMove.surface, '卡片列表');
  const requestIndex = entries.findIndex(entry => entry.event === '程序请求滚动');
  assert.ok(requestIndex >= 0);
  const request = entries[requestIndex].details;
  assert.deepEqual([request.fromScrollTop, request.toScrollTop, request.delta, request.duration], [180, 215, 35, 0]);
  assert.equal(request.surface, '卡片列表');
  const result = entries.find(entry => entry.event === '页面实际滚动' && entry.details.toScrollTop === 215)?.details;
  assert.ok(result);
  assert.equal(result.latestCommandSeq, requestIndex + 1);

  const personal = draftBox({ createDraftKeyboardTrace() { assert.fail('个人草稿箱不生成日志'); } });
  assert.equal(personal.page.data.keyboardTraceEnabled, false);
  await personal.page.copyDraftKeyboardTrace();
  assert.equal(copied, 0);
  await page.copyDraftKeyboardTrace();
  assert.equal(copied, 1);
  personal.page.onUnload();
  page.onUnload();
  assert.equal(stopped, 1);
});

test('诊断模块只在开发与体验版打印日志，高频坐标成批输出且保留完整记录', async t => {
  const { createDraftKeyboardTrace } = require('../../pages/productDrafts/draftKeyboardTrace');
  const account = envVersion => ({ miniProgram: { envVersion } });
  const prefix = '[公共草稿箱键盘]';
  const printed = [];
  const emit = (...args) => printed.push(args);
  assert.equal(createDraftKeyboardTrace({}, { getAccountInfoSync: () => account('release') }, emit), undefined);
  assert.deepEqual(printed, []);
  const consoleOutput = t.mock.method(console, 'log', () => {});
  const trial = createDraftKeyboardTrace({}, { getAccountInfoSync: () => account('trial') });
  trial.write('体验版测试');
  assert.deepEqual(consoleOutput.mock.calls.map(({ arguments: [tag, row] }) => [tag, JSON.parse(row).event]), [[prefix, '体验版测试']]);
  trial.stop();
  consoleOutput.mock.restore();

  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let scrollTop = 200;
  let clipboard;
  const trace = createDraftKeyboardTrace({}, {
    getAccountInfoSync: () => account('develop'),
    setClipboardData({ data, success }) { clipboard = data; success(); },
    createSelectorQuery() {
      const results = [];
      const bounds = { '#draft-price-3-input': [480, 510], '#draft-card-3': [360, 580], '#draft-page': [0, 950] };
      return {
        select(selector) {
          return {
            boundingClientRect() {
              const [top, bottom] = bounds[selector];
              const offset = selector === '#draft-page' ? 0 : scrollTop;
              results.push({ top: top - offset, bottom: bottom - offset });
            },
            fields() {
              assert.equal(selector, '#draft-list');
              results.push({ top: 0, bottom: 700, scrollTop });
            }
          };
        },
        selectViewport() { return { scrollOffset() { results.push({ scrollTop: 0 }); } }; },
        exec(callback) { callback(results); }
      };
    }
  }, emit);
  t.after(() => trace.stop());
  assert.equal(trace.write('输入框聚焦', { value: '012.50' }), 1);
  assert.deepEqual(printed.map(([tag, row]) => [tag, JSON.parse(row).event]), [[prefix, '输入框聚焦']]);
  trace.track({ id: '3', field: 'price' }, '输入框聚焦');
  assert.equal(trace.write('页面实际滚动', { delta: 15 }), 2);
  t.mock.timers.tick(0);
  scrollTop = 215;
  t.mock.timers.tick(60);
  assert.equal(printed.length, 1);
  trace.stop();
  assert.equal(printed.length, 2);
  assert.equal(printed[1][0], prefix);
  const printedBatch = printed[1][1].split('\n').map(line => JSON.parse(line));
  assert.deepEqual(printedBatch.map(row => row.event), ['页面实际滚动', '位置采样', '位置采样']);

  assert.equal(await trace.copy(), true);
  const rows = clipboard.split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row.seq), [1, 2, 3, 4]);
  assert.deepEqual(printedBatch, rows.slice(1));
  assert.equal(rows[0].value, '012.50');
  assert.deepEqual(rows[3].card, { from: { top: 160, bottom: 380 }, to: { top: 145, bottom: 365 }, delta: { top: -15, bottom: -15 } });
  assert.deepEqual(rows[3].input, { from: { top: 280, bottom: 310 }, to: { top: 265, bottom: 295 }, delta: { top: -15, bottom: -15 } });
  assert.deepEqual(rows[3].viewport, { from: { scrollTop: 0 }, to: { scrollTop: 0 }, delta: { scrollTop: 0 } });
  assert.deepEqual(rows[3].scrollView, {
    from: { top: 0, bottom: 700, scrollTop: 200 }, to: { top: 0, bottom: 700, scrollTop: 215 },
    delta: { top: 0, bottom: 0, scrollTop: 15 }
  });
});

test('键盘只让开被挡住的部分，输入框露出或高度重复时不滚动', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { page, viewport, changeKeyboardHeight } = draftKeyboardViewport();
  t.after(() => page.onUnload());
  viewport.inputs = { '#draft-search-input': { bottom: 600 }, '#draft-price-1-input': { bottom: 644.2 } };
  const search = draftInputEvent('search', undefined, '', 300);
  page.onDraftInputFocus(search);
  changeKeyboardHeight(300);
  t.mock.timers.tick(80);
  assert.deepEqual(viewport.measurements, ['#draft-search-input']);
  assert.deepEqual(viewport.scrolls, []);
  assert.equal(page.data.keyboardSpace, 0);

  const price = draftInputEvent('price', '1', '', 330);
  page.onDraftInputFocus(price);
  t.mock.timers.tick(180);
  changeKeyboardHeight(280);
  t.mock.timers.tick(79);
  assert.deepEqual(viewport.scrolls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(viewport.scrolls, [{ scrollTop: 225, duration: 0 }]);

  changeKeyboardHeight(280);
  t.mock.timers.tick(280);
  assert.deepEqual(viewport.measurements, ['#draft-search-input', '#draft-price-1-input']);
  assert.equal(page.data.keyboardSpace, 0);
});

test('当前窗口缩小时用更近的遮挡边界，只有页尾缺少滚动距离才补留白', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { page, viewport, moveList, changeKeyboardHeight } = draftKeyboardViewport();
  t.after(() => page.onUnload());
  viewport.windowHeight = 380;
  viewport.inputs['#draft-cost-1-input'] = { bottom: 595 };
  const cost = draftInputEvent('cost', '1', '', 280);
  page.onDraftInputFocus(cost);
  t.mock.timers.tick(280);
  assert.deepEqual(viewport.scrolls, [{ scrollTop: 215, duration: 0 }]);
  assert.equal(page.data.keyboardSpace, 0);

  viewport.windowHeight = 700;
  viewport.pageBottom = 915;
  viewport.inputs['#draft-price-1-input'] = { bottom: 650 };
  const setData = page.setData;
  page.setData = function(patch, callback) {
    if (patch.keyboardSpace > 0) viewport.inputs['#draft-price-1-input'].bottom = 646;
    return setData.call(this, patch, callback);
  };
  const price = draftInputEvent('price', '1', '', 280);
  page.onDraftInputFocus(price);
  changeKeyboardHeight(280);
  t.mock.timers.tick(80);
  const scrolls = [{ scrollTop: 215, duration: 0 }, { scrollTop: 226, duration: 0 }];
  assert.deepEqual(viewport.scrolls, scrolls);
  assert.deepEqual(viewport.measurements, ['#draft-cost-1-input', '#draft-price-1-input', '#draft-price-1-input']);
  assert.equal(page.data.keyboardSpace, 15);

  changeKeyboardHeight(0);
  page.onDraftInputBlur(price);
  t.mock.timers.tick(280);
  assert.deepEqual(viewport.scrolls, scrolls);
  assert.equal(page.data.keyboardSpace, 15);

  moveList(205);
  assert.equal(page.data.keyboardSpace, 0);
  assert.deepEqual(viewport.scrolls, scrolls);
});

test('切换输入框或手动拖动后忽略未完成的键盘避让', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { page, viewport, moveList, changeKeyboardHeight } = draftKeyboardViewport();
  t.after(() => page.onUnload());
  viewport.inputs['#draft-cost-1-input'] = { bottom: 700 };
  viewport.inputs['#draft-price-1-input'] = { bottom: 700 };
  const cost = draftInputEvent('cost', '1', '', 280);
  page.onDraftInputFocus(cost);
  changeKeyboardHeight(280);
  viewport.deferMeasurement = true;
  t.mock.timers.tick(80);
  const price = draftInputEvent('price', '1', '', 280);
  page.onDraftInputFocus(price);
  viewport.completeMeasurement();
  page.onDraftTouchStart({ target: { dataset: {} }, touches: [{ clientY: 330 }] });
  page.onDraftTouchMove({ touches: [{ clientY: 300 }] });
  changeKeyboardHeight(300);
  moveList(160);
  t.mock.timers.tick(280);
  assert.deepEqual(viewport.measurements, ['#draft-cost-1-input']);
  assert.deepEqual(viewport.scrolls, []);
  assert.equal(page.data.keyboardSpace, 0);
});

test('换键盘的新高度先到，后续原生回滑稳定后按原位输入框重新避让', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const env = draftKeyboardViewport();
  const { page, viewport, moveList, changeKeyboardHeight } = env;
  assert.equal(env.listeningForKeyboardHeight, true);
  viewport.inputs = { '#draft-price-1-input': { bottom: 570 }, '#draft-article-1-input': { bottom: 590 } };
  const price = draftInputEvent('price', '1', '', 250);
  page.onDraftInputFocus(price);
  changeKeyboardHeight(250);
  t.mock.timers.tick(80);
  assert.deepEqual(viewport.scrolls, []);

  page.onDraftInputBlur(price);
  changeKeyboardHeight(300);
  t.mock.timers.tick(150);
  page.onDraftInputFocus(draftInputEvent('article', '1', '', 0));
  t.mock.timers.tick(280);
  assert.deepEqual(viewport.measurements, ['#draft-price-1-input', '#draft-article-1-input']);
  assert.deepEqual(viewport.scrolls, []);

  t.mock.timers.tick(120);
  moveList(195);
  t.mock.timers.tick(40);
  moveList(150);
  t.mock.timers.tick(79);
  assert.deepEqual(viewport.scrolls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(viewport.scrolls, [{ scrollTop: 190, duration: 0 }]);
  assert.equal(page.data.keyboardSpace, 0);

  const article = draftInputEvent('article', '2', '', 0);
  viewport.inputs['#draft-article-2-input'] = { bottom: 605 };
  page.onDraftInputFocus(article);
  t.mock.timers.tick(280);
  assert.deepEqual(viewport.scrolls, [{ scrollTop: 190, duration: 0 }, { scrollTop: 205, duration: 0 }]);

  page.onUnload();
  assert.equal(env.listeningForKeyboardHeight, false);
});

test('点原位货号后原生回滑，输入框仍露出时也恢复到点击前的位置', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { page, viewport, moveList, changeKeyboardHeight } = draftKeyboardViewport({ windowHeight: 754 });
  t.after(() => page.onUnload());
  viewport.inputs['#draft-article-3-input'] = { top: 923.39, bottom: 954.39 };
  viewport.pageBottom = 2420;
  const article = draftInputEvent('article', '3', '', 374);
  moveList(905);
  page.onDraftTouchStart({ ...article, touches: [{ clientY: 32 }] });
  changeKeyboardHeight(302);
  t.mock.timers.tick(80);
  changeKeyboardHeight(374);
  t.mock.timers.tick(420);
  moveList(901);
  page.onDraftInputFocus(article);

  for (const scrollTop of [889, 756, 549, 347, 288]) {
    t.mock.timers.tick(34);
    moveList(scrollTop);
  }
  t.mock.timers.tick(79);
  assert.deepEqual(viewport.scrolls, []);
  t.mock.timers.tick(1);
  assert.equal(viewport.scrollTop, 905);
  assert.deepEqual(viewport.scrolls, [{ scrollTop: 905, duration: 0 }]);
  assert.equal(page.data.keyboardSpace, 0);

  page.onDraftInputBlur(article);
  changeKeyboardHeight(0);
  t.mock.timers.tick(120);
  viewport.inputs['#draft-article-5-input'] = { top: 1559.08, bottom: 1590.08 };
  const otherArticle = draftInputEvent('article', '5', '', 374);
  moveList(1283);
  page.onDraftTouchStart({ ...otherArticle, touches: [{ clientY: 298 }] });
  changeKeyboardHeight(374);
  page.onDraftInputFocus(otherArticle);
  moveList(1241);
  t.mock.timers.tick(79);
  assert.deepEqual(viewport.scrolls, [{ scrollTop: 905, duration: 0 }]);
  t.mock.timers.tick(1);
  assert.equal(viewport.scrollTop, 1283);
  assert.deepEqual(viewport.scrolls, [{ scrollTop: 905, duration: 0 }, { scrollTop: 1283, duration: 0 }]);
  assert.equal(page.data.keyboardSpace, 0);

  const requestCount = viewport.scrolls.length;
  page.onDraftTouchStart({ target: { dataset: {} }, touches: [{ clientY: 330 }] });
  page.onDraftTouchMove({ touches: [{ clientY: 290 }] });
  moveList(1210);
  t.mock.timers.tick(280);
  assert.equal(viewport.scrollTop, 1210);
  assert.equal(viewport.scrolls.length, requestCount);
});

test('点已露出的货号后列表发生原生上滑，只在未手动拖动时恢复点击位置', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { page, viewport, moveList, changeKeyboardHeight } = draftKeyboardViewport({ windowHeight: 754 });
  t.after(() => page.onUnload());
  const article = draftInputEvent('article', '2', '', 374);
  viewport.inputs['#draft-article-2-input'] = { top: 605.55, bottom: 636.55 };
  viewport.pageBottom = 2420;
  moveList(319);
  page.onDraftTouchStart({ ...article, touches: [{ clientY: 304 }] });
  changeKeyboardHeight(374);
  t.mock.timers.tick(500);
  page.onDraftInputFocus(article);
  for (const scrollTop of [335, 397, 440, 507, 518]) {
    t.mock.timers.tick(56);
    moveList(scrollTop);
  }
  t.mock.timers.tick(79);
  assert.deepEqual(viewport.scrolls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(viewport.scrolls, [{ scrollTop: 319, duration: 0 }]);

  page.onDraftTouchStart({ target: { dataset: {} }, touches: [{ clientY: 360 }] });
  page.onDraftListDragStart({ detail: { scrollTop: 319 } });
  page.onDraftTouchMove({ touches: [{ clientY: 315 }] });
  assert.equal(page.data.inputFocused, true);
  moveList(518);
  t.mock.timers.tick(280);
  assert.equal(viewport.scrollTop, 518);
  assert.deepEqual(viewport.scrolls, [{ scrollTop: 319, duration: 0 }]);
});

test('切换输入框时列表报告拖动开始，未检测到手指位移则保留点击位置', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { page, viewport, moveList, changeKeyboardHeight } = draftKeyboardViewport({ windowHeight: 754 });
  t.after(() => page.onUnload());
  viewport.pageBottom = 2420;
  viewport.inputs['#draft-article-3-input'] = { top: 923.39, bottom: 954.39 };
  viewport.inputs['#draft-price-3-input'] = { top: 923.39, bottom: 954.39 };
  const article = draftInputEvent('article', '3', '', 374);
  const price = draftInputEvent('price', '3', '', 302);
  moveList(575);
  page.onDraftInputFocus(article);
  changeKeyboardHeight(374);
  t.mock.timers.tick(80);
  assert.deepEqual(viewport.scrolls, []);

  page.onDraftTouchStart({ ...price, touches: [{ clientY: 360 }] });
  t.mock.timers.tick(2);
  page.onDraftListDragStart({ detail: { scrollTop: 575 } });
  t.mock.timers.tick(70);
  page.onDraftInputBlur(article);
  changeKeyboardHeight(302);
  t.mock.timers.tick(440);
  page.onDraftInputFocus(price);
  for (const scrollTop of [553, 445, 368, 309, 288]) {
    t.mock.timers.tick(55);
    moveList(scrollTop);
  }
  t.mock.timers.tick(79);
  assert.deepEqual(viewport.scrolls, []);
  t.mock.timers.tick(1);
  assert.equal(page.data.inputFocused, true);
  assert.deepEqual(viewport.scrolls, [{ scrollTop: 575, duration: 0 }]);
});

test('草稿货号、售价和成本原位修改，失焦各自保存且不清除后来聚焦的字段', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const saved = [];
  const { page } = draftBox({ options: { box: 'public' },
    list: async () => ({ content: ['1', '3'].map(id => ({ id, draftType: 'create', version: 1 })), hasNext: false }),
    pricingSave: async (model, changes) => {
      saved.push({ id: model.record.id, article: changes.articleChanged ? changes.articleNo : undefined,
        price: changes.priceChanged ? changes.priceInput : undefined, cost: changes.costChanged ? changes.costInput : undefined });
      const data = { ...model.record.draftData };
      if (changes.articleChanged) data.articleNo = changes.articleNo;
      if (changes.priceChanged) data.skuList = [{ price: changes.priceInput }];
      if (changes.costChanged) data.costPrice = changes.costInput;
      model.record = { ...model.record, version: model.record.version + 1, draftData: data };
      return model.record;
    } });
  await page.reload();
  await Promise.all(page.data.items.map(row => page.ensurePricing(row)));
  const article = draftInputEvent('article', '1', 'ABC-1');
  const price = draftInputEvent('price', '3', '226');
  const cost = draftInputEvent('cost', '3', '18');

  page.onDraftInputFocus(article);
  page.onDraftFieldInput(article);
  page.onDraftInputFocus(draftInputEvent('price', '3', ''));
  await page.onDraftCardInputBlur(article);
  t.mock.timers.tick(120);
  assert.equal(page.data.inputFocused, true);
  assert.equal(page.data.items[0].pricing.articleNo, 'ABC-1');

  await page.onDraftCardInputBlur(price);
  t.mock.timers.tick(120);
  assert.equal(page.data.inputFocused, false);
  assert.equal(page.data.items[1].pricing.priceInput, '226.00');
  page.onDraftInputFocus(cost);
  page.onDraftCostInput(cost);
  await page.onDraftCardInputBlur(cost);
  assert.equal(page.data.items[1].pricing.costInput, '18');
  assert.equal(page.data.items[0].version, 2);
  assert.equal(page.data.items[1].version, 3);
  assert.deepEqual(saved, [
    { id: '1', article: 'ABC-1', price: undefined, cost: undefined },
    { id: '3', article: undefined, price: '226', cost: undefined },
    { id: '3', article: undefined, price: undefined, cost: '18' }
  ]);
  page.onUnload();
});

test('保存中再次聚焦同一输入框，失焦保留后台归一化的成本', async () => {
  let finishSave;
  const saved = [];
  const { page } = draftBox({ list: async () => ({ content: [{ id: '1', version: 1 }], hasNext: false }),
    pricingSave: async (model, changes) => {
      saved.push(changes.costInput);
      if (saved.length === 1) await new Promise(resolve => { finishSave = resolve; });
      model.record = { ...model.record, version: model.record.version + 1, draftData: { costPrice: '12' } };
      return model.record;
    } });
  await page.reload();
  await page.ensurePricing(page.data.items[0]);
  const cost = draftInputEvent('cost', '1', '12.00');
  page.onDraftInputFocus(draftInputEvent('cost', '1', ''));
  const saving = page.onDraftCardInputBlur(cost);
  page.onDraftInputFocus(cost);
  finishSave();
  await saving;
  await page.onDraftCardInputBlur(cost);
  assert.deepEqual(saved, ['12.00']);
  assert.equal(page.data.items[0].pricing.costInput, '12');
  page.onUnload();
});

test('聚焦草稿框时点空白或操作按钮先收键盘，再点照常操作', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { page, routes, keyboardDismissals } = draftBox({ options: { box: 'public' },
    list: async () => ({ content: [{ id: '3', draftType: 'create', box: 'public', version: 1 }], hasNext: false }) });
  await page.reload();
  await page.ensurePricing(page.data.items[0]);
  const cost = draftInputEvent('cost', '3', '');
  page.onDraftInputFocus(cost);
  assert.equal(page.dismissDraftKeyboardOnTap(cost), false);
  assert.equal(page.data.inputFocused, true);

  const blank = { target: { dataset: {} } };
  page.onDraftTouchStart(blank);
  assert.equal(page.dismissDraftKeyboardOnTap(blank), true);
  assert.equal(keyboardDismissals.length, 1);

  page.onDraftInputFocus(cost);
  const edit = { ...blank, currentTarget: { dataset: { id: '3', action: 'openDraft' } } };
  page.onDraftTouchStart(edit);
  await page.onDraftCardInputBlur(cost);
  await page.onDraftAction(edit);
  assert.equal(routes.length, 0);
  t.mock.timers.tick(120);
  page.onDraftTouchStart(edit);
  await page.onDraftAction(edit);
  assert.equal(routes.length, 1);

  const search = draftInputEvent('search', undefined, '');
  page.onDraftInputFocus(search);
  assert.equal(page.data.inputFocused, true);
  page.onDraftInputBlur(search);
  t.mock.timers.tick(120);
  assert.equal(page.data.inputFocused, false);
  page.onUnload();
});

test('滚动列表触底加载下一页，下拉刷新完成后关闭刷新动画', async () => {
  let finishRefresh;
  let failRefresh = false;
  const queries = [];
  const env = draftBox({ options: { box: 'public' }, list: async ({ page }) => {
    queries.push(page);
    if (failRefresh) throw new Error('网络异常');
    if (page === 1) await new Promise(resolve => { finishRefresh = resolve; });
    return { content: [{ id: String(page), version: 1 }], hasNext: page === 1 };
  } });
  const refreshing = env.page.onDraftListRefresh();
  assert.equal(env.page.data.refreshGestureActive, true);
  await env.page.onDraftListRefresh();
  finishRefresh();
  await refreshing;
  await env.page.loadMore();
  assert.deepEqual(queries, [1, 2]);
  assert.deepEqual(Array.from(env.page.data.items, item => item.id), ['1', '2']);
  assert.equal(env.page.data.refreshGestureActive, false);

  failRefresh = true;
  await env.page.onDraftListRefresh();
  assert.equal(env.page.data.error, '网络异常');
  assert.equal(env.page.data.refreshGestureActive, false);

  env.page.setData({ publishing: true });
  await env.page.onDraftListRefresh();
  assert.deepEqual(queries, [1, 2, 1]);
  assert.equal(env.page.data.refreshGestureActive, false);
  env.page.onUnload();
});

test('公共草稿返回后只更新打开的卡片，保留已加载分页和其他卡片', async () => {
  const queries = [], details = [];
  let summaryCalls = 0;
  const rows = [1, 2, 3].map(id => ({ id: String(id), version: 1, box: 'public', draftType: 'create', title: '原稿 ' + id }));
  const { page } = draftBox({ options: { box: 'public' }, list: async ({ page }) => {
    queries.push(page);
    return { content: page === 1 ? rows.slice(0, 2) : rows.slice(2), hasNext: page < 3 };
  }, summary: async () => { summaryCalls++; return { total: 4 }; }, loadDraft: async (id, box) => {
    details.push([id, box]);
    return { ...rows[2], version: 2, title: '改过的第三件', draftData: { costPrice: '12', articleNo: '300' } };
  } });
  await page.onShow();
  await page.loadMore();
  const [first, second] = page.data.items;
  await page.openDraft({ currentTarget: { dataset: { id: '3' } } });
  await page.onShow();
  assert.deepEqual(queries, [1, 2]);
  assert.deepEqual(details, [['3', 'public']]);
  assert.equal(summaryCalls, 1);
  assert.equal(page.data.items[0], first);
  assert.equal(page.data.items[1], second);
  assert.equal(page.data.items[2].title, '改过的第三件');
  assert.equal(page.data.items[2].pricing.costInput, '12');
  assert.equal(page.data.items[2].pricing.articleNo, '300');
  assert.equal(page.data.items[2].draftData, undefined);
  assert.equal(page._page, 2);
  assert.equal(page.data.hasMore, true);
});

test('公共草稿从编辑页发布后只移除该卡片，下次翻页接上剩余草稿', async () => {
  const queries = [];
  let rows = [1, 2, 3, 4].map(id => ({ id: String(id), version: 1, box: 'public', draftType: 'create' }));
  const { page } = draftBox({ options: { box: 'public' }, list: async ({ page }) => {
    queries.push(page);
    return { content: rows.slice((page - 1) * 2, page * 2), hasNext: page * 2 < rows.length };
  }, summary: async () => ({ total: 4 }), loadDraft: async () => { throw { code: 'DRAFT_COMPLETED' }; } });
  await page.onShow();
  await page.openDraft({ currentTarget: { dataset: { id: '2' } } });
  rows = rows.filter(item => item.id !== '2');
  await page.onShow();
  assert.deepEqual(queries, [1]);
  assert.equal(page.data.total, 3);
  assert.deepEqual(Array.from(page.data.items, item => item.id), ['1']);
  await page.loadMore();
  assert.deepEqual(queries, [1, 1, 2]);
  assert.deepEqual(Array.from(page.data.items, item => item.id), ['1', '3', '4']);
});

test('公共草稿箱打开原稿，隐藏新增及单卡发布，并能分批删除超过百份的全选结果', async () => {
  const batches = [], published = [];
  const items = Array.from({ length: 104 }, (_, index) => ({ id: String(index + 1), version: 1, box: 'public', draftType: 'create' }));
  const env = draftBox({ options: { box: 'public' }, list: async ({ box, page }) => {
    assert.equal(box, 'public');
    return { content: items.slice((page - 1) * 20, page * 20), hasNext: page * 20 < items.length };
  }, summary: async ({ box }) => {
    assert.equal(box, 'public'); return { total: items.length, unlimited: true };
  }, remove: async (rows, box) => { assert.equal(box, 'public'); batches.push(rows.length); },
  publish: async item => { published.push(item); return {}; } });
  await env.page.reload();
  const event={ currentTarget: { dataset: { id: '1' } } };
  await env.page.createProduct();
  await env.page.publishOne(event);
  assert.equal(env.routes.length, 0);
  assert.equal(published.length, 0);
  await env.page.openDraft(event);
  assert.equal(env.routes[0].url, '/pages/admin/admin?draftId=1&box=public');
  env.page.toggleSelectMode();
  await env.page.toggleSelectAll();
  assert.equal(env.page.data.selectedCount, 104);
  await env.page.deleteSelected();
  await env.modals[0].success({ confirm: true });
  assert.deepEqual(batches, [100,4]);
});

test('公共草稿箱默认一手顺序，档口筛选与创建时间排序沿用到下一页', async () => {
  const queries = [];
  const env = draftBox({ options: { box: 'public' }, list: async query => {
    queries.push(query);
    const id = query.sortOrder === 'desc' ? 3 : query.page;
    return { content: [{ id: String(id), draftType: 'create' }], hasNext: query.page === 1 };
  }, summary: async () => ({ total: 2, importStalls: ['sliver', 'oker.'] }) });
  await env.page.reload();
  assert.equal(env.page.data.items[0].id, '1');
  assert.equal(queries[0].sortOrder, 'source');

  env.page.setData({ keyword: '棉袄', typeIndex: 1 });
  await env.page.selectImportStall({ detail: { value: '1' } });
  await env.page.selectSortOrder({ detail: { value: '2' } });
  assert.equal(env.page.data.sortIndex, 2);
  assert.deepEqual(Array.from(env.page.data.items, item => item.id), ['1']);
  await env.page.loadMore();
  assert.deepEqual(Array.from(env.page.data.items, item => item.id), ['1', '2']);
  assert.deepEqual(queries.map(({ page, sortOrder, importStall }) => [page, sortOrder, importStall]),
    [[1, 'source', undefined], [1, 'source', 'sliver'], [1, 'asc', 'sliver'], [2, 'asc', 'sliver']]);
  assert.equal(queries[3].keyword, '棉袄');
  assert.equal(queries[3].draftType, 'create');

  await env.page.selectSortOrder({ detail: { value: '1' } });
  assert.equal(env.page.data.items[0].id, '3');
  assert.equal(queries.at(-1).page, 1);
  assert.equal(queries.at(-1).sortOrder, 'desc');
});

test('公共草稿不受勾选和显示顺序影响，倒序发布，失败后从原位置继续', async () => {
  const rows = [1, 2, 3, 4].map(position => ({ id: String(position), version: 1, title: '草稿' + position,
    draftType: 'create', importStall: 'sliver', importPosition: position }));
  const submitted = [];
  let failed = false;
  const env = draftBox({ options: { box: 'public' }, list: async ({ page }) => ({
    content: rows.slice((page - 1) * 2, page * 2), hasNext: page * 2 < rows.length
  }), publish: async item => {
    submitted.push(item.id);
    assert.equal(item.box, 'public');
    if (item.id === '3' && !failed) { failed = true; throw new Error('待核对'); }
    rows.splice(rows.findIndex(row => row.id === item.id), 1);
    return { product: { id: item.id } };
  } });
  await env.page.reload();
  env.page.toggleSelectMode();
  env.page.toggleSelect({ currentTarget: { dataset: { id: '1' } } });
  await env.page.toggleSelectAll();
  await env.page.publishSelected();
  assert.deepEqual(submitted, ['4', '3']);
  assert.equal(env.page.data.selectedCount, 3);
  assert.match(env.modals[0].content, /已暂停发布/);
  await env.page.publishSelected();
  assert.deepEqual(submitted, ['4', '3', '3', '2', '1']);
  assert.equal(env.page.data.selectedCount, 0);
});

test('草稿箱延迟旧查询不能覆盖新筛选，错误和空列表分别显示', async () => {
  let resolveOld, calls = 0;
  const env = draftBox({ list: () => ++calls === 1 ? new Promise(resolve => { resolveOld = resolve; })
    : Promise.resolve({ content: [{ id: '2', title: '新筛选', draftType: 'edit', summary: {} }], hasNext: false }) });
  const old = env.page.reload();env.page.setData({ keyword: '新' });await env.page.reload();
  resolveOld({ content: [{ id: '1', title: '旧结果' }] });await old;
  assert.equal(env.page.data.items[0].title, '新筛选');assert.equal(env.page.data.total, 2);
  const failed = draftBox({ list: async () => { throw new Error('网络异常'); } });await failed.page.reload();
  assert.equal(failed.page.data.error, '网络异常');assert.equal(failed.page.data.items.length, 0);
  const empty = draftBox();await empty.page.reload();assert.equal(empty.page.data.error, '');
});

test('草稿箱跨页选择带各自版本，批量失败保留选择和原列表', async () => {
  let deleted;
  const env = draftBox({ list: async ({ page }) => ({ content: [{ id: String(page), version: page + 3, draftType: 'create', summary: {} }], hasNext: page === 1 }),
    remove: async items => { deleted = items;throw new Error('草稿版本已变化'); } });
  await env.page.reload();env.page.toggleSelectMode();env.page.toggleSelect({ currentTarget: { dataset: { id: '1' } } });
  await env.page.loadMore();env.page.toggleSelect({ currentTarget: { dataset: { id: '2' } } });
  env.page.deleteSelected();await env.modals[0].success({ confirm: true });
  assert.deepEqual(JSON.parse(JSON.stringify(deleted)), [{ id: '1', version: 4 }, { id: '2', version: 5 }]);
  assert.equal(env.page.data.selectedCount, 2);assert.equal(env.page.data.items.length, 2);
  assert.equal(env.page.data.deleting, false);assert.equal(env.modals[1].title, '删除失败');
});

test('草稿箱继续编辑只传草稿ID，普通编辑事件可以传回商品管理台', async () => {
  const forwarded = [];
  const env = draftBox({ list: async () => ({ content: [{ id: '9007199254740993123', version: 1, draftType: 'edit', summary: {} }], hasNext: false }) });
  env.page.getOpenerEventChannel = () => ({ emit: (...args) => forwarded.push(args) });
  await env.page.reload();await env.page.openDraft({ currentTarget: { dataset: { id: '9007199254740993123' } } });
  assert.equal(env.routes[0].url, '/pages/admin/admin?draftId=9007199254740993123');
  env.routes[0].events.productUpdated({ id: 'P1' });assert.equal(forwarded[0][0], 'productUpdated');
});

test('草稿箱全选覆盖当前筛选的全部分页，再点取消全选清空全部选择', async () => {
  const queries = [];
  const env = draftBox({ list: async query => {
    queries.push(query);
    return { content: [{ id: String(query.page), version: query.page, draftType: 'create' }], hasNext: query.page < 3 };
  } });
  env.page.setData({ keyword: '棉袄', typeIndex: 1, sessionId: '66' });
  await env.page.reload();
  env.page.toggleSelectMode();
  await env.page.toggleSelectAll();
  assert.equal(env.page.data.selectedCount, 3);
  assert.equal(env.page.data.allSelected, true);
  assert.ok(env.page.data.items.every(item => item.selected));
  assert.equal(queries.length, 3);
  assert.ok(queries.every(query => query.keyword === '棉袄' && query.draftType === 'create' && query.sessionId === '66'));
  await env.page.toggleSelectAll();
  assert.equal(env.page.data.selectedCount, 0);
  assert.equal(env.page.data.allSelected, false);
  assert.ok(env.page.data.items.every(item => !item.selected));
});

test('草稿箱全选加载失败保留原选择，不把未加载完误标成全部选中', async () => {
  const env = draftBox({ list: async ({ page }) => {
    if (page > 1) throw new Error('翻页失败');
    return { content: [{ id: '1', version: 3 }], hasNext: true };
  } });
  await env.page.reload();env.page.toggleSelectMode();
  env.page.toggleSelect({ currentTarget: { dataset: { id: '1' } } });
  await env.page.toggleSelectAll();
  assert.equal(env.page.data.selectedCount, 1);
  assert.equal(env.page.data.allSelected, false);
  assert.equal(env.page.data.selectingAll, false);
  assert.equal(env.page.data.moreError, '翻页失败');
});

test('批量发布逐份保存，成功项移走、失败项保留选中并展示原因', async () => {
  const rows = [{ id: '1', title: '棉袄A', version: 4, draftType: 'create' },
    { id: '2', title: '棉袄B', version: 8, draftType: 'edit' }];
  const submitted = [], forwarded = [];
  let inFlight = 0;
  const env = draftBox({ list: async () => ({ content: rows, hasNext: false }),
    summary: async () => ({ total: rows.length, limit: 100 }),
    publish: async item => {
      assert.equal(inFlight++, 0);
      submitted.push(item);
      await Promise.resolve();inFlight--;
      if (item.id === '2') throw new Error('请先填写商品名称');
      rows.splice(rows.findIndex(row => row.id === item.id), 1);
      return { product: { id: 'P1' } };
    } });
  env.page.getOpenerEventChannel = () => ({ emit: (...args) => forwarded.push(args) });
  await env.page.reload();env.page.toggleSelectMode();await env.page.toggleSelectAll();
  await env.page.publishSelected();
  assert.equal(submitted.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(submitted.map(({ id, version }) => ({ id, version })))), [{ id: '1', version: 4 }, { id: '2', version: 8 }]);
  assert.equal(env.page.data.items.length, 1);
  assert.equal(env.page.data.items[0].id, '2');
  assert.equal(env.page.data.items[0].selected, true);
  assert.match(env.page.data.items[0].warningText, /请先填写商品名称/);
  assert.equal(env.page.data.selectedCount, 1);
  assert.equal(env.page.data.total, 1);
  assert.equal(env.page.data.publishing, false);
  assert.equal(env.modals[0].title, '已发布 1 份，失败 1 份');
  assert.equal(forwarded[0][0], 'productUpdated');
});

test('批量发布期间锁住重复点击、选择、删除和新建，页面退出后不再发布下一份', async () => {
  let finish, count = 0;
  const env = draftBox({ list: async () => ({ content: [{ id: '1', version: 1 }, { id: '2', version: 2 }], hasNext: false }),
    publish: () => { count++;return new Promise(resolve => { finish = resolve; }); } });
  await env.page.reload();env.page.toggleSelectMode();await env.page.toggleSelectAll();
  const publishing = env.page.publishSelected();
  await env.page.publishSelected();
  env.page.toggleSelect({ currentTarget: { dataset: { id: '1' } } });
  env.page.toggleSelectMode();env.page.deleteSelected();env.page.createProduct();
  assert.equal(env.page.data.selectedCount, 2);
  assert.equal(env.page.data.selecting, true);
  assert.equal(env.modals.length, 0);
  assert.equal(env.routes.length, 0);
  env.page.onUnload();
  let writes = 0;
  env.page.setData = () => { writes++; };
  finish({ product: { id: 'P1' } });
  await publishing;
  assert.equal(count, 1);
  assert.equal(writes, 0);
});

test('草稿卡片修改成本失焦自动保存，批量所选版本同步为保存后的版本', async () => {
  const env = draftBox({ list: async () => ({ content: [{ id: '1', version: 7 }], hasNext: false }) });
  await env.page.reload();await env.page.ensurePricing(env.page.data.items[0]);
  env.page.toggleSelectMode();env.page.toggleSelect({ currentTarget: { dataset: { id: '1' } } });
  const event = draftInputEvent('cost', '1', '12');
  env.page.onDraftInputFocus(event);
  env.page.onDraftCostInput(event);
  assert.equal(env.page.data.items[0].pricing.dirty, true);
  await env.page.onDraftCardInputBlur(event);
  assert.equal(env.page.data.items[0].version, 8);
  assert.equal(env.page._selected.get('1'), 8);
  assert.equal(env.page.data.items[0].pricing.saved, true);
  assert.equal(env.page.data.items[0].pricing.dirty, false);
  env.page.onUnload();
});

test('草稿卡片保存尚未完成时直接发布，等待最新成本保存并使用最新版本提交', async () => {
  let finishSave, submitted;
  const env = draftBox({ list: async () => ({ content: [{ id: '1', version: 7, title: '棉袄' }], hasNext: false }),
    pricingSave: (model, changes) => new Promise(resolve => { finishSave = () => {
      model.record = { ...model.record, version: 8, draftData: { costPrice: changes.costInput } };
      resolve(model.record);
    }; }), publish: async item => { submitted = item;return { product: { id: 'P1' } }; } });
  await env.page.reload();await env.page.ensurePricing(env.page.data.items[0]);
  const event = { currentTarget: { dataset: { id: '1' } }, detail: { value: '12' } };
  env.page.onDraftCostInput(event);
  const saving = env.page.saveCardPricing('1').catch(() => {});
  const publishing = env.page.publishOne(event);
  assert.equal(submitted, undefined);
  finishSave();
  await saving;
  await publishing;
  assert.equal(submitted.version, 8);
});

test('保存期间再次输入成本，旧响应不能把新输入标记为已保存，后续失焦保存新值', async () => {
  const pending = [], values = [];
  const env = draftBox({ list: async () => ({ content: [{ id: '1', version: 7 }], hasNext: false }),
    pricingSave: (model, changes) => new Promise(resolve => { values.push(changes.costInput);pending.push(() => {
      model.record = { ...model.record, version: model.record.version + 1, draftData: { costPrice: changes.costInput } };
      resolve(model.record);
    }); }) });
  await env.page.reload();await env.page.ensurePricing(env.page.data.items[0]);
  const event = value => ({ currentTarget: { dataset: { id: '1' } }, detail: { value } });
  env.page.onDraftCostInput(event('10'));
  const first = env.page.saveCardPricing('1').catch(() => {});
  env.page.onDraftCostInput(event('20'));
  pending[0]();await first;
  assert.equal(env.page.data.items[0].pricing.costInput, '20');
  assert.equal(env.page.data.items[0].pricing.dirty, true);
  const second = env.page.saveCardPricing('1').catch(() => {});
  pending[1]();await second;
  assert.deepEqual(values, ['10', '20']);
  assert.equal(env.page.data.items[0].pricing.dirty, false);
});

test('草稿卡片成本保存失败时保留输入并阻止发布，刷新也不能丢弃这次修改', async () => {
  let submitted = false;
  const env = draftBox({ list: async () => ({ content: [{ id: '1', version: 7 }], hasNext: false }),
    pricingSave: async () => { throw new Error('计价失败'); }, publish: async () => { submitted = true; } });
  await env.page.reload();await env.page.ensurePricing(env.page.data.items[0]);
  const event = { currentTarget: { dataset: { id: '1' } }, detail: { value: '12' } };
  env.page.onDraftCostInput(event);await env.page.saveCardPricing('1').catch(() => {});
  assert.equal(env.page.data.items[0].pricing.error, '计价失败');
  await env.page.reload();
  assert.equal(env.page.data.items[0].pricing.costInput, '12');
  await env.page.publishOne(event);
  assert.equal(submitted, false);
  assert.equal(env.page._pricingModels.get('1').costInput, '12');
  assert.equal(env.modals.at(-1).title, '已发布 0 份，失败 1 份');
});
