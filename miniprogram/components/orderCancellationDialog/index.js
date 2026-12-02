Component({
  data: { dialog: null },
  methods: {
    open({ title, content, showCancel, success }, notice) {
      if (this.data.dialog) return;
      this._onResult = success;
      this.setData({ dialog: { title, content, notice, showCancel } });
    },
    confirm() { return this.close(true); },
    cancel() { return this.close(false); },
    close(confirmed) {
      if (!this.data.dialog) return;
      const onResult = this._onResult;
      this._onResult = null;
      this.setData({ dialog: null });
      if (onResult) return onResult({ confirm: confirmed, cancel: !confirmed });
    },
    blockTouch() {}
  }
});
