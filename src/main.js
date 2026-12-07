import './style.css';
import { downloadAttendanceReport } from './attendance-report.js';
import { supabase, supabaseConfigured } from './supabase.js';
import { signUpWithUsername, signInWithUsername, signOutFromSupabase } from './supabase-auth.js';
import {
  db, addDoc, collection, doc, deleteDoc, getDoc, getDocs, onSnapshot,
  orderBy, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, writeBatch
} from './supabase-data.js';

const root = document.querySelector('#app');
const normalizeUsername = value => String(value ?? '').trim().toLowerCase();
const validUsername = value => /^[a-z0-9][a-z0-9._-]{2,23}$/.test(value);

const fallbackUsername = uid => `student_${String(uid).slice(0, 8).toLowerCase()}`;
const displayFullName = profile => [profile?.fullName, profile?.patronymic].filter(Boolean).join(' ') || profile?.username || 'Пользователь';


const today = () => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};
const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const dateText = value => {
  if (!value) return 'Без срока';
  const date = typeof value?.toDate === 'function' ? value.toDate() : new Date(value + (String(value).length === 10 ? 'T12:00:00' : ''));
  return Number.isNaN(date.getTime()) ? 'Без срока' : date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
};
const mondayOf = value => {
  const d = new Date(value);
  const day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - day);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};
const groupCollection = name => collection(db, 'groups', state.group.id, name);
const groupDocument = (name, id) => doc(db, 'groups', state.group.id, name, id);

const attendanceExcludedUserIds = new Set(['5394ec65-4ea6-4e32-b08b-0f4471d0b8fd']);
const isAttendanceExcludedMember = member => attendanceExcludedUserIds.has(member?.id || member?.userId);

const state = {
  user: null,
  profile: null,
  isAdmin: false,
  adminResetResult: null,
  popupNotification: null,
  notificationPopupTimer: null,
  adminGroups: [],
  onlineUsers: [],
  presenceTrackingStarted: false,
  presenceLastActivityAt: 0,
  presenceHeartbeatTimer: null,
  adminPresenceRefreshTimer: null,
  presenceActivityHandler: null,
  presenceVisibilityHandler: null,
  memberships: [],
  activeMembership: null,
  group: null,
  role: null,
  tab: 'overview',
  theme: localStorage.getItem('studium-theme') || 'mono',
  themeMode: localStorage.getItem('studium-theme-mode') || 'light',
  tasks: [],
  taskComments: [],
  homeworkSearch: '',
  librarySearch: '',
  homeworkSubjectFilter: '',
  librarySubjectFilter: '',
  suggestions: [],
  lessons: [],
  progress: new Map(),
  attendance: [],
  attendanceRecords: [],
  materials: [],
  notifications: [],
  notificationReactions: [],
  announcementReadReceipts: [],
  expandedReadEventId: null,
  reactionPickerEventId: null,
  inboxFilter: 'all',
  taskFiles: [],
  editingSuggestionId: null,
  editingTaskId: null,
  editingTaskFilesFor: null,
  editingTaskFiles: { existing: [], added: [] },
  taskProposalFiles: [],
  editingSuggestionFiles: { existing: [], added: [] },
  makeups: [],
  groupMembers: [],
  selectedAttendanceLessonId: null,
  selectedAttendancePartKey: null,
  attendanceDate: today(),
  scheduleEditorSlot: null,
  selectedScheduleLessonId: null,
  lastClockMinute: null,
  busy: false,
  authMode: 'login',
  liveUnsubscribers: [],
  liveSubscriptionToken: 0,
  collectionCache: new Map(),
  groupMembersLoaded: false,
  deadlineMonth: today().slice(0, 7),
  selectedDeadlineDate: today(),
  dutyConfig: null,
  selectedDutyKey: 'weekly',
  installPrompt: null,
  installPlatform: /iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'ios' : 'android'
};

function externalLinkIcon() {
  return '<svg class="external-link-icon" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h9v9"/><path d="M16 4 8 12"/><path d="M14 11v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4"/></svg>';
}

function notify(message, kind = 'info') {
  const box = document.querySelector('#toast');
  if (!box) return;
  box.textContent = message;
  box.dataset.kind = kind;
  box.classList.add('visible');
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => box.classList.remove('visible'), 3500);
}

function setBusy(flag) {
  state.busy = flag;
  root.setAttribute('aria-busy', flag ? 'true' : 'false');
  root.classList.toggle('app-busy', flag);
}

function domKey(node) {
  if (node.nodeType !== 1) return null;
  if (node.id) return 'id:' + node.id;
  const explicit = node.getAttribute('data-key');
  if (explicit) return 'key:' + explicit;
  for (const attribute of ['data-progress', 'data-attendance-lesson', 'data-schedule-lesson']) {
    if (node.hasAttribute(attribute)) return attribute + ':' + node.getAttribute(attribute);
  }
  if (node.dataset.action && node.dataset.id) {
    return 'action:' + node.dataset.action + ':' + node.dataset.id;
  }
  if (node.dataset.student && node.dataset.lesson) {
    return 'student:' + node.dataset.student + ':' + node.dataset.lesson;
  }
  return null;
}

function compatibleNodes(current, fresh) {
  if (current.nodeType !== fresh.nodeType) return false;
  if (current.nodeType === 1 && current.tagName !== fresh.tagName) return false;
  return true;
}

function syncFormControl(current, fresh) {
  if (current.nodeType !== 1) return;
  const tag = current.tagName;
  const focused = current === document.activeElement;

  if (tag === 'INPUT') {
    const type = (current.getAttribute('type') || 'text').toLowerCase();
    if (type === 'checkbox' || type === 'radio') {
      current.checked = fresh.checked;
      current.indeterminate = fresh.indeterminate;
    } else if (type === 'date' || type === 'time' || type === 'month' || type === 'week' || type === 'hidden') {
      current.value = fresh.value;
    } else if (!focused) {
      const wasEdited = current.value !== current.defaultValue;
      const nextValue = fresh.value;
      current.defaultValue = fresh.defaultValue;
      if (!wasEdited) current.value = nextValue;
    }
  } else if (tag === 'TEXTAREA') {
    if (!focused) {
      const wasEdited = current.value !== current.defaultValue;
      const nextValue = fresh.value;
      current.defaultValue = fresh.defaultValue;
      if (!wasEdited) current.value = nextValue;
    }
  } else if (tag === 'SELECT' && !focused) {
    const nextValue = fresh.value;
    if (Array.from(current.options).some(option => option.value === nextValue)) {
      current.value = nextValue;
    }
  }
}

function morphNode(current, fresh) {
  if (!compatibleNodes(current, fresh)) return fresh.cloneNode(true);

  if (current.nodeType === 3 || current.nodeType === 8) {
    if (current.nodeValue !== fresh.nodeValue) current.nodeValue = fresh.nodeValue;
    return current;
  }

  const nextAttributes = new Map(Array.from(fresh.attributes, attribute => [attribute.name, attribute.value]));
  Array.from(current.attributes).forEach(attribute => {
    if (!nextAttributes.has(attribute.name)) current.removeAttribute(attribute.name);
  });
  nextAttributes.forEach((value, name) => {
    if (current.getAttribute(name) !== value) current.setAttribute(name, value);
  });

  morphChildren(current, fresh);
  syncFormControl(current, fresh);
  return current;
}

function morphChildren(currentParent, freshParent) {
  // Keep the document viewer attached: detaching its PDF iframe resets its scroll position.
  const oldChildren = Array.from(currentParent.childNodes).filter(node => !(node.nodeType === 1 && node.matches('.suggestion-image-preview')));
  const newChildren = Array.from(freshParent.childNodes);
  const keyed = new Map();
  oldChildren.forEach(node => {
    const key = domKey(node);
    if (key) keyed.set(key, node);
  });
  const used = new Set();
  let searchFrom = 0;

  newChildren.forEach((freshNode, index) => {
    const key = domKey(freshNode);
    let candidate = key ? keyed.get(key) : null;

    if (!candidate && !key) {
      const preferred = oldChildren[index];
      if (preferred && !used.has(preferred) && !domKey(preferred) && compatibleNodes(preferred, freshNode)) {
        candidate = preferred;
      } else {
        for (let cursor = searchFrom; cursor < oldChildren.length; cursor++) {
          const option = oldChildren[cursor];
          if (!used.has(option) && !domKey(option) && compatibleNodes(option, freshNode)) {
            candidate = option;
            searchFrom = cursor + 1;
            break;
          }
        }
      }
    }

    let nextNode;
    if (candidate && !used.has(candidate)) {
      used.add(candidate);
      nextNode = morphNode(candidate, freshNode);
      if (nextNode !== candidate && candidate.parentNode === currentParent) {
        currentParent.replaceChild(nextNode, candidate);
      }
    } else {
      nextNode = freshNode.cloneNode(true);
    }

    const reference = currentParent.childNodes[index] || null;
    if (reference !== nextNode) currentParent.insertBefore(nextNode, reference);
  });

  oldChildren.forEach(node => {
    if (!used.has(node) && node.parentNode === currentParent) currentParent.removeChild(node);
  });
}

function frame(html) {
  // Preserve transient UI across realtime data refreshes.
  // Live homework snapshots may rerender the workspace while a file is open.
  const sidebarWasOpen = root.querySelector('.sidebar')?.classList.contains('open') || false;
  const template = document.createElement('template');
  const popup = state.popupNotification
    ? '<aside class="student-notification-popup" role="status" aria-live="polite"><div class="student-notification-popup-mark">✦</div><div class="student-notification-popup-copy"><small>НОВОЕ УВЕДОМЛЕНИЕ</small><strong>' + esc(state.popupNotification.title) + '</strong><p>' + esc(state.popupNotification.body) + '</p><button type="button" class="student-notification-popup-open" data-tab="inbox">Открыть уведомления →</button></div><button type="button" class="student-notification-popup-close" data-action="dismiss-notification-popup" aria-label="Закрыть">×</button></aside>'
    : '';
  template.innerHTML = html + popup + '<div id="toast" role="status" aria-live="polite"></div>';
  morphChildren(root, template.content);
  startHomeworkExpiryTicker();
  updateHomeworkCountdowns();
  if (sidebarWasOpen) {
    root.querySelector('.sidebar')?.classList.add('open');
    root.querySelector('.sidebar-backdrop')?.classList.add('visible');
  }
}

function renderSetup() {
  frame('<main class="setup"><div class="monogram">S</div><p class="eyebrow">НАСТРОЙКА SUPABASE</p><h1>STUDIUM</h1><p class="muted">Подключи Supabase, чтобы запустить учебное пространство.</p><article class="panel"><h2>Параметры проекта</h2><ol><li>Создай проект в <a href="https://supabase.com/dashboard" target="_blank" rel="noreferrer">Supabase Dashboard</a>.</li><li>Добавь <code>VITE_SUPABASE_URL</code> и <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> в переменные окружения.</li><li>Примени SQL-миграции из каталога <code>supabase/migrations</code>.</li><li>В настройках Authentication отключи подтверждение email, так как вход выполняется по логину.</li></ol></article></main>');
}

function renderAuth(mode = 'login', message = '') {
  const signup = mode === 'signup';
  state.authMode = mode;
  frame('<main class="auth"><section class="auth-intro"><img class="auth-brand-image" src="./studium-wordmark.svg?v=2" alt="STUDIUM"><p>Всё важное для учёбы — в одном пространстве.</p><div class="ornament">— ✦ —</div></section><section class="panel auth-panel"><div class="switch"><button type="button" data-mode="login" class="' + (!signup ? 'active' : '') + '">Войти</button><button type="button" data-mode="signup" class="' + (signup ? 'active' : '') + '">Регистрация</button></div><h2>' + (signup ? 'Создать аккаунт' : 'С возвращением') + '</h2><p class="muted">' + (message ? esc(message) : (signup ? 'Создай аккаунт, чтобы присоединиться к своей группе.' : 'Войди в своё учебное пространство.')) + '</p><form id="auth-form" class="form">' + (signup ? '<label>ФИО<input name="full_name" minlength="2" maxlength="80" autocomplete="name" required placeholder="Жабов Жаб Жабович"></label>' : '') + '<label>Логин<input name="username" type="text" minlength="3" maxlength="24" autocapitalize="none" spellcheck="false" autocomplete="username" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,23}" required placeholder=""><small class="muted">3–24 символа: латинские буквы, цифры, точка, дефис или подчёркивание.</small></label><label>Пароль<span class="password-input-wrap"><input name="password" type="password" minlength="8" autocomplete="' + (signup ? 'new-password' : 'current-password') + '" required placeholder="Не менее 8 символов"><button class="password-toggle" type="button" data-toggle-password aria-label="Показать пароль" title="Показать пароль"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></span></label><button class="btn primary" type="submit">' + (signup ? 'Создать аккаунт' : 'Войти') + '</button></form>' + (!signup ? '<div class="auth-recovery"><button type="button" class="auth-recovery-trigger" data-action="toggle-recovery">Забыли пароль?</button><div class="auth-recovery-links" data-recovery-links hidden><p>Для восстановления доступа свяжитесь с администратором STUDIUM:</p><a href="https://vk.ru/whedeshka" target="_blank" rel="noopener noreferrer">ВКонтакте</a><a href="https://t.me/whedeshka" target="_blank" rel="noopener noreferrer">Telegram</a></div></div>' : '') + '<p class="foot muted">STUDIUM · учебное пространство твоей группы</p></section></main>');
}

async function ensureProfile(user) {
  const { data, error } = await supabase.from('profiles')
    .select('id, username, full_name, patronymic, avatar_path, appearance_theme, appearance_mode').eq('id', user.id).maybeSingle();
  if (error) throw error;
  let profile = data;
  if (!profile) {
    const username = normalizeUsername(user.user_metadata?.username || (user.email || '').split('@')[0]);
    const fullName = String(user.user_metadata?.full_name || username || 'Студент');
    const { data: created, error: insertError } = await supabase.from('profiles').insert({
      id: user.id, username, full_name: fullName, patronymic: '', avatar_path: null, appearance_theme: 'mono', appearance_mode: 'light'
    }).select('id, username, full_name, patronymic, avatar_path, appearance_theme, appearance_mode').single();
    if (insertError) throw insertError;
    profile = created;
  }
  state.profile = {
    fullName: profile.full_name || '',
    patronymic: profile.patronymic || '',
    username: profile.username || '',
    avatarPath: profile.avatar_path || null,
    appearanceTheme: profile.appearance_theme || 'mono',
    appearanceMode: profile.appearance_mode || 'light'
  };
  state.theme = state.profile.appearanceTheme;
  state.themeMode = state.profile.appearanceMode;
  applyTheme(state.theme, state.themeMode);
}

async function loadMemberships() {
  const { data, error } = await supabase.from('group_members')
    .select('group_id, role, display_name, joined_at, study_groups(id, name)')
    .eq('user_id', state.user.id);
  if (error) throw error;
  let inviteRows = [];
  if ((data || []).some(item => item.role === 'leader')) {
    const result = await supabase.rpc('get_my_group_invite_codes');
    if (result.error) throw result.error;
    inviteRows = result.data || [];
  }
  const inviteByGroup = new Map(inviteRows.map(item => [item.group_id, item.code]));
  state.memberships = (data || []).map(item => ({
    id: item.group_id, groupId: item.group_id, role: item.role,
    name: item.study_groups?.name || 'Учебная группа',
    inviteCode: item.role === 'leader' ? (inviteByGroup.get(item.group_id) || null) : null,
    joinedAt: item.joined_at
  }));
}

const PRESENCE_IDLE_LIMIT_MS = 2 * 60 * 1000;
const PRESENCE_HEARTBEAT_MS = 30 * 1000;
const PRESENCE_ADMIN_REFRESH_MS = 15 * 1000;
const STUDIUM_ADMIN_ID = '5c467a35-c7f4-4d6b-b3a3-592e2a179740';

async function heartbeatPresence() {
  if (!state.user?.uid || document.visibilityState === 'hidden') return;
  const { error } = await supabase.rpc('studium_set_presence', {
    p_group_id: state.group?.id || null,
    p_online: true
  });
  if (error) console.warn('STUDIUM presence heartbeat:', error.message);
}

function stopPresenceTracking() {
  if (state.presenceHeartbeatTimer) clearInterval(state.presenceHeartbeatTimer);
  if (state.adminPresenceRefreshTimer) clearInterval(state.adminPresenceRefreshTimer);
  if (state.presenceActivityHandler) {
    ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach(eventName => {
      document.removeEventListener(eventName, state.presenceActivityHandler);
    });
  }
  if (state.presenceVisibilityHandler) document.removeEventListener('visibilitychange', state.presenceVisibilityHandler);
  state.presenceHeartbeatTimer = null;
  state.adminPresenceRefreshTimer = null;
  state.presenceActivityHandler = null;
  state.presenceVisibilityHandler = null;
  state.presenceTrackingStarted = false;
}

async function markPresenceOffline() {
  if (!state.user?.uid) return;
  const { error } = await supabase.rpc('studium_set_presence', {
    p_group_id: state.group?.id || null,
    p_online: false
  });
  if (error) console.warn('STUDIUM presence sign-out:', error.message);
}

function startPresenceTracking() {
  if (!state.user?.uid || state.presenceTrackingStarted) return;
  state.presenceTrackingStarted = true;
  state.presenceLastActivityAt = Date.now();
  state.presenceActivityHandler = () => {
    const wasIdle = Date.now() - state.presenceLastActivityAt >= PRESENCE_IDLE_LIMIT_MS;
    state.presenceLastActivityAt = Date.now();
    if (wasIdle && document.visibilityState === 'visible') heartbeatPresence();
  };
  ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach(eventName => {
    document.addEventListener(eventName, state.presenceActivityHandler, { passive: true });
  });
  state.presenceVisibilityHandler = () => {
    if (document.visibilityState === 'visible') {
      state.presenceLastActivityAt = Date.now();
      heartbeatPresence();
      // Show notifications received while the user was on another tab,
      // without polling or redrawing the page in the background.
      if (state.popupNotification && state.user?.uid && state.group?.id) {
        renderWorkspace();
      }
    }
  };
  document.addEventListener('visibilitychange', state.presenceVisibilityHandler);
  heartbeatPresence();
  state.presenceHeartbeatTimer = setInterval(() => {
    const recentlyActive = Date.now() - state.presenceLastActivityAt < PRESENCE_IDLE_LIMIT_MS;
    if (recentlyActive && document.visibilityState === 'visible') heartbeatPresence();
  }, PRESENCE_HEARTBEAT_MS);
  state.adminPresenceRefreshTimer = setInterval(async () => {
    if (!state.isAdmin || state.tab !== 'admin' || document.visibilityState === 'hidden') return;
    try {
      await loadOnlineUsers();
      if (state.group) refreshActiveTab();
      else renderAdminStandalone();
    } catch (error) {
      console.warn('STUDIUM online users refresh:', error.message);
    }
  }, PRESENCE_ADMIN_REFRESH_MS);
}

async function loadOnlineUsers() {
  if (!state.isAdmin) return;
  const { data: serverNow, error: clockError } = await supabase.rpc('studium_server_now');
  if (clockError) throw clockError;
  const cutoff = new Date(new Date(serverNow).getTime() - PRESENCE_IDLE_LIMIT_MS).toISOString();
  const { data: presenceRows, error } = await supabase.from('user_presence')
    .select('user_id,last_seen_at,group_id')
    .gte('last_seen_at', cutoff)
    .order('last_seen_at', { ascending: false });
  if (error) throw error;
  const rows = presenceRows || [];
  const userIds = [...new Set(rows.map(row => row.user_id))];
  if (!userIds.length) { state.onlineUsers = []; return; }
  const [{ data: profiles, error: profileError }, { data: memberships, error: memberError }] = await Promise.all([
    supabase.from('profiles').select('id,username,full_name,patronymic').in('id', userIds),
    supabase.from('group_members').select('user_id,group_id,role,display_name').in('user_id', userIds)
  ]);
  if (profileError) throw profileError;
  if (memberError) throw memberError;
  const groupIds = [...new Set(rows.map(row => row.group_id).filter(Boolean))];
  let groups = [];
  if (groupIds.length) {
    const { data, error: groupError } = await supabase.from('study_groups').select('id,name').in('id', groupIds);
    if (groupError) throw groupError;
    groups = data || [];
  }
  const profileById = new Map((profiles || []).map(profile => [profile.id, profile]));
  const groupById = new Map(groups.map(group => [group.id, group.name]));
  const memberByUser = new Map((memberships || []).map(member => [member.user_id + ':' + member.group_id, member]));
  state.onlineUsers = rows.map(row => {
    const profile = profileById.get(row.user_id) || {};
    const member = memberByUser.get(row.user_id + ':' + row.group_id);
    const name = member?.display_name || displayFullName({
      fullName: profile.full_name,
      patronymic: profile.patronymic,
      username: profile.username
    });
    return {
      userId: row.user_id,
      name,
      username: profile.username || '',
      groupName: groupById.get(row.group_id) || 'Без группы',
      role: row.user_id === STUDIUM_ADMIN_ID ? 'Администратор' : (member?.role === 'leader' ? 'Староста' : 'Студент'),
      lastSeenAt: row.last_seen_at
    };
  });
}

async function boot(user = null) {
  state.user = user ? { ...user, uid: user.id } : null;
  if (!state.user) {
    stopLiveHomeworkUpdates();
    stopPresenceTracking();
    state.onlineUsers = [];
    state.profile = null;
    state.group = null;
    state.memberships = [];
    return renderAuth(state.authMode || 'login');
  }
  await ensureProfile(state.user);
  const { data: adminFlag, error: adminError } = await supabase.rpc('is_studium_admin');
  if (adminError) throw adminError;
  // Keep the admin navigation visible for the designated account even if the RPC response is stale; database RLS remains the actual security boundary.
  state.isAdmin = adminFlag === true || state.user.uid === STUDIUM_ADMIN_ID;
  startPresenceTracking();
  await loadMemberships();
  if (state.isAdmin) {
    await loadAdminGroups();
    if (!state.memberships.length) { state.group = null; state.tab = 'admin'; await loadOnlineUsers(); return renderAdminStandalone(); }
  }
  if (!state.memberships.length) return renderOnboarding();
  const saved = localStorage.getItem('studium-group');
  const membership = state.memberships.find(item => item.groupId === saved) || state.memberships[0];
  await selectGroup(membership.groupId);
}

function renderOnboarding() {
  frame('<main class="onboard"><header><a class="wordmark brand-wordmark" href="#" aria-label="STUDIUM"><img class="brand-wordmark-image" src="./studium-wordmark.svg?v=1" alt="STUDIUM"></a><button class="btn ghost" data-action="logout">Выйти</button></header><section><p class="eyebrow">ДОБРО ПОЖАЛОВАТЬ</p><h1>Твоя учебная<br><em>группа начинается здесь.</em></h1><p class="muted lead">Создай новое пространство или найди существующую группу по названию.</p><div class="onboard-grid"><form id="create-group" class="panel form"><span class="tile-icon">＋</span><h2>Создать группу</h2><p class="muted">Ты станешь старостой группы. Название должно быть уникальным.</p><label>Название<input name="name" required minlength="2" maxlength="80" placeholder="Например, ИС-21"></label><button class="btn primary">Создать группу</button></form><form id="join-group" class="panel form"><span class="tile-icon">↗</span><h2>Вступить в группу</h2><p class="muted">Введи точное название учебной группы.</p><label>Название группы<input name="name" required minlength="2" maxlength="80" placeholder="Например, ИС-21"></label><button class="btn secondary">Найти и присоединиться</button></form></div></section></main>');
}

function stopLiveHomeworkUpdates() {
  state.liveSubscriptionToken += 1;
  state.liveUnsubscribers.forEach(unsubscribe => {
    try { unsubscribe(); } catch (error) { console.warn('STUDIUM unsubscribe:', error); }
  });
  state.liveUnsubscribers = [];
}

function subscribeToLiveHomework() {
  stopLiveHomeworkUpdates();
  if (!state.user?.uid || !state.group?.id) return;
  const userId = state.user.uid;
  const groupId = state.group.id;
  const channel = supabase.channel('student-notifications-' + userId + '-' + groupId)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'notifications',
      filter: 'user_id=eq.' + userId
    }, payload => {
      const item = payload.new;
      if (!item || item.group_id !== groupId || item.user_id !== userId) return;
      if (item.actor_id === userId) return;
      if (!['announcement', 'homework_approved', 'homework_rejected'].includes(item.type)) return;
      if (state.notifications.some(existing => existing.id === item.id)) return;
      state.notifications = [item, ...state.notifications].slice(0, 100);
      state.popupNotification = item;
      clearTimeout(state.notificationPopupTimer);
      // Do not redraw the app while its browser tab is in the background.
      // Keep the notification queued and display it when the user returns.
      if (document.visibilityState === 'visible') renderWorkspace();
    })
    .subscribe(status => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.warn('STUDIUM notifications realtime:', status);
      }
    });
  state.liveUnsubscribers.push(() => supabase.removeChannel(channel));
}

async function loadAdminGroups() {
  if (!state.isAdmin) return;
  const [{ data: groups, error }, { data: members, error: membersError }] = await Promise.all([
    supabase.from('study_groups').select('id,name,created_at,specialty,course').order('name'),
    supabase.from('group_members').select('group_id,user_id,role,display_name')
  ]);
  if (error) throw error;
  if (membersError) throw membersError;
  const counts = new Map();
  (members || []).forEach(member => counts.set(member.group_id, (counts.get(member.group_id) || 0) + 1));
  state.adminGroups = (groups || []).map(group => ({ ...group, memberCount: counts.get(group.id) || 0 }));
}

function renderAdminStandalone() {
  frame('<main class="admin-standalone"><div class="admin-top"><span class="wordmark">STUDIUM</span><span class="admin-pill">ADMIN</span><button class="btn ghost" data-action="logout">Выйти</button></div>' + renderAdminPanel() + '</main>');
}

function renderAdminPanel() {
  if (!state.isAdmin) return empty('Нет доступа', 'Этот раздел доступен только администратору.');
  const groups = state.adminGroups.map(group =>
    '<article class="admin-group-card"><div><strong>' + esc(group.name) + '</strong><small>' +
    Number(group.memberCount) + ' участников' + (group.course ? ' · ' + esc(group.course) + ' курс' : '') +
    '</small></div><button class="btn primary" data-admin-open-group="' + esc(group.id) + '">Открыть группу</button></article>'
  ).join('');
  const onlineCount = state.onlineUsers.length;
  const onlineAdmins = state.onlineUsers.filter(user => user.role === 'Администратор').length;
  const onlineLeaders = state.onlineUsers.filter(user => user.role === 'Староста').length;
  const onlineStudents = onlineCount - onlineAdmins - onlineLeaders;
  const onlineRows = state.onlineUsers.map(user =>
    '<article class="admin-online-user"><span class="admin-online-dot"></span><span class="admin-online-user-copy"><strong>' + esc(user.name) + '</strong><small>' + esc(user.groupName) + ' · ' + esc(user.role) + '</small></span><time>' + new Date(user.lastSeenAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) + '</time></article>'
  ).join('');
  return '<section class="admin-page">' +
    '<div class="admin-heading"><div><p class="eyebrow">СИСТЕМНЫЙ ДОСТУП</p><h1>Администрирование</h1><p class="muted">Полное управление учебными группами STUDIUM</p></div><span class="admin-pill">ADMIN</span></div>' +
    '<section class="admin-online-panel panel"><div class="admin-online-heading"><div><p class="eyebrow">АКТИВНОСТЬ</p><h2>Сейчас на сайте <span class="admin-live-pill"><i></i> LIVE</span></h2><p class="muted">Онлайн, если пользователь активен за последние 2 минуты</p></div><strong class="admin-online-total">' + onlineCount + '</strong></div><div class="admin-online-breakdown"><span>Студенты <b>' + onlineStudents + '</b></span><span>Старосты <b>' + onlineLeaders + '</b></span><span>Администраторы <b>' + onlineAdmins + '</b></span></div>' + (onlineRows ? '<div class="admin-online-list">' + onlineRows + '</div>' : '<p class="muted admin-online-empty">Сейчас никого нет онлайн</p>') + '</section>' +
    '<div class="admin-stats"><article><strong>' + state.adminGroups.length + '</strong><span>Учебных групп</span></article><article><strong>' + state.adminGroups.reduce((sum,g)=>sum+Number(g.memberCount||0),0) + '</strong><span>Участников</span></article></div>' +
    '<div class="admin-section-title"><h2>Все группы</h2><button class="btn ghost" data-action="admin-refresh">Обновить</button></div>' +
    (groups || empty('Групп пока нет','Создай или подключи учебную группу.')) +
    '<div class="admin-section-title"><h2>Сброс пароля</h2></div>' +
    '<form id="admin-password-reset-form" class="form panel"><p class="muted">Выдай пользователю новый временный пароль. Действие доступно только системному администратору.</p><label>Логин пользователя<input name="username" required minlength="3" maxlength="24" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,23}" placeholder="Например, student_01"></label><button class="btn primary" type="submit">Сгенерировать временный пароль</button></form>' +
    (state.adminResetResult ? '<article class="panel"><strong>Временный пароль для ' + esc(state.adminResetResult.username) + '</strong><p><code style="user-select:all;word-break:break-all">' + esc(state.adminResetResult.temporaryPassword) + '</code></p><small class="muted">Передай пароль пользователю лично. Он уже действует.</small></article>' : '') +
    '</section>';
}

async function selectGroup(groupId) {
  let membership = state.memberships.find(item => item.groupId === groupId);
  if (!membership && state.isAdmin) {
    const { data, error } = await supabase.from('study_groups').select('id,name').eq('id', groupId).single();
    if (error) throw error;
    membership = { id: data.id, groupId: data.id, role: 'leader', name: data.name, inviteCode: null };
  }
  if (!membership) throw new Error('Группа не найдена в твоём списке.');
  let groupSnapshot;
  try {
    groupSnapshot = await getDoc(doc(db, 'groups', groupId));
  } catch (error) {
    error.message = 'Не удалось открыть группу: ' + error.message;
    throw error;
  }
  if (!groupSnapshot.exists()) throw new Error('Учебная группа не найдена.');
  stopLiveHomeworkUpdates();
  state.collectionCache = new Map();
  state.groupMembersLoaded = false;
  state.tasks = []; state.suggestions = []; state.lessons = []; state.progress = new Map();
  state.attendance = []; state.attendanceRecords = []; state.materials = []; state.makeups = [];
  state.groupMembers = [];
  state.group = { id: groupSnapshot.id, ...groupSnapshot.data() };
  state.activeMembership = membership;
  heartbeatPresence();
  state.role = membership.role;
  localStorage.setItem('studium-group', groupId);
  await loadWorkspace();
  renderWorkspace();
  subscribeToLiveHomework();
}

async function cachedGroupDocs(key, input) {
  if (state.collectionCache.has(key)) return state.collectionCache.get(key);
  const groupId = state.group?.id;
  const request = getDocs(input).catch(error => {
    state.collectionCache.delete(key);
    throw error;
  });
  state.collectionCache.set(key, request);
  return request;
}

async function loadGroupMembers() {
  if (state.groupMembersLoaded) return;
  const gid = state.group.id;
  const members = await cachedGroupDocs('members', collection(db, 'groups', gid, 'members'));
  if (state.group?.id !== gid) return;
  const memberRows = members.docs.map(item => ({ id: item.id, ...item.data() }));
  const memberIds = memberRows.map(member => member.id).filter(Boolean);
  if (memberIds.length) {
    const { data: avatarProfiles, error } = await supabase.from('profiles')
      .select('id, avatar_path, full_name, patronymic, username').in('id', memberIds);
    if (error) throw error;
    const profileByUser = new Map((avatarProfiles || []).map(profile => [profile.id, profile]));
    state.groupMembers = memberRows.map(member => {
      const profile = profileByUser.get(member.id) || {};
      const groupAvatarPath = member.avatarPath || null;
      const profileAvatarPath = profile.avatar_path || null;
      const reactionDisplayName = [profile.full_name, profile.patronymic].filter(Boolean).join(' ') || profile.username || member.displayName || member.fullName || member.username || 'Участник';
      return { ...member, reactionDisplayName, groupAvatarPath, profileAvatarPath, avatarPath: groupAvatarPath || profileAvatarPath };
    });
  } else state.groupMembers = memberRows;
  state.groupMembersLoaded = true;
}

