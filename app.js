// @ts-check

/**
 * @typedef {'clock' | 'schedule'} ClockMode
 */

/**
 * @typedef {Object} OrbitTask
 * @property {string} id - 唯一識別碼
 * @property {string} gcalEventId - Google 日曆事件 ID（所有任務皆與日曆同步）
 * @property {string} title - 待辦事項名稱
 * @property {number} minutes - 預計花費分鐘數
 * @property {string} color - 標記色碼
 * @property {boolean} done - 是否已完成（本機勾選狀態）
 * @property {string} startTime - 開始時間 HH:MM
 * @property {string} endTime - 結束時間 HH:MM
 * @property {string} [description] - 任務內容／備註（與 Google 日曆說明同步）
 * @property {string | null} [gcalColorId] - Google 日曆事件顏色 ID
 * @property {string} [calendarId] - 所屬 Google 日曆 ID
 * @property {string} [htmlLink] - Google 日曆／工作原始連結
 * @property {string} [eventType] - Google 日曆事件型態
 */

/**
 * @typedef {Object} TaskMetaRecord
 * @property {boolean} done
 * @property {string} color
 * @property {string | null} [customColor]
 * @property {string | null} [origGcalColorId]
 * @property {string} [origCalendarId]
 */

/**
 * @typedef {Object} AppState
 * @property {ClockMode} mode
 * @property {OrbitTask[]} tasks
 * @property {string | null} activeTaskId
 * @property {string | null} selectedScheduleTaskId
 * @property {boolean} scheduleSelectionPinned
 * @property {boolean} scheduleEditing
 * @property {string | null} hoveredTaskId
 * @property {boolean} hideDone
 * @property {boolean} soundEnabled
 * @property {string} selectedDate
 * @property {boolean} gcalSyncing
 * @property {number} timerDurationMs
 * @property {number} timerRemainingMs
 * @property {boolean} timerRunning
 * @property {number | null} timerEndAt
 * @property {number} stopwatchElapsedMs
 * @property {boolean} stopwatchRunning
 * @property {number | null} stopwatchStartedAt
 * @property {number[]} laps
 */

const STORAGE_KEYS = {
  taskMeta: 'orbit-gcal-task-meta-v1',
  taskCache: 'orbit-gcal-task-cache-v1',
  prefs: 'orbit-timer-prefs-v1',
  colorScheme: 'orbit-color-scheme',
};

const DIAL_VIEWBOX = 540;
const DIAL_CENTER = 270;
const DIAL_PROGRESS_RADIUS = 144;
const DIAL_CIRCUMFERENCE = 2 * Math.PI * DIAL_PROGRESS_RADIUS;
const RING_DAY_RADIUS = 212;   // 外圈：白天 06:00–18:00
const RING_NIGHT_RADIUS = 164; // 內圈：晚上 18:00–06:00
const SCHEDULE_START_MIN = 360; // 一日行程時間軸起點：06:00
const SCHEDULE_END_MIN = 1440;  // 一日行程時間軸終點：00:00（午夜）
const SCHEDULE_SPAN_MIN = SCHEDULE_END_MIN - SCHEDULE_START_MIN; // 18 小時 (1080 分鐘)

/** Google 日曆官方精選 6 色（孔雀藍、鼠尾草綠、香蕉黃、橘子橘、番茄紅、葡萄紫） */
const PALETTE = ['#039be5', '#33b679', '#f6bf26', '#f4511e', '#d50000', '#8e24aa'];

/** Google 日曆官方 11 種事件 colorId 對應標準色碼 */
const GCAL_COLOR_ID_TO_HEX = /** @type {Record<string, string>} */ ({
  '1': '#7986cb',
  '2': '#33b679',
  '3': '#8e24aa',
  '4': '#e67c73',
  '5': '#f6bf26',
  '6': '#f4511e',
  '7': '#039be5',
  '8': '#616161',
  '9': '#3f51b5',
  '10': '#0b8043',
  '11': '#d50000',
});

/** 供使用者選用的 6 種 Google 日曆官方色碼反查 colorId */
const HEX_TO_GCAL_COLOR_ID = /** @type {Record<string, string>} */ ({
  '#039be5': '7',
  '#33b679': '2',
  '#f6bf26': '5',
  '#f4511e': '6',
  '#d50000': '11',
  '#8e24aa': '3',
});

/**
 * 依色碼取得對應的 Google 日曆官方 colorId
 * @param {string} hex
 * @returns {string | null}
 */
function getGcalColorIdForHex(hex) {
  const key = (hex || '').trim().toLowerCase();
  return HEX_TO_GCAL_COLOR_ID[key] || null;
}

/**
 * 設定表單內 6 色選擇器的初始選中值（未命中則全不勾選，避免僅改時間或文字時誤覆蓋原色）
 * @param {HTMLFormElement | null | undefined} formEl
 * @param {string} inputName
 * @param {OrbitTask} task
 */
function setColorPickerValue(formEl, inputName, task) {
  if (!formEl) return;
  const radios = /** @type {NodeListOf<HTMLInputElement>} */ (
    formEl.querySelectorAll(`input[name="${inputName}"]`)
  );
  radios.forEach((r) => {
    r.checked = false;
  });

  const gcalHex = task.gcalColorId ? GCAL_COLOR_ID_TO_HEX[task.gcalColorId] : '';
  const candidate = (gcalHex || task.color || '').toLowerCase();
  const matched = Array.from(radios).find((r) => r.value.toLowerCase() === candidate);
  if (matched) {
    matched.checked = true;
    formEl.dataset.initialColor = matched.value;
  } else {
    formEl.dataset.initialColor = '';
  }
}

/**
 * 取得今日本地 YYYY-MM-DD
 * @returns {string}
 */
function getTodayDateStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** @type {AppState} */
const state = {
  mode: 'schedule',
  tasks: [],
  activeTaskId: null,
  selectedScheduleTaskId: null,
  selectedScheduleSlotMin: null,
  scheduleSelectionPinned: false,
  scheduleEditing: false,
  noteExpanded: true,
  noteExpandedTaskId: null,
  hoveredTaskId: null,
  hideDone: false,
  soundEnabled: true,
  keepAwake: false,
  selectedDate: getTodayDateStr(),
  gcalSyncing: false,
};

/** @type {Record<string, TaskMetaRecord>} */
let taskMetaMap = {};

/** @type {Set<string>} 已手動關閉不再提醒的逾時任務 ID */
const dismissedOverdueIds = new Set();

/** @type {number | null} */
let toastTimer = null;

/** @type {AudioContext | null} */
let audioCtx = null;

/** @type {any} */
let wakeLockSentinel = null;

/** @type {any} */
const gcal = /** @type {any} */ (window).orbitGCal;

/**
 * 弧段拖曳調整時段狀態
 * @type {{
 *   taskId: string,
 *   pointerId: number,
 *   origStartTime: string,
 *   origEndTime: string,
 *   origStartMin: number,
 *   durationMin: number,
 *   startClientX: number,
 *   startClientY: number,
 *   lastDeg: number,
 *   accumDeltaDeg: number,
 *   moved: boolean
 * } | null}
 */
let arcDragState = null;

// DOM 參考
const dom = {
  orbitStage: /** @type {HTMLElement} */ (document.getElementById('orbitStage')),
  connectorSvg: /** @type {SVGSVGElement} */ (document.getElementById('connectorSvg')),
  clockCore: /** @type {HTMLElement} */ (document.getElementById('clockCore')),
  nextTaskBanner: /** @type {HTMLElement} */ (document.getElementById('nextTaskBanner')),
  nextTaskDot: /** @type {HTMLElement} */ (document.getElementById('nextTaskDot')),
  nextTaskLabel: /** @type {HTMLElement} */ (document.getElementById('nextTaskLabel')),
  nextTaskCountdown: /** @type {HTMLElement} */ (document.getElementById('nextTaskCountdown')),
  overdueBanner: /** @type {HTMLElement} */ (document.getElementById('overdueBanner')),
  overdueBannerText: /** @type {HTMLElement} */ (document.getElementById('overdueBannerText')),
  overdueDismissBtn: /** @type {HTMLButtonElement} */ (document.getElementById('overdueDismissBtn')),
  overdueCompleteBtn: /** @type {HTMLButtonElement} */ (document.getElementById('overdueCompleteBtn')),
  clockDial: /** @type {HTMLElement} */ (document.getElementById('clockDial')),
  dialTicks: /** @type {SVGGElement} */ (document.getElementById('dialTicks')),
  sleepZoneGroup: /** @type {SVGGElement} */ (document.getElementById('sleepZoneGroup')),
  ringLabelsGroup: /** @type {SVGGElement} */ (document.getElementById('ringLabelsGroup')),
  dialProgressFg: /** @type {SVGCircleElement} */ (document.getElementById('dialProgressFg')),
  ongoingSectorsGroup: /** @type {SVGGElement} */ (document.getElementById('ongoingSectorsGroup')),
  crossBridgeGroup: /** @type {SVGGElement} */ (document.getElementById('crossBridgeGroup')),
  dayArcsGroup: /** @type {SVGGElement} */ (document.getElementById('dayArcsGroup')),
  nightArcsGroup: /** @type {SVGGElement} */ (document.getElementById('nightArcsGroup')),
  nowRayLine: /** @type {SVGLineElement} */ (document.getElementById('nowRayLine')),
  nowMarkerTick: /** @type {SVGLineElement} */ (document.getElementById('nowMarkerTick')),
  nowBadge: /** @type {SVGGElement} */ (document.getElementById('nowBadge')),
  arcTooltip: /** @type {HTMLElement} */ (document.getElementById('arcTooltip')),

  hourHand: /** @type {SVGLineElement} */ (document.getElementById('hourHand')),
  minuteHand: /** @type {SVGLineElement} */ (document.getElementById('minuteHand')),
  secondHand: /** @type {SVGLineElement} */ (document.getElementById('secondHand')),

  dialMeta: /** @type {HTMLElement} */ (document.getElementById('dialMeta')),
  dialTime: /** @type {HTMLElement} */ (document.getElementById('dialTime')),
  dialSub: /** @type {HTMLElement} */ (document.getElementById('dialSub')),

  modeButtons: /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('.mode-switcher__btn')),

  orbitTasks: /** @type {HTMLUListElement} */ (document.getElementById('orbitTasks')),
  taskCounter: /** @type {HTMLElement} */ (document.getElementById('taskCounter')),
  quickSyncBtn: /** @type {HTMLButtonElement} */ (document.getElementById('quickSyncBtn')),
  toggleDoneFilterBtn: /** @type {HTMLButtonElement} */ (document.getElementById('toggleDoneFilterBtn')),
  clearDoneBtn: /** @type {HTMLButtonElement} */ (document.getElementById('clearDoneBtn')),

  reloadPageBtn: /** @type {HTMLButtonElement} */ (document.getElementById('reloadPageBtn')),
  gcalStatusBtn: /** @type {HTMLButtonElement} */ (document.getElementById('gcalStatusBtn')),
  gcalStatusLabel: /** @type {HTMLElement} */ (document.getElementById('gcalStatusLabel')),
  soundToggleBtn: /** @type {HTMLButtonElement} */ (document.getElementById('soundToggleBtn')),
  themeToggleBtn: /** @type {HTMLButtonElement} */ (document.getElementById('themeToggleBtn')),
  openAddTaskBtn: /** @type {HTMLButtonElement} */ (document.getElementById('openAddTaskBtn')),

  taskDialog: /** @type {HTMLDialogElement} */ (document.getElementById('taskDialog')),
  taskDialogTitle: /** @type {HTMLElement} */ (document.getElementById('taskDialogTitle')),
  taskForm: /** @type {HTMLFormElement} */ (document.getElementById('taskForm')),
  taskIdInput: /** @type {HTMLInputElement} */ (document.getElementById('taskIdInput')),
  taskTitleInput: /** @type {HTMLInputElement} */ (document.getElementById('taskTitleInput')),
  taskDescriptionInput: /** @type {HTMLTextAreaElement} */ (document.getElementById('taskDescriptionInput')),
  taskStartInput: /** @type {HTMLInputElement} */ (document.getElementById('taskStartInput')),
  taskEndInput: /** @type {HTMLInputElement} */ (document.getElementById('taskEndInput')),
  taskMinutesInput: /** @type {HTMLInputElement} */ (document.getElementById('taskMinutesInput')),
  taskSyncHint: /** @type {HTMLElement} */ (document.getElementById('taskSyncHint')),
  deleteTaskBtn: /** @type {HTMLButtonElement} */ (document.getElementById('deleteTaskBtn')),
  closeTaskDialogBtn: /** @type {HTMLButtonElement} */ (document.getElementById('closeTaskDialogBtn')),

  gcalDialog: /** @type {HTMLDialogElement} */ (document.getElementById('gcalDialog')),
  closeGcalDialogBtn: /** @type {HTMLButtonElement} */ (document.getElementById('closeGcalDialogBtn')),
  gcalStatusBox: /** @type {HTMLElement} */ (document.getElementById('gcalStatusBox')),
  gcalBadgeText: /** @type {HTMLElement} */ (document.getElementById('gcalBadgeText')),
  gcalStatusDetail: /** @type {HTMLElement} */ (document.getElementById('gcalStatusDetail')),
  gcalClientIdInput: /** @type {HTMLInputElement} */ (document.getElementById('gcalClientIdInput')),
  gcalDateInput: /** @type {HTMLInputElement} */ (document.getElementById('gcalDateInput')),
  gcalCalendarsField: /** @type {HTMLElement} */ (document.getElementById('gcalCalendarsField')),
  gcalCalendarList: /** @type {HTMLElement} */ (document.getElementById('gcalCalendarList')),
  currentOriginCode: /** @type {HTMLElement} */ (document.getElementById('currentOriginCode')),
  copyOriginBtn: /** @type {HTMLButtonElement} */ (document.getElementById('copyOriginBtn')),
  gcalConnectBtn: /** @type {HTMLButtonElement} */ (document.getElementById('gcalConnectBtn')),
  gcalSyncNowBtn: /** @type {HTMLButtonElement} */ (document.getElementById('gcalSyncNowBtn')),
  gcalDisconnectBtn: /** @type {HTMLButtonElement} */ (document.getElementById('gcalDisconnectBtn')),

  scheduleStage: /** @type {HTMLElement} */ (document.getElementById('scheduleStage')),
  scheduleConnectorSvg: /** @type {SVGSVGElement} */ (document.getElementById('scheduleConnectorSvg')),
  scheduleDateLabel: /** @type {HTMLElement} */ (document.getElementById('scheduleDateLabel')),
  schedulePrevWeekBtn: /** @type {HTMLButtonElement} */ (document.getElementById('schedulePrevWeekBtn')),
  schedulePrevDayBtn: /** @type {HTMLButtonElement} */ (document.getElementById('schedulePrevDayBtn')),
  scheduleTodayBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleTodayBtn')),
  scheduleNextDayBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleNextDayBtn')),
  scheduleNextWeekBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleNextWeekBtn')),
  scheduleAllDayList: /** @type {HTMLElement} */ (document.getElementById('scheduleAllDayList')),
  goalStatsCard: /** @type {HTMLElement} */ (document.getElementById('goalStatsCard')),
  goalStatsToggleBtn: /** @type {HTMLButtonElement} */ (document.getElementById('goalStatsToggleBtn')),
  goalStatsBody: /** @type {HTMLElement} */ (document.getElementById('goalStatsBody')),
  goalStatTodaySummary: /** @type {HTMLElement} */ (document.getElementById('goalStatTodaySummary')),
  goalStatDay: /** @type {HTMLElement} */ (document.getElementById('goalStatDay')),
  goalStatWeek: /** @type {HTMLElement} */ (document.getElementById('goalStatWeek')),
  goalStatMonth: /** @type {HTMLElement} */ (document.getElementById('goalStatMonth')),
  goalStatTotal: /** @type {HTMLElement} */ (document.getElementById('goalStatTotal')),
  scheduleAxis: /** @type {HTMLElement} */ (document.getElementById('scheduleAxis')),
  scheduleTimelineScroll: /** @type {HTMLElement} */ (document.getElementById('scheduleTimelineScroll')),
  scheduleZoomResetBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleZoomResetBtn')),
  scheduleBar: /** @type {HTMLElement} */ (document.getElementById('scheduleBar')),
  scheduleGridlines: /** @type {HTMLElement} */ (document.getElementById('scheduleGridlines')),
  scheduleBlocks: /** @type {HTMLElement} */ (document.getElementById('scheduleBlocks')),
  scheduleNowLine: /** @type {HTMLElement} */ (document.getElementById('scheduleNowLine')),
  scheduleDetailCard: /** @type {HTMLElement} */ (document.getElementById('scheduleDetailCard')),
  scheduleBackToNowBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleBackToNowBtn')),
  scheduleDetailContent: /** @type {HTMLElement} */ (document.getElementById('scheduleDetailContent')),
  scheduleClockSvg: /** @type {SVGSVGElement} */ (document.getElementById('scheduleClockSvg')),
  scheduleDetailView: /** @type {HTMLElement} */ (document.getElementById('scheduleDetailView')),
  scheduleDetailBadges: /** @type {HTMLElement} */ (document.getElementById('scheduleDetailBadges')),
  scheduleDetailTitleBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleDetailTitleBtn')),
  scheduleDetailTitle: /** @type {HTMLElement} */ (document.getElementById('scheduleDetailTitle')),
  scheduleDetailTimeBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleDetailTimeBtn')),
  scheduleDetailTime: /** @type {HTMLElement} */ (document.getElementById('scheduleDetailTime')),
  scheduleDetailRemaining: /** @type {HTMLElement} */ (document.getElementById('scheduleDetailRemaining')),
  scheduleNoteBox: /** @type {HTMLElement} */ (document.getElementById('scheduleNoteBox')),
  scheduleNoteToggleBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleNoteToggleBtn')),
  scheduleNoteBody: /** @type {HTMLElement} */ (document.getElementById('scheduleNoteBody')),
  scheduleNoteBtn: /** @type {HTMLElement} */ (document.getElementById('scheduleNoteBtn')),
  scheduleNoteEditBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleNoteEditBtn')),
  scheduleNoteText: /** @type {HTMLElement} */ (document.getElementById('scheduleNoteText')),
  scheduleExternalLink: /** @type {HTMLAnchorElement} */ (document.getElementById('scheduleExternalLink')),
  scheduleFocusNext: /** @type {HTMLElement | null} */ (document.getElementById('scheduleFocusNext')),
  scheduleFocusNextDot: /** @type {HTMLElement | null} */ (document.getElementById('scheduleFocusNextDot')),
  scheduleFocusNextLabel: /** @type {HTMLElement | null} */ (document.getElementById('scheduleFocusNextLabel')),
  scheduleFocusNextTitle: /** @type {HTMLElement | null} */ (document.getElementById('scheduleFocusNextTitle')),
  scheduleFocusNextDuration: /** @type {HTMLElement | null} */ (document.getElementById('scheduleFocusNextDuration')),
  scheduleInlineForm: /** @type {HTMLFormElement} */ (document.getElementById('scheduleInlineForm')),
  scheduleInlineTitle: /** @type {HTMLInputElement} */ (document.getElementById('scheduleInlineTitle')),
  scheduleInlineStart: /** @type {HTMLInputElement} */ (document.getElementById('scheduleInlineStart')),
  scheduleInlineEnd: /** @type {HTMLInputElement} */ (document.getElementById('scheduleInlineEnd')),
  scheduleInlineDesc: /** @type {HTMLTextAreaElement} */ (document.getElementById('scheduleInlineDesc')),
  scheduleInlineCancelBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleInlineCancelBtn')),
  scheduleInlineSaveBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleInlineSaveBtn')),
  scheduleInlineDeleteBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleInlineDeleteBtn')),
  scheduleDetailActions: /** @type {HTMLElement} */ (document.getElementById('scheduleDetailActions')),
  scheduleToggleDoneBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleToggleDoneBtn')),
  wakeLockToggleBtn: /** @type {HTMLButtonElement} */ (document.getElementById('wakeLockToggleBtn')),
  wakeLockLabel: /** @type {HTMLElement} */ (document.getElementById('wakeLockLabel')),
  scheduleDetailEmpty: /** @type {HTMLElement} */ (document.getElementById('scheduleDetailEmpty')),
  scheduleEmptyTitle: /** @type {HTMLElement} */ (document.getElementById('scheduleEmptyTitle')),
  scheduleEmptyDesc: /** @type {HTMLElement} */ (document.getElementById('scheduleEmptyDesc')),
  scheduleEmptyActionBtn: /** @type {HTMLButtonElement} */ (document.getElementById('scheduleEmptyActionBtn')),

  quickTimeDialog: /** @type {HTMLDialogElement} */ (document.getElementById('quickTimeDialog')),
  quickTimeForm: /** @type {HTMLFormElement} */ (document.getElementById('quickTimeForm')),
  quickTimeTaskTitle: /** @type {HTMLElement} */ (document.getElementById('quickTimeTaskTitle')),
  quickTimeStartInput: /** @type {HTMLInputElement} */ (document.getElementById('quickTimeStartInput')),
  quickTimeEndInput: /** @type {HTMLInputElement} */ (document.getElementById('quickTimeEndInput')),
  closeQuickTimeDialogBtn: /** @type {HTMLButtonElement} */ (document.getElementById('closeQuickTimeDialogBtn')),
  saveQuickTimeBtn: /** @type {HTMLButtonElement} */ (document.getElementById('saveQuickTimeBtn')),
  quickTimeDeleteBtn: /** @type {HTMLButtonElement} */ (document.getElementById('quickTimeDeleteBtn')),
  quickTimeChips: /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('.quick-time-chip')),

  toast: /** @type {HTMLElement} */ (document.getElementById('toast')),
};

const DONE_GCAL_PREFIX = '[已完成] ';
const GCAL_DONE_COLOR_ID = null; // null 代表清除自訂色，改回 Google 行事曆預設顏色

/**
 * 檢查 Google 日曆標題是否已帶有「[已完成]」標記（同時相容舊版 ✅）
 * @param {string} rawTitle
 * @returns {boolean}
 */
function hasDonePrefix(rawTitle) {
  return /^\s*(\[已完成\]|✅)\s*/.test(rawTitle || '');
}

/**
 * 去除 Google 日曆的「[已完成]」前綴與任何殘留的組合刪除線字元，100% 還原原始標題
 * @param {string} rawTitle
 * @returns {string}
 */
function stripDoneFormatting(rawTitle) {
  const withoutPrefix = (rawTitle || '').replace(/^\s*(\[已完成\]|✅)\s*/, '');
  const cleaned = withoutPrefix.replace(/\u0336/g, '').trim();
  return cleaned || (rawTitle || '').replace(/\u0336/g, '').trim();
}

/**
 * 依完成狀態組合寫回 Google 行事曆的事件標題
 * （不使用 Unicode 組合刪除線，避免中文字型在 Google 行事曆顯示方框）
 * @param {string} title
 * @param {boolean} done
 * @returns {string}
 */
function formatGcalSummary(title, done) {
  const clean = stripDoneFormatting(title);
  return done ? `${DONE_GCAL_PREFIX}${clean}` : clean;
}

/**
 * 將 HH:MM 字串轉為當天分鐘數 (0 ~ 1439)
 * @param {string | undefined} timeStr
 * @returns {number | null}
 */
