/* ================= CONFIG & API CLIENT ================= */
const API_BASE_URL = 'http://127.0.0.1:8000/api/v1'; 

class ApiClient {
  constructor() {
    this.token = localStorage.getItem('access_token');
    this.user = JSON.parse(localStorage.getItem('user_profile')) || null;
  }

  async login(username, password) {
    const formData = new URLSearchParams();
    formData.append('username', username);
    formData.append('password', password);

    try {
      const res = await fetch(`${API_BASE_URL}/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formData
      });
      if (!res.ok) throw new Error('Auth failed');
      const data = await res.json();
      this.token = data.access_token;
      localStorage.setItem('access_token', this.token);
      await this.fetchProfile();
      return true;
    } catch (e) {
      console.error(e);
      alert('Ошибка авторизации');
      return false;
    }
  }

  async fetchProfile() {
    const res = await this.request('/auth/user-profile');
    if (res) {
      this.user = res;
      localStorage.setItem('user_profile', JSON.stringify(res));
    }
  }

  async request(endpoint, options = {}) {
    if (!this.token && endpoint !== '/auth/token') {
      const username = prompt("Введите email для входа:");
      const password = prompt("Введите пароль:");
      if(username && password) await this.login(username, password);
    }

    const headers = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.token}`,
      ...options.headers
    };

    try {
      const res = await fetch(`${API_BASE_URL}${endpoint}`, { ...options, headers });
      if (res.status === 204) return true; 
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.detail ? JSON.stringify(err.detail) : 'API Error');
      }
      return await res.json();
    } catch (error) {
      console.error(`Request failed: ${endpoint}`, error);
      alert(`Ошибка: ${error.message}`);
      return null;
    }
  }
}

const api = new ApiClient();

/* ================= STATE & HELPERS ================= */
let currentDate = new Date();
let currentMode = 'calendar'; // 'calendar' | 'shifts'
let currentShiftsWeek = new Date();

let resources = {
  locations: [],
  services: [], 
  users: [],
  appointments: []
};

let eventsCache = {}; 
let shiftsCache = {};

let editContext = null;
let currentShiftEditContext = null;
let exchangeRequests = JSON.parse(localStorage.getItem('exchangeRequests')) || [];

/* --- Date Helpers --- */
function fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseYMD(s) {
  return new Date(s + 'T00:00:00');
}

function combineDateTime(dateStr, timeStr) {
  return new Date(`${dateStr}T${timeStr}:00`).toISOString();
}

