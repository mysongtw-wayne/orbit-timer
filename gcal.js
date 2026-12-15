// @ts-check

/**
 * Google Calendar 純前端雙向同步模組（Google Identity Services + Calendar REST API v3）
 * 不硬編碼任何 OAuth Client ID，完全由使用者於介面設定並存於本機瀏覽器。
 */

const GCAL_STORAGE = {
  clientId: 'orbit-gcal-client-id',
  accessToken: 'orbit-gcal-access-token',
  tokenExpiresAt: 'orbit-gcal-token-expires-at',
  wasConnected: 'orbit-gcal-was-connected',
  selectedCalendars: 'orbit-gcal-selected-calendars',
};

const GCAL_SCOPE = 'https://www.googleapis.com/auth/calendar';
const GCAL_API_ROOT = 'https://www.googleapis.com/calendar/v3';
const GCAL_API_BASE = `${GCAL_API_ROOT}/calendars/primary/events`;
const GCAL_DONE_CALENDAR_NAME = '已完成';

/**
 * @typedef {Object} GCalEventPayload
 * @property {string} title
 * @property {string} dateStr - YYYY-MM-DD
 * @property {string} startTime - HH:MM
 * @property {string} endTime - HH:MM
 * @property {string} [description] - 任務內容／備註
 * @property {string | null} [colorId] - Google 行事曆事件顏色 ID（'10' 為綠色，null 還原預設色）
 */

/**
 * @typedef {Object} GCalSimpleEvent
 * @property {string} gcalEventId
 * @property {string} title
 * @property {string} startTime - HH:MM
 * @property {string} endTime - HH:MM
 * @property {number} minutes
 * @property {string} description
 * @property {string} htmlLink
 * @property {string} eventType
 * @property {string | null} gcalColorId
 * @property {string} calendarId
 * @property {string} calendarSummary
 * @property {string} calendarColor
 * @property {boolean} isFromDoneCalendar
 */