async function ensureTabData(tab = state.tab) {
  const gid = state.group?.id;
  if (!gid) return;
  const userId = state.user.uid;
  const isLeader = state.role === 'leader';
  const tasksRef = collection(db, 'groups', gid, 'tasks');
  const lessonsRef = collection(db, 'groups', gid, 'lessons');
  const suggestionsRef = collection(db, 'groups', gid, 'taskSuggestions');
  const progressRef = collection(db, 'groups', gid, 'taskProgress');
  const attendanceRef = collection(db, 'groups', gid, 'attendanceResponses');
  const attendanceRecordsRef = collection(db, 'groups', gid, 'attendanceRecords');
  const materialsRef = collection(db, 'groups', gid, 'materials');
  const taskCommentsRef = collection(db, 'groups', gid, 'taskComments');
  const makeupsRef = collection(db, 'groups', gid, 'makeups');
  const jobs = [];
  const add = (key, input, label, apply) => {
    jobs.push(cachedGroupDocs(key, input).then(snapshot => {
      if (state.group?.id === gid) apply(snapshot);
    }).catch(error => {
      console.error('STUDIUM Supabase query failed:', label, error);
      error.message = label + ': ' + error.message;
      throw error;
    }));
  };
  const wantsOverview = tab === 'overview';
  const wantsDeadlines = tab === 'deadlines';
  const wantsSchedule = tab === 'tasks' || tab === 'schedule';
  const wantsModeration = tab === 'moderation' && isLeader;
  const wantsAttendance = tab === 'attendance';
  if (wantsOverview || wantsDeadlines || wantsSchedule) {
    jobs.push(loadGroupMembers());
    add('taskComments', query(taskCommentsRef, orderBy('createdAt', 'asc')), 'Комментарии к ДЗ',
      snapshot => { state.taskComments = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); });
    add('tasks', query(tasksRef, orderBy('lessonDate', 'asc')), 'Домашние задания',
      snapshot => {
        state.tasks = snapshot.docs.map(item => ({ id: item.id, ...item.data() }))
          .sort((a,b) => String(a.lessonDate || a.dueDate || '').localeCompare(String(b.lessonDate || b.dueDate || '')));
        if (isLeader) void cleanupExpiredHomework();
      });
    add('progress:' + userId, query(progressRef, where('userId', '==', userId)), 'Личный прогресс',
      snapshot => { state.progress = new Map(snapshot.docs.map(item => [item.data().taskId, item.data().completed === true])); });
  }
  if (wantsOverview || wantsSchedule || wantsModeration || wantsAttendance) {
    add('lessons', query(lessonsRef, orderBy('weekday', 'asc'), orderBy('weekNumber', 'asc'), orderBy('startsAt', 'asc')), 'Расписание',
      snapshot => { state.lessons = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); });
  }
  if (wantsOverview || wantsSchedule || wantsModeration) {
    const suggestionQuery = isLeader
      ? query(suggestionsRef, where('status', '==', 'pending'), orderBy('createdAt', 'desc'))
      : query(suggestionsRef, where('submittedBy', '==', userId), orderBy('createdAt', 'desc'));
    add('suggestions:' + (isLeader ? 'pending' : userId), suggestionQuery, 'Предложения ДЗ',
      snapshot => { state.suggestions = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); });
    if (wantsModeration) jobs.push(loadGroupMembers());
  }
  if (wantsAttendance) {
    const date = state.attendanceDate;
    const constraints = [where('lessonDate', '==', date)];
    if (!isLeader) constraints.push(where('userId', '==', userId));
    add('attendance:' + date + ':' + (isLeader ? 'leader' : userId), query(attendanceRef, ...constraints), 'Предварительная посещаемость',
      snapshot => { state.attendance = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); });
    if (isLeader) {
      add('attendanceRecords:' + date, query(attendanceRecordsRef, where('lessonDate', '==', date)), 'Официальная посещаемость',
        snapshot => { state.attendanceRecords = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); });
    } else state.attendanceRecords = [];
    jobs.push(loadGroupMembers());
  }
  if (tab === 'duties') {
    jobs.push(loadGroupMembers());
    add('lessons', query(lessonsRef, orderBy('weekday', 'asc'), orderBy('weekNumber', 'asc'), orderBy('startsAt', 'asc')), 'Расписание для дежурств',
      snapshot => { state.lessons = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); });
    jobs.push((async () => {
      const snap = await getDoc(groupDocument('duties', 'config'));
      state.dutyConfig = snap.exists() ? snap.data() : null;
      if (state.dutyConfig?.queues) {
        let hadHistory = false;
        for (const queue of Object.values(state.dutyConfig.queues)) {
          if (Object.prototype.hasOwnProperty.call(queue || {}, 'history')) {
            delete queue.history;
            hadHistory = true;
          }
        }
        if (hadHistory) {
          state.dutyConfig.updatedAt = new Date().toISOString();
          await setDoc(groupDocument('duties', 'config'), state.dutyConfig);
        }
      }
    })());
  }
  if (tab === 'library') {
    add('lessons', query(lessonsRef, orderBy('weekday', 'asc'), orderBy('weekNumber', 'asc'), orderBy('startsAt', 'asc')), 'Предметы для библиотеки',
      snapshot => { state.lessons = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); });
    add('materials', query(materialsRef, orderBy('createdAt', 'desc')), 'Материалы группы',
      snapshot => { state.materials = snapshot.docs.map(item => ({ id: item.id, ...item.data() })); });
  }
  if (tab === 'inbox') {
    jobs.push((async () => {
      const [{ data, error }, { data: reactions, error: reactionError }] = await Promise.all([
        supabase.from('notifications').select('id,type,title,body,metadata,created_at,read_at,actor_id,event_id')
          .eq('group_id', gid).eq('user_id', userId).order('created_at', { ascending: false }),
        supabase.from('notification_reactions').select('event_id,user_id,emoji').eq('group_id', gid)
      ]);
      if (error) throw error;
      if (reactionError) throw reactionError;
      if (state.group?.id === gid) {
        state.notifications = data || [];
        state.notificationReactions = reactions || [];
        if (state.role === 'leader') {
          const { data: receipts, error: receiptsError } = await supabase.rpc('get_group_announcement_read_receipts', { p_group_id: gid });
          if (receiptsError) throw receiptsError;
          state.announcementReadReceipts = receipts || [];
        } else state.announcementReadReceipts = [];
      }
    })());
  }
  if (tab === 'manage') jobs.push(loadGroupMembers());
  await Promise.all(jobs);
}

async function loadWorkspace() {
  if (!state.group?.id) return;
  await loadGroupMembers();
  await ensureTabData(state.tab);
  const [{ data: inboxRows, error: inboxError }, { data: reactionRows, error: reactionError }] = await Promise.all([
    supabase.from('notifications').select('id,type,title,body,metadata,created_at,read_at,actor_id,event_id')
      .eq('group_id', state.group.id).eq('user_id', state.user.uid).order('created_at', { ascending: false }),
    supabase.from('notification_reactions').select('event_id,user_id,emoji').eq('group_id', state.group.id)
  ]);
  if (inboxError) throw inboxError;
  if (reactionError) throw reactionError;
  state.notifications = inboxRows || [];
  state.notificationReactions = reactionRows || [];
  // Show the newest unread student-facing notification whenever the workspace is entered.
  state.popupNotification = state.notifications.find(item =>
    !item.read_at &&
    item.actor_id !== state.user.uid &&
    ['announcement', 'homework_approved', 'homework_rejected'].includes(item.type)
  ) || null;
  clearTimeout(state.notificationPopupTimer);
  if (state.role === 'leader') {
          const { data: receipts, error: receiptsError } = await supabase.rpc('get_group_announcement_read_receipts', { p_group_id: state.group.id });
          if (receiptsError) throw receiptsError;
          state.announcementReadReceipts = receipts || [];
  } else state.announcementReadReceipts = [];
}

function sidebarIcon(name) {
  const paths = {
    overview: '<path d="m3 10 9-7 9 7"/><path d="M5 9v11h14V9"/>',
    deadlines: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="m9 15 2 2 4-4"/>',
    inbox: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    megaphone: '<path d="m3 11 18-5v12l-18-5z"/><path d="M7 13.5 9 21h4l-2-6.5M21 10v4"/>',
    schedule: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 14h3M14 14h2M8 17h3"/>',
    moderation: '<path d="M9 12l2 2 4-4"/><path d="M12 3 4 6v5c0 5 3.5 8 8 10 4.5-2 8-5 8-10V6z"/>',
    attendance: '<path d="M4 19V5M4 19h16"/><path d="M8 15v-4M12 15V7M16 15V9"/>',
    duties: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3.5h6M8 10l1.5 1.5L12 9M14 10h2M8 16l1.5 1.5L12 15M14 16h2"/>',
    library: '<path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v18H6.5A2.5 2.5 0 0 1 4 17.5z"/><path d="M4 6h16M8 10h8M8 14h8"/>',
    manage: '<circle cx="9" cy="8" r="3"/><path d="M3.5 19v-1.2a5.5 5.5 0 0 1 11 0V19z"/><circle cx="17" cy="9" r="2.4"/><path d="M16.5 14.2a4.5 4.5 0 0 1 4 4.5v.3h-3.2"/>',
    appearance: '<path d="M12 3a9 9 0 1 0 0 18h1.2a2 2 0 0 0 1.5-3.3 1.5 1.5 0 0 1 1.1-2.5H18a3 3 0 0 0 3-3c0-5.1-4-9.2-9-9.2Z"/><circle cx="7.5" cy="10" r="1"/><circle cx="11" cy="7" r="1"/><circle cx="16" cy="8.5" r="1"/>',
    install: '<rect x="5" y="2.5" width="14" height="19" rx="2.5"/><path d="M12 7v7m-3-3 3 3 3-3M10 18h4"/>'
  };
  return '<svg class="sidebar-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[name] || '') + '</svg>';
}

function navButton(tab, icon, title) {
  return '<button type="button" class="' + (state.tab === tab ? 'active' : '') + '" data-tab="' + tab + '">' + sidebarIcon(icon) + '<span class="nav-label">' + title + '</span></button>';
}

function refreshActiveTab() {
  const content = root.querySelector('.content');
  if (!content) return;
  content.innerHTML = renderCurrentTab();
}

function hasUnsavedFormDraft() {
  const active = document.activeElement;
  // Any focused editable field can contain input that a background redraw
  // would otherwise destroy.
  if (active && root.contains(active) &&
      active.matches('input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), textarea, select, [contenteditable="true"]')) {
    return true;
  }

  // Keep changed values safe even if focus temporarily moves away, e.g. to
  // attach a file after entering text.
  return Array.from(root.querySelectorAll('form')).some(form =>
    Array.from(form.elements).some(field => {
      if (field.disabled) return false;
      if (field.type === 'file') return Boolean(field.files && field.files.length);
      if (field.type === 'checkbox' || field.type === 'radio') return field.checked !== field.defaultChecked;
      if (field.tagName === 'TEXTAREA' || field.tagName === 'INPUT') return field.type !== 'hidden' && field.value !== field.defaultValue;
      if (field.tagName === 'SELECT') return Array.from(field.options).some(option => option.selected !== option.defaultSelected);
      return false;
    })
  );
}

function renderWorkspace() {
  const specialMemberUserId = '5394ec65-4ea6-4e32-b08b-0f4471d0b8fd';
  const groupMemberCount = state.groupMembers.filter(member => member.id !== specialMemberUserId).length;
  const leader = state.role === 'leader';
  const name = displayFullName(state.profile);
  const mainTabs = [
    navButton('overview', 'overview', 'Обзор'),
    navButton('inbox', 'inbox', 'Почта' + (state.notifications.filter(item => !item.read_at).length ? '<b>' + state.notifications.filter(item => !item.read_at).length + '</b>' : '')),
    navButton('deadlines', 'deadlines', 'Календарь дедлайнов'),
    navButton('schedule', 'schedule', 'Расписание и ДЗ')
  ].join('');
  const groupTabs = [
    ...(leader ? [navButton('moderation', 'moderation', 'Одобрение ДЗ' + (state.suggestions.filter(item => item.status === 'pending').length ? '<b>' + state.suggestions.filter(item => item.status === 'pending').length + '</b>' : ''))] : []),
    navButton('attendance', 'attendance', 'Посещаемость'),
    navButton('duties', 'duties', 'Дежурства'),
    navButton('library', 'library', 'Материалы'),
    navButton('manage', 'manage', 'Группа')
  ].join('');
  const settingsTabs = [navButton('appearance', 'appearance', 'Оформление'), navButton('install', 'install', 'Установить приложение')].join('');
  const adminTab = state.isAdmin ? navButton('admin', 'manage', 'Администрирование') : '';

  frame('<div class="layout"><button type="button" class="sidebar-backdrop" data-action="close-menu" aria-label="Закрыть меню"></button><aside class="sidebar"><div class="sidebar-brand-row"><a class="wordmark brand-wordmark" href="#" aria-label="STUDIUM"><img class="brand-wordmark-image" src="./studium-wordmark.svg?v=1" alt="STUDIUM"></a><button type="button" class="support-trigger" data-action="support" aria-label="Поддержка" title="Поддержка"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 0 0-9 9v6a2 2 0 0 0 2 2h2v-7H5a7 7 0 0 1 14 0h-2v7h2a2 2 0 0 0 2-2v-6a9 9 0 0 0-9-9Z"/><path d="M17 20c-1 1-2.5 1.5-5 1.5"/></svg></button></div><div class="group-box"><div class="group-box-heading"><small>ТВОЯ ГРУППА</small></div><strong>' + esc(state.group.name) + '</strong><div class="group-box-meta"><span>' + (leader ? 'Староста' : 'Студент') + '</span><span>' + groupMemberCount + ' участн.</span></div></div><nav><div class="nav-section"><small>ОСНОВНОЕ</small>' + mainTabs + '</div><div class="nav-section"><small>УПРАВЛЕНИЕ ГРУППОЙ</small>' + groupTabs + '</div>' + (adminTab ? '<div class="nav-section admin-nav-section"><small>СИСТЕМА</small>' + adminTab + '</div>' : '') + '<div class="nav-section"><small>НАСТРОЙКИ</small>' + settingsTabs + '</div></nav><div class="side-user"><button type="button" class="side-user-profile" data-tab="profile">' + (state.profile?.avatarPath ? '<img class="avatar side-user-avatar-image" src="' + esc(supabase.storage.from('avatars').getPublicUrl(state.profile.avatarPath).data.publicUrl) + '" alt="Аватар профиля">' : '<span class="avatar">' + esc(name.slice(0,1).toUpperCase()) + '</span>') + '<span class="side-user-copy"><strong>' + esc(name) + '</strong><small>' + esc(state.profile?.username ? '@' + state.profile.username : '') + '</small><em>Мой профиль →</em></span></button><button class="btn ghost" data-action="logout">Выйти</button></div></aside><main class="main"><header class="mobile-head"><button class="btn ghost mobile-menu-button" data-action="menu" aria-label="Открыть меню"><span aria-hidden="true">☰</span></button><a class="wordmark brand-wordmark" href="#" aria-label="STUDIUM"><img class="brand-wordmark-image" src="./studium-wordmark.svg?v=1" alt="STUDIUM"></a></header><div class="content">' + renderCurrentTab() + '</div></main></div>');
}

function heading(eyebrow, title, subtitle, action = '') {
  return '<div class="heading"><div><p class="eyebrow">' + eyebrow + '</p><h1>' + title + '</h1><p class="muted">' + subtitle + '</p></div>' + action + '</div>';
}

function empty(title, text) {
  return '<div class="empty"><div>✳</div><h3>' + title + '</h3><p>' + text + '</p></div>';
}


function materialDateLabel(value) {
  const date = value?.toDate ? value.toDate() : (value ? new Date(value) : null);
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })
    : 'Дата не указана';
}

function safeMaterialUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function formatFileSize(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size < 0) return 'Размер неизвестен';
  if (size < 1024) return size + ' Б';
  if (size < 1024 * 1024) return (size / 1024).toFixed(1).replace('.', ',') + ' КБ';
  if (size < 1024 * 1024 * 1024) return (size / 1024 / 1024).toFixed(2).replace('.', ',') + ' МБ';
  return (size / 1024 / 1024 / 1024).toFixed(2).replace('.', ',') + ' ГБ';
}

function renderMaterialItem(item) {
  const isFile = item.kind === 'file' || Boolean(item.storagePath);
  const safeUrl = safeMaterialUrl(item.externalUrl);
  const detail = isFile
    ? [item.fileName || 'Файл', formatFileSize(item.size)].join(' · ')
    : (item.externalUrl || 'Внешняя ссылка');
  const canPreview = isFile && /\.(pdf|pptx?|docx?|xlsx?|jpe?g|png|webp|txt)$/i.test(item.fileName || item.title || '');
  const action = isFile
    ? '<button type="button" class="btn ghost material-open material-arrow-button" data-action="download-material" data-id="' + esc(item.id) + '"><span class="material-arrow-overlay" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg></span><span class="material-arrow-label">' + (canPreview ? 'Открыть' : 'Скачать') + '</span><span class="material-arrow-spacer" aria-hidden="true">' + (canPreview ? 'Открыть' : 'Скачать') + '</span></button>'
    : (safeUrl
      ? '<a class="btn ghost material-open material-arrow-button" href="' + esc(safeUrl) + '" target="_blank" rel="noopener noreferrer"><span class="material-arrow-overlay" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg></span><span class="material-arrow-label">Открыть ссылку</span><span class="material-arrow-spacer" aria-hidden="true">Открыть ссылку</span></a>'
      : '<span class="material-invalid-link">Некорректная ссылка</span>');
  return '<article class="material-row"><span class="material-icon">' + (isFile ? '↧' : '↗') + '</span>' +
    '<div class="material-copy">' + (item.subject ? '<span class="subject-tag">' + esc(item.subject) + '</span>' : '') + '<strong>' + esc(item.title) + '</strong>' +
    '<small>' + esc(detail) + ' · ' + materialDateLabel(item.createdAt) + '</small>' +
    (item.description ? '<p>' + esc(item.description) + '</p>' : '') + '</div>' +
    '<div class="material-actions">' + action +
    (state.role === 'leader' ? '<button type="button" class="material-delete" data-action="delete-material" data-id="' + esc(item.id) + '" aria-label="Удалить материал" title="Удалить">×</button>' : '') +
    '</div></article>';
}

function renderLibrary() {
  const canManage = state.role === 'leader';
  const uploadPanel = canManage
    ? '<div class="material-create-grid">' +
      '<form id="material-upload-form" class="panel material-form">' +
        '<p class="eyebrow">ЗАГРУЗКА ФАЙЛА</p><h3>Прикрепить файл</h3>' +
        '<label>Название<input name="title" maxlength="180" required placeholder="Например, Методические указания"></label>' +
        '<label>Предмет<select name="subject"><option value="">Без предмета</option>' + [...new Set(state.lessons.map(item => item.subject).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'ru')).map(subject => '<option value="' + esc(subject) + '">' + esc(subject) + '</option>').join('') + '</select></label>' +
        '<label>Файл<input name="file" type="file" required accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.rtf,.jpg,.jpeg,.png,.webp,.zip"></label>' +
        '<small class="muted">PDF, Word, PowerPoint, Excel, изображения и ZIP. До 20 МБ.</small>' +
        '<label>Описание <span class="muted">(необязательно)</span><textarea name="description" rows="2" maxlength="1000" placeholder="Краткое описание материала"></textarea></label>' +
        '<button class="btn primary" type="submit">Загрузить файл</button>' +
      '</form>' +
      '<form id="material-link-form" class="panel material-form">' +
        '<p class="eyebrow">ВНЕШНИЙ РЕСУРС</p><h3>Добавить ссылку</h3>' +
        '<label>Название<input name="title" maxlength="180" required placeholder="Например, Учебник по биологии"></label>' +
        '<label>Предмет<select name="subject"><option value="">Без предмета</option>' + [...new Set(state.lessons.map(item => item.subject).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'ru')).map(subject => '<option value="' + esc(subject) + '">' + esc(subject) + '</option>').join('') + '</select></label>' +
        '<label>Ссылка<input name="url" type="url" maxlength="2048" required placeholder="https://..."></label>' +
        '<label>Описание <span class="muted">(необязательно)</span><textarea name="description" rows="2" maxlength="1000" placeholder="Что находится по ссылке"></textarea></label>' +
        '<button class="btn primary" type="submit">Добавить ссылку</button>' +
      '</form></div>'
    : '<p class="material-student-note">Материалы добавляет староста. Ты можешь открывать и скачивать всё, что опубликовано для группы.</p>';
  const subjects = [...new Set(state.materials.map(item => item.subject).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'ru'));
  const search = state.librarySearch.trim().toLocaleLowerCase('ru');
  const filteredMaterials = state.materials.filter(item => (!state.librarySubjectFilter || item.subject === state.librarySubjectFilter) && (!search || [item.title, item.description, item.subject, item.fileName].join(' ').toLocaleLowerCase('ru').includes(search)));
  const materialFilters = '<div class="content-search gooey-search"><label class="gooey-search-field"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7.2"></circle><path d="m16.2 16.2 4.3 4.3"></path></svg><input type="search" data-library-search value="' + esc(state.librarySearch) + '" placeholder="Поиск по материалам…" aria-label="Поиск по материалам"></label><label class="gooey-select-wrap"><span class="sr-only">Фильтр по предмету</span><select data-library-subject><option value="">Все предметы</option>' + subjects.map(subject => '<option value="' + esc(subject) + '" ' + (state.librarySubjectFilter === subject ? 'selected' : '') + '>' + esc(subject) + '</option>').join('') + '</select></label></div>';
  const items = filteredMaterials.length
    ? '<div class="material-list">' + filteredMaterials.map(renderMaterialItem).join('') + '</div>'
    : empty(state.materials.length ? 'Ничего не найдено' : 'Материалов пока нет', state.materials.length ? 'Измени поисковый запрос или предмет.' : (canManage ? 'Загрузи первый файл или добавь полезную ссылку для группы.' : 'Староста ещё не добавил материалы.'));
  return heading('БИБЛИОТЕКА', 'Материалы', 'Методички, ссылки, презентации и учебные файлы для всей группы.') +
    '<section class="panel material-library-panel"><div class="material-section-heading"><div><p class="eyebrow">ОБЩАЯ БИБЛИОТЕКА</p><h2>Материалы группы</h2></div><span class="material-count">' + state.materials.length + '</span></div>' +
    uploadPanel + materialFilters + items + '</section>';
}

function validateMaterialFile(file) {
  const allowed = /\.(pdf|doc|docx|ppt|pptx|xls|xlsx|txt|rtf|jpe?g|png|webp|zip)$/i;
  if (!allowed.test(file.name)) throw new Error('Этот тип файла пока не поддерживается.');
  if (file.size > 20 * 1024 * 1024) throw new Error('Размер файла не должен превышать 20 МБ.');
  if (!file.size) throw new Error('Файл пустой.');
}

async function removeStoredMaterialFile(groupId, materialId, storagePath = '') {
  const path = storagePath || `${groupId}/${materialId}`;
  const { error } = await supabase.storage.from('group-materials').remove([path]);
  if (error) throw error;
}

