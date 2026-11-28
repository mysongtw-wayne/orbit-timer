// @ts-check

/**
 * @typedef {'clock' | 'timer' | 'stopwatch'} ClockMode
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
 */

/**
 * @typedef {Object} TaskMetaRecord
 * @property {boolean} done
 * @property {string} color
 */

/**
 * @typedef {Object} AppState
 * @property {ClockMode} mode
 * @property {OrbitTask[]} tasks
 * @property {string | null} activeTaskId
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
  prefs: 'orbit-timer-prefs-v1',
  colorScheme: 'orbit-color-scheme',
};

const DIAL_VIEWBOX = 540;
const DIAL_CENTER = 270;
const DIAL_PROGRESS_RADIUS = 144;
const DIAL_CIRCUMFERENCE = 2 * Math.PI * DIAL_PROGRESS_RADIUS;
const RING_DAY_RADIUS = 212;   // 外圈：白天 06:00–18:00
const RING_NIGHT_RADIUS = 164; // 內圈：晚上 18:00–06:00

const PALETTE = ['#38bdf8', '#818cf8', '#34d399', '#fbbf24', '#fb7185'];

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
  mode: 'timer',
  tasks: [],
  activeTaskId: null,
  hoveredTaskId: null,
  hideDone: false,
  soundEnabled: true,
  selectedDate: getTodayDateStr(),
  gcalSyncing: false,

  timerDurationMs: 25 * 60 * 1000,
  timerRemainingMs: 25 * 60 * 1000,
  timerRunning: false,
  timerEndAt: null,

  stopwatchElapsedMs: 0,
  stopwatchRunning: false,
  stopwatchStartedAt: null,
  laps: [],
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

  activeTaskChip: /** @type {HTMLButtonElement} */ (document.getElementById('activeTaskChip')),
  activeTaskDot: /** @type {HTMLElement} */ (document.getElementById('activeTaskDot')),
  activeTaskText: /** @type {HTMLElement} */ (document.getElementById('activeTaskText')),

  modeButtons: /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('.mode-switcher__btn')),
  timerPresets: /** @type {HTMLElement} */ (document.getElementById('timerPresets')),
  presetButtons: /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('.preset-btn[data-minutes]')),
  customTimeBtn: /** @type {HTMLButtonElement} */ (document.getElementById('customTimeBtn')),
  actionRow: /** @type {HTMLElement} */ (document.getElementById('actionRow')),
  startPauseBtn: /** @type {HTMLButtonElement} */ (document.getElementById('startPauseBtn')),
  resetBtn: /** @type {HTMLButtonElement} */ (document.getElementById('resetBtn')),
  lapBtn: /** @type {HTMLButtonElement} */ (document.getElementById('lapBtn')),
  lapsList: /** @type {HTMLOListElement} */ (document.getElementById('lapsList')),

  orbitTasks: /** @type {HTMLUListElement} */ (document.getElementById('orbitTasks')),
  taskCounter: /** @type {HTMLElement} */ (document.getElementById('taskCounter')),
  quickSyncBtn: /** @type {HTMLButtonElement} */ (document.getElementById('quickSyncBtn')),
  toggleDoneFilterBtn: /** @type {HTMLButtonElement} */ (document.getElementById('toggleDoneFilterBtn')),
  clearDoneBtn: /** @type {HTMLButtonElement} */ (document.getElementById('clearDoneBtn')),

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
  taskStartInput: /** @type {HTMLInputElement} */ (document.getElementById('taskStartInput')),
  taskEndInput: /** @type {HTMLInputElement} */ (document.getElementById('taskEndInput')),
  taskMinutesInput: /** @type {HTMLInputElement} */ (document.getElementById('taskMinutesInput')),
  taskSyncHint: /** @type {HTMLElement} */ (document.getElementById('taskSyncHint')),
  deleteTaskBtn: /** @type {HTMLButtonElement} */ (document.getElementById('deleteTaskBtn')),
  closeTaskDialogBtn: /** @type {HTMLButtonElement} */ (document.getElementById('closeTaskDialogBtn')),
  cancelTaskDialogBtn: /** @type {HTMLButtonElement} */ (document.getElementById('cancelTaskDialogBtn')),

  customTimeDialog: /** @type {HTMLDialogElement} */ (document.getElementById('customTimeDialog')),
  customTimeForm: /** @type {HTMLFormElement} */ (document.getElementById('customTimeForm')),
  customMinutesInput: /** @type {HTMLInputElement} */ (document.getElementById('customMinutesInput')),
  customSecondsInput: /** @type {HTMLInputElement} */ (document.getElementById('customSecondsInput')),
  closeCustomTimeBtn: /** @type {HTMLButtonElement} */ (document.getElementById('closeCustomTimeBtn')),
  cancelCustomTimeBtn: /** @type {HTMLButtonElement} */ (document.getElementById('cancelCustomTimeBtn')),

  gcalDialog: /** @type {HTMLDialogElement} */ (document.getElementById('gcalDialog')),
  closeGcalDialogBtn: /** @type {HTMLButtonElement} */ (document.getElementById('closeGcalDialogBtn')),
  gcalStatusBox: /** @type {HTMLElement} */ (document.getElementById('gcalStatusBox')),
  gcalBadgeText: /** @type {HTMLElement} */ (document.getElementById('gcalBadgeText')),
  gcalStatusDetail: /** @type {HTMLElement} */ (document.getElementById('gcalStatusDetail')),
  gcalClientIdInput: /** @type {HTMLInputElement} */ (document.getElementById('gcalClientIdInput')),
  gcalDateInput: /** @type {HTMLInputElement} */ (document.getElementById('gcalDateInput')),
  currentOriginCode: /** @type {HTMLElement} */ (document.getElementById('currentOriginCode')),
  copyOriginBtn: /** @type {HTMLButtonElement} */ (document.getElementById('copyOriginBtn')),
  gcalConnectBtn: /** @type {HTMLButtonElement} */ (document.getElementById('gcalConnectBtn')),
  gcalSyncNowBtn: /** @type {HTMLButtonElement} */ (document.getElementById('gcalSyncNowBtn')),
  gcalDisconnectBtn: /** @type {HTMLButtonElement} */ (document.getElementById('gcalDisconnectBtn')),

  toast: /** @type {HTMLElement} */ (document.getElementById('toast')),
};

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
        title: task.title,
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
 * 判斷現在時間是否正好處於該任務的進行時段內
 * @param {OrbitTask} task
 * @param {Date} [now=new Date()]
 * @returns {boolean}
 */
