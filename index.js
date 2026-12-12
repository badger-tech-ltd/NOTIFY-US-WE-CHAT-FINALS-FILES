import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, doc, getDoc, collection, query, where, getDocs, limit } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDpsMtyCLLzLHQ1tqdvgYczBqqNqTIuBUQ",
  authDomain: "notify-us-we-chat.firebaseapp.com",
  databaseURL: "https://notify-us-we-chat-default-rtdb.firebaseio.com",
  projectId: "notify-us-we-chat",
  storageBucket: "notify-us-we-chat.firebasestorage.app",
  messagingSenderId: "791536387032",
  appId: "1:791536387032:web:5a1aad497b4ebbc4a3e8ad",
  measurementId: "G-0PL9C5GG1W"
};

const LOGO_URL = "https://res.cloudinary.com/dp81zzxlh/image/upload/v1796818932/NOTIFYUS_LOGO_pudqti.jpg"; 

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const $ = (id) => document.getElementById(id);

/* ==========================================================================
   1. HELPERS & UTILITIES
   ========================================================================== */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const toDate = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);
const fmtDate = (v) => { const d = toDate(v); return d && !isNaN(d) ? d.toLocaleDateString(undefined, { day:"numeric", month:"short", year:"numeric" }) : ""; };
const initials = (n) => (n || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };

const state = (title, body, extra = "", cls = "") => `<div class="state ${cls}"><h3>${esc(title)}</h3><div>${esc(body)}</div>${extra}</div>`;
const loading = () => `<div class="state"><div class="spin" style="margin:auto"></div></div>`;

let toastTimer;
function toast(msg) { 
  const t = $("toast"); 
  if(!t) return;
  t.textContent = msg; 
  t.hidden = false; 
  clearTimeout(toastTimer); 
  toastTimer = setTimeout(() => (t.hidden = true), 3200); 
}

/* ==========================================================================
   2. NAVIGATION CONFIGURATION & STATE
   ========================================================================== */
const defaultLayout = {
  top: [],
  sideLeft: [],
  sideRight: [
    { id: 'menu', label: 'Menu', icon: 'ph-list', url: 'menu.html' },
    { id: 'my-orgs', label: 'My Orgs', icon: 'ph-users', url: 'organisations.html' },
    { id: 'events', label: 'Events', icon: 'ph-calendar', url: 'events.html' },
    { id: 'jobs', label: 'Jobs', icon: 'ph-briefcase', url: 'jobs.html' },
    { id: 'reels', label: 'Videos', icon: 'ph-play-circle', url: 'videos.html' },
    { id: 'meet', label: 'Meet', icon: 'ph-video-camera', url: 'meet.html' },
    { id: 'live', label: 'Live', icon: 'ph-record', url: 'live.html' },
    { id: 'leisure', label: 'Leisure', icon: 'ph-game-controller', url: 'leisure.html' },
    { id: 'noti-ai', label: 'Noti AI', icon: 'ph-sparkle', url: 'noti-ai.html', class: 'ai-btn' },
    { id: 'all-apps', label: 'All Apps', icon: 'ph-squares-four', action: 'openAllApps' },
    { id: 'customize', label: 'Customize', icon: 'ph-pencil-simple', action: 'openCustomize' }
  ],
  bottom: [
    { id: 'notices', label: 'Notices', icon: 'ph-house', url: 'notices.html', active: true },
    { id: 'chats', label: 'Chats', icon: 'ph-chat-circle', url: 'chats.html' },
    { id: 'create', label: 'Create', icon: 'ph-plus', action: 'openCreate', isCenter: true },
    { id: 'posts', label: 'Posts', icon: 'ph-file-text', url: 'posts.html' },
    { id: 'profile', label: 'Profile', icon: 'ph-user', url: 'profile.html' }
  ]
};

let currentLayout = JSON.parse(JSON.stringify(defaultLayout)); 
let visibilityState = { top: true, side: true, bottom: true };

