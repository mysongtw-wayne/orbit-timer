// @ts-check

/**
 * Google Calendar 純前端雙向同步模組（Google Identity Services + Calendar REST API v3）
 * 不硬編碼任何 OAuth Client ID，完全由使用者於介面設定並存於本機瀏覽器。
 */

const GCAL_STORAGE = {
  clientId: 'orbit-gcal-client-id',
};

const GCAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const GCAL_API_BASE = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

/**
 * @typedef {Object} GCalEventPayload
 * @property {string} title
 * @property {string} dateStr - YYYY-MM-DD
 * @property {string} startTime - HH:MM
 * @property {string} endTime - HH:MM
 * @property {string} [description] - 任務內容／備註
 */

/**
 * @typedef {Object} GCalSimpleEvent
 * @property {string} gcalEventId
 * @property {string} title
 * @property {string} startTime - HH:MM
 * @property {string} endTime - HH:MM
 * @property {number} minutes
 * @property {string} description
 */

class GoogleCalendarSync {
  constructor() {
    /** @type {string | null} */
    this.accessToken = null;
    /** @type {number} */
    this.tokenExpiresAt = 0;
    /** @type {any} */
    this.tokenClient = null;
    /** @type {boolean} */
    this.gisLoaded = false;
  }

  /**
   * 取得儲存在本機的 OAuth Client ID
   * @returns {string}
   */
  getClientId() {
    try {
      return localStorage.getItem(GCAL_STORAGE.clientId) || '';
    } catch {
      return '';
    }
  }

  /**
   * 儲存 OAuth Client ID 至本機
   * @param {string} clientId
   */
  setClientId(clientId) {
    try {
      const cleaned = clientId.trim();
      if (cleaned) {
        localStorage.setItem(GCAL_STORAGE.clientId, cleaned);
      } else {
        localStorage.removeItem(GCAL_STORAGE.clientId);
      }
    } catch {
      // 忽略本機儲存限制
    }
  }

  /**
   * 檢查目前是否具有有效的存取權杖
   * @returns {boolean}
   */
  isConnected() {
    return Boolean(this.accessToken) && Date.now() < this.tokenExpiresAt - 15000;
  }