function isTaskOngoing(task, now = new Date()) {
  if (task.done) return false;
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
      if (prefs.mode === 'clock' || prefs.mode === 'timer' || prefs.mode === 'stopwatch') {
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

function renderActiveTaskChip() {
  const task = getActiveTask();
  if (!task) {
    dom.activeTaskChip.hidden = true;
    return;
  }
  dom.activeTaskDot.style.backgroundColor = task.color;
  dom.activeTaskText.textContent = task.title;
  dom.activeTaskChip.hidden = false;
}

/**
 * @param {ClockMode} nextMode
 */
function setMode(nextMode) {
  state.mode = nextMode;
  dom.clockCore.dataset.mode = nextMode;

  dom.modeButtons.forEach((btn) => {
    const isActive = btn.dataset.mode === nextMode;
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });

  dom.timerPresets.hidden = nextMode !== 'timer';
  dom.actionRow.hidden = nextMode === 'clock';
  dom.lapBtn.hidden = nextMode !== 'stopwatch';
  dom.lapsList.hidden = nextMode !== 'stopwatch' || state.laps.length === 0;

  updateControlButtons();
  updateClockDisplay();
  persistPrefs();
  window.requestAnimationFrame(renderConnectors);
}

function updateControlButtons() {
  const isRunning =
    (state.mode === 'timer' && state.timerRunning) ||
    (state.mode === 'stopwatch' && state.stopwatchRunning);

  dom.clockDial.classList.toggle('is-running', isRunning);

  if (state.mode === 'timer') {
    dom.startPauseBtn.textContent = state.timerRunning ? '暫停' : '開始';
  } else if (state.mode === 'stopwatch') {
    dom.startPauseBtn.textContent = state.stopwatchRunning ? '暫停' : '開始';
    dom.lapBtn.disabled = !state.stopwatchRunning && state.stopwatchElapsedMs === 0;
  }
}

/**
 * @param {number} durationMs
 * @param {boolean} [clearPresetHighlight=false]
 */
function setTimerDuration(durationMs, clearPresetHighlight = false) {
  state.timerRunning = false;
  state.timerEndAt = null;
  state.timerDurationMs = Math.max(1000, durationMs);
  state.timerRemainingMs = state.timerDurationMs;

  const mins = state.timerDurationMs / 60000;
  dom.presetButtons.forEach((btn) => {
    const btnMins = Number(btn.dataset.minutes);
    btn.classList.toggle('is-selected', !clearPresetHighlight && btnMins === mins);
  });

  updateControlButtons();
  updateClockDisplay();
}

function toggleStartPause() {
  if (state.mode === 'timer') {
    if (state.timerRunning) {
      if (state.timerEndAt !== null) {
        state.timerRemainingMs = Math.max(0, state.timerEndAt - Date.now());
      }
      state.timerRunning = false;
      state.timerEndAt = null;
    } else {
      if (state.timerRemainingMs <= 0) {
        state.timerRemainingMs = state.timerDurationMs;
      }
      state.timerEndAt = Date.now() + state.timerRemainingMs;
      state.timerRunning = true;
    }
    updateControlButtons();
    updateClockDisplay();
  } else if (state.mode === 'stopwatch') {
    if (state.stopwatchRunning) {
      if (state.stopwatchStartedAt !== null) {
        state.stopwatchElapsedMs += Date.now() - state.stopwatchStartedAt;
      }
      state.stopwatchRunning = false;
      state.stopwatchStartedAt = null;
    } else {
      state.stopwatchStartedAt = Date.now();
      state.stopwatchRunning = true;
    }
    updateControlButtons();
    updateClockDisplay();
  }
}

function resetCurrentMode() {
  if (state.mode === 'timer') {
    state.timerRunning = false;
    state.timerEndAt = null;
    state.timerRemainingMs = state.timerDurationMs;
    updateControlButtons();
    updateClockDisplay();
  } else if (state.mode === 'stopwatch') {
    state.stopwatchRunning = false;
    state.stopwatchStartedAt = null;
    state.stopwatchElapsedMs = 0;
    state.laps = [];
    renderLaps();
    updateControlButtons();
    updateClockDisplay();
  }
}

function recordLap() {
  if (state.mode !== 'stopwatch') return;
  const currentMs = getCurrentStopwatchMs();
  if (currentMs <= 0) return;
  state.laps.unshift(currentMs);
  renderLaps();
}

function renderLaps() {
  dom.lapsList.innerHTML = '';
  if (state.laps.length === 0 || state.mode !== 'stopwatch') {
    dom.lapsList.hidden = true;
    return;
  }
  dom.lapsList.hidden = false;
  const total = state.laps.length;
  state.laps.forEach((ms, index) => {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `計次 ${total - index}`;
    const value = document.createElement('strong');
    value.textContent = formatDuration(ms, true);
    li.append(label, value);
    dom.lapsList.appendChild(li);
  });
}

function getCurrentStopwatchMs() {
  if (state.stopwatchRunning && state.stopwatchStartedAt !== null) {
    return state.stopwatchElapsedMs + (Date.now() - state.stopwatchStartedAt);
  }
  return state.stopwatchElapsedMs;
}

function updateClockDisplay() {
  const activeTask = getActiveTask();
  updateNowMarker();
  renderOverdueBanner();

  if (state.timerRunning && state.timerEndAt !== null) {
    const remaining = state.timerEndAt - Date.now();
    if (remaining <= 0) {
      state.timerRemainingMs = 0;
      state.timerRunning = false;
      state.timerEndAt = null;
      playChime();
      showToast(activeTask ? `「${activeTask.title}」計時完成！` : '倒數計時完成！');
      updateControlButtons();
    } else {
      state.timerRemainingMs = remaining;
    }
  }

  if (state.mode === 'clock') {
    const now = new Date();
    const h = now.getHours();
    const m = now.getMinutes();
    const s = now.getSeconds();

    const timeText = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    const dateText = new Intl.DateTimeFormat('zh-Hant', {
      month: 'long',
      day: 'numeric',
      weekday: 'short',
    }).format(now);

    dom.dialMeta.textContent = '即時時鐘';
    dom.dialTime.textContent = timeText;
    dom.dialSub.textContent = dateText;

    dom.secondHand.style.transform = `rotate(${s * 6}deg)`;
    dom.minuteHand.style.transform = `rotate(${m * 6 + s * 0.1}deg)`;
    dom.hourHand.style.transform = `rotate(${(h % 12) * 30 + m * 0.5 + (s / 60) * 0.5}deg)`;
    setDialProgress(s / 60);
    document.title = 'Orbit Timer · 軌道計時器';
  } else if (state.mode === 'timer') {
    const timeText = formatDuration(state.timerRemainingMs, false);
    dom.dialMeta.textContent = state.timerRunning ? '專注倒數中' : '倒數計時';
    dom.dialTime.textContent = timeText;
    if (activeTask) {
      dom.dialSub.textContent = `${activeTask.startTime}–${activeTask.endTime} · ${activeTask.minutes} 分`;
    } else {
      dom.dialSub.textContent = gcal?.isConnected()
        ? '點擊環上時段或外圍行程'
        : '請先連結右上角 Google 日曆';
    }

    const progress = state.timerDurationMs > 0 ? state.timerRemainingMs / state.timerDurationMs : 0;
    setDialProgress(progress);

    document.title = state.timerRunning
      ? (activeTask ? `${timeText} · ${activeTask.title}` : `${timeText} · Orbit Timer`)
      : 'Orbit Timer · 軌道計時器';
  } else {
    const elapsed = getCurrentStopwatchMs();
    const timeText = formatDuration(elapsed, true);
    dom.dialMeta.textContent = state.stopwatchRunning ? '正向計時中' : '正向碼錶';
    dom.dialTime.textContent = timeText;
    dom.dialSub.textContent = state.laps.length > 0 ? `已紀錄 ${state.laps.length} 次計次` : '記錄每段專注歷時';

    setDialProgress(((elapsed / 1000) % 60) / 60);
    document.title = state.stopwatchRunning
      ? `${formatDuration(elapsed, false)} · Orbit Timer`
      : 'Orbit Timer · 軌道計時器';
  }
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
  const totalCount = state.tasks.length;
  const doneCount = state.tasks.filter((t) => t.done).length;
  dom.taskCounter.textContent = `${doneCount} / ${totalCount}`;
  dom.toggleDoneFilterBtn.textContent = state.hideDone ? '顯示全部' : '隱藏已完成';
  // 純 Google 日曆同步模式下隱藏批次清除按鈕，避免誤刪日曆紀錄
  dom.clearDoneBtn.hidden = true;

  const visibleTasks = state.hideDone
    ? state.tasks.filter((t) => !t.done)
    : state.tasks;

  dom.orbitTasks.innerHTML = '';

  if (visibleTasks.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    if (!gcal?.isConnected()) {
      empty.textContent = '請點擊右上角「Google 日曆」連結帳號，即可同步今日行程至日夜雙環。';
    } else if (totalCount === 0) {
      empty.textContent = `${state.selectedDate} 在 Google 日曆尚無排程，點右上角「新增待辦」直接建立！`;
    } else {
      empty.textContent = '今日所有行程皆已完成！';
    }
    dom.orbitTasks.appendChild(empty);
    renderScheduleRings();
    renderConnectors();
    renderActiveTaskChip();
    return;
  }

  const layoutMap = computeSmartOrbitLayout(visibleTasks);

  visibleTasks.forEach((task) => {
    const li = document.createElement('li');
    li.className = 'task-card';
    li.dataset.taskId = task.id;
    const taskPeriod = getTaskPeriod(task);
    if (taskPeriod) li.dataset.period = taskPeriod;
    if (task.done) li.classList.add('is-done');
    if (isTaskOngoing(task)) li.classList.add('is-ongoing');
    if (task.id === state.activeTaskId) li.classList.add('is-active');
    li.style.setProperty('--task-color', task.color);

    const pos = layoutMap.get(task.id) || { x: '50%', y: '50%' };
    li.style.setProperty('--orbit-x', pos.x);
    li.style.setProperty('--orbit-y', pos.y);

    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.className = 'task-check';
    checkBtn.setAttribute('aria-label', task.done ? `標記「${task.title}」為未完成` : `標記「${task.title}」為已完成`);
    checkBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
    checkBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleTaskDone(task.id);
    });

    const body = document.createElement('div');
    body.className = 'task-card__body';

    const titleRow = document.createElement('div');
    titleRow.className = 'task-card__title-row';

    const title = document.createElement('span');
    title.className = 'task-card__title';
    title.textContent = task.title;
    titleRow.appendChild(title);

    const gcalBadge = document.createElement('span');
    gcalBadge.className = 'task-card__gcal-badge';
    gcalBadge.textContent = 'G';
    gcalBadge.title = '與 Google 日曆雙向同步';
    titleRow.appendChild(gcalBadge);

    const meta = document.createElement('span');
    meta.className = 'task-card__meta';

    const period = getTaskPeriod(task);
    if (period && task.startTime && task.endTime) {
      const periodTag = document.createElement('span');
      periodTag.className = `task-card__period-tag task-card__period-tag--${period}`;
      periodTag.textContent = period === 'day' ? '白天' : '晚上';
      const timeSpan = document.createElement('span');
      timeSpan.textContent = `${task.startTime}–${task.endTime}`;
      meta.append(periodTag, timeSpan);
      if (isTaskOverdue(task)) {
        const overdueTag = document.createElement('span');
        overdueTag.className = 'task-card__overdue-tag';
        overdueTag.textContent = '已逾時';
        meta.appendChild(overdueTag);
      }
    } else {
      meta.textContent = `${task.minutes} 分鐘`;
    }

    body.append(titleRow, meta);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'task-card__edit';
    editBtn.setAttribute('aria-label', `編輯「${task.title}」`);
    editBtn.innerHTML = '<svg class="icon icon--sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>';
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openTaskDialog(task);
    });

    li.addEventListener('mouseenter', () => setHighlightedTask(task.id));
    li.addEventListener('mouseleave', () => setHighlightedTask(null));
    li.addEventListener('click', () => selectTaskForClock(task.id));

    li.append(checkBtn, body, editBtn);
    dom.orbitTasks.appendChild(li);
  });

  renderScheduleRings();
  renderOverdueBanner();
  renderActiveTaskChip();
  // 等待卡片排版完成後繪製精準連線
  window.requestAnimationFrame(renderConnectors);
}

