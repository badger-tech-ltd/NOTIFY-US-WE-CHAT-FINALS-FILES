import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, doc, getDoc, updateDoc, collection, query, where, getDocs, limit } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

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
const fmtDate = (v) => { 
  const d = toDate(v); 
  if(!d || isNaN(d)) return ""; 
  const now = new Date();
  const diff = Math.floor((now - d) / 1000 / 60); // minutes
  if(diff < 60) return `${diff}m ago`;
  if(diff < 1440) return `${Math.floor(diff/60)}h ago`;
  return d.toLocaleDateString(undefined, { day:"numeric", month:"short" });
};
const initials = (n) => (n || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

/* ==========================================================================
   2. STATE
   ========================================================================== */
let currentUser = null;
let userProfile = {};
let activeCommunity = null;
let notices = [];

/* ==========================================================================
   3. AUTHENTICATION & BOOT
   ========================================================================== */
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    // Strict Auth Guard: Force login if not authenticated
    window.location.replace("login.html");
    return;
  }
  
  currentUser = user;
  
  // 1. Load User Profile (including preferences)
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (snap.exists()) {
      userProfile = snap.data();
    } else {
      // Create a basic profile if it doesn't exist yet (fallback)
      userProfile = { fullName: user.displayName || "User", menuPosition: "right" };
      await updateDoc(doc(db, "users", user.uid), userProfile);
    }
  } catch (err) {
    console.error("Profile load failed:", err);
  }
  
  // 2. Setup Menu Position based on Firestore data
  setupFloatingMenu(userProfile.menuPosition || 'right');
  
  // 3. Load Community Context & Notices
  await loadCommunityContext();
  
  // 4. Setup Event Listeners
  setupEventListeners();
});

/* ==========================================================================
   4. COMMUNITY LOGIC (Using Firestore)
   ========================================================================== */
async function loadCommunityContext() {
  const bar = $("communityBar");
  if (!bar) return;

  try {
    // Fetch user's memberships
    const msSnap = await getDocs(query(collection(db, "memberships"), where("userId", "==", currentUser.uid), limit(5)));
    
    if (msSnap.empty) {
      // No communities joined
      bar.classList.add("no-community");
      bar.innerHTML = `
        <button class="btn-join" onclick="window.location.href='join-community.html'">Join Community</button>
        <button class="btn-register" onclick="window.location.href='register-community.html'">Register Community</button>
      `;
      activeCommunity = null;
      return;
    }

    const memberships = msSnap.docs.map(d => d.data());
    
    // Determine active community: Use Firestore preference, or fallback to first membership
    let targetOrgId = userProfile.activeCommunityId;
    
    // Ensure the saved one is actually in their memberships
    if (!targetOrgId || !memberships.find(m => m.organisationId === targetOrgId)) {
      targetOrgId = memberships[0].organisationId;
      
      // Save this fallback to Firestore so it persists
      await updateDoc(doc(db, "users", currentUser.uid), { activeCommunityId: targetOrgId });
      userProfile.activeCommunityId = targetOrgId;
    }

    // Fetch Org Details
    const orgSnap = await getDoc(doc(db, "organisations", targetOrgId));
    if (orgSnap.exists()) {
      activeCommunity = { id: targetOrgId, ...orgSnap.data() };
      
      bar.classList.remove("no-community");
      bar.innerHTML = `
        <div class="active-community">
          <div class="community-logo">${activeCommunity.logoUrl ? `<img src="${esc(activeCommunity.logoUrl)}" style="width:100%; height:100%; border-radius:6px; object-fit:cover;">` : initials(activeCommunity.name)}</div>
          <span class="community-name">${esc(activeCommunity.name)}</span>
        </div>
        <button class="switch-community-btn" onclick="window.location.href='switch-community.html'">
          <i class="ph ph-arrows-left-right"></i> Switch
        </button>
      `;
    }

  } catch (err) {
    console.error("Community load failed:", err);
    bar.innerHTML = `<p style="color:var(--red-alert); font-size:12px; text-align:center; width:100%;">Error loading community</p>`;
  }
}

/* ==========================================================================
   5. NOTICES LOGIC
   ========================================================================== */
