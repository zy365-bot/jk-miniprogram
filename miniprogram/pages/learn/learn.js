// pages/learn/learn.js
const { learn, qa, announce } = require('../../services/index');
const { isTeacher, isVerified } = require('../../utils/auth');
const { fromNow } = require('../../utils/util');

const WEEK_LABELS = ['一', '二', '三', '四', '五', '六', '日'];
const WEEK_FULL = ['日', '一', '二', '三', '四', '五', '六'];

/** 北京时间 now（用 UTC 方法读取，避免本机时区干扰） */
function beijingNow() {
  return new Date(Date.now() + 8 * 3600 * 1000);
}

function dateStr(v) {
  if (!v) return '';
  const s = String(v);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

/** 从日志标题/正文/标签里折算学习时长（小时） */
function parseStudyHours(log) {
  const text = [log.title, log.content].concat(log.tags || []).filter(Boolean).join(' ');
  let hours = 0;
  let m;
  const hourRe = /(\d+(?:\.\d+)?)\s*(?:小时|hours?|h)(?![a-zA-Z])/gi;
  while ((m = hourRe.exec(text))) hours += parseFloat(m[1]) || 0;
  const minRe = /(\d+)\s*(?:分钟|mins?|min|m)(?![a-zA-Z])/gi;
  while ((m = minRe.exec(text))) hours += (parseFloat(m[1]) || 0) / 60;
  return hours;
}

/** 本周每日学习记录条数 → 柱状图高度 */
function calcWeekBars(logs, todayIdx) {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  logs.forEach((log) => {
    const d = dateStr(log.studyDate || log.createdAt);
    if (!d) return;
    const dt = new Date(d + 'T00:00:00Z');
    if (isNaN(dt.getTime())) return;
    const idx = (dt.getUTCDay() + 6) % 7; // 0=周一
    counts[idx] += 1;
  });
  const max = Math.max.apply(null, counts) || 1;
  return counts.map((c, i) => ({
    label: WEEK_LABELS[i],
    height: c ? Math.max(18, Math.round((c / max) * 100)) : 12,
    active: i === todayIdx
  }));
}

/** 教师端：时间范围对应的起止日期（北京时间 YYYY-MM-DD） */
function rangeBounds(range, now) {
  const end = now.toISOString().slice(0, 10);
  const dayMs = 24 * 3600 * 1000;
  let start;
  if (range === 'today') {
    start = end;
  } else if (range === 'month') {
    start = new Date(now.getTime() - 29 * dayMs).toISOString().slice(0, 10);
  } else {
    // 近 7 天（含今天）
    start = new Date(now.getTime() - 6 * dayMs).toISOString().slice(0, 10);
  }
  return { start, end };
}

/** 教师端：某时间范围内，每位学生的记录数 → 柱子（取前 8 名） */
function calcStudentBars(logs, range, now) {
  const { start, end } = rangeBounds(range, now);
  const byStudent = {};
  logs.forEach((log) => {
    const d = dateStr(log.studyDate || log.createdAt);
    if (!d || d < start || d > end) return;
    const key = log.openid || log.authorName || '匿名';
    const name = log.authorName || '未实名';
    if (!byStudent[key]) byStudent[key] = { name, key, count: 0 };
    byStudent[key].count += 1;
  });
  const bars = Object.keys(byStudent)
    .map((k) => byStudent[k])
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  const max = bars.length ? bars[0].count : 1;
  return bars.map((s, i) => ({
    label: s.name.length > 4 ? s.name.slice(0, 4) : s.name,
    fullName: s.name,
    key: s.key,
    count: s.count,
    height: Math.max(18, Math.round((s.count / max) * 100)),
    active: i === 0
  }));
}

/** 教师端：把学生记录按人分组（同一学生的记录归到一起） */
function groupLogsByStudent(logs) {
  const map = {};
  (logs || []).forEach((log) => {
    const key = log.openid || log.authorName || '匿名';
    if (!map[key]) {
      const name = log.authorName || '未实名';
      map[key] = {
        key,
        name,
        avatar: name.slice(0, 1),
        count: 0,
        logs: []
      };
    }
    map[key].count += 1;
    map[key].logs.push(log);
  });
  return Object.keys(map)
    .map((k) => map[k])
    .sort((a, b) => b.count - a.count);
}

/** 提交状态文案 */
const SUB_TEXT = {
  todo: '待完成',
  submitted: '已提交',
  reviewed: '已批阅',
  returned: '退回重做'
};

Page({
  data: {
    loading: true,
    isVerified: false,
    isTeacher: false,
    tab: 'task',
    viewMode: 'dashboard', // dashboard | list
    SUB_TEXT,

    // 任务 / 记录 / 公告
    tasks: [],
    logs: [],
    classNotices: [],

    // 仪表盘派生数据
    todayLabel: '',
    focusText: '0m',
    taskStats: { total: 0, done: 0, pending: 0, percent: 0, nextTitle: '', nextDue: '' },
    teacherStats: { tasks: 0, submit: 0, reviewed: 0, reviewPercent: 0, nextText: '' },
    noticeList: [],
    noticeBadge: '',
    recordStats: { hours: '0', days: 0, rate: 0 },
    teacherRecordStats: { weekCount: 0, total: 0, students: 0 },
    teacherRange: 'week', // today | week | month
    teacherRanges: [
      { k: 'today', t: '今天' },
      { k: 'week', t: '近7天' },
      { k: 'month', t: '近30天' }
    ],
    teacherBars: [],
    teacherLogs: [],
    studentLogGroups: [], // 教师端：按学生分组后的记录
    weekBars: [],
    algoText: '开始练习',
    qaText: '查看问题',

    // 弹层：提交 / 批阅 / 查看提交
    showSubmit: false,
    showReview: false,
    submitForm: { taskId: '', content: '', title: '' },
    reviewForm: { id: '', kind: 'log', comment: '', status: 'reviewed' },

    // 学习记录：点击就地展开（手风琴，一次只展开一条）
    expandedLogId: '',

    activeTask: null,
    submissions: [],
    resumeTaskId: '',

    algoStat: null,
    qaStat: null
  },

  onShow() {
    const tabBar = this.getTabBar && this.getTabBar();
    if (tabBar) tabBar.setData({ active: 1 });
    this.setData({ isVerified: isVerified(), isTeacher: isTeacher() });
    this.loadData();
    this.loadClassNotices();
    this.loadAlgoStat();
    this.loadQaStat();
  },

  /** 汇总仪表盘：每次任一数据源回来都重算一次 */
  refreshDashboard() {
    const tasks = this.data.tasks || [];
    const logs = this.data.logs || [];
    const notices = this.data.classNotices || [];
    const now = beijingNow();
    const weekday = now.getUTCDay();
    const todayIdx = (weekday + 6) % 7;
    const todayStr = now.toISOString().slice(0, 10);
    const monday = new Date(now.getTime());
    monday.setUTCDate(now.getUTCDate() - todayIdx);
    const mondayStr = monday.toISOString().slice(0, 10);

    const doneList = tasks.filter((t) => t.myStatus === 'submitted' || t.myStatus === 'reviewed');
    const pendingList = tasks.filter((t) => !t.myStatus || t.myStatus === 'todo' || t.myStatus === 'returned');
    const next = pendingList[0] || null;
    const total = tasks.length;
    const done = doneList.length;

    // 教师端：汇总学生提交/批阅进度
    const tSubmit = tasks.reduce((s, t) => s + (t.submitCount || 0), 0);
    const tReviewed = tasks.reduce((s, t) => s + (t.reviewedCount || 0), 0);
    const tPending = Math.max(0, tSubmit - tReviewed);
    const teacherStats = {
      tasks: total,
      submit: tSubmit,
      reviewed: tReviewed,
      reviewPercent: tSubmit ? Math.round((tReviewed / tSubmit) * 100) : 0,
      nextText: total === 0
        ? '还没有布置任务'
        : (tSubmit === 0
          ? '暂无学生提交，等待学生完成'
          : (tPending > 0 ? '待批阅 ' + tPending + ' 份' : '提交已全部批阅'))
    };

    const weekLogs = logs.filter((log) => {
      const d = dateStr(log.studyDate || log.createdAt);
      return d && d >= mondayStr && d <= todayStr;
    });
    let hours = 0;
    weekLogs.forEach((log) => { hours += parseStudyHours(log); });
    const allDates = {};
    logs.forEach((log) => {
      const d = dateStr(log.studyDate || log.createdAt);
      if (d) allDates[d] = 1;
    });

    const hoursLabel = hours >= 1
      ? Math.floor(hours) + 'h ' + Math.round((hours % 1) * 60) + 'm'
      : (hours > 0 ? Math.round(hours * 60) + 'm' : '0m');
    const algo = this.data.algoStat;
    const qa = this.data.qaStat;

    // 教师端：按时间范围过滤后的学生记录，再按人分组
    const rangeB = rangeBounds(this.data.teacherRange, now);
    const teacherLogs = logs.filter((log) => {
      const d = dateStr(log.studyDate || log.createdAt);
      return d && d >= rangeB.start && d <= rangeB.end;
    });
    const studentLogGroups = groupLogsByStudent(teacherLogs);

    // 教师端：学生记录统计（logs 在教师视角下是所有学生的已发布日志）
    const studentIds = {};
    logs.forEach((log) => {
      const key = log.openid || log.authorName || '';
      if (key) studentIds[key] = 1;
    });
    const teacherRecordStats = {
      weekCount: weekLogs.length,
      total: logs.length,
      students: Object.keys(studentIds).length
    };

    this.setData({
      todayLabel: '今日 · 周' + WEEK_FULL[weekday],
      focusText: hoursLabel,
      teacherStats,
      taskStats: {
        total,
        done,
        pending: total - done,
        percent: total ? Math.round((done / total) * 100) : 0,
        nextTitle: next ? next.title : '',
        nextDue: next && next.dueDate ? next.dueDate : ''
      },
      noticeList: notices.slice(0, 3).map((n, i) => Object.assign({}, n, {
        icon: ['📷', '📖', '📢'][i] || '📢'
      })),
      noticeBadge: notices.length ? notices.length + ' 条公告' : '',
      recordStats: {
        hours: hours > 0 ? hours.toFixed(1) : '0',
        days: Object.keys(allDates).length,
        rate: total ? Math.round((done / total) * 100) : 0
      },
      teacherRecordStats,
      teacherBars: calcStudentBars(logs, this.data.teacherRange, now),
      teacherLogs,
      studentLogGroups,
      weekBars: calcWeekBars(weekLogs, todayIdx),
      algoText: algo
        ? (algo.total > 0
          ? '已练 ' + algo.total + ' 题 · 连续 ' + algo.streak + ' 天' + (algo.todayDone ? ' · 今日已练' : '')
          : '开始练习')
        : '开始练习',
      qaText: qa
        ? (qa.open > 0 ? qa.open + ' 个待答 · ' + qa.mine + ' 条我的提问' : '暂无待答问题')
        : '查看问题'
    });
  },

  /** 问答入口状态（静默，失败不提示） */
  async loadQaStat() {
    if (!isVerified()) {
      this.setData({ qaStat: null });
      this.refreshDashboard();
      return;
    }
    try {
      const s = await qa.stats();
      this.setData({ qaStat: { open: s.open || 0, mine: s.mine || 0 } });
    } catch (e) {
      this.setData({ qaStat: null });
    }
    this.refreshDashboard();
  },

  /** 算法训练入口状态（静默，失败不提示） */
  async loadAlgoStat() {
    if (!isVerified()) {
      this.setData({ algoStat: null });
      this.refreshDashboard();
      return;
    }
    try {
      const s = await learn.algoStats({});
      this.setData({
        algoStat: {
          streak: s.streak || 0,
          total: s.total || 0,
          todayDone: !!(s.byDate && s.byDate[this.bjToday()])
        }
      });
    } catch (e) {
      this.setData({ algoStat: null });
    }
    this.refreshDashboard();
  },

  bjToday() {
    return beijingNow().toISOString().slice(0, 10);
  },

  goAlgo() {
    wx.navigateTo({ url: '/pages/algo/algo' });
  },

  goQa() {
    wx.navigateTo({ url: '/pages/learn/qa' });
  },

  // ===== 仪表盘 → 明细列表 =====
  openTaskList() {
    this.setData({ viewMode: 'list', tab: 'task' });
    wx.pageScrollTo({ scrollTop: 0 });
  },

  /**
   * 继续学习：承接上一次的进度
   * 定位到第一项未完成（或退回重做）的任务，高亮并把上次填写的内容带出来
   */
  continueLearning() {
    const tasks = this.data.tasks || [];
    // 教师端：直接看学生进度列表，不做"接着上次学"定位
    if (this.data.isTeacher) {
      this.setData({ viewMode: 'list', tab: 'task', resumeTaskId: '' });
      wx.pageScrollTo({ scrollTop: 0 });
      return;
    }
    const pending = tasks.filter((t) => !t.myStatus || t.myStatus === 'todo' || t.myStatus === 'returned');
    const next = pending[0] || null;
    this.setData({
      viewMode: 'list',
      tab: 'task',
      resumeTaskId: next ? next._id : ''
    });
    wx.pageScrollTo({ scrollTop: 0 });
    if (!next) {
      wx.showToast({ title: '任务已全部完成，继续保持', icon: 'none' });
      return;
    }
    // 等列表渲染完，把"上次学到这"的卡片滚到可视区
    wx.nextTick(() => {
      this.createSelectorQuery()
        .select('.card--resume')
        .boundingClientRect((rect) => {
          if (!rect) return;
          wx.pageScrollTo({ scrollTop: Math.max(0, rect.top - 120), duration: 300 });
        })
        .exec();
    });
  },
  openNoticeList() {
    this.setData({ viewMode: 'list', tab: 'notice' });
    wx.pageScrollTo({ scrollTop: 0 });
  },
  openLogList() {
    this.setData({ viewMode: 'list', tab: 'log' });
    wx.pageScrollTo({ scrollTop: 0 });
  },
  /** 教师端：切换学生记录的时间范围 */
  onTeacherRange(e) {
    this.setData({ teacherRange: e.currentTarget.dataset.range });
    this.refreshDashboard();
  },
  backDashboard() {
    this.setData({ viewMode: 'dashboard' });
    wx.pageScrollTo({ scrollTop: 0 });
  },

  onPullDownRefresh() {
    this.loadData().then(() => {
      this.loadClassNotices();
      this.loadAlgoStat();
      this.loadQaStat();
      wx.stopPullDownRefresh();
    });
  },

  async loadData() {
    if (!isVerified()) {
      this.setData({ loading: false, tasks: [], logs: [] });
      this.refreshDashboard();
      return;
    }
    this.setData({ loading: true });
    try {
      // 教师端要多拉些日志，近30天柱状图与列表才够用；云函数已支持分批拉取（size>100）
      const logSize = isTeacher() ? 500 : 30;
      const [tasks, logs] = await Promise.all([
        learn.taskList({ page: 1, size: 50 }),
        learn.logList({ page: 1, size: logSize })
      ]);
      const rawTasks = tasks.list || [];
      // 教师端：预计算每个任务的批阅百分比，避免 WXML 里做除法
      const taskList = rawTasks.map((t) => Object.assign({}, t, {
        reviewPercent: t.submitCount ? Math.round(((t.reviewedCount || 0) / t.submitCount) * 100) : 0
      }));
      this.setData({
        tasks: taskList,
        logs: logs.list || [],
        loading: false
      });
    } catch (e) {
      this.setData({ loading: false });
    }
    this.refreshDashboard();
  },

  /** 班级公告：老师/管理员发布的公告（前端按 publisherRole 过滤） */
  async loadClassNotices() {
    if (!isVerified()) {
      this.setData({ classNotices: [] });
      this.refreshDashboard();
      return;
    }
    try {
      const res = await announce.list({ page: 1, size: 50 });
      const list = (res.list || [])
        .filter((a) => a.publisherRole === 'teacher' || a.publisherRole === 'admin')
        .map((a) => Object.assign({}, a, { timeText: fromNow(a.createdAt) }));
      this.setData({ classNotices: list });
    } catch (e) {
      this.setData({ classNotices: [] });
    }
    this.refreshDashboard();
  },

  openClassNotice(e) {
    wx.navigateTo({ url: '/pkgWork/announce/detail?id=' + e.currentTarget.dataset.id });
  },

  goRealname() {
    wx.navigateTo({ url: '/pkgAuth/realname/realname' });
  },

  // ============ 教师：布置任务（独立页面） ============
  goPublishTask() {
    wx.navigateTo({ url: '/pkgWork/task/publish' });
  },

  // ============ 教师：发布班级公告（独立页面） ============
  goPublishAnnounce() {
    wx.navigateTo({ url: '/pkgWork/announce/publish' });
  },

  // ============ 教师：查看提交并批阅 ============
  async openSubmissions(e) {
    const id = e.currentTarget.dataset.id;
    try {
      const res = await learn.taskDetail({ id });
      this.setData({ activeTask: res, submissions: res.submissions || [] });
    } catch (err) {
      /* 已在 request 层提示 */
    }
  },

  closeSubmissions() {
    this.setData({ activeTask: null, submissions: [] });
  },

  /** 学习记录：点击就地展开/收起（手风琴，一次只展开一条） */
  toggleExpand(e) {
    const { id } = e.currentTarget.dataset;
    this.setData({
      expandedLogId: this.data.expandedLogId === id ? '' : id
    });
  },

  /** 点击柱状图柱子：进入学生记录列表并展开该学生的第一条记录 */
  openStudentExpand(e) {
    const { key } = e.currentTarget.dataset;
    const group = (this.data.studentLogGroups || []).find((g) => g.key === key);
    if (!group || !group.logs.length) {
      wx.showToast({ title: '该学生暂无记录', icon: 'none' });
      return;
    }
    this.setData({
      viewMode: 'list',
      tab: 'log',
      expandedLogId: group.logs[0]._id
    });
    wx.pageScrollTo({ scrollTop: 0 });
  },

  openReview(e) {
    const { id, kind } = e.currentTarget.dataset;
    this.setData({
      showReview: true,
      reviewForm: { id, kind: kind || 'submission', comment: '', status: 'reviewed' }
    });
  },

  closeReview() {
    this.setData({ showReview: false });
  },

  onReviewInput(e) {
    this.setData({ 'reviewForm.comment': e.detail.value });
  },

  onReviewStatus(e) {
    this.setData({ 'reviewForm.status': e.currentTarget.dataset.value });
  },

  async submitReview() {
    const f = this.data.reviewForm;
    if (f.kind === 'log') {
      await learn.commentLog({ id: f.id, comment: f.comment });
    } else {
      await learn.reviewSubmission({ id: f.id, comment: f.comment, status: f.status });
    }
    wx.showToast({ title: '已提交', icon: 'success' });
    this.setData({ showReview: false });
    this.loadData();
    if (this.data.activeTask) {
      const res = await learn.taskDetail({ id: this.data.activeTask._id });
      this.setData({ submissions: res.submissions || [] });
    }
  },

  async closeActiveTask() {
    if (!this.data.activeTask) return;
    await learn.closeTask({ id: this.data.activeTask._id });
    wx.showToast({ title: '任务已关闭', icon: 'success' });
    this.setData({ activeTask: null, submissions: [] });
    this.loadData();
  },

  // ============ 学生：提交作业 ============
  openSubmit(e) {
    const { id, title } = e.currentTarget.dataset;
    // 承接上次进度：退回重做 / 已提交的任务，把上次写的内容带出来接着改
    const task = (this.data.tasks || []).find((t) => t._id === id);
    const last = task && task.mySubmission ? (task.mySubmission.content || '') : '';
    this.setData({
      showSubmit: true,
      submitForm: { taskId: id, title, content: last }
    });
  },

  closeSubmit() {
    this.setData({ showSubmit: false });
  },

  onSubmitInput(e) {
    this.setData({ 'submitForm.content': e.detail.value });
  },

  async submitMyWork() {
    const f = this.data.submitForm;
    if (!f.content.trim()) {
      wx.showToast({ title: '请填写完成情况', icon: 'none' });
      return;
    }
    await learn.submitTask({ taskId: f.taskId, content: f.content });
    wx.showToast({ title: '已提交', icon: 'success' });
    this.setData({ showSubmit: false });
    this.loadData();
  },

  // ============ 学习记录（独立页面：pkgWork/log/edit） ============
  goWriteLog() {
    wx.navigateTo({ url: '/pkgWork/log/edit' });
  },

  /** 弹层占位：catchtap 阻止事件冒泡到遮罩 */
  noop() {},

  /** 点击涟漪：把触点交给 tap-ripple 组件播放 */
  onTapFx(e) {
    const fx = this.selectComponent('#tapFx');
    if (fx) fx.show(e);
  }
});