async function uploadGroupMaterial(form) {
  if (state.role !== 'leader') return notify('Добавлять материалы может только староста.', 'error');
  const data = new FormData(form);
  const file = data.get('file');
  const title = String(data.get('title') || '').trim();
  const description = String(data.get('description') || '').trim();
  const subject = String(data.get('subject') || '').trim();
  if (!(file instanceof File) || !file.name) return notify('Выбери файл для загрузки.', 'error');
  if (!title || title.length > 180) return notify('Укажи название до 180 символов.', 'error');
  if (description.length > 1000) return notify('Описание слишком длинное.', 'error');
  try { validateMaterialFile(file); } catch (error) { return notify(error.message, 'error'); }
  setBusy(true);
  const materialId = crypto.randomUUID();
  const storagePath = `${state.group.id}/${materialId}/${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  try {
    const { error: uploadError } = await supabase.storage.from('group-materials')
      .upload(storagePath, file, { contentType: file.type || 'application/octet-stream', upsert: false });
    if (uploadError) throw uploadError;
    await setDoc(doc(collection(db, 'groups', state.group.id, 'materials'), materialId), {
      title, description, subject, kind: 'file', fileName: file.name, contentType: file.type || 'application/octet-stream',
      size: file.size, fileStorage: 'supabase-storage', storagePath, createdBy: state.user.uid,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    state.materials = [{
      id: materialId, title, description, subject, kind: 'file', fileName: file.name,
      contentType: file.type || 'application/octet-stream', size: file.size,
      fileStorage: 'supabase-storage', storagePath, createdBy: state.user.uid,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    }, ...state.materials];
    refreshActiveTab();
    notify('Файл добавлен в материалы группы.', 'success');
  } catch (error) {
    try { await removeStoredMaterialFile(state.group.id, materialId, storagePath); } catch {}
    console.error('STUDIUM material upload failed:', error);
    notify(error.message || 'Не удалось загрузить файл в Supabase Storage.', 'error');
  } finally { setBusy(false); }
}

async function addGroupMaterialLink(form) {
  if (state.role !== 'leader') return notify('Добавлять материалы может только староста.', 'error');
  const data = new FormData(form);
  const title = String(data.get('title') || '').trim();
  const description = String(data.get('description') || '').trim();
  const rawUrl = String(data.get('url') || '').trim();
  const subject = String(data.get('subject') || '').trim();
  let url;
  try {
    url = new URL(rawUrl);
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Недопустимый протокол');
  } catch {
    return notify('Укажи корректную ссылку, начинающуюся с https:// или http://.', 'error');
  }
  if (!title || title.length > 180) return notify('Укажи название до 180 символов.', 'error');
  if (description.length > 1000 || url.href.length > 2048) return notify('Проверь длину описания и ссылки.', 'error');

  setBusy(true);
  try {
    const materialRef = await addDoc(collection(db, 'groups', state.group.id, 'materials'), {
      title, description, subject, kind: 'link', externalUrl: url.href,
      createdBy: state.user.uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    state.materials = [{
      id: materialRef.id, title, description, subject, kind: 'link', externalUrl: url.href,
      createdBy: state.user.uid, createdAt: new Date().toISOString()
    }, ...state.materials];
    refreshActiveTab();
    notify('Ссылка добавлена в материалы группы.', 'success');
  } catch (error) {
    console.error('STUDIUM material link save failed:', error);
    notify(error.message || 'Не удалось сохранить ссылку. Проверь права доступа Supabase.', 'error');
  } finally {
    setBusy(false);
  }
}

async function openGroupMaterial(materialId) {
  const item = state.materials.find(material => material.id === materialId);
  if (!item?.storagePath || item.fileStorage !== 'supabase-storage') return notify('Файл не найден.', 'error');
  const fileName = item.fileName || item.title || 'Материал';
  const ext = (fileName.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
  const previewable = ['pdf','ppt','pptx','doc','docx','xls','xlsx','jpg','jpeg','png','webp','txt'].includes(ext);
  setBusy(true);
  try {
    const { data, error } = await supabase.storage.from('group-materials')
      .createSignedUrl(item.storagePath, 3600, { download: false });
    if (error) throw error;
    if (!previewable) {
      const link = document.createElement('a');
      link.href = data.signedUrl;
      link.download = fileName;
      link.target = '_blank';
      document.body.appendChild(link);
      link.click();
      link.remove();
      return;
    }
    const url = data.signedUrl;
    let viewer = '';
    if (ext === 'pdf') viewer = '<iframe class="material-preview-frame" src="' + esc(url) + '" title="' + esc(fileName) + '"></iframe>';
    else if (['jpg','jpeg','png','webp'].includes(ext)) viewer = '<div class="material-preview-image-wrap"><img class="material-preview-image" src="' + esc(url) + '" alt="' + esc(fileName) + '"></div>';
    else if (ext === 'txt') {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Не удалось загрузить текстовый файл.');
      viewer = '<pre class="material-preview-text">' + esc(await response.text()) + '</pre>';
    } else {
      const officeUrl = 'https://view.officeapps.live.com/op/embed.aspx?src=' + encodeURIComponent(url);
      viewer = '<iframe class="material-preview-frame" src="' + esc(officeUrl) + '" title="' + esc(fileName) + '" allowfullscreen></iframe>';
    }
    root.insertAdjacentHTML('beforeend',
      '<div class="material-preview-overlay" data-material-preview-overlay>' +
      '<section class="material-preview-dialog" role="dialog" aria-modal="true" aria-label="' + esc(item.title || fileName) + '">' +
      '<header><div><strong>' + esc(item.title || fileName) + '</strong><small>' + esc(fileName) + ' · ' + formatFileSize(item.size) + '</small></div>' +
      '<a class="btn ghost" href="' + esc(url) + '" download="' + esc(fileName) + '">Скачать</a>' +
      '<button type="button" class="material-preview-close" data-action="close-material-preview" aria-label="Закрыть">×</button></header>' +
      '<div class="material-preview-content">' + viewer + '</div></section></div>');
  } catch (error) {
    notify(error.message || 'Не удалось открыть файл.', 'error');
  } finally { setBusy(false); }
}

async function deleteGroupMaterial(materialId) {
  if (state.role !== 'leader') return notify('Удалять материалы может только староста.', 'error');
  const item = state.materials.find(material => material.id === materialId);
  if (!item) return;
  setBusy(true);
  try {
    if (item.fileStorage === 'supabase-storage' && item.storagePath) {
      await removeStoredMaterialFile(state.group.id, item.id, item.storagePath);
    }
    await deleteDoc(doc(db, 'groups', state.group.id, 'materials', materialId));
    state.materials = state.materials.filter(material => material.id !== materialId);
    refreshActiveTab();
    notify('Материал удалён.', 'success');
  } catch (error) {
    console.error('STUDIUM material delete failed:', error);
    notify(error.message || 'Не удалось удалить материал. Проверь правила доступа.', 'error');
  } finally {
    setBusy(false);
  }
}

function renderMakeups() {
  const rows = [...(state.makeups || [])].sort((a,b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.time || '').localeCompare(String(b.time || '')));
  const dateLabel = value => value ? new Date(value + 'T00:00:00').toLocaleDateString('ru-RU', { day:'numeric', month:'long', year:'numeric' }) : 'Дата не указана';
  const cards = rows.length ? '<div class="makeup-list">' + rows.map(item => '<article class="panel makeup-card"><div class="makeup-date-art" aria-hidden="true"><span>' + esc(item.date ? item.date.slice(8,10) : '—') + '</span><small>' + esc(item.date ? new Date(item.date + 'T00:00:00').toLocaleDateString('ru-RU',{month:'short'}) : '') + '</small></div><div class="makeup-info"><p class="eyebrow">' + esc(dateLabel(item.date)) + (item.time ? ' · ' + esc(item.time) : '') + '</p><h3>' + esc(item.subject || 'Отработка') + '</h3><p class="muted">' + esc([item.location, item.note].filter(Boolean).join(' · ') || 'Время и место уточняются') + '</p></div>' + (state.role === 'leader' ? '<button class="btn ghost makeup-delete" data-action="delete-makeup" data-id="' + esc(item.id) + '" aria-label="Удалить отработку">×</button>' : '') + '</article>').join('') + '</div>' : empty('Пока нет назначенных отработок', state.role === 'leader' ? 'Добавь дату и время — график появится здесь у всей группы.' : 'Староста добавит сюда дату, время и место отработки.');
  const form = state.role === 'leader' ? '<form id="makeup-form" class="panel makeup-form"><p class="eyebrow">НОВАЯ ОТРАБОТКА</p><h2>Добавить в график</h2><div class="form-grid"><label>Предмет<input name="subject" required maxlength="100" placeholder="Например, Анатомия"></label><label>Дата<input name="date" type="date" required min="' + today() + '"></label><label>Время<input name="time" type="time"></label><label>Аудитория / место<input name="location" maxlength="80" placeholder="Ауд. 204"></label></div><label>Комментарий<input name="note" maxlength="180" placeholder="Что взять с собой (необязательно)"></label><button class="btn primary" type="submit">Добавить отработку</button></form>' : '';
  return '<section class="makeups-page"><div class="makeups-hero panel"><div class="makeups-illustration" aria-hidden="true"><svg viewBox="0 0 180 140" fill="none"><rect x="27" y="22" width="112" height="96" rx="16" stroke="currentColor" stroke-width="5"/><path d="M27 51h112M56 12v22M110 12v22" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><path d="m58 82 17 16 35-35" stroke="currentColor" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="145" cy="99" r="20" fill="currentColor"/><path d="m136 99 6 6 12-13" stroke="white" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg></div><div><p class="eyebrow">УЧЕБНАЯ ГРУППА</p><h1>График отработок</h1><p class="muted">Даты, время и место дополнительных занятий для всей группы.</p></div></div>' + form + '<div class="makeups-heading"><div><p class="eyebrow">РАСПИСАНИЕ</p><h2>Ближайшие отработки</h2></div><span class="material-count">' + rows.length + ' ' + (rows.length === 1 ? 'запись' : 'записей') + '</span></div>' + cards + '</section>';
}

async function submitMakeup(form) {
  if (state.role !== 'leader') return;
  const values = Object.fromEntries(new FormData(form));
  if (!values.subject || !values.date) return notify('Укажи предмет и дату отработки.', 'error');
  setBusy(true);
  try {
    const makeup = {
      subject: String(values.subject).trim(), date: values.date, time: values.time || '',
      location: String(values.location || '').trim(), note: String(values.note || '').trim(),
      createdAt: new Date().toISOString(), createdBy: state.user.uid
    };
    const makeupRef = await addDoc(collection(db, 'groups', state.group.id, 'makeups'), makeup);
    state.makeups = [{ id: makeupRef.id, ...makeup }, ...state.makeups];
    refreshActiveTab();
    notify('Отработка добавлена в график.', 'success');
  } catch (error) { notify(error.message || 'Не удалось добавить отработку.', 'error'); }
  finally { setBusy(false); }
}

async function deleteMakeup(id) {
  if (state.role !== 'leader' || !id) return;
  setBusy(true);
  try {
    await deleteDoc(doc(db, 'groups', state.group.id, 'makeups', id));
    state.makeups = state.makeups.filter(item => item.id !== id);
    refreshActiveTab();
    notify('Запись удалена.', 'success');
  } catch (error) { notify(error.message || 'Не удалось удалить запись.', 'error'); }
  finally { setBusy(false); }
}

function notificationTypeInfo(item) {
  const map = {
    homework_approved: ['moderation', 'ДЗ принято', 'positive'],
    homework_rejected: ['moderation', 'ДЗ отклонено', 'negative'],
    announcement: ['megaphone', 'Объявление', 'announcement']
  };
  return map[item.type] || ['mail', 'Уведомление', 'neutral'];
}

function renderInbox() {
  const allowedTypes = new Set(['homework_approved', 'homework_rejected', 'announcement']);
  const visibleNotifications = state.notifications.filter(item => allowedTypes.has(item.type));
  const unread = visibleNotifications.filter(item => !item.read_at).length;
  const reactionEmojis = ['👍','❤️','😂','😮','🔥','🎉','😢'];
  const filtered = visibleNotifications.filter(item => {
    if (state.inboxFilter === 'unread') return !item.read_at;
    if (state.inboxFilter === 'announcements') return item.type === 'announcement';
    return true;
  });
  const filters = '<div class="inbox-filters">' +
    '<button type="button" class="' + (state.inboxFilter === 'all' ? 'active' : '') + '" data-inbox-filter="all">Все</button>' +
    '<button type="button" class="' + (state.inboxFilter === 'unread' ? 'active' : '') + '" data-inbox-filter="unread">Непрочитанные' + (unread ? ' · ' + unread : '') + '</button>' +
    '<button type="button" class="' + (state.inboxFilter === 'announcements' ? 'active' : '') + '" data-inbox-filter="announcements">Объявления</button></div>';
  const items = filtered.map(item => {
    const [icon, label, tone] = notificationTypeInfo(item);
    const date = item.created_at ? new Date(item.created_at).toLocaleString('ru-RU', { day:'numeric', month:'long', hour:'2-digit', minute:'2-digit' }) : '';
    return '<article class="inbox-item' + (!item.read_at ? ' is-unread' : '') + '">' +
      '<span class="inbox-item-icon ' + tone + '">' + sidebarIcon(icon) + '</span>' +
      '<div class="inbox-item-content"><div class="inbox-item-meta"><span>' + esc(label) + '</span><time>' + esc(date) + '</time></div>' +
      '<h3>' + esc(item.title) + '</h3><p>' + esc(item.body) + '</p>' +
      (item.type === 'announcement' ? (() => {
        const eventReactions = state.notificationReactions.filter(reaction => reaction.event_id === item.event_id);
        const grouped = reactionEmojis.map(emoji => ({
          emoji,
          users: eventReactions.filter(reaction => reaction.emoji === emoji)
        })).filter(group => group.users.length);
        const chips = grouped.map(group => '<button type="button" class="reaction-chip' +
          (group.users.some(reaction => reaction.user_id === state.user.uid) ? ' active' : '') +
          '" data-reaction-event="' + esc(item.id) + '" data-reaction-emoji="' + group.emoji + '" title="' +
          group.users.length + ' реакций">' + group.emoji + ' <span>' + group.users.length + '</span></button>').join('');
        const reactionNames = state.role === 'leader' ? grouped.map(group => {
          const names = group.users.map(reaction => {
            const member = state.groupMembers.find(person => person.id === reaction.user_id);
            return member?.reactionDisplayName || 'Участник';
          });
          return '<div class="reaction-who-row"><span class="reaction-who-emoji">' + group.emoji + '</span><span>' +
            esc(names.join(', ')) + '</span></div>';
        }).join('') : '';
        const pickerOpen = state.reactionPickerEventId === item.id;
        const picker = pickerOpen ? '<div class="reaction-picker">' + reactionEmojis.map(emoji =>
          '<button type="button" data-reaction-event="' + esc(item.id) + '" data-reaction-emoji="' + emoji + '" aria-label="Поставить реакцию ' + emoji + '">' + emoji + '</button>'
        ).join('') + '</div>' : '';
        const receiptRows = state.announcementReadReceipts.filter(receipt => receipt.event_id === item.event_id);
        const readRows = receiptRows.filter(receipt => receipt.read_at);
        const readersOpen = state.expandedReadEventId === item.event_id;
        const readers = readersOpen ? '<div class="reaction-who-list announcement-readers"><span class="reaction-who-title">Прочитали</span>' +
          (readRows.length ? readRows.map(receipt => '<div class="reaction-who-row"><span>✓</span><span>' + esc(receipt.display_name || 'Участник') + '</span></div>').join('') : '<div class="muted">Пока никто не прочитал</div>') +
          '<span class="reaction-who-title">Не прочитали</span>' +
          (receiptRows.filter(receipt => !receipt.read_at).map(receipt => '<div class="reaction-who-row"><span>○</span><span>' + esc(receipt.display_name || 'Участник') + '</span></div>').join('') || '<div class="muted">Все прочитали</div>') + '</div>' : '';
        return '<div class="inbox-reactions">' + chips +
          '<button type="button" class="reaction-add' + (pickerOpen ? ' active' : '') + '" data-reaction-picker="' + esc(item.id) + '" aria-label="Добавить реакцию">＋</button>' +
          picker + '</div>' +
          (reactionNames ? '<div class="reaction-who-list"><span class="reaction-who-title">Кто поставил реакции</span>' + reactionNames + '</div>' : '') +
          (state.role === 'leader' ? '<div class="announcement-read-status"><button type="button" class="announcement-read-toggle" data-readers-toggle="' + esc(item.event_id) + '">Прочитали ' + readRows.length + ' из ' + receiptRows.length + ' · ' + (readersOpen ? 'Скрыть' : 'Кто именно?') + '</button>' + readers + '</div>' : '');
      })() : '') +
      '</div>' +
      (!item.read_at ? '<button type="button" class="inbox-read-button" data-notification-read="' + esc(item.id) + '">Прочитано</button>' : '<span class="inbox-read-label">Прочитано</span>') +
      (state.role === 'leader' ? '<button type="button" class="inbox-delete-button" data-notification-delete="' + esc(item.id) + '" aria-label="Удалить уведомление" title="Удалить уведомление у всех">Удалить у всех</button>' : '') +
      '</article>';
  }).join('');
  const compose = state.role === 'leader'
    ? '<form id="announcement-form" class="panel inbox-compose"><p class="eyebrow">СООБЩЕНИЕ ГРУППЕ</p><h2>Новое объявление</h2><label>Заголовок<input name="title" maxlength="120" required placeholder="Например, Важная информация"></label><label>Текст объявления<textarea name="body" rows="3" maxlength="3000" required placeholder="Напиши сообщение для всех одногруппников…"></textarea></label><button class="btn primary" type="submit">Отправить всем</button></form>'
    : '';
  const toolbar = unread ? '<button type="button" class="btn ghost inbox-mark-all" data-action="mark-all-notifications-read">Отметить всё прочитанным</button>' : '';
  return heading('ЛИЧНЫЕ УВЕДОМЛЕНИЯ', 'Почта', unread ? unread + ' непрочитанных уведомлений' : 'Здесь будут важные события твоей группы.') +
    compose + '<section class="inbox-panel">' + filters + toolbar +
    (items ? '<div class="inbox-list">' + items + '</div>' : empty('Пока нет уведомлений', 'Здесь будут решения по предложениям ДЗ и объявления старосты.')) +
    '</section>';
}

async function toggleAnnouncementReaction(notificationId, emoji) {
  const item = state.notifications.find(row => row.id === notificationId);
  if (!item || item.type !== 'announcement') return;
  const { error } = await supabase.rpc('toggle_notification_reaction', {
    p_notification_id: notificationId,
    p_emoji: emoji
  });
  if (error) return notify(error.message || 'Не удалось сохранить реакцию.', 'error');
  const { data, error: loadError } = await supabase.from('notification_reactions')
    .select('event_id,user_id,emoji').eq('group_id', state.group.id);
  if (loadError) return notify(loadError.message || 'Не удалось обновить реакции.', 'error');
  state.notificationReactions = data || [];
  state.reactionPickerEventId = null;
  renderWorkspace();
}

async function markNotificationRead(id) {
  const item = state.notifications.find(row => row.id === id);
  if (!item || item.read_at) return;
  const readAt = new Date().toISOString();
  const { error } = await supabase.from('notifications').update({ read_at: readAt })
    .eq('id', id).eq('user_id', state.user.uid);
  if (error) return notify(error.message || 'Не удалось отметить уведомление.', 'error');
  item.read_at = readAt;
  if (state.popupNotification?.id === id) state.popupNotification = null;
  if (state.role === 'leader' && item.type === 'announcement') {
    const receipt = state.announcementReadReceipts.find(row => row.event_id === item.event_id && row.user_id === state.user.uid);
    if (receipt) receipt.read_at = readAt;
  }
  renderWorkspace();
}

async function deleteNotification(id) {
  if (state.role !== 'leader') return notify('Удалять уведомления может только староста.', 'error');
  const item = state.notifications.find(row => row.id === id);
  if (!item) return;
  const { data: deletedCount, error } = await supabase.rpc('delete_group_notification', {
    p_notification_id: id
  });
  if (error) return notify(error.message || 'Не удалось удалить уведомление для группы.', 'error');
  state.notifications = state.notifications.filter(row => row.id !== id);
  notify('Уведомление удалено у всех получателей (' + Number(deletedCount || 0) + ').', 'success');
  renderWorkspace();
}

async function markAllNotificationsRead() {
  const unreadIds = state.notifications.filter(item => !item.read_at).map(item => item.id);
  if (!unreadIds.length) return;
  const readAt = new Date().toISOString();
  const { error } = await supabase.from('notifications').update({ read_at: readAt })
    .eq('group_id', state.group.id).eq('user_id', state.user.uid).is('read_at', null);
  if (error) return notify(error.message || 'Не удалось обновить уведомления.', 'error');
  state.notifications.forEach(item => { if (!item.read_at) item.read_at = readAt; });
  state.popupNotification = null;
  if (state.role === 'leader') {
    state.announcementReadReceipts.forEach(receipt => {
      if (receipt.user_id === state.user.uid && !receipt.read_at) receipt.read_at = readAt;
    });
  }
  renderWorkspace();
}

async function submitAnnouncement(form) {
  if (state.role !== 'leader' || form.dataset.submitting === 'true') return;
  const values = Object.fromEntries(new FormData(form));
  // Keep the same request ID if the browser retries after a timeout.
  // The database uses it to guarantee that one submit creates one broadcast.
  const requestId = form.dataset.requestId || crypto.randomUUID();
  form.dataset.requestId = requestId;
  form.dataset.submitting = 'true';
  const submitButton = form.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;
  setBusy(true);
  try {
    const { error } = await supabase.rpc('create_group_announcement', {
      p_group_id: state.group.id,
      p_title: String(values.title || '').trim(),
      p_body: String(values.body || '').trim(),
      p_request_id: requestId
    });
    if (error) throw error;
    const { data, error: loadError } = await supabase.from('notifications')
      .select('id,type,title,body,metadata,created_at,read_at,actor_id,event_id')
      .eq('group_id', state.group.id)
      .eq('user_id', state.user.uid)
      .order('created_at', { ascending: false }).limit(100);
    if (loadError) throw loadError;
    state.notifications = data || [];
    notify('Объявление отправлено всей группе.', 'success');
    renderWorkspace();
  } catch (error) {
    notify(error.message || 'Не удалось отправить объявление.', 'error');
  } finally {
    form.dataset.submitting = 'false';
    if (submitButton) submitButton.disabled = false;
    setBusy(false);
  }
}


function dutyLessonLabel(lesson) {
  return lesson.subject || 'Пара';
}
function uniqueDutyLessons(lessons) {
  const seen = new Set();
  return lessons.filter(lesson => {
    const key = String(lesson.subject || '').trim().toLocaleLowerCase('ru-RU').replace(/\\s+/g, ' ');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function dutyQueues(config = state.dutyConfig) {
  if (!config) return [];
  const keys = config.mode === 'weekly' ? ['weekly'] : (config.selectedLessonIds || []);
  return keys.map(key => {
    const lesson = state.lessons.find(item => item.id === key);
    return { key, label: key === 'weekly' ? 'Общая очередь' : (lesson ? dutyLessonLabel(lesson) : 'Пара из расписания'), data: config.queues?.[key] || { round: 1, completedIds: [] } };
  });
}
function dutyEligibleMembers() {
  const excludedName = 'жабов жаб жабович';
  return state.groupMembers
    .filter(member => {
      const names = [
        member.reactionDisplayName,
        member.displayName,
        member.fullName,
        member.username
      ].filter(Boolean).map(value => String(value).trim().toLocaleLowerCase('ru-RU').replace(/\\s+/g, ' '));
      return !names.includes(excludedName);
    })
    .sort((a, b) => String(a.reactionDisplayName || a.displayName || a.fullName || a.username || '')
      .localeCompare(String(b.reactionDisplayName || b.displayName || b.fullName || b.username || ''), 'ru', { sensitivity: 'base' }));
}
function renderDuties() {
  const isLeader = state.role === 'leader';
  const config = state.dutyConfig;
  if (!config) {
    if (!isLeader) return heading('ГРУППА', 'Дежурства', 'Староста ещё не настроил очередь дежурств.') + empty('Ожидаем настройки', 'Когда староста выберет формат, здесь появятся таблицы дежурств.');
    const lessons = uniqueDutyLessons(state.lessons.filter(item => item.lessonType !== 'lecture'));
    return heading('ГРУППА', 'Дежурства', 'Выбери, как будет организована очередь в вашей группе.') +
      '<section class="panel duties-setup"><p class="eyebrow">ШАГ 1 · ФОРМАТ</p><div class="duties-mode-grid">' +
      '<button class="duties-mode-card" data-duty-mode="weekly"><strong>По неделям</strong><span>Одна общая очередь для всей группы. Новый круг начинается после отметки всех студентов.</span></button>' +
      '<button class="duties-mode-card" data-duty-mode="lessons"><strong>По отдельным парам</strong><span>Самостоятельная очередь для каждой выбранной пары из расписания.</span></button></div>' +
      '<div class="duties-lesson-picker" hidden><p class="eyebrow">ШАГ 2 · ВЫБЕРИ ПАРЫ</p>' +
      (lessons.length ? lessons.map(item => '<label class="duties-lesson-option"><input type="checkbox" value="' + esc(item.id) + '" data-duty-lesson><span><strong>' + esc(item.subject || 'Пара') + '</strong></span></label>').join('') : '<p class="muted">В расписании пока нет практических занятий или семинаров. Добавь их в разделе «Расписание и ДЗ».</p>') +
      '<button class="btn primary" data-action="save-duty-setup" disabled>Сохранить настройки</button></div></section>';
  }
  const queues = dutyQueues();
  if (!queues.length) return heading('ГРУППА', 'Дежурства', 'Настройки очереди не содержат выбранных пар.') + empty('Нет выбранных пар', 'Староста может изменить настройки дежурств.');
  if (!queues.some(item => item.key === state.selectedDutyKey)) state.selectedDutyKey = queues[0].key;
  const active = queues.find(item => item.key === state.selectedDutyKey) || queues[0];
  const members = dutyEligibleMembers();
  const completed = new Set(active.data.completedIds || []);
  const tabs = queues.map(item => '<button class="duties-tab ' + (item.key === active.key ? 'active' : '') + '" data-duty-select="' + esc(item.key) + '">' + esc(item.label) + '</button>').join('');
  const rows = members.map((member, index) => {
    const name = member.reactionDisplayName || member.displayName || member.fullName || 'Участник';
    const checked = completed.has(member.id);
    return '<div class="duties-student-row"><span class="duties-student-index">' + (index + 1) + '</span><strong>' + esc(name) + '</strong>' +
      (isLeader ? '<button type="button" class="duties-check ' + (checked ? 'checked' : '') + '" data-duty-toggle="' + esc(member.id) + '" aria-pressed="' + checked + '" aria-label="' + (checked ? 'Снять отметку' : 'Отметить дежурство') + '" title="' + (checked ? 'Снять отметку' : 'Отметить дежурство') + '"><span class="duties-check-mark" aria-hidden="true"></span></button>' : '<span class="duties-read-check ' + (checked ? 'checked' : '') + '" aria-label="' + (checked ? 'Выполнено' : 'Не выполнено') + '"><span class="duties-check-mark" aria-hidden="true"></span></span>') + '</div>';
  }).join('');
  const doneCount = members.filter(item => completed.has(item.id)).length;
  return heading('ГРУППА', 'Дежурства', 'Отмечать выполненное дежурство может только староста.') +
    '<section class="duties-panel panel"><div class="duties-tabs">' + tabs + '</div><div class="duties-round-head"><div><p class="eyebrow">ТЕКУЩИЙ КРУГ</p><h2>' + active.data.round + ' круг</h2></div><strong>' + doneCount + ' из ' + members.length + '</strong></div>' +
    '<div class="duties-progress"><span style="width:' + (members.length ? Math.round(doneCount / members.length * 100) : 0) + '%"></span></div>' +
    '<div class="duties-table-head"><span>№</span><span>Студент</span><span>Отметка</span></div><div class="duties-student-list">' + (rows || '<p class="muted">В группе пока нет студентов.</p>') + '</div>' +
    (doneCount === members.length && members.length ? '<p class="notice">Все студенты отмечены. Следующий круг начнётся автоматически при следующем обновлении.</p>' : '') +
    (isLeader ? '<button class="btn ghost duties-edit" data-action="reset-duty-setup">Изменить формат и пары</button>' : '') + '</section>';
}
async function saveDutySetup(mode, lessonIds = []) {
  if (state.role !== 'leader') return;
  const keys = mode === 'weekly' ? ['weekly'] : lessonIds;
  if (!keys.length) return notify('Выбери хотя бы одну пару.', 'error');
  const queues = Object.fromEntries(keys.map(key => [key, { round: 1, completedIds: [] }]));
  const config = { mode, selectedLessonIds: mode === 'lessons' ? keys : [], queues, updatedAt: new Date().toISOString() };
  await setDoc(groupDocument('duties', 'config'), config);
  state.dutyConfig = config;
  state.selectedDutyKey = keys[0];
  renderWorkspace();
  notify('Настройки дежурств сохранены.', 'success');
}
async function toggleDutyMark(userId) {
  if (state.role !== 'leader' || !state.dutyConfig) return;
  const config = structuredClone(state.dutyConfig);
  const queue = config.queues?.[state.selectedDutyKey];
  if (!queue) return;
  const members = dutyEligibleMembers();
  const ids = new Set(queue.completedIds || []);
  if (ids.has(userId)) ids.delete(userId); else ids.add(userId);
  queue.completedIds = [...ids];
  // История дежурств не сохраняется: после полного круга только обновляем номер.
  delete queue.history;
  if (members.length && members.every(item => ids.has(item.id))) {
    queue.round = Number(queue.round || 1) + 1;
    queue.completedIds = [];
  }
  config.updatedAt = new Date().toISOString();
  await setDoc(groupDocument('duties', 'config'), config);
  state.dutyConfig = config;
  renderWorkspace();
}

function renderCurrentTab() {
  if (state.tab === 'admin' && state.isAdmin) return renderAdminPanel();
  if (state.tab === 'appearance') return renderAppearance();
  if (state.tab === 'install') return renderInstallApp();
  if (state.tab === 'inbox') return renderInbox();
  if (state.tab === 'profile') return renderProfile();
  if (state.tab === 'deadlines') return renderDeadlines();
  if (state.tab === 'tasks' || state.tab === 'schedule') return renderSchedule();
  if (state.tab === 'moderation' && state.role === 'leader') return renderModeration();
  if (state.tab === 'attendance') return renderAttendance();
  if (state.tab === 'duties') return renderDuties();
  if (state.tab === 'library') return renderLibrary();
  if (state.tab === 'makeups') return renderMakeups();
  if (state.tab === 'manage') return renderManage();
  return renderOverview();
}

const themeOptions = [
  { id: 'mono', name: 'Чёрно-белая классика', note: 'Чистый минимализм', colors: ['#FFFFFF','#EAEAEA','#171717','#B8B8B8'] },
  { id: 'bluegray', name: 'Холодный графит', note: 'Сдержанный технологичный стиль', colors: ['#F7F8F9','#DCE3E8','#252A2E','#AAB5BE'] },
  { id: 'beige', name: 'Тёплый бежевый', note: 'Мягкий и элегантный', colors: ['#FAF9F6','#EAE4DA','#252321','#B9AD9D'] },
  { id: 'olive', name: 'Оливковый камень', note: 'Спокойный академичный стиль', colors: ['#F8F9F6','#DFE2D9','#252923','#A9B09F'] },
  { id: 'slate', name: 'Сланец', note: 'Холодные стальные оттенки', colors: ['#F5F6F7','#DCE0E4','#29323A','#929DA7'] },
  { id: 'sand', name: 'Песчаник', note: 'Светлый природный оттенок', colors: ['#FBF8F2','#E9DDC9','#302A22','#B9A88E'] },
  { id: 'forest', name: 'Тёмный лес', note: 'Глубокий зелёно-серый акцент', colors: ['#F5F7F5','#DCE5DE','#25342B','#91A497'] },
  { id: 'lavender', name: 'Дымчатая лаванда', note: 'Мягкий холодный оттенок', colors: ['#F8F7FA','#E5E0EA','#302B36','#A69BAD'] },
];

function applyTheme(themeId = state.theme, mode = state.themeMode) {
  const theme = themeOptions.find(item => item.id === themeId) || themeOptions[0];
  state.theme = theme.id;
  state.themeMode = mode === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme.id;
  document.documentElement.dataset.themeMode = state.themeMode;
  localStorage.setItem('studium-theme', theme.id);
  localStorage.setItem('studium-theme-mode', state.themeMode);
}

async function saveAppearance(changes = {}) {
  applyTheme(changes.theme || state.theme, changes.mode || state.themeMode);
  renderWorkspace();
  if (!state.user?.id) return;
  const { error } = await supabase.from('profiles').update({
    appearance_theme: state.theme,
    appearance_mode: state.themeMode,
    updated_at: new Date().toISOString()
  }).eq('id', state.user.id);
  if (error) {
    notify('Не удалось сохранить оформление в аккаунте: ' + error.message, 'error');
    return;
  }
  state.profile = { ...state.profile, appearanceTheme: state.theme, appearanceMode: state.themeMode };
  notify('Оформление сохранено в аккаунте.', 'success');
}

function renderAppearance() {
  return heading('ПЕРСОНАЛИЗАЦИЯ', 'Оформление', 'Настрой отдельно светлый или тёмный режим и цветовую палитру. Выбор сохранится в аккаунте.') +
    '<section class="appearance-mode panel"><div><p class="eyebrow">РЕЖИМ ОТОБРАЖЕНИЯ</p><strong>Тема интерфейса</strong><small>Не зависит от выбранной цветовой палитры</small></div><div class="appearance-mode-switch" role="group" aria-label="Режим интерфейса">' +
      '<button type="button" data-theme-mode="light" class="' + (state.themeMode === 'light' ? 'active' : '') + '" aria-pressed="' + (state.themeMode === 'light') + '">☀ Светлая</button>' +
      '<button type="button" data-theme-mode="dark" class="' + (state.themeMode === 'dark' ? 'active' : '') + '" aria-pressed="' + (state.themeMode === 'dark') + '">☾ Тёмная</button>' +
    '</div></section>' +
    '<p class="eyebrow theme-palette-label">ЦВЕТОВАЯ ПАЛИТРА</p>' +
    '<section class="theme-settings-grid">' +
    themeOptions.map(theme => '<button type="button" class="theme-option' + (state.theme === theme.id ? ' active' : '') + '" data-theme-choice="' + theme.id + '" aria-pressed="' + (state.theme === theme.id) + '">' +
      '<span class="theme-swatches">' + theme.colors.map(color => '<i style="background:' + color + '"></i>').join('') + '</span>' +
      '<span class="theme-option-copy"><strong>' + theme.name + '</strong><small>' + theme.note + '</small></span>' +
      '<span class="theme-check">' + (state.theme === theme.id ? '✓' : '') + '</span>' +
    '</button>').join('') +
    '</section><p class="muted theme-footnote" spellcheck="false">Светлый или тёмный режим можно менять независимо от палитры. Оба параметра сохраняются в профиле Supabase и применяются на других устройствах.</p>';
}

function renderInstallApp() {
  const ios = state.installPlatform === 'ios';
  const installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  return heading('НАСТРОЙКИ', 'Установить приложение', 'Добавь STUDIUM на главный экран телефона для быстрого доступа.') +
    '<section class="install-app-panel panel">' +
    '<div class="install-platform-tabs" role="group" aria-label="Выбери тип телефона">' +
    '<button type="button" class="' + (ios ? 'active' : '') + '" data-install-platform="ios">iPhone · iOS</button>' +
    '<button type="button" class="' + (!ios ? 'active' : '') + '" data-install-platform="android">Android</button></div>' +
    (installed ? '<div class="install-status"><strong>STUDIUM уже установлено</strong><p>Открывай приложение с главного экрана телефона.</p></div>' : ios ?
      '<div class="install-instructions"><div class="install-step"><span>1</span><p>Открой STUDIUM в браузере <strong>Safari</strong> на iPhone.</p></div><div class="install-step"><span>2</span><p>Нажми кнопку <strong>«Поделиться»</strong> внизу экрана Safari.</p></div><div class="install-step"><span>3</span><p>Прокрути меню и выбери <strong>«На экран Домой»</strong>.</p></div><div class="install-step"><span>4</span><p>Нажми <strong>«Добавить»</strong> в правом верхнем углу.</p></div><p class="install-note">Важно: установка на iPhone выполняется через Safari. В других браузерах этот пункт может быть недоступен.</p></div>' :
      '<div class="install-instructions"><div class="install-step"><span>1</span><p>Открой STUDIUM в <strong>Google Chrome</strong> на Android.</p></div><div class="install-step"><span>2</span><p>Нажми <strong>«Установить приложение»</strong> или открой меню браузера ⋮ и выбери <strong>«Установить приложение»</strong> / <strong>«Добавить на главный экран»</strong>.</p></div><div class="install-step"><span>3</span><p>Подтверди установку. Значок STUDIUM появится на главном экране.</p></div>' +
      (state.installPrompt ? '<button type="button" class="btn primary install-now-button" data-action="install-app-now">Установить STUDIUM</button>' : '<p class="install-note">Если кнопка установки не появилась, открой меню Chrome ⋮ и выбери «Установить приложение» или «Добавить на главный экран».</p>') + '</div>') +
    '</section>';
}

function renderProfile() {
  const fullName = displayFullName(state.profile);
  const username = state.profile?.username || '';
  return heading('ЛИЧНЫЙ КАБИНЕТ', 'Мой профиль', 'Обнови свои данные. Изменения ФИО появятся в списке группы и журнале посещаемости.') +
    '<div class="profile-settings-grid">' +
      '<section class="panel profile-settings-card profile-avatar-card">' +
        '<p class="eyebrow">00 · АВАТАР</p><h2>Фотография профиля</h2>' +
        '<p class="muted">Загрузи изображение — оно будет видно участникам твоих групп.</p>' +
        '<div class="profile-avatar-editor">' +
          (state.profile?.avatarPath ? '<img class="profile-avatar-preview" src="' + esc(supabase.storage.from("avatars").getPublicUrl(state.profile.avatarPath).data.publicUrl) + '" alt="Текущий аватар">' : '<span class="profile-avatar-preview profile-avatar-placeholder">' + esc(fullName.trim().split(/\s+/).slice(0,2).map(part => part[0] || "").join("").toUpperCase() || "?") + '</span>') +
          '<label class="btn secondary profile-avatar-pick">Выбрать изображение<input id="profile-avatar-file" type="file" accept="image/png,image/jpeg,image/webp,image/avif" hidden></label>' +
        '</div>' +
      '</section>' +
      '<section class="panel profile-settings-card">' +
        '<p class="eyebrow">01 · ЛИЧНЫЕ ДАННЫЕ</p><h2>ФИО</h2>' +
        '<p class="muted">Одно поле для фамилии, имени и отчества.</p>' +
        '<form id="profile-form" class="form">' +
          '<label>ФИО полностью<input name="fullName" minlength="2" maxlength="80" autocomplete="name" required value="' + esc(fullName) + '" placeholder="Иванов Иван Иванович"></label>' +
          '<button class="btn primary" type="submit">Сохранить ФИО</button>' +
        '</form>' +
      '</section>' +
      '<section class="panel profile-settings-card">' +
        '<p class="eyebrow">02 · ЛОГИН</p><h2>Изменить логин</h2>' +
        '<p class="muted">Твой текущий логин уже подставлен. Просто измени его на новый.</p>' +
        '<form id="username-form" class="form">' +
          '<label>Логин<input name="username" type="text" minlength="3" maxlength="24" autocapitalize="none" spellcheck="false" autocomplete="username" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,23}" required value="' + esc(username) + '" placeholder="Логин"></label>' +
          '<label>Текущий пароль<span class="password-input-wrap"><input name="currentPassword" type="password" autocomplete="current-password" required placeholder="Для подтверждения личности"><button class="password-toggle" type="button" data-toggle-password aria-label="Показать пароль" title="Показать пароль"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></span></label>' +
          '<small class="muted">После смены входи по новому логину. Пароль останется прежним.</small>' +
          '<button class="btn secondary" type="submit">Изменить логин</button>' +
        '</form>' +
      '</section>' +
      '<section class="panel profile-settings-card profile-password-card">' +
        '<p class="eyebrow">03 · БЕЗОПАСНОСТЬ</p><h2>Изменить пароль</h2>' +
        '<form id="password-form" class="form">' +
          '<label>Текущий пароль<span class="password-input-wrap"><input name="currentPassword" type="password" autocomplete="current-password" required placeholder="Текущий пароль"><button class="password-toggle" type="button" data-toggle-password aria-label="Показать пароль" title="Показать пароль"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></span></label>' +
          '<div class="form-two-fields"><label>Новый пароль<span class="password-input-wrap"><input name="newPassword" type="password" minlength="8" autocomplete="new-password" required placeholder="Не менее 8 символов"><button class="password-toggle" type="button" data-toggle-password aria-label="Показать пароль" title="Показать пароль"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></span></label>' +
          '<label>Повтори новый пароль<span class="password-input-wrap"><input name="confirmPassword" type="password" minlength="8" autocomplete="new-password" required placeholder="Повтори пароль"><button class="password-toggle" type="button" data-toggle-password aria-label="Показать пароль" title="Показать пароль"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></span></label></div>' +
          '<small class="muted">Минимум 8 символов. Новый пароль вступит в силу сразу после сохранения.</small>' +
          '<button class="btn secondary" type="submit">Обновить пароль</button>' +
        '</form>' +
      '</section>' +
    '</div>';
}

function taskLessonTimestamp(task) {
  const date = taskDeadlineDate(task);
  if (!date) return null;
  const lesson = state.lessons.find(item => item.id === task.lessonId);
  const rawTime = String(task.lessonTime || lesson?.startsAt || '').match(/^(\d{1,2}):(\d{2})/);
  const lessonAt = rawTime
    ? new Date(date + 'T' + String(rawTime[1]).padStart(2, '0') + ':' + rawTime[2] + ':00')
    : new Date(date + 'T23:59:59');
  return Number.isNaN(lessonAt.getTime()) ? null : lessonAt.getTime();
}
function taskExpirationTimestamp(task) {
  const lessonAt = taskLessonTimestamp(task);
  return lessonAt ? lessonAt + 7 * 24 * 60 * 60 * 1000 : null;
}
function formatHomeworkCountdown(timestamp, now = Date.now()) {
  const remaining = Math.max(0, Number(timestamp) - now);
  if (!Number.isFinite(remaining) || !timestamp) return '';
  if (remaining <= 0) return 'Срок хранения истёк — ожидает удаления';
  const totalMinutes = Math.floor(remaining / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  return 'Удаление через ' + (days ? days + ' дн. ' : '') + hours + ' ч. ' + minutes + ' мин.';
}
function updateHomeworkCountdowns() {
  const now = Date.now();
  root.querySelectorAll('[data-task-expiry]').forEach(node => {
    const lessonAt = Number(node.dataset.lessonAt);
    const deleteAt = Number(node.dataset.deleteAt);
    const lessonHasPassed = Number.isFinite(lessonAt) && lessonAt > 0 && now >= lessonAt;
    node.hidden = !lessonHasPassed;
    node.textContent = lessonHasPassed ? formatHomeworkCountdown(deleteAt, now) : '';
    node.classList.toggle('expired', lessonHasPassed && deleteAt <= now);
  });
}
function startHomeworkExpiryTicker() {
  if (state.homeworkExpiryTimer) return;
  state.homeworkExpiryTimer = setInterval(() => {
    updateHomeworkCountdowns();
    if (state.role === 'leader') void cleanupExpiredHomework();
  }, 60000);
}
async function cleanupExpiredHomework() {
  if (state.role !== 'leader' || !state.group?.id || state.homeworkExpiryCleanup) return;
  const groupId = state.group.id;
  const expired = state.tasks.filter(task => {
    const expiresAt = taskExpirationTimestamp(task);
    return expiresAt && expiresAt <= Date.now();
  });
  if (!expired.length) return;
  state.homeworkExpiryCleanup = true;
  let removed = 0;
  try {
    for (const task of expired) {
      if (state.group?.id !== groupId) break;
      if (await deleteTask(task.id, { silent: true, skipRefresh: true })) removed += 1;
    }
    if (removed && state.group?.id === groupId) {
      state.collectionCache.delete('tasks');
      refreshActiveTab();
      notify('Автоматически удалено заданий по истечении 7 дней: ' + removed + '.', 'info');
    }
  } finally {
    state.homeworkExpiryCleanup = false;
  }
}

function taskDeadlineDate(task) {
  const value = task.lessonDate || task.dueDate || '';
  if (!value) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return localDateParts(date).iso;
}

function renderDeadlines() {
  const [year, month] = (state.deadlineMonth || today().slice(0, 7)).split('-').map(Number);
  const monthStart = new Date(year, month - 1, 1, 12);
  const monthLabel = monthStart.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
  const daysInMonth = new Date(year, month, 0).getDate();
  const leadingDays = (monthStart.getDay() + 6) % 7;
  const weekdayLabels = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const tasksByDate = new Map();

  state.tasks.forEach(task => {
    const date = taskDeadlineDate(task);
    if (!date) return;
    if (!tasksByDate.has(date)) tasksByDate.set(date, []);
    tasksByDate.get(date).push(task);
  });

  const monthTasks = Array.from(tasksByDate.entries())
    .filter(([date]) => date.startsWith(state.deadlineMonth))
    .flatMap(([, items]) => items);
  const monthCompleted = monthTasks.filter(task => state.progress.get(task.id) === true).length;

  // Render leading/trailing dates from adjacent months so every month view is a complete six-row calendar.
  const cells = [];
  const totalCells = 42;
  const firstVisible = new Date(year, month - 1, 1 - leadingDays, 12);
  for (let index = 0; index < totalCells; index++) {
    const cellDate = new Date(firstVisible);
    cellDate.setDate(firstVisible.getDate() + index);
    const date = [cellDate.getFullYear(), String(cellDate.getMonth() + 1).padStart(2, '0'), String(cellDate.getDate()).padStart(2, '0')].join('-');
    const inCurrentMonth = cellDate.getMonth() === month - 1;
    const dayTasks = tasksByDate.get(date) || [];
    const completed = dayTasks.filter(task => state.progress.get(task.id) === true).length;
    const allDone = dayTasks.length > 0 && completed === dayTasks.length;
    const selected = date === state.selectedDeadlineDate;
    const isToday = date === today();
    const statusClass = dayTasks.length ? (allDone ? ' has-deadlines all-complete' : ' has-deadlines has-pending') : '';
    const ariaLabel = dateText(date) + (dayTasks.length ? ', выполнено ' + completed + ' из ' + dayTasks.length : ', нет заданий');
    cells.push(
      '<button type="button" class="deadline-calendar-day' + statusClass + (selected ? ' selected' : '') +
      (isToday ? ' today' : '') + (!inCurrentMonth ? ' outside-month' : '') +
      '" data-deadline-date="' + date + '" aria-pressed="' + selected + '" aria-label="' + esc(ariaLabel) + '">' +
      '<span class="deadline-day-number">' + cellDate.getDate() + '</span>' +
      (dayTasks.length ? '<small>' + dayTasks.length + ' ' + (dayTasks.length === 1 ? 'дедлайн' : 'дедлайна') + '</small>' : '') +
      (dayTasks.length && allDone ? '<span class="deadline-day-check" aria-hidden="true">✓</span>' : '') +
      '</button>'
    );
  }

  const selectedTasks = (tasksByDate.get(state.selectedDeadlineDate) || []).slice().sort((a,b) =>
    String(a.lessonTime || '').localeCompare(String(b.lessonTime || '')) ||
    String(a.subject || '').localeCompare(String(b.subject || ''), 'ru')
  );
  const selectedDateLabel = state.selectedDeadlineDate
    ? new Date(state.selectedDeadlineDate + 'T12:00:00').toLocaleDateString('ru-RU', {
        weekday: 'long', day: 'numeric', month: 'long'
      })
    : 'Выбери день';
  const selectedCompleted = selectedTasks.filter(task => state.progress.get(task.id) === true).length;
  const selectedSummary = selectedTasks.length
    ? '<span class="deadline-day-progress' + (selectedCompleted === selectedTasks.length ? ' complete' : '') + '">' +
      selectedCompleted + ' из ' + selectedTasks.length + ' выполнено</span>'
    : '<span class="deadline-day-progress muted">Нет заданий</span>';
  const selectedContent = selectedTasks.length
    ? (selectedCompleted === selectedTasks.length
        ? '<div class="deadline-complete-banner">✓ Все домашние задания на этот день выполнены</div>'
        : '<div class="deadline-pending-banner">Осталось выполнить: ' + (selectedTasks.length - selectedCompleted) + '</div>') +
      taskCards(selectedTasks)
    : empty('На этот день дедлайнов нет', 'Выбери дату с отметкой в календаре или добавь ДЗ к паре в расписании.');

  return heading('УЧЕБНЫЙ ПРОЦЕСС', 'Календарь дедлайнов', 'Все сроки сдачи домашних заданий по месяцам.') +
    '<section class="deadline-workspace">' +
      '<div class="deadline-calendar-panel">' +
        '<div class="deadline-calendar-header">' +
          '<div><p class="eyebrow">КАЛЕНДАРЬ ДЕДЛАЙНОВ</p><h2>' + esc(monthLabel) + '</h2></div>' +
          '<div class="deadline-calendar-controls">' +
            '<button type="button" class="btn ghost" data-action="deadline-today">Сегодня</button>' +
            '<button type="button" class="deadline-month-arrow" data-action="deadline-month" data-offset="-1" aria-label="Предыдущий месяц">←</button>' +
            '<button type="button" class="deadline-month-arrow" data-action="deadline-month" data-offset="1" aria-label="Следующий месяц">→</button>' +
          '</div>' +
        '</div>' +
        '<div class="deadline-month-progress"><span>Выполнено в этом месяце</span><strong>' + monthCompleted + ' / ' + monthTasks.length + '</strong></div>' +
        '<div class="deadline-calendar-grid deadline-weekdays">' + weekdayLabels.map(label => '<span>' + label + '</span>').join('') + '</div>' +
        '<div class="deadline-calendar-grid deadline-days">' + cells.join('') + '</div>' +
        '<div class="deadline-calendar-legend">' +
          '<span><i class="legend-dot complete"></i>Всё выполнено</span>' +
          '<span><i class="legend-dot pending"></i>Есть невыполненные</span>' +
          '<span><i class="legend-dot no-deadlines"></i>Нет ДЗ</span>' +
        '</div>' +
      '</div>' +
      '<aside class="deadline-detail-panel">' +
        '<div class="deadline-detail-header"><div><p class="eyebrow">ЗАДАНИЯ НА ДЕНЬ</p><h2>' + esc(selectedDateLabel) + '</h2></div>' + selectedSummary + '</div>' +
        '<div class="deadline-detail-content">' + selectedContent + '</div>' +
      '</aside>' +
    '</section>';
}

function getCurrentLessonInfo(now = new Date()) {
  if (!state.group || !state.lessons.length) return { status: 'none', lesson: null };
  const weekday = ((now.getDay() + 6) % 7) + 1;
  if (weekday > 6) return { status: 'none', lesson: null };
  const weekNumber = lessonWeekFor(today());
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const todaysLessons = state.lessons
    .filter(lesson => Number(lesson.weekday) === weekday && Number(lesson.weekNumber) === weekNumber)
    .map(lesson => {
      const start = timeToMinutes(lesson.startsAt);
      const startIndex = lessonStartIndex(lesson);
      const span = startIndex >= 0 ? lessonSpan(lesson, startIndex) : 1;
      const end = timeToMinutes(lesson.endsAt) ??
        (startIndex >= 0 ? timeToMinutes(schedulePeriods[Math.min(schedulePeriods.length - 1, startIndex + span - 1)]?.end) : null);
      return { lesson, start, end };
    })
    .filter(item => item.start !== null)
    .sort((a, b) => a.start - b.start);
  const active = todaysLessons.find(item => item.end !== null && currentMinutes >= item.start && currentMinutes < item.end);
  if (active) return { status: 'active', ...active };
  const next = todaysLessons.find(item => item.start > currentMinutes);
  return next ? { status: 'upcoming', ...next } : { status: 'none', lesson: null };
}

function renderCurrentLessonBanner(compact = false) {
  const info = getCurrentLessonInfo();
  const active = info.status === 'active';
  const upcoming = info.status === 'upcoming';
  const lesson = info.lesson;
  const label = active ? 'СЕЙЧАС ИДЁТ ПАРА' : upcoming ? 'СЛЕДУЮЩАЯ ПАРА' : 'СЕЙЧАС ПАР НЕТ';
  const subject = lesson?.subject || (state.lessons.length ? 'Занятия на сегодня закончились' : 'Расписание пока не заполнено');
  const time = lesson ? (lesson.startsAt || '') + (lesson.endsAt ? '–' + lesson.endsAt : '') : '';
  const room = lesson?.room ? ' · ауд. ' + esc(lesson.room) : '';
  const note = active ? 'До конца пары: ' + (lesson.endsAt || 'время окончания не указано') : upcoming ? 'Начало в ' + (lesson.startsAt || '—') : 'Проверь расписание группы';
  return '<section class="current-lesson-banner' + (active ? ' is-active' : upcoming ? ' is-upcoming' : ' is-empty') + (compact ? ' compact' : '') + '">' +
    '<div class="current-lesson-indicator"><span></span></div>' +
    '<div class="current-lesson-copy"><small>' + label + '</small><strong>' + esc(subject) + '</strong>' +
    '<span>' + esc(time) + room + (time ? ' · ' : '') + esc(note) + '</span></div>' +
    (active ? '<span class="current-lesson-live">ИДЁТ</span>' : '') +
    '</section>';
}

function renderOverview() {
  const pending = state.suggestions.filter(item => item.status === 'pending').length;
  const completed = state.tasks.filter(item => state.progress.get(item.id) === true).length;
  // The overview highlights only homework that the current student has not completed.
  const unfinishedTasks = state.tasks.filter(item => state.progress.get(item.id) !== true);
  const nearestDeadline = unfinishedTasks.find(item => item.lessonDate || item.dueDate);
  const deadlineDate = nearestDeadline?.dueDate || nearestDeadline?.lessonDate;
  const deadlineDetail = nearestDeadline
    ? '<small class="muted date-stat-detail">' + esc(nearestDeadline.subject || 'Домашнее задание') +
      (nearestDeadline.title ? ' · ' + esc(nearestDeadline.title) : '') + '</small>'
    : '<small class="muted date-stat-detail">Все задания выполнены</small>';
  const nextLesson = state.lessons
    .map(lesson => ({ lesson, date: nextLessonDate(lesson) }))
    .filter(item => item.date)
    .sort((a,b) => a.date.localeCompare(b.date) ||
      (timeToMinutes(a.lesson.startsAt) ?? 0) - (timeToMinutes(b.lesson.startsAt) ?? 0))[0];
  const nextLessonDetail = nextLesson
    ? '<small class="muted date-stat-detail">' + esc(nextLesson.lesson.subject || 'Занятие') +
      (nextLesson.lesson.startsAt ? ' · ' + esc(nextLesson.lesson.startsAt) : '') + '</small>'
    : '';
  const studentLessonStat = state.role !== 'leader'
    ? '<article><small>Ближайшая пара</small><strong class="date-stat">' +
      esc(nextLesson ? dateText(nextLesson.date) : 'Нет пар в расписании') + '</strong>' + nextLessonDetail + '</article>'
    : '';
  const moderationStat = state.role === 'leader'
    ? '<article><small>На модерации</small><strong>' + pending + '</strong></article>'
    : '';
  const now = new Date();
  const hour = now.getHours();
  const todayWeekday = ((now.getDay() + 6) % 7) + 1;
  const todayIso = [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
  const todayWeekNumber = lessonWeekFor(todayIso);
  const todayLessons = state.lessons.filter(item =>
    Number(item.weekday) === todayWeekday && Number(item.weekNumber) === Number(todayWeekNumber)
  ).length;
  const dayPart = hour >= 5 && hour < 12 ? 'morning'
    : hour >= 12 && hour < 18 ? 'day'
    : hour >= 18 && hour < 22 ? 'evening'
    : 'night';
  const greeting = dayPart === 'morning'
    ? { title: 'Доброе утро', note: 'Пусть день начнётся продуктивно' }
    : dayPart === 'day'
      ? { title: 'Добрый день', note: 'Самое время для новых достижений' }
      : dayPart === 'evening'
        ? { title: 'Добрый вечер', note: 'Пусть вечер будет спокойным и приятным' }
        : { title: 'Доброй ночи', note: 'Пора немного отдохнуть' };
  const scene = '<div class="welcome-landscape" aria-hidden="true"></div>';
  const welcome = '<section class="overview-welcome time-' + dayPart + '">' +
    '<div class="overview-welcome-copy"><p class="eyebrow">STUDIUM / ОБЗОР</p>' +
    '<h1>' + greeting.title + ', <span class="welcome-name-inline">' +
    esc(displayFullName(state.profile).trim().split(/\s+/)[1] || displayFullName(state.profile).trim().split(/\s+/)[0] || '') +
    '</span></h1><p class="welcome-note">' + greeting.note + '</p>' +
    '<div class="welcome-quick-actions">' +
      '<button type="button" class="welcome-quick-button" data-tab="schedule"><span class="welcome-quick-icon" aria-hidden="true">▦</span><span>Сегодня: <strong>' + todayLessons + ' ' + (todayLessons === 1 ? 'пара' : todayLessons >= 2 && todayLessons <= 4 ? 'пары' : 'пар') + '</strong></span></button>' +
      '<button type="button" class="welcome-quick-button" data-tab="deadlines"><span class="welcome-quick-icon" aria-hidden="true">✓</span><span><strong>' + state.tasks.length + '</strong> ' + (state.tasks.length === 1 ? 'задание' : state.tasks.length >= 2 && state.tasks.length <= 4 ? 'задания' : 'заданий') + ' в группе</span></button>' +
    '</div></div>' + scene +
    '</section>';
  return welcome +
    '<section class="section"><div class="section-title"><h2>Ближайшие задания</h2><button class="text-btn" data-tab="tasks">Все задания →</button></div>' +
      (unfinishedTasks.length ? taskCards(unfinishedTasks.slice(0,3)) : empty('Все задания выполнены', 'Новых невыполненных домашних заданий пока нет.')) + '</section>';
}

function taskCards(items) {
  if (!items.length) return empty('Пока нет заданий', 'Добавь задание или предложи его старосте.');
  const weekdayNames = ['','Понедельник','Вторник','Среда','Четверг','Пятница','Суббота'];
  return '<div class="task-list">' + items.map(task => {
    const done = state.progress.get(task.id) === true;
    const lesson = state.lessons.find(item => item.id === task.lessonId);
    const weekday = task.weekday || lesson?.weekday;
    const dayLabel = weekdayNames[weekday] || '';
    const dateLabel = task.lessonDate ? dateText(task.lessonDate) : 'Дата пары не указана';
    const timeLabel = task.lessonTime || lesson?.startsAt || '';
    const pairLabel = [dayLabel, dateLabel, timeLabel].filter(Boolean).join(' · ');
    const editing = state.role === 'leader' && state.editingTaskId === task.id;
    const editControls = state.role === 'leader'
      ? '<button type="button" class="btn ghost" data-action="edit-task" data-id="' + esc(task.id) + '">Изменить ДЗ</button><button type="button" class="task-delete-button" data-action="delete-task" data-id="' + esc(task.id) + '">Удалить ДЗ</button>'
      : '';
    const attachments = (task.attachments || []).map((file,index) =>
      '<span class="task-attachment-item"><button type="button" class="task-attachment-link" data-action="open-task-attachment" data-task-id="' + esc(task.id) + '" data-attachment-index="' + index + '">↧ ' + esc(file.name || 'Файл ' + (index + 1)) + '</button><button type="button" class="task-attachment-download" data-action="download-task-attachment" data-task-id="' + esc(task.id) + '" data-attachment-index="' + index + '" aria-label="Скачать ' + esc(file.name || 'файл') + '" title="Скачать">↓</button></span>'
    ).join('');
    const expiresAt = taskExpirationTimestamp(task);
    const lessonAt = taskLessonTimestamp(task);
    const expiryLabel = expiresAt && lessonAt
      ? '<small class="task-expiry-countdown' + (Date.now() >= lessonAt && expiresAt <= Date.now() ? ' expired' : '') + '" data-task-expiry data-lesson-at="' + lessonAt + '" data-delete-at="' + expiresAt + '"' + (Date.now() < lessonAt ? ' hidden' : '') + '>' + (Date.now() >= lessonAt ? esc(formatHomeworkCountdown(expiresAt)) : '') + '</small>'
      : '';
    const attachmentUrl = task.attachmentUrl ? '<a class="task-attachment-link" href="' + esc(task.attachmentUrl) + '" target="_blank" rel="noopener noreferrer"><span>Открыть ссылку</span>' + externalLinkIcon() + '</a>' : '';
    if (editing && state.editingTaskFilesFor !== task.id) {
      state.editingTaskFiles = { existing: (task.attachments || []).map((file, index) => ({ ...file, originalIndex: index })), added: [] };
      state.editingTaskFilesFor = task.id;
    }
    const editFiles = state.editingTaskFiles;
    const editFileRows = [
      ...editFiles.existing.map((file, index) => '<div class="task-file-chip"><span class="task-file-symbol">↗</span><span class="task-file-name">' + esc(file.name) + '<small>' + (Number(file.size) < 1024*1024 ? (Number(file.size || 0)/1024).toFixed(0)+' КБ' : (Number(file.size)/1024/1024).toFixed(1)+' МБ') + '</small></span><button type="button" class="task-file-remove" data-action="remove-task-existing-file" data-index="' + index + '" aria-label="Удалить ' + esc(file.name) + '">×</button></div>').join(''),
      ...editFiles.added.map((file, index) => '<div class="task-file-chip"><span class="task-file-symbol">＋</span><span class="task-file-name">' + esc(file.name) + '<small>' + (file.size < 1024*1024 ? (file.size/1024).toFixed(0)+' КБ' : (file.size/1024/1024).toFixed(1)+' МБ') + '</small></span><button type="button" class="task-file-remove" data-action="remove-task-added-file" data-index="' + index + '" aria-label="Убрать ' + esc(file.name) + '">×</button></div>').join('')
    ].join('');
    const proposalFileRows = (state.taskProposalFiles || []).map((file, index) => '<div class="task-file-chip"><span class="task-file-symbol">＋</span><span class="task-file-name">' + esc(file.name) + '<small>' + (file.size < 1024*1024 ? (file.size/1024).toFixed(0)+' КБ' : (file.size/1024/1024).toFixed(1)+' МБ') + '</small></span><button type="button" class="task-file-remove" data-action="remove-task-proposal-file" data-index="' + index + '" aria-label="Убрать ' + esc(file.name) + '">×</button></div>').join('');
    const editor = editing
      ? '<form class="task-edit-form" data-task-edit="' + esc(task.id) + '"><label>Описание задания<textarea name="title" required rows="5" maxlength="5000">' + esc(task.title || '') + '</textarea></label><label>Ссылка (необязательно)<input type="url" name="attachmentUrl" maxlength="2048" value="' + esc(task.attachmentUrl || '') + '" placeholder="https://..."></label><label class="task-edit-upload"><span class="task-edit-upload-title">＋ Добавить файлы</span><input type="file" name="newAttachments" multiple accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.png,.jpg,.jpeg,.webp,.zip,.txt"><small>Можно добавлять файлы по одному или несколькими партиями. Каждый выбор добавится к списку. До 10 файлов, каждый до 20 МБ.</small></label><div class="task-edit-files">' + (editFileRows || '<p class="task-files-empty">Файлы ещё не добавлены</p>') + '</div><div class="task-edit-actions"><button class="btn primary" type="submit">Сохранить изменения</button><button class="btn ghost" type="button" data-action="cancel-edit-task">Отмена</button></div></form>'
      : (state.role !== 'leader' && state.editingTaskProposalId === task.id
        ? '<form class="form task-proposal-form" data-task-proposal="' + esc(task.id) + '"><p class="muted">Предложи исправленный вариант. Староста проверит его перед публикацией.</p><label>Как должно выглядеть ДЗ<textarea name="title" required rows="4" maxlength="5000">' + esc(task.title || '') + '</textarea></label><label>Ссылка (необязательно)<input type="url" name="attachmentUrl" maxlength="2048" value="' + esc(task.attachmentUrl || '') + '" placeholder="https://..."></label><label class="task-edit-upload"><span class="task-edit-upload-title">＋ Добавить файлы</span><input type="file" name="newAttachments" multiple accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.png,.jpg,.jpeg,.webp,.zip,.txt,.rtf"><small>Можно добавлять файлы по одному или несколькими партиями. До 10 файлов всего, каждый до 20 МБ.</small></label><div class="task-edit-files">' + (proposalFileRows || '<p class="task-files-empty">Новые файлы ещё не добавлены</p>') + '</div><div class="actions"><button class="btn primary" type="submit">Отправить на рассмотрение</button><button class="btn ghost" type="button" data-action="cancel-task-proposal">Отмена</button></div></form>'
        : '');
    const pendingProposal = state.suggestions.find(item => item.proposalType === 'edit' && item.targetTaskId === task.id && item.status === 'pending');
    const proposalButton = state.role !== 'leader' && !pendingProposal && !editing && state.editingTaskProposalId !== task.id
      ? '<button type="button" class="btn ghost" data-action="propose-task-edit" data-id="' + esc(task.id) + '">Предложить правки</button>'
      : '';
    const proposalStatus = pendingProposal ? '<small class="muted">Предложение правок отправлено старосте</small>' : '';
    const comments = state.taskComments.filter(comment => comment.taskId === task.id);
    const memberFor = uid => state.groupMembers.find(item => item.id === uid || item.userId === uid) || null;
    const memberName = uid => { const member = memberFor(uid); return uid === state.user?.uid ? displayFullName(state.profile) : (member?.reactionDisplayName || member?.displayName || member?.fullName || member?.username || 'Участник'); };
    const memberAvatar = uid => { const path = uid === state.user?.uid ? state.profile?.avatarPath : memberFor(uid)?.avatarPath; return path ? supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl : ''; };
    const commentMarkup = '<section class="task-comments"><div class="task-comments-heading"><span class="task-comments-icon" aria-hidden="true">✎</span><div><strong>Обсуждение</strong><small>' + comments.length + ' ' + (comments.length === 1 ? 'комментарий' : comments.length >= 2 && comments.length <= 4 ? 'комментария' : 'комментариев') + '</small></div></div>' + (comments.length ? '<div class="task-comment-list">' + comments.map(comment => '<article class="task-comment"><div class="task-comment-avatar">' + (memberAvatar(comment.userId) ? '<img src="' + esc(memberAvatar(comment.userId)) + '" alt="Аватар ' + esc(memberName(comment.userId)) + '">' : '<span aria-hidden="true">' + esc((memberName(comment.userId).trim()[0] || 'У').toUpperCase()) + '</span>') + '</div><div class="task-comment-body"><div class="task-comment-meta"><b>' + esc(memberName(comment.userId)) + '</b><time>' + esc(dateText(comment.createdAt)) + '</time></div><p>' + esc(comment.text) + '</p></div>' + ((comment.userId === state.user?.uid || state.role === 'leader') ? '<button type="button" class="task-comment-delete" data-action="delete-task-comment" data-id="' + esc(comment.id) + '" aria-label="Удалить комментарий" title="Удалить">×</button>' : '') + '</article>').join('') + '</div>' : '<p class="task-comments-empty">Пока нет сообщений. Начни обсуждение.</p>') + '<form class="task-comment-form" data-task-comment="' + esc(task.id) + '"><button class="task-comment-attach" type="button" disabled aria-label="Прикрепить файл" title="Прикрепить файл"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 12.5 7.1-7.1a4 4 0 0 1 5.7 5.7l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2"></path></svg></button><textarea name="text" maxlength="1000" required rows="1" placeholder="Написать сообщение…" aria-label="Текст комментария"></textarea><button class="task-comment-send" type="submit" aria-label="Отправить сообщение" title="Отправить"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 11.5 21 3l-6.5 18-3.3-7.2-7.7-2.3Z"></path><path d="m11.2 13.8 4.5-4.5"></path></svg></button></form></section>';
    return '<article data-key="task-' + esc(task.id) + '" class="task-card ' + (done ? 'done' : '') + '"><div class="task-copy"><span class="subject-tag">' + esc(task.subject || 'Без предмета') + '</span>' + (editing ? '' : '<h3>' + esc(task.title) + '</h3><div class="task-attachments">' + attachments + attachmentUrl + '</div><div class="meta"><span>Пара: ' + esc(pairLabel || dateLabel) + '</span></div>' + expiryLabel) + editor + proposalStatus + '</div><div class="task-card-actions">' + (editing ? '' : '<label class="check"><input type="checkbox" data-progress="' + esc(task.id) + '" ' + (done ? 'checked' : '') + '> Выполнено</label>' + editControls + proposalButton) + '</div>' + (editing ? '' : commentMarkup) + '</article>';
  }).join('') + '</div>';
}

function taskForm(lesson) {
  if (!lesson) return '';
  const weekdayNames = ['','Понедельник','Вторник','Среда','Четверг','Пятница','Суббота'];
  const lessonDate = nextLessonDate(lesson);
  const timeLabel = (lesson.startsAt || '') + (lesson.endsAt ? '–' + lesson.endsAt : '');
  return '<section class="panel task-compose task-compose-inline"><div class="task-compose-intro">' +
    '<p class="eyebrow">НОВОЕ ДЗ</p><h2>' + (state.role === 'leader' ? 'Опубликовать ДЗ к этой паре' : 'Предложить ДЗ к этой паре') + '</h2>' +
    '<p class="muted">Домашнее задание будет прикреплено к выбранному занятию.</p></div>' +
    '<div class="task-selected-lesson"><div class="task-selected-lesson-details">' +
    '<div><small>Предмет</small><strong>' + esc(lesson.subject) + '</strong></div>' +
    '<div><small>День</small><strong>' + esc(weekdayNames[lesson.weekday] || '') + '</strong></div>' +
    '<div><small>Дата пары</small><strong>' + esc(dateText(lessonDate)) + '</strong></div>' +
    '<div><small>Время</small><strong>' + esc(timeLabel) + '</strong></div>' +
    '</div></div>' +
    '<form id="task-form" class="form task-form">' +
    '<input type="hidden" name="lessonId" value="' + esc(lesson.id) + '">' +
    '<input type="hidden" name="lessonDate" value="' + lessonDate + '">' +
    '<input type="hidden" name="subject" value="' + esc(lesson.subject) + '">' +
    '<input type="hidden" name="weekday" value="' + Number(lesson.weekday) + '">' +
    '<input type="hidden" name="weekNumber" value="' + Number(lesson.weekNumber) + '">' +
    '<input type="hidden" name="lessonTime" value="' + esc(lesson.startsAt || '') + '">' +
    '<label>Описание задания<textarea name="title" required rows="5" maxlength="5000" placeholder="Подробно опиши, что нужно сделать…"></textarea><small class="muted">До 5 000 символов</small></label>' +
    '<div class="task-attachments-fields"><label>Файлы <span class="muted">(можно добавлять по очереди)</span><input type="file" name="attachments" multiple accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.rtf,.jpg,.jpeg,.png,.webp,.zip"></label>' +
    '<div class="task-selected-files" id="task-selected-files">' + renderSelectedTaskFiles() + '</div>' +
    '<label>Ссылка <span class="muted">(необязательно)</span><input type="url" name="attachmentUrl" maxlength="2048" placeholder="https://..."></label></div>' +
    '<button class="btn primary" type="submit">' + (state.role === 'leader' ? 'Опубликовать' : 'Отправить старосте') + '</button>' +
    '</form></section>';
}

function renderSelectedTaskFiles() {
  const files = state.taskFiles || [];
  if (!files.length) return '<p class="task-files-empty">Файлы ещё не добавлены</p>';
  return '<div class="task-files-list">' + files.map((file,index) => '<div class="task-file-chip"><span class="task-file-symbol" aria-hidden="true">↗</span><span class="task-file-name" title="' + esc(file.name) + '">' + esc(file.name) + '<small>' + (file.size < 1024*1024 ? (file.size/1024).toFixed(0)+' КБ' : (file.size/1024/1024).toFixed(1)+' МБ') + '</small></span><button type="button" class="task-file-remove" data-action="remove-task-file" data-index="' + index + '" aria-label="Убрать файл ' + esc(file.name) + '">×</button></div>').join('') + '</div>';
}

function updateSelectedTaskFiles() {
  const container = root.querySelector('#task-selected-files');
  if (container) container.innerHTML = renderSelectedTaskFiles();
}

function renderHomeworkPanel() {
  const selectedLesson = state.lessons.find(item => item.id === state.selectedScheduleLessonId) || null;
  const visibleTasks = selectedLesson
    ? state.tasks.filter(item =>
        item.lessonId === selectedLesson.id ||
        (!item.lessonId && item.subject === selectedLesson.subject &&
          item.lessonDate === nextLessonDate(selectedLesson))
      )
    : state.tasks;
  const subjects = [...new Set(state.tasks.map(item => item.subject).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'ru'));
  const search = state.homeworkSearch.trim().toLocaleLowerCase('ru');
  const filteredTasks = visibleTasks.filter(item => (!state.homeworkSubjectFilter || item.subject === state.homeworkSubjectFilter) && (!search || [item.title, item.subject, item.description, ...(item.attachments || []).map(file => file.name)].join(' ').toLocaleLowerCase('ru').includes(search)));
  const selectedName = selectedLesson
    ? 'ДЗ · ' + selectedLesson.subject
    : 'ДЗ · Все домашние задания';
  const resetButton = selectedLesson
    ? '<button class="btn ghost homework-reset" type="button" data-action="show-all-homework">Все задания</button>'
    : '';
  const pairLabel = selectedLesson
    ? '<p class="muted homework-context">Показаны задания только к выбранной паре. Нажми другую пару выше, чтобы переключить список.</p>'
    : '<p class="muted homework-context">Выбери пару в расписании выше, чтобы отфильтровать ДЗ по конкретному занятию. Пока показаны все задания группы.</p>';
  const filters = '<div class="content-search gooey-search"><label class="gooey-search-field"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7.2"></circle><path d="m16.2 16.2 4.3 4.3"></path></svg><input type="search" data-homework-search value="' + esc(state.homeworkSearch) + '" placeholder="Поиск по домашним заданиям…" aria-label="Поиск по домашним заданиям"></label><label class="gooey-select-wrap"><span class="sr-only">Фильтр по предмету</span><select data-homework-subject><option value="">Все предметы</option>' + subjects.map(subject => '<option value="' + esc(subject) + '" ' + (state.homeworkSubjectFilter === subject ? 'selected' : '') + '>' + esc(subject) + '</option>').join('') + '</select></label></div>';
  const rejectedProposals = state.suggestions.filter(item => item.status === 'rejected');
  const rejectedMarkup = rejectedProposals.length ? '<section class="rejected-proposals"><h3>Отклонённые предложения</h3>' + rejectedProposals.map(item => '<article><strong>' + esc(item.title || 'Предложение ДЗ') + '</strong>' + (item.subject ? '<span class="subject-tag">' + esc(item.subject) + '</span>' : '') + '<small>Отклонено старостой</small>' + (item.rejectionReason ? '<p>Причина: ' + esc(item.rejectionReason) + '</p>' : '<p class="muted">Староста не указал причину отказа.</p>') + '</article>').join('') + '</section>' : '';
  const taskContent = filteredTasks.length
    ? taskCards(filteredTasks)
    : empty(visibleTasks.length ? 'Ничего не найдено' : (selectedLesson ? 'К этой паре пока нет заданий' : 'Пока нет домашних заданий'),
        visibleTasks.length ? 'Измени поисковый запрос или предмет.' : 'Домашние задания, привязанные к парам, появятся здесь.');
  // Only one homework entry is allowed per lesson. The live tasks listener
  // removes the compose form automatically as soon as a task is published.
  const compose = selectedLesson && visibleTasks.length === 0 ? taskForm(selectedLesson) : '';
  return '<section class="homework-section" id="homework-panel"><div class="homework-heading"><div><p class="eyebrow">ПОСЛЕ РАСПИСАНИЯ</p><h2>' + esc(selectedName) + '</h2></div>' + resetButton + '</div>' +
    pairLabel + filters + rejectedMarkup + taskContent + compose + '</section>';
}

function renderTasks() {
  return renderSchedule();
}

function renderModeration() {
  const pending = state.suggestions.filter(item => item.status === 'pending');
  const reviewed = state.suggestions.filter(item => item.status !== 'pending');
  const weekdayNames = ['','Понедельник','Вторник','Среда','Четверг','Пятница','Суббота'];
  return heading('ПАНЕЛЬ СТАРОСТЫ', 'Одобрение ДЗ', 'Проверь предложения студентов перед публикацией.') +
    (pending.length ? '<div class="moderation">' + pending.map(item => {
      const editing = state.editingSuggestionId === item.id;
      if (editing && state.editingSuggestionFilesFor !== item.id) {
        state.editingSuggestionFiles = { existing: (item.attachments || []).map((file, index) => ({ ...file, originalIndex: index })), added: [] };
        state.editingSuggestionFilesFor = item.id;
      }
      const editFiles = state.editingSuggestionFiles;
      const authorMember = state.groupMembers.find(member => member.id === item.submittedBy || member.userId === item.submittedBy);
      const authorName = item.submittedBy === state.user?.uid
        ? displayFullName(state.profile)
        : (authorMember?.reactionDisplayName || authorMember?.displayName || authorMember?.fullName || authorMember?.username || 'Участник группы');
      const fileRows = editing ? '<div class="suggestion-edit-files">' + editFiles.existing.map((file,index) => '<div class="task-file-chip"><span class="task-file-symbol">↧</span><span class="task-file-name">' + esc(file.name || 'Файл') + '</span><button type="button" class="task-file-remove" data-action="remove-suggestion-existing-file" data-index="' + index + '" aria-label="Удалить файл">×</button></div>').join('') + editFiles.added.map((file,index) => '<div class="task-file-chip"><span class="task-file-symbol">＋</span><span class="task-file-name">' + esc(file.name) + '</span><button type="button" class="task-file-remove" data-action="remove-suggestion-added-file" data-index="' + index + '" aria-label="Убрать файл">×</button></div>').join('') + '</div>' : '';
      const editor = editing
        ? '<form class="suggestion-edit-form" data-suggestion-edit="' + esc(item.id) + '"><label>Описание задания<textarea name="title" required rows="5" maxlength="5000">' + esc(item.title || '') + '</textarea><small class="muted">До 5 000 символов</small></label><label>Ссылка на материал<input name="attachmentUrl" type="url" maxlength="2048" value="' + esc(item.attachmentUrl || '') + '" placeholder="https://..."></label><label class="suggestion-file-picker">Добавить файлы<input name="newAttachments" type="file" multiple accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.rtf,.jpg,.jpeg,.png,.webp,.zip"></label>' + (state.uploadingSuggestionFiles === item.id ? '<p class="suggestion-upload-status" role="status"><span class="suggestion-upload-spinner"></span>Идёт загрузка файлов…</p>' : '') + fileRows + '<div class="actions"><button class="btn primary" type="submit">Сохранить изменения</button><button class="btn" type="button" data-edit-cancel>Отмена</button></div></form>'
        : '<div class="actions">' + (item.proposalType === 'edit' ? '<span class="muted">Предложение правок к существующему ДЗ</span>' : '<button class="btn" type="button" data-edit-suggestion="' + esc(item.id) + '">Изменить ДЗ</button>') + '<button class="btn primary" data-review="approve" data-id="' + esc(item.id) + '">' + (item.proposalType === 'edit' ? 'Принять правки' : 'Одобрить и опубликовать') + '</button><button class="btn danger" data-review="reject" data-id="' + esc(item.id) + '">Отклонить</button></div>';
      return '<article class="panel moderation-card" data-key="suggestion-' + esc(item.id) + '"><div class="meta"><span>' + esc(item.subject || 'Без предмета') + '</span><span>Предложено ' + esc(dateText(item.createdAt)) + '</span></div><div class="suggestion-author">Предложил(а): <strong>' + esc(authorName || 'Участник группы') + '</strong></div>' + (item.proposalType === 'edit' ? '<p class="eyebrow">ПРЕДЛОЖЕНИЕ ПРАВОК К СУЩЕСТВУЮЩЕМУ ДЗ</p><p class="muted">Текущая версия: ' + esc(item.originalTitle || '—') + '</p>' : '') + '<h2>' + esc(item.title) + '</h2>' + (item.attachments?.length ? '<div class="task-attachments">' + item.attachments.map((file,index) => '<button type="button" class="task-attachment-link" data-action="open-suggestion-attachment" data-suggestion-id="' + esc(item.id) + '" data-attachment-index="' + index + '"><span>' + esc(file.name || 'Файл ' + (index + 1)) + '</span>' + externalLinkIcon() + '</button>').join('') + '</div>' : '') + (item.attachmentUrl ? '<p><a class="task-attachment-link" href="' + esc(item.attachmentUrl) + '" target="_blank" rel="noopener noreferrer"><span>Открыть ссылку</span>' + externalLinkIcon() + '</a></p>' : '') + '<div class="meta"><span>Пара: ' + esc([weekdayNames[item.weekday] || '', dateText(item.lessonDate), item.lessonTime || ''].filter(Boolean).join(' · ')) + '</span></div>' + editor + '</article>';
    }).join('') + '</div>' : empty('Новых предложений нет', 'Когда студент предложит домашнее задание, оно появится здесь.')) +
    (reviewed.length ? '<section class="section"><h2>Рассмотренные предложения</h2><div class="history">' + reviewed.slice(0,8).map(item => '<div><span>' + esc(item.title) + '</span><span class="status ' + item.status + '">' + (item.status === 'approved' ? 'Опубликовано' : 'Отклонено') + '</span></div>').join('') + '</div></section>' : '');
}

const schedulePeriods = [
  { start: '08:30', end: '10:00', label: '1-я пара' },
  { start: '10:30', end: '12:00', label: '2-я пара' },
  { start: '13:00', end: '14:30', label: '3-я пара' },
  { start: '15:00', end: '16:30', label: '4-я пара' }
];

function timeToMinutes(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function closestPeriodIndex(value, field) {
  const minutes = timeToMinutes(value);
  if (minutes === null) return -1;
  let bestIndex = -1;
  let bestDistance = Infinity;
  schedulePeriods.forEach((period, index) => {
    const target = timeToMinutes(period[field]);
    const distance = Math.abs(target - minutes);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  });
  return bestDistance <= 12 ? bestIndex : -1;
}

function lessonStartIndex(lesson) {
  return closestPeriodIndex(lesson.startsAt, 'start');
}

function lessonSpan(lesson, startIndex) {
  const saved = Number(lesson.periodCount);
  if (Number.isInteger(saved) && saved >= 1 && saved <= 4) {
    return Math.min(saved, schedulePeriods.length - startIndex);
  }
  const endIndex = closestPeriodIndex(lesson.endsAt, 'end');
  if (endIndex >= startIndex) return Math.min(endIndex - startIndex + 1, schedulePeriods.length - startIndex);
  return 1;
}

function scheduleLessonCard(lesson, startIndex, span) {
  const periods = schedulePeriods.slice(startIndex, startIndex + span);
  const times = periods.map((period, index) =>
    '<span>' + period.start + '–' + period.end + (span > 1 ? ' · ' + period.label : '') + '</span>'
  ).join('');
  const selected = state.selectedScheduleLessonId === lesson.id;
  const homework = state.tasks.find(task => task.lessonId === lesson.id);
  const homeworkMarkup = homework
    ? '<div class="schedule-homework-preview"><span>ДЗ</span><strong>' + esc(homework.title || 'Задание опубликовано') + '</strong>' +
      (homework.description ? '<small>' + esc(homework.description) + '</small>' : '') + '</div>'
    : '<button type="button" class="schedule-homework-action" data-action="open-lesson-homework" data-id="' + esc(lesson.id) + '">' +
      (state.role === 'leader' ? 'Добавить ДЗ' : 'Предложить ДЗ') + '</button>';
  return '<article class="schedule-lesson ' + (lesson.lessonType === 'lecture' ? 'lecture-lesson' : 'seminar-lesson') + (span > 1 ? ' double-period' : '') + (selected ? ' selected-lesson' : '') +
    '" style="grid-row:span ' + span + '" data-schedule-lesson data-id="' + esc(lesson.id) +
    '" role="button" tabindex="0" aria-pressed="' + selected + '" aria-label="Показать задания: ' + esc(lesson.subject) + '">' +
    '<div class="schedule-times">' + times + '</div>' +
    '<strong>' + esc(lesson.subject) + '</strong>' +
     '<span class="schedule-lesson-type-label">' + (lesson.lessonType === 'seminar' ? 'Семинар' : 'Лекция') + '</span>' +
    (lesson.room ? '<small class="schedule-room">' + esc(lesson.room) + '</small>' : '') +
    (lesson.description ? '<p class="schedule-description">' + esc(lesson.description) + '</p>' : '') +
    homeworkMarkup +
    (state.role === 'leader' ? '<button type="button" class="lesson-delete" title="Удалить пару" aria-label="Удалить пару" data-action="delete-lesson" data-id="' + esc(lesson.id) + '">×</button>' : '') +
    '</article>';
}

function nextScheduleDayDate(weekNumber, weekday, lessons) {
  const now = new Date();
  const todayWeekday = ((now.getDay() + 6) % 7) + 1;
  let firstOffset = 0;
  if (todayWeekday === weekday) {
    const dayLessons = lessons.filter(item => Number(item.weekNumber) === weekNumber && Number(item.weekday) === weekday);
    const latestEnd = dayLessons.reduce((latest, item) => {
      const value = timeToMinutes(item.endsAt || item.startsAt);
      return value === null ? latest : Math.max(latest, value);
    }, -1);
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    if (latestEnd >= 0 && currentMinutes >= latestEnd) firstOffset = 1;
  }
  for (let offset = firstOffset; offset <= 21; offset++) {
    const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12);
    const candidateWeekday = ((candidate.getDay() + 6) % 7) + 1;
    if (candidateWeekday !== weekday) continue;
    const iso = localDateParts(candidate).iso;
    if (lessonWeekFor(iso) !== Number(weekNumber)) continue;
    return candidate.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  }
  return '';
}

function renderScheduleDay(weekNumber, weekday, todayInfo, tomorrowInfo) {
  const names = ['','Понедельник','Вторник','Среда','Четверг','Пятница','Суббота'];
  const lessons = state.lessons
    .filter(item => Number(item.weekNumber) === weekNumber && Number(item.weekday) === weekday)
    .map(item => ({ ...item, startIndex: lessonStartIndex(item) }))
    .sort((a,b) => a.startIndex - b.startIndex || String(a.startsAt).localeCompare(String(b.startsAt)));
  const occupied = new Set();
  const byStart = new Map();
  lessons.filter(item => item.startIndex >= 0).forEach(item => {
    if (!byStart.has(item.startIndex)) byStart.set(item.startIndex, []);
    byStart.get(item.startIndex).push(item);
  });

  const slotMarkup = [];
  for (let slot = 0; slot < schedulePeriods.length;) {
    const items = byStart.get(slot) || [];
    const available = items.filter(item => {
      const span = lessonSpan(item, slot);
      return !Array.from({length:span}, (_,offset)=>slot+offset).some(index=>occupied.has(index));
    });
    if (available.length) {
      available.forEach((item, index) => {
        const span = index === 0 && available.length === 1 ? lessonSpan(item, slot) : 1;
        slotMarkup.push(scheduleLessonCard(item, slot, span));
        for (let offset = 0; offset < span; offset++) occupied.add(slot + offset);
      });
      slot++;
      while (slot < schedulePeriods.length && occupied.has(slot)) slot++;
    } else {
      const period = schedulePeriods[slot];
      const editing = state.scheduleEditorSlot &&
        Number(state.scheduleEditorSlot.weekNumber) === weekNumber &&
        Number(state.scheduleEditorSlot.weekday) === weekday &&
        Number(state.scheduleEditorSlot.periodIndex) === slot;
      if (editing && state.role === 'leader') {
        const maxDuration = Math.min(3, schedulePeriods.length - slot);
        const durationOptions = Array.from({ length: maxDuration }, (_, index) =>
          '<option value="' + (index + 1) + '">' + (index === 0 ? 'Одна пара' : (index + 1) + ' пары подряд') + '</option>'
        ).join('');
        slotMarkup.push(
          '<div class="schedule-cell-editor">' +
            '<div class="schedule-cell-editor-top"><span>' + period.start + '–' + period.end + '</span><strong>Новая пара</strong></div>' +
            '<form id="lesson-form" class="schedule-inline-form">' +
              '<input type="hidden" name="weekNumber" value="' + weekNumber + '">' +
              '<input type="hidden" name="weekday" value="' + weekday + '">' +
              '<input type="hidden" name="startPeriod" value="' + slot + '">' +
              '<label>Предмет<input name="subject" required maxlength="120" placeholder="Название предмета"></label>' +
              '<div class="schedule-inline-options">' +
                '<label>Тип занятия<select name="lessonType"><option value="lecture">Лекция</option><option value="seminar">Семинар</option></select></label>' +
                '<label>Длительность<select name="periodCount">' + durationOptions + '</select></label>' +
              '</div>' +
              '<label>Аудитория<input name="room" maxlength="60" placeholder="Ауд."></label>' +
              '<div class="schedule-inline-actions"><button class="btn primary" type="submit">Сохранить</button><button class="btn ghost" type="button" data-action="cancel-lesson-cell">Отмена</button></div>' +
            '</form>' +
          '</div>'
        );
      } else {
        slotMarkup.push(
          '<div class="schedule-empty-slot' + (state.role === 'leader' ? ' schedule-addable' : '') + '">' +
            '<span>' + period.start + '–' + period.end + '</span><small>Свободно</small>' +
            (state.role === 'leader' ? '<button type="button" class="schedule-add-trigger" data-action="open-lesson-cell" data-week="' + weekNumber + '" data-day="' + weekday + '" data-period="' + slot + '">＋ Добавить пару</button>' : '') +
          '</div>'
        );
      }
      slot++;
    }
  }

  const outside = lessons.filter(item => item.startIndex < 0);
  const dateClass = todayInfo.weekNumber === weekNumber && todayInfo.weekday === weekday
    ? ' is-today'
    : (tomorrowInfo.weekNumber === weekNumber && tomorrowInfo.weekday === weekday ? ' is-tomorrow' : '');
  const badge = dateClass.includes('is-today') ? '<span class="day-badge today-badge">Сегодня</span>'
    : (dateClass.includes('is-tomorrow') ? '<span class="day-badge tomorrow-badge">Завтра</span>' : '');
  const scheduleDateLabel = nextScheduleDayDate(weekNumber, weekday, state.lessons);
  return '<article id="schedule-day-' + weekNumber + '-' + weekday + '" data-schedule-day="' + weekNumber + '-' + weekday + '" class="schedule-day' + dateClass + '">' +
    '<header class="schedule-day-header"><div class="schedule-day-heading"><strong>' + names[weekday] + '</strong>' +
    (scheduleDateLabel ? '<small class="schedule-day-date">' + esc(scheduleDateLabel) + '</small>' : '') +
    '</div>' + badge + '</header>' +
    '<div class="schedule-slots" style="grid-template-rows:repeat(' + schedulePeriods.length + ',minmax(0,1fr))">' + slotMarkup.join('') + '</div>' +
    (outside.length ? '<div class="schedule-unplaced">' + outside.map(item => scheduleLessonCard(item, 0, 1)).join('') + '</div>' : '') +
    '</article>';
}

function localDateParts(date) {
  return {
    iso: [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-'),
    weekday: ((date.getDay() + 6) % 7) + 1,
    label: date.toLocaleDateString('ru-RU', { weekday:'long', day:'numeric', month:'long' })
  };
}

function renderSchedule() {
  const todayDate = new Date();
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const todayInfo = { ...localDateParts(todayDate), weekNumber: lessonWeekFor(localDateParts(todayDate).iso) };
  const tomorrowInfo = { ...localDateParts(tomorrowDate), weekNumber: lessonWeekFor(localDateParts(tomorrowDate).iso) };
  const currentWeek = todayInfo.weekNumber;
  const nextWeek = currentWeek === 1 ? 2 : 1;
  const weekNames = {1:'Первая',2:'Вторая'};
  const weekSummary = '<div class="schedule-summary">' +
    '<article><small>ТЕКУЩАЯ УЧЕБНАЯ НЕДЕЛЯ</small><strong>' + weekNames[currentWeek] + '</strong></article>' +
    '<article><small>СЛЕДУЮЩАЯ УЧЕБНАЯ НЕДЕЛЯ</small><strong>' + weekNames[nextWeek] + '</strong></article>' +
    '<article class="date-highlight today-highlight schedule-jump" role="button" tabindex="0" data-jump-schedule-day="' + todayInfo.weekNumber + '-' + todayInfo.weekday + '" aria-label="Перейти к расписанию на сегодня"><small>СЕГОДНЯ · НАЖМИ, ЧТОБЫ ПЕРЕЙТИ</small><strong>' + esc(todayInfo.label) + '</strong></article>' +
    '<article class="date-highlight tomorrow-highlight schedule-jump" role="button" tabindex="0" data-jump-schedule-day="' + tomorrowInfo.weekNumber + '-' + tomorrowInfo.weekday + '" aria-label="Перейти к расписанию на завтра"><small>ЗАВТРА · НАЖМИ, ЧТОБЫ ПЕРЕЙТИ</small><strong>' + esc(tomorrowInfo.label) + '</strong></article>' +
    '</div>';
  const weeks = [1,2].map(week => '<section class="schedule-week"><div class="schedule-week-title"><p class="eyebrow">' + weekNames[week] + ' УЧЕБНАЯ НЕДЕЛЯ</p></div><div class="schedule-grid">' +
    [1,2,3,4,5,6].map(day => renderScheduleDay(week, day, todayInfo, tomorrowInfo)).join('') +
    '</div></section>').join('');
  const hint = state.role === 'leader'
    ? 'Нажми на пару, чтобы увидеть связанные с ней задания. Для добавления занятия наведи курсор на свободную ячейку.'
    : 'Нажми на пару, чтобы увидеть домашние задания именно к этому занятию.';
  return heading('УЧЕБНЫЙ ПРОЦЕСС', 'Расписание и домашние задания', hint) +
    renderCurrentLessonBanner(true) + weekSummary + weeks + renderHomeworkPanel();
}

function lessonWeekFor(date) {
  const [sy,sm,sd] = (state.group.studyCycleStart || today()).split('-').map(Number);
  const [y,m,d] = date.split('-').map(Number);
  const start = Date.UTC(sy,sm-1,sd);
  const target = Date.UTC(y,m-1,d);
  const weeks = Math.floor((target - start) / 604800000);
  return ((weeks % 2) + 2) % 2 + 1;
}

function nextLessonDate(lesson) {
  const now = new Date();
  const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const currentWeekday = ((candidate.getDay() + 6) % 7) + 1;
  const targetWeekday = Number(lesson.weekday);
  const daysAhead = (targetWeekday - currentWeekday + 7) % 7;
  candidate.setDate(candidate.getDate() + daysAhead);

  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const lessonMinutes = timeToMinutes(lesson.startsAt);
  if (daysAhead === 0 && lessonMinutes !== null && currentMinutes >= lessonMinutes) {
    candidate.setDate(candidate.getDate() + 7);
  }

  const toISO = value => [
    value.getFullYear(),
    String(value.getMonth() + 1).padStart(2, '0'),
    String(value.getDate()).padStart(2, '0')
  ].join('-');
  if (lessonWeekFor(toISO(candidate)) !== Number(lesson.weekNumber)) {
    candidate.setDate(candidate.getDate() + 7);
  }
  return toISO(candidate);
}

function attendanceParts(lesson) {
  const startIndex = lessonStartIndex(lesson);
  const span = startIndex >= 0 ? lessonSpan(lesson, startIndex) : 1;
  if (span <= 1 || startIndex < 0) {
    return [{ partKey: null, label: '', startsAt: lesson.startsAt || '', endsAt: lesson.endsAt || '' }];
  }
  return schedulePeriods.slice(startIndex, startIndex + span).map((period, index) => ({
    partKey: 'part' + (index + 1),
    label: (index + 1) + '-я часть',
    startsAt: period.start,
    endsAt: period.end
  }));
}

function attendancePartMatches(item, partKey) {
  if (!partKey) return !item.partKey;
  // Old one-entry attendance is used as a baseline for both parts until a
  // student or leader records a part-specific value.
  return item.partKey === partKey || !item.partKey;
}

function attendanceItemForPart(items, lessonId, personId, partKey, personField) {
  const candidates = items.filter(item =>
    item.lessonId === lessonId &&
    item.lessonDate === state.attendanceDate &&
    item[personField] === personId
  );
  if (partKey) {
    return candidates.find(item => item.partKey === partKey) ||
      candidates.find(item => !item.partKey) || null;
  }
  return candidates.find(item => !item.partKey) || null;
}

function attendanceMapForPart(items, lessonId, partKey, personField) {
  const map = new Map();
  items.filter(item =>
    item.lessonId === lessonId &&
    item.lessonDate === state.attendanceDate &&
    attendancePartMatches(item, partKey)
  ).forEach(item => {
    const personId = item[personField];
    if (!map.has(personId) || (partKey && item.partKey === partKey)) {
      map.set(personId, item);
    }
  });
  return map;
}

function attendanceDocumentId(lessonId, personId, partKey) {
  return partKey
    ? lessonId + '_' + state.attendanceDate + '_' + partKey + '_' + personId
    : lessonId + '_' + state.attendanceDate + '_' + personId;
}

function attendanceResponseLabel(response) {
  if (response === 'will_attend') return '<span class="attendance-response will-attend">Будет на паре</span>';
  if (response === 'will_miss') return '<span class="attendance-response will-miss">Не будет</span>';
  return '<span class="attendance-response no-response">Нет ответа</span>';
}

function attendanceStatusLabel(status) {
  return ({ present: 'Был', absent: 'Неуваж.', excused: 'Уваж.', late: 'Опоздал' })[status] || 'Не отмечен';
}

function renderAttendanceRoster(lesson, partKey = null) {
  const parts = attendanceParts(lesson);
  const part = parts.find(item => item.partKey === partKey) || parts[0];
  partKey = part?.partKey ?? null;
  const members = state.groupMembers
    .filter(member => !isAttendanceExcludedMember(member))
    .slice().sort((a,b) =>
      String(a.displayName || a.fullName || a.username || '').localeCompare(
        String(b.displayName || b.fullName || b.username || ''), 'ru', { sensitivity: 'base' }
      )
    );
  const responses = attendanceMapForPart(state.attendance, lesson.id, partKey, 'userId');
  const records = attendanceMapForPart(state.attendanceRecords, lesson.id, partKey, 'studentId');
  const missed = members.filter(member => responses.get(member.id || member.userId)?.response === 'will_miss');
  const counts = {
    present: members.filter(member => records.get(member.id)?.status === 'present').length,
    absent: members.filter(member => records.get(member.id)?.status === 'absent').length,
    excused: members.filter(member => records.get(member.id)?.status === 'excused').length
  };
  const partAttribute = partKey ? ' data-part-key="' + esc(partKey) + '"' : '';
  const bulkButton = members.length
    ? '<button class="attendance-bulk-present" type="button" data-action="mark-all-present" data-lesson="' + esc(lesson.id) + '"' + partAttribute + '>Всем поставить «Был» (' + members.length + ')</button>' +
      (missed.length
        ? '<button class="attendance-bulk-excuse" type="button" data-action="excuse-all-missed" data-lesson="' + esc(lesson.id) + '"' + partAttribute + '>Поставить «Уваж.» всем, кто ответил «Не буду» (' + missed.length + ')</button>'
        : '')
    : '';
  const rows = members.map(member => {
    const userId = member.id || member.userId;
    const name = member.displayName || member.fullName || member.username || 'Участник';
    const response = responses.get(userId)?.response || '';
    const officialStatus = records.get(userId)?.status || '';
    const isLeaderSelf = state.role === 'leader' && userId === state.user.uid;
    // Other students' replies can suggest a provisional mark. For the leader,
    // only the official side-button mark is shown; an old self-reply is ignored.
    const suggestedStatus = isLeaderSelf ? ''
      : (response === 'will_attend' ? 'present' : (response === 'will_miss' ? 'absent' : ''));
    const role = member.role === 'leader' ? '<span class="roster-role">Староста</span>' : '';
    // For the leader only, the official journal button is also their own
    // attendance answer. Display it in the same wording as student replies.
    const leaderSelfResponse = isLeaderSelf
      ? (['present', 'late'].includes(officialStatus) ? 'will_attend'
        : (['absent', 'excused'].includes(officialStatus) ? 'will_miss' : ''))
      : '';
    const displayResponse = response || leaderSelfResponse;
    const responseText = displayResponse === 'will_attend' ? 'Ответ: будет на этой части'
      : (displayResponse === 'will_miss' ? 'Ответ: не будет на этой части · причину обсудить со старостой' : 'Ответ: пока не дан');
    const responseClass = displayResponse === 'will_attend' ? ' positive' : (displayResponse === 'will_miss' ? ' negative' : '');
    const lateNote = officialStatus === 'late' ? '<span class="roster-late-note">Последняя отметка: опоздал</span>' : '';
    const mark = (value, label, cls) => {
      const isOfficial = officialStatus === value;
      const isSuggested = !officialStatus && suggestedStatus === value;
      return '<button type="button" class="attendance-mark ' + cls +
      (isOfficial ? ' active' : (isSuggested ? ' suggested' : '')) +
      '" data-official-status="' + value + '" data-student="' + esc(userId) +
      '" data-lesson="' + esc(lesson.id) + '"' + partAttribute +
      ' aria-pressed="' + (isOfficial || isSuggested) + '"' +
      (isSuggested ? ' title="Предварительно по ответу студента; подтвердите отметку"' : '') +
      '>' + label + '</button>';
    };
    return '<article data-key="attendance-person-' + esc(userId) + '-' + esc(partKey || 'whole') + '" class="attendance-person-row"><div class="attendance-person-info"><strong>' + esc(name) + '</strong>' + role +
      '<small class="attendance-person-response' + responseClass + '">' + responseText + '</small>' + lateNote + '</div>' +
      '<div class="attendance-mark-buttons">' +
      mark('present', 'Был', 'mark-present') +
      mark('absent', 'Неуваж.', 'mark-absent') +
      mark('excused', 'Уваж.', 'mark-excused') +
      '</div></article>';
  }).join('');

  const partSelector = parts.length > 1
    ? '<div class="attendance-part-selector">' + parts.map(item =>
        '<button type="button" class="attendance-part-tab' + (item.partKey === partKey ? ' active' : '') +
        '" data-attendance-part="' + esc(item.partKey) + '" data-lesson="' + esc(lesson.id) + '">' +
        '<strong>' + esc(item.label) + '</strong><small>' + esc(item.startsAt + '–' + item.endsAt) + '</small></button>'
      ).join('') + '</div>'
    : '';
  const partHeading = parts.length > 1
    ? '<p class="muted">' + esc(part.label + ' · ' + part.startsAt + '–' + part.endsAt) + ' · ' + esc(dateText(state.attendanceDate)) + '</p>'
    : '<p class="muted">' + esc(lesson.startsAt || '') + (lesson.endsAt ? '–' + esc(lesson.endsAt) : '') + ' · ' + esc(dateText(state.attendanceDate)) + '</p>';

  return '<section class="attendance-register"><div class="attendance-register-head"><div><p class="eyebrow">ОФИЦИАЛЬНЫЙ ЖУРНАЛ</p><h2>' + esc(lesson.subject) + '</h2>' + partHeading + '</div>' +
    '<div class="attendance-register-count">' + members.length + ' чел.</div></div>' +
    partSelector +
    '<div class="attendance-register-summary"><span>Был: <b>' + counts.present + '</b></span><span>Неуваж.: <b>' + counts.absent + '</b></span><span>Уваж.: <b>' + counts.excused + '</b></span></div>' +
    (bulkButton ? '<div class="attendance-bulk-row">' + bulkButton + '</div>' : '') +
    (rows ? '<div class="attendance-roster">' + rows + '</div>' : empty('В группе пока нет участников', 'Когда студенты вступят в группу, они появятся здесь.')) +
    '<p class="muted small attendance-register-footnote">Предварительный ответ оставляет студент отдельно по каждой части. Кнопки справа — официальная отметка старосты для выбранной части пары.</p></section>';
}

function renderStudentAttendance(lessons, date) {
  const profileName = displayFullName(state.profile);
  const [year, month, day] = date.split('-').map(Number);
  const dateObj = new Date(year, month - 1, day, 12);
  const dateLabel = dateObj.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  const weekdayLabel = dateObj.toLocaleDateString('ru-RU', { weekday: 'long' });
  const entries = lessons.flatMap(lesson =>
    attendanceParts(lesson).map(part => ({ lesson, part }))
  );
  const responseFor = (lesson, partKey) =>
    attendanceItemForPart(state.attendance, lesson.id, state.user.uid, partKey, 'userId')?.response || '';
  const attendedCount = entries.filter(item => responseFor(item.lesson, item.part.partKey) === 'will_attend').length;
  const missedCount = entries.filter(item => responseFor(item.lesson, item.part.partKey) === 'will_miss').length;
  const allAttend = entries.length > 0 && attendedCount === entries.length;
  const allMiss = entries.length > 0 && missedCount === entries.length;
  const quick = entries.length
    ? '<div class="attendance-all-actions">' +
      '<button type="button" class="attendance-all-button' + (allAttend ? ' active' : '') + '" data-attendance-all="will_attend">Буду на всех парах</button>' +
      '<button type="button" class="attendance-all-button' + (allMiss ? ' active' : '') + '" data-attendance-all="will_miss">Не буду на всех парах</button>' +
      '</div>' : '';
  const cards = lessons.map((lesson,index) => {
    const parts = attendanceParts(lesson);
    const double = parts.length > 1;
    const partCards = parts.map(part => {
      const response = responseFor(lesson, part.partKey);
      const partTitle = double
        ? '<div class="attendance-subpart-heading"><strong>' + esc(part.label) + '</strong><span>' + esc(part.startsAt + '–' + part.endsAt) + '</span></div>'
        : '';
      const partAttribute = part.partKey ? ' data-part-key="' + esc(part.partKey) + '"' : '';
      return '<div class="attendance-subpart' + (double ? ' is-split' : '') + '">' + partTitle +
        '<div class="student-attendance-lesson-actions">' +
        '<button type="button" class="attendance-choice' + (response === 'will_attend' ? ' active attend' : '') + '" data-attendance="will_attend" data-lesson="' + esc(lesson.id) + '"' + partAttribute + '>Буду</button>' +
        '<button type="button" class="attendance-choice' + (response === 'will_miss' ? ' active miss' : '') + '" data-attendance="will_miss" data-lesson="' + esc(lesson.id) + '"' + partAttribute + '>Не буду</button>' +
        '</div>' +
        (double && response ? '<div class="attendance-subpart-response">' + attendanceResponseLabel(response) + '</div>' : '') +
        '</div>';
    }).join('');
    return '<article data-key="student-attendance-' + esc(lesson.id) + '" class="student-attendance-lesson' + (double ? ' has-split-parts' : '') + '"><div class="student-attendance-lesson-title"><div>' +
      '<small>' + (index + 1) + ' пара · ' + esc(lesson.startsAt || '') + (lesson.endsAt ? '–' + esc(lesson.endsAt) : '') + '</small>' +
      '<h2>' + esc(lesson.subject) + '</h2>' + (lesson.room ? '<p>' + esc(lesson.room) + '</p>' : '') +
      '</div>' + (!double && parts.length ? attendanceResponseLabel(responseFor(lesson, null)) : '') + '</div>' +
      '<div class="attendance-subparts">' + partCards + '</div></article>';
  }).join('');
  return '<section class="student-attendance-page"><header class="student-attendance-header"><div><h1>' + esc(profileName) + '</h1><p>' + esc(dateLabel) + ', ' + esc(weekdayLabel) + '</p></div>' +
    '<div class="student-attendance-date"><span>Отметки доступны только в день занятий</span></div></header>' +
    '<p class="student-attendance-caption">Отметь, будешь ли ты на занятиях. У двойной пары можно ответить отдельно по каждой части. Староста увидит твои ответы.</p>' + quick +
    (lessons.length ? '<div class="student-attendance-lessons">' + cards + '</div>' : empty('На эту дату пар нет', 'Выбери другую дату или проверь расписание группы.')) +
    '</section>';
}

function renderAttendanceReportToolbar() {
  return '<section class="attendance-report-toolbar"><div><p class="eyebrow">ЭКСПОРТ ОТЧЁТА</p><strong>Месячная ведомость посещаемости</strong><p class="muted">В Excel попадут только официальные отметки старосты — ответы студентов не учитываются.</p></div>' +
    '<div class="attendance-report-controls"><label>Месяц<input type="month" id="attendance-report-month" value="' + today().slice(0, 7) + '"></label>' +
    '<button type="button" class="btn primary" data-action="export-attendance-report">Скачать Excel</button></div></section>';
}

async function exportAttendanceReport(month) {
  if (state.role !== 'leader') return;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) {
    notify('Выбери месяц для отчёта.', 'error');
    return;
  }

  const [year, monthNumber] = month.split('-').map(Number);
  const lastDay = new Date(year, monthNumber, 0).getDate();
  const fromDate = month + '-01';
  const toDate = month + '-' + String(lastDay).padStart(2, '0');

  setBusy(true);
  try {
    const [recordsSnapshot, responsesSnapshot, archivedLessonsSnapshot] = await Promise.all([
      getDocs(query(
        collection(db, 'groups', state.group.id, 'attendanceRecords'),
        where('lessonDate', '>=', fromDate),
        where('lessonDate', '<=', toDate)
      )),
      getDocs(query(
        collection(db, 'groups', state.group.id, 'attendanceResponses'),
        where('lessonDate', '>=', fromDate),
        where('lessonDate', '<=', toDate)
      )),
      getDocs(collection(db, 'groups', state.group.id, 'archivedLessons'))
    ]);
    const officialRecords = recordsSnapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    const studentResponses = responsesSnapshot.docs
      .map(item => ({ id: item.id, ...item.data() }))
      .filter(item => ['will_attend', 'will_miss'].includes(item.response))
      .map(item => ({
        id: item.id,
        studentId: item.userId,
        lessonId: item.lessonId,
        lessonDate: item.lessonDate,
        ...(item.partKey ? { partKey: item.partKey } : {}),
        status: item.response === 'will_attend' ? 'present' : 'absent',
        source: 'student_response'
      }));
    // Student replies provide the default attendance. Official leader
    // journal records override the reply for the same student and lesson part.
    const reportRecords = [...studentResponses, ...officialRecords];

    const result = await downloadAttendanceReport({
      month,
      groupName: state.group.name || 'Учебная группа',
      leaderName: displayFullName(state.profile),
      members: state.groupMembers.filter(member =>
        (member.id || member.userId) !== '5394ec65-4ea6-4e32-b08b-0f4471d0b8fd'
      ),
      lessons: [
        ...state.lessons,
        ...archivedLessonsSnapshot.docs.map(item => {
          const archived = item.data();
          return { ...archived, id: archived.lessonId || item.id };
        }).filter(archived => !state.lessons.some(lesson => lesson.id === archived.id))
      ],
      records: reportRecords,
      specialty: state.group.specialty || '',
      course: state.group.course || ''
    });

    const monthLabel = new Date(year, monthNumber - 1, 1, 12)
      .toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
    notify(
      result.eventCount
        ? 'Отчёт за ' + monthLabel + ' скачан. Учтено официальных пропусков: ' + result.eventCount + '.'
        : 'Отчёт за ' + monthLabel + ' скачан. Официальных пропусков за этот месяц пока нет.',
      'success'
    );
  } catch (error) {
    console.error('STUDIUM attendance report:', error);
    notify(error.message || 'Не удалось сформировать Excel-отчёт.', 'error');
  } finally {
    setBusy(false);
  }
}

function renderAttendance() {
  const date = state.role === 'leader' ? state.attendanceDate : today();
  if (state.role !== 'leader') state.attendanceDate = date;
  const [y,m,d] = date.split('-').map(Number);
  const weekday = ((new Date(Date.UTC(y,m-1,d)).getUTCDay()+6)%7)+1;
  const week = lessonWeekFor(date);
  const lessons = state.lessons.filter(item => Number(item.weekday) === weekday && Number(item.weekNumber) === week)
    .sort((a,b) => String(a.startsAt).localeCompare(String(b.startsAt)));

  if (state.role !== 'leader') {
    return renderStudentAttendance(lessons, date);
  }

  const selected = lessons.find(item => item.id === state.selectedAttendanceLessonId) || null;
  const attendanceMembers = state.groupMembers.filter(member => !isAttendanceExcludedMember(member));
  const cards = lessons.map((lesson,index) => {
    const parts = attendanceParts(lesson);
    const partSummaries = parts.map(part => {
      const resolved = attendanceMembers.map(member => {
        const memberId = member.id || member.userId;
        const response = attendanceItemForPart(state.attendance, lesson.id, memberId, part.partKey, 'userId');
        const official = attendanceItemForPart(state.attendanceRecords, lesson.id, memberId, part.partKey, 'studentId');
        return { response, official, isLeaderSelf: memberId === state.user.uid };
      });
      // For students, count their own "Буду / Не буду" replies.
      // For the leader's own row, use the official journal mark if no self-reply exists.
      const leaderMarkCountsAsPresent = item =>
        state.role === 'leader' && item.isLeaderSelf && !item.response && item.official?.status === 'present';
      const leaderMarkCountsAsMissing = item =>
        state.role === 'leader' && item.isLeaderSelf && !item.response &&
        ['absent', 'excused'].includes(item.official?.status);
      const attending = resolved.filter(item =>
        item.response?.response === 'will_attend' || leaderMarkCountsAsPresent(item)
      ).length;
      const missing = resolved.filter(item =>
        item.response?.response === 'will_miss' || leaderMarkCountsAsMissing(item)
      ).length;
      const answered = resolved.filter(item =>
        item.response || (state.role === 'leader' && item.isLeaderSelf && item.official?.status)
      ).length;
      return parts.length > 1
        ? '<small>' + esc(part.label) + ': будут ' + attending + ' · не будут ' + missing + ' · отметились ' + answered + '</small>'
        : '<small>Будут: ' + attending + ' · Не будут: ' + missing + ' · Отметились: ' + answered + '</small>';
    }).join('');
    return '<button type="button" class="attendance-lesson-card' + (selected?.id === lesson.id ? ' selected' : '') +
      '" data-attendance-lesson="' + esc(lesson.id) + '"><span>' + (index + 1) + ' пара · ' +
      esc(lesson.startsAt || '') + (lesson.endsAt ? '–' + esc(lesson.endsAt) : '') +
      '</span><strong>' + esc(lesson.subject) + '</strong>' +
      partSummaries + '</button>';
  }).join('');
  const [year,month,day] = date.split('-').map(Number);
  const dateLabel = new Date(year,month-1,day,12).toLocaleDateString('ru-RU',{day:'numeric',month:'long',weekday:'long'});
  const selectedParts = selected ? attendanceParts(selected) : [];
  const selectedPartKey = selectedParts.length > 1
    ? (selectedParts.some(part => part.partKey === state.selectedAttendancePartKey)
        ? state.selectedAttendancePartKey
        : selectedParts[0].partKey)
    : null;
  return heading('ПОСЕЩАЕМОСТЬ', 'Журнал старосты', 'Выбери пару и отмечай посещаемость по списку группы.') +
    renderAttendanceReportToolbar() +
    '<section class="attendance-calendar-panel"><div class="attendance-calendar-heading"><div><p class="eyebrow">КАЛЕНДАРЬ ПОСЕЩАЕМОСТИ</p><strong>Выбери дату занятий</strong></div><label class="attendance-calendar-date">Дата<input type="date" id="attendance-date" value="' + date + '"></label></div><span class="attendance-calendar-caption">' + esc(dateLabel) + ' · ' + (week === 1 ? 'Первая' : 'Вторая') + ' учебная неделя</span></section>' +
    (lessons.length ? '<div class="attendance-lesson-grid">' + cards + '</div>' : empty('На эту дату пар нет', 'Выбери другую дату или проверь расписание группы.')) +
    (selected ? renderAttendanceRoster(selected, selectedPartKey) : (lessons.length ? '<p class="muted small attendance-pick-hint">Нажми на пару выше — откроется список группы по алфавиту.</p>' : ''));
}

async function saveAttendance(lessonId, response, partKey = null) {
  if (state.attendanceDate !== today()) {
    notify('Отмечаться можно только в день проведения пары.', 'error');
    return;
  }
  setBusy(true);
  try {
    const { error } = await supabase.rpc('save_my_attendance_response', {
      p_group_id: state.group.id,
      p_lesson_id: lessonId,
      p_lesson_date: state.attendanceDate,
      p_part_key: partKey || '',
      p_response: response
    });
    if (error) throw error;

    // Update the local view immediately after the server confirms the write.
    // Keep the same ID format used by attendanceDocumentId() and the register.
    const responseId = attendanceDocumentId(lessonId, state.user.uid, partKey);
    const savedResponse = {
      id: responseId,
      lessonId,
      userId: state.user.uid,
      lessonDate: state.attendanceDate,
      ...(partKey ? { partKey } : {}),
      response,
      updatedAt: new Date().toISOString()
    };
    state.attendance = [
      ...state.attendance.filter(item => item.id !== responseId),
      savedResponse
    ];
    refreshActiveTab();

    // Refresh from Supabase as a consistency check; the confirmed local state
    // remains visible even if a subsequent read is delayed.
    try {
      // Drop the cached attendance query before reloading; otherwise the
      // previous snapshot can overwrite the freshly saved response in the UI.
      state.collectionCache.delete('attendance:' + state.attendanceDate + ':' + (state.role === 'leader' ? 'leader' : state.user.uid));
      await loadWorkspace();
      refreshActiveTab();
    } catch (refreshError) {
      console.error('STUDIUM attendance refresh failed:', refreshError);
    }
    notify(response === 'will_attend' ? 'Ответ сохранён: будешь на занятии.' : 'Ответ сохранён: не будешь на занятии.', 'success');
  } catch (error) {
    console.error('STUDIUM attendance response save failed:', error);
    notify(error.message || 'Не удалось сохранить ответ.', 'error');
  } finally {
    setBusy(false);
  }
}

async function saveAttendanceForAll(response) {
  if (state.role === 'leader') return;
  const [y,m,d] = state.attendanceDate.split('-').map(Number);
  const weekday = ((new Date(Date.UTC(y,m-1,d)).getUTCDay()+6)%7)+1;
  const week = lessonWeekFor(state.attendanceDate);
  const lessons = state.lessons.filter(item => Number(item.weekday) === weekday && Number(item.weekNumber) === week);
  const entries = lessons.flatMap(lesson =>
    attendanceParts(lesson).map(part => ({ lesson, part }))
  );
  if (!entries.length) return notify('На эту дату пар нет.');
  setBusy(true);
  try {
    const results = await Promise.all(entries.map(({lesson,part}) =>
      supabase.rpc('save_my_attendance_response', {
        p_group_id: state.group.id,
        p_lesson_id: lesson.id,
        p_lesson_date: state.attendanceDate,
        p_part_key: part.partKey || '',
        p_response: response
      })
    ));
    const failed = results.find(result => result.error);
    if (failed?.error) throw failed.error;

    const savedAt = new Date().toISOString();
    const savedRows = entries.map(({lesson,part}) => {
      const id = attendanceDocumentId(lesson.id, state.user.uid, part.partKey);
      return {
        id,
        lessonId: lesson.id,
        userId: state.user.uid,
        lessonDate: state.attendanceDate,
        ...(part.partKey ? { partKey: part.partKey } : {}),
        response,
        updatedAt: savedAt
      };
    });
    const savedIds = new Set(savedRows.map(item => item.id));
    state.attendance = [
      ...state.attendance.filter(item => !savedIds.has(item.id)),
      ...savedRows
    ];
    refreshActiveTab();

    try {
      state.collectionCache.delete('attendance:' + state.attendanceDate + ':' + (state.role === 'leader' ? 'leader' : state.user.uid));
      await loadWorkspace();
      refreshActiveTab();
    } catch (refreshError) {
      console.error('STUDIUM bulk attendance refresh failed:', refreshError);
    }
    notify(response === 'will_attend'
      ? 'Ответ сохранён для всех пар и частей.'
      : 'Ответ сохранён для всех пар и частей.');
  } catch (error) {
    console.error('STUDIUM bulk attendance response save failed:', error);
    notify(error.message || 'Не удалось сохранить ответы на все пары.', 'error');
  } finally {
    setBusy(false);
  }
}

function attendanceRecordRef(lessonId, studentId, partKey = null) {
  const recordId = attendanceDocumentId(lessonId, studentId, partKey);
  return doc(db, 'groups', state.group.id, 'attendanceRecords', recordId);
}

function applyLocalAttendanceRecord(studentId, lessonId, status, partKey = null) {
  const matches = item => item.studentId === studentId && item.lessonId === lessonId &&
    String(item.partKey || '') === String(partKey || '');
  state.attendanceRecords = state.attendanceRecords.filter(item => !matches(item));
  if (status) state.attendanceRecords.push({
    id: attendanceDocumentId(lessonId, studentId, partKey),
    studentId, lessonId, lessonDate: state.attendanceDate, ...(partKey ? { partKey } : {}),
    status, reason: status === 'excused' ? 'Уважительная причина — предварительный ответ «Не буду»' : '',
    source: 'leader', markedBy: state.user.uid, updatedAt: new Date().toISOString()
  });
}

async function saveOfficialAttendance(studentId, lessonId, status, partKey = null) {
  if (state.role !== 'leader') return;
  const ref = attendanceRecordRef(lessonId, studentId, partKey);
  setBusy(true);
  try {
    if (!status) {
      await deleteDoc(ref);
      notify('Официальная отметка очищена.', 'success');
    } else {
      await setDoc(ref, {
        studentId,
        lessonId,
        lessonDate: state.attendanceDate,
        ...(partKey ? { partKey } : {}),
        status,
        reason: '',
        source: 'leader',
        markedBy: state.user.uid,
        markedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      }, { merge: true });
      notify('Отметка посещаемости сохранена.', 'success');
    }
    applyLocalAttendanceRecord(studentId, lessonId, status, partKey);
    refreshActiveTab();
  } catch (error) {
    notify(error.message || 'Не удалось сохранить официальную отметку.', 'error');
  } finally {
    setBusy(false);
  }
}

async function markAllPresent(lessonId, partKey = null) {
  if (state.role !== 'leader') return;
  const members = (state.groupMembers || []).filter(member => !isAttendanceExcludedMember(member));
  if (!members.length) {
    notify('В группе пока нет участников.');
    return;
  }

  setBusy(true);
  try {
    for (let offset = 0; offset < members.length; offset += 450) {
      const batch = writeBatch(db);
      members.slice(offset, offset + 450).forEach(member => {
        const studentId = member.id || member.userId;
        batch.set(attendanceRecordRef(lessonId, studentId, partKey), {
          studentId,
          lessonId,
          lessonDate: state.attendanceDate,
          ...(partKey ? { partKey } : {}),
          status: 'present',
          reason: '',
          source: 'leader',
          markedBy: state.user.uid,
          markedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        }, { merge: true });
      });
      await batch.commit();
    }
    members.forEach(member => applyLocalAttendanceRecord(member.id || member.userId, lessonId, 'present', partKey));
    notify('Всем ' + members.length + ' участникам выставлена отметка «Был».', 'success');
    refreshActiveTab();
  } catch (error) {
    notify(error.message || 'Не удалось отметить всех присутствующими.', 'error');
  } finally {
    setBusy(false);
  }
}

async function excuseMissedStudents(lessonId, onlyStudentId = null, partKey = null) {
  if (state.role !== 'leader') return;
  const missing = state.groupMembers
    .filter(member => !isAttendanceExcludedMember(member))
    .map(member => {
      const userId = member.id || member.userId;
      const response = attendanceItemForPart(state.attendance, lessonId, userId, partKey, 'userId');
      return response?.response === 'will_miss' && (!onlyStudentId || userId === onlyStudentId)
        ? { userId }
        : null;
    })
    .filter(Boolean);
  if (!missing.length) {
    notify('Нет студентов с ответом «Не буду» на выбранную часть.');
    return;
  }
  // Apply the official excuse mark immediately; the leader can change it later.
  setBusy(true);
  try {
    for (let offset = 0; offset < missing.length; offset += 450) {
      const batch = writeBatch(db);
      missing.slice(offset, offset + 450).forEach(item => {
        batch.set(attendanceRecordRef(lessonId, item.userId, partKey), {
          studentId: item.userId,
          lessonId,
          lessonDate: state.attendanceDate,
          ...(partKey ? { partKey } : {}),
          status: 'excused',
          reason: 'Уважительная причина — предварительный ответ «Не буду»',
          source: 'leader',
          markedBy: state.user.uid,
          markedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        }, { merge: true });
      });
      await batch.commit();
    }
    missing.forEach(item => applyLocalAttendanceRecord(item.userId, lessonId, 'excused', partKey));
    notify('Уважительная причина отмечена.', 'success');
    refreshActiveTab();
  } catch (error) {
    notify(error.message || 'Не удалось обновить посещаемость.', 'error');
  } finally {
    setBusy(false);
  }
}

async function saveTaskEdits(form) {
  if (state.role !== 'leader') return;
  const taskId = form.dataset.taskEdit;
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) return notify('Задание не найдено.', 'error');
  const values = new FormData(form);
  const title = String(values.get('title') || '').trim();
  const rawUrl = String(values.get('attachmentUrl') || '').trim();
  if (!title) return notify('Укажи описание домашнего задания.', 'error');
  if (title.length > 5000) return notify('Описание не должно превышать 5 000 символов.', 'error');
  let attachmentUrl = '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error();
      attachmentUrl = parsed.href;
    } catch { return notify('Укажи корректную ссылку с https:// или http://.', 'error'); }
  }
  const editFiles = state.editingTaskFiles;
  if (editFiles.existing.length + editFiles.added.length > 10) return notify('Можно прикрепить не более 10 файлов.', 'error');
  if (editFiles.added.some(file => file.size > 20 * 1024 * 1024)) return notify('Размер каждого файла не должен превышать 20 МБ.', 'error');
  const uploadedPaths = [];
  setBusy(true);
  try {
    const attachments = editFiles.existing.map(({ originalIndex, ...file }) => file);
    for (const file of editFiles.added) {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storagePath = state.group.id + '/homework/' + taskId + '/' + crypto.randomUUID() + '_' + safeName;
      const { error } = await supabase.storage.from('group-materials').upload(storagePath, file, {
        contentType: file.type || 'application/octet-stream', upsert: false
      });
      if (error) throw error;
      uploadedPaths.push(storagePath);
      attachments.push({ name: file.name, size: file.size, contentType: file.type || 'application/octet-stream', storagePath });
    }
    await updateDoc(groupDocument('tasks', taskId), { title, attachmentUrl, attachments, updatedAt: serverTimestamp() });
    const kept = new Set(attachments.map(file => file.storagePath).filter(Boolean));
    const removedPaths = (task.attachments || []).map(file => file.storagePath).filter(path => path && !kept.has(path));
    if (removedPaths.length) {
      const { error } = await supabase.storage.from('group-materials').remove(removedPaths);
      if (error) notify('Изменения сохранены, но часть удалённых файлов осталась в хранилище.', 'error');
    }
    state.tasks = state.tasks.map(item => item.id === taskId ? { ...item, title, attachmentUrl, attachments } : item);
    state.collectionCache.delete('tasks');
    state.editingTaskId = null;
    state.editingTaskFilesFor = null;
    state.editingTaskFiles = { existing: [], added: [] };
    notify('Домашнее задание и файлы обновлены.', 'success');
    refreshActiveTab();
  } catch (error) {
    if (uploadedPaths.length) await supabase.storage.from('group-materials').remove(uploadedPaths).catch(() => {});
    notify(error.message || 'Не удалось сохранить домашнее задание.', 'error');
  } finally {
    setBusy(false);
  }
}

async function deleteTask(taskId, options = {}) {
  if (state.role !== 'leader') return;
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) {
    notify('Задание не найдено или уже удалено.', 'error');
    return;
  }

  setBusy(true);
  try {
    // Remove uploaded attachments (documents and photos) from Supabase Storage.
    // External attachmentUrl links are not files owned by this application.
    const storagePaths = [...new Set(
      (task.attachments || [])
        .map(file => file?.storagePath)
        .filter(path => typeof path === 'string' && path.trim())
    )];

    if (storagePaths.length) {
      const { error: storageError } = await supabase.storage
        .from('group-materials')
        .remove(storagePaths);
      if (storageError) throw new Error(
        'Не удалось удалить прикреплённые файлы. Домашнее задание оставлено без изменений: ' +
        (storageError.message || 'ошибка хранилища')
      );
    }

    const progressSnapshot = await getDocs(query(
      collection(db, 'groups', state.group.id, 'taskProgress'),
      where('taskId', '==', taskId)
    ));

    for (let offset = 0; offset < progressSnapshot.docs.length; offset += 450) {
      const batch = writeBatch(db);
      progressSnapshot.docs.slice(offset, offset + 450).forEach(progressDoc => {
        batch.delete(progressDoc.ref);
      });
      await batch.commit();
    }

    await deleteDoc(doc(db, 'groups', state.group.id, 'tasks', taskId));
    if (!options.silent) notify('Домашнее задание и прикреплённые файлы удалены.', 'success');
    state.tasks = state.tasks.filter(item => item.id !== taskId);
    state.progress.delete(taskId);
    state.collectionCache.delete('tasks');
    if (!options.skipRefresh) refreshActiveTab();
    return true;
  } catch (error) {
    console.error('STUDIUM: failed to delete task', error);
    if (!options.silent) notify(error.message || 'Не удалось удалить домашнее задание.', 'error');
    return false;
  } finally {
    setBusy(false);
  }
}

function renderManage() {
  const allMembers = state.groupMembers.slice();
  // Special status is bound to this account's immutable Supabase auth user ID,
  // not to a display name or username that the user can change.
  const specialMemberUserId = '5394ec65-4ea6-4e32-b08b-0f4471d0b8fd';
  const isSpecialMember = member => member.id === specialMemberUserId;
  const specialMember = allMembers.find(isSpecialMember);
  const members = allMembers.filter(member => !isSpecialMember(member)).sort((a,b) =>
    String(a.displayName || a.username || '').localeCompare(
      String(b.displayName || b.username || ''), 'ru', { sensitivity: 'base' }
    )
  );
  const leader = state.role === 'leader';
  const switcher = state.memberships.length > 1
    ? '<label class="field-label group-switch-field">Переключить группу<select id="group-switch">' +
      state.memberships.map(item => '<option value="' + esc(item.groupId) + '" ' +
        (item.groupId === state.group.id ? 'selected' : '') + '>' + esc(item.name || 'Учебная группа') + '</option>').join('') +
      '</select></label>'
    : '';

  const invite = leader
    ? '<section class="group-invite-card"><div><p class="eyebrow">НАЗВАНИЕ ДЛЯ ВСТУПЛЕНИЯ</p>' +
      '<h2>' + esc(state.group.name || 'Учебная группа') + '</h2>' +
      '<p class="muted">Отправь название студентам — они смогут найти группу и присоединиться к ней.</p></div>' +
      '<button type="button" class="btn primary" data-action="copy-group-name">Скопировать название</button>' +
      '</section>'
    : '<p class="muted group-student-note">Ты состоишь в этой учебной группе. Список участников доступен всем членам группы.</p>';

  const renderMemberRow = (member, special = false) => {
    const name = member.displayName || member.fullName || member.username || 'Участник';
    const isLeader = member.role === 'leader';
    const isCurrent = member.id === state.user.uid;
    const initials = name.trim().split(/\s+/).slice(0,2).map(part => part[0] || '').join('').toUpperCase();
    const nickname = String(member.nickname || '').trim();
    const memberLabel = special ? 'Бегущий по болоту' : (nickname || (isLeader ? 'Староста' : 'Студент'));
    return '<article class="group-member-row' + (special ? ' group-member-row-special' : '') + '">' +
      (member.avatarPath ? '<img class="group-member-avatar group-member-avatar-image" src="' + esc(supabase.storage.from('avatars').getPublicUrl(member.avatarPath).data.publicUrl) + '" alt="Аватар ' + esc(name) + '">' : '<span class="group-member-avatar">' + esc(initials || 'У') + '</span>') +
      '<div class="group-member-name">' +
      '<strong>' + esc(name) + (isCurrent ? ' <span class="group-you-label">Это вы</span>' : '') + '</strong>' +
      (leader && !special ? '' : '<small>' + esc(memberLabel) + '</small>') +
      '</div>' +
      (isLeader
        ? (isCurrent
          ? '<button type="button" class="group-member-role group-member-label-trigger" data-action="edit-member-nickname" data-user-id="' + esc(member.id) + '" data-user-name="' + esc(name) + '" data-current-nickname="' + esc(nickname) + '" title="Изменить свою подпись">' + esc(memberLabel) + '</button>'
          : '<span class="group-member-role">Староста</span>')
        : (leader && !special
          ? '<button type="button" class="group-member-role student group-member-label-trigger" data-action="edit-member-nickname" data-user-id="' + esc(member.id) + '" data-user-name="' + esc(name) + '" data-current-nickname="' + esc(nickname) + '" title="Изменить кличку">' + esc(memberLabel) + '</button>'
          : '<span class="group-member-role student' + (special ? ' swamp-runner' : '') + '">' + esc(memberLabel) + '</span>')) +
      (leader && !isLeader && !isCurrent ? '<label class="btn ghost group-member-avatar-upload">' + (member.groupAvatarPath ? 'Изменить фото' : 'Добавить фото') + '<input type="file" accept="image/png,image/jpeg,image/webp,image/avif" data-avatar-for="' + esc(member.id) + '" hidden></label>' +
        (member.groupAvatarPath ? '<button type="button" class="btn ghost group-member-avatar-remove" data-action="remove-member-avatar" data-user-id="' + esc(member.id) + '" data-user-name="' + esc(name) + '">Убрать фото</button>' : '') : '') +
      (leader && !isLeader && !isCurrent ? '<button type="button" class="btn ghost group-member-remove" data-action="remove-group-member" data-user-id="' + esc(member.id) + '" data-user-name="' + esc(name) + '" aria-label="Удалить ' + esc(name) + ' из группы">Удалить</button>' : '') +
      '</article>';
  };
  const rows = members.map(member => renderMemberRow(member)).join('');
  const specialRow = specialMember ? renderMemberRow(specialMember, true) : '';
  const selectedSpecialty = state.group.specialty || '';

  return heading('ПРОСТРАНСТВО ГРУППЫ', 'Наша группа', 'Информация об учебной группе и её участниках.') +
    '<div class="group-overview">' +
      '<section class="panel group-summary-card"><p class="eyebrow">УЧЕБНАЯ ГРУППА</p><h2>' + esc(state.group.name || 'Учебная группа') + '</h2>' +
      '<p class="muted">' + members.length + ' ' + (members.length === 1 ? 'участник' : (members.length < 5 ? 'участника' : 'участников')) + '</p>' +
      '<span class="role">' + (leader ? 'Ты — староста' : 'Ты — участник группы') + '</span></section>' +
      invite + switcher +
    '</div>' +
    '<section class="group-members-section"><div class="group-members-heading"><div><p class="eyebrow">СОСТАВ ГРУППЫ</p><h2>Все участники</h2></div><span class="group-members-count">' + members.length + '</span></div>' +
      (rows ? '<div class="group-members-list">' + rows + '</div>' : (!specialRow ? empty('Пока никого нет', 'Участники появятся в этом списке после присоединения к группе.') : '')) +
      (specialRow ? '<div class="group-member-special-section"><p class="eyebrow">ОСОБЫЙ СТАТУС</p><div class="group-members-list">' + specialRow + '</div></div>' : '') +
    '</section>' +
    (leader ? '<section class="panel group-cycle-panel"><h2>Данные для ведомости</h2><p class="muted">Укажи специальность и курс группы. Эти значения будут автоматически подставляться в шапку Excel-отчёта посещаемости.</p><form id="group-academic-form" class="form">' +
      '<label>Специальность<input name="specialty" type="text" maxlength="120" placeholder="Например, Лечебное дело" value="' + esc(selectedSpecialty) + '"></label>' +
      '<label>Курс<select name="course"><option value="">Не выбран</option>' +
      Array.from({ length: 6 }, (_, index) => '<option value="' + (index + 1) + '" ' + (String(state.group.course || '') === String(index + 1) ? 'selected' : '') + '>' + (index + 1) + ' курс</option>').join('') +
      '</select></label><button class="btn secondary">Сохранить данные для ведомости</button></form></section>' +
      '<section class="panel group-cycle-panel"><h2>Учебный цикл</h2><p class="muted">Укажи понедельник, с которого начинается первая учебная неделя.</p><form id="cycle-form" class="form"><label>Начало первой учебной недели<input name="studyCycleStart" type="date" value="' + esc(state.group.studyCycleStart || '') + '" required></label><button class="btn secondary">Сохранить учебный цикл</button></form></section>' : '');
}


function openMemberNicknameDialog(userId, memberName, currentNickname = '') {
  if (state.role !== 'leader' || !userId) return;
  document.querySelector('[data-member-nickname-overlay]')?.remove();
  document.body.insertAdjacentHTML('beforeend',
    '<div class="member-nickname-overlay" data-member-nickname-overlay>' +
      '<form class="member-nickname-dialog" data-member-nickname-form role="dialog" aria-modal="true" aria-labelledby="member-nickname-title" data-user-id="' + esc(userId) + '">' +
        '<button type="button" class="member-nickname-close" data-action="close-member-nickname" aria-label="Закрыть">×</button>' +
        '<div class="member-nickname-eyebrow">УПРАВЛЕНИЕ ГРУППОЙ</div>' +
        '<h2 id="member-nickname-title">Изменить подпись</h2>' +
        '<p class="member-nickname-description">Для участника: <strong>' + esc(memberName || 'Студент') + '</strong></p>' +
        '<label class="member-nickname-field-label" for="member-nickname-input">Кличка</label>' +
        '<input id="member-nickname-input" name="nickname" type="text" maxlength="32" autocomplete="off" placeholder="Например, Капитан" value="' + esc(currentNickname) + '">' +
        '<div class="member-nickname-hint">Оставь поле пустым, чтобы вернуть стандартную подпись «Студент».</div>' +
        '<div class="member-nickname-actions">' +
          '<button type="button" class="btn ghost" data-action="close-member-nickname">Отмена</button>' +
          '<button type="submit" class="btn primary">Сохранить</button>' +
        '</div>' +
      '</form>' +
    '</div>');
  const overlay = document.querySelector('[data-member-nickname-overlay]');
  const form = overlay?.querySelector('[data-member-nickname-form]');
  const input = overlay?.querySelector('#member-nickname-input');
  overlay?.addEventListener('click', event => {
    if (event.target === overlay || event.target.closest('[data-action="close-member-nickname"]')) {
      overlay.remove();
    }
  });
  form?.addEventListener('submit', event => {
    event.preventDefault();
    if (!state.busy) saveGroupMemberNickname(form);
  });
  input?.focus();
  input?.select();
}
async function saveGroupMemberNickname(form) {
  if (state.role !== 'leader') return notify('Изменять клички может только староста.', 'error');
  const userId = form.dataset.userId;
  if (!userId) return;
  const nickname = String(new FormData(form).get('nickname') || '').trim().replace(/\\s+/g, ' ');
  if (nickname.length > 32) return notify('Кличка должна быть не длиннее 32 символов.', 'error');
  setBusy(true);
  try {
    const { error: nicknameError } = await supabase.rpc('set_group_member_nickname', {
      p_group_id: state.group.id,
      p_user_id: userId,
      p_nickname: nickname
    });
    if (nicknameError) throw nicknameError;
    state.groupMembers = state.groupMembers.map(member => member.id === userId ? { ...member, nickname } : member);
    state.collectionCache.delete('members');
    document.querySelector('[data-member-nickname-overlay]')?.remove();
    renderWorkspace();
    notify(nickname ? 'Кличка участника сохранена.' : 'Кличка удалена. Снова отображается «Студент».', 'success');
  } catch (error) {
    console.error('Failed to save group member nickname', error);
    notify(error.message || 'Не удалось сохранить кличку. Проверьте права доступа группы.', 'error');
  } finally {
    setBusy(false);
  }
}

async function removeGroupMember(userId, memberName) {
  if (state.role !== 'leader' || !userId || userId === state.user.uid) return;
  const confirmed = window.confirm('Удалить ' + (memberName || 'студента') + ' из группы? Он потеряет доступ к материалам, заданиям и расписанию этой группы.');
  if (!confirmed) return;
  setBusy(true);
  try {
    const { error } = await supabase.from('group_members')
      .delete()
      .eq('group_id', state.group.id)
      .eq('user_id', userId);
    if (error) throw error;
    state.groupMembers = state.groupMembers.filter(member => member.id !== userId);
    state.groupMembersLoaded = true;
    state.collectionCache.delete('members');
    refreshActiveTab();
    notify('Студент удалён из группы.', 'success');
  } catch (error) {
    notify(error.message || 'Не удалось удалить студента из группы.', 'error');
  } finally {
    setBusy(false);
  }
}

async function submitAuth(form) {
  const data = new FormData(form);
  const username = normalizeUsername(data.get('username'));
  const password = String(data.get('password') || '');
  setBusy(true);
  try {
    if (data.has('full_name')) {
      const fullName = String(data.get('full_name') || '').trim().replace(/\s+/g, ' ');
      await signUpWithUsername({ username, password, fullName });
    } else {
      await signInWithUsername({ username, password });
    }
    const { data: sessionData, error } = await supabase.auth.getSession();
    if (error) throw error;
    await boot(sessionData.session?.user || null);
  } catch (error) {
    const invalidCredentials = error?.code === 'invalid_credentials' || /invalid login credentials/i.test(error?.message || '');
    if (!data.has('full_name') && invalidCredentials) {
      renderAuth('login', 'Неверный логин или пароль. Проверьте введённые данные и попробуйте ещё раз.');
    } else {
      notify(error.message || 'Ошибка авторизации.', 'error');
    }
  } finally {
    setBusy(false);
  }
}

async function reauthenticateCurrentUser(currentPassword) {
  const username = state.profile?.username;
  if (!username) throw new Error('Не удалось определить логин аккаунта.');
  await signInWithUsername({ username, password: currentPassword });
}

function profilePermissionMessage(error) {
  if (error?.code === '42501' || error?.code === 'PGRST301') {
    return 'Supabase отклонил изменение из-за прав доступа. Проверь RLS-политики проекта.';
  }
  if (error?.code === 'auth/wrong-password' || error?.code === 'auth/invalid-credential') {
    return 'Текущий пароль указан неверно.';
  }
  if (error?.code === 'auth/requires-recent-login') {
    return 'Подтверди личность текущим паролем и повтори действие.';
  }
  return error?.message || 'Не удалось сохранить изменения профиля.';
}

async function compressAvatarImage(file) {
  if (!/^image\/(png|jpeg|webp|avif)$/.test(file.type)) throw new Error('Выбери PNG, JPG, WebP или AVIF.');
  if (typeof createImageBitmap !== 'function') throw new Error('Браузер не поддерживает автоматическое сжатие изображений.');
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    const maxSide = 1600;
    let scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    let blob = null;
    for (let attempt = 0; attempt < 9; attempt++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Не удалось обработать изображение.');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', Math.max(0.4, 0.86 - attempt * 0.06)));
      if (blob && blob.size <= 300 * 1024) break;
      scale *= 0.82;
    }
    if (!blob || blob.size > 300 * 1024) throw new Error('Не удалось сжать фото до 300 КБ. Попробуй другое изображение.');
    return new File([blob], (file.name.replace(/\.[^.]+$/, '') || 'avatar') + '.webp', { type: 'image/webp', lastModified: Date.now() });
  } finally { bitmap?.close?.(); }
}

async function uploadProfileAvatar(file) {
  try { file = await compressAvatarImage(file); } catch (error) { return notify(error.message || 'Не удалось сжать фото.', 'error'); }
  if (!state.user?.id) return;
  if (!/^image\/(png|jpeg|webp|avif)$/.test(file.type) || file.size > 300 * 1024) {
    return notify('Выбери PNG, JPG, WebP или AVIF размером до 300 КБ.', 'error');
  }
  setBusy(true);
  try {
    const ext = 'webp';
    const path = state.user.id + '/' + crypto.randomUUID() + '.' + ext;
    const { error: uploadError } = await supabase.storage.from('avatars').upload(path, file, {
      cacheControl: '3600', upsert: false, contentType: file.type
    });
    if (uploadError) throw uploadError;
    const oldPath = state.profile?.avatarPath;
    const { error: profileError } = await supabase.from('profiles').update({ avatar_path: path, updated_at: new Date().toISOString() }).eq('id', state.user.id);
    if (profileError) {
      await supabase.storage.from('avatars').remove([path]);
      throw profileError;
    }
    if (oldPath) await supabase.storage.from('avatars').remove([oldPath]);
    state.profile = { ...state.profile, avatarPath: path };
    state.groupMembers = state.groupMembers.map(member => member.id === state.user.id ? { ...member, avatarPath: path } : member);
    notify('Аватар профиля сохранён в Supabase.', 'success');
    renderWorkspace();
  } catch (error) {
    notify(error.message || 'Не удалось загрузить аватар.', 'error');
  } finally { setBusy(false); }
}

async function uploadMemberAvatar(file, userId) {
  try { file = await compressAvatarImage(file); } catch (error) { return notify(error.message || 'Не удалось сжать фото.', 'error'); }
  if (state.role !== 'leader' || !state.group?.id || !userId || userId === state.user?.id) return;
  if (!/^image\/(png|jpeg|webp|avif)$/.test(file.type) || file.size > 300 * 1024) {
    return notify('Выбери PNG, JPG, WebP или AVIF размером до 300 КБ.', 'error');
  }
  setBusy(true);
  let uploadedPath = null;
  try {
    const ext = 'webp';
    uploadedPath = state.group.id + '/' + userId + '/' + crypto.randomUUID() + '.' + ext;
    const { error: uploadError } = await supabase.storage.from('avatars').upload(uploadedPath, file, {
      cacheControl: '3600', upsert: false, contentType: file.type
    });
    if (uploadError) throw uploadError;
    const { error: updateError } = await supabase.from('group_members')
      .update({ avatar_path: uploadedPath }).eq('group_id', state.group.id).eq('user_id', userId);
    if (updateError) throw updateError;
    const oldGroupAvatarPath = state.groupMembers.find(member => member.id === userId)?.groupAvatarPath;
    state.groupMembers = state.groupMembers.map(member => member.id === userId
      ? { ...member, groupAvatarPath: uploadedPath, avatarPath: uploadedPath }
      : member);
    if (oldGroupAvatarPath) {
      const { error: cleanupError } = await supabase.storage.from('avatars').remove([oldGroupAvatarPath]);
      if (cleanupError) console.warn('Не удалось удалить предыдущий аватар участника:', cleanupError);
    }
    notify('Аватар студента сохранён в Supabase.', 'success');
    renderWorkspace();
  } catch (error) {
    if (uploadedPath) await supabase.storage.from('avatars').remove([uploadedPath]);
    notify(error.message || 'Не удалось загрузить аватар студента.', 'error');
  } finally { setBusy(false); }
}

async function removeMemberAvatar(userId, userName = 'участника') {
  if (state.role !== 'leader' || !state.group?.id || !userId || userId === state.user?.id) return;
  const member = state.groupMembers.find(item => item.id === userId);
  const avatarPath = member?.groupAvatarPath;
  if (!avatarPath) return notify('У этого участника нет отдельной фотографии группы.');
  if (!confirm('Убрать фотографию группы у ' + userName + '?')) return;

  setBusy(true);
  try {
    const { error: updateError } = await supabase.from('group_members')
      .update({ avatar_path: null })
      .eq('group_id', state.group.id)
      .eq('user_id', userId);
    if (updateError) throw updateError;

    state.groupMembers = state.groupMembers.map(item => item.id === userId
      ? { ...item, groupAvatarPath: null, avatarPath: item.profileAvatarPath || null }
      : item);

    const { error: removeError } = await supabase.storage.from('avatars').remove([avatarPath]);
    if (removeError) {
      console.warn('Аватар отвязан, но файл не удалось удалить:', removeError);
      notify('Фото убрано из группы, но файл не удалось очистить из хранилища.', 'error');
    } else {
      notify('Фотография участника удалена.', 'success');
    }
    renderWorkspace();
  } catch (error) {
    notify(error.message || 'Не удалось убрать фотографию участника.', 'error');
  } finally {
    setBusy(false);
  }
}

async function saveProfile(form) {
  const fullName = String(new FormData(form).get('fullName') || '').trim().replace(/\s+/g, ' ');
  if (fullName.length < 2) return notify('Укажи ФИО полностью.', 'error');
  setBusy(true);
  try {
    const { error: profileError } = await supabase.from('profiles')
      .update({ full_name: fullName, patronymic: '', updated_at: new Date().toISOString() })
      .eq('id', state.user.id);
    if (profileError) throw profileError;
    const { error: membersError } = await supabase.from('group_members')
      .update({ display_name: fullName })
      .eq('user_id', state.user.id);
    if (membersError) throw membersError;
    const { error: authError } = await supabase.auth.updateUser({ data: { full_name: fullName } });
    if (authError) throw authError;
    state.profile = { ...state.profile, fullName, patronymic: '' };
    state.groupMembers = state.groupMembers.map(member =>
      member.id === state.user.id ? { ...member, displayName: fullName } : member
    );
    notify('ФИО обновлено во всех твоих группах.', 'success');
    renderWorkspace();
  } catch (error) {
    notify(profilePermissionMessage(error), 'error');
  } finally { setBusy(false); }
}

async function saveUsername(form) {
  const username = normalizeUsername(new FormData(form).get('username'));
  const currentPassword = String(new FormData(form).get('currentPassword') || '');
  if (!validUsername(username)) return notify('Логин: 3–24 символа, латинские буквы, цифры, точка, дефис или подчёркивание.', 'error');
  if (username === normalizeUsername(state.profile?.username)) return notify('Это уже твой текущий логин.');
  if (!currentPassword) return notify('Введи текущий пароль для подтверждения.', 'error');
  setBusy(true);
  try {
    await reauthenticateCurrentUser(currentPassword);
    const { error } = await supabase.rpc('change_my_username', { p_username: username });
    if (error) {
      if (error.code === '23505') throw new Error('Этот логин уже занят другим аккаунтом. Выбери другой.');
      throw error;
    }
    state.profile = { ...state.profile, username };
    notify('Логин изменён. Теперь входи с @' + username + ' и прежним паролем.', 'success');
    renderWorkspace();
  } catch (error) {
    notify(profilePermissionMessage(error), 'error');
  } finally { setBusy(false); }
}

async function savePassword(form) {
  const data = new FormData(form);
  const currentPassword = String(data.get('currentPassword') || '');
  const newPassword = String(data.get('newPassword') || '');
  const confirmPassword = String(data.get('confirmPassword') || '');

  if (newPassword.length < 8) return notify('Новый пароль должен содержать не менее 8 символов.', 'error');
  if (newPassword !== confirmPassword) return notify('Новые пароли не совпадают.', 'error');
  if (newPassword === currentPassword) return notify('Новый пароль должен отличаться от текущего.', 'error');

  setBusy(true);
  try {
    await reauthenticateCurrentUser(currentPassword);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
    form.reset();
    notify('Пароль успешно изменён.', 'success');
  } catch (error) {
    notify(profilePermissionMessage(error), 'error');
  } finally {
    setBusy(false);
  }
}

async function createGroup(form) {
  const name = String(new FormData(form).get('name') || '').trim();
  if (!name) return notify('Укажи название группы.', 'error');
  setBusy(true);
  const groupId = crypto.randomUUID();
  try {
    const { error: groupError } = await supabase.from('study_groups').insert({
      id: groupId, name, created_by: state.user.id, data: { studyCycleStart: mondayOf(new Date()) }
    });
    if (groupError) throw groupError;
    const { error: memberError } = await supabase.from('group_members').insert({
      group_id: groupId, user_id: state.user.id, role: 'leader', display_name: displayFullName(state.profile)
    });
    if (memberError) throw memberError;
    await loadMemberships();
    await selectGroup(groupId);
  } catch (error) {
    console.error('STUDIUM group creation failed', error);
    if (error.code === '23505' || error.message?.includes('study_groups_name_unique_idx')) {
      notify('Группа с таким названием уже существует. Выбери другое название.', 'error');
    } else notify(error.message || 'Не удалось создать группу.', 'error');
  } finally { setBusy(false); }
}

async function joinGroup(form) {
  const name = String(new FormData(form).get('name') || '').trim().replace(/\\s+/g, ' ');
  if (name.length < 2) return notify('Укажи название группы.', 'error');
  setBusy(true);
  try {
    const { data: groupId, error } = await supabase.rpc('join_group_by_name', {
      p_group_name: name, p_display_name: displayFullName(state.profile)
    });
    if (error) {
      if (error.message?.includes('Group not found')) throw new Error('Группа с таким названием не найдена. Проверь написание.');
      throw error;
    }
    if (!groupId) throw new Error('Группа с таким названием не найдена.');
    await loadMemberships();
    await selectGroup(groupId);
  } catch (error) {
    notify(error.message || 'Не удалось вступить в группу.', 'error');
  } finally { setBusy(false); }
}

async function submitTask(form) {
  const values = Object.fromEntries(new FormData(form).entries());
  const lesson = state.lessons.find(item => item.id === values.lessonId) ||
    state.lessons.find(item => item.id === state.selectedScheduleLessonId);
  if (!lesson) {
    notify('Выбери пару из расписания.', 'error');
    return;
  }
  const weekdayNames = ['','Понедельник','Вторник','Среда','Четверг','Пятница','Суббота'];
  const lessonDate = nextLessonDate(lesson);
  const payload = {
    subject: lesson.subject,
    lessonId: lesson.id,
    weekday: Number(lesson.weekday),
    weekNumber: Number(lesson.weekNumber),
    lessonTime: lesson.startsAt || '',
    lessonDate,
    title: String(values.title || '').trim(),
    description: '',
    attachmentUrl: String(values.attachmentUrl || '').trim(),
    attachments: []
  };
  if (!payload.title) {
    notify('Укажи описание домашнего задания.', 'error');
    return;
  }
  if (payload.title.length > 5000) return notify('Описание не должно превышать 5 000 символов.', 'error');
  let attachmentUrl = '';
  if (payload.attachmentUrl) {
    try {
      const parsed = new URL(payload.attachmentUrl);
      if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error();
      attachmentUrl = parsed.href;
    } catch { notify('Укажи корректную ссылку с https:// или http://.', 'error'); return; }
  }
  const files = [...(state.taskFiles || [])];
  if (files.length > 10) return notify('Можно прикрепить не более 10 файлов.', 'error');
  if (files.some(file => file.size > 20 * 1024 * 1024)) return notify('Размер каждого файла не должен превышать 20 МБ.', 'error');
  setBusy(true);
  const uploadedPaths = [];
  try {
    for (const file of files) {
      const fileId = crypto.randomUUID();
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storagePath = state.group.id + '/homework/' + fileId + '/' + safeName;
      const { error } = await supabase.storage.from('group-materials').upload(storagePath, file, {
        contentType: file.type || 'application/octet-stream', upsert: false
      });
      if (error) throw error;
      uploadedPaths.push(storagePath);
      payload.attachments.push({ name: file.name, size: file.size, contentType: file.type || 'application/octet-stream', storagePath });
    }
    payload.attachmentUrl = attachmentUrl;
    if (state.role === 'leader') {
      const createdTaskRef = await addDoc(groupCollection('tasks'), {
        ...payload,
        createdBy: state.user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        sourceSuggestionId: null
      });
      state.tasks = [...state.tasks, { id: createdTaskRef.id, ...payload, createdBy: state.user.uid, createdAt: new Date().toISOString(), sourceSuggestionId: null }];
      state.collectionCache.delete('tasks');
      notify('Задание опубликовано.', 'success');
    } else {
      const suggestionRef = await addDoc(groupCollection('taskSuggestions'), {
        ...payload,
        submittedBy: state.user.uid,
        status: 'pending',
        createdAt: serverTimestamp()
      });
      state.suggestions = [{ id: suggestionRef.id, ...payload, submittedBy: state.user.uid, status: 'pending', createdAt: new Date().toISOString() }, ...state.suggestions];
      state.collectionCache.delete('suggestions:' + (state.role === 'leader' ? 'pending' : state.user.uid));
      notify('Предложение отправлено старосте.', 'success');
    }
    form.reset();
    state.taskFiles = [];
    updateSelectedTaskFiles();
    state.selectedScheduleLessonId = lesson.id;
    refreshActiveTab();
    root.querySelector('#homework-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    if (uploadedPaths.length) await supabase.storage.from('group-materials').remove(uploadedPaths).catch(() => {});
    notify(error.message || 'Не удалось сохранить задание.', 'error');
  } finally {
    setBusy(false);
  }
}

async function saveSuggestionEdits(form) {
  const suggestionId = form.dataset.suggestionEdit;
  const title = String(new FormData(form).get('title') || '').trim();
  const rawUrl = String(new FormData(form).get('attachmentUrl') || '').trim();
  if (!title) return notify('Укажи описание задания.', 'error');
  if (title.length > 5000) return notify('Описание не должно превышать 5 000 символов.', 'error');
  let attachmentUrl = '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error();
      attachmentUrl = parsed.href;
    } catch { return notify('Укажи корректную ссылку с https:// или http://.', 'error'); }
  }
  const editFiles = state.editingSuggestionFiles;
  const uploadedPaths = [];
  state.uploadingSuggestionFiles = suggestionId;
  setBusy(true);
  render();
  try {
    const attachments = editFiles.existing.map(({ originalIndex, ...file }) => file);
    for (const file of editFiles.added) {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storagePath = state.group.id + '/homework/' + suggestionId + '/' + crypto.randomUUID() + '_' + safeName;
      const { error } = await supabase.storage.from('group-materials').upload(storagePath, file, {
        contentType: file.type || 'application/octet-stream', upsert: false
      });
      if (error) throw error;
      uploadedPaths.push(storagePath);
      attachments.push({ name: file.name, size: file.size, contentType: file.type || 'application/octet-stream', storagePath });
    }
    await updateDoc(groupDocument('taskSuggestions', suggestionId), {
      title, attachmentUrl, attachments, updatedAt: serverTimestamp()
    });
    const kept = new Set(attachments.map(file => file.storagePath).filter(Boolean));
    const removedPaths = (state.suggestions.find(item => item.id === suggestionId)?.attachments || [])
      .map(file => file.storagePath).filter(path => path && !kept.has(path));
    if (removedPaths.length) {
      const { error } = await supabase.storage.from('group-materials').remove(removedPaths);
      if (error) notify('Изменения сохранены, но часть старых файлов не удалось удалить из хранилища.', 'error');
    }
    state.editingSuggestionId = null;
    state.editingSuggestionFilesFor = null;
    state.editingSuggestionFiles = { existing: [], added: [] };
    notify('Предложение и файлы обновлены.', 'success');
  } catch (error) {
    if (uploadedPaths.length) await supabase.storage.from('group-materials').remove(uploadedPaths).catch(() => {});
    notify(error.message || 'Не удалось сохранить изменения.', 'error');
  } finally { state.uploadingSuggestionFiles = null; setBusy(false); render(); }
}

async function submitTaskEditProposal(form) {
  if (state.role === 'leader') return;
  const taskId = form.dataset.taskProposal;
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) return notify('Домашнее задание не найдено.', 'error');
  const values = new FormData(form);
  const title = String(values.get('title') || '').trim();
  const rawUrl = String(values.get('attachmentUrl') || '').trim();
  if (!title) return notify('Укажи предлагаемый текст задания.', 'error');
  if (title.length > 5000) return notify('Описание не должно превышать 5 000 символов.', 'error');
  let attachmentUrl = '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error();
      attachmentUrl = parsed.href;
    } catch { return notify('Укажи корректную ссылку с https:// или http://.', 'error'); }
  }
  const files = [...(state.taskProposalFiles || [])];
  if ((task.attachments || []).length + files.length > 10) return notify('В задании может быть не более 10 файлов всего.', 'error');
  if (files.some(file => file.size > 20 * 1024 * 1024)) return notify('Размер каждого файла не должен превышать 20 МБ.', 'error');
  const uploadedPaths = [];
  setBusy(true);
  try {
    const attachments = [...(task.attachments || [])];
    for (const file of files) {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storagePath = state.group.id + '/homework-proposals/' + state.user.uid + '/' + task.id + '/' + crypto.randomUUID() + '_' + safeName;
      const { error } = await supabase.storage.from('group-materials').upload(storagePath, file, {
        contentType: file.type || 'application/octet-stream', upsert: false
      });
      if (error) throw error;
      uploadedPaths.push(storagePath);
      attachments.push({ name: file.name, size: file.size, contentType: file.type || 'application/octet-stream', storagePath });
    }
    const payload = {
      proposalType: 'edit', targetTaskId: task.id,
      originalTitle: task.title || '', title, attachmentUrl,
      attachments,
      subject: task.subject || '', lessonDate: task.lessonDate || null,
      lessonId: task.lessonId || null, weekday: task.weekday || null,
      weekNumber: task.weekNumber || null, lessonTime: task.lessonTime || '',
      submittedBy: state.user.uid, status: 'pending', createdAt: serverTimestamp()
    };
    const ref = await addDoc(groupCollection('taskSuggestions'), payload);
    state.suggestions = [{ id: ref.id, ...payload, createdAt: new Date().toISOString() }, ...state.suggestions];
    state.collectionCache.delete('suggestions:' + state.user.uid);
    state.editingTaskProposalId = null;
    state.taskProposalFiles = [];
    notify('Предложение правок с файлами отправлено старосте.', 'success');
    refreshActiveTab();
  } catch (error) {
    if (uploadedPaths.length) await supabase.storage.from('group-materials').remove(uploadedPaths).catch(() => {});
    notify(error.message || 'Не удалось отправить предложение правок.', 'error');
  } finally { setBusy(false); }
}


async function submitTaskComment(form) {
  const taskId = form.dataset.taskComment;
  const textValue = String(new FormData(form).get('text') || '').trim();
  if (!state.tasks.some(task => task.id === taskId)) return notify('Домашнее задание не найдено.', 'error');
  if (!textValue || textValue.length > 1000) return notify('Комментарий должен содержать от 1 до 1 000 символов.', 'error');
  setBusy(true);
  try {
    const ref = await addDoc(groupCollection('taskComments'), { taskId, userId: state.user.uid, text: textValue, createdAt: serverTimestamp() });
    state.taskComments = [...state.taskComments, { id: ref.id, taskId, userId: state.user.uid, text: textValue, createdAt: new Date().toISOString() }];
    state.collectionCache.delete('taskComments');
    refreshActiveTab();
  } catch (error) { notify(error.message || 'Не удалось отправить комментарий.', 'error'); }
  finally { setBusy(false); }
}

async function deleteTaskComment(commentId) {
  const comment = state.taskComments.find(item => item.id === commentId);
  if (!comment || (comment.userId !== state.user.uid && state.role !== 'leader')) return notify('Нет прав на удаление комментария.', 'error');
  if (!window.confirm('Удалить комментарий?')) return;
  setBusy(true);
  try {
    await deleteDoc(groupDocument('taskComments', commentId));
    state.taskComments = state.taskComments.filter(item => item.id !== commentId);
    state.collectionCache.delete('taskComments');
    refreshActiveTab();
  } catch (error) { notify(error.message || 'Не удалось удалить комментарий.', 'error'); }
  finally { setBusy(false); }
}

async function reviewSuggestion(suggestionId, approve) {
  let rejectionReason = '';
  if (!approve) {
    const entered = window.prompt('Причина отказа (необязательно). Оставь поле пустым, если не хочешь пояснять:');
    if (entered === null) return;
    rejectionReason = entered.trim().slice(0, 1000);
  }
  setBusy(true);
  try {
    const suggestionRef = groupDocument('taskSuggestions', suggestionId);
    const taskRef = doc(groupCollection('tasks'));
    let reviewedSuggestion = null;
    await runTransaction(db, async transaction => {
      const snapshot = await transaction.get(suggestionRef);
      if (!snapshot.exists()) throw new Error('Предложение не найдено.');
      const suggestion = snapshot.data();
      if (suggestion.status !== 'pending') throw new Error('Предложение уже рассмотрено.');
      reviewedSuggestion = suggestion;
      if (approve && suggestion.proposalType === 'edit') {
        if (!suggestion.targetTaskId) throw new Error('Не найдено исходное домашнее задание.');
        const targetTaskRef = groupDocument('tasks', suggestion.targetTaskId);
        const targetSnapshot = await transaction.get(targetTaskRef);
        if (!targetSnapshot.exists()) throw new Error('Исходное домашнее задание уже удалено.');
        transaction.update(targetTaskRef, {
          title: suggestion.title,
          attachmentUrl: suggestion.attachmentUrl || '',
          attachments: suggestion.attachments || targetSnapshot.data().attachments || [],
          updatedAt: serverTimestamp()
        });
        transaction.update(suggestionRef, {
          status: 'approved', reviewedBy: state.user.uid, reviewedAt: serverTimestamp(), publishedTaskId: suggestion.targetTaskId
        });
      } else if (approve) {
        transaction.set(taskRef, {
          subject: suggestion.subject || '', title: suggestion.title, description: '',
          attachments: suggestion.attachments || [], attachmentUrl: suggestion.attachmentUrl || '',
          lessonDate: suggestion.lessonDate || null, lessonId: suggestion.lessonId || null,
          weekday: suggestion.weekday || null, weekNumber: suggestion.weekNumber || null,
          lessonTime: suggestion.lessonTime || '', createdBy: state.user.uid,
          createdAt: serverTimestamp(), updatedAt: serverTimestamp(), sourceSuggestionId: suggestionId
        });
        transaction.update(suggestionRef, {
          status: 'approved', reviewedBy: state.user.uid, reviewedAt: serverTimestamp(), publishedTaskId: taskRef.id
        });
      } else {
        transaction.update(suggestionRef, { status: 'rejected', rejectionReason, reviewedBy: state.user.uid, reviewedAt: serverTimestamp() });
      }
    });
    state.suggestions = state.suggestions.filter(item => item.id !== suggestionId);
    state.collectionCache.delete('suggestions:pending');
    if (approve && reviewedSuggestion) {
      if (reviewedSuggestion.proposalType === 'edit') {
        state.tasks = state.tasks.map(task => task.id === reviewedSuggestion.targetTaskId
          ? { ...task, title: reviewedSuggestion.title, attachmentUrl: reviewedSuggestion.attachmentUrl || '', attachments: reviewedSuggestion.attachments || task.attachments || [] }
          : task);
      } else {
        state.tasks = [...state.tasks, {
          id: taskRef.id, ...reviewedSuggestion, description: '',
          createdBy: state.user.uid, createdAt: new Date().toISOString(), sourceSuggestionId: suggestionId
        }];
      }
      state.collectionCache.delete('tasks');
    }
    refreshActiveTab();
    notify(approve ? 'Задание опубликовано для группы.' : 'Предложение отклонено.', 'success');
  } catch (error) {
    notify(error.message || 'Не удалось обработать предложение.', 'error');
  } finally {
    setBusy(false);
  }
}

async function updateProgress(input) {
  const taskId = input.dataset.progress;
  const progressId = taskId + '_' + state.user.uid;
  const progressRef = groupDocument('taskProgress', progressId);
  const current = state.progress.get(taskId);
  const card = input.closest('.task-card');
  setBusy(true);
  try {
    await setDoc(progressRef, {
      taskId,
      userId: state.user.uid,
      completed: input.checked,
      updatedAt: serverTimestamp()
    }, { merge: true });
    state.progress.set(taskId, input.checked);
    if (state.tab === 'deadlines') {
      renderWorkspace();
    } else {
      card?.classList.toggle('done', input.checked);
    }
    notify(input.checked ? 'Личный прогресс сохранён.' : 'Личный регресс сохранён.', 'success');
  } catch (error) {
    input.checked = Boolean(current);
    if (state.tab === 'deadlines') {
      renderWorkspace();
    } else {
      card?.classList.toggle('done', Boolean(current));
    }
    notify(error.message || 'Не удалось сохранить отметку.', 'error');
  } finally {
    setBusy(false);
  }
}

async function submitLesson(form) {
  const values = Object.fromEntries(new FormData(form).entries());
  const startIndex = Number(values.startPeriod);
  const periodCount = Number(values.periodCount);
  const weekNumber = Number(values.weekNumber);
  const weekday = Number(values.weekday);
  if (!Number.isInteger(startIndex) || !Number.isInteger(periodCount) ||
      startIndex < 0 || periodCount < 1 || periodCount > 3 ||
      startIndex + periodCount > schedulePeriods.length ||
      ![1,2].includes(weekNumber) || weekday < 1 || weekday > 6) {
    notify('Проверь выбранное время и продолжительность пары.', 'error');
    return;
  }
  const endIndex = startIndex + periodCount;
  const overlaps = state.lessons.some(item => {
    if (Number(item.weekNumber) !== weekNumber || Number(item.weekday) !== weekday) return false;
    const existingStart = lessonStartIndex(item);
    if (existingStart < 0) return false;
    const existingEnd = existingStart + lessonSpan(item, existingStart);
    return startIndex < existingEnd && existingStart < endIndex;
  });
  if (overlaps) {
    notify('Это время пересекается с уже добавленной парой.', 'error');
    return;
  }
  const startPeriod = schedulePeriods[startIndex];
  const endPeriod = schedulePeriods[endIndex - 1];
  setBusy(true);
  try {
    const lessonRef = await addDoc(groupCollection('lessons'), {
      subject: String(values.subject || '').trim(),
      lessonType: values.lessonType === 'seminar' ? 'seminar' : 'lecture',
      weekday,
      weekNumber,
      startsAt: startPeriod.start,
      endsAt: endPeriod.end,
      periodCount,
      room: String(values.room || '').trim(),
      description: '',
      createdBy: state.user.uid,
      createdAt: serverTimestamp()
    });
    state.lessons = [...state.lessons, { id: lessonRef.id, subject: String(values.subject || '').trim(), lessonType: values.lessonType === 'seminar' ? 'seminar' : 'lecture', weekday, weekNumber, startsAt: startPeriod.start, endsAt: endPeriod.end, periodCount, room: String(values.room || '').trim(), description: '', createdBy: state.user.uid, createdAt: new Date().toISOString() }];
    state.scheduleEditorSlot = null;
    notify('Пара добавлена в расписание.', 'success');
    refreshActiveTab();
  } catch (error) {
    notify(error.message || 'Не удалось добавить пару.', 'error');
  } finally {
    setBusy(false);
  }
}

async function deleteLesson(lessonId) {
  if (state.role !== 'leader') {
    notify('Удалять пары может только староста.', 'error');
    return;
  }
  const lesson = state.lessons.find(item => item.id === lessonId);
  if (!lesson) {
    notify('Пара уже отсутствует в расписании.', 'error');
    return;
  }

  setBusy(true);
  try {
    // Keep a snapshot of the lesson so its saved attendance can still be
    // resolved in monthly Excel reports after it disappears from the schedule.
    const archived = {
      lessonId: lesson.id,
      subject: lesson.subject || '',
      lessonType: lesson.lessonType || 'lecture',
      startsAt: lesson.startsAt || '',
      endsAt: lesson.endsAt || '',
      periodCount: lesson.periodCount || 1,
      weekday: lesson.weekday ?? null,
      weekNumber: lesson.weekNumber ?? null,
      room: lesson.room || '',
      archivedAt: new Date().toISOString()
    };
    await addDoc(groupCollection('archivedLessons'), archived);
    // Delete only the schedule entry. Attendance responses and official marks
    // remain untouched in the database and in the current client state.
    await deleteDoc(groupDocument('lessons', lessonId));

    state.lessons = state.lessons.filter(item => item.id !== lessonId);
    if (state.selectedScheduleLessonId === lessonId) state.selectedScheduleLessonId = null;
    notify('Пара удалена из расписания. История посещаемости сохранена.', 'success');
    refreshActiveTab();
  } catch (error) {
    console.error('STUDIUM delete lesson failed:', error);
    notify(error.message || 'Не удалось удалить пару. Проверь RLS-политики Supabase.', 'error');
  } finally {
    setBusy(false);
  }
}

let mammothLoaderPromise = null;

function loadMammoth() {
  if (window.mammoth) return Promise.resolve(window.mammoth);
  if (!mammothLoaderPromise) {
    mammothLoaderPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js';
      script.onload = () => window.mammoth ? resolve(window.mammoth) : reject(new Error('Не удалось загрузить просмотрщик DOCX.'));
      script.onerror = () => reject(new Error('Не удалось загрузить модуль просмотра DOCX. Проверь подключение к интернету.'));
      document.head.appendChild(script);
    });
  }
  return mammothLoaderPromise;
}

function sanitizeDocumentHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,iframe,object,embed,form,meta,link').forEach(node => node.remove());
  doc.body.querySelectorAll('*').forEach(node => {
    [...node.attributes].forEach(attr => {
      if (/^on/i.test(attr.name) || ((attr.name === 'href' || attr.name === 'src') && /^\s*javascript:/i.test(attr.value))) {
        node.removeAttribute(attr.name);
      }
    });
  });
  return doc.body.innerHTML;
}

function triggerFileDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name || 'Материал';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function downloadHomeworkAttachment(file) {
  if (!file?.storagePath) return notify('Файл не найден.', 'error');
  try {
    const { data, error } = await supabase.storage.from('group-materials')
      .createSignedUrl(file.storagePath, 600, { download: file.name || true });
    if (error) throw error;
    const link = document.createElement('a');
    link.href = data.signedUrl;
    link.download = file.name || 'Домашнее задание';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } catch (error) {
    notify(error.message || 'Не удалось скачать файл.', 'error');
  }
}
async function openHomeworkAttachment(file) {
  if (!file?.storagePath) return notify('Файл не найден.', 'error');
  const bucket = supabase.storage.from('group-materials');
  const [{ data, error }, { data: downloadData, error: downloadError }] = await Promise.all([
    bucket.createSignedUrl(file.storagePath, 600),
    bucket.createSignedUrl(file.storagePath, 600, { download: file.name || true })
  ]);
  if (error) return notify(error.message || 'Не удалось открыть файл.', 'error');
  if (downloadError) return notify(downloadError.message || 'Не удалось подготовить скачивание.', 'error');
  const name = file.name || 'Вложение';
  const ext = name.split('.').pop().toLowerCase();
  const image = /^(png|jpe?g|webp|avif|gif|bmp)$/.test(ext);
  const pdf = ext === 'pdf';
  const docx = ext === 'docx';
  const powerpoint = /^(ppt|pptx)$/.test(ext);
  const textFile = /^(txt|md|csv|json|log)$/.test(ext);
  root.querySelector('.suggestion-image-preview')?.remove();
  root.insertAdjacentHTML('beforeend',
    '<div class="suggestion-image-preview document-viewer" role="dialog" aria-modal="true" aria-label="Просмотр документа">' +
      '<button type="button" class="suggestion-image-backdrop" data-action="close-suggestion-image" aria-label="Закрыть просмотр"></button>' +
      '<section class="document-viewer-dialog">' +
        '<header class="document-viewer-toolbar"><strong title="' + esc(name) + '">' + esc(name) + '</strong>' +
          '<div class="document-viewer-actions"><a class="document-viewer-download" href="' + esc(downloadData.signedUrl) + '" download="' + esc(name) + '">↓ Скачать</a>' +
          '<button type="button" class="suggestion-image-close" data-action="close-suggestion-image" aria-label="Закрыть">×</button></div></header>' +
        '<div class="document-viewer-content" data-document-content><div class="document-viewer-loading">Загружаем документ…</div></div>' +
      '</section></div>');
  const content = root.querySelector('[data-document-content]');
  if (!content) return;
  try {
    if (image) content.innerHTML = '<img class="document-viewer-image" src="' + esc(data.signedUrl) + '" alt="' + esc(name) + '">';
    else if (pdf) content.innerHTML = '<iframe class="document-viewer-pdf" title="' + esc(name) + '" src="' + esc(data.signedUrl) + '#toolbar=1&navpanes=0"></iframe>';
    else if (docx) {
      const [mammoth, response] = await Promise.all([loadMammoth(), fetch(data.signedUrl)]);
      if (!response.ok) throw new Error('Не удалось загрузить документ DOCX.');
      const result = await mammoth.convertToHtml({ arrayBuffer: await response.arrayBuffer() });
      content.innerHTML = '<article class="document-viewer-docx">' + sanitizeDocumentHtml(result.value) + '</article>';
    } else if (textFile) {
      const response = await fetch(data.signedUrl);
      if (!response.ok) throw new Error('Не удалось загрузить текстовый файл.');
      content.innerHTML = '<pre class="document-viewer-text">' + esc(await response.text()) + '</pre>';
    } else if (powerpoint) {
      const officeViewerUrl = 'https://view.officeapps.live.com/op/embed.aspx?src=' + encodeURIComponent(data.signedUrl);
      content.innerHTML = '<iframe class="document-viewer-pdf document-viewer-office" title="' + esc(name) + '" src="' + esc(officeViewerUrl) + '" allowfullscreen></iframe>';
    } else content.innerHTML = '<div class="document-viewer-unsupported">Предпросмотр этого формата пока не поддерживается. Используй кнопку «Скачать».</div>';
  } catch (err) {
    content.innerHTML = '<div class="document-viewer-unsupported">' + esc(err.message || 'Не удалось показать документ.') + '<p>Попробуй скачать файл.</p></div>';
  }
}

function bindEvents() {
  root.addEventListener('click', async event => {
    const button = event.target.closest('button,[data-schedule-lesson],[data-jump-schedule-day]');
    if (!button) return;
    if (button.hasAttribute('data-toggle-password')) {
      const input = button.parentElement?.querySelector('input');
      if (!input) return;
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      button.setAttribute('aria-label', reveal ? 'Скрыть пароль' : 'Показать пароль');
      button.title = reveal ? 'Скрыть пароль' : 'Показать пароль';
      button.classList.toggle('is-visible', reveal);
      return;
    }
    if (button.dataset.action === 'toggle-recovery') { const links = root.querySelector('[data-recovery-links]'); if (links) links.hidden = !links.hidden; return; }
    if (button.dataset.action === 'dismiss-notification-popup') { state.popupNotification = null; clearTimeout(state.notificationPopupTimer); return renderWorkspace(); }
    if (state.busy && !button.dataset.tab && button.dataset.action !== 'menu') return;
    if (button.dataset.jumpScheduleDay) {
      const target = root.querySelector('#schedule-day-' + button.dataset.jumpScheduleDay);
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (button.dataset.mode) return renderAuth(button.dataset.mode);
    if (button.dataset.themeChoice) return saveAppearance({ theme: button.dataset.themeChoice });
    if (button.dataset.installPlatform) { state.installPlatform = button.dataset.installPlatform; return renderWorkspace(); }
    if (button.dataset.action === 'install-app-now') {
      if (!state.installPrompt) return notify('Открой меню браузера и выбери установку приложения.', 'info');
      const promptEvent = state.installPrompt;
      state.installPrompt = null;
      await promptEvent.prompt();
      await promptEvent.userChoice;
      renderWorkspace();
      return;
    }
    if (button.dataset.themeMode) return saveAppearance({ mode: button.dataset.themeMode });
    if (button.dataset.inboxFilter) { state.inboxFilter = button.dataset.inboxFilter; return refreshActiveTab(); }
    if (button.dataset.readersToggle) {
      state.expandedReadEventId = state.expandedReadEventId === button.dataset.readersToggle ? null : button.dataset.readersToggle;
      return renderWorkspace();
    }
    if (button.dataset.reactionPicker) {
      state.reactionPickerEventId = state.reactionPickerEventId === button.dataset.reactionPicker ? null : button.dataset.reactionPicker;
      return renderWorkspace();
    }
    if (button.dataset.reactionEvent && button.dataset.reactionEmoji) {
      return toggleAnnouncementReaction(button.dataset.reactionEvent, button.dataset.reactionEmoji);
    }
    if (button.dataset.notificationRead) return markNotificationRead(button.dataset.notificationRead);
    if (button.dataset.notificationDelete) return deleteNotification(button.dataset.notificationDelete);
    if (button.dataset.action === 'mark-all-notifications-read') return markAllNotificationsRead();
    if (button.dataset.adminOpenGroup && state.isAdmin) {
      try { state.tab = 'overview'; await selectGroup(button.dataset.adminOpenGroup); }
      catch (error) { notify(error.message || 'Не удалось открыть группу.', 'error'); }
      return;
    }
    if (button.dataset.action === 'admin-refresh' && state.isAdmin) {
      try { await loadAdminGroups(); await loadOnlineUsers(); state.tab === 'admin' && !state.group ? renderAdminStandalone() : refreshActiveTab(); }
      catch (error) { notify(error.message || 'Не удалось обновить список групп.', 'error'); }
      return;
    }
    if (button.dataset.tab === 'admin' && state.isAdmin) {
      state.tab = 'admin'; document.querySelector('.sidebar')?.classList.remove('open');
      try { await loadAdminGroups(); await loadOnlineUsers(); renderWorkspace(); } catch (error) { notify(error.message || 'Не удалось открыть администрирование.', 'error'); }
      return;
    }
    if (button.dataset.tab) { state.tab = button.dataset.tab; if (state.tab === 'inbox') { state.popupNotification = null; clearTimeout(state.notificationPopupTimer); } document.querySelector('.sidebar')?.classList.remove('open'); try { await ensureTabData(state.tab); renderWorkspace(); } catch (error) { notify(error.message || 'Не удалось загрузить раздел.', 'error'); } return; }

    if (button.dataset.dutyMode) {
      if (state.role !== 'leader') return;
      if (button.dataset.dutyMode === 'weekly') return saveDutySetup('weekly');
      const picker = root.querySelector('.duties-lesson-picker');
      if (picker) picker.hidden = false;
      button.classList.add('selected');
      return;
    }
    if (button.dataset.action === 'save-duty-setup') {
      const selected = [...root.querySelectorAll('[data-duty-lesson]:checked')].map(input => input.value);
      try { await saveDutySetup('lessons', selected); } catch (error) { notify(error.message || 'Не удалось сохранить настройки.', 'error'); }
      return;
    }
    if (button.dataset.dutySelect) { state.selectedDutyKey = button.dataset.dutySelect; return renderWorkspace(); }
    if (button.dataset.dutyToggle) {
      try { await toggleDutyMark(button.dataset.dutyToggle); } catch (error) { notify(error.message || 'Не удалось сохранить отметку.', 'error'); }
      return;
    }
    if (button.dataset.action === 'reset-duty-setup' && state.role === 'leader') {
      if (!confirm('Изменить формат дежурств? Текущие отметки и настройки очереди будут сброшены.')) return;
      state.dutyConfig = null; renderWorkspace(); return;
    }
    if (button.dataset.action === 'support') {
      if (root.querySelector('.support-overlay')) return root.querySelector('.support-overlay').remove();
      const overlay = document.createElement('div');
      overlay.className = 'support-overlay';
      overlay.innerHTML = '<section class="support-dialog" role="dialog" aria-modal="true" aria-labelledby="support-title"><button type="button" class="support-close" data-action="support-close" aria-label="Закрыть">×</button><p class="eyebrow">STUDIUM</p><h2 id="support-title">Поддержка и соцсети</h2><p class="muted">Связаться с разработчиком и сообщить о багах можно здесь:</p><a class="support-link" href="https://vk.ru/whedeshka" target="_blank" rel="noopener noreferrer"><span class="support-app-icon support-vk"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5h3.2c.3 0 .5.2.6.5.7 2.2 1.7 3.8 2.5 4.5.4.4.7.3.7-.3V8.2c0-.5-.2-.7-.7-.9-.3-.1-.3-.4 0-.6.5-.4 1.6-.5 2.5-.5 1 0 1.5.2 1.5.7v5.1c0 .4.2.6.5.6.3 0 .8-.3 1.6-1.4.7-1 1.2-2.1 1.5-3.2.1-.3.3-.5.7-.5h2.8c.6 0 .8.3.6.8-.4 1.3-1.4 3-2.5 4.3-.4.5-.4.8 0 1.2.3.3 1 .9 1.5 1.5.7.8.9 1.4.5 1.7-.2.2-.5.2-.9.2h-2.8c-.5 0-.8-.1-1.2-.5l-1.8-1.9c-.5-.5-.9-.7-1.3-.7-.3 0-.5.2-.5.7v1.6c0 .5-.2.8-.8.8H11c-2.8 0-5.2-1.7-7-4.7C2.7 10.7 2.2 8.7 2.2 8c0-.4.2-.5.8-.5Z"/></svg></span><span><strong>ВКонтакте</strong><small>@whedeshka</small></span><span class="support-arrow">' + externalLinkIcon() + '</span></a><a class="support-link" href="https://t.me/whedeshka" target="_blank" rel="noopener noreferrer"><span class="support-app-icon support-telegram"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21.5 4.6-3.2 15c-.2 1.1-.8 1.3-1.7.8l-4.7-3.5-2.3 2.2c-.3.3-.5.5-1 .5l.3-4.8 8.8-8c.4-.3-.1-.5-.6-.2L6.2 13.5l-4.6-1.4c-1-.3-1-1 .2-1.5L19.7 3.8c.9-.3 2.1.2 1.8.8Z"/></svg></span><span><strong>Telegram</strong><small>@whedeshka</small></span><span class="support-arrow">' + externalLinkIcon() + '</span></a></section>';
      overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
      root.appendChild(overlay);
      return;
    }
    if (button.dataset.action === 'support-close') { root.querySelector('.support-overlay')?.remove(); return; }
    if (button.dataset.action === 'logout') return doSignOut();
    if (button.dataset.action === 'menu') { document.querySelector('.sidebar')?.classList.toggle('open'); document.querySelector('.sidebar-backdrop')?.classList.toggle('visible', document.querySelector('.sidebar')?.classList.contains('open')); return; }
    if (button.dataset.action === 'close-menu') { document.querySelector('.sidebar')?.classList.remove('open'); document.querySelector('.sidebar-backdrop')?.classList.remove('visible'); return; }

    if (button.dataset.action === 'open-suggestion-attachment') {
      if (state.role !== 'leader') return notify('Просматривать вложения предложений может только староста.', 'error');
      const suggestion = state.suggestions.find(item => item.id === button.dataset.suggestionId);
      const file = suggestion?.attachments?.[Number(button.dataset.attachmentIndex)];
      return openHomeworkAttachment(file);
    }

    if (button.dataset.action === 'close-suggestion-image') {
      root.querySelector('.suggestion-image-preview')?.remove();
      return;
    }

    if (button.dataset.action === 'open-task-attachment') {
      const task = state.tasks.find(item => item.id === button.dataset.taskId);
      const file = task?.attachments?.[Number(button.dataset.attachmentIndex)];
      return openHomeworkAttachment(file);
    }
    if (button.dataset.action === 'download-task-attachment') {
      const task = state.tasks.find(item => item.id === button.dataset.taskId);
      const file = task?.attachments?.[Number(button.dataset.attachmentIndex)];
      return downloadHomeworkAttachment(file);
    }

    if (button.dataset.action === 'open-lesson-homework') {
      state.selectedScheduleLessonId = button.dataset.id;
      renderWorkspace();
      root.querySelector('#homework-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    if (button.dataset.scheduleLesson !== undefined) {
      state.selectedScheduleLessonId = button.dataset.id;
      renderWorkspace();
      root.querySelector('#homework-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (button.dataset.action === 'show-all-homework') {
      state.selectedScheduleLessonId = null;
      renderWorkspace();
      root.querySelector('#homework-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    if (button.dataset.deadlineDate) {
      state.selectedDeadlineDate = button.dataset.deadlineDate;
      return renderWorkspace();
    }
    if (button.dataset.action === 'deadline-month') {
      const [year, month] = state.deadlineMonth.split('-').map(Number);
      const nextMonth = new Date(year, month - 1 + Number(button.dataset.offset || 0), 1, 12);
      state.deadlineMonth = [nextMonth.getFullYear(), String(nextMonth.getMonth() + 1).padStart(2, '0')].join('-');
      state.selectedDeadlineDate = [state.deadlineMonth, '01'].join('-');
      return renderWorkspace();
    }
    if (button.dataset.action === 'deadline-today') {
      state.deadlineMonth = today().slice(0, 7);
      state.selectedDeadlineDate = today();
      return renderWorkspace();
    }

    if (button.dataset.action === 'propose-task-edit') { state.editingTaskProposalId = button.dataset.id; state.taskProposalFiles = []; return refreshActiveTab(); }
    if (button.dataset.action === 'cancel-task-proposal') { state.editingTaskProposalId = null; state.taskProposalFiles = []; return refreshActiveTab(); }
    if (button.dataset.action === 'remove-task-proposal-file') { state.taskProposalFiles.splice(Number(button.dataset.index), 1); return refreshActiveTab(); }
    if (button.dataset.action === 'edit-task') { state.editingTaskId = button.dataset.id; state.editingTaskFilesFor = null; state.editingTaskFiles = { existing: [], added: [] }; return refreshActiveTab(); }
    if (button.dataset.action === 'cancel-edit-task') { state.editingTaskId = null; state.editingTaskFilesFor = null; state.editingTaskFiles = { existing: [], added: [] }; return refreshActiveTab(); }
    if (button.dataset.action === 'remove-task-existing-file') { state.editingTaskFiles.existing.splice(Number(button.dataset.index), 1); return refreshActiveTab(); }
    if (button.dataset.action === 'remove-task-added-file') { state.editingTaskFiles.added.splice(Number(button.dataset.index), 1); return refreshActiveTab(); }
    if (button.dataset.action === 'delete-task') return deleteTask(button.dataset.id);
    if (button.dataset.action === 'remove-suggestion-existing-file') {
      state.editingSuggestionFiles.existing.splice(Number(button.dataset.index), 1);
      return render();
    }
    if (button.dataset.action === 'remove-suggestion-added-file') {
      state.editingSuggestionFiles.added.splice(Number(button.dataset.index), 1);
      return render();
    }
    if (button.dataset.action === 'remove-task-file') {
      state.taskFiles.splice(Number(button.dataset.index), 1);
      updateSelectedTaskFiles();
      return;
    }
    if (button.dataset.action === 'download-material') return openGroupMaterial(button.dataset.id);
    if (button.dataset.action === 'close-material-preview') { root.querySelector('[data-material-preview-overlay]')?.remove(); return; }
    if (button.dataset.action === 'delete-material') return deleteGroupMaterial(button.dataset.id);
    if (button.dataset.action === 'delete-makeup') return deleteMakeup(button.dataset.id);
    if (button.dataset.action === 'edit-member-nickname') return openMemberNicknameDialog(button.dataset.userId, button.dataset.userName, button.dataset.currentNickname || '');
    if (button.dataset.action === 'close-member-nickname') { root.querySelector('[data-member-nickname-overlay]')?.remove(); return; }
    if (button.dataset.action === 'remove-group-member') return removeGroupMember(button.dataset.userId, button.dataset.userName);
    if (button.dataset.action === 'remove-member-avatar') return removeMemberAvatar(button.dataset.userId, button.dataset.userName);
    if (button.dataset.action === 'export-attendance-report') {
      const month = root.querySelector('#attendance-report-month')?.value || '';
      return exportAttendanceReport(month);
    }

    if (button.dataset.attendanceLesson) {
      state.selectedAttendanceLessonId = button.dataset.attendanceLesson;
      const selectedLesson = state.lessons.find(item => item.id === state.selectedAttendanceLessonId);
      const parts = selectedLesson ? attendanceParts(selectedLesson) : [];
      state.selectedAttendancePartKey = parts.length > 1 ? parts[0].partKey : null;
      renderWorkspace();
      root.querySelector('.attendance-register')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    if (button.dataset.attendancePart) {
      state.selectedAttendanceLessonId = button.dataset.lesson;
      state.selectedAttendancePartKey = button.dataset.attendancePart;
      return renderWorkspace();
    }
    if (button.dataset.attendanceAll) return saveAttendanceForAll(button.dataset.attendanceAll);
    if (button.dataset.officialStatus) {
      const partKey = button.dataset.partKey || null;
      const current = attendanceItemForPart(
        state.attendanceRecords,
        button.dataset.lesson,
        button.dataset.student,
        partKey,
        'studentId'
      );
      const hasExactPartRecord = state.attendanceRecords.some(item =>
        item.studentId === button.dataset.student &&
        item.lessonId === button.dataset.lesson &&
        item.lessonDate === state.attendanceDate &&
        (partKey ? item.partKey === partKey : !item.partKey)
      );
      const status = current?.status === button.dataset.officialStatus
        ? (partKey && !hasExactPartRecord ? 'unmarked' : '')
        : button.dataset.officialStatus;
      return saveOfficialAttendance(button.dataset.student, button.dataset.lesson, status, partKey);
    }
    if (button.dataset.action === 'mark-all-present') return markAllPresent(button.dataset.lesson, button.dataset.partKey || null);
    if (button.dataset.action === 'excuse-all-missed') return excuseMissedStudents(button.dataset.lesson, null, button.dataset.partKey || null);
    if (button.dataset.attendance) return saveAttendance(button.dataset.lesson, button.dataset.attendance, button.dataset.partKey || null);

    if (button.dataset.action === 'open-lesson-cell') {
      state.scheduleEditorSlot = {
        weekNumber: Number(button.dataset.week),
        weekday: Number(button.dataset.day),
        periodIndex: Number(button.dataset.period)
      };
      renderWorkspace();
      root.querySelector('#lesson-form input[name="subject"]')?.focus();
      return;
    }
    if (button.dataset.action === 'cancel-lesson-cell') {
      state.scheduleEditorSlot = null;
      renderWorkspace();
      return;
    }
    if (button.dataset.action === 'delete-lesson') return deleteLesson(button.dataset.id);
    if (button.dataset.action === 'copy-group-name') {
      try { await navigator.clipboard.writeText(state.group.name); notify('Название группы скопировано.', 'success'); }
      catch { notify('Название группы: ' + state.group.name); }
      return;
    }
    if (button.dataset.editSuggestion) { state.editingSuggestionId = button.dataset.editSuggestion; return render(); }
    if (button.hasAttribute('data-edit-cancel')) { state.editingSuggestionId = null; state.editingSuggestionFilesFor = null; state.editingSuggestionFiles = { existing: [], added: [] }; return render(); }
    if (button.dataset.review) return reviewSuggestion(button.dataset.id, button.dataset.review === 'approve');
    if (button.dataset.action === 'delete-task-comment') return deleteTaskComment(button.dataset.id);
  });

  root.addEventListener('submit', async event => {
    const form = event.target;
    if (!form.matches('form')) return;
    event.preventDefault();
    if (state.busy) return;
    if (form.id === 'auth-form') return submitAuth(form);
    if (form.id === 'admin-password-reset-form') return submitAdminPasswordReset(form);
    if (form.id === 'announcement-form') return submitAnnouncement(form);
    if (form.id === 'profile-form') return saveProfile(form);
    if (form.id === 'username-form') return saveUsername(form);
    if (form.id === 'password-form') return savePassword(form);
    if (form.id === 'create-group') return createGroup(form);
    if (form.id === 'join-group') return joinGroup(form);
    if (form.matches('[data-suggestion-edit]')) return saveSuggestionEdits(form);
    if (form.matches('[data-task-comment]')) return submitTaskComment(form);
    if (form.matches('[data-task-proposal]')) return submitTaskEditProposal(form);
    if (form.matches('[data-task-edit]')) return saveTaskEdits(form);
    if (form.id === 'task-form') return submitTask(form);
    if (form.id === 'lesson-form') return submitLesson(form);
    if (form.id === 'cycle-form') return saveCycle(form);
    if (form.id === 'group-academic-form') return saveGroupAcademicInfo(form);
    if (form.matches('[data-member-nickname-form]')) return saveGroupMemberNickname(form);
    if (form.id === 'material-upload-form') return uploadGroupMaterial(form);
    if (form.id === 'material-link-form') return addGroupMaterialLink(form);
    if (form.id === 'makeup-form') return submitMakeup(form);
  });

  root.addEventListener('input', event => {
    if (event.target.matches('[data-homework-search]')) { state.homeworkSearch = event.target.value; const pos = event.target.selectionStart; refreshActiveTab(); const next = root.querySelector('[data-homework-search]'); next?.focus(); next?.setSelectionRange(pos, pos); }
    if (event.target.matches('[data-library-search]')) { state.librarySearch = event.target.value; const pos = event.target.selectionStart; refreshActiveTab(); const next = root.querySelector('[data-library-search]'); next?.focus(); next?.setSelectionRange(pos, pos); }
  });

  root.addEventListener('change', async event => {
    if (event.target.matches('[data-homework-subject]')) { state.homeworkSubjectFilter = event.target.value; return refreshActiveTab(); }
    if (event.target.matches('[data-library-subject]')) { state.librarySubjectFilter = event.target.value; return refreshActiveTab(); }
    if (event.target.matches('[data-duty-lesson]')) {
      const saveButton = root.querySelector('[data-action="save-duty-setup"]');
      if (saveButton) {
        saveButton.disabled = root.querySelectorAll('[data-duty-lesson]:checked').length === 0;
      }
      return;
    }
    if (event.target.dataset.avatarFor) {
      const file = event.target.files?.[0];
      const userId = event.target.dataset.avatarFor;
      event.target.value = '';
      if (file) return uploadMemberAvatar(file, userId);
    }
    if (event.target.id === 'profile-avatar-file') {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) return uploadProfileAvatar(file);
    }
    if (event.target.matches('[data-suggestion-edit] [name="newAttachments"]')) {
      const picked = Array.from(event.target.files || []);
      const current = state.editingSuggestionFiles.added;
      for (const file of picked) {
        if (!current.some(item => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified)) current.push(file);
      }
      if (state.editingSuggestionFiles.existing.length + current.length > 10) {
        current.splice(Math.max(0, 10 - state.editingSuggestionFiles.existing.length));
        notify('Можно прикрепить не более 10 файлов.', 'error');
      }
      event.target.value = '';
      return render();
    }
    if (event.target.matches('[data-task-proposal] [name="newAttachments"]')) {
      const picked = Array.from(event.target.files || []);
      const current = state.taskProposalFiles || (state.taskProposalFiles = []);
      for (const file of picked) {
        const duplicate = current.some(item => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified);
        if (!duplicate && current.length < 10) current.push(file);
      }
      event.target.value = '';
      if (current.length >= 10 && picked.length) notify('Достигнут лимит: не более 10 файлов.', 'info');
      if (current.some(file => file.size > 20 * 1024 * 1024)) {
        state.taskProposalFiles = current.filter(file => file.size <= 20 * 1024 * 1024);
        notify('Размер каждого файла не должен превышать 20 МБ.', 'error');
      }
      return refreshActiveTab();
    }
    if (event.target.matches('[data-task-edit] [name="newAttachments"]')) {
      const picked = Array.from(event.target.files || []);
      const files = state.editingTaskFiles;
      for (const file of picked) {
        const duplicate = [...files.existing, ...files.added].some(item => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified);
        if (!duplicate) files.added.push(file);
      }
      event.target.value = '';
      if (files.existing.length + files.added.length > 10) {
        files.added.splice(Math.max(0, 10 - files.existing.length));
        notify('Можно прикрепить не более 10 файлов.', 'error');
      }
      if (files.added.some(file => file.size > 20 * 1024 * 1024)) {
        files.added = files.added.filter(file => file.size <= 20 * 1024 * 1024);
        notify('Размер каждого файла не должен превышать 20 МБ.', 'error');
      }
      return refreshActiveTab();
    }
    if (event.target.matches('#task-form [name="attachments"]')) {
      const picked = Array.from(event.target.files || []);
      const current = state.taskFiles || (state.taskFiles = []);
      for (const file of picked) {
        const duplicate = current.some(item => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified);
        if (!duplicate) current.push(file);
      }
      event.target.value = '';
      if (current.length > 10) {
        current.splice(10);
        notify('Можно прикрепить не более 10 файлов.', 'error');
      }
      updateSelectedTaskFiles();
      return;
    }
    if (state.busy) return;
    if (event.target.matches('[data-progress]')) return updateProgress(event.target);
    if (event.target.id === 'attendance-date' && event.target.value) {
      state.attendanceDate = event.target.value;
      state.selectedAttendanceLessonId = null;
      state.selectedAttendancePartKey = null;
      try {
        await loadWorkspace();
        refreshActiveTab();
        subscribeToLiveHomework();
      } catch (error) { notify(error.message, 'error'); }
    }
    if (event.target.id === 'group-switch') {
      try { await selectGroup(event.target.value); }
      catch (error) { notify(error.message, 'error'); }
    }
  });
}

async function submitAdminPasswordReset(form) {
  if (!state.isAdmin) return notify('Нет доступа.', 'error');
  const username = normalizeUsername(new FormData(form).get('username'));
  if (!validUsername(username)) return notify('Проверь логин пользователя.', 'error');
  setBusy(true);
  try {
    const { data, error } = await supabase.functions.invoke('admin-reset-user-password', {
      body: { username }
    });
    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    if (!data?.temporaryPassword) throw new Error('Сервер не вернул временный пароль.');
    state.adminResetResult = data;
    renderAdminStandalone();
    notify('Пароль успешно сброшен.', 'success');
  } catch (error) {
    notify(error.message || 'Не удалось сбросить пароль.', 'error');
  } finally {
    setBusy(false);
  }
}

async function saveGroupAcademicInfo(form) {
  if (state.role !== 'leader' || !state.group?.id) return;
  const data = new FormData(form);
  const specialty = String(data.get('specialty') || '').trim();
  const courseValue = String(data.get('course') || '').trim();
  const course = courseValue ? Number(courseValue) : null;
  if (course !== null && (!Number.isInteger(course) || course < 1 || course > 6)) {
    return notify('Выбери курс от 1 до 6.', 'error');
  }
  setBusy(true);
  try {
    await updateDoc(doc(db, 'groups', state.group.id), {
      specialty,
      course,
      updatedAt: serverTimestamp()
    });
    state.group = { ...state.group, specialty, course };
    notify('Данные для ведомости сохранены.', 'success');
    refreshActiveTab();
  } catch (error) {
    notify(error.message || 'Не удалось сохранить данные группы.', 'error');
  } finally {
    setBusy(false);
  }
}

async function saveCycle(form) {
  const value = new FormData(form).get('studyCycleStart');
  if (!value) return;
  const date = new Date(value + 'T00:00:00');
  if (date.getDay() !== 1) return notify('Выбери понедельник.', 'error');
  setBusy(true);
  try {
    await updateDoc(doc(db, 'groups', state.group.id), {
      studyCycleStart: value,
      updatedAt: serverTimestamp()
    });
    state.group.studyCycleStart = value;
    notify('Учебный цикл сохранён.', 'success');
  } catch (error) {
    notify(error.message || 'Не удалось сохранить учебный цикл.', 'error');
  } finally {
    setBusy(false);
  }
}

async function doSignOut() {
  setBusy(true);
  stopLiveHomeworkUpdates();
  try {
    await markPresenceOffline();
    stopPresenceTracking();
    await signOutFromSupabase();
    state.user = null;
    state.group = null;
    state.activeMembership = null;
    renderAuth();
  } catch (error) {
    notify(error.message || 'Не удалось выйти.', 'error');
  } finally { setBusy(false); }
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  state.installPrompt = event;
  if (state.user && state.tab === 'install') refreshActiveTab();
});
window.addEventListener('appinstalled', () => {
  state.installPrompt = null;
  if (state.user && state.tab === 'install') refreshActiveTab();
});

function start() {
  applyTheme(state.theme);
  if (!start.clockRefresh) {
    start.clockRefresh = setInterval(() => {
      if (!state.user || !state.group) return;
      // Never redraw any section while the user is entering or has unsaved form data.
      if (hasUnsavedFormDraft()) return;
      const minuteKey = Math.floor(Date.now() / 60000);
      if (state.lastClockMinute === minuteKey) return;
      state.lastClockMinute = minuteKey;
      if (state.tab === 'overview' || state.tab === 'schedule' || state.tab === 'tasks') refreshActiveTab();
    }, 10000);
  }
  bindEvents();
  if (!supabaseConfigured) return renderSetup();
  supabase.auth.onAuthStateChange((_event, session) => {
    queueMicrotask(async () => {
      try { await boot(session?.user ?? null); }
      catch (error) {
        console.error(error);
        renderAuth('login', 'Не удалось загрузить данные: ' + (error.message || 'неизвестная ошибка'));
      }
    });
  });
  supabase.auth.getSession().then(({ data, error }) => {
    if (error) throw error;
    if (!data.session) renderAuth();
  }).catch(error => renderAuth('login', error.message));
}

start();