  /**
   * 動態載入 Google Identity Services SDK
   * @returns {Promise<void>}
   */
  loadGisScript() {
    if (this.gisLoaded && /** @type {any} */ (window).google?.accounts?.oauth2) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-gis-sdk]');
      if (existing) {
        existing.addEventListener('load', () => {
          this.gisLoaded = true;
          resolve();
        });
        existing.addEventListener('error', () => reject(new Error('無法載入 Google 登入元件')));
        return;
      }

      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.dataset.gisSdk = 'true';
      script.onload = () => {
        this.gisLoaded = true;
        resolve();
      };
      script.onerror = () => reject(new Error('無法載入 Google Identity Services，請確認網路連線'));
      document.head.appendChild(script);
    });
  }

  /**
   * 透過 OAuth 2.0 授權並取得 Access Token
   * @param {string} clientId
   * @returns {Promise<void>}
   */
  async connect(clientId) {
    const trimmed = clientId.trim();
    if (!trimmed) {
      throw new Error('請先輸入 Google OAuth Client ID');
    }
    this.setClientId(trimmed);
    await this.loadGisScript();

    const googleObj = /** @type {any} */ (window).google;
    if (!googleObj?.accounts?.oauth2) {
      throw new Error('Google 授權服務尚未就緒');
    }

    return new Promise((resolve, reject) => {
      this.tokenClient = googleObj.accounts.oauth2.initTokenClient({
        client_id: trimmed,
        scope: GCAL_SCOPE,
        callback: (/** @type {any} */ resp) => {
          if (resp.error) {
            reject(new Error(resp.error_description || resp.error));
            return;
          }
          this.accessToken = resp.access_token;
          const expiresInSec = Number(resp.expires_in) || 3600;
          this.tokenExpiresAt = Date.now() + expiresInSec * 1000;
          resolve();
        },
        error_callback: (/** @type {any} */ err) => {
          reject(new Error(err?.message || '使用者取消或授權失敗'));
        },
      });
      this.tokenClient.requestAccessToken({ prompt: this.accessToken ? '' : 'consent' });
    });
  }

  /**
   * 中斷連結並撤銷權杖
   */
  disconnect() {
    const googleObj = /** @type {any} */ (window).google;
    if (this.accessToken && googleObj?.accounts?.oauth2) {
      try {
        googleObj.accounts.oauth2.revoke(this.accessToken);
      } catch {
        // 忽略撤銷錯誤
      }
    }
    this.accessToken = null;
    this.tokenExpiresAt = 0;
  }

  /**
   * 封裝帶 Bearer Token 的 fetch 請求
   * @param {string} url
   * @param {RequestInit} [options]
   * @returns {Promise<any>}
   */
  async apiRequest(url, options = {}) {
    if (!this.isConnected()) {
      throw new Error('Google 日曆登入已逾時，請重新連結');
    }
    const res = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) {
        this.accessToken = null;
      }
      throw new Error(data?.error?.message || `Google Calendar API 錯誤 (${res.status})`);
    }
    return data;
  }

  /**
   * 取得指定日期的所有具時間區間的行程
   * @param {string} dateStr - YYYY-MM-DD
   * @returns {Promise<GCalSimpleEvent[]>}
   */
  async listDayEvents(dateStr) {
    const startOfDay = new Date(`${dateStr}T00:00:00`);
    const endOfDay = new Date(`${dateStr}T23:59:59`);

    const params = new URLSearchParams({
      timeMin: startOfDay.toISOString(),
      timeMax: endOfDay.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '40',
    });

    const data = await this.apiRequest(`${GCAL_API_BASE}?${params.toString()}`);
    const items = Array.isArray(data?.items) ? data.items : [];

    /** @type {GCalSimpleEvent[]} */
    const result = [];
    for (const item of items) {
      if (item.status === 'cancelled') continue;
      if (!item.start?.dateTime || !item.end?.dateTime) continue;

      const s = new Date(item.start.dateTime);
      const e = new Date(item.end.dateTime);
      const startTime = `${String(s.getHours()).padStart(2, '0')}:${String(s.getMinutes()).padStart(2, '0')}`;
      const endTime = `${String(e.getHours()).padStart(2, '0')}:${String(e.getMinutes()).padStart(2, '0')}`;
      const diffMins = Math.max(5, Math.round((e.getTime() - s.getTime()) / 60000));

      result.push({
        gcalEventId: item.id,
        title: item.summary || '（無標題行程）',
        startTime,
        endTime,
        minutes: diffMins,
        description: typeof item.description === 'string' ? item.description : '',
      });
    }
    return result;
  }

  /**
   * 組合本地時區的 RFC3339 開始／結束時間物件
   * @param {string} dateStr
   * @param {string} startTime
   * @param {string} endTime
   */
  buildEventTimes(dateStr, startTime, endTime) {
    const startDate = new Date(`${dateStr}T${startTime}:00`);
    const endDate = new Date(`${dateStr}T${endTime}:00`);
    // 若結束時間早於開始時間，視為跨午夜至隔日
    if (endDate <= startDate) {
      endDate.setDate(endDate.getDate() + 1);
    }
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return {
      start: { dateTime: startDate.toISOString(), timeZone },
      end: { dateTime: endDate.toISOString(), timeZone },
    };
  }

  /**
   * 在 Google 日曆建立事件
   * @param {GCalEventPayload} payload
   * @returns {Promise<string>} 回傳建立後的 eventId
   */
  async createEvent(payload) {
    const times = this.buildEventTimes(payload.dateStr, payload.startTime, payload.endTime);
    const created = await this.apiRequest(GCAL_API_BASE, {
      method: 'POST',
      body: JSON.stringify({
        summary: payload.title,
        description: payload.description ?? '',
        ...times,
      }),
    });
    return created.id;
  }

  /**
   * 更新 Google 日曆既有事件
   * @param {string} eventId
   * @param {GCalEventPayload} payload
   * @returns {Promise<void>}
   */
  async updateEvent(eventId, payload) {
    const times = this.buildEventTimes(payload.dateStr, payload.startTime, payload.endTime);
    /** @type {Record<string, any>} */
    const body = {
      summary: payload.title,
      ...times,
    };
    if (typeof payload.description === 'string') {
      body.description = payload.description;
    }
    await this.apiRequest(`${GCAL_API_BASE}/${encodeURIComponent(eventId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  /**
   * 刪除 Google 日曆既有事件
   * @param {string} eventId
   * @returns {Promise<void>}
   */
  async deleteEvent(eventId) {
    await this.apiRequest(`${GCAL_API_BASE}/${encodeURIComponent(eventId)}`, {
      method: 'DELETE',
    });
  }
}

/** @type {any} */ (window).orbitGCal = new GoogleCalendarSync();