function parseTimeToMinutes(timeStr) {
  if (!timeStr || !/^\d{2}:\d{2}$/.test(timeStr)) return null;
  const [h, m] = timeStr.split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

/**
 * 將分鐘數轉換為 HH:MM（自動取 1440 餘數）
 * @param {number} totalMins
 * @returns {string}
 */
function minutesToTimeStr(totalMins) {
  const normalized = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * 將螢幕指標座標轉換為相對於鐘面圓心的角度（0°=12點順時針）與 SVG 半徑
 * @param {number} clientX
 * @param {number} clientY
 * @returns {{ deg: number, radius: number }}
 */
function getPointerDialPolar(clientX, clientY) {
  const rect = dom.clockDial.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const dx = clientX - cx;
  const dy = clientY - cy;
  const scale = DIAL_VIEWBOX / rect.width;
  const radius = Math.hypot(dx, dy) * scale;
  let deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  return { deg, radius };
}

/**
 * 將鐘面角度（12點=0°，順時針遞增）轉換為 SVG 座標
 * @param {number} radius
 * @param {number} deg
 * @returns {{ x: number, y: number }}
 */
function polarToCartesian(radius, deg) {
  const rad = (deg * Math.PI) / 180;
  return {
    x: DIAL_CENTER + radius * Math.sin(rad),
    y: DIAL_CENTER - radius * Math.cos(rad),
  };
}

/**
 * 建立 SVG 圓弧路徑（順時針從 startDeg 到 endDeg）
 * @param {number} radius
 * @param {number} startDeg
 * @param {number} endDeg
 * @returns {string}
 */
function describeArc(radius, startDeg, endDeg) {
  let sweep = endDeg - startDeg;
  if (sweep < 0) sweep += 360;
  const safeSweep = Math.max(3, Math.min(358, sweep));
  const actualEnd = startDeg + safeSweep;

  const start = polarToCartesian(radius, startDeg);
  const end = polarToCartesian(radius, actualEnd);
  const largeArcFlag = safeSweep > 180 ? 1 : 0;

  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArcFlag} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/**
 * 建立連接至時鐘圓心的 SVG 扇形路徑
 * @param {number} radius
 * @param {number} startDeg
 * @param {number} endDeg
 * @returns {string}
 */
function describeSector(radius, startDeg, endDeg) {
  let sweep = endDeg - startDeg;
  if (sweep < 0) sweep += 360;
  const safeSweep = Math.max(3, Math.min(358, sweep));
  const actualEnd = startDeg + safeSweep;

  const start = polarToCartesian(radius, startDeg);
  const end = polarToCartesian(radius, actualEnd);
  const largeArcFlag = safeSweep > 180 ? 1 : 0;

  return `M ${DIAL_CENTER} ${DIAL_CENTER} L ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArcFlag} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)} Z`;
}

/**
 * 計算兩區間交集
 * @param {number} a1
 * @param {number} a2
 * @param {number} b1
 * @param {number} b2
 * @returns {[number, number] | null}
 */
function intersectRange(a1, a2, b1, b2) {
  const start = Math.max(a1, b1);
  const end = Math.min(a2, b2);
  return end > start ? [start, end] : null;
}

/**
 * 將一個待辦的起訖時間切分為「外圈白天 (06–18)」與「內圈晚上 (18–06)」的弧段列表
 * @param {string} startTime
 * @param {string} endTime
 * @returns {Array<{ ring: 'day' | 'night', startMin: number, endMin: number }>}
 */
function splitTaskIntoDayNightSegments(startTime, endTime) {
  const s = parseTimeToMinutes(startTime);
  const e = parseTimeToMinutes(endTime);
  if (s === null || e === null || s === e) return [];

  /** @type {Array<[number, number]>} */
  const rawRanges = e > s ? [[s, e]] : [[s, 1440], [0, e]];

  /** @type {Array<{ ring: 'day' | 'night', startMin: number, endMin: number }>} */
  const segments = [];

  for (const [rStart, rEnd] of rawRanges) {
    const earlyNight = intersectRange(rStart, rEnd, 0, 360);
    if (earlyNight) {
      segments.push({ ring: 'night', startMin: earlyNight[0], endMin: earlyNight[1] });
    }
    const dayPart = intersectRange(rStart, rEnd, 360, 1080);
    if (dayPart) {
      segments.push({ ring: 'day', startMin: dayPart[0], endMin: dayPart[1] });
    }
    const lateNight = intersectRange(rStart, rEnd, 1080, 1440);
    if (lateNight) {
      segments.push({ ring: 'night', startMin: lateNight[0], endMin: lateNight[1] });
    }
  }

  return segments;
}

/**
 * 計算任務主弧段在鐘面上的錨點角度與半徑（供智慧排序與彩色連線起點使用）
 * @param {OrbitTask} task
 * @returns {{ ring: 'day' | 'night', radius: number, midDeg: number, anchorY: number } | null}
 */
function getTaskPrimaryArcAnchor(task) {
  const segments = splitTaskIntoDayNightSegments(task.startTime, task.endTime);
  if (segments.length === 0) return null;

  // 挑選時間最長的那一段作為連線主錨點
  let primary = segments[0];
  let bestLen = primary.endMin - primary.startMin;
  for (const seg of segments) {
    const len = seg.endMin - seg.startMin;
    if (len > bestLen) {
      primary = seg;
      bestLen = len;
    }
  }

  const midMin = (primary.startMin + primary.endMin) / 2;
  const midDeg = ((midMin % 720) / 720) * 360;
  const radius = primary.ring === 'day' ? RING_DAY_RADIUS : RING_NIGHT_RADIUS;
  const pt = polarToCartesian(radius, midDeg);

  return {
    ring: primary.ring,
    radius,
    midDeg,
    anchorY: pt.y,
  };
}

/**
 * @param {OrbitTask} task
 * @returns {'day' | 'night' | null}
 */
function getTaskPeriod(task) {
  const s = parseTimeToMinutes(task.startTime);
  if (s === null) return null;
  return s >= 360 && s < 1080 ? 'day' : 'night';
}

/**
 * 繪製包裹整個雙環的最外框 60 格時鐘刻度、中央 1–12 阿拉伯數字，以及白天／晚上小時數字
 */
function buildDialTicks() {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 60; i += 1) {
    const angle = (i * 6 * Math.PI) / 180;
    const isMajor = i % 5 === 0;
    const innerR = isMajor ? 253 : 259;
    const outerR = 266;

    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', String(DIAL_CENTER + innerR * Math.sin(angle)));
    line.setAttribute('y1', String(DIAL_CENTER - innerR * Math.cos(angle)));
    line.setAttribute('x2', String(DIAL_CENTER + outerR * Math.sin(angle)));
    line.setAttribute('y2', String(DIAL_CENTER - outerR * Math.cos(angle)));
    if (isMajor) {
      line.classList.add('is-major');
    }
    frag.appendChild(line);
  }
  dom.dialTicks.appendChild(frag);
  dom.dialProgressFg.style.strokeDasharray = String(DIAL_CIRCUMFERENCE);
  dom.dialProgressFg.style.strokeDashoffset = '0';

  // 外圈（白天 06–18）與內圈（晚上 18–06）的 12 小時數字
  const dayHours = ['12', '13', '14', '15', '16', '17', '06/18', '07', '08', '09', '10', '11'];
  const dayHourValues = [12, 13, 14, 15, 16, 17, 6, 7, 8, 9, 10, 11];
  const nightHours = ['00', '01', '02', '03', '04', '05', '18', '19', '20', '21', '22', '23'];
  const nightHourValues = [0, 1, 2, 3, 4, 5, 18, 19, 20, 21, 22, 23];

  const labelsFrag = document.createDocumentFragment();

  for (let i = 0; i < 12; i += 1) {
    const deg = i * 30;

    // 外圈白天小時數字
    const dLabelPos = polarToCartesian(236, deg);
    const dayLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    dayLabel.setAttribute('x', dLabelPos.x.toFixed(2));
    dayLabel.setAttribute('y', dLabelPos.y.toFixed(2));
    dayLabel.setAttribute('text-anchor', 'middle');
    dayLabel.classList.add('ring-label--day');
    if (i === 6) dayLabel.classList.add('is-dual');
    dayLabel.dataset.hour = String(dayHourValues[i]);
    dayLabel.textContent = dayHours[i];
    labelsFrag.appendChild(dayLabel);

    // 內圈晚上小時數字
    const nLabelPos = polarToCartesian(188, deg);
    const nightLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    nightLabel.setAttribute('x', nLabelPos.x.toFixed(2));
    nightLabel.setAttribute('y', nLabelPos.y.toFixed(2));
    nightLabel.setAttribute('text-anchor', 'middle');
    nightLabel.classList.add('ring-label--night');
    nightLabel.dataset.hour = String(nightHourValues[i]);
    nightLabel.textContent = nightHours[i];
    labelsFrag.appendChild(nightLabel);
  }

  dom.ringLabelsGroup.appendChild(labelsFrag);

  // 繪製內圈睡眠時段（晚上 23:00 = 330° 至 早上 06:00 = 180°，共 7 小時 210°）
  buildSleepZone();
}

/**
 * 在內圈晚上環繪製 23:00–06:00 睡眠區間弧段與 ☾ 睡眠標示
 */
function buildSleepZone() {
  if (!dom.sleepZoneGroup) return;
  dom.sleepZoneGroup.innerHTML = '';

  const sleepPathD = describeArc(RING_NIGHT_RADIUS, 330, 180);

  const baseArc = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  baseArc.setAttribute('d', sleepPathD);
  baseArc.classList.add('sleep-arc');

  const dashArc = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  dashArc.setAttribute('d', sleepPathD);
  dashArc.classList.add('sleep-arc-dash');

  // 於 02:30（75°）放置水平正向「☾ 睡眠」小徽章
  const badgePos = polarToCartesian(RING_NIGHT_RADIUS, 75);
  const badgeGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  badgeGroup.setAttribute('transform', `translate(${badgePos.x.toFixed(2)}, ${badgePos.y.toFixed(2)})`);

  const badgeBg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  badgeBg.classList.add('sleep-badge-bg');
  badgeBg.setAttribute('x', '-21');
  badgeBg.setAttribute('y', '-8.5');
  badgeBg.setAttribute('width', '42');
  badgeBg.setAttribute('height', '17');
  badgeBg.setAttribute('rx', '8.5');

  const badgeText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  badgeText.classList.add('sleep-badge-text');
  badgeText.setAttribute('x', '0');
  badgeText.setAttribute('y', '3');
  badgeText.setAttribute('text-anchor', 'middle');
  badgeText.textContent = '☾ 睡眠';

  badgeGroup.append(badgeBg, badgeText);
  dom.sleepZoneGroup.append(baseArc, dashArc, badgeGroup);
}

/**
 * 同步更新「卡片、弧段、連線」三方高亮狀態
 * @param {string | null} taskId
 */
function setHighlightedTask(taskId) {
  state.hoveredTaskId = taskId;
  const activeId = state.activeTaskId;

  dom.orbitTasks.querySelectorAll('.task-card').forEach((el) => {
    const id = /** @type {HTMLElement} */ (el).dataset.taskId;
    el.classList.toggle('is-highlighted', Boolean(taskId && id === taskId));
  });

  document.querySelectorAll('.schedule-arc').forEach((el) => {
    const id = /** @type {SVGElement} */ (el).dataset.taskId;
    el.classList.toggle('is-highlighted', Boolean(taskId && id === taskId));
  });

  document.querySelectorAll('.cross-bridge-line').forEach((el) => {
    const id = /** @type {SVGElement} */ (el).dataset.taskId;
    const shouldHighlight = Boolean((taskId && id === taskId) || (activeId && id === activeId));
    el.classList.toggle('is-highlighted', shouldHighlight);
  });

  dom.connectorSvg.querySelectorAll('.connector-group').forEach((el) => {
    const id = /** @type {SVGGElement} */ (el).dataset.taskId;
    const shouldHighlight = Boolean((taskId && id === taskId) || (activeId && id === activeId));
    el.classList.toggle('is-highlighted', shouldHighlight);
  });
}

/**
 * 渲染外圈（白天）與內圈（晚上）的工作時間彩色弧段
 */
function renderScheduleRings() {
  dom.crossBridgeGroup.innerHTML = '';
  dom.dayArcsGroup.innerHTML = '';
  dom.nightArcsGroup.innerHTML = '';
  renderOngoingSectors();

  const visibleTasks = state.hideDone
    ? state.tasks.filter((t) => !t.done)
    : state.tasks;

  for (const task of visibleTasks) {
    if (!task.startTime || !task.endTime) continue;
    const segments = splitTaskIntoDayNightSegments(task.startTime, task.endTime);

    // 若任務跨越白天與晚上交界（18:00 或 06:00），繪製外圈↔內圈的同色橋接連線
    const crossesEvening =
      segments.some((s) => s.ring === 'day' && s.endMin === 1080) &&
      segments.some((s) => s.ring === 'night' && s.startMin === 1080);
    const crossesMorning =
      segments.some((s) => s.ring === 'night' && s.endMin === 360) &&
      segments.some((s) => s.ring === 'day' && s.startMin === 360);

    if (crossesEvening || crossesMorning) {
      // 06:00 與 18:00 皆位於鐘面 180°（正下方）
      const outerPt = polarToCartesian(RING_DAY_RADIUS, 180);
      const innerPt = polarToCartesian(RING_NIGHT_RADIUS, 180);
      const bridge = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      bridge.classList.add('cross-bridge-line');
      if (task.done) bridge.classList.add('is-done');
      if (task.id === state.activeTaskId || task.id === state.hoveredTaskId) {
        bridge.classList.add('is-highlighted');
      }
      bridge.dataset.taskId = task.id;
      bridge.setAttribute('x1', outerPt.x.toFixed(2));
      bridge.setAttribute('y1', outerPt.y.toFixed(2));
      bridge.setAttribute('x2', innerPt.x.toFixed(2));
      bridge.setAttribute('y2', innerPt.y.toFixed(2));
      bridge.setAttribute('stroke', task.color);
      bridge.style.color = task.color;
      dom.crossBridgeGroup.appendChild(bridge);
    }

    for (const seg of segments) {
      const startDeg = ((seg.startMin % 720) / 720) * 360;
      const endDeg = ((seg.endMin % 720) / 720) * 360;
      const isDay = seg.ring === 'day';
      const radius = isDay ? RING_DAY_RADIUS : RING_NIGHT_RADIUS;
      const strokeWidth = isDay ? 14 : 12;

      const arcD = describeArc(radius, startDeg, endDeg);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', arcD);
      path.setAttribute('stroke', task.color);
      path.setAttribute('stroke-width', String(strokeWidth));
      path.classList.add('schedule-arc');
      if (task.done) path.classList.add('is-done');
      if (task.id === state.activeTaskId) path.classList.add('is-active');
      if (arcDragState && arcDragState.taskId === task.id && arcDragState.moved) {
        path.classList.add('is-dragging');
      }
      path.dataset.taskId = task.id;
      path.style.color = task.color;

      // 透明加寬觸控熱區（28px 寬），讓手機與 iPad 手指輕鬆抓準拖曳
      const hitPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      hitPath.setAttribute('d', arcD);
      hitPath.classList.add('schedule-arc-hit');
      if (arcDragState && arcDragState.taskId === task.id && arcDragState.moved) {
        hitPath.classList.add('is-dragging');
      }

      const labelText = `${isDay ? '白天' : '晚上'} ${task.startTime}–${task.endTime} · ${task.title}（可拖曳調整）`;
      hitPath.setAttribute('aria-label', labelText);

      const handleEnter = () => {
        if (arcDragState) return;
        dom.arcTooltip.textContent = labelText;
        dom.arcTooltip.hidden = false;
        setHighlightedTask(task.id);
      };
      const handleLeave = () => {
        if (arcDragState) return;
        dom.arcTooltip.hidden = true;
        setHighlightedTask(null);
      };
      const handlePointerDown = (/** @type {PointerEvent} */ e) => {
        e.stopPropagation();
        e.preventDefault();
        startArcDrag(e, task);
      };

      hitPath.addEventListener('mouseenter', handleEnter);
      hitPath.addEventListener('mouseleave', handleLeave);
      hitPath.addEventListener('pointerdown', handlePointerDown);

      if (isDay) {
        dom.dayArcsGroup.append(path, hitPath);
      } else {
        dom.nightArcsGroup.append(path, hitPath);
      }
    }
  }
}

/**
 * 開始拖曳雙環上的任務時間弧段（支援 15 分鐘吸附與跨日夜雙環切換）
 * @param {PointerEvent} event
 * @param {OrbitTask} task
 */
function startArcDrag(event, task) {
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  const origStartMin = parseTimeToMinutes(task.startTime);
  const origEndMin = parseTimeToMinutes(task.endTime);
  if (origStartMin === null || origEndMin === null) return;

  const durationMin = origEndMin > origStartMin
    ? origEndMin - origStartMin
    : 1440 - origStartMin + origEndMin;
  const polar = getPointerDialPolar(event.clientX, event.clientY);

  arcDragState = {
    taskId: task.id,
    pointerId: event.pointerId,
    origStartTime: task.startTime,
    origEndTime: task.endTime,
    origStartMin,
    durationMin,
    startClientX: event.clientX,
    startClientY: event.clientY,
    lastDeg: polar.deg,
    accumDeltaDeg: 0,
    moved: false,
  };

  dom.clockCore.classList.add('is-dragging-arc');
  window.addEventListener('pointermove', onArcDragMove, { passive: false });
  window.addEventListener('pointerup', onArcDragEnd);
  window.addEventListener('pointercancel', onArcDragEnd);
}

/**
 * @param {PointerEvent} event
 */
function onArcDragMove(event) {
  if (!arcDragState || event.pointerId !== arcDragState.pointerId) return;
  const task = state.tasks.find((t) => t.id === arcDragState?.taskId);
  if (!task) return;

  const dist = Math.hypot(
    event.clientX - arcDragState.startClientX,
    event.clientY - arcDragState.startClientY
  );
  if (!arcDragState.moved && dist < 5) return;
  arcDragState.moved = true;

  const polar = getPointerDialPolar(event.clientX, event.clientY);
  let stepDeg = polar.deg - arcDragState.lastDeg;
  if (stepDeg > 180) stepDeg -= 360;
  if (stepDeg < -180) stepDeg += 360;
  arcDragState.lastDeg = polar.deg;
  arcDragState.accumDeltaDeg += stepDeg;

  // 以 15 分鐘為一格吸附對齊
  const rawDeltaMin = (arcDragState.accumDeltaDeg / 360) * 720;
  const snappedDeltaMin = Math.round(rawDeltaMin / 15) * 15;
  let newStartMin = ((arcDragState.origStartMin + snappedDeltaMin) % 1440 + 1440) % 1440;

  // 依據指標所在半徑支援外圈（白天 06–18）與內圈（晚上 18–06）自由切換
  const pointerInDayRing = polar.radius > 188;
  const startIsDay = newStartMin >= 360 && newStartMin < 1080;
  if (pointerInDayRing && !startIsDay) {
    newStartMin = (newStartMin + 720) % 1440;
  } else if (!pointerInDayRing && startIsDay) {
    newStartMin = (newStartMin + 720) % 1440;
  }

  const newStartTime = minutesToTimeStr(newStartMin);
  const newEndTime = minutesToTimeStr(newStartMin + arcDragState.durationMin);

  if (task.startTime !== newStartTime || task.endTime !== newEndTime) {
    task.startTime = newStartTime;
    task.endTime = newEndTime;
    renderTasks();
    updateClockDisplay();
  }

  setHighlightedTask(task.id);
  const periodLabel = newStartMin >= 360 && newStartMin < 1080 ? '白天' : '晚上';
  dom.arcTooltip.textContent = `拖曳調整中：${periodLabel} ${newStartTime}–${newEndTime} · ${task.title}`;
  dom.arcTooltip.hidden = false;
}

/**
 * @param {PointerEvent} event
 */
async function onArcDragEnd(event) {
  if (!arcDragState || event.pointerId !== arcDragState.pointerId) return;

  dom.clockCore.classList.remove('is-dragging-arc');
  window.removeEventListener('pointermove', onArcDragMove);
  window.removeEventListener('pointerup', onArcDragEnd);
  window.removeEventListener('pointercancel', onArcDragEnd);

  const finishedDrag = arcDragState;
  arcDragState = null;
  dom.arcTooltip.hidden = true;
  setHighlightedTask(null);

  const task = state.tasks.find((t) => t.id === finishedDrag.taskId);
  if (!task) return;

  // 若僅輕點未拖動，保留原本「載入至中央計時器」行為
  if (!finishedDrag.moved) {
    selectTaskForClock(task.id);
    return;
  }

  renderTasks();

  // 若起訖時間沒變則不需呼叫 API
  if (task.startTime === finishedDrag.origStartTime && task.endTime === finishedDrag.origEndTime) {
    return;
  }

  if (gcal?.isConnected() && task.gcalEventId) {
    try {
      await gcal.updateEvent(task.gcalEventId, {
        title: formatGcalSummary(task.title, task.done),
        dateStr: state.selectedDate,
        startTime: task.startTime,
        endTime: task.endTime,
      });
      showToast(`已調整「${task.title}」為 ${task.startTime}–${task.endTime} 並同步至 Google 日曆`);
    } catch (/** @type {any} */ err) {
      // 同步失敗時還原原時段，維持與 Google 日曆一致
      task.startTime = finishedDrag.origStartTime;
      task.endTime = finishedDrag.origEndTime;
      renderTasks();
      updateClockDisplay();
      showToast(`時段更新失敗：${err?.message || '未知錯誤'}`);
    }
  }
}

/**
 * 繪製「雙環時間弧段 ↔ 待辦卡片」的彩色引導連線（支援桌面環繞與手機／窄螢幕側邊通道）
 */
function renderConnectors() {
  dom.connectorSvg.innerHTML = '';

  const stageRect = dom.orbitStage.getBoundingClientRect();
  const dialRect = dom.clockDial.getBoundingClientRect();
  if (stageRect.width === 0 || dialRect.width === 0) return;

  const scale = dialRect.width / DIAL_VIEWBOX;
  const dialOffsetX = dialRect.left - stageRect.left;
  const dialOffsetY = dialRect.top - stageRect.top;
  const dialCenterX = dialOffsetX + DIAL_CENTER * scale;

  dom.connectorSvg.setAttribute('viewBox', `0 0 ${stageRect.width} ${stageRect.height}`);

  const isDesktopOrbit = window.matchMedia('(min-width: 1024px) and (min-height: 700px)').matches;
  const visibleTasks = state.hideDone
    ? state.tasks.filter((t) => !t.done)
    : state.tasks;

  let leftLaneCount = 0;
  let rightLaneCount = 0;

  for (const task of visibleTasks) {
    const cardEl = /** @type {HTMLElement | null} */ (
      dom.orbitTasks.querySelector(`.task-card[data-task-id="${CSS.escape(task.id)}"]`)
    );
    const anchor = getTaskPrimaryArcAnchor(task);
    if (!cardEl || !anchor) continue;

    const cardRect = cardEl.getBoundingClientRect();

    // 1. 弧段起點（位於白天環外緣或晚上環中心，換算至 stage 座標）
    const ringRadius = anchor.ring === 'day' ? RING_DAY_RADIUS + 4 : RING_NIGHT_RADIUS;
    const arcPt = polarToCartesian(ringRadius, anchor.midDeg);
    const x1 = dialOffsetX + arcPt.x * scale;
    const y1 = dialOffsetY + arcPt.y * scale;

    let x2 = 0;
    let y2 = 0;
    let dAttr = '';

    if (isDesktopOrbit) {
      // 桌面寬螢幕：嚴格 90° 直角折線（水平出弧 → 垂直對齊 → 水平接卡片內緣）
      const isCardRight = cardRect.left + cardRect.width / 2 >= dialCenterX;
      const laneIdx = isCardRight ? rightLaneCount++ : leftLaneCount++;
      x2 = (isCardRight ? cardRect.left : cardRect.right) - stageRect.left;
      y2 = cardRect.top + cardRect.height / 2 - stageRect.top;

      const laneShift = 18 + (laneIdx % 5) * 7;
      const elbowX = isCardRight
        ? Math.max(x1 + 10, x2 - laneShift)
        : Math.min(x1 - 10, x2 + laneShift);

      dAttr = `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${elbowX.toFixed(1)} ${y1.toFixed(1)} L ${elbowX.toFixed(1)} ${y2.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    } else {
      // 手機／iPad 兩欄單屏模式：嚴格 90° 直角折線（左欄走左側通道、右欄走右側通道）
      const useRightLane = cardRect.left + cardRect.width / 2 >= dialCenterX;
      const laneIdx = useRightLane ? rightLaneCount++ : leftLaneCount++;
      const laneOffset = 4 + (laneIdx % 4) * 4;
      const gutterX = useRightLane
        ? Math.max(cardRect.right - stageRect.left + 6, stageRect.width - laneOffset)
        : Math.min(cardRect.left - stageRect.left - 6, laneOffset);

      x2 = (useRightLane ? cardRect.right : cardRect.left) - stageRect.left;
      y2 = cardRect.top + cardRect.height / 2 - stageRect.top;

      dAttr = `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${gutterX.toFixed(1)} ${y1.toFixed(1)} L ${gutterX.toFixed(1)} ${y2.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    }

    const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    group.classList.add('connector-group');
    group.dataset.taskId = task.id;
    group.dataset.period = anchor.ring;
    group.style.color = task.color;
    if (task.done) group.classList.add('is-done');
    if (isTaskOngoing(task)) group.classList.add('is-ongoing');
    if (task.id === state.activeTaskId || task.id === state.hoveredTaskId) {
      group.classList.add('is-highlighted');
    }

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.classList.add('connector-path');
    path.setAttribute('stroke', task.color);
    path.setAttribute('d', dAttr);

    const startDot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    startDot.classList.add('connector-dot');
    startDot.setAttribute('cx', x1.toFixed(1));
    startDot.setAttribute('cy', y1.toFixed(1));
    startDot.setAttribute('r', '3.5');
    startDot.setAttribute('fill', task.color);

    const endDot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    endDot.classList.add('connector-dot');
    endDot.setAttribute('cx', x2.toFixed(1));
    endDot.setAttribute('cy', y2.toFixed(1));
    endDot.setAttribute('r', '3.5');
    endDot.setAttribute('fill', task.color);

    group.append(path, startDot, endDot);
    dom.connectorSvg.appendChild(group);
  }
}

/**
 * 取得今天下一個尚未開始（且未完成）的任務及其倒數秒數
 * @param {Date} now
 * @returns {{ task: OrbitTask, diffSec: number } | null}
 */
function getNextUpcomingTask(now) {
  if (state.selectedDate !== getTodayDateStr()) return null;
  const nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();

  /** @type {{ task: OrbitTask, diffSec: number } | null} */
  let best = null;
  for (const task of state.tasks) {
    if (task.done) continue;
    const startMin = parseTimeToMinutes(task.startTime);
    if (startMin === null) continue;
    const startSec = startMin * 60;
    if (startSec > nowSec) {
      const diff = startSec - nowSec;
      if (!best || diff < best.diffSec) {
        best = { task, diffSec: diff };
      }
    }
  }
  return best;
}

/**
 * 更新圖形正上方的「距離下一個任務開始倒數」膠囊
 * @param {Date} now
 */
function renderNextTaskBanner(now) {
  const next = getNextUpcomingTask(now);
  if (!next) {
    if (!dom.nextTaskBanner.hidden) {
      dom.nextTaskBanner.hidden = true;
      window.requestAnimationFrame(renderConnectors);
    }
    return;
  }

  const hh = Math.floor(next.diffSec / 3600);
  const mm = Math.floor((next.diffSec % 3600) / 60);
  const ss = next.diffSec % 60;
  const countdownText = `${String(hh).padStart(2, '0')} 時 ${String(mm).padStart(2, '0')} 分 ${String(ss).padStart(2, '0')} 秒`;

  dom.nextTaskDot.style.backgroundColor = next.task.color;
  dom.nextTaskLabel.textContent = `距「${next.task.title}」開始`;
  dom.nextTaskCountdown.textContent = countdownText;

  const wasHidden = dom.nextTaskBanner.hidden;
  dom.nextTaskBanner.hidden = false;
  if (wasHidden) {
    window.requestAnimationFrame(renderConnectors);
  }
}

/**
 * 更新現在時刻在日夜雙環上的精巧 NOW 紅標位置，並同步更新日夜明暗聚焦與上方下個任務倒數
 */
function updateNowMarker() {
  const now = new Date();
  const totalMins = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  const isDay = totalMins >= 360 && totalMins < 1080;

  // 白天時壓暗內圈（晚上），晚上時壓暗外圈（白天）
  const nextPeriod = isDay ? 'day' : 'night';
  if (dom.clockCore.dataset.period !== nextPeriod) {
    dom.clockCore.dataset.period = nextPeriod;
  }
  if (dom.orbitStage.dataset.period !== nextPeriod) {
    dom.orbitStage.dataset.period = nextPeriod;
  }

  const radius = isDay ? RING_DAY_RADIUS : RING_NIGHT_RADIUS;
  const deg = ((totalMins % 720) / 720) * 360;

  // 從時針針頭（半徑 84）延伸出一條虛線指向外圈或內圈的 NOW 位置
  const rayStart = polarToCartesian(84, deg);
  const rayEnd = polarToCartesian(radius - 12, deg);
  dom.nowRayLine.setAttribute('x1', rayStart.x.toFixed(2));
  dom.nowRayLine.setAttribute('y1', rayStart.y.toFixed(2));
  dom.nowRayLine.setAttribute('x2', rayEnd.x.toFixed(2));
  dom.nowRayLine.setAttribute('y2', rayEnd.y.toFixed(2));

  // 橫跨該環寬度的紅色精準時刻指針線
  const tickIn = polarToCartesian(radius - 9, deg);
  const tickOut = polarToCartesian(radius + 9, deg);
  dom.nowMarkerTick.setAttribute('x1', tickIn.x.toFixed(2));
  dom.nowMarkerTick.setAttribute('y1', tickIn.y.toFixed(2));
  dom.nowMarkerTick.setAttribute('x2', tickOut.x.toFixed(2));
  dom.nowMarkerTick.setAttribute('y2', tickOut.y.toFixed(2));

  // NOW 精巧紅色膠囊維持單行正向可讀，不遮擋環上文字
  const badgePos = polarToCartesian(radius, deg);
  dom.nowBadge.setAttribute('transform', `translate(${badgePos.x.toFixed(2)}, ${badgePos.y.toFixed(2)})`);

  // 高亮時針目前對應的小時數字（放大為兩倍且呈現純白色）
  const currentHourStr = String(now.getHours());
  dom.ringLabelsGroup.querySelectorAll('text').forEach((el) => {
    const isCurrent = /** @type {SVGTextElement} */ (el).dataset.hour === currentHourStr;
    el.classList.toggle('is-current-hour', isCurrent);
  });

  // 更新上方「距下一個任務開始」倒數膠囊與進行中任務連線加粗
  renderNextTaskBanner(now);
  updateOngoingConnectors(now);
}

/**
 * 判斷現在時間是否落在該任務的起訖時間內（不論是否已完成）
 * @param {OrbitTask} task
 * @param {Date} [now=new Date()]
 * @returns {boolean}
 */
function isTaskInCurrentTimeWindow(task, now = new Date()) {
  if (state.selectedDate !== getTodayDateStr()) return false;
  const startMin = parseTimeToMinutes(task.startTime);
  const endMin = parseTimeToMinutes(task.endTime);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  const startSec = startMin * 60;
  const endSec = endMin * 60;
  return endSec > startSec
    ? nowSec >= startSec && nowSec < endSec
    : nowSec >= startSec || nowSec < endSec;
}

/**
 * 找出目前時間對應的任務：優先未完成進行中，其次為已完成但仍在目前時段內的任務
 * @param {OrbitTask[]} tasks
 * @param {Date} [now=new Date()]
 * @returns {OrbitTask | null}
 */
function findCurrentTimeTask(tasks, now = new Date()) {
  const ongoing = tasks.find((t) => isTaskOngoing(t, now));
  if (ongoing) return ongoing;
  return tasks.find((t) => isTaskInCurrentTimeWindow(t, now)) || null;
}

/**
 * 解除手動檢視，回到預設「追蹤現在時間與目前進行中任務」狀態
 */
function resetScheduleToNow() {
  exitScheduleInlineEdit();
  state.scheduleSelectionPinned = false;
  state.selectedScheduleSlotMin = null;
  if (state.selectedDate !== getTodayDateStr()) {
    state.selectedDate = getTodayDateStr();
    dom.gcalDateInput.value = state.selectedDate;
    const cached = loadCachedTasksForDate(state.selectedDate);
    if (cached) state.tasks = cached;
    updateGcalUi();
    if (gcal?.isConnected()) {
      pullFromGoogleCalendar(true);
    }
  }
  const currentTask = findCurrentTimeTask(state.tasks, new Date());
  state.selectedScheduleTaskId = currentTask ? currentTask.id : null;
  renderScheduleView();
}

/**
 * 判斷現在時間是否正好處於該任務的進行時段內（尚未完成）
 * @param {OrbitTask} task
 * @param {Date} [now=new Date()]
 * @returns {boolean}
 */
function isTaskOngoing(task, now = new Date()) {
  if (task.done) return false;
  return isTaskInCurrentTimeWindow(task, now);
}

/**
 * 繪製「正在執行中（目前時間落在該時段內，或已選取於中央執行）」任務的 1/4 透明扇形
 * @param {Date} [now=new Date()]
 */
function renderOngoingSectors(now = new Date()) {
  if (!dom.ongoingSectorsGroup) return;
  dom.ongoingSectorsGroup.innerHTML = '';

  const activeTasks = state.tasks.filter(
    (t) => !t.done && (isTaskOngoing(t, now) || t.id === state.activeTaskId)
  );

  for (const task of activeTasks) {
    if (!task.startTime || !task.endTime) continue;
    const segments = splitTaskIntoDayNightSegments(task.startTime, task.endTime);
    for (const seg of segments) {
      const startDeg = ((seg.startMin % 720) / 720) * 360;
      const endDeg = ((seg.endMin % 720) / 720) * 360;
      const radius = seg.ring === 'day' ? RING_DAY_RADIUS : RING_NIGHT_RADIUS;

      const sector = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      sector.classList.add('ongoing-sector');
      sector.setAttribute('d', describeSector(radius, startDeg, endDeg));
      sector.setAttribute('fill', task.color);
      dom.ongoingSectorsGroup.appendChild(sector);
    }
  }
}

/**
 * 即時同步進行中任務的連線加粗狀態與 1/4 透明扇形（時間一到自動顯示）
 * @param {Date} now
 */
function updateOngoingConnectors(now) {
  let ongoingSignature = '';
  dom.connectorSvg.querySelectorAll('.connector-group').forEach((el) => {
    const id = /** @type {SVGGElement} */ (el).dataset.taskId;
    const task = state.tasks.find((t) => t.id === id);
    const ongoing = Boolean(task && isTaskOngoing(task, now));
    el.classList.toggle('is-ongoing', ongoing);
    if (ongoing && id) ongoingSignature += `${id},`;
  });

  // 同步更新外圍任務卡片的進行中狀態（外框兩倍粗＋25% 白色底色）
  dom.orbitTasks.querySelectorAll('.task-card').forEach((el) => {
    const id = /** @type {HTMLElement} */ (el).dataset.taskId;
    const task = state.tasks.find((t) => t.id === id);
    el.classList.toggle('is-ongoing', Boolean(task && isTaskOngoing(task, now)));
  });

  const fullSig = `${ongoingSignature}|${state.activeTaskId || ''}`;
  if (dom.ongoingSectorsGroup.dataset.sig !== fullSig) {
    dom.ongoingSectorsGroup.dataset.sig = fullSig;
    renderOngoingSectors(now);
  }
}

/**
 * 判斷任務是否已超過結束時間且尚未回報完成
 * @param {OrbitTask} task
 * @returns {boolean}
 */
function isTaskOverdue(task) {
  if (task.done) return false;
  if (state.selectedDate !== getTodayDateStr()) return false;
  const startMin = parseTimeToMinutes(task.startTime);
  const endMin = parseTimeToMinutes(task.endTime);
  if (startMin === null || endMin === null || endMin <= startMin) return false;

  const now = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();
  return nowMins >= endMin;
}

/**
 * 更新圖形正上方的「逾時未回報進度」提醒橫幅
 */
function renderOverdueBanner() {
  const overdueList = state.tasks.filter(
    (t) => isTaskOverdue(t) && !dismissedOverdueIds.has(t.id)
  );
  if (overdueList.length === 0) {
    if (!dom.overdueBanner.hidden) {
      dom.overdueBanner.hidden = true;
      window.requestAnimationFrame(renderConnectors);
    }
    return;
  }

  const first = overdueList[0];
  const countPrefix = overdueList.length > 1 ? `已逾時未回報（${overdueList.length} 項）：` : '已逾時未回報：';
  dom.overdueBannerText.textContent = `${countPrefix}${first.title}（已過 ${first.endTime}）`;
  dom.overdueCompleteBtn.dataset.taskId = first.id;
  dom.overdueDismissBtn.dataset.taskId = first.id;

  const wasHidden = dom.overdueBanner.hidden;
  dom.overdueBanner.hidden = false;
  if (wasHidden) {
    window.requestAnimationFrame(renderConnectors);
  }
}

function loadPrefsAndMeta() {
  try {
    const rawMeta = localStorage.getItem(STORAGE_KEYS.taskMeta);
    if (rawMeta) {
      const parsed = JSON.parse(rawMeta);
      if (parsed && typeof parsed === 'object') {
        taskMetaMap = parsed;
      }
    }

    const rawPrefs = localStorage.getItem(STORAGE_KEYS.prefs);
    if (rawPrefs) {
      const prefs = JSON.parse(rawPrefs);
      if (prefs.mode === 'clock' || prefs.mode === 'schedule') {
        state.mode = prefs.mode;
      }
      if (typeof prefs.soundEnabled === 'boolean') {
        state.soundEnabled = prefs.soundEnabled;
      }
      if (typeof prefs.hideDone === 'boolean') {
        state.hideDone = prefs.hideDone;
      }
    }
  } catch {
    taskMetaMap = {};
  }
}

function persistTaskMeta() {
  try {
    localStorage.setItem(STORAGE_KEYS.taskMeta, JSON.stringify(taskMetaMap));
  } catch {
    // 忽略
  }
}

/**
 * 讀取指定日期的本機快取行程（重開或離線時秒開顯示）
 * @param {string} dateStr
 * @returns {OrbitTask[]}
 */
function loadCachedTasksForDate(dateStr) {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.taskCache);
    if (!raw) return [];
    const map = JSON.parse(raw);
    const list = Array.isArray(map?.[dateStr]) ? map[dateStr] : [];
    return list.map((/** @type {OrbitTask} */ t) => {
      const savedMeta = taskMetaMap[t.gcalEventId];
      return {
        ...t,
        done: savedMeta ? savedMeta.done : Boolean(t.done),
        color: savedMeta ? savedMeta.color : t.color,
      };
    });
  } catch {
    return [];
  }
}