// Load saved layout
const savedPrefs = localStorage.getItem('notifyus_prefs');
if (savedPrefs) {
  try {
    const data = JSON.parse(savedPrefs);
    if(data.layout) currentLayout = data.layout;
    if(data.visibility) visibilityState = data.visibility;
    if(data.themeBg) document.documentElement.style.setProperty('--app-bg-image', `url(${data.themeBg})`);
  } catch(e) { console.error("Failed to parse local prefs", e); }
}

/* ==========================================================================
   3. RENDERING FUNCTIONS
   ========================================================================== */
function renderUI() {
  renderTopNav();
  renderSideNav('sideLeft', currentLayout.sideLeft);
  renderSideNav('sideRight', currentLayout.sideRight);
  renderBottomNav();
  renderCustomizeList();
  syncVisibilityUI();
}

function renderTopNav() {
  const container = $('topNavArea');
  if(!container) return;
  container.innerHTML = '';
  
  if (currentLayout.top.length === 0) {
    container.style.display = 'none';
    return;
  }
  container.style.display = 'flex';

  currentLayout.top.forEach(item => {
    const btn = document.createElement('button');
    btn.className = `top-btn draggable ${item.class || ''}`;
    btn.draggable = true;
    btn.dataset.id = item.id;
    btn.dataset.area = 'top';
    btn.onclick = () => handleNavAction(item);

    btn.innerHTML = `<i class="ph ${item.icon}"></i><span>${item.label}</span>`;
    btn.addEventListener('dragstart', handleDragStart);
    btn.addEventListener('dragend', handleDragEnd);
    container.appendChild(btn);
  });
}

function renderSideNav(containerId, items) {
  const container = $(containerId === 'sideLeft' ? 'sideNavLeft' : 'sideNavRight');
  if(!container) return;
  container.innerHTML = '';
  
  if (items.length === 0) {
    container.classList.add('hidden');
    return;
  }
  container.classList.remove('hidden');

  // Limit to 8 items, push rest to "All Apps" logically
  let displayItems = items.length > 8 ? items.slice(0, 7) : items;
  if (items.length > 8) {
    displayItems.push({ id: 'all-apps', label: 'All Apps', icon: 'ph-squares-four', action: 'openAllApps' });
  }

  displayItems.forEach(item => {
    const btn = document.createElement('div');
    btn.className = `side-btn ${item.class || ''} draggable`;
    btn.draggable = true;
    btn.dataset.id = item.id;
    btn.dataset.area = containerId;
    
    btn.onclick = () => handleNavAction(item);
    btn.innerHTML = `<i class="ph ${item.icon}"></i><span>${item.label}</span>`;

    btn.addEventListener('dragstart', handleDragStart);
    btn.addEventListener('dragend', handleDragEnd);
    container.appendChild(btn);
  });
}

function renderBottomNav() {
  const nav = $('bottomNav');
  if(!nav) return;
  nav.innerHTML = '';

  currentLayout.bottom.forEach(item => {
    if (item.isCenter) {
      const wrap = document.createElement('div');
      wrap.className = 'create-btn-container';
      wrap.innerHTML = `<button class="create-btn" onclick="openCreateModal()"><i class="ph ph-plus"></i></button>`;
      wrap.draggable = true;
      wrap.dataset.id = item.id;
      wrap.dataset.area = 'bottom';
      wrap.addEventListener('dragstart', handleDragStart);
      wrap.addEventListener('dragend', handleDragEnd);
      nav.appendChild(wrap);
    } else {
      const btn = document.createElement('button');
      btn.className = `nav-item draggable ${item.active ? 'active' : ''}`;
      btn.draggable = true;
      btn.dataset.id = item.id;
      btn.dataset.area = 'bottom';
      btn.onclick = () => handleNavAction(item);
      
      btn.addEventListener('dragstart', handleDragStart);
      btn.addEventListener('dragend', handleDragEnd);

      let badgeHtml = '';
      if (item.id === 'chats') badgeHtml = '<span class="badge" style="top:0; right:0;">2</span>';
      if (item.id === 'notices') badgeHtml = '<span class="badge" style="top:0; right:0;">5</span>';

      btn.innerHTML = `
        <div class="badge-container">
            <i class="ph ${item.active ? 'ph-fill ' : ''}${item.icon}"></i>
            ${badgeHtml}
        </div>
        <span>${item.label}</span>
      `;
      nav.appendChild(btn);
    }
  });
}

