const api = require('../../utils/api');
const { getErrorMessage } = require('../../utils/error');
const { confirmChange } = require('../../utils/userBlacklist');
const { parseDate } = require('../../utils/date');

Page({
  data: { users: [], keyword: '', mode: 'blacklisted', loading: false, saving: false, page: 0, hasMore: true, error: '', total: 0 },
  onShow() { return this.load(true); },
  onPullDownRefresh() { return this.load(true).finally(() => wx.stopPullDownRefresh()); },
  onReachBottom() { return this.load(false); },
  inputSearch(event) { this.setData({ keyword: event.detail.value }); },
  search() { return this.load(true); },
  selectTab(event) {
    if (this.data.saving) return;
    this.setData({ mode: event.currentTarget.dataset.mode });
    return this.load(true);
  },
  async load(reset) {
    if (this.data.saving || (!reset && (this.data.loading || !this.data.hasMore))) return;
    const version = (this._loadVersion || 0) + 1;
    this._loadVersion = version;
    const page = reset ? 1 : this.data.page + 1;
    this.setData({ loading: true, error: '', ...(reset ? { users: [], page: 0, total: 0 } : {}) });
    try {
      const result = await api.get('/admin/blacklist/users', {
        keyword: this.data.keyword.trim(), blacklistedOnly: this.data.mode === 'blacklisted',
        specialOfferFrozenOnly: this.data.mode === 'specialOfferFrozen', page, size: 20
      });
      if (version !== this._loadVersion) return;
      const rows = result.content.map(user => ({
        ...user, specialOfferFreezeDisplay: user.specialOfferFrozenUntil
          ? parseDate(user.specialOfferFrozenUntil).toLocaleString('zh-CN', { hour12: false }) : ''
      }));
      const users = reset ? rows : this.data.users.concat(rows);
      this.setData({ users, page, total: Number(result.totalElements), hasMore: users.length < Number(result.totalElements) });
    } catch (error) {
      if (version === this._loadVersion) this.setData({ error: getErrorMessage(error, '加载黑名单失败，请重试') });
    } finally { if (version === this._loadVersion) this.setData({ loading: false }); }
  },
  async toggleUser(event) {
    if (this.data.saving || this.data.loading) return;
    const user = this.data.users.find(item => String(item.id) === String(event.currentTarget.dataset.id));
    if (!user) return;
    this.setData({ saving: true, error: '' });
    let changed;
    try {
      changed = await confirmChange(user);
      if (changed) require('../../utils/pageSync').publish('blacklist-users', changed.id);
    } catch (error) { this.setData({ error: getErrorMessage(error, '黑名单操作失败，请重试') }); }
    finally { this.setData({ saving: false }); }
    if (changed) await this.load(true);
  },
  async releaseSpecialOfferFreeze(event) {
    if (this.data.saving || this.data.loading) return;
    const user = this.data.users.find(item => String(item.id) === String(event.currentTarget.dataset.id));
    if (!user || !user.specialOfferFrozenUntil) return;
    this.setData({ saving: true, error: '' });
    let released = false;
    try {
      const result = await new Promise(resolve => wx.showModal({
        title: '解除特价冻结',
        content: '确认恢复该用户的特价商品购买权？解除后将重新累计跑单。',
        success: resolve, fail: () => resolve({})
      }));
      if (!result.confirm) return;
      await api.post('/admin/blacklist/users/' + encodeURIComponent(String(user.id)) + '/release-special-offer-freeze');
      released = true;
      wx.showToast({ title: '已解除特价冻结', icon: 'success' });
    } catch (error) { this.setData({ error: getErrorMessage(error, '解除特价冻结失败，请重试') }); }
    finally { this.setData({ saving: false }); }
    if (released) await this.load(true);
  }
});