/**
 * 儲存指定日期的行程至本機快取（最多保留近 14 天）
 * @param {string} dateStr
 * @param {OrbitTask[]} tasks
 */
function saveCachedTasksForDate(dateStr, tasks) {
  if (tasks.some((t) => t.id.startsWith('demo-'))) return;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.taskCache);
    /** @type {Record<string, OrbitTask[]>} */
    const map = raw ? JSON.parse(raw) : {};
    map[dateStr] = tasks;

    const keys = Object.keys(map).sort();
    while (keys.length > 14) {
      const oldest = keys.shift();
      if (oldest) delete map[oldest];
    }
    localStorage.setItem(STORAGE_KEYS.taskCache, JSON.stringify(map));
  } catch {
    // 忽略
  }
}

function persistPrefs() {
  try {
    localStorage.setItem(
      STORAGE_KEYS.prefs,
      JSON.stringify({
        mode: state.mode,
        soundEnabled: state.soundEnabled,
        hideDone: state.hideDone,
      })
    );
  } catch {
    // 忽略
  }
}

/**
 * @param {string} message
 */
function showToast(message) {
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    dom.toast.hidden = true;
  }, 2800);
}

function playChime() {
  if (!state.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioCtx) {
      audioCtx = new AudioCtx();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }

    const now = audioCtx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      if (!audioCtx) return;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);

      gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.85);

      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.9);
    });
  } catch {
    // 略過
  }
}

/**
 * @param {number} ms
 * @param {boolean} [showTenths=false]
 * @returns {string}
 */