function renderCustomizeList() {
  const list = $('customizeList');
  if(!list) return;
  list.innerHTML = '';

  const allItems = [...currentLayout.top, ...currentLayout.sideLeft, ...currentLayout.sideRight, ...currentLayout.bottom];
  const uniqueItems = allItems.filter((v,i,a) => a.findIndex(t => t.id === v.id) === i);

  uniqueItems.forEach(item => {
    let locationStr = "Hidden";
    if (currentLayout.top.find(i => i.id === item.id)) locationStr = "Top";
    if (currentLayout.sideLeft.find(i => i.id === item.id)) locationStr = "Left Side";
    if (currentLayout.sideRight.find(i => i.id === item.id)) locationStr = "Right Side";
    if (currentLayout.bottom.find(i => i.id === item.id)) locationStr = "Bottom Nav";

    const row = document.createElement('div');
    row.className = 'customize-item';
    row.innerHTML = `
      <div class="customize-item-info">
          <i class="ph ${item.icon}"></i>
          <span>${item.label} <small style="color:var(--text-muted);font-weight:normal;display:block;">${locationStr}</small></span>
      </div>
      <div class="customize-actions">
          <button class="btn-small" onclick="moveTo('${item.id}', 'top')">Top</button>
          <button class="btn-small" onclick="moveTo('${item.id}', 'sideLeft')">Left</button>
          <button class="btn-small" onclick="moveTo('${item.id}', 'sideRight')">Right</button>
          <button class="btn-small" onclick="moveTo('${item.id}', 'bottom')" ${currentLayout.bottom.length >= 5 && !currentLayout.bottom.find(i=>i.id===item.id) ? 'disabled title="Max 5 items"' : ''}>Bottom</button>
      </div>
    `;
    list.appendChild(row);
  });
}

/* ==========================================================================
   4. LOGIC & ACTIONS
   ========================================================================== */
function handleNavAction(item) {
  if (item.action === 'openCustomize') openModal('customizeModal');
  else if (item.action === 'openCreate') openCreateModal();
  else if (item.action === 'openAllApps') openAllApps();
  else if (item.url) window.location.href = item.url;
  closeModal('allAppsOverlay');
}

function findItemContext(id) {
  let sourceArray = null, item = null, index = -1;
  const search = (arr) => {
    const i = arr.findIndex(x => x.id === id);
    if (i !== -1) { item = arr[i]; index = i; return arr; }
    return null;
  };
  sourceArray = search(currentLayout.top) || search(currentLayout.sideLeft) || search(currentLayout.sideRight) || search(currentLayout.bottom);
  return { sourceArray, item, index };
}

function moveTo(id, targetArea) {
  const { sourceArray, item, index } = findItemContext(id);
  if (!item || !sourceArray) return;
  if (sourceArray === currentLayout[targetArea]) return; 

  if (targetArea === 'bottom' && currentLayout.bottom.length >= 5) {
    toast("Maximum 5 buttons allowed in bottom navigation.");
    return;
  }

  sourceArray.splice(index, 1);
  if (targetArea === 'bottom') {
    const createIndex = currentLayout.bottom.findIndex(i => i.isCenter);
    if (createIndex !== -1) currentLayout.bottom.splice(createIndex, 0, item);
    else currentLayout.bottom.push(item);
  } else {
    currentLayout[targetArea].push(item);
  }
  renderUI();
}

function toggleVisibility(cssClass, elementId, stateKey) {
  const btn = $(elementId);
  const isHidden = document.body.classList.toggle(cssClass);
  visibilityState[stateKey] = !isHidden;
  
  if (btn) {
    btn.classList.toggle('active', !isHidden);
    const icon = btn.querySelector('i');
    if(icon) icon.className = isHidden ? 'ph ph-eye-slash' : 'ph ph-eye';
  }
  updateHeaderVisIcon();
}