function extractTime(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

function getMonday(date) {
  const d = new Date(date);
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  return new Date(d.setDate(diff));
}

function daysInMonth(month, year) {
  return new Date(year, month + 1, 0).getDate();
}

function formatDisplayDate(date) {
  return date.toLocaleString('ru', { day: 'numeric', month: 'long', year: 'numeric' });
}

function formatShortDate(date) {
  return date.toLocaleString('ru', { day: 'numeric', month: 'short' });
}

/* ================= DATA FETCHING ================= */

async function fetchResources() {
  const data = await api.request('/booking/resources');
  if (data) {
    resources.locations = data.locations;
    resources.services = data.services;
    resources.users = data.users;
    resources.appointments = data.appointments;
  }
}

async function fetchSchedule(start, end) {
  const params = new URLSearchParams({
    start_date: start.toISOString(),
    end_date: end.toISOString()
  });

  const data = await api.request(`/schedule/general?${params.toString()}`);
  
  eventsCache = {}; 
  
  if (data) {
    data.forEach(item => {
      const dateKey = fmtDate(new Date(item.start_time));
      if (!eventsCache[dateKey]) eventsCache[dateKey] = [];
      
      const startTime = extractTime(item.start_time);
      const endTime = extractTime(item.end_time);

      let name = item.title || 'Событие';
      let className = '';
      
      if (item.type === 'Booking') {
        name = `Запись: ${item.title || 'Клиент'} - ${item.user_name || '?'}`;
        className = 'purple';
      } else if (item.type === 'Shift') {
        name = `Смена: ${startTime}-${endTime}`;
      }

      eventsCache[dateKey].push({
        id: item.id,
        type: item.type,
        name: name,
        comment: item.comment,
        time: startTime,
        endTime: endTime,
        fullStart: item.start_time,
        fullEnd: item.end_time,
        location: item.location_name,
        service: item.service_name,
        user: item.user_name,
        className: className,
        deal_id: item.deal_id
      });
    });
  }
}

async function fetchShiftsForGrid(start, end) {
  const params = new URLSearchParams({
    start_date: start.toISOString(),
    end_date: end.toISOString()
  });

  const data = await api.request(`/schedule/general?${params.toString()}`);
  shiftsCache = {};
  
  if (data) {
    data.filter(i => i.type === 'Shift').forEach(shift => {
      const dateKey = fmtDate(new Date(shift.start_time));
      if (shift.user_id) {
        const key = `${shift.user_id}-${dateKey}`;
        shiftsCache[key] = {
          id: shift.id,
          time: `${extractTime(shift.start_time)} - ${extractTime(shift.end_time)}`,
          location: shift.location_name,
          service: shift.service_name,
          employeeId: shift.user_id,
          employeeName: shift.user_name,
          fullStart: shift.start_time,
          fullEnd: shift.end_time,
          locationId: shift.location_id
        };
      }
    });
  }
}

/* ================= VIEW SWITCHING LOGIC (FIXED) ================= */

function updateButtonsVisibility() {
  const isCalendar = currentMode === 'calendar';
  document.getElementById('addEventBtn').style.display = isCalendar ? 'flex' : 'none';
  document.getElementById('openClientModal').style.display = isCalendar ? 'flex' : 'none';
  document.getElementById('swapBtn').style.display = isCalendar ? 'flex' : 'none';
  document.getElementById('addShiftBtn').style.display = isCalendar ? 'none' : 'flex';
}

function switchToCalendarMode() {
  currentMode = 'calendar';
  updateButtonsVisibility();
  
  // Кнопки навигации
  document.getElementById('personalCalendarBtn').classList.add('active');
  document.getElementById('shiftsManagementBtn').classList.remove('active');
  
  // 1. Показываем табы календаря (День/Неделя/Месяц)
  document.querySelector('.tabs-container').style.display = 'flex';
  
  // 2. Скрываем блок управления сменами
  document.getElementById('shiftsView').style.display = 'none';
  
  // 3. Восстанавливаем активную вкладку календаря
  const activeTab = document.querySelector('.tab-switch.active');
  const tabId = activeTab ? activeTab.dataset.tab : 'monthView';
  
  // Скрываем все виды календаря, потом показываем нужный
  document.getElementById('monthView').style.display = 'none';
  document.getElementById('weekView').style.display = 'none';
  document.getElementById('dayView').style.display = 'none';
  
  document.getElementById(tabId).style.display = 'block';
  
  // Показываем навигацию месяца только если выбран месяц
  document.getElementById('monthNav').style.display = (tabId === 'monthView') ? 'flex' : 'none';
  
  // Обновляем данные
  updateAllViews();
}

async function switchToShiftsMode() {
  currentMode = 'shifts';
  updateButtonsVisibility();
  
  // Кнопки навигации
  document.getElementById('personalCalendarBtn').classList.remove('active');
  document.getElementById('shiftsManagementBtn').classList.add('active');
  
  // 1. Скрываем навигацию календаря (табы)
  document.querySelector('.tabs-container').style.display = 'none';
  
  // 2. ЖЕСТКО СКРЫВАЕМ все блоки календаря (Месяц, Неделя, День)
  document.getElementById('monthView').style.display = 'none';
  document.getElementById('weekView').style.display = 'none';
  document.getElementById('dayView').style.display = 'none';
  
  // 3. Показываем только блок смен
  document.getElementById('shiftsView').style.display = 'block';
  
  // Рендерим и обновляем инфо-панель
  await renderShiftsView();
  
  document.getElementById('panelTitle').textContent = 'Управление сменами';
  document.getElementById('panelSub').textContent = 'Расписание сотрудников';
  document.getElementById('panelContent').innerHTML = `
     <div style="background: #f0f7ff; padding: 16px; border-radius: 8px; border-left: 4px solid var(--accent);">
      <div style="font-weight: 600; margin-bottom: 12px; font-size: 15px;"> Статистика: </div>
      <div style="font-size: 14px; margin-bottom: 10px;">• Сотрудников: ${resources.users.length}</div>
      <div style="font-size: 14px;">• Локаций: ${resources.locations.length}</div>
    </div>
  `;
}

/* ================= RENDERING ================= */

async function updateAllViews() {
  if (currentMode === 'calendar') {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    const start = new Date(year, month - 1, 1);
    const end = new Date(year, month + 2, 0);

    await fetchSchedule(start, end);
    
    renderMonth();
    renderWeek();
    renderDay();
    showEvents(fmtDate(currentDate));
  } else if (currentMode === 'shifts') {
    renderShiftsView();
  }
  
  updateNotificationsBadge();
  updateRequestsBadge();
}

/* Render Month */
function renderMonth() {
  const monthGrid = document.getElementById('monthGrid');
  if (!monthGrid) return;
  monthGrid.innerHTML = '';
  document.getElementById('monthLabel').textContent = currentDate.toLocaleString('ru', { month: 'long', year: 'numeric' });
  
  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const firstDayIndex = new Date(year, month, 1).getDay();
  let shift = firstDayIndex === 0 ? 6 : firstDayIndex - 1;
  const totalDays = daysInMonth(month, year);

  for (let i = 0; i < 35; i++) {
    const cell = document.createElement('div');
    cell.className = 'month-cell';
    if (i >= shift && i < shift + totalDays) {
      const dayNum = i - shift + 1;
      const d = new Date(year, month, dayNum);
      const key = fmtDate(d);
      cell.dataset.date = key;
      
      const numberDiv = document.createElement('div');
      numberDiv.className = 'month-cell-number';
      numberDiv.textContent = dayNum;
      cell.appendChild(numberDiv);

      if (eventsCache[key]) {
        eventsCache[key].forEach(ev => {
          if(ev.type === 'Shift') return;
          const evEl = document.createElement('div');
          evEl.className = 'event-box';
          if (ev.className) evEl.classList.add(ev.className);
          evEl.textContent = (ev.time ? ev.time + ' ' : '') + ev.name.replace('Запись: ', '');
          evEl.dataset.id = ev.id;
          evEl.dataset.date = key;
          evEl.addEventListener('click', (e) => {
            e.stopPropagation();
            showEventDetails(ev.id, key);
          });
          cell.appendChild(evEl);
        });
      }
      cell.addEventListener('click', () => {
        currentDate = parseYMD(key);
        updateAllViews(); 
      });
    }
    monthGrid.appendChild(cell);
  }
}

/* Render Week */
function renderWeek() {
  const weekHeader = document.getElementById('weekHeader');
  const weekBody = document.getElementById('weekBody');
  if (!weekHeader || !weekBody) return;
  weekHeader.innerHTML = '';
  weekBody.innerHTML = '';

  const monday = getMonday(currentDate);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  document.getElementById('weekRangeLabel').textContent =
    `${monday.getDate()} ${monday.toLocaleString('ru', { month: 'short' })} — ${sunday.getDate()} ${sunday.toLocaleString('ru', { month: 'short' })}`;

  const empty = document.createElement('div');
  empty.style.height = '28px';
  weekHeader.appendChild(empty);

  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const col = document.createElement('div');
    col.style.textAlign = 'center';
    col.innerHTML = `<div style="font-weight:700">${d.toLocaleString('ru', { weekday: 'short' })}</div><div style="font-size:12px;color:var(--muted)">${d.getDate()} ${d.toLocaleString('ru', { month: 'short' })}</div>`;
    weekHeader.appendChild(col);
  }

  for (let h = 8; h <= 19; h++) {
    const timeLabel = document.createElement('div');
    timeLabel.className = 'time-col';
    timeLabel.textContent = String(h).padStart(2, '0') + ':00';
    weekBody.appendChild(timeLabel);

    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const key = fmtDate(d);
      const slotWrap = document.createElement('div');
      slotWrap.className = 'slot';
      slotWrap.dataset.date = key;
      slotWrap.dataset.time = String(h).padStart(2, '0') + ':00';
      weekBody.appendChild(slotWrap);
    }
  }

  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const key = fmtDate(d);
    if (eventsCache[key]) {
      eventsCache[key].forEach(ev => {
        if(ev.type === 'Shift') return;
        const hour = ev.time.split(':')[0]; 
        const selector = `[data-date="${key}"][data-time="${hour}:00"]`;
        const slot = weekBody.querySelector(selector);
        if (slot) {
          const evEl = document.createElement('div');
          evEl.className = 'slot-event';
          if (ev.className) evEl.classList.add(ev.className);
          evEl.textContent = ev.name.replace('Запись: ', '');
          evEl.dataset.id = ev.id;
          evEl.addEventListener('click', (e) => {
            e.stopPropagation();
            showEventDetails(ev.id, key);
          });
          slot.appendChild(evEl);
        }
      });
    }
  }
}