function formatDuration(ms, showTenths = false) {
  const safeMs = Math.max(0, ms);
  if (showTenths) {
    const totalTenths = Math.floor(safeMs / 100);
    const tenths = totalTenths % 10;
    const totalSeconds = Math.floor(totalTenths / 10);
    const seconds = totalSeconds % 60;
    const minutes = Math.floor(totalSeconds / 60);
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
  }

  const totalSeconds = Math.ceil(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * @param {number} ratio
 */
function setDialProgress(ratio) {
  const clamped = Math.max(0, Math.min(1, ratio));
  dom.dialProgressFg.style.strokeDashoffset = String(DIAL_CIRCUMFERENCE * (1 - clamped));
}

/**
 * @returns {OrbitTask | undefined}
 */
function getActiveTask() {
  if (!state.activeTaskId) return undefined;
  return state.tasks.find((t) => t.id === state.activeTaskId);
}

/**
 * @param {ClockMode} nextMode
 */
function setMode(nextMode) {
  state.mode = nextMode;
  const isSchedule = nextMode === 'schedule';

  dom.orbitStage.hidden = isSchedule;
  dom.scheduleStage.hidden = !isSchedule;
  if (!isSchedule) {
    dom.clockCore.dataset.mode = 'clock';
  }

  dom.modeButtons.forEach((btn) => {
    const isActive = btn.dataset.mode === nextMode;
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });

  updateClockDisplay();
  persistPrefs();

  if (isSchedule) {
    renderScheduleView();
  } else {
    window.requestAnimationFrame(renderConnectors);
  }
}

function updateClockDisplay() {
  const now = new Date();
  updateScheduleNowLine(now);
  updateScheduleClockNowDot(now);

  // 未手動雙擊檢視其他任務／時段時，隨時間推進自動切換至目前時間對應的任務（或空檔）
  if (
    !state.scheduleSelectionPinned &&
    !state.scheduleEditing &&
    state.selectedDate === getTodayDateStr()
  ) {
    const currentTask = findCurrentTimeTask(state.tasks, now);
    const desiredId = currentTask ? currentTask.id : null;
    if (desiredId !== state.selectedScheduleTaskId) {
      state.selectedScheduleTaskId = desiredId;
      renderScheduleView();
    }
  }

  const selectedTask = state.tasks.find((t) => t.id === state.selectedScheduleTaskId) || null;
  if (selectedTask) {
    updateScheduleRemainingText(selectedTask, now);
  } else if (
    state.selectedScheduleSlotMin === null &&
    state.selectedDate === getTodayDateStr() &&
    (gcal?.isConnected() || state.tasks.length > 0)
  ) {
    updateScheduleFreeSlotRemaining(now);
  }
  if (dom.scheduleDetailContent && !dom.scheduleDetailContent.hidden) {
    renderFocusNextTask(selectedTask, now);
  }
  document.title = '一日行程 · Orbit Schedule';
}

/**
 * 依任務弧段在鐘面上的方位智慧分配左右側與上下順序，讓連線自然展開不交叉
 * @param {OrbitTask[]} visibleTasks
 * @returns {Map<string, { x: string, y: string }>}
 */
function computeSmartOrbitLayout(visibleTasks) {
  /** @type {Array<{ task: OrbitTask, anchorY: number }>} */
  const leftSide = [];
  /** @type {Array<{ task: OrbitTask, anchorY: number }>} */
  const rightSide = [];

  visibleTasks.forEach((task, idx) => {
    const anchor = getTaskPrimaryArcAnchor(task);
    if (anchor) {
      // 0° < midDeg < 180° 為鐘面右半部，其餘為左半部
      if (anchor.midDeg > 0 && anchor.midDeg < 180) {
        rightSide.push({ task, anchorY: anchor.anchorY });
      } else {
        leftSide.push({ task, anchorY: anchor.anchorY });
      }
    } else if (idx % 2 === 0) {
      rightSide.push({ task, anchorY: DIAL_CENTER });
    } else {
      leftSide.push({ task, anchorY: DIAL_CENTER });
    }
  });

  // 各自依鐘面垂直位置由上而下排序，避免連線打結
  leftSide.sort((a, b) => a.anchorY - b.anchorY);
  rightSide.sort((a, b) => a.anchorY - b.anchorY);

  /** @type {Map<string, { x: string, y: string }>} */
  const positions = new Map();

  /**
   * @param {Array<{ task: OrbitTask, anchorY: number }>} list
   * @param {boolean} isRight
   */
  const placeSide = (list, isRight) => {
    const count = list.length;
    const maxSpan = count <= 2 ? 26 : count === 3 ? 40 : 50;

    list.forEach((entry, i) => {
      let angleDeg = 0;
      if (count === 1) {
        // 單張卡片時，依其弧段實際上下偏向微調高度
        angleDeg = Math.max(-28, Math.min(28, ((entry.anchorY - DIAL_CENTER) / DIAL_CENTER) * 40));
      } else {
        const t = i / (count - 1);
        angleDeg = -maxSpan + t * (maxSpan * 2);
      }

      const isOuterTier = count > 4 && i % 2 === 1;
      const rx = isOuterTier ? 42 : 39.5;
      const ry = isOuterTier ? 43 : 41;
      const centerY = 47;

      const rad = (angleDeg * Math.PI) / 180;
      const dx = Math.max(35.5, rx * Math.cos(rad));
      const x = 50 + (isRight ? 1 : -1) * dx;
      const y = centerY + ry * Math.sin(rad);

      positions.set(entry.task.id, {
        x: `${x.toFixed(2)}%`,
        y: `${y.toFixed(2)}%`,
      });
    });
  };

  placeSide(leftSide, false);
  placeSide(rightSide, true);
  return positions;
}

/**
 * 渲染外圍待辦卡片、日夜雙環與彩色連線
 */
function renderTasks() {
  renderScheduleView();
}

/* ==========================================================================
   一日行程時間表視圖 (06:00 – 00:00)
   ========================================================================== */

/**
 * 依色碼亮度自動回傳高對比文字色（深色或白色）
 * @param {string} hexColor
 * @returns {string}
 */
function getContrastInkColor(hexColor) {
  const match = /^#?([0-9a-f]{6})$/i.exec(hexColor.trim());
  if (!match) return '#ffffff';
  const num = parseInt(match[1], 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? '#0f172a' : '#ffffff';
}

/**
 * 將分鐘數轉為中文易讀時長
 * @param {number} totalMinutes
 * @returns {string}
 */
function formatMinutesHuman(totalMinutes) {
  const safe = Math.max(1, Math.round(totalMinutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h > 0 && m > 0) return `${h} 小時 ${m} 分鐘`;
  if (h > 0) return `${h} 小時`;
  return `${m} 分鐘`;
}

/**
 * 建立垂直時間軸的每小時數字（06:00–00:00，6/12/18/00 較大）與整點輔助格線
 */
function buildScheduleGridlines() {
  if (dom.scheduleAxis) {
    dom.scheduleAxis.innerHTML = '';
    for (let hour = 6; hour <= 24; hour++) {
      const mins = hour * 60;
      const pct = ((mins - SCHEDULE_START_MIN) / SCHEDULE_SPAN_MIN) * 100;
      const isMajor = hour === 6 || hour === 12 || hour === 18 || hour === 24;
      const label = document.createElement('span');
      label.className = isMajor
        ? 'schedule-axis__label schedule-axis__label--major'
        : 'schedule-axis__label schedule-axis__label--minor';
      label.style.setProperty('--pos', `${pct}%`);
      label.textContent = hour === 24 ? '00' : String(hour);
      dom.scheduleAxis.appendChild(label);
    }
  }

  if (!dom.scheduleGridlines) return;
  dom.scheduleGridlines.innerHTML = '';
  for (let hour = 7; hour <= 23; hour++) {
    const mins = hour * 60;
    const pct = ((mins - SCHEDULE_START_MIN) / SCHEDULE_SPAN_MIN) * 100;
    const line = document.createElement('div');
    line.className = hour === 12 || hour === 18
      ? 'schedule-gridline schedule-gridline--major'
      : 'schedule-gridline';
    line.style.top = `${pct}%`;
    dom.scheduleGridlines.appendChild(line);
  }
}

/**
 * 將任務時間裁切至 06:00 – 00:00 視窗內
 * @param {OrbitTask} task
 * @returns {{ startMin: number, endMin: number, fullDurationMin: number } | null}
 */
function clipTaskToScheduleWindow(task) {
  const rawStart = parseTimeToMinutes(task.startTime);
  const rawEnd = parseTimeToMinutes(task.endTime);
  if (rawStart === null || rawEnd === null) return null;

  const adjustedEnd = rawEnd <= rawStart ? (rawEnd === 0 ? 1440 : rawEnd + 1440) : rawEnd;
  const fullDurationMin = Math.max(1, adjustedEnd - rawStart);
  const clippedStart = Math.max(rawStart, SCHEDULE_START_MIN);
  const clippedEnd = Math.min(adjustedEnd, SCHEDULE_END_MIN);

  if (clippedEnd <= clippedStart) return null;
  return { startMin: clippedStart, endMin: clippedEnd, fullDurationMin };
}

/**
 * 計算重疊時間塊的水平欄位分配，避免彼此遮擋
 * @param {Array<{ task: OrbitTask, startMin: number, endMin: number, fullDurationMin: number }>} items
 * @returns {Array<{ task: OrbitTask, startMin: number, endMin: number, fullDurationMin: number, col: number, colCount: number }>}
 */
function layoutOverlappingScheduleItems(items) {
  const sorted = [...items].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
  /** @type {Array<{ task: OrbitTask, startMin: number, endMin: number, fullDurationMin: number, col: number, colCount: number }>} */
  const result = [];

  let cluster = [];
  let clusterMaxEnd = -1;

  const flushCluster = () => {
    if (cluster.length === 0) return;
    /** @type {number[]} */
    const colEnds = [];
    const placed = cluster.map((item) => {
      let col = colEnds.findIndex((end) => end <= item.startMin);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(item.endMin);
      } else {
        colEnds[col] = item.endMin;
      }
      return { ...item, col, colCount: 1 };
    });
    const totalCols = Math.max(1, colEnds.length);
    placed.forEach((p) => {
      p.colCount = totalCols;
      result.push(p);
    });
    cluster = [];
    clusterMaxEnd = -1;
  };

  for (const item of sorted) {
    if (cluster.length > 0 && item.startMin >= clusterMaxEnd) {
      flushCluster();
    }
    cluster.push(item);
    clusterMaxEnd = Math.max(clusterMaxEnd, item.endMin);
  }
  flushCluster();

  return result;
}

/**
 * 更新垂直時間條上的目前時刻 NOW 指示線
 * @param {Date} [now=new Date()]
 */
function updateScheduleNowLine(now = new Date()) {
  if (!dom.scheduleNowLine) return;
  const nowMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  if (nowMin >= SCHEDULE_START_MIN && nowMin <= SCHEDULE_END_MIN) {
    const pct = ((nowMin - SCHEDULE_START_MIN) / SCHEDULE_SPAN_MIN) * 100;
    dom.scheduleNowLine.style.top = `${pct}%`;
    dom.scheduleNowLine.hidden = false;
  } else {
    dom.scheduleNowLine.hidden = true;
  }
}

/**
 * 目前時鐘外圍分鐘圓環的繪製參數（供每秒更新剩餘實心弧線）
 * @type {{
 *   task: OrbitTask,
 *   startMin: number,
 *   endAdj: number,
 *   durMin: number,
 *   radii: number[],
 *   strokeW: number,
 *   displayFullHours: number,
 *   hasPartialOuter: boolean
 * } | null}
 */
let activeClockRingState = null;

/**
 * 繪製右側詳情卡的極簡圓形 12 小時制時鐘 SVG（只顯示目前任務扇形＋外圍預排／剩餘分鐘圓環）
 * @param {OrbitTask | null} task
 */
function renderScheduleDetailClock(task) {
  const svg = dom.scheduleClockSvg;
  if (!svg) return;
  svg.innerHTML = '';
  activeClockRingState = null;

  const ns = 'http://www.w3.org/2000/svg';
  const cx = 110;
  const cy = 110;
  const dialR = 86;

  /**
   * 依 12 小時制／分鐘角度（0°=12點順時針）回傳 SVG 座標
   * @param {number} radius
   * @param {number} deg
   */
  const pt = (radius, deg) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return {
      x: cx + radius * Math.cos(rad),
      y: cy + radius * Math.sin(rad),
    };
  };

  /**
   * 建立順時針弧線 SVG path d 字串
   * @param {number} radius
   * @param {number} startDeg
   * @param {number} sweepDeg
   */
  const buildArcPath = (radius, startDeg, sweepDeg) => {
    const p1 = pt(radius, startDeg);
    const p2 = pt(radius, startDeg + sweepDeg);
    const largeArc = sweepDeg > 180 ? 1 : 0;
    return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  };

  // 1. 純淨圓形鐘面外框
  const ring = document.createElementNS(ns, 'circle');
  ring.setAttribute('class', 'schedule-clock__ring');
  ring.setAttribute('cx', String(cx));
  ring.setAttribute('cy', String(cy));
  ring.setAttribute('r', String(dialR));
  svg.appendChild(ring);

  // 2. 鐘面內任務顯示（目前任務與下一個任務之弧形色帶，不遮擋 1–12 數字，60 格刻度疊畫於上層）
  /** @type {Set<number>} */
  const activeHours = new Set();

  /**
   * @param {OrbitTask | null} t
   * @returns {{ rawStart: number, endAdjusted: number, durMin: number } | null}
   */
  const parseTaskRange = (t) => {
    if (!t) return null;
    const rawStart = parseTimeToMinutes(t.startTime);
    const rawEnd = parseTimeToMinutes(t.endTime);
    if (rawStart === null || rawEnd === null) return null;
    const endAdjusted = rawEnd <= rawStart ? (rawEnd === 0 ? 1440 : rawEnd + 1440) : rawEnd;
    const durMin = Math.max(1, endAdjusted - rawStart);
    return { rawStart, endAdjusted, durMin };
  };

  /**
   * 繪製沿時鐘邊框內側的 12 小時制任務色帶（r = dialR - 12 至 dialR - 1）
   * @param {OrbitTask} t
   * @param {number} rawStart
   * @param {number} durMin
   * @param {number} opacityScale
   */
  const appendInnerBand = (t, rawStart, durMin, opacityScale) => {
    const bandOuterR = dialR - 1;
    const bandInnerR = dialR - 12;
    const startDeg = ((rawStart % 720) / 720) * 360;
    const sweepDeg = Math.min(durMin, 720) * 0.5;
    const endDeg = startDeg + sweepDeg;

    if (sweepDeg >= 359.5) {
      const midR = (bandOuterR + bandInnerR) / 2;
      const fullRing = document.createElementNS(ns, 'circle');
      fullRing.setAttribute('class', 'schedule-clock__sector');
      fullRing.setAttribute('cx', String(cx));
      fullRing.setAttribute('cy', String(cy));
      fullRing.setAttribute('r', midR.toFixed(2));
      fullRing.setAttribute('fill', 'none');
      fullRing.setAttribute('stroke', t.color);
      fullRing.setAttribute('stroke-opacity', String(0.45 * opacityScale));
      fullRing.setAttribute('stroke-width', String(bandOuterR - bandInnerR));
      svg.appendChild(fullRing);
    } else {
      const po1 = pt(bandOuterR, startDeg);
      const po2 = pt(bandOuterR, endDeg);
      const pi2 = pt(bandInnerR, endDeg);
      const pi1 = pt(bandInnerR, startDeg);
      const largeArc = sweepDeg > 180 ? 1 : 0;
      const d = [
        `M ${po1.x.toFixed(2)} ${po1.y.toFixed(2)}`,
        `A ${bandOuterR} ${bandOuterR} 0 ${largeArc} 1 ${po2.x.toFixed(2)} ${po2.y.toFixed(2)}`,
        `L ${pi2.x.toFixed(2)} ${pi2.y.toFixed(2)}`,
        `A ${bandInnerR} ${bandInnerR} 0 ${largeArc} 0 ${pi1.x.toFixed(2)} ${pi1.y.toFixed(2)}`,
        'Z',
      ].join(' ');

      const band = document.createElementNS(ns, 'path');
      band.setAttribute('class', 'schedule-clock__sector');
      band.setAttribute('d', d);
      band.setAttribute('fill', t.color);
      band.setAttribute('fill-opacity', String(0.41 * opacityScale));
      band.setAttribute('stroke', t.color);
      band.setAttribute('stroke-opacity', String(0.62 * opacityScale));
      band.setAttribute('stroke-width', '1.6');
      band.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(band);
    }
  };

  /**
   * 依總圈數計算時鐘外環的半徑陣列與線寬
   * @param {number} totalRings
   * @returns {{ radii: number[], strokeW: number }}
   */
  const computeOuterRingLayout = (totalRings) => {
    /** @type {number[]} */
    const radii = [];
    let strokeW = 5.4;
    if (totalRings <= 1) {
      strokeW = 5.4;
      radii.push(dialR + 6.2);
    } else if (totalRings === 2) {
      strokeW = 4.8;
      radii.push(dialR + 5.8, dialR + 12.6);
    } else if (totalRings === 3) {
      strokeW = 4.05;
      radii.push(dialR + 5.2, dialR + 11.2, dialR + 17.2);
    } else {
      const minR = dialR + 4.8;
      const maxR = 107.2;
      const step = (maxR - minR) / (totalRings - 1);
      strokeW = Math.max(2.2, Math.min(3.6, step - 1.4));
      for (let i = 0; i < totalRings; i++) {
        radii.push(minR + i * step);
      }
    }
    return { radii, strokeW };
  };

  /**
   * 判斷兩個任務的分鐘外環是否重疊（剛好頭尾銜接不算重疊）
   * @param {number} startA
   * @param {number} durA
   * @param {number} startB
   * @param {number} durB
   * @returns {boolean}
   */
  const doMinuteArcsOverlap = (startA, durA, startB, durB) => {
    if (durA >= 60 || durB >= 60) return true;
    /**
     * @param {number} startMin
     * @param {number} durMin
     * @returns {Array<[number, number]>}
     */
    const expand = (startMin, durMin) => {
      const s = ((startMin % 60) + 60) % 60;
      const e = s + durMin;
      if (e <= 60) return [[s, e]];
      return [[s, 60], [0, e - 60]];
    };
    const segsA = expand(startA, durA);
    const segsB = expand(startB, durB);
    for (const [a1, a2] of segsA) {
      for (const [b1, b2] of segsB) {
        if (Math.min(a2, b2) - Math.max(a1, b1) > 0.01) return true;
      }
    }
    return false;
  };

  /**
   * 在指定 SVG 群組內繪製任務的分鐘外環（滿小時圓圈＋零頭弧線）
   * @param {SVGGElement} group
   * @param {OrbitTask} t
   * @param {number} rawStart
   * @param {number} remMin
   * @param {number} displayFullHours
   * @param {boolean} hasPartialOuter
   * @param {number[]} taskRadii
   * @param {number} strokeW
   * @param {string} opacity
   */
  const appendMinuteRings = (
    group,
    t,
    rawStart,
    remMin,
    displayFullHours,
    hasPartialOuter,
    taskRadii,
    strokeW,
    opacity
  ) => {
    for (let i = 0; i < displayFullHours; i++) {
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', String(cx));
      c.setAttribute('cy', String(cy));
      c.setAttribute('r', taskRadii[i].toFixed(2));
      c.setAttribute('fill', 'none');
      c.setAttribute('stroke', t.color);
      c.setAttribute('stroke-opacity', opacity);
      c.setAttribute('stroke-width', strokeW.toFixed(2));
      group.appendChild(c);
    }

    if (hasPartialOuter && taskRadii.length > 0) {
      const outerR = taskRadii[taskRadii.length - 1];
      const minStartDeg = (rawStart % 60) * 6;
      const minSweepDeg = remMin * 6;
      const arc = document.createElementNS(ns, 'path');
      arc.setAttribute('d', buildArcPath(outerR, minStartDeg, minSweepDeg));
      arc.setAttribute('fill', 'none');
      arc.setAttribute('stroke', t.color);
      arc.setAttribute('stroke-opacity', opacity);
      arc.setAttribute('stroke-width', strokeW.toFixed(2));
      arc.setAttribute('stroke-linecap', 'round');
      group.appendChild(arc);
    }
  };

  const nextTask = findNextTaskForFocus(task);
  const curRange = parseTaskRange(task);
  const nextRange = parseTaskRange(nextTask);

  // 2a. 內環繪製順序：先畫下一個任務（1/2 透明度），再畫目前任務，避免遮擋目前任務
  if (nextTask && nextRange) {
    appendInnerBand(nextTask, nextRange.rawStart, nextRange.durMin, 0.5);
  }
  if (task && curRange) {
    const startH12 = Math.floor(curRange.rawStart / 60) % 12 || 12;
    const endH12 = Math.floor((curRange.endAdjusted % 1440) / 60) % 12 || 12;
    activeHours.add(startH12);
    activeHours.add(endH12);
    appendInnerBand(task, curRange.rawStart, curRange.durMin, 1);
  }

  // 2b. 外環分鐘圓環：計算目前任務與下一個任務的外環圈數與配置
  const curPlan = curRange
    ? (() => {
        const displayFullHours = Math.min(Math.floor(curRange.durMin / 60), 4);
        const remMin = curRange.durMin % 60;
        const hasPartialOuter = remMin > 0;
        return {
          displayFullHours,
          remMin,
          hasPartialOuter,
          ringCount: Math.max(1, displayFullHours + (hasPartialOuter ? 1 : 0)),
        };
      })()
    : null;

  const overlaps =
    curRange && nextRange
      ? doMinuteArcsOverlap(curRange.rawStart, curRange.durMin, nextRange.rawStart, nextRange.durMin)
      : false;

  const nextPlan = nextRange
    ? (() => {
        let displayFullHours = Math.min(Math.floor(nextRange.durMin / 60), 4);
        const remMin = nextRange.durMin % 60;
        let hasPartialOuter = remMin > 0;
        if (curPlan && overlaps) {
          const maxNextRings = Math.max(1, 5 - curPlan.ringCount);
          if (maxNextRings === 1) {
            if (displayFullHours >= 1) {
              hasPartialOuter = false;
              displayFullHours = 1;
            }
          } else if (displayFullHours + (hasPartialOuter ? 1 : 0) > maxNextRings) {
            displayFullHours = maxNextRings - (hasPartialOuter ? 1 : 0);
          }
        }
        return {
          displayFullHours,
          remMin,
          hasPartialOuter,
          ringCount: Math.max(1, displayFullHours + (hasPartialOuter ? 1 : 0)),
        };
      })()
    : null;

  /** @type {number[]} */
  let curRadii = [];
  /** @type {number[]} */
  let nextRadii = [];
  let outerStrokeW = 5.4;

  if (curPlan && nextPlan) {
    if (!overlaps) {
      const layout = computeOuterRingLayout(1);
      curRadii = layout.radii;
      nextRadii = layout.radii;
      outerStrokeW = layout.strokeW;
    } else {
      const layout = computeOuterRingLayout(curPlan.ringCount + nextPlan.ringCount);
      curRadii = layout.radii.slice(0, curPlan.ringCount);
      nextRadii = layout.radii.slice(curPlan.ringCount, curPlan.ringCount + nextPlan.ringCount);
      outerStrokeW = layout.strokeW;
    }
  } else if (curPlan) {
    const layout = computeOuterRingLayout(curPlan.ringCount);
    curRadii = layout.radii;
    outerStrokeW = layout.strokeW;
  } else if (nextPlan) {
    const layout = computeOuterRingLayout(nextPlan.ringCount);
    nextRadii = layout.radii;
    outerStrokeW = layout.strokeW;
  }

  // 依層級先畫下一個任務外環（1/2 透明度 0.5），再畫目前任務底軌（0.2）與剩餘實心（1.0）
  if (nextTask && nextRange && nextPlan) {
    const nextOuterGroup = document.createElementNS(ns, 'g');
    nextOuterGroup.setAttribute('id', 'scheduleClockNextMinute');
    appendMinuteRings(
      nextOuterGroup,
      nextTask,
      nextRange.rawStart,
      nextPlan.remMin,
      nextPlan.displayFullHours,
      nextPlan.hasPartialOuter,
      nextRadii,
      outerStrokeW,
      '0.5'
    );
    svg.appendChild(nextOuterGroup);
  }

  if (task && curRange && curPlan) {
    const plannedGroup = document.createElementNS(ns, 'g');
    plannedGroup.setAttribute('id', 'scheduleClockMinutePlanned');
    appendMinuteRings(
      plannedGroup,
      task,
      curRange.rawStart,
      curPlan.remMin,
      curPlan.displayFullHours,
      curPlan.hasPartialOuter,
      curRadii,
      outerStrokeW,
      '0.2'
    );
    svg.appendChild(plannedGroup);

    // 剩餘分鐘實心高亮群組（由 updateScheduleClockNowDot 每秒即時更新）
    const remGroup = document.createElementNS(ns, 'g');
    remGroup.setAttribute('id', 'scheduleClockMinuteRem');
    svg.appendChild(remGroup);

    activeClockRingState = {
      task,
      startMin: curRange.rawStart,
      endAdj: curRange.endAdjusted,
      durMin: curRange.durMin,
      radii: curRadii,
      strokeW: outerStrokeW,
      displayFullHours: curPlan.displayFullHours,
      hasPartialOuter: curPlan.hasPartialOuter,
    };
  }

  // 3. 60 格分針小刻度與 12 格整點刻度
  for (let i = 0; i < 60; i++) {
    const deg = i * 6;
    const isHour = i % 5 === 0;
    const isMajor = i % 15 === 0;
    const innerR = isMajor ? dialR - 9.5 : isHour ? dialR - 7.2 : dialR - 4.8;
    const inner = pt(innerR, deg);
    const outer = pt(dialR - 1, deg);
    const tick = document.createElementNS(ns, 'line');
    tick.setAttribute(
      'class',
      isMajor
        ? 'schedule-clock__tick schedule-clock__tick--major'
        : isHour
          ? 'schedule-clock__tick'
          : 'schedule-clock__tick--minute'
    );
    tick.setAttribute('x1', inner.x.toFixed(2));
    tick.setAttribute('y1', inner.y.toFixed(2));
    tick.setAttribute('x2', outer.x.toFixed(2));
    tick.setAttribute('y2', outer.y.toFixed(2));
    svg.appendChild(tick);
  }

  // 4. 真實時間指針（加長時針剛好觸及數字、加長分針觸及分鐘刻度、紅色秒針）
  const handsGroup = document.createElementNS(ns, 'g');
  handsGroup.setAttribute('id', 'alarmClockHands');

  const hourHand = document.createElementNS(ns, 'line');
  hourHand.setAttribute('id', 'alarmHourHand');
  hourHand.setAttribute('class', 'alarm-clock__hand alarm-clock__hand--hour');
  hourHand.setAttribute('x1', String(cx));
  hourHand.setAttribute('y1', String(cy));
  hourHand.setAttribute('x2', String(cx));
  hourHand.setAttribute('y2', String(cy - 55));

  const minuteHand = document.createElementNS(ns, 'line');
  minuteHand.setAttribute('id', 'alarmMinuteHand');
  minuteHand.setAttribute('class', 'alarm-clock__hand alarm-clock__hand--minute');
  minuteHand.setAttribute('x1', String(cx));
  minuteHand.setAttribute('y1', String(cy));
  minuteHand.setAttribute('x2', String(cx));
  minuteHand.setAttribute('y2', String(cy - 81));

  const secondHand = document.createElementNS(ns, 'line');
  secondHand.setAttribute('id', 'alarmSecondHand');
  secondHand.setAttribute('class', 'alarm-clock__hand alarm-clock__hand--second');
  secondHand.setAttribute('x1', String(cx));
  secondHand.setAttribute('y1', String(cy + 12));
  secondHand.setAttribute('x2', String(cx));
  secondHand.setAttribute('y2', String(cy - 70));

  handsGroup.append(hourHand, minuteHand, secondHand);
  svg.appendChild(handsGroup);

  // 5. 鐘面正中央顯示 AM（上午）或 PM（下午）
  const taskStartMin = task ? parseTimeToMinutes(task.startTime) : null;
  const meridiem =
    taskStartMin !== null ? (taskStartMin < 720 ? 'AM' : 'PM') : new Date().getHours() < 12 ? 'AM' : 'PM';
  const centerGroup = document.createElementNS(ns, 'g');
  centerGroup.setAttribute('transform', `translate(${cx}, ${cy})`);
  centerGroup.setAttribute('aria-label', meridiem === 'AM' ? '上午 AM' : '下午 PM');

  const centerBadge = document.createElementNS(ns, 'circle');
  centerBadge.setAttribute('class', 'alarm-clock__center-badge');
  centerBadge.setAttribute('cx', '0');
  centerBadge.setAttribute('cy', '0');
  centerBadge.setAttribute('r', '15');
  centerGroup.appendChild(centerBadge);

  const amPmText = document.createElementNS(ns, 'text');
  amPmText.setAttribute('id', 'alarmClockAmPm');
  amPmText.setAttribute('class', 'alarm-clock__ampm');
  amPmText.setAttribute('x', '0');
  amPmText.setAttribute('y', '0.5');
  amPmText.textContent = meridiem;
  centerGroup.appendChild(amPmText);

  svg.appendChild(centerGroup);

  // 6. 1 到 12 整點數字置於最上層，放大易讀
  for (let h = 1; h <= 12; h++) {
    const deg = (h % 12) * 30;
    const pos = pt(dialR - 22, deg);
    const txt = document.createElementNS(ns, 'text');
    txt.setAttribute(
      'class',
      activeHours.has(h)
        ? 'schedule-clock__label schedule-clock__label--active'
        : 'schedule-clock__label'
    );
    txt.setAttribute('x', pos.x.toFixed(2));
    txt.setAttribute('y', pos.y.toFixed(2));
    txt.textContent = String(h);
    svg.appendChild(txt);
  }

  updateScheduleClockNowDot(new Date());
}

/**
 * 更新極簡圓形時鐘的真實時間指針（時／分／秒）與外圍剩餘分鐘圓環
 * @param {Date} [now=new Date()]
 */
function updateScheduleClockNowDot(now = new Date()) {
  const svg = dom.scheduleClockSvg;
  if (!svg) return;

  const cx = 110;
  const cy = 110;
  const h = now.getHours();
  const m = now.getMinutes();
  const s = now.getSeconds();

  const hourDeg = ((h % 12) + m / 60 + s / 3600) * 30;
  const minDeg = (m + s / 60) * 6;
  const secDeg = s * 6;

  const hourHand = svg.querySelector('#alarmHourHand');
  const minuteHand = svg.querySelector('#alarmMinuteHand');
  const secondHand = svg.querySelector('#alarmSecondHand');

  if (hourHand) hourHand.setAttribute('transform', `rotate(${hourDeg.toFixed(2)} ${cx} ${cy})`);
  if (minuteHand) minuteHand.setAttribute('transform', `rotate(${minDeg.toFixed(2)} ${cx} ${cy})`);
  if (secondHand) secondHand.setAttribute('transform', `rotate(${secDeg.toFixed(2)} ${cx} ${cy})`);

  // 即時更新外圍「剩餘分鐘」實心圓環（預排為底層半透明，剩餘為上層實心）
  const remGroup = svg.querySelector('#scheduleClockMinuteRem');

  if (remGroup && activeClockRingState) {
    remGroup.innerHTML = '';
    const { task, startMin, durMin, radii, strokeW, displayFullHours, hasPartialOuter } = activeClockRingState;
    if (!task.done) {
      const startDate = new Date(`${state.selectedDate}T${task.startTime}:00`);
      const endDate = new Date(`${state.selectedDate}T${task.endTime}:00`);
      if (endDate <= startDate) {
        endDate.setDate(endDate.getDate() + 1);
      }
      const nowMs = now.getTime();
      let remMinFloat = 0;
      if (nowMs <= startDate.getTime()) {
        remMinFloat = durMin;
      } else if (nowMs < endDate.getTime()) {
        remMinFloat = (endDate.getTime() - nowMs) / 60000;
      }

      if (remMinFloat > 0.05) {
        remGroup.setAttribute('style', `filter: drop-shadow(0 0 2.5px ${task.color});`);
        const ns = 'http://www.w3.org/2000/svg';
        const ringCount = radii.length;
        const ptLocal = (/** @type {number} */ radius, /** @type {number} */ deg) => {
          const rad = ((deg - 90) * Math.PI) / 180;
          return {
            x: cx + radius * Math.cos(rad),
            y: cy + radius * Math.sin(rad),
          };
        };
        const appendSolidCircle = (/** @type {number} */ radius) => {
          const c = document.createElementNS(ns, 'circle');
          c.setAttribute('cx', String(cx));
          c.setAttribute('cy', String(cy));
          c.setAttribute('r', radius.toFixed(2));
          c.setAttribute('fill', 'none');
          c.setAttribute('stroke', task.color);
          c.setAttribute('stroke-opacity', '1');
          c.setAttribute('stroke-width', strokeW.toFixed(2));
          remGroup.appendChild(c);
        };
        const appendSolidArc = (
          /** @type {number} */ radius,
          /** @type {number} */ startDeg,
          /** @type {number} */ sweepDeg
        ) => {
          if (sweepDeg >= 359.5) {
            appendSolidCircle(radius);
            return;
          }
          const p1 = ptLocal(radius, startDeg);
          const p2 = ptLocal(radius, startDeg + sweepDeg);
          const largeArc = sweepDeg > 180 ? 1 : 0;
          const arc = document.createElementNS(ns, 'path');
          arc.setAttribute(
            'd',
            `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`
          );
          arc.setAttribute('fill', 'none');
          arc.setAttribute('stroke', task.color);
          arc.setAttribute('stroke-opacity', '1');
          arc.setAttribute('stroke-width', strokeW.toFixed(2));
          arc.setAttribute('stroke-linecap', 'round');
          remGroup.appendChild(arc);
        };

        const nowMinDeg = ((m + s / 60) * 6) % 360;
        const totalFullHours = Math.floor(durMin / 60);

        // 1. 內側各滿小時圓環（第 i 圈對應最後 [i*60, (i+1)*60] 分鐘，由外往內逐圈消耗）
        for (let i = 0; i < displayFullHours; i++) {
          const ringLow = i * 60;
          const ringHigh = (i + 1) * 60;
          if (remMinFloat >= ringHigh - 0.02) {
            appendSolidCircle(radii[i]);
          } else if (remMinFloat > ringLow + 0.05) {
            const segRem = remMinFloat - ringLow;
            appendSolidArc(radii[i], nowMinDeg, segRem * 6);
          }
        }

        // 2. 最外圈零頭弧線（對應最先執行的 [totalFullHours*60, durMin] 分鐘，走完後保持半透明不溢位）
        if (hasPartialOuter) {
          const outerR = radii[ringCount - 1];
          const partialLow = totalFullHours * 60;
          if (remMinFloat >= durMin - 0.02) {
            appendSolidArc(outerR, (startMin % 60) * 6, (durMin % 60) * 6);
          } else if (remMinFloat > partialLow + 0.05) {
            const segRem = remMinFloat - partialLow;
            appendSolidArc(outerR, nowMinDeg, segRem * 6);
          }
        }
      }
    }
  }
}

/**
 * 格式化剩餘／距離時間為易讀中文
 * @param {number} diffMs
 * @returns {string}
 */
function formatCountdownHuman(diffMs) {
  const totalSec = Math.max(0, Math.ceil(diffMs / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;

  if (h > 0) {
    return m > 0 ? `${h} 小時 ${m} 分` : `${h} 小時`;
  }
  if (m > 0) {
    return `${m} 分 ${String(s).padStart(2, '0')} 秒`;
  }
  return `${s} 秒`;
}

/**
 * 更新右側任務框中「標題下方」的兩行倒數狀態文字（上行：狀態、下行：時間）
 * @param {OrbitTask} task
 * @param {Date} [now=new Date()]
 */
function updateScheduleRemainingText(task, now = new Date()) {
  const el = dom.scheduleDetailRemaining;
  if (!el) return;

  el.classList.remove('is-ongoing', 'is-upcoming', 'is-done', 'is-ended');

  /**
   * @param {string} statusText
   * @param {string} [timeText]
   */
  const renderLines = (statusText, timeText = '') => {
    el.innerHTML = '';
    const line1 = document.createElement('span');
    line1.className = 'schedule-remaining__status';
    line1.textContent = statusText;
    el.appendChild(line1);
    if (timeText) {
      const line2 = document.createElement('span');
      line2.className = 'schedule-remaining__time';
      line2.textContent = timeText;
      el.appendChild(line2);
    }
  };

  if (task.done) {
    // 標題前方已標註「已完成」與刪除線，此處不再重複顯示
    el.innerHTML = '';
    el.hidden = true;
    return;
  }
  el.hidden = false;

  const startMin = parseTimeToMinutes(task.startTime);
  const endMin = parseTimeToMinutes(task.endTime);
  if (startMin === null || endMin === null) {
    el.innerHTML = '';
    return;
  }

  const startDate = new Date(`${state.selectedDate}T${task.startTime}:00`);
  const endDate = new Date(`${state.selectedDate}T${task.endTime}:00`);
  if (endDate <= startDate) {
    endDate.setDate(endDate.getDate() + 1);
  }

  const nowMs = now.getTime();
  if (nowMs >= startDate.getTime() && nowMs < endDate.getTime()) {
    // 進行中：「剩餘時間」小字在上，時間大字在下一行，顯眼黃色
    el.innerHTML = '';
    const labelLine = document.createElement('span');
    labelLine.className = 'schedule-remaining__label';
    labelLine.textContent = '剩餘時間';
    const timeLine = document.createElement('span');
    timeLine.className = 'schedule-remaining__time';
    timeLine.textContent = formatCountdownHuman(endDate.getTime() - nowMs);
    el.append(labelLine, timeLine);
    el.classList.add('is-ongoing');
  } else if (nowMs < startDate.getTime()) {
    // 尚未開始：「距開始還有」小字在上，時間大字在下一行，顯眼黃色
    el.innerHTML = '';
    const labelLine = document.createElement('span');
    labelLine.className = 'schedule-remaining__label';
    labelLine.textContent = '距開始還有';
    const timeLine = document.createElement('span');
    timeLine.className = 'schedule-remaining__time';
    timeLine.textContent = formatCountdownHuman(startDate.getTime() - nowMs);
    el.append(labelLine, timeLine);
    el.classList.add('is-upcoming');
  } else {
    el.innerHTML = '';
    const timeLine = document.createElement('span');
    timeLine.className = 'schedule-remaining__time';
    timeLine.textContent = `逾時 ${formatCountdownHuman(nowMs - endDate.getTime())}`;
    el.appendChild(timeLine);
    el.classList.add('is-ended');
  }
}

/**
 * 同步任務內容區塊（固定直接顯示，無折疊標題列）
 */
function syncScheduleNoteCollapsedState() {
  if (dom.scheduleNoteBox) {
    dom.scheduleNoteBox.classList.add('is-expanded');
  }
  if (dom.scheduleNoteBody) {
    dom.scheduleNoteBody.hidden = false;
  }
}

/**
 * 進入右側任務框內嵌編輯模式
 * @param {'title' | 'time' | 'desc'} [focusField='desc']
 */
function enterScheduleInlineEdit(focusField = 'desc') {
  const task = state.tasks.find((t) => t.id === state.selectedScheduleTaskId);
  if (!task) return;

  state.scheduleEditing = true;
  dom.scheduleDetailCard.classList.add('is-editing');
  dom.scheduleDetailView.hidden = true;
  dom.scheduleDetailActions.hidden = true;
  dom.scheduleInlineForm.hidden = false;

  dom.scheduleInlineTitle.value = task.title;
  dom.scheduleInlineStart.value = task.startTime;
  dom.scheduleInlineEnd.value = task.endTime;
  dom.scheduleInlineDesc.value = task.description || '';
  setColorPickerValue(dom.scheduleInlineForm, 'inlineTaskColor', task);
  dom.scheduleInlineSaveBtn.disabled = false;
  dom.scheduleInlineSaveBtn.textContent = gcal?.isConnected() ? '儲存並同步' : '儲存變更';

  window.requestAnimationFrame(() => {
    renderScheduleConnector();
    if (focusField === 'title') {
      dom.scheduleInlineTitle.focus();
      dom.scheduleInlineTitle.select();
    } else if (focusField === 'time') {
      dom.scheduleInlineStart.focus();
    } else {
      dom.scheduleInlineDesc.focus();
      const len = dom.scheduleInlineDesc.value.length;
      dom.scheduleInlineDesc.setSelectionRange(len, len);
    }
  });
}

/**
 * 離開右側任務框內嵌編輯模式
 */
function exitScheduleInlineEdit() {
  if (!state.scheduleEditing) return;
  state.scheduleEditing = false;
  dom.scheduleDetailCard.classList.remove('is-editing');
  dom.scheduleInlineForm.hidden = true;
  dom.scheduleDetailView.hidden = false;
  dom.scheduleDetailActions.hidden = false;
  window.requestAnimationFrame(renderScheduleConnector);
}

/**
 * 儲存右側任務框的內嵌編輯並同步至 Google 日曆
 */
async function saveScheduleInlineEdit() {
  const task = state.tasks.find((t) => t.id === state.selectedScheduleTaskId);
  if (!task) return;

  const title = dom.scheduleInlineTitle.value.trim();
  const startTime = dom.scheduleInlineStart.value.trim();
  const endTime = dom.scheduleInlineEnd.value.trim();
  const description = dom.scheduleInlineDesc.value.trim();
  const checkedColorEl = /** @type {HTMLInputElement | null} */ (
    dom.scheduleInlineForm.querySelector('input[name="inlineTaskColor"]:checked')
  );
  const selectedColor = checkedColorEl ? checkedColorEl.value : '';
  const initialColor = dom.scheduleInlineForm.dataset.initialColor || '';
  const colorChanged = Boolean(selectedColor && selectedColor !== initialColor);
  const nextColorId = colorChanged ? getGcalColorIdForHex(selectedColor) : null;

  if (!title || !startTime || !endTime) {
    showToast('請填寫任務名稱與起訖時間');
    return;
  }

  const s = parseTimeToMinutes(startTime);
  const e = parseTimeToMinutes(endTime);
  const minutes =
    s !== null && e !== null
      ? Math.max(1, e > s ? e - s : 1440 - s + e)
      : task.minutes;

  const isConnected = Boolean(gcal?.isConnected());
  const isDemoTask = task.id.startsWith('demo-');

  if (isConnected && !isDemoTask) {
    dom.scheduleInlineSaveBtn.disabled = true;
    dom.scheduleInlineSaveBtn.textContent = '同步中…';
    try {
      /** @type {any} */
      const updatePayload = {
        title,
        dateStr: state.selectedDate,
        startTime,
        endTime,
        description,
      };
      if (colorChanged && nextColorId) {
        updatePayload.colorId = nextColorId;
      }
      await gcal.updateEvent(
        task.gcalEventId,
        updatePayload,
        task.calendarId || 'primary'
      );
    } catch (/** @type {any} */ err) {
      dom.scheduleInlineSaveBtn.disabled = false;
      dom.scheduleInlineSaveBtn.textContent = '儲存並同步';
      showToast(`同步 Google 日曆失敗：${err?.message || '未知錯誤'}`);
      return;
    }
  }

  task.title = title;
  task.startTime = startTime;
  task.endTime = endTime;
  task.minutes = minutes;
  task.description = description;
  if (colorChanged) {
    task.color = selectedColor;
    if (nextColorId) {
      task.gcalColorId = nextColorId;
    }
    if (task.gcalEventId) {
      const prevMeta = taskMetaMap[task.gcalEventId] || {};
      taskMetaMap[task.gcalEventId] = {
        ...prevMeta,
        done: task.done,
        color: selectedColor,
        customColor: selectedColor,
        origGcalColorId: nextColorId || prevMeta.origGcalColorId || null,
      };
      persistTaskMeta();
    }
  }

  exitScheduleInlineEdit();
  saveCachedTasksForDate(state.selectedDate, state.tasks);
  renderTasks();
  updateClockDisplay();

  if (isConnected && !isDemoTask) {
    showToast('已儲存內容並同步至 Google 日曆');
  } else {
    showToast('已更新任務內容（連結 Google 日曆後可自動雲端同步）');
  }
}

/**
 * 更新「本時段尚未安排」空檔狀態的下一個行程提示文字
 * @param {Date} [now=new Date()]
 */
function updateScheduleFreeSlotRemaining(now = new Date()) {
  const el = dom.scheduleDetailRemaining;
  if (!el) return;

  el.classList.remove('is-ongoing', 'is-upcoming', 'is-done', 'is-ended');
  el.innerHTML = '';

  const upcoming = getNextUpcomingTask(now);
  if (upcoming) {
    const line1 = document.createElement('span');
    line1.className = 'schedule-remaining__status';
    line1.textContent = `下一個：${upcoming.task.title}（${upcoming.task.startTime}）`;
    const labelLine = document.createElement('span');
    labelLine.className = 'schedule-remaining__label';
    labelLine.textContent = '距開始還有';
    const line2 = document.createElement('span');
    line2.className = 'schedule-remaining__time';
    line2.textContent = formatCountdownHuman(upcoming.diffSec * 1000);
    el.append(line1, labelLine, line2);
    el.classList.add('is-upcoming');
  } else {
    const line1 = document.createElement('span');
    line1.className = 'schedule-remaining__status';
    line1.textContent = '目前為空檔時段';
    el.appendChild(line1);
  }
}

/**
 * 格式化任務預計時長文字（例如「1 小時 30 分」、「45 分」）
 * @param {number} totalMinutes
 * @returns {string}
 */
function formatTaskDurationLabel(totalMinutes) {
  const safeMin = Math.max(0, Math.round(totalMinutes));
  const hrs = Math.floor(safeMin / 60);
  const mins = safeMin % 60;
  if (hrs > 0) {
    return mins > 0 ? `${hrs} 小時 ${mins} 分` : `${hrs} 小時`;
  }
  return `${mins} 分`;
}

/**
 * 找出橫向專注畫面左側最下方要顯示的「下個任務」
 * @param {OrbitTask | null} currentTask
 * @returns {OrbitTask | null}
 */
function findNextTaskForFocus(currentTask) {
  if (!currentTask) {
    if (state.scheduleSelectionPinned && state.selectedScheduleSlotMin !== null) {
      const slotMin = state.selectedScheduleSlotMin;
      /** @type {OrbitTask | null} */
      let best = null;
      let bestStart = Infinity;
      for (const t of state.tasks) {
        if (t.done) continue;
        const s = parseTimeToMinutes(t.startTime);
        if (s !== null && s >= slotMin && s < bestStart) {
          bestStart = s;
          best = t;
        }
      }
      return best;
    }
    return getNextUpcomingTask(new Date())?.task || null;
  }

  const curStart = parseTimeToMinutes(currentTask.startTime);
  const curEnd = parseTimeToMinutes(currentTask.endTime);
  if (curStart === null || curEnd === null) return null;
  const curEndAdj = curEnd <= curStart ? (curEnd === 0 ? 1440 : curEnd + 1440) : curEnd;

  /** @type {OrbitTask | null} */
  let afterEndBest = null;
  let afterEndStart = Infinity;
  /** @type {OrbitTask | null} */
  let afterStartBest = null;
  let afterStartMin = Infinity;

  for (const t of state.tasks) {
    if (t.id === currentTask.id || t.done) continue;
    const s = parseTimeToMinutes(t.startTime);
    if (s === null) continue;
    if (s >= curEndAdj && s < afterEndStart) {
      afterEndStart = s;
      afterEndBest = t;
    } else if (s > curStart && s < afterStartMin) {
      afterStartMin = s;
      afterStartBest = t;
    }
  }
  return afterEndBest || afterStartBest;
}

/**
 * 更新專注畫面左側最下方的「距下個任務剩餘時間」與「下個任務名稱／時長」顯示
 * @param {OrbitTask | null} currentTask
 * @param {Date} [now=new Date()]
 */
function renderFocusNextTask(currentTask, now = new Date()) {
  if (!dom.scheduleFocusNext) return;
  const nextTask = findNextTaskForFocus(currentTask);
  if (!nextTask) {
    dom.scheduleFocusNext.hidden = true;
    return;
  }
  dom.scheduleFocusNext.hidden = false;
  if (dom.scheduleFocusNextDot) {
    dom.scheduleFocusNextDot.style.backgroundColor = nextTask.color || '#38bdf8';
  }
  if (dom.scheduleFocusNextLabel) {
    let labelText = `下個任務 ${nextTask.startTime}`;
    if (state.selectedDate === getTodayDateStr()) {
      const nextStartDate = new Date(`${state.selectedDate}T${nextTask.startTime}:00`);
      const diffMs = nextStartDate.getTime() - now.getTime();
      if (diffMs > 0) {
        if (diffMs < 60000) {
          labelText = '距下個任務還有 不到 1 分';
        } else {
          labelText = `距下個任務還有 ${formatTaskDurationLabel(Math.ceil(diffMs / 60000))}`;
        }
      }
    }
    dom.scheduleFocusNextLabel.textContent = labelText;
  }
  if (dom.scheduleFocusNextTitle) {
    dom.scheduleFocusNextTitle.textContent = nextTask.title;
  }
  if (dom.scheduleFocusNextDuration) {
    dom.scheduleFocusNextDuration.textContent = `· ${formatTaskDurationLabel(nextTask.minutes)}`;
  }
}

/**
 * 渲染右側任務詳情卡片
 * @param {OrbitTask | null} task
 */
function renderScheduleDetail(task) {
  if (!dom.scheduleDetailCard) return;

  // 控制「回到現在／回到今天」按鈕（緊接於任務說明之後，無行程空狀態時顯示於空狀態卡底部）
  if (dom.scheduleBackToNowBtn) {
    const isNotToday = state.selectedDate !== getTodayDateStr();
    const shouldShow = isNotToday || state.scheduleSelectionPinned;
    dom.scheduleBackToNowBtn.hidden = !shouldShow;
    if (shouldShow) {
      dom.scheduleBackToNowBtn.textContent = isNotToday ? '回到今天' : '回到現在';
    }
  }

  /**
   * 依當前顯示區塊調整「回到現在／回到今天」按鈕掛載位置
   * @param {boolean} showInEmptyCard
   */
  const placeBackToNowBtn = (showInEmptyCard) => {
    if (!dom.scheduleBackToNowBtn) return;
    if (showInEmptyCard) {
      if (dom.scheduleBackToNowBtn.parentElement !== dom.scheduleDetailEmpty) {
        dom.scheduleDetailEmpty.appendChild(dom.scheduleBackToNowBtn);
      }
    } else if (dom.scheduleNoteBox && dom.scheduleBackToNowBtn.parentElement !== dom.scheduleDetailView) {
      dom.scheduleNoteBox.insertAdjacentElement('afterend', dom.scheduleBackToNowBtn);
    }
  };

  if (!task) {
    exitScheduleInlineEdit();
    const isInspectingSlot = state.scheduleSelectionPinned && state.selectedScheduleSlotMin !== null;
    const isTodayFreeSlot =
      isInspectingSlot ||
      (state.selectedDate === getTodayDateStr() &&
        (Boolean(gcal?.isConnected()) || state.tasks.length > 0));

    if (isTodayFreeSlot) {
      placeBackToNowBtn(false);
      dom.scheduleDetailEmpty.hidden = true;
      dom.scheduleDetailContent.hidden = false;
      dom.scheduleDetailCard.style.setProperty('--detail-color', isInspectingSlot ? '#38bdf8' : '#f43f5e');

      dom.scheduleDetailBadges.innerHTML = '';
      dom.scheduleDetailBadges.hidden = true;
      dom.scheduleDetailTitle.textContent = isInspectingSlot
        ? `${minutesToTimeStr(/** @type {number} */ (state.selectedScheduleSlotMin))} 無安排`
        : '無安排';
      dom.scheduleDetailTitle.classList.add('is-unscheduled');
      dom.scheduleDetailTitleBtn.disabled = true;
      if (dom.scheduleDetailTimeBtn) dom.scheduleDetailTimeBtn.hidden = true;
      if (dom.scheduleNoteBox) dom.scheduleNoteBox.hidden = true;
      state.noteExpanded = false;
      state.noteExpandedTaskId = null;
      if (dom.scheduleExternalLink) dom.scheduleExternalLink.hidden = true;
      dom.scheduleDetailActions.hidden = true;

      renderScheduleDetailClock(null);
      dom.scheduleDetailRemaining.hidden = false;
      if (isInspectingSlot) {
        dom.scheduleDetailRemaining.classList.remove('is-ongoing', 'is-upcoming', 'is-done', 'is-ended');
        dom.scheduleDetailRemaining.innerHTML =
          '<span class="schedule-remaining__status">再點兩下時間條或按「回到現在」即可返回</span>';
      } else {
        updateScheduleFreeSlotRemaining(new Date());
      }
      renderFocusNextTask(null);
      return;
    }

    placeBackToNowBtn(true);
    if (dom.scheduleFocusNext) dom.scheduleFocusNext.hidden = true;
    dom.scheduleDetailCard.style.removeProperty('--detail-color');
    dom.scheduleDetailContent.hidden = true;
    dom.scheduleDetailEmpty.hidden = false;

    const connected = Boolean(gcal?.isConnected());
    dom.scheduleEmptyTitle.textContent = connected ? '今日尚無排定行程' : '尚未連結 Google 日曆';
    dom.scheduleEmptyDesc.textContent = connected
      ? `${state.selectedDate} 在 06:00–00:00 尚無行程，點選下方按鈕立即新增時間區塊。`
      : '請先連結 Google 日曆同步今日行程，即可在時間表與詳情時鐘上直覺瀏覽。';
    dom.scheduleEmptyActionBtn.textContent = connected ? '新增待辦行程' : '連結 Google 日曆';
    return;
  }

  placeBackToNowBtn(false);

  dom.scheduleDetailEmpty.hidden = true;
  dom.scheduleDetailContent.hidden = false;
  dom.scheduleDetailTitleBtn.disabled = false;
  if (dom.scheduleDetailTimeBtn) dom.scheduleDetailTimeBtn.hidden = false;
  if (dom.scheduleNoteBox) dom.scheduleNoteBox.hidden = false;
  if (state.noteExpandedTaskId !== task.id) {
    state.noteExpanded = true;
    state.noteExpandedTaskId = task.id;
  }
  syncScheduleNoteCollapsedState();
  if (!state.scheduleEditing) {
    dom.scheduleDetailActions.hidden = false;
  }
  dom.scheduleDetailCard.style.setProperty('--detail-color', task.color);

  renderScheduleDetailClock(task);

  dom.scheduleDetailTitle.classList.remove('is-unscheduled');
  dom.scheduleDetailTitle.innerHTML = '';
  if (task.done) {
    const struckTitle = document.createElement('span');
    struckTitle.className = 'done-strikethrough';
    struckTitle.textContent = task.title;
    dom.scheduleDetailTitle.append(struckTitle);
  } else {
    dom.scheduleDetailTitle.textContent = task.title;
  }

  dom.scheduleNoteBtn.classList.toggle('is-done', Boolean(task.done));
  if (dom.scheduleDetailTime) {
    const plannedHrs = Math.floor(task.minutes / 60);
    const plannedRemMins = task.minutes % 60;
    const plannedText = plannedHrs > 0
      ? (plannedRemMins > 0 ? `${plannedHrs} 小時 ${plannedRemMins} 分` : `${plannedHrs} 小時`)
      : `${plannedRemMins} 分`;
    dom.scheduleDetailTime.textContent = `預排 ${plannedText}`;
  }
  updateScheduleRemainingText(task);

  const desc = (task.description || '').trim();
  const urlMatch = desc.match(/https?:\/\/[^\s<>"']+/i);
  const isGoogleTaskItem =
    /tasks\.google\.com|Google\s*Tasks|如需編輯|如要編輯/i.test(desc) ||
    (task.eventType && task.eventType !== 'default');

  if (desc) {
    const cleanedDesc = isGoogleTaskItem && urlMatch
      ? desc.replace(urlMatch[0], '').replace(/[:：\s]+$/, '').trim()
      : desc;
    dom.scheduleNoteText.textContent = cleanedDesc || desc;
    dom.scheduleNoteBtn.classList.remove('is-empty');
  } else {
    dom.scheduleNoteText.textContent = '點擊新增任務內容或備註…';
    dom.scheduleNoteBtn.classList.add('is-empty');
  }

  if (dom.scheduleExternalLink) {
    const editUrl = urlMatch ? urlMatch[0] : (isGoogleTaskItem ? (task.htmlLink || 'https://tasks.google.com/') : '');
    if (editUrl) {
      dom.scheduleExternalLink.href = editUrl;
      dom.scheduleExternalLink.hidden = false;
    } else {
      dom.scheduleExternalLink.hidden = true;
    }
  }

  // 狀態標籤已移除（不顯示「進行中」／「已逾時」徽章）
  dom.scheduleDetailBadges.innerHTML = '';
  dom.scheduleDetailBadges.hidden = true;

  dom.scheduleToggleDoneBtn.textContent = task.done ? '取消完成' : '標記完成';
  renderFocusNextTask(task);
}

/**
 * 繪製左側選中色塊與右側詳情卡之間的動態連線
 */
function renderScheduleConnector() {
  const svg = dom.scheduleConnectorSvg;
  if (!svg) return;
  svg.innerHTML = '';

  if (state.mode !== 'schedule' || dom.scheduleStage.hidden) {
    return;
  }

  const stageRect = dom.scheduleStage.getBoundingClientRect();
  const cardRect = dom.scheduleDetailCard.getBoundingClientRect();
  if (stageRect.width === 0 || cardRect.width === 0) return;

  const selectedBlock = /** @type {HTMLElement | null} */ (
    dom.scheduleBlocks.querySelector('.schedule-block.is-selected')
  );
  const task = state.tasks.find((t) => t.id === state.selectedScheduleTaskId);

  let x1 = 0;
  let y1 = 0;
  let strokeColor = '#f43f5e';
  let isNowFreeSlot = false;

  if (selectedBlock && task) {
    const blockRect = selectedBlock.getBoundingClientRect();
    if (blockRect.height === 0) return;
    x1 = blockRect.right - stageRect.left + 3;
    y1 = blockRect.top + blockRect.height / 2 - stageRect.top;
    strokeColor = task.color;
  } else if (state.scheduleSelectionPinned && state.selectedScheduleSlotMin !== null) {
    // 雙擊時間條空白時段時，從該時間點位置以直角轉彎線連向右側卡片
    const barRect = dom.scheduleBar.getBoundingClientRect();
    const pct = Math.max(
      0,
      Math.min(1, (state.selectedScheduleSlotMin - SCHEDULE_START_MIN) / SCHEDULE_SPAN_MIN)
    );
    x1 = barRect.right - stageRect.left + 2;
    y1 = barRect.top + barRect.height * pct - stageRect.top;
    strokeColor = '#38bdf8';
    isNowFreeSlot = true;
  } else if (
    !dom.scheduleNowLine.hidden &&
    state.selectedDate === getTodayDateStr() &&
    (Boolean(gcal?.isConnected()) || state.tasks.length > 0)
  ) {
    // 現在時間為空檔時，從 NOW 紅線右緣以直角轉彎線連向右側任務框
    const nowRect = dom.scheduleNowLine.getBoundingClientRect();
    const barRect = dom.scheduleBar.getBoundingClientRect();
    x1 = barRect.right - stageRect.left + 2;
    y1 = nowRect.top + nowRect.height / 2 - stageRect.top;
    strokeColor = '#f43f5e';
    isNowFreeSlot = true;
  } else {
    return;
  }

  const cardLeft = cardRect.left - stageRect.left;
  const cardTop = cardRect.top - stageRect.top;
  const cardBottom = cardRect.bottom - stageRect.top;

  const cornerInset = Math.min(20, cardRect.height / 4);
  const endX = cardLeft;
  const endY = Math.max(cardTop + cornerInset, Math.min(cardBottom - cornerInset, y1));

  let pathD = '';
  if (isNowFreeSlot) {
    // NOW 空檔連線：一律以俐落的 90° 直角轉彎線連接（水平 → 垂直 → 水平）
    const midX = (x1 + endX) / 2;
    const targetY = Math.abs(endY - y1) < 2 ? Math.min(cardBottom - cornerInset, cardTop + Math.max(cornerInset, cardRect.height * 0.18)) : endY;
    pathD = `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${midX.toFixed(1)} ${y1.toFixed(1)} L ${midX.toFixed(1)} ${targetY.toFixed(1)} L ${endX.toFixed(1)} ${targetY.toFixed(1)}`;
    // 同步終點圓點 Y 座標
    const ns = 'http://www.w3.org/2000/svg';
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('class', 'schedule-connector-path');
    path.setAttribute('d', pathD);
    path.setAttribute('stroke', strokeColor);
    path.style.color = strokeColor;

    const startDot = document.createElementNS(ns, 'circle');
    startDot.setAttribute('class', 'schedule-connector-dot');
    startDot.setAttribute('cx', x1.toFixed(1));
    startDot.setAttribute('cy', y1.toFixed(1));
    startDot.setAttribute('r', '3.3');
    startDot.setAttribute('fill', strokeColor);
    startDot.style.color = strokeColor;

    const endDot = document.createElementNS(ns, 'circle');
    endDot.setAttribute('class', 'schedule-connector-dot');
    endDot.setAttribute('cx', endX.toFixed(1));
    endDot.setAttribute('cy', targetY.toFixed(1));
    endDot.setAttribute('r', '3.3');
    endDot.setAttribute('fill', strokeColor);
    endDot.style.color = strokeColor;

    svg.append(path, startDot, endDot);
    return;
  }

  // 任務色塊：以最短直線距離連接至右側任務框左緣（避開上下圓角半徑）
  pathD = `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${endX.toFixed(1)} ${endY.toFixed(1)}`;

  const ns = 'http://www.w3.org/2000/svg';
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('class', 'schedule-connector-path');
  path.setAttribute('d', pathD);
  path.setAttribute('stroke', strokeColor);
  path.style.color = strokeColor;

  const startDot = document.createElementNS(ns, 'circle');
  startDot.setAttribute('class', 'schedule-connector-dot');
  startDot.setAttribute('cx', x1.toFixed(1));
  startDot.setAttribute('cy', y1.toFixed(1));
  startDot.setAttribute('r', '3.3');
  startDot.setAttribute('fill', strokeColor);
  startDot.style.color = strokeColor;

  const endDot = document.createElementNS(ns, 'circle');
  endDot.setAttribute('class', 'schedule-connector-dot');
  endDot.setAttribute('cx', endX.toFixed(1));
  endDot.setAttribute('cy', endY.toFixed(1));
  endDot.setAttribute('r', '3.3');
  endDot.setAttribute('fill', strokeColor);
  endDot.style.color = strokeColor;

  svg.append(path, startDot, endDot);
}

const LONG_PRESS_MS = 500;

/** @type {string | null} 目前開啟「調整任務時間」彈窗的任務 ID */
let quickTimeTaskId = null;

/** @type {number} 記錄彈窗開啟時間，避免長按放開瞬間的點擊誤觸背景關閉 */
let quickTimeOpenedAt = 0;

/**
 * 開啟長按觸發的「調整任務時間」輕量彈窗
 * @param {OrbitTask} task
 */
function openQuickTimeDialog(task) {
  if (!dom.quickTimeDialog) return;
  quickTimeTaskId = task.id;
  quickTimeOpenedAt = Date.now();
  dom.quickTimeTaskTitle.textContent = task.title;
  dom.quickTimeStartInput.value = task.startTime;
  dom.quickTimeEndInput.value = task.endTime;
  setColorPickerValue(dom.quickTimeForm, 'quickTimeColor', task);
  dom.saveQuickTimeBtn.disabled = false;
  if (dom.quickTimeDeleteBtn) dom.quickTimeDeleteBtn.disabled = false;
  dom.saveQuickTimeBtn.textContent = gcal?.isConnected() ? '儲存並同步' : '儲存變更';
  dom.quickTimeDialog.showModal();
}

/**
 * 關閉「調整任務時間」彈窗並重設目標任務 ID
 */
function closeQuickTimeDialog() {
  if (dom.quickTimeDialog?.open) {
    dom.quickTimeDialog.close();
  }
  quickTimeTaskId = null;
}

/**
 * 儲存「調整任務時間」彈窗並同步至 Google 日曆
 */
async function saveQuickTimeDialog() {
  if (!quickTimeTaskId) return;
  const task = state.tasks.find((t) => t.id === quickTimeTaskId);
  if (!task) {
    dom.quickTimeDialog.close();
    return;
  }

  const startTime = dom.quickTimeStartInput.value.trim();
  const endTime = dom.quickTimeEndInput.value.trim();
  if (!startTime || !endTime) {
    showToast('請選擇開始與結束時間');
    return;
  }

  const checkedColorEl = /** @type {HTMLInputElement | null} */ (
    dom.quickTimeForm.querySelector('input[name="quickTimeColor"]:checked')
  );
  const selectedColor = checkedColorEl ? checkedColorEl.value : '';
  const initialColor = dom.quickTimeForm.dataset.initialColor || '';
  const colorChanged = Boolean(selectedColor && selectedColor !== initialColor);
  const nextColorId = colorChanged ? getGcalColorIdForHex(selectedColor) : null;

  const s = parseTimeToMinutes(startTime);
  const e = parseTimeToMinutes(endTime);
  const minutes =
    s !== null && e !== null
      ? Math.max(1, e > s ? e - s : 1440 - s + e)
      : task.minutes;

  const isConnected = Boolean(gcal?.isConnected());
  const isDemoTask = task.id.startsWith('demo-');

  if (isConnected && !isDemoTask) {
    dom.saveQuickTimeBtn.disabled = true;
    dom.saveQuickTimeBtn.textContent = '同步中…';
    try {
      /** @type {any} */
      const updatePayload = {
        title: task.title,
        dateStr: state.selectedDate,
        startTime,
        endTime,
        description: task.description || '',
      };
      if (colorChanged && nextColorId) {
        updatePayload.colorId = nextColorId;
      }
      await gcal.updateEvent(
        task.gcalEventId,
        updatePayload,
        task.calendarId || 'primary'
      );
    } catch (/** @type {any} */ err) {
      dom.saveQuickTimeBtn.disabled = false;
      dom.saveQuickTimeBtn.textContent = '儲存並同步';
      showToast(`同步 Google 日曆失敗：${err?.message || '未知錯誤'}`);
      return;
    }
  }

  task.startTime = startTime;
  task.endTime = endTime;
  task.minutes = minutes;
  if (colorChanged) {
    task.color = selectedColor;
    if (nextColorId) {
      task.gcalColorId = nextColorId;
    }
    if (task.gcalEventId) {
      const prevMeta = taskMetaMap[task.gcalEventId] || {};
      taskMetaMap[task.gcalEventId] = {
        ...prevMeta,
        done: task.done,
        color: selectedColor,
        customColor: selectedColor,
        origGcalColorId: nextColorId || prevMeta.origGcalColorId || null,
      };
      persistTaskMeta();
    }
  }

  dom.quickTimeDialog.close();
  quickTimeTaskId = null;

  saveCachedTasksForDate(state.selectedDate, state.tasks);
  renderTasks();
  updateClockDisplay();

  if (isConnected && !isDemoTask) {
    showToast(`已調整並同步「${task.title}」至 ${startTime}–${endTime}`);
  } else {
    showToast(`已調整「${task.title}」至 ${startTime}–${endTime}`);
  }
}

/**
 * 為時間條色塊綁定三種互動：
 * - 點一下（單擊）：右側任務框顯示該任務詳情（若已鎖定在該任務，再點一下回到現在）
 * - 點兩下（雙擊）：開啟「調整任務時間」輸入視窗
 * - 長按（500ms）＋ 上下拖曳：直接拖動平移任務時間（15 分鐘對齊）並同步至 Google 行事曆
 * @param {HTMLElement} blockEl
 * @param {OrbitTask} task
 */
function attachScheduleBlockPressHandlers(blockEl, task) {
  /** @type {number | null} */
  let pressTimer = null;
  /** @type {number | null} */
  let singleTapTimer = null;
  let startX = 0;
  let startY = 0;
  let activePointerId = -1;
  let pointerActive = false;
  let isDragging = false;
  let moved = false;
  let lastTapAt = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  // 拖曳狀態暫存（支援中間平移、上緣調開始、下緣調結束）
  /** @type {'move' | 'resize-start' | 'resize-end'} */
  let dragMode = 'move';
  let origStartMin = 0;
  let origEndMin = 0;
  let durationMin = 30;
  let origStartTime = '';
  let origEndTime = '';
  let origMinutes = 30;
  let previewStartMin = 0;
  let previewEndMin = 0;
  /** @type {HTMLSpanElement | null} */
  let dragBadge = null;

  const clearPressTimer = () => {
    if (pressTimer !== null) {
      window.clearTimeout(pressTimer);
      pressTimer = null;
    }
  };

  const cleanupDragVisual = () => {
    blockEl.classList.remove(
      'is-dragging',
      'is-pressing',
      'is-resizing',
      'is-resizing-start',
      'is-resizing-end'
    );
    if (dragBadge) {
      dragBadge.remove();
      dragBadge = null;
    }
  };

  const formatDragBadgeText = (sMin, eMin) => {
    const sStr = minutesToTimeStr(sMin);
    const eStr = minutesToTimeStr(eMin);
    if (dragMode === 'resize-start') return `調開始 ${sStr} – ${eStr}`;
    if (dragMode === 'resize-end') return `${sStr} – 調結束 ${eStr}`;
    return `${sStr} – ${eStr}`;
  };

  const finishDragAndSync = async () => {
    const newStartTime = minutesToTimeStr(previewStartMin);
    const newEndTime = minutesToTimeStr(previewEndMin);
    const newMinutes = Math.max(15, previewEndMin - previewStartMin);
    cleanupDragVisual();

    if (newStartTime === origStartTime && newEndTime === origEndTime) {
      renderScheduleView();
      return;
    }

    task.startTime = newStartTime;
    task.endTime = newEndTime;
    task.minutes = newMinutes;
    saveCachedTasksForDate(state.selectedDate, state.tasks);
    renderTasks();
    updateClockDisplay();

    const isConnected = Boolean(gcal?.isConnected());
    const isDemoTask = task.id.startsWith('demo-');
    if (isConnected && task.gcalEventId && !isDemoTask) {
      try {
        await gcal.updateEvent(
          task.gcalEventId,
          {
            title: task.title,
            dateStr: state.selectedDate,
            startTime: newStartTime,
            endTime: newEndTime,
            description: task.description || '',
          },
          task.calendarId || 'primary'
        );
        showToast(`已拖曳並同步「${task.title}」至 ${newStartTime}–${newEndTime}`);
      } catch (/** @type {any} */ err) {
        // 同步失敗時還原回原時段
        task.startTime = origStartTime;
        task.endTime = origEndTime;
        task.minutes = origMinutes;
        saveCachedTasksForDate(state.selectedDate, state.tasks);
        renderTasks();
        updateClockDisplay();
        showToast(`同步 Google 行事曆失敗：${err?.message || '未知錯誤'}`);
      }
    } else {
      showToast(`已調整「${task.title}」至 ${newStartTime}–${newEndTime}`);
    }
  };

  blockEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.stopPropagation();
    pointerActive = true;
    activePointerId = e.pointerId;
    isDragging = false;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;

    // 依按壓位置判定：上緣調開始時間、下緣調結束時間、中間整塊移動
    const rect = blockEl.getBoundingClientRect();
    const relY = e.clientY - rect.top;
    const edgeZone = Math.min(Math.max(rect.height * 0.25, 6), 16);
    if (rect.height >= 24 && relY <= edgeZone) {
      dragMode = 'resize-start';
    } else if (rect.height >= 24 && relY >= rect.height - edgeZone) {
      dragMode = 'resize-end';
    } else {
      dragMode = 'move';
    }

    blockEl.classList.add('is-pressing');

    pressTimer = window.setTimeout(() => {
      pressTimer = null;
      if (!pointerActive || moved) return;

      const sMin = parseTimeToMinutes(task.startTime);
      const eMin = parseTimeToMinutes(task.endTime);
      if (sMin === null || eMin === null) return;

      isDragging = true;
      origStartMin = sMin;
      durationMin = eMin > sMin ? eMin - sMin : 1440 - sMin + eMin;
      origEndMin = origStartMin + durationMin;
      origStartTime = task.startTime;
      origEndTime = task.endTime;
      origMinutes = task.minutes;
      previewStartMin = origStartMin;
      previewEndMin = origEndMin;

      blockEl.classList.remove('is-pressing');
      blockEl.classList.add('is-dragging');
      if (dragMode === 'resize-start') {
        blockEl.classList.add('is-resizing', 'is-resizing-start');
      } else if (dragMode === 'resize-end') {
        blockEl.classList.add('is-resizing', 'is-resizing-end');
      }
      try {
        blockEl.setPointerCapture(activePointerId);
      } catch {
        // 忽略不支援 capture 的裝置
      }
      if (typeof navigator.vibrate === 'function') {
        navigator.vibrate(15);
      }

      dragBadge = document.createElement('span');
      dragBadge.className = 'schedule-block__drag-badge';
      dragBadge.textContent = formatDragBadgeText(previewStartMin, previewEndMin);
      blockEl.appendChild(dragBadge);
    }, LONG_PRESS_MS);
  });

  blockEl.addEventListener('pointermove', (e) => {
    if (!pointerActive || e.pointerId !== activePointerId) return;

    if (isDragging) {
      e.preventDefault();
      const barRect = dom.scheduleBar.getBoundingClientRect();
      if (barRect.height <= 0) return;

      const deltaY = e.clientY - startY;
      const rawDeltaMin = (deltaY / barRect.height) * SCHEDULE_SPAN_MIN;
      const snappedDelta = Math.round(rawDeltaMin / 15) * 15;

      let nextStart = previewStartMin;
      let nextEnd = previewEndMin;

      if (dragMode === 'move') {
        const maxStart = Math.max(SCHEDULE_START_MIN, SCHEDULE_END_MIN - durationMin);
        nextStart = Math.max(
          SCHEDULE_START_MIN,
          Math.min(maxStart, origStartMin + snappedDelta)
        );
        nextEnd = nextStart + durationMin;
      } else if (dragMode === 'resize-start') {
        nextStart = Math.max(
          SCHEDULE_START_MIN,
          Math.min(origEndMin - 15, origStartMin + snappedDelta)
        );
        nextEnd = origEndMin;
      } else {
        nextStart = origStartMin;
        nextEnd = Math.min(
          SCHEDULE_END_MIN,
          Math.max(origStartMin + 15, origEndMin + snappedDelta)
        );
      }

      if (nextStart !== previewStartMin || nextEnd !== previewEndMin) {
        previewStartMin = nextStart;
        previewEndMin = nextEnd;
        const topPct = ((previewStartMin - SCHEDULE_START_MIN) / SCHEDULE_SPAN_MIN) * 100;
        const heightPct = Math.max(
          2.2,
          ((previewEndMin - previewStartMin) / SCHEDULE_SPAN_MIN) * 100
        );
        blockEl.style.top = `calc(${topPct}% + 1px)`;
        blockEl.style.height = `calc(${heightPct}% - 2px)`;
        if (dragBadge) {
          dragBadge.textContent = formatDragBadgeText(previewStartMin, previewEndMin);
        }
      }
      return;
    }

    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 8) {
      moved = true;
      clearPressTimer();
      blockEl.classList.remove('is-pressing');
      pointerActive = false;
    }
  });

  blockEl.addEventListener('pointerup', (e) => {
    if (!pointerActive || e.pointerId !== activePointerId) return;
    e.stopPropagation();
    clearPressTimer();
    pointerActive = false;

    if (isDragging) {
      isDragging = false;
      try {
        blockEl.releasePointerCapture(activePointerId);
      } catch {
        // 忽略
      }
      finishDragAndSync();
      return;
    }

    blockEl.classList.remove('is-pressing');
    if (moved) return;

    const nowMs = Date.now();
    const isDoubleTap =
      nowMs - lastTapAt <= 280 &&
      Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) <= 24;

    if (isDoubleTap) {
      // 點兩下：取消待觸發的單擊，直接開啟「調整任務時間」輸入視窗
      lastTapAt = 0;
      if (singleTapTimer !== null) {
        window.clearTimeout(singleTapTimer);
        singleTapTimer = null;
      }
      exitScheduleInlineEdit();
      state.selectedScheduleTaskId = task.id;
      state.selectedScheduleSlotMin = null;
      state.scheduleSelectionPinned = !isTaskInCurrentTimeWindow(task);
      renderScheduleView();
      openQuickTimeDialog(task);
    } else {
      // 點一下：短暫等待確認沒有第二下，即切換右側任務框顯示該任務（已鎖定時再點一下回到現在）
      lastTapAt = nowMs;
      lastTapX = e.clientX;
      lastTapY = e.clientY;
      singleTapTimer = window.setTimeout(() => {
        singleTapTimer = null;
        exitScheduleInlineEdit();
        if (state.scheduleSelectionPinned && state.selectedScheduleTaskId === task.id) {
          resetScheduleToNow();
        } else {
          state.selectedScheduleTaskId = task.id;
          state.selectedScheduleSlotMin = null;
          state.scheduleSelectionPinned = !isTaskInCurrentTimeWindow(task);
          renderScheduleView();
        }
      }, 280);
    }
  });

  blockEl.addEventListener('pointercancel', () => {
    clearPressTimer();
    pointerActive = false;
    if (isDragging) {
      isDragging = false;
      cleanupDragVisual();
      renderScheduleView();
    } else {
      blockEl.classList.remove('is-pressing');
    }
  });

  // iOS / iPadOS Safari 雙重防護：未縮放時按住即防整頁捲動；放大捲動中僅於長按拖曳時防捲動
  blockEl.addEventListener(
    'touchmove',
    (e) => {
      const isTimelineZoomed = Boolean(dom.scheduleTimelineScroll?.classList.contains('is-zoomed'));
      if (isDragging || (!isTimelineZoomed && pointerActive)) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  blockEl.addEventListener('contextmenu', (e) => e.preventDefault());
}

/**
 * 渲染一日行程垂直時間軸與右側詳情卡
 */
function renderScheduleView() {
  if (!dom.scheduleBlocks) return;

  // 已完成的任務保留顯示（以較暗淡樣式區隔，不隱藏）
  const visibleTasks = state.tasks;

  const dateObj = new Date(`${state.selectedDate}T12:00:00`);
  if (!Number.isNaN(dateObj.getTime())) {
    const y = dateObj.getFullYear();
    const m = dateObj.getMonth() + 1;
    const d = dateObj.getDate();
    const weekdayLabel = new Intl.DateTimeFormat('zh-Hant', { weekday: 'long' }).format(dateObj);
    dom.scheduleDateLabel.textContent = `${y} 年 ${m} 月 ${d} 號 ${weekdayLabel}`;
  } else {
    dom.scheduleDateLabel.textContent = state.selectedDate;
  }

  /** @type {Array<{ task: OrbitTask, startMin: number, endMin: number, fullDurationMin: number }>} */
  const rawItems = [];
  visibleTasks.forEach((task) => {
    const clipped = clipTaskToScheduleWindow(task);
    if (clipped) {
      rawItems.push({ task, ...clipped });
    }
  });

  const laidOut = layoutOverlappingScheduleItems(rawItems);
  renderAllDayEvents();

  // 預設自動連結目前時間的任務（含剛標記完成仍在該時段內者）；若檢視空白時段則保持空白
  const hasSelected = laidOut.some((item) => item.task.id === state.selectedScheduleTaskId);
  const isViewingToday = state.selectedDate === getTodayDateStr();
  const isPinnedSlot = state.scheduleSelectionPinned && state.selectedScheduleSlotMin !== null;
  if (!isPinnedSlot && (!hasSelected || !state.scheduleSelectionPinned)) {
    if (isViewingToday) {
      const currentTask = findCurrentTimeTask(
        laidOut.map((item) => item.task),
        new Date()
      );
      state.selectedScheduleTaskId = currentTask ? currentTask.id : null;
    } else {
      state.selectedScheduleTaskId = laidOut[0]?.task.id ?? null;
    }
    if (!hasSelected) {
      state.scheduleSelectionPinned = false;
    }
  }

  dom.scheduleBlocks.innerHTML = '';

  laidOut.forEach((item) => {
    const { task, startMin, endMin, col, colCount } = item;
    const spanMin = endMin - startMin;
    const topPct = ((startMin - SCHEDULE_START_MIN) / SCHEDULE_SPAN_MIN) * 100;
    const heightPct = Math.max(2.2, (spanMin / SCHEDULE_SPAN_MIN) * 100);
    const widthPct = 100 / colCount;
    const leftPct = col * widthPct;

    const btn = document.createElement('div');
    btn.className = 'schedule-block';
    btn.setAttribute('role', 'option');
    btn.tabIndex = 0;
    const isSelected = task.id === state.selectedScheduleTaskId;
    btn.setAttribute('aria-selected', String(isSelected));
    btn.setAttribute('aria-label', `${task.title} ${task.startTime} 至 ${task.endTime}`);
    btn.dataset.taskId = task.id;
    btn.style.setProperty('--task-color', task.color);
    btn.style.setProperty('--block-ink', getContrastInkColor(task.color));
    btn.style.top = `calc(${topPct}% + 1px)`;
    btn.style.height = `calc(${heightPct}% - 2px)`;
    btn.style.left = `calc(${leftPct}% + 4px)`;
    btn.style.width = `calc(${widthPct}% - 8px)`;

    if (isSelected) btn.classList.add('is-selected');
    if (task.done) btn.classList.add('is-done');
    if (isTaskOngoing(task)) btn.classList.add('is-ongoing');
    if (spanMin < 25) {
      btn.classList.add('is-tiny');
    } else if (spanMin >= 60) {
      btn.classList.add('is-tall');
    }

    const titleEl = document.createElement('span');
    titleEl.className = 'schedule-block__title';
    if (task.done) {
      const textEl = document.createElement('span');
      textEl.className = 'schedule-block__title-text';
      textEl.textContent = task.title;
      titleEl.append(textEl);
    } else {
      titleEl.textContent = task.title;
    }

    btn.title = '點一下檢視詳情・點兩下調整時間・長按上下拖曳改時間';
    btn.appendChild(titleEl);
    attachScheduleBlockPressHandlers(btn, task);
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (state.selectedScheduleTaskId !== task.id) {
          exitScheduleInlineEdit();
          state.selectedScheduleTaskId = task.id;
          state.scheduleSelectionPinned = !isTaskOngoing(task);
          renderScheduleView();
        }
      }
    });

    dom.scheduleBlocks.appendChild(btn);
  });

  const selectedTask =
    laidOut.find((item) => item.task.id === state.selectedScheduleTaskId)?.task ?? null;
  renderScheduleDetail(selectedTask);
  updateScheduleNowLine();
  window.requestAnimationFrame(renderScheduleConnector);
}

/**
 * @param {string} taskId
 */
function selectTaskForClock(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;

  state.activeTaskId = task.id;
  state.selectedScheduleTaskId = task.id;
  setMode('schedule');
}

/**
 * 切換任務完成狀態，並同步更新 Google 行事曆標題為「[已完成] 原̶標̶題̶」（取消時精準還原）
 * @param {string} taskId
 */
async function toggleTaskDone(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;

  const nextDone = !task.done;
  const prevMeta = taskMetaMap[task.gcalEventId] || {};
  const origGcalColorId =
    prevMeta.origGcalColorId !== undefined
      ? prevMeta.origGcalColorId
      : task.gcalColorId || null;
  const currentCalId = task.calendarId || 'primary';
  const origCalendarId =
    prevMeta.origCalendarId ||
    (gcal?.doneCalendarId && currentCalId === gcal.doneCalendarId ? 'primary' : currentCalId);

  task.done = nextDone;
  taskMetaMap[task.gcalEventId] = {
    done: nextDone,
    color: task.color,
    customColor: prevMeta.customColor || null,
    origGcalColorId,
    origCalendarId,
  };

  // 若正在檢視非目前時段的任務則維持鎖定；若原本就是預設追蹤現在，則讓 findCurrentTimeTask 自然保留至時段結束
  if (state.selectedScheduleTaskId === task.id && !isTaskInCurrentTimeWindow(task)) {
    state.scheduleSelectionPinned = true;
  }
  if (nextDone && state.activeTaskId === task.id) {
    state.activeTaskId = null;
  }

  persistTaskMeta();
  saveCachedTasksForDate(state.selectedDate, state.tasks);
  renderTasks();
  updateClockDisplay();

  const isDemoTask = task.id.startsWith('demo-');
  if (gcal?.isConnected() && task.gcalEventId && !isDemoTask) {
    try {
      const sourceCalId = task.calendarId || 'primary';
      if (nextDone) {
        const doneCalId = await gcal.getOrCreateDoneCalendarId(true);
        if (doneCalId && sourceCalId !== doneCalId) {
          const movedId = await gcal.moveEventToCalendar(task.gcalEventId, sourceCalId, doneCalId);
          task.gcalEventId = movedId;
          task.calendarId = doneCalId;
        }
        saveCachedTasksForDate(state.selectedDate, state.tasks);
        showToast(`已將「${task.title}」移至「已完成」日曆`);
      } else {
        const targetCalId = origCalendarId || 'primary';
        if (sourceCalId !== targetCalId) {
          const movedId = await gcal.moveEventToCalendar(task.gcalEventId, sourceCalId, targetCalId);
          task.gcalEventId = movedId;
          task.calendarId = targetCalId;
        }
        saveCachedTasksForDate(state.selectedDate, state.tasks);
        showToast(`已將「${task.title}」移回原本日曆`);
      }
    } catch (/** @type {any} */ err) {
      const msg = err?.message || '未知錯誤';
      showToast(
        nextDone
          ? `已在本機標記完成（移動至「已完成」日曆失敗，請點右上角重新連結授權：${msg}）`
          : `已在本機取消完成（移回主日曆失敗：${msg}）`
      );
    }
  } else {
    showToast(nextDone ? `已標記「${task.title}」為已完成` : `已取消「${task.title}」的完成狀態`);
  }
}

function syncMinutesFromTimeRange() {
  const s = parseTimeToMinutes(dom.taskStartInput.value);
  const e = parseTimeToMinutes(dom.taskEndInput.value);
  if (s === null || e === null) return;
  const diff = e > s ? e - s : 1440 - s + e;
  if (diff > 0 && diff <= 720) {
    dom.taskMinutesInput.value = String(diff);
  }
}

/**
 * 產生預設的下一個半點時間區間（例如現在 11:05 → 11:30 ~ 12:00）
 * @returns {{ start: string, end: string }}
 */
function getDefaultNextSlot() {
  const now = new Date();
  const totalMins = now.getHours() * 60 + now.getMinutes();
  const nextSlot = (Math.ceil((totalMins + 1) / 30) * 30) % 1440;
  const endSlot = (nextSlot + 30) % 1440;
  const fmt = (/** @type {number} */ m) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return { start: fmt(nextSlot), end: fmt(endSlot) };
}

/**
 * 渲染 Google 日曆設定視窗中的多日曆勾選清單
 */
async function renderGcalCalendarSelector() {
  if (!dom.gcalCalendarsField || !dom.gcalCalendarList) return;
  if (!gcal?.isConnected()) {
    dom.gcalCalendarsField.hidden = true;
    dom.gcalCalendarList.innerHTML = '';
    return;
  }

  dom.gcalCalendarsField.hidden = false;
  dom.gcalCalendarList.innerHTML = '<div class="gcal-calendar-item">正在載入日曆清單…</div>';

  try {
    const calendars = await gcal.listCalendars(true);
    const savedSelected = gcal.getSelectedCalendarIds();
    const selectedSet = new Set(
      savedSelected
        ? savedSelected
        : calendars
            .filter((/** @type {any} */ c) => c.selected || c.primary || c.isDoneCalendar)
            .map((/** @type {any} */ c) => c.id)
    );

    dom.gcalCalendarList.innerHTML = '';
    for (const cal of calendars) {
      const label = document.createElement('label');
      label.className = 'gcal-calendar-item';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = cal.id;
      cb.checked = selectedSet.has(cal.id);
      cb.addEventListener('change', () => {
        const checkedIds = Array.from(
          dom.gcalCalendarList.querySelectorAll('input[type="checkbox"]:checked')
        ).map((el) => /** @type {HTMLInputElement} */ (el).value);
        gcal.setSelectedCalendarIds(checkedIds);
        pullFromGoogleCalendar(true);
      });

      const dot = document.createElement('span');
      dot.className = 'gcal-calendar-item__dot';
      dot.style.backgroundColor = cal.backgroundColor || '#38bdf8';

      const name = document.createElement('span');
      name.className = 'gcal-calendar-item__name';
      name.textContent = cal.summary;

      label.append(cb, dot, name);

      if (cal.primary) {
        const badge = document.createElement('span');
        badge.className = 'gcal-calendar-item__badge';
        badge.textContent = '主日曆';
        label.appendChild(badge);
      } else if (cal.isDoneCalendar) {
        const badge = document.createElement('span');
        badge.className = 'gcal-calendar-item__badge';
        badge.textContent = '已完成';
        label.appendChild(badge);
      } else if (cal.accessRole !== 'owner' && cal.accessRole !== 'writer') {
        const badge = document.createElement('span');
        badge.className = 'gcal-calendar-item__badge';
        badge.textContent = '唯讀';
        label.appendChild(badge);
      }

      dom.gcalCalendarList.appendChild(label);
    }
  } catch {
    dom.gcalCalendarList.innerHTML =
      '<div class="gcal-calendar-item">無法讀取日曆清單，請點下方「中斷連結」後重新授權一次。</div>';
  }
}

/**
 * 開啟 Google 日曆設定視窗
 */
function openGcalDialog() {
  dom.gcalClientIdInput.value = gcal?.getClientId() || '';
  dom.gcalDateInput.value = state.selectedDate;
  dom.currentOriginCode.textContent = window.location.origin;
  updateGcalUi();
  dom.gcalDialog.showModal();
  renderGcalCalendarSelector();
}

/**
 * @param {OrbitTask} [editingTask]
 * @param {number} [presetStartMin] - 長按時間條空白處時預填的開始分鐘數
 */
function openTaskDialog(editingTask, presetStartMin) {
  if (!gcal?.isConnected()) {
    showToast('請先連結 Google 日曆，所有待辦皆同步至你的日曆');
    openGcalDialog();
    return;
  }

  if (editingTask) {
    dom.taskDialogTitle.textContent = '編輯任務';
    dom.taskIdInput.value = editingTask.id;
    dom.taskTitleInput.value = editingTask.title;
    dom.taskDescriptionInput.value = editingTask.description || '';
    dom.taskStartInput.value = editingTask.startTime;
    dom.taskEndInput.value = editingTask.endTime;
    dom.taskMinutesInput.value = String(editingTask.minutes);
    setColorPickerValue(dom.taskForm, 'taskColor', editingTask);
    dom.deleteTaskBtn.hidden = false;
  } else {
    const slot =
      typeof presetStartMin === 'number'
        ? {
            start: minutesToTimeStr(presetStartMin),
            end: minutesToTimeStr(presetStartMin + 30),
          }
        : getDefaultNextSlot();
    dom.taskDialogTitle.textContent = '加入任務';
    dom.taskIdInput.value = '';
    dom.taskTitleInput.value = '';
    dom.taskDescriptionInput.value = '';
    dom.taskStartInput.value = slot.start;
    dom.taskEndInput.value = slot.end;
    dom.taskMinutesInput.value = '30';
    const firstRadio = /** @type {HTMLInputElement | null} */ (
      dom.taskForm.querySelector('input[name="taskColor"]')
    );
    if (firstRadio) firstRadio.checked = true;
    dom.deleteTaskBtn.hidden = true;
  }

  dom.taskDialog.showModal();
  dom.taskTitleInput.focus();
}

/**
 * 確認並刪除指定任務（同步從 Google 行事曆與本機移除）
 * @param {string} taskId
 * @returns {Promise<boolean>}
 */
async function deleteTaskById(taskId) {
  const target = state.tasks.find((t) => t.id === taskId);
  if (!target) return false;

  const confirmed = window.confirm(`確定要刪除「${target.title}」嗎？此動作將同步從 Google 行事曆移除。`);
  if (!confirmed) return false;

  const isDemoTask = target.id.startsWith('demo-');
  try {
    if (gcal?.isConnected() && target.gcalEventId && !isDemoTask) {
      await gcal.deleteEvent(target.gcalEventId, target.calendarId || 'primary');
    }
    state.tasks = state.tasks.filter((t) => t.id !== taskId);
    delete taskMetaMap[target.gcalEventId];
    if (state.activeTaskId === taskId) {
      state.activeTaskId = null;
    }
    if (state.selectedScheduleTaskId === taskId) {
      exitScheduleInlineEdit();
      state.selectedScheduleTaskId = null;
      state.scheduleSelectionPinned = false;
    }
    persistTaskMeta();
    saveCachedTasksForDate(state.selectedDate, state.tasks);
    renderTasks();
    updateClockDisplay();
    showToast(`已刪除「${target.title}」並同步至 Google 行事曆`);
    return true;
  } catch (/** @type {any} */ err) {
    showToast(`刪除失敗：${err?.message || '未知錯誤'}`);
    return false;
  }
}

function updateGcalUi() {
  const connected = Boolean(gcal?.isConnected());
  const hasSession = Boolean(gcal?.hasSavedSession());
  dom.gcalStatusBtn.classList.toggle('is-connected', connected);
  dom.gcalStatusBtn.classList.toggle('is-syncing', state.gcalSyncing);
  dom.gcalStatusLabel.textContent = state.gcalSyncing
    ? '同步中...'
    : connected
      ? '日曆已同步'
      : hasSession
        ? '點此續期同步'
        : 'Google 日曆';

  if (dom.quickSyncBtn) {
    dom.quickSyncBtn.hidden = !connected;
  }
  dom.gcalStatusBox.classList.toggle('is-connected', connected);
  dom.gcalBadgeText.textContent = connected ? '已連結' : '尚未連結';
  dom.gcalStatusDetail.textContent = connected
    ? `正與 Google 日曆雙向同步（${state.selectedDate}）`
    : '請連結 Google 帳號以載入並同步今日行程。';

  dom.gcalSyncNowBtn.hidden = !connected;
  dom.gcalDisconnectBtn.hidden = !connected;
  dom.gcalConnectBtn.textContent = connected ? '重新授權' : '連結 Google 帳號';
}

/** @type {Record<string, Array<{ title: string, color: string, calendarSummary: string }>>} */
const allDayEventsByDate = {};

/**
 * 渲染任務框上方右邊的當日「全日行程」標籤（取代原本幾項行程）
 */
function renderAllDayEvents() {
  if (!dom.scheduleAllDayList) return;
  const items = allDayEventsByDate[state.selectedDate] || [];
  dom.scheduleAllDayList.innerHTML = '';
  if (items.length === 0) {
    dom.scheduleAllDayList.hidden = true;
    return;
  }
  dom.scheduleAllDayList.hidden = false;
  for (const item of items) {
    const pill = document.createElement('span');
    pill.className = 'schedule-allday-pill';
    pill.style.setProperty('--allday-color', item.color || '#38bdf8');
    pill.title = item.calendarSummary ? `${item.calendarSummary}｜${item.title}` : item.title;

    const dot = document.createElement('span');
    dot.className = 'schedule-allday-pill__dot';
    const text = document.createElement('span');
    text.textContent = item.title;
    pill.append(dot, text);
    dom.scheduleAllDayList.appendChild(pill);
  }
}

/**
 * 將分鐘數格式化為純數字小時（不帶 h 單位，例如 0、0.5、1.5、2）
 * @param {number} mins
 * @returns {string}
 */
function formatGoalStatMinutes(mins) {
  const safe = Math.max(0, Math.round(mins));
  if (safe === 0) return '0';
  const hours = safe / 60;
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * 背景拉取並更新「目標推進統計」（日／週／月／總，自 2026/12/07 起）
 */
async function refreshGoalStats() {
  if (!dom.goalStatsCard) return;
  if (!gcal?.isConnected() || typeof gcal.fetchGoalProgressStats !== 'function') {
    dom.goalStatsCard.hidden = true;
    return;
  }
  dom.goalStatsCard.hidden = false;
  try {
    const stats = await gcal.fetchGoalProgressStats(state.selectedDate, '2026-12-07');
    const dayStr = formatGoalStatMinutes(stats.dayMin);
    if (dom.goalStatTodaySummary) dom.goalStatTodaySummary.textContent = `今日 ${dayStr}`;
    if (dom.goalStatDay) dom.goalStatDay.textContent = dayStr;
    if (dom.goalStatWeek) dom.goalStatWeek.textContent = formatGoalStatMinutes(stats.weekMin);
    if (dom.goalStatMonth) dom.goalStatMonth.textContent = formatGoalStatMinutes(stats.monthMin);
    if (dom.goalStatTotal) dom.goalStatTotal.textContent = formatGoalStatMinutes(stats.totalMin);
  } catch {
    // 忽略背景統計錯誤，保留上次顯示值
  }
}

/**
 * 依日曆名稱與任務標題自動決定專屬類別顏色：
 * - 目標／推進 → 黃色 (#eab308)
 * - 用餐／休息 → 綠色 (#22c55e)
 * @param {string} title
 * @param {string} calendarSummary
 * @param {string} fallbackColor
 * @returns {string}
 */
function resolveCategoryColor(title, calendarSummary, fallbackColor) {
  const haystack = `${calendarSummary || ''} ${title || ''}`;
  if (/目標|推進/.test(haystack)) {
    return '#eab308';
  }
  if (/用餐|吃飯|早餐|午餐|晚餐|宵夜|休息|午休|小睡/.test(haystack)) {
    return '#22c55e';
  }
  return fallbackColor;
}

/**
 * 從 Google 日曆拉取指定日期事件（作為唯一資料來源，不混入單機任務）
 * @param {boolean} [silent=false]
 */
async function pullFromGoogleCalendar(silent = false) {
  if (!gcal?.isConnected()) return;
  state.gcalSyncing = true;
  updateGcalUi();

  try {
    const events = await gcal.listDayEvents(state.selectedDate);
    if (typeof gcal.getLastAllDayEvents === 'function') {
      allDayEventsByDate[state.selectedDate] = gcal.getLastAllDayEvents();
    }

    /** @type {OrbitTask[]} */
    const syncedTasks = events.map((/** @type {any} */ ev, /** @type {number} */ idx) => {
      const savedMeta = taskMetaMap[ev.gcalEventId];
      const isDone = Boolean(ev.isFromDoneCalendar) || hasDonePrefix(ev.title);
      const cleanTitle = stripDoneFormatting(ev.title);
      const gcalHex = ev.gcalColorId ? GCAL_COLOR_ID_TO_HEX[ev.gcalColorId] : '';
      const baseColor = ev.calendarColor || (savedMeta ? savedMeta.color : PALETTE[idx % PALETTE.length]);
      const color =
        gcalHex ||
        savedMeta?.customColor ||
        resolveCategoryColor(cleanTitle, ev.calendarSummary || '', baseColor);
      const origGcalColorId =
        savedMeta?.origGcalColorId !== undefined
          ? savedMeta.origGcalColorId
          : ev.gcalColorId || null;
      const origCalendarId = ev.isFromDoneCalendar
        ? (savedMeta?.origCalendarId || 'primary')
        : (ev.calendarId || 'primary');
      taskMetaMap[ev.gcalEventId] = {
        done: isDone,
        color,
        customColor: savedMeta?.customColor || null,
        origGcalColorId,
        origCalendarId,
      };

      return {
        id: `gcal-${ev.gcalEventId}`,
        gcalEventId: ev.gcalEventId,
        calendarId: ev.calendarId || 'primary',
        title: cleanTitle,
        startTime: ev.startTime,
        endTime: ev.endTime,
        minutes: ev.minutes,
        description: ev.description || '',
        htmlLink: ev.htmlLink || '',
        eventType: ev.eventType || 'default',
        gcalColorId: ev.gcalColorId,
        color,
        done: isDone,
      };
    });
    persistTaskMeta();

    state.tasks = syncedTasks;
    saveCachedTasksForDate(state.selectedDate, syncedTasks);
    if (state.activeTaskId && !state.tasks.some((t) => t.id === state.activeTaskId)) {
      state.activeTaskId = null;
    }

    renderTasks();
    updateClockDisplay();
    refreshGoalStats();
    if (!silent) {
      showToast(`已從 Google 日曆同步 ${syncedTasks.length} 筆行程`);
    }
  } catch (/** @type {any} */ err) {
    if (!silent) {
      showToast(err?.message || '同步 Google 日曆失敗');
    }
  } finally {
    state.gcalSyncing = false;
    updateGcalUi();
  }
}

/**
 * @param {HTMLDialogElement} dialog
 */
function attachDialogLightDismissFallback(dialog) {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    const isInside =
      rect.top <= event.clientY &&
      event.clientY <= rect.top + rect.height &&
      rect.left <= event.clientX &&
      event.clientX <= rect.left + rect.width;
    if (!isInside) {
      dialog.close();
    }
  });
}

