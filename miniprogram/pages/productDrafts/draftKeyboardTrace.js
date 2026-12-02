const MAX_RECORDS = 600;
const SAMPLE_INTERVAL_MS = 60;
const TRACK_DURATION_MS = 1300;
const CONSOLE_BATCH_MS = 120;
const CONSOLE_PREFIX = '[公共草稿箱键盘]';

function positionChange(from, to) {
  const delta = from && to ? {} : null;
  if (delta) {
    for (const key of Object.keys(to)) {
      if (Number.isFinite(from[key]) && Number.isFinite(to[key])) delta[key] = to[key] - from[key];
    }
  }
  return { from: from || null, to: to || null, delta };
}

function verticalPosition(rect) {
  return rect ? { top: rect.top, bottom: rect.bottom } : null;
}

function createDraftKeyboardTrace(page, wx, emit = (prefix, records) => console.log(prefix, records)) {
  let environment;
  try { environment = wx.getAccountInfoSync?.()?.miniProgram?.envVersion; }
  catch (_) { return; }
  if (environment !== 'develop' && environment !== 'trial') return;

  const startedAt = Date.now();
  const records = [];
  let sequence = 0;
  let trackSequence = 0;
  let activeTrack;
  let sampleTimer;
  let consoleTimer;
  const pendingConsoleRecords = [];

  function print(records) {
    try { emit(CONSOLE_PREFIX, records); }
    catch (_) { /* 控制台不可用时，完整记录仍可复制。 */ }
  }

  function flushConsole() {
    clearTimeout(consoleTimer);
    consoleTimer = undefined;
    if (!pendingConsoleRecords.length) return;
    const output = pendingConsoleRecords.join('\n');
    pendingConsoleRecords.length = 0;
    print(output);
  }

  function write(event, details = {}) {
    try {
      const record = JSON.stringify({ ...details, seq: ++sequence, ms: Date.now() - startedAt, event });
      if (records.length === MAX_RECORDS) records.shift();
      records.push(record);
      if (event === '位置采样' || event === '页面实际滚动' || event === '页面根滚动'
        || (event === '安排避让测量' && details.trigger === '列表在键盘切换时移动')) {
        // 高频轨迹成批输出，避免 vConsole 在滚动时为每个采样重绘一次。
        pendingConsoleRecords.push(record);
        if (consoleTimer === undefined) consoleTimer = setTimeout(flushConsole, CONSOLE_BATCH_MS);
      } else {
        flushConsole();
        print(record);
      }
      return sequence;
    } catch (_) { /* 调试日志序列化失败时，页面仍可正常处理输入。 */ }
  }

  function stop() {
    clearTimeout(sampleTimer);
    sampleTimer = undefined;
    activeTrack = undefined;
    flushConsole();
  }

  function sampleSkyline(track, requestedAt) {
    const { target, trigger, sequence: trackId } = track;
    const { id, field } = target;
    const selector = field === 'search' ? '#draft-search-slot' : `#draft-${field}-${id}-slot`;
    const fromScrollTop = page._draftScrollTop;
    const fromKeyboardHeight = page._draftKeyboardHeight;
    page.queryDraftSkylineNode(selector, 'boundingClientRect', (rect, error) => {
      if (activeTrack !== track) return;
      track.pending = false;
      const windowHeight = wx.getWindowInfo().windowHeight;
      const scrollTop = page._draftScrollTop;
      const height = page._draftKeyboardHeight ?? 0;
      const input = verticalPosition(rect);
      write('位置采样', {
        trigger, track: trackId, target, renderer: 'skyline', source: '同高输入框容器', error,
        measurementMs: Date.now() - requestedAt, input: positionChange(track.previous?.input, input),
        fromScrollTop, scrollTop, fromKeyboardHeight, keyboardHeight: height,
        keyboardTop: Math.min(windowHeight, page._draftWindowHeight - height),
        baselineWindowHeight: page._draftWindowHeight, windowHeight,
        keyboardSpace: page.data.keyboardSpace
      });
      if (input) track.previous = { input };
    });
  }

  function sample(track) {
    if (activeTrack !== track) return;
    if (Date.now() > track.deadline) {
      stop();
      return;
    }
    sampleTimer = setTimeout(() => sample(track), page.data?.isSkyline ? 120 : SAMPLE_INTERVAL_MS);
    if (track.pending) return;

    const { target, trigger, sequence: trackId } = track;
    const { id, field } = target;
    const inputSelector = field === 'search' ? '#draft-search-input' : `#draft-${field}-${id}-input`;
    const requestedAt = Date.now();
    track.pending = true;
    if (page.data?.isSkyline) {
      sampleSkyline(track, requestedAt);
      return;
    }
    try {
      const query = wx.createSelectorQuery();
      query.select(inputSelector).boundingClientRect();
      if (field !== 'search') query.select(`#draft-card-${id}`).boundingClientRect();
      query.select('#draft-page').boundingClientRect();
      query.select('#draft-list').fields({ rect: true, scrollOffset: true });
      query.selectViewport().scrollOffset();
      query.exec(results => {
        if (activeTrack !== track) return;
        track.pending = false;
        if (!Array.isArray(results)) {
          write('位置采样失败', { trigger, track: trackId, target });
          return;
        }
        const [input, card, root, list, viewport] = field === 'search'
          ? [results[0], null, results[1], results[2], results[3]] : results;
        let windowPosition = null;
        try {
          const info = wx.getWindowInfo?.();
          if (info) windowPosition = { height: info.windowHeight, screenHeight: info.screenHeight, screenTop: info.screenTop };
        } catch (_) { /* 窗口信息不可用时仍记录节点坐标。 */ }
        const focus = page._draftInputFocus;
        const geometry = {
          input: verticalPosition(input), card: verticalPosition(card), page: verticalPosition(root),
          scrollView: list ? { ...verticalPosition(list), scrollTop: list.scrollTop } : null,
          viewport: viewport ? { scrollTop: viewport.scrollTop } : null, window: windowPosition,
          keyboard: {
            height: page._draftKeyboardHeight ?? null,
            focusHeight: focus?.id === id && focus?.field === field ? focus.height ?? null : null,
            space: page.data?.keyboardSpace ?? 0,
          },
        };
        write('位置采样', {
          trigger,
          track: trackId,
          target,
          measurementMs: Date.now() - requestedAt,
          input: positionChange(track.previous?.input, geometry.input),
          card: positionChange(track.previous?.card, geometry.card),
          page: positionChange(track.previous?.page, geometry.page),
          scrollView: positionChange(track.previous?.scrollView, geometry.scrollView),
          viewport: positionChange(track.previous?.viewport, geometry.viewport),
          window: positionChange(track.previous?.window, geometry.window),
          keyboard: positionChange(track.previous?.keyboard, geometry.keyboard),
          baselineWindowHeight: page._draftWindowHeight,
        });
        track.previous = geometry;
      });
    } catch (_) {
      write('位置采样失败', { trigger, track: trackId, target });
      stop();
    }
  }

  function track(target, trigger) {
    const { id, field } = target || {};
    if (!field || (field !== 'search' && id == null) || typeof wx.createSelectorQuery !== 'function') return;
    const deadline = Date.now() + TRACK_DURATION_MS;
    if (activeTrack && activeTrack.target.id === id && activeTrack.target.field === field) {
      activeTrack.trigger = trigger;
      activeTrack.deadline = deadline;
      return;
    }

    const previous = activeTrack?.previous;
    const previousCard = activeTrack?.target.id === id ? previous?.card : null;
    stop();
    const nextTrack = {
      target: { id, field }, trigger, deadline, sequence: ++trackSequence,
      previous: { card: previousCard, page: previous?.page, scrollView: previous?.scrollView,
        viewport: previous?.viewport, window: previous?.window, keyboard: previous?.keyboard },
      pending: false,
    };
    activeTrack = nextTrack;
    sampleTimer = setTimeout(() => sample(nextTrack), 0);
  }

  function read() { return records.join('\n'); }

  function copy() {
    if (!records.length || typeof wx.setClipboardData !== 'function') return Promise.resolve(false);
    return new Promise(resolve => {
      try {
        wx.setClipboardData({ data: read(), success: () => resolve(true), fail: () => resolve(false) });
      } catch (_) { resolve(false); }
    });
  }

  return { write, track, stop, read, copy };
}

module.exports = { createDraftKeyboardTrace };