/**
 * @typedef {Object} GCalCalendarInfo
 * @property {string} id
 * @property {string} summary
 * @property {string} backgroundColor
 * @property {boolean} primary
 * @property {boolean} selected
 * @property {string} accessRole
 * @property {boolean} isDoneCalendar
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
    /** @type {Promise<boolean> | null} */
    this.refreshPromise = null;
    /** @type {string | null} */
    this.doneCalendarId = null;
    /** @type {GCalCalendarInfo[]} */
    this.calendars = [];
    /** @type {Array<{ title: string, color: string, calendarSummary: string }>} */
    this.lastAllDayEvents = [];

    this.consumeRedirectHash();
    this.restoreToken();
  }

  /**
   * 偵測是否為 iPhone / iPad「加入主畫面」全螢幕 PWA 模式
   * （iPadOS PWA 會阻擋或凍結 OAuth 彈出視窗，需改用同視窗跳轉登入）
   * @returns {boolean}
   */
  isStandalonePwa() {
    return Boolean(
      window.matchMedia?.('(display-mode: standalone)').matches ||
      /** @type {any} */ (window.navigator).standalone === true
    );
  }

  /**
   * 取得正規化後的 OAuth 跳轉網址（自動去除結尾 index.html，永遠對應目錄網址）
   * @returns {string}
   */
  getNormalizedRedirectUri() {
    const cleanPath = window.location.pathname.replace(/\/index\.html$/i, '/');
    return `${window.location.origin}${cleanPath}`;
  }

  /**
   * 解析從 Google OAuth 同視窗跳轉回來時附帶在 URL hash 的 access_token 或錯誤
   */
  consumeRedirectHash() {
    try {
      const hash = window.location.hash;
      if (!hash || (!hash.includes('access_token=') && !hash.includes('error='))) return;
      const params = new URLSearchParams(hash.slice(1));
      const token = params.get('access_token');
      const expiresIn = Number(params.get('expires_in')) || 3600;
      const err = params.get('error');
      if (token) {
        this.persistToken(token, Date.now() + expiresIn * 1000);
      } else if (err) {
        this.lastAuthError = params.get('error_description') || err;
      }
      // 清除網址列上的 token 雜湊（同時正規化 index.html）
      const cleanPath = window.location.pathname.replace(/\/index\.html$/i, '/');
      window.history.replaceState(null, '', `${cleanPath}${window.location.search}`);
    } catch {
      // 忽略
    }
  }

  /**
   * 從本機瀏覽器還原尚未過期的存取權杖
   */
  restoreToken() {
    try {
      const savedToken = localStorage.getItem(GCAL_STORAGE.accessToken);
      const savedExp = Number(localStorage.getItem(GCAL_STORAGE.tokenExpiresAt) || '0');
      if (savedToken && savedExp > Date.now() + 15000) {
        this.accessToken = savedToken;
        this.tokenExpiresAt = savedExp;
      } else {
        localStorage.removeItem(GCAL_STORAGE.accessToken);
        localStorage.removeItem(GCAL_STORAGE.tokenExpiresAt);
      }
    } catch {
      // 忽略本機儲存限制
    }
  }

  /**
   * 儲存存取權杖與過期時間至本機
   * @param {string} token
   * @param {number} expiresAt
   */
  persistToken(token, expiresAt) {
    this.accessToken = token;
    this.tokenExpiresAt = expiresAt;
    try {
      localStorage.setItem(GCAL_STORAGE.accessToken, token);
      localStorage.setItem(GCAL_STORAGE.tokenExpiresAt, String(expiresAt));
      localStorage.setItem(GCAL_STORAGE.wasConnected, '1');
    } catch {
      // 忽略
    }
  }

  /**
   * 清除本機存取權杖
   * @param {boolean} [clearSessionFlag=false]
   */
  clearToken(clearSessionFlag = false) {
    this.accessToken = null;
    this.tokenExpiresAt = 0;
    try {
      localStorage.removeItem(GCAL_STORAGE.accessToken);
      localStorage.removeItem(GCAL_STORAGE.tokenExpiresAt);
      if (clearSessionFlag) {
        localStorage.removeItem(GCAL_STORAGE.wasConnected);
      }
    } catch {
      // 忽略
    }
  }

  /**
   * 是否曾成功連結且仍保有 Client ID（可用於背景靜默續期）
   * @returns {boolean}
   */
  hasSavedSession() {
    try {
      return Boolean(this.getClientId()) && localStorage.getItem(GCAL_STORAGE.wasConnected) === '1';
    } catch {
      return false;
    }
  }

  /**
   * 距離權杖過期剩餘毫秒數
   * @returns {number}
   */
  getRemainingMs() {
    if (!this.accessToken) return 0;
    return Math.max(0, this.tokenExpiresAt - Date.now());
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

    // iPad / iPhone「加入主畫面」PWA 模式：改用同視窗 OAuth 跳轉，避開 iPadOS 凍結彈出視窗問題
    if (this.isStandalonePwa()) {
      const redirectUri = this.getNormalizedRedirectUri();
      const params = new URLSearchParams({
        client_id: trimmed,
        redirect_uri: redirectUri,
        response_type: 'token',
        scope: GCAL_SCOPE,
        include_granted_scopes: 'true',
      });
      if (!this.hasSavedSession()) {
        params.set('prompt', 'consent');
      }
      window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
      return new Promise(() => {
        // 頁面即將跳轉至 Google 授權頁
      });
    }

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
          const expiresInSec = Number(resp.expires_in) || 3600;
          this.persistToken(resp.access_token, Date.now() + expiresInSec * 1000);
          resolve();
        },
        error_callback: (/** @type {any} */ err) => {
          reject(new Error(err?.message || '使用者取消或授權失敗'));
        },
      });
      this.tokenClient.requestAccessToken({
        prompt: this.hasSavedSession() || this.accessToken ? '' : 'consent',
      });
    });
  }

  /**
   * 嘗試背景靜默續期權杖（不跳出同意畫面，供長駐頁面與重開自動續期使用）
   * @returns {Promise<boolean>}
   */
  async silentRefresh() {
    if (this.refreshPromise) return this.refreshPromise;
    const clientId = this.getClientId();
    if (!clientId || !this.hasSavedSession()) return false;

    this.refreshPromise = (async () => {
      try {
        await this.loadGisScript();
        const googleObj = /** @type {any} */ (window).google;
        if (!googleObj?.accounts?.oauth2) return false;

        return await new Promise((resolve) => {
          let settled = false;
          const finish = (/** @type {boolean} */ ok) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            resolve(ok);
          };

          const timer = window.setTimeout(() => finish(false), 6000);

          const client = googleObj.accounts.oauth2.initTokenClient({
            client_id: clientId,
            scope: GCAL_SCOPE,
            callback: (/** @type {any} */ resp) => {
              if (resp.error || !resp.access_token) {
                finish(false);
                return;
              }
              const expiresInSec = Number(resp.expires_in) || 3600;
              this.persistToken(resp.access_token, Date.now() + expiresInSec * 1000);
              finish(true);
            },
            error_callback: () => finish(false),
          });
          client.requestAccessToken({ prompt: 'none' });
        });
      } catch {
        return false;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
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
    this.clearToken(true);
    this.doneCalendarId = null;
    this.calendars = [];
    this.lastAllDayEvents = [];
  }

  /**
   * 取得最近一次拉取當日行程時同步抓到的全天行程
   * @returns {Array<{ title: string, color: string, calendarSummary: string }>}
   */
  getLastAllDayEvents() {
    return this.lastAllDayEvents;
  }

  /**
   * 讀取使用者本機儲存的勾選日曆 ID 清單（null 代表尚未自訂，沿用 Google 預設勾選）
   * @returns {string[] | null}
   */
  getSelectedCalendarIds() {
    try {
      const raw = localStorage.getItem(GCAL_STORAGE.selectedCalendars);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : null;
    } catch {
      return null;
    }
  }

  /**
   * 儲存使用者勾選要同步顯示的日曆 ID 清單
   * @param {string[]} ids
   */
  setSelectedCalendarIds(ids) {
    try {
      localStorage.setItem(GCAL_STORAGE.selectedCalendars, JSON.stringify(ids));
    } catch {
      // 忽略本機儲存限制
    }
  }

  /**
   * 取得帳號內全部日曆清單
   * @param {boolean} [forceRefresh=false]
   * @returns {Promise<GCalCalendarInfo[]>}
   */
  async listCalendars(forceRefresh = false) {
    if (!forceRefresh && this.calendars.length > 0) {
      return this.calendars;
    }
    const listData = await this.apiRequest(`${GCAL_API_ROOT}/users/me/calendarList`);
    const items = Array.isArray(listData?.items) ? listData.items : [];
    /** @type {GCalCalendarInfo[]} */
    const mapped = items
      .filter((/** @type {any} */ cal) => cal && cal.id && !cal.deleted)
      .map((/** @type {any} */ cal) => {
        const summary = (cal.summaryOverride || cal.summary || cal.id).trim();
        const isDoneCalendar = summary === GCAL_DONE_CALENDAR_NAME;
        if (isDoneCalendar) {
          this.doneCalendarId = cal.id;
        }
        return {
          id: cal.id,
          summary,
          backgroundColor: typeof cal.backgroundColor === 'string' ? cal.backgroundColor : '#38bdf8',
          primary: Boolean(cal.primary),
          selected: Boolean(cal.selected),
          accessRole: typeof cal.accessRole === 'string' ? cal.accessRole : 'reader',
          isDoneCalendar,
        };
      });

    mapped.sort((a, b) => {
      if (a.primary !== b.primary) return a.primary ? -1 : 1;
      if (a.isDoneCalendar !== b.isDoneCalendar) return a.isDoneCalendar ? -1 : 1;
      const aWritable = a.accessRole === 'owner' || a.accessRole === 'writer';
      const bWritable = b.accessRole === 'owner' || b.accessRole === 'writer';
      if (aWritable !== bWritable) return aWritable ? -1 : 1;
      return a.summary.localeCompare(b.summary, 'zh-Hant');
    });

    this.calendars = mapped;
    return mapped;
  }

  /**
   * 封裝帶 Bearer Token 的 fetch 請求（若權杖過期自動先嘗試靜默續期）
   * @param {string} url
   * @param {RequestInit} [options]
   * @returns {Promise<any>}
   */
  async apiRequest(url, options = {}) {
    if (!this.isConnected() && this.hasSavedSession()) {
      await this.silentRefresh();
    }
    if (!this.isConnected()) {
      throw new Error('Google 日曆登入已逾時，請點右上角重新連結');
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
        this.clearToken(false);
      }
      throw new Error(data?.error?.message || `Google Calendar API 錯誤 (${res.status})`);
    }
    return data;
  }

  /**
   * 取得（或自動建立）名為「已完成」的 Google 日曆 ID
   * @param {boolean} [createIfMissing=true]
   * @returns {Promise<string | null>}
   */
  async getOrCreateDoneCalendarId(createIfMissing = true) {
    if (this.doneCalendarId) return this.doneCalendarId;
    const calendars = await this.listCalendars(true);
    const found = calendars.find((cal) => cal.isDoneCalendar);
    if (found?.id) {
      this.doneCalendarId = found.id;
      return found.id;
    }
    if (!createIfMissing) return null;

    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const created = await this.apiRequest(`${GCAL_API_ROOT}/calendars`, {
      method: 'POST',
      body: JSON.stringify({
        summary: GCAL_DONE_CALENDAR_NAME,
        timeZone,
      }),
    });
    if (created?.id) {
      this.doneCalendarId = created.id;
      this.calendars = [];
      return created.id;
    }
    throw new Error('無法建立「已完成」日曆');
  }

  /**
   * 將既有活動從來源日曆移動到目標日曆
   * @param {string} eventId
   * @param {string} sourceCalendarId
   * @param {string} destCalendarId
   * @returns {Promise<string>}
   */
  async moveEventToCalendar(eventId, sourceCalendarId, destCalendarId) {
    if (sourceCalendarId === destCalendarId) return eventId;
    const url =
      `${GCAL_API_ROOT}/calendars/${encodeURIComponent(sourceCalendarId)}` +
      `/events/${encodeURIComponent(eventId)}/move?destination=${encodeURIComponent(destCalendarId)}`;
    const moved = await this.apiRequest(url, { method: 'POST' });
    return moved?.id || eventId;
  }

  /**
   * 從單一日曆拉取指定日期的具時間區間行程與全天行程
   * @param {string} calendarId
   * @param {string} dateStr
   * @param {boolean} isFromDoneCalendar
   * @param {string} [calendarColor='']
   * @param {string} [calendarSummary='']
   * @returns {Promise<{ timed: GCalSimpleEvent[], allDay: Array<{ id: string, title: string, color: string, calendarSummary: string }> }>}
   */
  async listCalendarDayEvents(
    calendarId,
    dateStr,
    isFromDoneCalendar,
    calendarColor = '',
    calendarSummary = ''
  ) {
    const startOfDay = new Date(`${dateStr}T00:00:00`);
    const endOfDay = new Date(`${dateStr}T23:59:59`);

    const params = new URLSearchParams({
      timeMin: startOfDay.toISOString(),
      timeMax: endOfDay.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '50',
    });

    const url = `${GCAL_API_ROOT}/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`;
    const data = await this.apiRequest(url);
    const items = Array.isArray(data?.items) ? data.items : [];

    /** @type {GCalSimpleEvent[]} */
    const timed = [];
    /** @type {Array<{ id: string, title: string, color: string, calendarSummary: string }>} */
    const allDay = [];

    for (const item of items) {
      if (item.status === 'cancelled') continue;

      if (item.start?.date && item.end?.date) {
        if (item.start.date <= dateStr && dateStr < item.end.date) {
          allDay.push({
            id: `${calendarId}:${item.id}`,
            title: item.summary || '（無標題全天行程）',
            color: calendarColor || '#38bdf8',
            calendarSummary,
          });
        }
        continue;
      }

      if (!item.start?.dateTime || !item.end?.dateTime) continue;

      const s = new Date(item.start.dateTime);
      const e = new Date(item.end.dateTime);
      const startTime = `${String(s.getHours()).padStart(2, '0')}:${String(s.getMinutes()).padStart(2, '0')}`;
      const endTime = `${String(e.getHours()).padStart(2, '0')}:${String(e.getMinutes()).padStart(2, '0')}`;
      const diffMins = Math.max(5, Math.round((e.getTime() - s.getTime()) / 60000));

      timed.push({
        gcalEventId: item.id,
        title: item.summary || '（無標題行程）',
        startTime,
        endTime,
        minutes: diffMins,
        description: typeof item.description === 'string' ? item.description : '',
        htmlLink: typeof item.htmlLink === 'string' ? item.htmlLink : '',
        eventType: typeof item.eventType === 'string' ? item.eventType : 'default',
        gcalColorId: typeof item.colorId === 'string' ? item.colorId : null,
        calendarId,
        calendarSummary,
        calendarColor,
        isFromDoneCalendar,
      });
    }
    return { timed, allDay };
  }

  /**
   * 取得目前啟用同步的目標日曆清單
   * @returns {Promise<GCalCalendarInfo[]>}
   */
  async getTargetCalendars() {
    const calendars = await this.listCalendars(false);
    const savedSelected = this.getSelectedCalendarIds();
    return savedSelected
      ? calendars.filter((c) => savedSelected.includes(c.id))
      : calendars.filter((c) => c.selected || c.primary || c.isDoneCalendar);
  }

  /**
   * 取得指定日期的所有具時間區間的行程（合併所有已勾選日曆與「已完成」日曆），並同步記錄當日全天行程
   * @param {string} dateStr - YYYY-MM-DD
   * @returns {Promise<GCalSimpleEvent[]>}
   */
  async listDayEvents(dateStr) {
    /** @type {GCalCalendarInfo[]} */
    let targetCalendars = [];
    try {
      targetCalendars = await this.getTargetCalendars();
    } catch {
      // 若尚未重新授權 calendarList 權限，先優雅退回只讀取主日曆
      const fallback = await this.listCalendarDayEvents('primary', dateStr, false, '', '');
      this.lastAllDayEvents = fallback.allDay;
      return fallback.timed;
    }

    if (targetCalendars.length === 0) {
      this.lastAllDayEvents = [];
      return [];
    }

    const settled = await Promise.allSettled(
      targetCalendars.map((cal) =>
        this.listCalendarDayEvents(
          cal.id,
          dateStr,
          cal.isDoneCalendar,
          cal.backgroundColor,
          cal.summary
        )
      )
    );

    const seenTimed = new Set();
    const seenAllDay = new Set();
    /** @type {GCalSimpleEvent[]} */
    const combined = [];
    /** @type {Array<{ title: string, color: string, calendarSummary: string }>} */
    const allDayList = [];

    for (const outcome of settled) {
      if (outcome.status !== 'fulfilled') continue;
      for (const ev of outcome.value.timed) {
        const key = `${ev.calendarId}:${ev.gcalEventId}`;
        if (seenTimed.has(key)) continue;
        seenTimed.add(key);
        combined.push(ev);
      }
      for (const ad of outcome.value.allDay) {
        if (seenAllDay.has(ad.id)) continue;
        seenAllDay.add(ad.id);
        allDayList.push({
          title: ad.title,
          color: ad.color,
          calendarSummary: ad.calendarSummary,
        });
      }
    }
    combined.sort((a, b) => a.startTime.localeCompare(b.startTime));
    this.lastAllDayEvents = allDayList;
    return combined;
  }

  /**
   * 統計所有已勾選日曆中「目標推進」排定總時長（日／週／月／累計）
   * @param {string} referenceDateStr - YYYY-MM-DD
   * @param {string} [cumulativeStartStr='2026-12-07']
   * @returns {Promise<{ dayMin: number, weekMin: number, monthMin: number, totalMin: number }>}
   */
  async fetchGoalProgressStats(referenceDateStr, cumulativeStartStr = '2026-12-07') {
    const refDate = new Date(`${referenceDateStr}T12:00:00`);
    const fmtDate = (/** @type {Date} */ d) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    // 本週（週一至週日）
    const dayOfWeek = refDate.getDay(); // 0=日, 1=一...
    const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const weekStartDate = new Date(refDate);
    weekStartDate.setDate(refDate.getDate() + mondayOffset);
    const weekEndDate = new Date(weekStartDate);
    weekEndDate.setDate(weekStartDate.getDate() + 6);
    const weekStartStr = fmtDate(weekStartDate);
    const weekEndStr = fmtDate(weekEndDate);

    // 本月（1 號至月底）
    const monthStartStr = `${referenceDateStr.slice(0, 7)}-01`;
    const monthEndDate = new Date(refDate.getFullYear(), refDate.getMonth() + 1, 0);
    const monthEndStr = fmtDate(monthEndDate);

    const rangeStartStr = [cumulativeStartStr, weekStartStr, monthStartStr].sort()[0];
    const rangeEndStr = [referenceDateStr, weekEndStr, monthEndStr].sort().pop() || referenceDateStr;

    /** @type {GCalCalendarInfo[]} */
    let targetCalendars = [];
    try {
      targetCalendars = await this.getTargetCalendars();
    } catch {
      targetCalendars = [
        {
          id: 'primary',
          summary: '',
          backgroundColor: '#eab308',
          primary: true,
          selected: true,
          accessRole: 'owner',
          isDoneCalendar: false,
        },
      ];
    }

    const timeMin = new Date(`${rangeStartStr}T00:00:00`).toISOString();
    const timeMax = new Date(`${rangeEndStr}T23:59:59`).toISOString();

    const settled = await Promise.allSettled(
      targetCalendars.map(async (cal) => {
        const params = new URLSearchParams({
          timeMin,
          timeMax,
          singleEvents: 'true',
          orderBy: 'startTime',
          maxResults: '250',
        });
        const url = `${GCAL_API_ROOT}/calendars/${encodeURIComponent(cal.id)}/events?${params.toString()}`;
        const data = await this.apiRequest(url);
        const items = Array.isArray(data?.items) ? data.items : [];
        return { cal, items };
      })
    );

    let dayMin = 0;
    let weekMin = 0;
    let monthMin = 0;
    let totalMin = 0;
    const seen = new Set();

    for (const outcome of settled) {
      if (outcome.status !== 'fulfilled') continue;
      const { cal, items } = outcome.value;
      for (const item of items) {
        if (item.status === 'cancelled') continue;
        if (!item.start?.dateTime || !item.end?.dateTime) continue;

        const key = `${cal.id}:${item.id}:${item.start.dateTime}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const haystack = `${cal.summary || ''} ${item.summary || ''}`;
        if (!/目標|推進/.test(haystack)) continue;

        const s = new Date(item.start.dateTime);
        const e = new Date(item.end.dateTime);
        const mins = Math.max(0, Math.round((e.getTime() - s.getTime()) / 60000));
        if (mins <= 0) continue;

        const evDateStr = fmtDate(s);
        if (evDateStr === referenceDateStr) dayMin += mins;
        if (evDateStr >= weekStartStr && evDateStr <= weekEndStr) weekMin += mins;
        if (evDateStr >= monthStartStr && evDateStr <= monthEndStr) monthMin += mins;
        if (evDateStr >= cumulativeStartStr) totalMin += mins;
      }
    }

    return { dayMin, weekMin, monthMin, totalMin };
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
    /** @type {Record<string, any>} */
    const body = {
      summary: payload.title,
      description: payload.description ?? '',
      ...times,
    };
    if (typeof payload.colorId === 'string' && payload.colorId) {
      body.colorId = payload.colorId;
    }
    const created = await this.apiRequest(GCAL_API_BASE, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    return created.id;
  }

  /**
   * 更新 Google 日曆既有事件
   * @param {string} eventId
   * @param {GCalEventPayload} payload
   * @param {string} [calendarId='primary']
   * @returns {Promise<void>}
   */
  async updateEvent(eventId, payload, calendarId = 'primary') {
    const times = this.buildEventTimes(payload.dateStr, payload.startTime, payload.endTime);
    /** @type {Record<string, any>} */
    const body = {
      summary: payload.title,
      ...times,
    };
    if (typeof payload.description === 'string') {
      body.description = payload.description;
    }
    if (payload.colorId !== undefined) {
      body.colorId = payload.colorId;
    }
    await this.apiRequest(
      `${GCAL_API_ROOT}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      }
    );
  }

  /**
   * 刪除 Google 日曆既有事件
   * @param {string} eventId
   * @param {string} [calendarId='primary']
   * @returns {Promise<void>}
   */
  async deleteEvent(eventId, calendarId = 'primary') {
    await this.apiRequest(
      `${GCAL_API_ROOT}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      {
        method: 'DELETE',
      }
    );
  }
}

/** @type {any} */ (window).orbitGCal = new GoogleCalendarSync();
