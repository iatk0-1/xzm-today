const SETTLE_MS = 220;
const FALLBACK_MS = 420;
const QUERY_TIMEOUT_MS = 180;
const RETRY_WINDOW_MS = 1000;

function querySkylineNode(page, wx, selector, method, callback) {
  let completed = false;
  const timer = setTimeout(() => finish(null, '测量超时'), QUERY_TIMEOUT_MS);
  function finish(result, error) {
    if (completed) return;
    completed = true;
    clearTimeout(timer);
    callback(result, error);
  }
  try {
    const query = page.createSelectorQuery?.() || wx.createSelectorQuery();
    query.select(selector)[method]();
    query.exec(result => finish(result?.[0] ?? null, result?.[0] ? undefined : '找不到节点'));
  } catch (error) {
    if (completed) throw error;
    finish(null, error.message || '测量失败');
  }
}

function measureSkylineReveal(input, listTop, keyboardTop) {
  const covered = input.bottom - keyboardTop;
  const distance = covered > 0 ? Math.max(0,
    Math.min(Math.ceil(covered + 2), Math.floor(input.top - listTop))) : 0;
  return { covered, distance };
}

function keyboardTarget(dataset) {
  const { editorSurface: surface, editorSlot: slot, editorKeyboard: type = 'text' } = dataset || {};
  return surface && slot ? { surface, slot, type } : null;
}

function matches(left, right) {
  return !!left && !!right && left.slot === right.slot && left.surface === right.surface;
}