function syncVisibilityUI() {
  document.body.classList.toggle('header-hidden', !visibilityState.top);
  document.body.classList.toggle('side-hidden', !visibilityState.side);
  document.body.classList.toggle('bottom-hidden', !visibilityState.bottom);

  ['top', 'side', 'bottom'].forEach(key => {
    const el = $(`visToggle${key.charAt(0).toUpperCase() + key.slice(1)}`);
    if(el) el.classList.toggle('active', visibilityState[key]);
  });
  updateHeaderVisIcon();
}

function updateHeaderVisIcon() {
  const btn = $('headerVisBtn');
  if (!btn) return;
  const icon = btn.querySelector('i');
  if (visibilityState.top && visibilityState.side && visibilityState.bottom) {
    icon.className = 'ph ph-eye';
    btn.classList.add('active');
  } else {
    icon.className = 'ph ph-eye-slash';
    btn.classList.remove('active');
  }
}

/* ==========================================================================
   5. DRAG AND DROP
   ========================================================================== */
let draggedElementId = null;

function handleDragStart(e) {
  draggedElementId = e.target.dataset.id;
  e.target.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', draggedElementId);
}

function handleDragEnd(e) {
  e.target.classList.remove('dragging');
  document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
}

function setupDropZones() {
  const zones = [
    { el: $('topHeader'), area: 'top' },
    { el: $('sideNavLeft'), area: 'sideLeft' },
    { el: $('sideNavRight'), area: 'sideRight' },
    { el: $('bottomNav'), area: 'bottom' }
  ];

  zones.forEach(zone => {
    if(!zone.el) return;
    zone.el.addEventListener('dragover', (e) => {
      e.preventDefault(); 
      e.dataTransfer.dropEffect = 'move';
      zone.el.classList.add('drag-over');
    });
    zone.el.addEventListener('dragleave', () => zone.el.classList.remove('drag-over'));
    zone.el.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.el.classList.remove('drag-over');
      if (draggedElementId) {
        moveTo(draggedElementId, zone.area);
        draggedElementId = null;
      }
    });
  });
}

/* ==========================================================================
   6. MODALS & OVERLAYS
   ========================================================================== */
window.openModal = function(id) { const el = $(id); if(el) el.classList.add('active'); }
window.closeModal = function(id) { const el = $(id); if(el) el.classList.remove('active'); }
window.openCreateModal = function() { openModal('createModal'); }

window.toggleLike = function(btn) {
  btn.classList.toggle('liked');
  const icon = btn.querySelector('i');
  if(btn.classList.contains('liked')) icon.className = 'ph-fill ph-heart';
  else icon.className = 'ph ph-heart';
}

window.navigate = function(url) { window.location.href = url; }
window.moveTo = moveTo;
window.toggleVisibility = toggleVisibility;

window.openAllApps = function() {
  const content = $('allAppsContent');
  if(!content) return;
  const header = content.querySelector('.sheet-header').outerHTML;
  content.innerHTML = header;

  const allItems = [...currentLayout.top, ...currentLayout.sideLeft, ...currentLayout.sideRight, ...currentLayout.bottom];
  const uniqueItems = allItems.filter((v,i,a) => a.findIndex(t => t.id === v.id) === i && t.id !== 'create');

  uniqueItems.forEach(item => {
    const div = document.createElement('div');
    div.className = 'app-item';
    div.onclick = () => handleNavAction(item);
    div.innerHTML = `<i class="ph ${item.icon}"></i><span>${item.label}</span>`;
    content.appendChild(div);
  });
  openModal('allAppsOverlay');
}

/* ==========================================================================
   7. PERSISTENCE (SAVE/RESET)
   ========================================================================== */
window.saveLayout = function() {
  const bgUrl = $('bgImageInput')?.value;
  if(bgUrl) document.documentElement.style.setProperty('--app-bg-image', `url(${bgUrl})`);
  else document.documentElement.style.setProperty('--app-bg-image', 'none');

  const dataToSave = { layout: currentLayout, visibility: visibilityState, themeBg: bgUrl };
  localStorage.setItem('notifyus_prefs', JSON.stringify(dataToSave));
  toast("Layout saved successfully!");
  closeModal('customizeModal');
}