function updateWakeLockUi() {
  if (!dom.wakeLockToggleBtn || !dom.wakeLockLabel) return;
  const active = Boolean(state.keepAwake);
  dom.wakeLockToggleBtn.setAttribute('aria-pressed', String(active));
  dom.wakeLockLabel.textContent = active ? '螢幕防休眠：ON' : '螢幕防休眠：OFF';
}

/**
 * 申請螢幕防休眠鎖定（Screen Wake Lock API）
 * @param {boolean} [silent=false]
 */
async function requestScreenWakeLock(silent = false) {
  const nav = /** @type {any} */ (navigator);
  if (!nav?.wakeLock?.request) {
    state.keepAwake = false;
    updateWakeLockUi();
    if (!silent) {
      showToast('此瀏覽器不支援螢幕防休眠（請使用新版 Safari 或 Chrome）');
    }
    return;
  }
  try {
    if (wakeLockSentinel) {
      await wakeLockSentinel.release().catch(() => {});
      wakeLockSentinel = null;
    }
    wakeLockSentinel = await nav.wakeLock.request('screen');
    wakeLockSentinel.addEventListener('release', () => {
      wakeLockSentinel = null;
    });
    state.keepAwake = true;
    updateWakeLockUi();
    if (!silent) {
      showToast('已開啟螢幕防休眠，畫面將保持常亮');
    }
  } catch {
    state.keepAwake = false;
    updateWakeLockUi();
    if (!silent) {
      showToast('無法啟用螢幕防休眠（可能因省電模式限制）');
    }
  }
}