/**
 * @param {string} taskId
 */
function selectTaskForClock(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;

  state.activeTaskId = task.id;
  if (state.mode !== 'timer') {
    setMode('timer');
  }
  if (!state.timerRunning) {
    setTimerDuration(task.minutes * 60 * 1000);
  }
  renderTasks();
  updateClockDisplay();
  showToast(`已載入「${task.title}」（${task.startTime}–${task.endTime}）`);
}

/**
 * @param {string} taskId
 */
function toggleTaskDone(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  task.done = !task.done;
  taskMetaMap[task.gcalEventId] = { done: task.done, color: task.color };
  if (task.done && state.activeTaskId === task.id) {
    state.activeTaskId = null;
  }
  persistTaskMeta();
  renderTasks();
  updateClockDisplay();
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
 * 開啟 Google 日曆設定視窗
 */
function openGcalDialog() {
  dom.gcalClientIdInput.value = gcal?.getClientId() || '';
  dom.gcalDateInput.value = state.selectedDate;
  dom.currentOriginCode.textContent = window.location.origin;
  updateGcalUi();
  dom.gcalDialog.showModal();
}

/**
 * @param {OrbitTask} [editingTask]
 */
function openTaskDialog(editingTask) {
  if (!gcal?.isConnected()) {
    showToast('請先連結 Google 日曆，所有待辦皆同步至你的日曆');
    openGcalDialog();
    return;
  }

  if (editingTask) {
    dom.taskDialogTitle.textContent = '編輯 Google 日曆行程';
    dom.taskIdInput.value = editingTask.id;
    dom.taskTitleInput.value = editingTask.title;
    dom.taskStartInput.value = editingTask.startTime;
    dom.taskEndInput.value = editingTask.endTime;
    dom.taskMinutesInput.value = String(editingTask.minutes);
    const radio = /** @type {HTMLInputElement | null} */ (
      dom.taskForm.querySelector(`input[name="taskColor"][value="${editingTask.color}"]`)
    );
    if (radio) radio.checked = true;
    dom.deleteTaskBtn.hidden = false;
  } else {
    const slot = getDefaultNextSlot();
    dom.taskDialogTitle.textContent = '新增至 Google 日曆';
    dom.taskIdInput.value = '';
    dom.taskTitleInput.value = '';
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

function updateGcalUi() {
  const connected = Boolean(gcal?.isConnected());
  dom.gcalStatusBtn.classList.toggle('is-connected', connected);
  dom.gcalStatusBtn.classList.toggle('is-syncing', state.gcalSyncing);
  dom.gcalStatusLabel.textContent = state.gcalSyncing
    ? '同步中...'
    : connected
      ? '日曆已同步'
      : 'Google 日曆';

  dom.quickSyncBtn.hidden = !connected;
  dom.gcalStatusBox.classList.toggle('is-connected', connected);
  dom.gcalBadgeText.textContent = connected ? '已連結' : '尚未連結';
  dom.gcalStatusDetail.textContent = connected
    ? `正與 Google 日曆雙向同步（${state.selectedDate}）`
    : '請連結 Google 帳號以載入並同步今日行程。';

  dom.gcalSyncNowBtn.hidden = !connected;
  dom.gcalDisconnectBtn.hidden = !connected;
  dom.gcalConnectBtn.textContent = connected ? '重新授權' : '連結 Google 帳號';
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

    /** @type {OrbitTask[]} */
    const syncedTasks = events.map((/** @type {any} */ ev, /** @type {number} */ idx) => {
      const savedMeta = taskMetaMap[ev.gcalEventId];
      return {
        id: `gcal-${ev.gcalEventId}`,
        gcalEventId: ev.gcalEventId,
        title: ev.title,
        startTime: ev.startTime,
        endTime: ev.endTime,
        minutes: ev.minutes,
        color: savedMeta ? savedMeta.color : PALETTE[idx % PALETTE.length],
        done: savedMeta ? savedMeta.done : false,
      };
    });

    state.tasks = syncedTasks;
    if (state.activeTaskId && !state.tasks.some((t) => t.id === state.activeTaskId)) {
      state.activeTaskId = null;
    }

    renderTasks();
    updateClockDisplay();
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
  dom.modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = /** @type {ClockMode} */ (btn.dataset.mode);
      if (mode) setMode(mode);
    });
  });

  dom.presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mins = Number(btn.dataset.minutes);
      if (!Number.isNaN(mins) && mins > 0) {
        setTimerDuration(mins * 60 * 1000);
      }
    });
  });

  dom.customTimeBtn.addEventListener('click', () => {
    const totalSec = Math.round(state.timerDurationMs / 1000);
    dom.customMinutesInput.value = String(Math.floor(totalSec / 60));
    dom.customSecondsInput.value = String(totalSec % 60);
    dom.customTimeDialog.showModal();
    dom.customMinutesInput.select();
  });

  dom.customTimeForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const mins = Math.max(0, Math.min(180, Number(dom.customMinutesInput.value) || 0));
    const secs = Math.max(0, Math.min(59, Number(dom.customSecondsInput.value) || 0));
    const totalMs = (mins * 60 + secs) * 1000;
    if (totalMs <= 0) {
      showToast('請輸入大於 0 秒的時間');
      return;
    }
    setTimerDuration(totalMs, true);
    dom.customTimeDialog.close();
  });

  dom.closeCustomTimeBtn.addEventListener('click', () => dom.customTimeDialog.close());
  dom.cancelCustomTimeBtn.addEventListener('click', () => dom.customTimeDialog.close());

  dom.startPauseBtn.addEventListener('click', toggleStartPause);
  dom.resetBtn.addEventListener('click', resetCurrentMode);
  dom.lapBtn.addEventListener('click', recordLap);

  dom.activeTaskChip.addEventListener('click', () => {
    state.activeTaskId = null;
    renderTasks();
    updateClockDisplay();
  });

  // 逾時提醒橫幅：「關閉」與「回報已完成」按鈕
  dom.overdueDismissBtn.addEventListener('click', () => {
    const taskId = dom.overdueDismissBtn.dataset.taskId;
    if (!taskId) return;
    dismissedOverdueIds.add(taskId);
    renderOverdueBanner();
  });

  dom.overdueCompleteBtn.addEventListener('click', () => {
    const taskId = dom.overdueCompleteBtn.dataset.taskId;
    if (!taskId) return;
    const task = state.tasks.find((t) => t.id === taskId);
    toggleTaskDone(taskId);
    if (task) {
      showToast(`已回報完成「${task.title}」`);
    }
  });

  dom.openAddTaskBtn.addEventListener('click', () => openTaskDialog());
  dom.quickSyncBtn.addEventListener('click', () => pullFromGoogleCalendar(false));

  dom.toggleDoneFilterBtn.addEventListener('click', () => {
    state.hideDone = !state.hideDone;
    persistPrefs();
    renderTasks();
  });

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
    const startTime = dom.taskStartInput.value.trim();
    const endTime = dom.taskEndInput.value.trim();
    const minutes = Math.max(1, Math.min(720, Math.round(Number(dom.taskMinutesInput.value) || 30)));
    const checkedColor = /** @type {HTMLInputElement | null} */ (
      dom.taskForm.querySelector('input[name="taskColor"]:checked')
    );
    const color = checkedColor ? checkedColor.value : '#38bdf8';
    const existingId = dom.taskIdInput.value;

    if (!title || !startTime || !endTime) {
      showToast('請填寫名稱、開始時間與結束時間');
      return;
    }

    dom.taskDialog.close();

    if (existingId) {
      const target = state.tasks.find((t) => t.id === existingId);
      if (!target) return;
      try {
        await gcal.updateEvent(target.gcalEventId, {
          title,
          dateStr: state.selectedDate,
          startTime,
          endTime,
        });
        target.title = title;
        target.startTime = startTime;
        target.endTime = endTime;
        target.minutes = minutes;
        target.color = color;
        taskMetaMap[target.gcalEventId] = { done: target.done, color };
        persistTaskMeta();

        if (state.activeTaskId === target.id && !state.timerRunning) {
          setTimerDuration(minutes * 60 * 1000);
        }
        renderTasks();
        updateClockDisplay();
        showToast('已更新並同步至 Google 日曆');
      } catch (/** @type {any} */ err) {
        showToast(`更新 Google 日曆失敗：${err?.message || '未知錯誤'}`);
      }
    } else {
      try {
        const gcalEventId = await gcal.createEvent({
          title,
          dateStr: state.selectedDate,
          startTime,
          endTime,
        });
        taskMetaMap[gcalEventId] = { done: false, color };
        persistTaskMeta();

        state.tasks.push({
          id: `gcal-${gcalEventId}`,
          gcalEventId,
          title,
          startTime,
          endTime,
          minutes,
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
    const target = state.tasks.find((t) => t.id === id);
    if (!target) return;
    dom.taskDialog.close();

    try {
      await gcal.deleteEvent(target.gcalEventId);
      state.tasks = state.tasks.filter((t) => t.id !== id);
      delete taskMetaMap[target.gcalEventId];
      if (state.activeTaskId === id) {
        state.activeTaskId = null;
      }
      persistTaskMeta();
      renderTasks();
      updateClockDisplay();
      showToast('已從 Google 日曆移除行程');
    } catch (/** @type {any} */ err) {
      showToast(`刪除失敗：${err?.message || '未知錯誤'}`);
    }
  });

  dom.closeTaskDialogBtn.addEventListener('click', () => dom.taskDialog.close());
  dom.cancelTaskDialogBtn.addEventListener('click', () => dom.taskDialog.close());

  // Google 日曆設定 Dialog
  dom.gcalStatusBtn.addEventListener('click', openGcalDialog);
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

  // 視窗縮放時重新計算連線座標
  window.addEventListener('resize', () => {
    window.requestAnimationFrame(renderConnectors);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && gcal?.isConnected()) {
      pullFromGoogleCalendar(true);
    }
  });

  attachDialogLightDismissFallback(dom.taskDialog);
  attachDialogLightDismissFallback(dom.customTimeDialog);
  attachDialogLightDismissFallback(dom.gcalDialog);
}

function init() {
  buildDialTicks();
  loadPrefsAndMeta();
  dom.soundToggleBtn.setAttribute('aria-pressed', String(state.soundEnabled));
  bindEvents();
  setMode(state.mode);
  renderTasks();
  updateGcalUi();
  updateClockDisplay();

  window.setInterval(updateClockDisplay, 100);
  window.setInterval(() => {
    if (gcal?.isConnected()) {
      pullFromGoogleCalendar(true);
    }
  }, 180000);
}

init();