/* Render Day */
function renderDay() {
  const dayBody = document.getElementById('dayBody');
  if (!dayBody) return;
  dayBody.innerHTML = '';
  const key = fmtDate(currentDate);

  document.getElementById('dayLabel').textContent = currentDate.toLocaleString('ru', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  for (let h = 8; h <= 19; h++) {
    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.gap = '8px';
    row.style.alignItems = 'flex-start';
    row.style.marginBottom = '8px';

    const timeLabel = document.createElement('div');
    timeLabel.style.width = '60px';
    timeLabel.style.textAlign = 'right';
    timeLabel.style.paddingRight = '8px';
    timeLabel.style.color = 'var(--muted)';
    timeLabel.textContent = String(h).padStart(2, '0') + ':00';

    const slot = document.createElement('div');
    slot.className = 'slot';
    slot.dataset.date = key;
    slot.dataset.time = String(h).padStart(2, '0') + ':00';
    slot.style.flex = '1';

    row.appendChild(timeLabel);
    row.appendChild(slot);
    dayBody.appendChild(row);
  }

  if (eventsCache[key]) {
    eventsCache[key].forEach(ev => {
      if(ev.type === 'Shift') return;
      const hour = ev.time.split(':')[0];
      const slot = dayBody.querySelector(`[data-time="${hour}:00"]`);
      if (slot) {
        const evEl = document.createElement('div');
        evEl.className = 'slot-event';
        if (ev.className) evEl.classList.add(ev.className);
        evEl.textContent = ev.name.replace('Запись: ', '');
        evEl.dataset.id = ev.id;
        evEl.addEventListener('click', (e) => {
          e.stopPropagation();
          showEventDetails(ev.id, key);
        });
        slot.appendChild(evEl);
      }
    });
  }
}

function showEvents(dateKey) {
  const panelTitle = document.getElementById('panelTitle');
  const panelSub = document.getElementById('panelSub');
  const panelContent = document.getElementById('panelContent');

  const d = parseYMD(dateKey);
  panelTitle.textContent = `${d.getDate()} ${d.toLocaleString('ru', { month: 'long' })} ${d.getFullYear()}`;
  panelSub.textContent = `События на эту дату`;
  panelContent.innerHTML = '';

  const list = eventsCache[dateKey] || [];
  const visibleEvents = list.filter(e => e.type !== 'Shift');

  if (visibleEvents.length === 0) {
    panelContent.innerHTML = `<div class="no-events">Нет событий</div>`;
    return;
  }

  const listEl = document.createElement('div');
  listEl.className = 'event-list';

  visibleEvents.forEach(ev => {
    const row = document.createElement('div');
    row.className = 'event-item';

    if (ev.type === 'Booking') {
      row.innerHTML = `
        <div class="event-client-name" style="font-weight: 600; font-size: 15px;">${ev.name.replace('Запись: ', '')}</div>
        ${ev.location ? `<div class="event-client-location" style="margin-top: 4px;">📍 ${ev.location}</div>` : ''}
        <div class="event-time" style="margin-top: 4px;">🕐 ${ev.time} - ${ev.endTime}</div>
        ${ev.user ? `<div style="margin-top: 4px; font-size: 14px; color: #4d82f3;">👤 ${ev.user}</div>` : ''}
      `;
    } else {
      row.innerHTML = `
        <div class="event-title">${ev.time ? ev.time + ' — ' : ''}${ev.name}</div>
        ${ev.comment ? `<div class="event-comment">${ev.comment}</div>` : ''}
      `;
    }

    row.addEventListener('click', () => showEventDetails(ev.id, dateKey));
    listEl.appendChild(row);
  });

  panelContent.appendChild(listEl);
}

function showEventDetails(eventId, dateKey) {
  const panelTitle = document.getElementById('panelTitle');
  const panelSub = document.getElementById('panelSub');
  const panelContent = document.getElementById('panelContent');

  const ev = (eventsCache[dateKey] || []).find(e => e.id === eventId);
  if (!ev) return;

  panelTitle.textContent = 'Детали события';

  if (ev.type === 'Booking') {
    panelSub.textContent = 'Запись клиента';
    panelContent.innerHTML = `
      <div class="event-details-content">
        <div><strong>Название:</strong> ${ev.name.replace('Запись: ', '')}</div>
        ${ev.location ? `<div><strong>Локация:</strong> ${ev.location}</div>` : ''}
        ${ev.service ? `<div><strong>Услуга:</strong> ${ev.service}</div>` : ''}
        <div><strong>Время:</strong> ${ev.time} - ${ev.endTime}</div>
        <div><strong>Исполнитель:</strong> ${ev.user || '-'}</div>
        ${ev.deal_id ? `<div><strong>ID Сделки:</strong> ${ev.deal_id}</div>` : ''}
      </div>
      <div class="event-actions">
        <button class="btn btn-gray" onclick="deleteEvent('${eventId}', '${ev.type}')">Удалить</button>
      </div>
    `;
  } else if (ev.type === 'Personal') {
    panelSub.textContent = 'Личное событие';
    panelContent.innerHTML = `
      <div class="event-details-content">
        <div><strong>Название:</strong> ${ev.name}</div>
        <div><strong>Время:</strong> ${ev.time} - ${ev.endTime}</div>
        ${ev.comment ? `<div><strong>Комментарий:</strong> ${ev.comment}</div>` : ''}
      </div>
      <div class="event-actions">
        <button class="btn btn-gray" onclick="deleteEvent('${eventId}', '${ev.type}')">Удалить</button>
      </div>
    `;
  }
}

async function deleteEvent(id, type) {
  if (!confirm('Удалить событие?')) return;
  
  let endpoint = '';
  if (type === 'Personal') endpoint = `/calendar/personal-slots/${id}`;
  else if (type === 'Booking') {
    alert('Удаление записи клиента пока доступно только через CRM');
    return;
  } else if (type === 'Shift') endpoint = `/shifts/${id}`;

  if (endpoint) {
    const success = await api.request(endpoint, { method: 'DELETE' });
    if (success) updateAllViews();
  }
}

/* ================= MODALS & FORMS ================= */

function openCreateModal(defaultDate = null) {
  const d = defaultDate ? parseYMD(defaultDate) : new Date();
  document.getElementById('evStartDate').value = fmtDate(d);
  document.getElementById('evEndDate').value = fmtDate(d);
  populateTimeSelect(document.getElementById('evStartTime'));
  populateTimeSelect(document.getElementById('evEndTime'), 9);
  document.getElementById('modal').style.display = 'flex';
  document.getElementById('modal').setAttribute('aria-hidden', 'false');
}

async function savePersonalEvent() {
  const name = document.getElementById('evName').value;
  const comment = document.getElementById('evComment').value;
  const startDate = document.getElementById('evStartDate').value;
  const startTime = document.getElementById('evStartTime').value;
  const endDate = document.getElementById('evEndDate').value;
  const endTime = document.getElementById('evEndTime').value;

  if (!name || !startDate || !startTime || !endTime) return alert('Заполните обязательные поля');

  const startIso = combineDateTime(startDate, startTime);
  const endIso = combineDateTime(endDate, endTime);

  const payload = {
    title: name,
    comment: comment,
    start_time: startIso,
    end_time: endIso,
    user_id: api.user.user_id 
  };

  const res = await api.request('/calendar/personal-slots', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

  if (res) {
    document.getElementById('modal').style.display = 'none';
    updateAllViews();
  }
}

function openClientModal() {
  document.getElementById('clientDate').value = fmtDate(currentDate);
  populateTimeSelect(document.getElementById('clientTime'), 8, 20, 15);
  
  const locSelect = document.getElementById('clientLocation');
  const deptSelect = document.getElementById('clientDept'); 
  
  locSelect.innerHTML = '<option selected disabled>Выберите локацию</option>';
  resources.locations.forEach(l => {
    locSelect.innerHTML += `<option value="${l.id}">${l.name}</option>`;
  });

  deptSelect.innerHTML = '<option selected disabled>Выберите услугу/отдел</option>';
  resources.services.forEach(s => {
    deptSelect.innerHTML += `<option value="${s.id}">${s.name}</option>`;
  });

  document.getElementById('clientModal').style.display = 'flex';
  document.getElementById('clientModal').setAttribute('aria-hidden', 'false');
}

async function saveClientBooking() {
  const title = document.getElementById('clientTitle').value;
  const locId = document.getElementById('clientLocation').value;
  const serviceId = document.getElementById('clientDept').value;
  const date = document.getElementById('clientDate').value;
  const time = document.getElementById('clientTime').value;
  const userName = document.getElementById('clientName').value;

  if (!title || !locId || !serviceId || !date || !time) return alert('Заполните все поля');

  let userId = api.user.user_id; 
  const startIso = combineDateTime(date, time);
  
  const payload = {
    booking_name: title,
    location_id: locId,
    service_id: serviceId,
    user_id: userId,
    start_time: startIso,
    deal_id: 0, 
    comment: `Записал: ${userName}`
  };

  const res = await api.request('/booking/create', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

  if (res) {
    document.getElementById('clientModal').style.display = 'none';
    updateAllViews();
  }
}

/* ================= SHIFTS VIEW ================= */

async function renderShiftsView() {
  const shiftsGrid = document.getElementById('shiftsGrid');
  const shiftsDateRange = document.getElementById('shiftsDateRange');
  
  const monday = getMonday(currentShiftsWeek);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  
  await fetchShiftsForGrid(monday, sunday);

  shiftsDateRange.textContent = `${formatShortDate(monday)} - ${formatShortDate(sunday)} ${sunday.getFullYear()}`;
  shiftsGrid.innerHTML = '';

  const weekDates = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    weekDates.push(d);
  }

  const headerRow = document.createElement('div');
  headerRow.className = 'shifts-header';
  headerRow.textContent = 'Сотрудник / Дата';
  shiftsGrid.appendChild(headerRow);

  weekDates.forEach(date => {
    const dh = document.createElement('div');
    dh.className = 'shifts-day-header';
    dh.innerHTML = `<div>${date.toLocaleString('ru', {weekday:'short'})}</div><div class="shifts-day-date">${date.getDate()}</div>`;
    shiftsGrid.appendChild(dh);
  });

  resources.users.forEach(user => {
    const uHeader = document.createElement('div');
    uHeader.className = 'shifts-employee-header';
    uHeader.innerHTML = `
      <div class="shifts-employee-avatar">${user.name.substring(0,2).toUpperCase()}</div>
      <div>${user.name}</div>
    `;
    shiftsGrid.appendChild(uHeader);

    weekDates.forEach(date => {
      const dateKey = fmtDate(date);
      const cell = document.createElement('div');
      cell.className = 'shifts-cell';
      
      const shiftKey = `${user.id}-${dateKey}`;
      const shift = shiftsCache[shiftKey];

      if (shift) {
        cell.innerHTML = `
          <div class="shift-content">
            <div class="shift-time">${shift.time}</div>
            <div class="shift-location">${shift.location || ''}</div>
          </div>
        `;
        cell.addEventListener('click', () => openShiftEditModal(user, date, shift));
      } else {
        cell.className += ' empty';
        cell.innerHTML = '<div>+</div>';
        cell.addEventListener('click', () => openShiftEditModal(user, date, null));
      }
      shiftsGrid.appendChild(cell);
    });
  });
}

function initAddShiftModal() {
  const sel = document.getElementById('addShiftEmployee');
  sel.innerHTML = '<option selected disabled>Выберите сотрудника</option>';
  resources.users.forEach(u => {
    sel.innerHTML += `<option value="${u.id}">${u.name}</option>`;
  });
  
  const locSel = document.getElementById('addShiftLocation');
  locSel.innerHTML = '<option selected disabled>Выберите локацию</option>';
  resources.locations.forEach(l => {
    locSel.innerHTML += `<option value="${l.id}">${l.name}</option>`;
  });

  document.getElementById('addShiftDate').value = fmtDate(new Date());
}

async function saveNewShift() {
  const userId = document.getElementById('addShiftEmployee').value;
  const date = document.getElementById('addShiftDate').value;
  const startT = document.getElementById('addShiftStartTime').value;
  const endT = document.getElementById('addShiftEndTime').value;
  const locId = document.getElementById('addShiftLocation').value;

  if(!userId || !date || !startT || !endT || !locId) return alert('Заполните данные');

  const payload = {
    user_id: userId,
    location_id: locId,
    start_time: combineDateTime(date, startT),
    end_time: combineDateTime(date, endT),
    comment: ''
  };

  const res = await api.request('/shifts', {
    method: 'POST',
    body: JSON.stringify(payload)
  });

  if (res) {
    document.getElementById('addShiftModal').style.display = 'none';
    renderShiftsView();
  }
}

function openShiftEditModal(user, date, existingShift) {
  const modal = document.getElementById('shiftEditModal');
  const startInp = document.getElementById('shiftStartTime');
  const endInp = document.getElementById('shiftEndTime');
  const locSel = document.getElementById('shiftLocation');
  
  locSel.innerHTML = '<option disabled>Локация</option>';
  resources.locations.forEach(l => locSel.innerHTML += `<option value="${l.id}">${l.name}</option>`);

  document.getElementById('shiftEmployeeName').textContent = user.name;
  document.getElementById('shiftEditDate').textContent = formatDisplayDate(date);
  
  currentShiftEditContext = { user, date: fmtDate(date), shiftId: existingShift?.id };

  if (existingShift) {
    const times = existingShift.time.split(' - ');
    startInp.value = times[0];
    endInp.value = times[1];
    locSel.value = existingShift.locationId || resources.locations[0]?.id;
    document.getElementById('deleteShift').style.display = 'block';
  } else {
    startInp.value = '09:00';
    endInp.value = '18:00';
    document.getElementById('deleteShift').style.display = 'none';
  }

  modal.style.display = 'flex';
  modal.setAttribute('aria-hidden', 'false');
}

async function saveShiftEdit() {
  const startT = document.getElementById('shiftStartTime').value;
  const endT = document.getElementById('shiftEndTime').value;
  const locId = document.getElementById('shiftLocation').value;
  const { shiftId, user, date } = currentShiftEditContext;

  const payload = {
    start_time: combineDateTime(date, startT),
    end_time: combineDateTime(date, endT),
    location_id: locId,
    user_id: user.id
  };

  let res;
  if (shiftId) {
    res = await api.request(`/shifts/${shiftId}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
  } else {
    res = await api.request('/shifts', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  if (res) {
    document.getElementById('shiftEditModal').style.display = 'none';
    renderShiftsView();
  }
}

async function deleteShiftEdit() {
  if (currentShiftEditContext?.shiftId) {
    await deleteEvent(currentShiftEditContext.shiftId, 'Shift');
    document.getElementById('shiftEditModal').style.display = 'none';
    renderShiftsView();
  }
}

/* ================= UTILS & INITIALIZATION ================= */

function populateTimeSelect(select, fromHour = 8, toHour = 21, stepMin = 30) {
  select.innerHTML = '';
  const start = fromHour * 60;
  const end = toHour * 60;
  for (let m = start; m <= end; m += stepMin) {
    const h = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    const val = `${h}:${mm}`;
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = val;
    select.appendChild(opt);
  }
}

function updateNotificationsBadge() {
  const badge = document.getElementById('notificationsBadge');
  const count = exchangeRequests.filter(r => r.status === 'pending').length;
  badge.textContent = count;
  badge.style.display = count > 0 ? 'flex' : 'none';
}

function updateRequestsBadge() {
  const badge = document.getElementById('requestsBadge');
  const count = exchangeRequests.filter(r => r.status === 'pending').length;
  badge.textContent = count;
  badge.style.display = count > 0 ? 'inline-block' : 'none';
}

/* ================= EVENT LISTENERS ================= */
document.addEventListener('DOMContentLoaded', async () => {
  await api.fetchProfile(); 
  await fetchResources();
  await updateAllViews();

  document.getElementById('personalCalendarBtn').addEventListener('click', switchToCalendarMode);
  document.getElementById('shiftsManagementBtn').addEventListener('click', switchToShiftsMode);

  document.querySelectorAll('.tab-switch').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab-switch').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      
      document.getElementById('monthView').style.display = 'none';
      document.getElementById('weekView').style.display = 'none';
      document.getElementById('dayView').style.display = 'none';
      
      document.getElementById(tab.dataset.tab).style.display = 'block';
      document.getElementById('monthNav').style.display = tab.dataset.tab === 'monthView' ? 'flex' : 'none';
      
      updateAllViews();
    });
  });

  document.getElementById('prevMonth').addEventListener('click', () => { currentDate.setMonth(currentDate.getMonth() - 1); updateAllViews(); });
  document.getElementById('nextMonth').addEventListener('click', () => { currentDate.setMonth(currentDate.getMonth() + 1); updateAllViews(); });
  document.getElementById('prevWeek').addEventListener('click', () => { currentDate.setDate(currentDate.getDate() - 7); updateAllViews(); });
  document.getElementById('nextWeek').addEventListener('click', () => { currentDate.setDate(currentDate.getDate() + 7); updateAllViews(); });
  document.getElementById('prevDay').addEventListener('click', () => { currentDate.setDate(currentDate.getDate() - 1); updateAllViews(); });
  document.getElementById('nextDay').addEventListener('click', () => { currentDate.setDate(currentDate.getDate() + 1); updateAllViews(); });

  document.getElementById('prevWeekShift').addEventListener('click', () => { currentShiftsWeek.setDate(currentShiftsWeek.getDate() - 7); renderShiftsView(); });
  document.getElementById('nextWeekShift').addEventListener('click', () => { currentShiftsWeek.setDate(currentShiftsWeek.getDate() + 7); renderShiftsView(); });
  document.getElementById('todayShift').addEventListener('click', () => { currentShiftsWeek = new Date(); renderShiftsView(); });

  document.getElementById('addEventBtn').addEventListener('click', () => openCreateModal(fmtDate(currentDate)));
  document.getElementById('saveEvent').addEventListener('click', savePersonalEvent);
  document.getElementById('closeModal').addEventListener('click', () => document.getElementById('modal').style.display = 'none');

  document.getElementById('openClientModal').addEventListener('click', openClientModal);
  document.getElementById('addClient').addEventListener('click', saveClientBooking);
  document.getElementById('closeClientModal').addEventListener('click', () => document.getElementById('clientModal').style.display = 'none');
  
  document.getElementById('addShiftBtn').addEventListener('click', () => {
    initAddShiftModal();
    document.getElementById('addShiftModal').style.display = 'flex';
  });
  document.getElementById('saveNewShift').addEventListener('click', saveNewShift);
  document.getElementById('closeAddShiftModal').addEventListener('click', () => document.getElementById('addShiftModal').style.display = 'none');

  document.getElementById('saveShift').addEventListener('click', saveShiftEdit);
  document.getElementById('deleteShift').addEventListener('click', deleteShiftEdit);
  document.getElementById('cancelShiftEdit').addEventListener('click', () => document.getElementById('shiftEditModal').style.display = 'none');

  window.onclick = function(event) {
    if (event.target.classList.contains('modal') || event.target.classList.contains('modal-overlay')) {
      event.target.style.display = 'none';
    }
  };
});