window.resetLayout = function() {
  if(confirm("Reset to default layout?")) {
    currentLayout = JSON.parse(JSON.stringify(defaultLayout));
    visibilityState = { top: true, side: true, bottom: true };
    document.documentElement.style.setProperty('--app-bg-image', 'none');
    if($('bgImageInput')) $('bgImageInput').value = '';
    localStorage.removeItem('notifyus_prefs');
    renderUI();
  }
}

/* ==========================================================================
   8. FIREBASE DATA LOADING
   ========================================================================== */
async function loadProfile(user) {
  let p = {};
  try { const snap = await getDoc(doc(db, "users", user.uid)); if (snap.exists()) p = snap.data(); }
  catch (err) { console.error("Profile load failed:", err); }
  
  const name = p.fullName || user.displayName || user.email?.split("@")[0] || "there";
  const first = name.split(/\s+/)[0];
  
  if($("greet")) $("greet").textContent = `${greeting()}, ${first}.`;
  if($("pName")) $("pName").textContent = name;
  if($("pNick")) $("pNick").textContent = p.nickname ? `@${p.nickname}` : user.email || "";
  if($("avatar")) $("avatar").textContent = initials(name);
}

async function loadOrganisations(uid) {
  const box = $("orgs"); if(!box) return [];
  box.innerHTML = loading();
  try {
    const ms = await getDocs(query(collection(db, "memberships"), where("userId", "==", uid), limit(30)));
    if (ms.empty) {
      box.innerHTML = `<div class="panel" style="grid-column:1/-1">${state("You haven’t joined an organisation yet", "Discover organisations around you.", `<div class="row"><button class="btn primary" data-soon="Discover">Discover</button></div>`)}</div>`;
      return [];
    }
    const rows = await Promise.all(ms.docs.map(async (m) => {
      const md = m.data(); const orgId = md.organisationId || md.orgId;
      if (!orgId) return null;
      try { const o = await getDoc(doc(db, "organisations", orgId)); return o.exists() ? { id: orgId, ...o.data(), position: md.position || md.role } : null; }
      catch { return null; }
    }));
    const orgs = rows.filter(Boolean);
    box.innerHTML = orgs.length ? orgs.map(orgCard).join("") : `<div class="panel" style="grid-column:1/-1">${state("Org details unavailable", "", "", "error")}</div>`;
    return orgs;
  } catch (err) {
    box.innerHTML = `<div class="panel" style="grid-column:1/-1">${state("Organisations could not be loaded", "Check connection.", "", "error")}</div>`;
    return [];
  }
}

function orgCard(o) {
  const logo = o.logoUrl ? `<img class="logo" src="${esc(o.logoUrl)}" alt="">` : `<span class="logo">${esc(initials(o.name))}</span>`;
  return `<article class="panel org"><div class="org-head">${logo}<div><h3>${esc(o.name || "Untitled")}</h3><div class="meta">${esc(o.category || "")}</div></div></div>
  ${o.position ? `<div><span class="tag">${esc(o.position)}</span></div>` : ""}
  <button class="link-btn" data-soon="Org pages">Open organisation</button></article>`;
}

async function loadAnnouncements(orgs) {
  const box = $("ann"); if(!box) return;
  if (!orgs.length) { box.innerHTML = state("No announcements yet", "Notices from your orgs will appear here."); return; }
  box.innerHTML = loading();
  try {
    const ids = orgs.map((o) => o.id).slice(0, 10);
    const snap = await getDocs(query(collection(db, "announcements"), where("organisationId", "in", ids), limit(20)));
    const byId = Object.fromEntries(orgs.map((o) => [o.id, o]));
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (toDate(b.publishedAt || b.createdAt) || 0) - (toDate(a.publishedAt || a.createdAt) || 0));
    if (!items.length) { box.innerHTML = state("No announcements yet", "Your orgs haven’t published any notices."); return; }
    box.innerHTML = `<ul class="feed">${items.map((a) => {
      const o = byId[a.organisationId] || {}; const imp = a.important || a.priority === "high";
      return `<li class="${imp ? "important-row" : ""}">${o.logoUrl ? `<img class="logo" src="${esc(o.logoUrl)}" alt="">` : `<span class="logo">${esc(initials(o.name))}</span>`}
      <div><div class="meta">${esc(o.name || "")} ${fmtDate(a.publishedAt || a.createdAt) ? "– " + fmtDate(a.publishedAt || a.createdAt) : ""}</div>
      <h3>${esc(a.title || "Untitled")}</h3><p>${esc((a.summary || a.body || "").slice(0, 180))}</p>
      ${a.category ? `<span class="tag ${imp ? "important" : ""}">${esc(a.category)}</span> ` : ""}<button class="link-btn" data-soon="View">Read more</button></div></li>`;
    }).join("")}</ul>`;
  } catch (err) {
    box.innerHTML = state("Announcements could not be loaded", "", "", "error");
  }
}

