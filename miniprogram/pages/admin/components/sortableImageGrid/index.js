const ITEM_SIZE = 105;
const COLUMNS = 3;

Component({
  properties: {
    skyline: { type: Boolean, value: false },
    images: {
      type: Array,
      value: [],
      observer(images) {
        this.finishDrag();
        const items = (images || []).map((url, index) => ({ id: index, url }));
        this.layout(items);
      }
    }
  },
  data: { items: [], dragIndex: -1, dragX: 0, dragY: 0, areaHeight: ITEM_SIZE, addX: 0, addY: 0 },
  methods: {
    layout(items) {
      this.setData({
        items: items.map((item, index) => ({
          ...item, x: (index % COLUMNS) * ITEM_SIZE, y: Math.floor(index / COLUMNS) * ITEM_SIZE
        })),
        dragIndex: -1,
        areaHeight: Math.ceil((items.length + 1) / COLUMNS) * ITEM_SIZE,
        addX: (items.length % COLUMNS) * ITEM_SIZE,
        addY: Math.floor(items.length / COLUMNS) * ITEM_SIZE
      });
    },
    add() { if (!this._drag) this.triggerEvent('add'); },
    preview(e) {
      if (this._drag || Date.now() < (this._suppressPreviewUntil || 0)) return;
      this.triggerEvent('preview', { index: Number(e.currentTarget.dataset.index) });
    },
    remove(e) {
      if (this._drag || (this.data.skyline && Date.now() < (this._suppressPreviewUntil || 0))) return;
      const items = this.data.items.slice();
      items.splice(Number(e.currentTarget.dataset.index), 1);
      this.layout(items);
      this.triggerEvent('change', { images: items.map(item => item.url) });
    },
    touchStart(e) {
      if (this._drag) return;
      const touch = e.changedTouches?.[0] || e.touches?.[0];
      this._touch = touch && { index: Number(e.currentTarget.dataset.index), touch };
    },
    start(e) {
      if (this._drag) return;
      const index = Number(e.currentTarget.dataset.index);
      const item = this.data.items[index];
      if (!item) return;
      // 从当前格子起算，长按后直接松手也不会把图片移到第一格。
      const drag = { index, x: item.x, y: item.y };
      if (this.data.skyline) {
        const touch = (this._touch?.index === index ? this._touch.touch : null) || e.changedTouches?.[0] || e.touches?.[0];
        const x = touch?.clientX ?? e.detail?.x;
        const y = touch?.clientY ?? e.detail?.y;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        drag.origin = { x, y, itemX: item.x, itemY: item.y, identifier: touch?.identifier };
      }
      this._drag = drag;
      this.setData({ dragIndex: index, dragX: item.x, dragY: item.y });
      if (drag.origin) this.triggerEvent('dragstate', { dragging: true });
      wx.vibrateShort();
    },
    move(e) {
      if (!this._drag || Number(e.currentTarget.dataset.index) !== this._drag.index
          || e.detail.source !== 'touch') return;
      this._drag.x = e.detail.x;
      this._drag.y = e.detail.y;
    },
    updateTouchPosition(touches) {
      const origin = this._drag?.origin;
      if (!origin) return false;
      const touch = origin.identifier == null ? touches?.[0] : touches?.find(point => point.identifier === origin.identifier);
      if (!Number.isFinite(touch?.clientX) || !Number.isFinite(touch?.clientY)) return false;
      this._drag.x = origin.itemX + touch.clientX - origin.x;
      this._drag.y = origin.itemY + touch.clientY - origin.y;
      return true;
    },
    touchMove(e) {
      if (this.updateTouchPosition(e.touches?.length ? e.touches : e.changedTouches)) {
        this.setData({ dragX: this._drag.x, dragY: this._drag.y });
      }
    },
    end(e) {
      this._touch = null;
      if (!this._drag) return;
      if (this._drag.origin && e?.changedTouches?.length && !this.updateTouchPosition(e.changedTouches)) return;
      const { index, x, y } = this._drag;
      const items = this.data.items.slice();
      const col = Math.max(0, Math.min(COLUMNS - 1, Math.round(x / ITEM_SIZE)));
      const row = Math.max(0, Math.round(y / ITEM_SIZE));
      const target = Math.min(items.length - 1, row * COLUMNS + col);
      if (target !== index) items.splice(target, 0, items.splice(index, 1)[0]);
      this.finishDrag();
      this.layout(items);
      if (target !== index) this.triggerEvent('change', { images: items.map(item => item.url) });
    },
    cancel() {
      this._touch = null;
      if (!this._drag) return;
      this.finishDrag();
      this.layout(this.data.items);
    },
    finishDrag() {
      const drag = this._drag;
      if (!drag) return;
      this._drag = null;
      this._suppressPreviewUntil = Date.now() + 300;
      if (drag.origin) this.triggerEvent('dragstate', { dragging: false });
    }
  }
});