async function loadNotices() {
  const container = $("noticesContainer");
  if (!container) return;

  if (!activeCommunity) {
    container.innerHTML = `
      <div class="state" style="text-align:center; padding:40px 20px; color:var(--text-muted);">
        <i class="ph ph-megaphone" style="font-size:48px; color:var(--border-color); margin-bottom:12px;"></i>
        <h3 style="color:var(--text-main); font-size:16px;">No active community</h3>
        <p style="font-size:14px; margin-top:8px;">Join a community to see its official notices here.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = `<div class="loading-state"><div class="spinner"></div><p>Loading notices...</p></div>`;

  try {
    // Fetch announcements for active community
    const snap = await getDocs(query(
      collection(db, "announcements"), 
      where("organisationId", "==", activeCommunity.id), 
      limit(20)
    ));
    
    notices = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (toDate(b.publishedAt || b.createdAt) || 0) - (toDate(a.publishedAt || a.createdAt) || 0));

    if (notices.length === 0) {
      container.innerHTML = `
        <div class="state" style="text-align:center; padding:40px 20px; color:var(--text-muted);">
          <i class="ph ph-check-circle" style="font-size:48px; color:var(--border-color); margin-bottom:12px;"></i>
          <h3 style="color:var(--text-main); font-size:16px;">No notices yet</h3>
          <p style="font-size:14px; margin-top:8px;">When ${esc(activeCommunity.name)} publishes an announcement, it will appear here.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = notices.map(notice => renderNoticeCard(notice)).join("");

  } catch (err) {
    console.error("Notices load failed:", err);
    container.innerHTML = `<div class="state" style="text-align:center; color:var(--red-alert);">Failed to load notices.</div>`;
  }
}

function renderNoticeCard(notice) {
  const orgName = activeCommunity.name || "Organisation";
  const orgLogo = activeCommunity.logoUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(orgName)}&background=1a73e8&color=fff&rounded=true`;
  const dateStr = fmtDate(notice.publishedAt || notice.createdAt);
  const isImportant = notice.important || notice.priority === "high";

  return `
    <article class="notice-card">
      <div class="notice-header">
        <div class="org-info">
          <img src="${esc(orgLogo)}" alt="${esc(orgName)}" class="org-avatar">
          <div class="org-details">
            <div class="org-name-row">
              <span class="org-name">${esc(orgName)}</span>
              <i class="ph-fill ph-seal-check verified-badge"></i>
            </div>
            <span class="org-handle-time">${dateStr} ${isImportant ? '· <span style="color:var(--red-alert); font-weight:600;">Important</span>' : ''}</span>
          </div>
        </div>
        <button class="icon-btn" onclick="window.location.href='post-options.html'"><i class="ph ph-dots-three"></i></button>
      </div>
      
      <div class="notice-content">
        <div class="notice-title">${esc(notice.title || "Untitled Notice")}</div>
        ${esc(notice.summary || notice.body || "").slice(0, 250)}
      </div>
      
      ${notice.imageUrl ? `
        <div class="notice-media">
          <img src="${esc(notice.imageUrl)}" alt="Notice attachment">
        </div>
      ` : ''}

      <div class="notice-actions">
        <button class="action-btn" onclick="toggleLike(this)"><i class="ph ph-heart"></i> ${notice.likes || 0}</button>
        <button class="action-btn"><i class="ph ph-chart-bar"></i> ${notice.views || 0}</button>
        <button class="action-btn"><i class="ph ph-chat-circle"></i> ${notice.comments || 0}</button>
        <button class="action-btn"><i class="ph ph-bookmark-simple"></i> ${notice.saves || 0}</button>
      </div>
    </article>
  `;
}

/* ==========================================================================
   6. UI INTERACTIONS
   ========================================================================== */
function setupFloatingMenu(position) {
  const btn = $("floatingMenuBtn");
  if (!btn) return;

  // Apply stored position
  if (position === 'left') {
    btn.classList.add('left-handed');
  } else {
    btn.classList.remove('left-handed');
  }

  // Toggle position on double-click and save to Firestore
  btn.addEventListener('dblclick', async () => {
    const isCurrentlyLeft = btn.classList.contains('left-handed');
    const newPosition = isCurrentlyLeft ? 'right' : 'left';
    
    // Update UI
    btn.classList.toggle('left-handed');
    
    // Update Firestore
    try {
      await updateDoc(doc(db, "users", currentUser.uid), { menuPosition: newPosition });
      userProfile.menuPosition = newPosition;
      console.log(`Menu moved to ${newPosition}`);
    } catch (err) {
      console.error("Failed to save menu position:", err);
    }
  });
}

window.toggleLike = function(btn) {
  btn.classList.toggle('liked');
  const icon = btn.querySelector('i');
  if(btn.classList.contains('liked')) {
    icon.className = 'ph-fill ph-heart';
  } else {
    icon.className = 'ph ph-heart';
  }
}

function setupEventListeners() {
  // Any global listeners can go here
}