/**
 * 釋放螢幕防休眠鎖定
 * @param {boolean} [silent=false]
 */
async function releaseScreenWakeLock(silent = false) {
  state.keepAwake = false;
  if (wakeLockSentinel) {
    try {
      await wakeLockSentinel.release();
    } catch {
      // 忽略釋放錯誤
    }
    wakeLockSentinel = null;
  }
  updateWakeLockUi();
  if (!silent) {
    showToast('已關閉螢幕防休眠');
  }
}

/**
 * 切換螢幕防休眠開關
 */
async function toggleScreenWakeLock() {
  if (state.keepAwake) {
    await releaseScreenWakeLock(false);
  } else {
    await requestScreenWakeLock(false);
  }
}

function toggleColorScheme() {
  const meta = /** @type {HTMLMetaElement | null} */ (
    document.querySelector('meta[name="color-scheme"]')
  );
  if (!meta) return;

  const systemIsDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const systemScheme = systemIsDark ? 'dark' : 'light';

  let stored = null;
  try {
    stored = localStorage.getItem(STORAGE_KEYS.colorScheme);
  } catch {
    stored = null;
  }

  const currentRendered = stored === 'light' || stored === 'dark' ? stored : systemScheme;
  const targetScheme = currentRendered === 'dark' ? 'light' : 'dark';

  if (targetScheme === systemScheme) {
    meta.content = 'light dark';
    try {
      localStorage.removeItem(STORAGE_KEYS.colorScheme);
    } catch {
      // 忽略
    }
  } else {
    meta.content = targetScheme;
    try {
      localStorage.setItem(STORAGE_KEYS.colorScheme, targetScheme);
    } catch {
      // 忽略
    }
  }
}