async function loadNotifications(uid) {
  const box = $("notif"); if(!box) return;
  box.innerHTML = loading();
  try {
    const snap = await getDocs(query(collection(db, "notifications"), where("userId", "==", uid), limit(10)));
    const items = snap.docs.map((d) => d.data()).sort((a, b) => (toDate(b.createdAt) || 0) - (toDate(a.createdAt) || 0));
    if($("bellDot")) $("bellDot").hidden = !items.some((n) => n.read === false);
    box.innerHTML = items.length
      ? `<ul class="feed">${items.map((n) => `<li><div><h3>${esc(n.title || "Notification")}</h3><p>${esc(n.message || "")}</p><div class="meta">${fmtDate(n.createdAt)}</div></div></li>`).join("")}</ul>`
      : `<div class="state">You’re all caught up.</div>`;
  } catch (err) {
    box.innerHTML = `<div class="state error">Notifications could not be loaded.</div>`;
  }
}

/* ==========================================================================
   9. INITIALIZATION & EVENT LISTENERS
   ========================================================================== */
function initGlobalEvents() {
  // Sidebar toggle
  if($("menuBtn")) $("menuBtn").addEventListener("click", () => setNav(!$("app").classList.contains("nav-open")));
  if($("scrim")) $("scrim").addEventListener("click", () => setNav(false));
  
  // Profile menu
  if($("profileBtn")) $("profileBtn").addEventListener("click", (e) => { e.stopPropagation(); setMenu($("profileMenu").hidden); });
  document.addEventListener("click", (e) => {
    if (!e.target.closest('.profile-wrap')) setMenu(false);
  });
  
  document.addEventListener("keydown", (e) => { 
    if (e.key === "Escape") { setMenu(false); setNav(false); } 
  });

  // Logout
  document.body.addEventListener("click", (e) => {
    const el = e.target.closest("[data-action='logout']");
    if (el) logout();
  });
}

function setNav(open) { 
  if($("app")) $("app").classList.toggle("nav-open", open); 
  if($("menuBtn")) $("menuBtn").setAttribute("aria-expanded", open); 
  if($("scrim")) $("scrim").hidden = !open;
}

function setMenu(open) { 
  if($("profileMenu")) $("profileMenu").hidden = !open; 
  if($("profileBtn")) $("profileBtn").setAttribute("aria-expanded", open); 
}

async function logout() {
  try { await signOut(auth); window.location.replace("login.html"); }
  catch (err) { console.error(err); toast("Log out failed."); }
}

// Boot up
document.addEventListener("DOMContentLoaded", () => {
  renderUI();
  setupDropZones();
  initGlobalEvents();
  
  if($("today")) $("today").textContent = new Date().toLocaleDateString(undefined, { weekday:"long", day:"numeric", month:"long" });
  if($("year")) $("year").textContent = new Date().getFullYear();

  onAuthStateChanged(auth, async (user) => {
    if (!user) { 
      // window.location.replace("login.html"); // Uncomment in production
      console.log("No user logged in. UI loaded in demo mode.");
      return; 
    }
    
    if($("boot")) $("boot").remove();
    if($("app")) $("app").hidden = false;
    
    await loadProfile(user);
    const [orgs] = await Promise.all([loadOrganisations(user.uid), loadNotifications(user.uid)]);
    loadAnnouncements(orgs);
  });
});