function createSkylineKeyboard(page, wx, surfaces, { onTrace = () => {} } = {}) {
  const windowHeight = wx.getWindowInfo().windowHeight;
  const positions = new Map();
  const scrollHeights = new Map();
  const heights = new Map();
  const trimming = new Set();
  const scrollers = new Map();
  let active, tap, earlyHeight, touchY, timer;
  let height = 0, measuredAt = 0, keyboardType;
  let dragging = false, disposed = false, revealRequest = 0;

  function query(selector, method, callback) {
    querySkylineNode(page, wx, selector, method, callback);
  }

  function getBounds(surface, callback) {
    if (surface.getBounds) callback(surface.getBounds(page));
    else query(surface.scroll, 'boundingClientRect', callback);
  }

  function move(target, top, current, onMove, onFailure) {
    const surface = surfaces[target.surface];
    const send = scroller => {
      if (!current()) return;
      if (scroller) {
        try {
          scroller.scrollTo({ top, animated: false });
        } catch (error) {
          scrollers.delete(target.surface);
          if (!surface.scrollTopKey) {
            onFailure(error.message || '滚动控制器调用失败');
            return;
          }
          send(null);
          return;
        }
        onMove('ScrollViewContext');
      } else if (surface.scrollTopKey) {
        const appliedTop = top === page.data[surface.scrollTopKey] ? top + 0.5 : top;
        page.setData({ [surface.scrollTopKey]: appliedTop });
        onMove('scroll-top');
      } else {
        onFailure('没有滚动控制器');
      }
    };
    const cached = scrollers.get(target.surface);
    if (cached) {
      send(cached);
      return;
    }
    query(surface.scroll, 'node', result => {
      const scroller = typeof result?.node?.scrollTo === 'function' ? result.node : null;
      if (scroller && surface.getBounds) scrollers.set(target.surface, scroller);
      send(scroller);
    });
  }

  function schedule(target, delay = SETTLE_MS) {
    clearTimeout(timer);
    const revision = ++target.revision;
    timer = setTimeout(() => measure(target, revision), delay);
  }

  function measure(target, revision, spaceAdded = false) {
    const surface = surfaces[target.surface];
    const scrollTop = positions.get(target.surface) ?? 0;
    const isCurrent = () => !disposed && active === target && target.revision === revision
      && target.height > 0 && target.handledHeight !== target.height && !dragging && (!tap || matches(tap, target));
    const retry = reason => {
      onTrace('弃用键盘避让测量', { slot: target.slot, surface: target.surface, reason });
      if (isCurrent() && Date.now() <= target.checkUntil) schedule(target);
    };
    const isPositionCurrent = () => {
      if (!isCurrent()) return false;
      if (Math.abs((positions.get(target.surface) ?? 0) - scrollTop) <= 1) return true;
      retry('测量期间列表位置变化');
      return false;
    };
    if (!surface || !isCurrent()) return;

    query(`#${target.slot}`, 'boundingClientRect', (input, inputError) => {
      if (!isPositionCurrent()) return;
      if (!Number.isFinite(input?.bottom) || !Number.isFinite(input.top)) {
        retry(inputError || '输入框没有坐标');
        return;
      }
      getBounds(surface, (list, listError) => {
        if (!isPositionCurrent()) return;
        if (!Number.isFinite(list?.bottom) || !Number.isFinite(list.top)) {
          retry(listError || '滚动区没有坐标');
          return;
        }
        const keyboardTop = Math.min(list.bottom, wx.getWindowInfo().windowHeight, windowHeight - target.height);
        const { covered, distance: fittedDistance } = measureSkylineReveal(input, list.top, keyboardTop);
        const distance = target.multiline && input.bottom - input.top > keyboardTop - list.top && covered > 0
          ? Math.ceil(covered + 2) : fittedDistance;
        onTrace('商品编辑键盘避让测量', { slot: target.slot, surface: target.surface,
          inputTop: input.top, inputBottom: input.bottom, keyboardHeight: target.height, keyboardTop,
          covered, distance, scrollTop });
        if (!distance) return;

        query(surface.content, 'boundingClientRect', (content, contentError) => {
          if (!isPositionCurrent()) return;
          const spaceKey = `editorKeyboardSpaces.${target.surface}`;
          const previousSpace = page.data.editorKeyboardSpaces?.[target.surface] ?? 0;
          const scrollHeight = scrollHeights.get(target.surface);
          const contentBottom = content?.bottom ?? (scrollHeight == null ? null : list.top + scrollHeight - scrollTop);
          if (!Number.isFinite(contentBottom) && !surface.scrollTopKey) {
            retry(contentError || '滚动区内容没有尺寸');
            return;
          }
          const extra = Number.isFinite(contentBottom) ? Math.ceil(list.bottom + distance - contentBottom)
            : Math.max(0, distance - previousSpace);
          if (extra > 0 && !spaceAdded) {
            const space = previousSpace + extra;
            onTrace('商品编辑增加页底留白', { slot: target.slot, surface: target.surface, previousSpace, space,
              source: Number.isFinite(content?.bottom) ? '内容坐标' : scrollHeight == null ? '所需避让距离' : '列表内容高度' });
            page.setData({ [spaceKey]: space }, () => measure(target, revision, true));
            return;
          }

          move(target, scrollTop + distance, isPositionCurrent, method => {
            target.handledHeight = target.height;
            onTrace('商品编辑键盘向上避让', { slot: target.slot, surface: target.surface,
              fromScrollTop: scrollTop, toScrollTop: scrollTop + distance, method });
          }, retry);
        });
      });
    });
  }

  function update(target, nextHeight, delay) {
    if (target.height === nextHeight && target.receivedActualHeight) return;
    target.height = nextHeight;
    if (delay === SETTLE_MS) target.receivedActualHeight = true;
    target.checkUntil = Date.now() + RETRY_WINDOW_MS;
    if (nextHeight > 0) {
      schedule(target, delay);
    } else {
      clearTimeout(timer);
      target.revision++;
      target.handledHeight = 0;
    }
  }

  function trim(surfaceName) {
    const surface = surfaces[surfaceName];
    const space = page.data.editorKeyboardSpaces?.[surfaceName];
    if (!surface || !space || active || height || trimming.has(surfaceName) || disposed) return;
    const scrollTop = positions.get(surfaceName) ?? 0;
    trimming.add(surfaceName);
    getBounds(surface, list => {
      if (!list) {
        trimming.delete(surfaceName);
        return;
      }
      query(surface.content, 'boundingClientRect', content => {
        trimming.delete(surfaceName);
        if (!active && !height && !disposed && scrollTop === (positions.get(surfaceName) ?? 0)
          && space === page.data.editorKeyboardSpaces?.[surfaceName] && content?.bottom - space >= list.bottom) {
          page.setData({ [`editorKeyboardSpaces.${surfaceName}`]: 0 });
        }
      });
    });
  }

  function hide() {
    active = tap = earlyHeight = null;
    dragging = false;
    height = 0;
    measuredAt = 0;
    revealRequest++;
    clearTimeout(timer);
  }

  return {
    focus(e) {
      const target = keyboardTarget(e.currentTarget.dataset);
      if (disposed || !target || !surfaces[target.surface]) return;
      clearTimeout(timer);
      const freshHeight = height > 0 && (keyboardType === target.type
        || (matches(tap, target) && measuredAt >= tap.at));
      const scopedHeight = matches(earlyHeight, target) && Date.now() - earlyHeight.at <= RETRY_WINDOW_MS
        ? earlyHeight.height : 0;
      keyboardType = target.type;
      if (freshHeight) heights.set(target.type, height);
      tap = earlyHeight = null;
      dragging = false;
      active = { ...target, revision: 0, multiline: e.currentTarget.dataset.editorMultiline === true };
      const reported = Math.max(0, Number(e.detail?.height) || 0);
      const desired = scopedHeight || (freshHeight ? height : (heights.get(target.type) || reported));
      onTrace('商品编辑输入框聚焦', { ...target, height, reported, scopedHeight, heightUsed: desired });
      if (desired) update(active, desired, scopedHeight || freshHeight ? SETTLE_MS : FALLBACK_MS);
    },
    blur(e) {
      const target = keyboardTarget(e.currentTarget.dataset);
      if (!matches(active, target)) return;
      active = null;
      clearTimeout(timer);
      onTrace('商品编辑输入框失焦', target);
      trim(target.surface);
    },
    heightChanged(e) {
      if (disposed) return;
      const target = keyboardTarget(e.currentTarget?.dataset);
      const nextHeight = Math.max(0, Number(e.height ?? e.detail?.height) || 0);
      if (target) {
        if (tap && !matches(tap, target)) return;
        if (!matches(active, target)) {
          if (nextHeight && matches(tap, target)) earlyHeight = { ...target, height: nextHeight, at: Date.now() };
          return;
        }
        if (nextHeight > 0) {
          heights.set(active.type, nextHeight);
          update(active, nextHeight, SETTLE_MS);
        }
        return;
      }
      if (nextHeight !== height) {
        height = nextHeight;
        measuredAt = Date.now();
        onTrace('商品编辑键盘高度', { height, slot: active?.slot, surface: active?.surface });
      }
      if (!active) {
        if (!height) Object.keys(surfaces).forEach(trim);
        return;
      }
      if (tap && !matches(tap, active)) return;
      if (height > 0) heights.set(active.type, height);
      update(active, height, SETTLE_MS);
    },
    touchStart(e) {
      touchY = e.touches?.[0]?.clientY;
      dragging = false;
      const target = keyboardTarget(e.target?.dataset);
      tap = target && { ...target, at: Date.now() };
      earlyHeight = null;
    },
    touchMove(e) {
      if (dragging || !(Math.abs(e.touches?.[0]?.clientY - touchY) >= 8)) return;
      dragging = true;
      tap = earlyHeight = null;
      revealRequest++;
      clearTimeout(timer);
      if (active) active.revision++;
    },
    scroll(surface, e) {
      const scrollTop = e.detail?.scrollTop;
      if (!Number.isFinite(scrollTop)) return;
      positions.set(surface, scrollTop);
      if (Number.isFinite(e.detail.scrollHeight) && e.detail.scrollHeight > 0) {
        scrollHeights.set(surface, e.detail.scrollHeight);
      }
      trim(surface);
    },
    hide,
    dispose() {
      disposed = true;
      hide();
    },
    revealField(surfaceName, slot, callback) {
      const surface = surfaces[surfaceName];
      const request = ++revealRequest;
      const current = () => !disposed && request === revealRequest;
      query(`#${slot}`, 'boundingClientRect', input => {
        if (!current()) return;
        getBounds(surface, list => {
          if (!current()) return;
          if (!input || !list || input.top >= list.top && input.bottom <= list.bottom) {
            callback();
            return;
          }
          const distance = input.top < list.top ? input.top - list.top : input.bottom - list.bottom;
          move({ surface: surfaceName }, Math.max(0, (positions.get(surfaceName) ?? 0) + distance), current, callback, callback);
        });
      });
    }
  };
}

module.exports = { createSkylineKeyboard, measureSkylineReveal, querySkylineNode };