function bindEvents() {
  dom.openAddTaskBtn.addEventListener('click', () => openTaskDialog());

  dom.taskStartInput.addEventListener('change', syncMinutesFromTimeRange);
  dom.taskEndInput.addEventListener('change', syncMinutesFromTimeRange);

  // 純 Google 日曆雙向新增／編輯
  dom.taskForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!gcal?.isConnected()) {
      dom.taskDialog.close();
      showToast('請先連結 Google 日曆');
      openGcalDialog();
      return;
    }

    const title = dom.taskTitleInput.value.trim();
    const description = dom.taskDescriptionInput.value.trim();
    const startTime = dom.taskStartInput.value.trim();
    const endTime = dom.taskEndInput.value.trim();
    const minutes = Math.max(1, Math.min(720, Math.round(Number(dom.taskMinutesInput.value) || 30)));
    const checkedColor = /** @type {HTMLInputElement | null} */ (
      dom.taskForm.querySelector('input[name="taskColor"]:checked')
    );
    const existingId = dom.taskIdInput.value;
    const color = checkedColor ? checkedColor.value : existingId ? '' : '#039be5';

    if (!title || !startTime || !endTime) {
      showToast('請填寫名稱、開始時間與結束時間');
      return;
    }

    dom.taskDialog.close();

    if (existingId) {
      const target = state.tasks.find((t) => t.id === existingId);
      if (!target) return;
      const finalColor = color || target.color;
      const colorId = color ? getGcalColorIdForHex(color) : target.gcalColorId || null;
      try {
        /** @type {any} */
        const updatePayload = {
          title: formatGcalSummary(title, target.done),
          dateStr: state.selectedDate,
          startTime,
          endTime,
          description,
        };
        if (color && colorId) {
          updatePayload.colorId = colorId;
        }
        await gcal.updateEvent(
          target.gcalEventId,
          updatePayload,
          target.calendarId || 'primary'
        );
        target.title = title;
        target.description = description;
        target.startTime = startTime;
        target.endTime = endTime;
        target.minutes = minutes;
        target.color = finalColor;
        if (colorId) target.gcalColorId = colorId;
        const prevMeta = taskMetaMap[target.gcalEventId] || {};
        taskMetaMap[target.gcalEventId] = {
          ...prevMeta,
          done: target.done,
          color: finalColor,
          customColor: color || prevMeta.customColor || null,
          origGcalColorId: colorId || prevMeta.origGcalColorId || null,
        };
        persistTaskMeta();

        renderTasks();
        updateClockDisplay();
        showToast('已更新並同步至 Google 日曆');
      } catch (/** @type {any} */ err) {
        showToast(`更新 Google 日曆失敗：${err?.message || '未知錯誤'}`);
      }
    } else {
      const colorId = getGcalColorIdForHex(color);
      try {
        const gcalEventId = await gcal.createEvent({
          title,
          dateStr: state.selectedDate,
          startTime,
          endTime,
          description,
          colorId,
        });
        taskMetaMap[gcalEventId] = {
          done: false,
          color,
          customColor: color,
          origGcalColorId: colorId,
          origCalendarId: 'primary',
        };
        persistTaskMeta();

        state.tasks.push({
          id: `gcal-${gcalEventId}`,
          gcalEventId,
          calendarId: 'primary',
          title,
          description,
          startTime,
          endTime,
          minutes,
          gcalColorId: colorId,
          color,
          done: false,
        });
        renderTasks();
        updateClockDisplay();
        showToast('已新增並同步至 Google 日曆');
      } catch (/** @type {any} */ err) {
        showToast(`寫入 Google 日曆失敗：${err?.message || '未知錯誤'}`);
      }
    }
  });

  // 刪除（同步從 Google 日曆移除）
  dom.deleteTaskBtn.addEventListener('click', async () => {
    const id = dom.taskIdInput.value;
    if (!id) return;
    const deleted = await deleteTaskById(id);
    if (deleted) {
      dom.taskDialog.close();
    }
  });

  // 調整任務時間彈窗：刪除按鈕
  dom.quickTimeDeleteBtn?.addEventListener('click', async () => {
    if (!quickTimeTaskId) return;
    if (dom.quickTimeDeleteBtn) dom.quickTimeDeleteBtn.disabled = true;
    try {
      const deleted = await deleteTaskById(quickTimeTaskId);
      if (deleted) {
        closeQuickTimeDialog();
      }
    } finally {
      if (dom.quickTimeDeleteBtn) dom.quickTimeDeleteBtn.disabled = false;
    }
  });

  // 右側任務框內嵌編輯表單：刪除按鈕
  dom.scheduleInlineDeleteBtn?.addEventListener('click', async () => {
    if (!state.selectedScheduleTaskId) return;
    await deleteTaskById(state.selectedScheduleTaskId);
  });

  dom.closeTaskDialogBtn.addEventListener('click', () => dom.taskDialog.close());

  // 重新載入頁面按鈕（方便 iPad / iPhone 主畫面全螢幕模式隨時刷新）
  dom.reloadPageBtn?.addEventListener('click', () => {
    window.location.reload();
  });

  // Google 日曆設定 Dialog（若曾連結但權杖已到期，點一下直接一鍵續期）
  dom.gcalStatusBtn.addEventListener('click', async () => {
    if (!gcal?.isConnected() && gcal?.hasSavedSession()) {
      const savedId = gcal.getClientId();
      try {
        await gcal.connect(savedId);
        updateGcalUi();
        await pullFromGoogleCalendar(false);
        return;
      } catch {
        // 若使用者取消或失敗，開啟設定視窗
      }
    }
    openGcalDialog();
  });
  dom.closeGcalDialogBtn.addEventListener('click', () => dom.gcalDialog.close());

  dom.copyOriginBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      showToast('已複製目前網址來源');
    } catch {
      showToast('請手動選取並複製網址');
    }
  });

  dom.gcalDateInput.addEventListener('change', () => {
    if (dom.gcalDateInput.value) {
      state.selectedDate = dom.gcalDateInput.value;
      updateGcalUi();
      if (gcal?.isConnected()) {
        pullFromGoogleCalendar(false);
      }
    }
  });

  dom.gcalConnectBtn.addEventListener('click', async () => {
    const clientId = dom.gcalClientIdInput.value.trim();
    if (!clientId) {
      showToast('請先填入 Google OAuth Client ID');
      dom.gcalClientIdInput.focus();
      return;
    }
    try {
      await gcal.connect(clientId);
      updateGcalUi();
      await pullFromGoogleCalendar(false);
      dom.gcalDialog.close();
    } catch (/** @type {any} */ err) {
      showToast(err?.message || 'Google 授權未完成');
    }
  });

  dom.gcalSyncNowBtn.addEventListener('click', () => {
    pullFromGoogleCalendar(false);
  });

  dom.gcalDisconnectBtn.addEventListener('click', () => {
    gcal?.disconnect();
    state.tasks = [];
    state.activeTaskId = null;
    updateGcalUi();
    renderTasks();
    updateClockDisplay();
    showToast('已中斷 Google 日曆連結');
  });

  dom.soundToggleBtn.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    dom.soundToggleBtn.setAttribute('aria-pressed', String(state.soundEnabled));
    persistPrefs();
    showToast(state.soundEnabled ? '已開啟提示音效' : '已靜音');
  });

  dom.themeToggleBtn.addEventListener('click', toggleColorScheme);

  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEYS.colorScheme) {
      const meta = /** @type {HTMLMetaElement | null} */ (
        document.querySelector('meta[name="color-scheme"]')
      );
      if (meta) meta.content = event.newValue ?? 'light dark';
    }
  });

  // 一日行程詳情卡：點擊標題／時間／任務內容皆可展開內嵌編輯
  dom.scheduleDetailTitleBtn.addEventListener('click', () => enterScheduleInlineEdit('title'));
  dom.scheduleDetailTimeBtn?.addEventListener('click', () => enterScheduleInlineEdit('time'));
  dom.scheduleNoteBtn?.addEventListener('click', () => enterScheduleInlineEdit('desc'));
  if (dom.scheduleNoteEditBtn) {
    dom.scheduleNoteEditBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      enterScheduleInlineEdit('desc');
    });
  }
  dom.scheduleInlineCancelBtn.addEventListener('click', exitScheduleInlineEdit);
  dom.scheduleInlineForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveScheduleInlineEdit();
  });
  dom.scheduleInlineForm.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      exitScheduleInlineEdit();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      saveScheduleInlineEdit();
    }
  });

  // 日期切換按鈕（前一週／昨日／Today／明日／下一週）
  const applySelectedDate = (/** @type {string} */ nextDateStr) => {
    state.selectedDate = nextDateStr;
    if (dom.gcalDateInput) dom.gcalDateInput.value = state.selectedDate;
    exitScheduleInlineEdit();
    state.tasks = loadCachedTasksForDate(state.selectedDate);
    state.selectedScheduleTaskId = null;
    state.scheduleSelectionPinned = false;
    updateGcalUi();
    renderScheduleView();
    if (gcal?.isConnected()) {
      pullFromGoogleCalendar(false);
    }
  };

  const shiftSelectedDate = (/** @type {number} */ deltaDays) => {
    const base = new Date(`${state.selectedDate}T12:00:00`);
    if (Number.isNaN(base.getTime())) return;
    base.setDate(base.getDate() + deltaDays);
    const y = base.getFullYear();
    const m = String(base.getMonth() + 1).padStart(2, '0');
    const d = String(base.getDate()).padStart(2, '0');
    applySelectedDate(`${y}-${m}-${d}`);
  };

  // 左側時間條雙指上下伸展縮放（iPhone／iPad 觸控 pinch-to-zoom，以及觸控板雙指縮放）
  if (dom.scheduleTimelineScroll) {
    const MIN_TIMELINE_ZOOM = 1;
    const MAX_TIMELINE_ZOOM = 3.2;
    let timelineZoom = 1;
    let pinchActive = false;
    let pinchStartDist = 0;
    let pinchStartZoom = 1;

    /**
     * 套用時間條縮放倍率並維持雙指焦點位置
     * @param {number} rawZoom
     * @param {number} [anchorClientY]
     */
    const applyTimelineZoom = (rawZoom, anchorClientY) => {
      const scrollEl = dom.scheduleTimelineScroll;
      if (!scrollEl) return;

      const clamped = Math.max(MIN_TIMELINE_ZOOM, Math.min(MAX_TIMELINE_ZOOM, rawZoom));
      const nextZoom = clamped < 1.05 ? 1 : Math.round(clamped * 100) / 100;

      const rect = scrollEl.getBoundingClientRect();
      const offsetY =
        typeof anchorClientY === 'number'
          ? Math.max(0, Math.min(rect.height, anchorClientY - rect.top))
          : rect.height / 2;
      const prevScrollH = scrollEl.scrollHeight || rect.height;
      const focusRatio = prevScrollH > 0 ? (scrollEl.scrollTop + offsetY) / prevScrollH : 0;

      timelineZoom = nextZoom;
      scrollEl.style.setProperty('--timeline-zoom', String(nextZoom));
      const isZoomed = nextZoom > 1.01;
      scrollEl.classList.toggle('is-zoomed', isZoomed);

      const baseH = scrollEl.clientHeight || rect.height || 440;
      const scaledPx = Math.round(baseH * nextZoom);
      if (isZoomed) {
        if (dom.scheduleAxis) dom.scheduleAxis.style.height = `${scaledPx}px`;
        if (dom.scheduleBar) dom.scheduleBar.style.height = `${scaledPx}px`;
      } else {
        if (dom.scheduleAxis) dom.scheduleAxis.style.height = '';
        if (dom.scheduleBar) dom.scheduleBar.style.height = '';
      }

      if (dom.scheduleZoomResetBtn) {
        dom.scheduleZoomResetBtn.hidden = !isZoomed;
        if (isZoomed) {
          dom.scheduleZoomResetBtn.textContent = `${nextZoom.toFixed(1)}x ↺`;
        }
      }

      if (isZoomed) {
        scrollEl.scrollTop = Math.max(0, focusRatio * scaledPx - offsetY);
      } else {
        scrollEl.scrollTop = 0;
      }

      window.requestAnimationFrame(renderScheduleConnector);
    };

    window.addEventListener('resize', () => {
      if (timelineZoom > 1.01) {
        applyTimelineZoom(timelineZoom);
      }
    });

    dom.scheduleTimelineScroll.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 2) {
          pinchActive = true;
          const [t0, t1] = [e.touches[0], e.touches[1]];
          pinchStartDist = Math.max(24, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
          pinchStartZoom = timelineZoom;
        }
      },
      { passive: true }
    );

    dom.scheduleTimelineScroll.addEventListener(
      'touchmove',
      (e) => {
        if (!pinchActive || e.touches.length !== 2) return;
        e.preventDefault();
        const [t0, t1] = [e.touches[0], e.touches[1]];
        const dist = Math.max(24, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
        const midY = (t0.clientY + t1.clientY) / 2;
        applyTimelineZoom(pinchStartZoom * (dist / pinchStartDist), midY);
      },
      { passive: false }
    );

    const endPinch = (/** @type {TouchEvent} */ e) => {
      if (e.touches.length < 2) {
        pinchActive = false;
      }
    };
    dom.scheduleTimelineScroll.addEventListener('touchend', endPinch, { passive: true });
    dom.scheduleTimelineScroll.addEventListener('touchcancel', endPinch, { passive: true });

    // 捲動時即時更新右側引導連線
    dom.scheduleTimelineScroll.addEventListener(
      'scroll',
      () => {
        window.requestAnimationFrame(renderScheduleConnector);
      },
      { passive: true }
    );

    // 支援 Mac 觸控板雙指縮放（Ctrl + Wheel）
    dom.scheduleTimelineScroll.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.01);
        applyTimelineZoom(timelineZoom * factor, e.clientY);
      },
      { passive: false }
    );

    dom.scheduleZoomResetBtn?.addEventListener('click', () => {
      applyTimelineZoom(1);
    });
  }

  // 左側時間條水平滑動切換日期：向右滑→昨天、向左滑→明天（附跟手位移、浮動提示與滑入動畫）
  if (dom.scheduleBar) {
    let swipeActive = false;
    let swipeHorizontal = false;
    let swipePointerId = -1;
    let swipeStartX = 0;
    let swipeStartY = 0;

    const swipeHint = document.createElement('div');
    swipeHint.className = 'schedule-swipe-hint';
    swipeHint.setAttribute('aria-hidden', 'true');
    dom.scheduleBar.appendChild(swipeHint);

    const resetSwipeVisual = () => {
      swipeActive = false;
      swipeHorizontal = false;
      if (dom.scheduleBlocks) {
        dom.scheduleBlocks.classList.remove('is-swiping');
        dom.scheduleBlocks.style.transform = '';
        dom.scheduleBlocks.style.opacity = '';
      }
      swipeHint.classList.remove('is-visible', 'is-ready');
    };

    const triggerSlideIn = (/** @type {'left' | 'right'} */ dir) => {
      if (!dom.scheduleBlocks) return;
      const cls = dir === 'right' ? 'is-slide-in-right' : 'is-slide-in-left';
      dom.scheduleBlocks.classList.remove('is-slide-in-left', 'is-slide-in-right');
      void dom.scheduleBlocks.offsetWidth;
      dom.scheduleBlocks.classList.add(cls);
      window.setTimeout(() => {
        dom.scheduleBlocks?.classList.remove(cls);
      }, 280);
    };

    dom.scheduleBar.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        swipeActive = true;
        swipeHorizontal = false;
        swipePointerId = e.pointerId;
        swipeStartX = e.clientX;
        swipeStartY = e.clientY;
      },
      { capture: true }
    );

    dom.scheduleBar.addEventListener(
      'pointermove',
      (e) => {
        if (!swipeActive || e.pointerId !== swipePointerId) return;
        if (dom.scheduleBar.querySelector('.schedule-block.is-dragging')) {
          resetSwipeVisual();
          return;
        }

        const dx = e.clientX - swipeStartX;
        const dy = e.clientY - swipeStartY;

        if (!swipeHorizontal) {
          if (Math.abs(dx) >= 12 && Math.abs(dx) > Math.abs(dy) * 1.25) {
            swipeHorizontal = true;
            dom.scheduleBlocks?.classList.add('is-swiping');
          } else if (Math.abs(dy) >= 16 && Math.abs(dy) > Math.abs(dx)) {
            swipeActive = false;
            return;
          } else {
            return;
          }
        }

        // 帶阻尼的跟手水平位移（最多約 ±36px）
        const clampedDx = Math.max(-36, Math.min(36, dx * 0.48));
        const progress = Math.min(1, Math.abs(dx) / 48);
        if (dom.scheduleBlocks) {
          dom.scheduleBlocks.style.transform = `translateX(${clampedDx.toFixed(1)}px)`;
          dom.scheduleBlocks.style.opacity = String((1 - progress * 0.35).toFixed(2));
        }

        swipeHint.textContent = dx > 0 ? '← 昨日' : '明日 →';
        swipeHint.classList.add('is-visible');
        swipeHint.classList.toggle('is-ready', Math.abs(dx) >= 48);
      },
      { capture: true }
    );

    dom.scheduleBar.addEventListener(
      'pointerup',
      (e) => {
        if (!swipeActive || e.pointerId !== swipePointerId) return;
        const wasDragging = Boolean(dom.scheduleBar.querySelector('.schedule-block.is-dragging'));
        const dx = e.clientX - swipeStartX;
        const dy = e.clientY - swipeStartY;
        resetSwipeVisual();

        if (wasDragging) return;
        if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.35) {
          if (typeof navigator.vibrate === 'function') {
            navigator.vibrate(12);
          }
          if (dx > 0) {
            shiftSelectedDate(-1);
            triggerSlideIn('right');
            showToast(`已切換至 ${state.selectedDate.slice(5).replace('-', '/')}（前一日）`);
          } else {
            shiftSelectedDate(1);
            triggerSlideIn('left');
            showToast(`已切換至 ${state.selectedDate.slice(5).replace('-', '/')}（後一日）`);
          }
        }
      },
      { capture: true }
    );

    dom.scheduleBar.addEventListener(
      'pointercancel',
      () => {
        resetSwipeVisual();
      },
      { capture: true }
    );
  }

  // 右側任務框「回到今天／回到現在」按鈕
  dom.scheduleBackToNowBtn?.addEventListener('click', () => resetScheduleToNow());

  // 時間條空白處：長按（500ms）開啟「加入任務」並帶入該時間點；點兩下檢視該時間點（再點兩下回到現在）
  if (dom.scheduleBar) {
    /** @type {number | null} */
    let barPressTimer = null;
    let barPointerActive = false;
    let barLongPressTriggered = false;
    let barMoved = false;
    let barStartX = 0;
    let barStartY = 0;
    let lastBarTapAt = 0;
    let lastBarTapX = 0;
    let lastBarTapY = 0;

    const getSnappedMinFromClientY = (/** @type {number} */ clientY) => {
      const barRect = dom.scheduleBar.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientY - barRect.top) / barRect.height));
      const rawMin = SCHEDULE_START_MIN + ratio * SCHEDULE_SPAN_MIN;
      return Math.max(
        SCHEDULE_START_MIN,
        Math.min(SCHEDULE_END_MIN - 15, Math.round(rawMin / 15) * 15)
      );
    };

    const clearBarPress = () => {
      if (barPressTimer !== null) {
        window.clearTimeout(barPressTimer);
        barPressTimer = null;
      }
      barPointerActive = false;
    };

    dom.scheduleBar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const targetEl = /** @type {HTMLElement | null} */ (e.target);
      if (targetEl?.closest('.schedule-block')) return;

      barPointerActive = true;
      barLongPressTriggered = false;
      barMoved = false;
      barStartX = e.clientX;
      barStartY = e.clientY;

      barPressTimer = window.setTimeout(() => {
        barPressTimer = null;
        if (!barPointerActive || barMoved) return;
        barLongPressTriggered = true;
        clearBarPress();
        const snappedMin = getSnappedMinFromClientY(barStartY);
        openTaskDialog(undefined, snappedMin);
      }, LONG_PRESS_MS);
    });

    dom.scheduleBar.addEventListener('pointermove', (e) => {
      if (!barPointerActive) return;
      if (Math.hypot(e.clientX - barStartX, e.clientY - barStartY) > 8) {
        barMoved = true;
        clearBarPress();
      }
    });

    dom.scheduleBar.addEventListener('pointerup', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const targetEl = /** @type {HTMLElement | null} */ (e.target);
      if (targetEl?.closest('.schedule-block')) return;

      const isTap = barPointerActive && !barLongPressTriggered && !barMoved;
      clearBarPress();
      if (!isTap) return;

      const nowMs = Date.now();
      const isDoubleTap =
        nowMs - lastBarTapAt <= 360 &&
        Math.hypot(e.clientX - lastBarTapX, e.clientY - lastBarTapY) <= 24;

      if (isDoubleTap) {
        lastBarTapAt = 0;
        exitScheduleInlineEdit();
        if (state.scheduleSelectionPinned && state.selectedScheduleSlotMin !== null) {
          resetScheduleToNow();
          return;
        }
        const snappedMin = getSnappedMinFromClientY(e.clientY);
        state.selectedScheduleTaskId = null;
        state.selectedScheduleSlotMin = snappedMin;
        state.scheduleSelectionPinned = true;
        renderScheduleView();
      } else {
        lastBarTapAt = nowMs;
        lastBarTapX = e.clientX;
        lastBarTapY = e.clientY;
      }
    });

    dom.scheduleBar.addEventListener('pointercancel', clearBarPress);
    dom.scheduleBar.addEventListener('pointerleave', () => {
      if (barPointerActive) clearBarPress();
    });
    dom.scheduleBar.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  // 一日行程詳情卡操作按鈕
  dom.scheduleToggleDoneBtn.addEventListener('click', () => {
    if (!state.selectedScheduleTaskId) return;
    toggleTaskDone(state.selectedScheduleTaskId);
  });

  // 點擊時鐘：切換極簡專注畫面（僅顯示日期列、任務名稱、剩餘時間、放大時鐘），再點一下恢復
  dom.scheduleClockSvg?.addEventListener('click', () => {
    const entering = !document.body.classList.contains('is-clock-focus');
    document.body.classList.toggle('is-clock-focus', entering);
    if (!entering) {
      window.requestAnimationFrame(renderScheduleConnector);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('is-clock-focus')) {
      document.body.classList.remove('is-clock-focus');
      window.requestAnimationFrame(renderScheduleConnector);
    }
  });

  // 任務框下方：目標推進統計點擊展開／收合
  dom.goalStatsToggleBtn?.addEventListener('click', () => {
    if (!dom.goalStatsCard || !dom.goalStatsBody) return;
    const expanded = dom.goalStatsBody.hidden;
    dom.goalStatsBody.hidden = !expanded;
    dom.goalStatsCard.classList.toggle('is-expanded', expanded);
    dom.goalStatsToggleBtn.setAttribute('aria-expanded', String(expanded));
  });

  // 任務框下方：手機／iPad 螢幕防休眠開關
  dom.wakeLockToggleBtn?.addEventListener('click', () => {
    toggleScreenWakeLock();
  });

  dom.scheduleEmptyActionBtn.addEventListener('click', () => {
    if (gcal?.isConnected()) {
      openTaskDialog();
    } else {
      openGcalDialog();
    }
  });

  // 視窗縮放或捲動時重新計算連線座標
  window.addEventListener('resize', () => {
    window.requestAnimationFrame(renderScheduleConnector);
  });
  window.addEventListener(
    'scroll',
    () => {
      window.requestAnimationFrame(renderScheduleConnector);
    },
    { passive: true }
  );

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (state.keepAwake && !wakeLockSentinel) {
        requestScreenWakeLock(true);
      }
      if (gcal?.isConnected()) {
        pullFromGoogleCalendar(true);
      }
    }
  });

  // 長按時間調整彈窗事件
  dom.quickTimeForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveQuickTimeDialog();
  });
  dom.closeQuickTimeDialogBtn.addEventListener('click', closeQuickTimeDialog);
  dom.quickTimeChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      const shift = Number(chip.dataset.shift || '0');
      const s = parseTimeToMinutes(dom.quickTimeStartInput.value);
      const e = parseTimeToMinutes(dom.quickTimeEndInput.value);
      if (s === null || e === null || !shift) return;
      dom.quickTimeStartInput.value = minutesToTimeStr(s + shift);
      dom.quickTimeEndInput.value = minutesToTimeStr(e + shift);
    });
  });

  // 僅在確實於背景按下並放開（且非長按放開瞬間）才關閉調整時間彈窗
  let quickTimeBackdropDown = false;
  dom.quickTimeDialog.addEventListener('pointerdown', (e) => {
    quickTimeBackdropDown = e.target === dom.quickTimeDialog;
  });
  dom.quickTimeDialog.addEventListener('click', (e) => {
    if (
      quickTimeBackdropDown &&
      e.target === dom.quickTimeDialog &&
      Date.now() - quickTimeOpenedAt > 350
    ) {
      closeQuickTimeDialog();
    }
    quickTimeBackdropDown = false;
  });

  attachDialogLightDismissFallback(dom.taskDialog);
  attachDialogLightDismissFallback(dom.gcalDialog);
}

function init() {
  buildScheduleGridlines();
  loadPrefsAndMeta();
  state.mode = 'schedule';

  // 支援以 ?demo=1 預覽範例行程（不影響正常 Google 日曆模式）
  const urlParams = new URLSearchParams(window.location.search);
  const isDemo = urlParams.get('demo') === '1';
  if (isDemo) {
    state.tasks = [
      { id: 'demo-1', gcalEventId: 'demo-1', title: '晨間深度工作', description: '完成核心規格確認與介面草圖整理', startTime: '06:00', endTime: '09:00', minutes: 180, color: '#fbbf24', done: false },
      { id: 'demo-2', gcalEventId: 'demo-2', title: '產品設計與會議', description: '與設計團隊對齊互動細節與排程', startTime: '09:00', endTime: '12:00', minutes: 180, color: '#34d399', done: false },
      { id: 'demo-3', gcalEventId: 'demo-3', title: '系統開發與實作', description: '', startTime: '12:00', endTime: '18:00', minutes: 360, color: '#38bdf8', done: false },
      { id: 'demo-4', gcalEventId: 'demo-4', title: '閱讀與晚間整理', description: '整理今日筆記並規劃明日重點', startTime: '18:00', endTime: '00:00', minutes: 360, color: '#818cf8', done: false },
    ];
    state.selectedScheduleTaskId = null;
    state.scheduleSelectionPinned = false;
  } else {
    // 優先載入當日本機快取，讓開啟畫面瞬間即可瀏覽行程
    state.tasks = loadCachedTasksForDate(state.selectedDate);
  }

  dom.soundToggleBtn.setAttribute('aria-pressed', String(state.soundEnabled));
  bindEvents();
  renderTasks();
  updateGcalUi();
  updateClockDisplay();

  // 若已有未過期權杖則直接同步；若曾連結但剛過期則背景嘗試靜默續期
  if (!isDemo && gcal) {
    if (gcal.lastAuthError) {
      showToast(`Google 授權未完成：${gcal.lastAuthError}`);
    }
    if (gcal.isConnected()) {
      pullFromGoogleCalendar(true);
    } else if (gcal.hasSavedSession()) {
      gcal.silentRefresh().then((ok) => {
        updateGcalUi();
        if (ok) {
          pullFromGoogleCalendar(true);
        }
      });
    }
  }

  window.setInterval(updateClockDisplay, 100);
  // 每 3 分鐘同步一次；若距離權杖到期不足 12 分鐘（約第 48 分鐘）自動靜默續期，長駐整天免重登
  window.setInterval(async () => {
    if (isDemo || !gcal) return;
    if (gcal.isConnected()) {
      if (gcal.getRemainingMs() < 12 * 60 * 1000) {
        await gcal.silentRefresh();
        updateGcalUi();
      }
      pullFromGoogleCalendar(true);
    } else if (gcal.hasSavedSession() && document.visibilityState === 'visible') {
      const ok = await gcal.silentRefresh();
      updateGcalUi();
      if (ok) {
        pullFromGoogleCalendar(true);
      }
    }
  }, 180000);
}

init();
