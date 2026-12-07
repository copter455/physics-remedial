/**
 * ============================================================================
 * ระบบสอบซ่อมเก็บคะแนนวิชาฟิสิกส์ — Frontend Application Logic (app.js)
 * โฮสต์บน GitHub Pages เชื่อมต่อกับ Google Sheets ("รวมข้อสอบซ่อม") ผ่าน CORS-Safe API
 * รองรับ Safari (iPad / iPhone / Mac) และเบราว์เซอร์ใน LINE แบบเต็มจอ ไม่เด้ง ไม่ติดคุกกี้
 * ============================================================================
 */

(function () {
  "use strict";

  const STORAGE_KEYS = {
    SESSION_TOKEN: "phys_remedial_session_token_v1",
    SESSION_EMAIL: "phys_remedial_session_email_v1",
    GAS_URL_OVERRIDE: "phys_remedial_gas_url_v1",
    CLIENT_ID_OVERRIDE: "phys_remedial_client_id_v1"
  };

  const state = {
    isDemoMode: false,
    serverClockOffsetMs: 0,
    googleClientId: "",
    gsiInitializedWithId: "",

    // Session & Profile
    sessionToken: localStorage.getItem(STORAGE_KEYS.SESSION_TOKEN) || "",
    email: localStorage.getItem(STORAGE_KEYS.SESSION_EMAIL) || "",
    isAdmin: false,
    pendingAdminEmail: "",
    profile: null,
    myScores: null,

    // Subjects & Active Quiz
    subjects: [],
    selectedSubjectName: "",
    activeTab: "quiz", // 'quiz' | 'score' | 'admin'
    timerInterval: null,

    quiz: {
      inProgress: false,
      isSubmitting: false,
      subjectName: "",
      displayTitle: "",
      passingScore: 9,
      deadlineMs: null,
      questions: [],
      selectedChoices: {}, // { questionIndex: 1..4 }
      lastSubmittedStudent: null
    },

    // Admin Dashboard Cache
    admin: {
      loaded: false,
      spreadsheetUrl: "",
      subjects: [],
      records: [],
      filteredRows: []
    }
  };

  /* ==========================================================================
     1. Runtime Configuration & CORS-Safe API Layer
     ========================================================================== */

  function ingestUrlQueryOverrides() {
    try {
      const params = new URLSearchParams(window.location.search);
      const apiParam = params.get("api");
      const cidParam = params.get("cid");
      const showSetup = params.get("setup") === "1";
      const cfg = window.APP_CONFIG || {};

      let changed = false;
      if (apiParam && apiParam.startsWith("https://script.google.com/")) {
        localStorage.setItem(STORAGE_KEYS.GAS_URL_OVERRIDE, apiParam.trim());
        changed = true;
      }
      if (cidParam) {
        localStorage.setItem(STORAGE_KEYS.CLIENT_ID_OVERRIDE, cidParam.trim());
        changed = true;
      }

      const setupBtn = document.getElementById("btn-open-setup");
      const effectiveGas = (localStorage.getItem(STORAGE_KEYS.GAS_URL_OVERRIDE) || cfg.GAS_WEB_APP_URL || "").trim();
      if (setupBtn) {
        setupBtn.classList.toggle("hidden", Boolean(cfg.GAS_WEB_APP_URL && !showSetup));
      }

      if (changed && window.history && window.history.replaceState) {
        window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
      }
      return effectiveGas;
    } catch (_) {
      return "";
    }
  }

  function getRuntimeConfig() {
    const cfg = window.APP_CONFIG || {};
    const gasUrl = (
      localStorage.getItem(STORAGE_KEYS.GAS_URL_OVERRIDE) ||
      cfg.GAS_WEB_APP_URL ||
      ""
    ).trim();
    const clientId = (
      localStorage.getItem(STORAGE_KEYS.CLIENT_ID_OVERRIDE) ||
      state.googleClientId ||
      cfg.GOOGLE_CLIENT_ID ||
      ""
    ).trim();
    return { gasUrl, clientId };
  }

  async function callApi(action, payload = {}, customGasUrl = "") {
    const { gasUrl } = getRuntimeConfig();
    const endpoint = (customGasUrl || gasUrl || "").trim();
    if (!endpoint) {
      throw new Error("ยังไม่ได้ตั้งค่าลิงก์ Google Apps Script Web App URL");
    }

    // ใช้ text/plain;charset=utf-8 และ credentials: omit เพื่อป้องกัน CORS OPTIONS preflight บน Safari 100%
    const resp = await fetch(endpoint, {
      method: "POST",
      redirect: "follow",
      credentials: "omit",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify({ action, ...payload })
    });

    if (!resp.ok) {
      throw new Error("เซิร์ฟเวอร์ตอบกลับสถานะผิดปกติ (" + resp.status + ")");
    }
    const data = await resp.json();
    if (!data || data.ok !== true) {
      throw new Error((data && data.error) || "เกิดข้อผิดพลาดในการเชื่อมต่อระบบหลังบ้าน");
    }
    if (typeof data.serverTimestamp === "number") {
      state.serverClockOffsetMs = data.serverTimestamp - Date.now();
    }
    return data;
  }

  function getNowMs() {
    return Date.now() + state.serverClockOffsetMs;
  }

  /* ==========================================================================
     2. Formatting, Math Rendering (KaTeX) & UI Utilities
     ========================================================================== */

  function escapeHtml(str) {
    return String(str === undefined || str === null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderMathInNode(el) {
    if (!el) return;
    if (typeof window.renderMathInElement === "function") {
      try {
        window.renderMathInElement(el, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "$", right: "$", display: false },
            { left: "\\(", right: "\\)", display: false },
            { left: "\\[", right: "\\]", display: true }
          ],
          throwOnError: false
        });
      } catch (_) {}
    } else {
      setTimeout(function () {
        if (typeof window.renderMathInElement === "function") {
          renderMathInNode(el);
        }
      }, 300);
    }
  }

  function showToast(message, type = "info", durationMs = 4200) {
    const stack = document.getElementById("toast-stack");
    if (!stack) return;
    const item = document.createElement("div");
    item.className = "toast-item" + (type ? " " + type : "");
    item.textContent = message;
    stack.appendChild(item);
    setTimeout(function () {
      item.remove();
    }, durationMs);
  }

  function formatThaiDateTime(timestampMs) {
    if (!timestampMs || isNaN(timestampMs)) return "";
    try {
      const d = new Date(timestampMs);
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Bangkok",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      }).formatToParts(d);
      const map = {};
      parts.forEach(function (p) {
        map[p.type] = p.value;
      });
      const yearBE = parseInt(map.year, 10) + 543;
      return `${map.day}/${map.month}/${yearBE} เวลา ${map.hour}:${map.minute} น.`;
    } catch (_) {
      const d = new Date(timestampMs);
      return d.toLocaleString("th-TH");
    }
  }

  function formatCountdownDistance(distanceMs) {
    const days = Math.floor(distanceMs / (1000 * 60 * 60 * 24));
    const hours = Math.floor((distanceMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const minutes = Math.floor((distanceMs % (1000 * 60 * 60)) / (1000 * 60));
    const seconds = Math.floor((distanceMs % (1000 * 60)) / 1000);
    let text = "";
    if (days > 0) text += days + " วัน ";
    text += hours + " ชั่วโมง " + minutes + " นาที " + seconds + " วินาที";
    return text;
  }

  /**
   * แปลง ISO String (+07:00) เป็นค่า YYYY-MM-DDTHH:mm สำหรับ input[type="datetime-local"] ตามเวลาไทย
   */
  function isoToBangkokDatetimeLocal(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return "";
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Bangkok",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).formatToParts(d);
    const m = {};
    parts.forEach(function (p) {
      m[p.type] = p.value;
    });
    const hh = m.hour === "24" ? "00" : m.hour;
    return `${m.year}-${m.month}-${m.day}T${hh}:${m.minute}`;
  }

  function datetimeLocalToBangkokIso(localVal) {
    const trimmed = String(localVal || "").trim();
    if (!trimmed) return "";
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
      return trimmed + ":00+07:00";
    }
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(trimmed)) {
      return trimmed + "+07:00";
    }
    return trimmed;
  }

  function openLightbox(src) {
    if (!src) return;
    const overlay = document.getElementById("lightbox-overlay");
    const img = document.getElementById("lightbox-img");
    img.src = src;
    overlay.classList.remove("hidden");
  }

  function closeLightbox() {
    const overlay = document.getElementById("lightbox-overlay");
    const img = document.getElementById("lightbox-img");
    overlay.classList.add("hidden");
    img.src = "";
  }

  /* ==========================================================================
     3. Initialization & Live Data Sync
     ========================================================================== */

  async function initApp() {
    ingestUrlQueryOverrides();
    bindAllEvents();
    startGlobalTimerLoop();
    await loadInitialData();
  }

  async function loadInitialData(showSuccessToast = false) {
    const { gasUrl } = getRuntimeConfig();
    const banner = document.getElementById("unconfigured-banner");

    if (!gasUrl) {
      state.isDemoMode = true;
      banner.classList.remove("hidden");
      const cfg = window.APP_CONFIG || {};
      state.subjects = (cfg.DEMO_SUBJECTS || []).slice();
      if (state.subjects.length > 0 && !state.selectedSubjectName) {
        state.selectedSubjectName = state.subjects[0].sheetName;
      }
      syncAuthHeaderUI();
      populateSearchSubjectDropdown();
      renderSubjectGrid();
      renderSelectedSubjectPanel();
      return;
    }

    state.isDemoMode = false;
    banner.classList.add("hidden");

    try {
      const data = await callApi("publicInit", {
        sessionToken: state.sessionToken || ""
      });

      if (data.googleClientId) {
        state.googleClientId = data.googleClientId;
      }

      if (data.session) {
        state.email = data.session.email;
        state.isAdmin = Boolean(data.session.isAdmin);
        state.profile = data.session.profile || null;
        state.myScores = data.session.myScores || null;
        // ใช้รายการวิชาจาก session (กรณีเป็น Admin จะเห็นวิชาที่ซ่อนอยู่ด้วย)
        state.subjects = Array.isArray(data.session.subjects)
          ? data.session.subjects.filter(function (s) { return s.visible; })
          : (data.subjects || []);
      } else {
        if (state.sessionToken) {
          // เซสชันหมดอายุ ล้างค่าออกอย่างปลอดภัย
          clearLocalSession();
        }
        state.subjects = data.subjects || [];
      }

      if (state.subjects.length > 0) {
        const stillExists = state.subjects.some(function (s) {
          return s.sheetName === state.selectedSubjectName;
        });
        if (!stillExists) {
          // เลือกวิชาแรกที่ยังไม่หมดเวลา (ถ้ามี) หรือวิชาแรกสุด
          const firstOpen = state.subjects.find(function (s) {
            return !(s.deadlineMs && getNowMs() > s.deadlineMs);
          });
          state.selectedSubjectName = (firstOpen || state.subjects[0]).sheetName;
        }
      } else {
        state.selectedSubjectName = "";
      }

      syncAuthHeaderUI();
      applyProfileToFormIfLoggedIn();
      populateSearchSubjectDropdown();
      renderSubjectGrid();
      renderSelectedSubjectPanel();

      if (showSuccessToast) {
        showToast("อัปเดตรายวิชาและเวลาปิดระบบล่าสุดแล้ว", "success");
      }
    } catch (err) {
      showToast(err.message, "danger");
      const grid = document.getElementById("subject-grid");
      if (grid) {
        grid.innerHTML = `
          <div class="surface-card" style="grid-column: 1 / -1; text-align: center; padding: 22px;">
            <p style="margin: 0 0 10px 0; color: var(--status-danger); font-weight: 600;">ไม่สามารถดึงข้อมูลจาก Google Sheets ได้</p>
            <p style="margin: 0 0 14px 0; font-size: 14px; color: var(--ink-secondary);">${escapeHtml(err.message)}</p>
            <button type="button" class="btn btn-secondary btn-sm" onclick="window.location.reload()">ลองโหลดใหม่อีกครั้ง</button>
          </div>`;
      }
    }
  }

  /* ==========================================================================
     4. Tabs, Subject Grid & Live Countdown Loop
     ========================================================================== */

  function switchTab(tabName) {
    if (tabName === "admin" && !state.isAdmin) {
      showToast("เฉพาะผู้ดูแลระบบ (ครู) เท่านั้นที่เข้าหน้านี้ได้", "warn");
      return;
    }

    state.activeTab = tabName;
    const shell = document.getElementById("page-shell");
    shell.classList.toggle("wide", tabName === "admin");

    document.getElementById("tab-btn-quiz").classList.toggle("active", tabName === "quiz");
    document.getElementById("tab-btn-score").classList.toggle("active", tabName === "score");
    document.getElementById("tab-btn-admin").classList.toggle("active", tabName === "admin");

    document.getElementById("view-quiz").classList.toggle("hidden", tabName !== "quiz");
    document.getElementById("view-score").classList.toggle("hidden", tabName !== "score");
    document.getElementById("view-admin").classList.toggle("hidden", tabName !== "admin");

    if (tabName === "score" && state.profile && state.profile.studentId) {
      const searchInput = document.getElementById("input-search-id");
      if (!searchInput.value.trim()) {
        searchInput.value = state.profile.studentId;
      }
    }

    if (tabName === "admin") {
      loadAdminDashboard();
    }
  }

  function getSelectedSubject() {
    if (!state.selectedSubjectName) return null;
    return state.subjects.find(function (s) {
      return s.sheetName === state.selectedSubjectName;
    }) || null;
  }

  function findMyBestForSubject(sheetName) {
    if (!state.myScores || !state.myScores.found || !Array.isArray(state.myScores.subjects)) {
      return null;
    }
    return state.myScores.subjects.find(function (item) {
      return item.subject === sheetName;
    }) || null;
  }

  function renderSubjectGrid() {
    const grid = document.getElementById("subject-grid");
    if (!grid) return;

    if (!state.subjects || state.subjects.length === 0) {
      grid.innerHTML = `
        <div class="surface-card" style="grid-column: 1 / -1; text-align: center; padding: 24px;">
          <p style="margin: 0; font-weight: 600; color: var(--ink-secondary);">ขณะนี้ยังไม่มีรายวิชาที่เปิดให้สอบซ่อม</p>
          <p style="margin: 4px 0 0 0; font-size: 13.5px; color: var(--ink-muted);">คุณครูสามารถเพิ่มแท็บวิชาใน Google Sheets หรือเปิดการแสดงผลได้จากหน้า Admin</p>
        </div>`;
      document.getElementById("quiz-main-card").classList.add("hidden");
      return;
    }

    document.getElementById("quiz-main-card").classList.remove("hidden");
    const now = getNowMs();

    grid.innerHTML = state.subjects.map(function (sub) {
      const isSelected = sub.sheetName === state.selectedSubjectName;
      const isExpired = Boolean(sub.deadlineMs && now > sub.deadlineMs);
      const myBest = findMyBestForSubject(sub.sheetName);

      let deadlineBadgeHtml = "";
      if (!sub.isReady) {
        deadlineBadgeHtml = `<span class="subject-card-deadline deadline-active">⏳ รออาจารย์ลงโจทย์ในชีต</span>`;
      } else if (!sub.deadlineMs) {
        deadlineBadgeHtml = `<span class="subject-card-deadline deadline-open">🟢 เปิดรับคำตอบ (ไม่จำกัดเวลาปิด)</span>`;
      } else if (isExpired) {
        deadlineBadgeHtml = `<span class="subject-card-deadline deadline-closed">🛑 หมดเวลาทำแล้วครับเพ่!!!!</span>`;
      } else {
        deadlineBadgeHtml = `<span class="subject-card-deadline deadline-active" data-card-countdown="${escapeHtml(sub.sheetName)}">⏳ ปิดใน ${escapeHtml(formatCountdownDistance(sub.deadlineMs - now))}</span>`;
      }

      let bestBadgeHtml = "";
      if (myBest) {
        const cls = myBest.passed ? "passed" : "failed";
        const statusWord = myBest.passed ? "ผ่านแล้ว" : "ยังไม่ผ่าน";
        bestBadgeHtml = `<span class="my-best-pill ${cls}">สูงสุด ${myBest.maxScore}/${myBest.totalQuestions} (${statusWord})</span>`;
      }

      return `
        <button
          type="button"
          class="subject-card${isSelected ? " selected" : ""}${isExpired ? " expired" : ""}"
          data-select-subject="${escapeHtml(sub.sheetName)}"
        >
          <div class="subject-card-top">
            <span class="subject-card-name">📝 ${escapeHtml(sub.sheetName)}</span>
            ${bestBadgeHtml}
          </div>
          <div class="subject-card-meta">
            <span>สุ่ม ${escapeHtml(sub.effectiveQuestionCount)} ข้อ</span>
            <span>•</span>
            <span>เกณฑ์ผ่าน ≥ ${escapeHtml(sub.passingScore)} คะแนน</span>
          </div>
          ${deadlineBadgeHtml}
        </button>`;
    }).join("");

    grid.querySelectorAll("[data-select-subject]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const targetName = btn.getAttribute("data-select-subject");
        handleSelectSubject(targetName);
      });
    });
  }

  function handleSelectSubject(sheetName) {
    if (sheetName === state.selectedSubjectName && !state.quiz.inProgress) return;
    if (state.quiz.inProgress && sheetName !== state.selectedSubjectName) {
      if (!window.confirm("คุณกำลังทำข้อสอบค้างอยู่ ต้องการยกเลิกข้อสอบชุดนี้เพื่อเปลี่ยนวิชาใช่ไหม?")) {
        return;
      }
      resetQuizViewToForm(false);
    }
    state.selectedSubjectName = sheetName;
    renderSubjectGrid();
    renderSelectedSubjectPanel();
  }

  function renderSelectedSubjectPanel() {
    const sub = getSelectedSubject();
    if (!sub) return;

    const titleText = sub.displayTitle.startsWith("📝")
      ? sub.displayTitle
      : "📝 " + sub.displayTitle;
    document.getElementById("quiz-subject-title").textContent = titleText;
    document.getElementById("quiz-subject-desc").textContent = sub.description;

    const startBtn = document.getElementById("btn-start-quiz");
    if (!sub.isReady) {
      startBtn.disabled = true;
      startBtn.textContent = "วิชานี้ยังไม่มีโจทย์ในคลัง (รออาจารย์อัปเดต)";
    } else {
      startBtn.disabled = false;
      startBtn.textContent = "พร้อมแล้วกดตรงนี้เลยไอน้อง!!!!!!";
    }

    updateCountdownTick();
  }

  function startGlobalTimerLoop() {
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.timerInterval = setInterval(updateCountdownTick, 1000);
  }

  function updateCountdownTick() {
    const now = getNowMs();

    // 1) อัปเดตเวลานับถอยหลังบนการ์ดเลือกรายวิชาทุกใบ
    state.subjects.forEach(function (sub) {
      if (!sub.deadlineMs) return;
      const badge = document.querySelector(`[data-card-countdown="${CSS.escape(sub.sheetName)}"]`);
      const dist = sub.deadlineMs - now;
      if (dist < 0) {
        if (!sub.isExpired) {
          sub.isExpired = true;
          renderSubjectGrid();
        }
      } else if (badge) {
        badge.textContent = "⏳ ปิดใน " + formatCountdownDistance(dist);
      }
    });

    // 2) อัปเดตแถบเวลาของวิชาที่กำลังเปิดอยู่
    const sub = getSelectedSubject();
    const timerBox = document.getElementById("timer-display");
    const timerPrefix = document.getElementById("timer-prefix");
    const countdownText = document.getElementById("countdown-text");
    const exactText = document.getElementById("deadline-exact-text");
    const timeoutView = document.getElementById("subject-timeout-view");
    const openView = document.getElementById("subject-open-view");
    const timeoutDetail = document.getElementById("timeout-detail-text");

    if (!sub) {
      timerBox.classList.add("hidden");
      return;
    }

    if (!sub.deadlineMs) {
      timerBox.classList.remove("hidden");
      timerBox.classList.add("open-no-limit");
      timerPrefix.textContent = "🟢 สถานะระบบ: ";
      countdownText.textContent = "เปิดรับคำตอบ (อาจารย์ยังไม่ได้กำหนดเวลาปิดระบบ)";
      exactText.textContent = "";
      timeoutView.classList.add("hidden");
      openView.classList.remove("hidden");
      return;
    }

    timerBox.classList.remove("hidden");
    timerBox.classList.remove("open-no-limit");
    const formattedDeadline = formatThaiDateTime(sub.deadlineMs);
    const distance = sub.deadlineMs - now;

    if (distance < 0) {
      timerPrefix.textContent = "🛑 ระบบปิดรับคำตอบแล้ว!";
      countdownText.textContent = "";
      exactText.textContent = "ครบกำหนดปิดระบบเมื่อ " + formattedDeadline;

      // หากนักเรียนกำลังทำข้อสอบวิชานี้ค้างอยู่ ให้ตัดหน้าจอทันทีเหมือนระบบเดิม
      if (state.quiz.inProgress && state.quiz.subjectName === sub.sheetName) {
        state.quiz.inProgress = false;
        state.quiz.questions = [];
        state.quiz.selectedChoices = {};
        document.getElementById("subject-selector-wrap").classList.remove("hidden");
      }

      timeoutDetail.textContent = `ระบบปิดรับบันทึกคะแนน${sub.displayTitle}แล้ว (เมื่อ ${formattedDeadline})`;
      timeoutView.classList.remove("hidden");
      openView.classList.add("hidden");
      return;
    }

    timeoutView.classList.add("hidden");
    openView.classList.remove("hidden");
    timerPrefix.textContent = "⏳ กำหนดปิดระบบภายใน: ";
    countdownText.textContent = formatCountdownDistance(distance);
    exactText.textContent = "กำหนดปิดรับ (Deadline): " + formattedDeadline;
  }

  /* ==========================================================================
     5. Authentication (Gmail Login for Students + OTP/PIN/OAuth for Admin)
     ========================================================================== */

  function syncAuthHeaderUI() {
    const isLogged = Boolean(state.sessionToken && state.email);

    document.getElementById("btn-open-login").classList.toggle("hidden", isLogged);
    document.getElementById("header-user-chip").classList.toggle("hidden", !isLogged);
    document.getElementById("header-admin-badge").classList.toggle("hidden", !state.isAdmin);
    document.getElementById("header-user-email").textContent = state.email || "";
    document.getElementById("btn-open-profile").classList.toggle("hidden", !isLogged);
    document.getElementById("btn-logout").classList.toggle("hidden", !isLogged);
    document.getElementById("tab-btn-admin").classList.toggle("hidden", !state.isAdmin);

    const authBar = document.getElementById("auth-mode-bar");
    const authText = document.getElementById("auth-mode-text");
    const inlineLoginBtn = document.getElementById("btn-inline-login");

    if (isLogged) {
      authBar.classList.add("logged-in");
      inlineLoginBtn.classList.add("hidden");
      if (state.profile && state.profile.studentId) {
        authText.innerHTML = `<strong>เข้าสู่ระบบแล้ว (${escapeHtml(state.email)}):</strong> จดจำข้อมูลของ <strong>${escapeHtml(state.profile.firstName)} ${escapeHtml(state.profile.lastName)} (ห้อง ${escapeHtml(state.profile.room)})</strong> เรียบร้อย ทำซ้ำได้ทันทีไม่ต้องพิมพ์ใหม่`;
      } else {
        authText.innerHTML = `<strong>เข้าสู่ระบบแล้ว (${escapeHtml(state.email)}):</strong> กรอกข้อมูลด้านล่างครั้งแรกครั้งเดียว ระบบจะจดจำไว้ให้ตลอดไป`;
      }
    } else {
      authBar.classList.remove("logged-in");
      inlineLoginBtn.classList.remove("hidden");
      authText.innerHTML = `<strong>โหมดทั่วไป (ไม่ได้ Login):</strong> ทำข้อสอบได้ทันที แต่หากต้องการทำซ้ำจะต้องพิมพ์ข้อมูลใหม่ทุกครั้ง`;
    }
  }

  function applyProfileToFormIfLoggedIn() {
    if (state.sessionToken && state.profile) {
      document.getElementById("input-room").value = state.profile.room || "";
      document.getElementById("input-student-id").value = state.profile.studentId || "";
      document.getElementById("input-first-name").value = state.profile.firstName || "";
      document.getElementById("input-last-name").value = state.profile.lastName || "";
      document.getElementById("input-no").value = state.profile.no || "";
      document.getElementById("input-section").value = state.profile.section || "-";
    }
  }

  function clearStudentFormInputs() {
    document.getElementById("input-room").value = "";
    document.getElementById("input-student-id").value = "";
    document.getElementById("input-first-name").value = "";
    document.getElementById("input-last-name").value = "";
    document.getElementById("input-no").value = "";
    document.getElementById("input-section").value = "";
  }

  function saveSessionLocally(token, email) {
    state.sessionToken = token;
    state.email = email;
    localStorage.setItem(STORAGE_KEYS.SESSION_TOKEN, token);
    localStorage.setItem(STORAGE_KEYS.SESSION_EMAIL, email);
  }

  function clearLocalSession() {
    state.sessionToken = "";
    state.email = "";
    state.isAdmin = false;
    state.profile = null;
    state.myScores = null;
    state.admin.loaded = false;
    localStorage.removeItem(STORAGE_KEYS.SESSION_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.SESSION_EMAIL);
  }

  function openLoginModal() {
    if (state.isDemoMode) {
      showToast("กรุณาวางลิงก์เชื่อมต่อ Google Apps Script หลังบ้านก่อนทดสอบระบบ Login", "warn");
      openSetupModal();
      return;
    }

    document.getElementById("admin-verify-box").classList.add("hidden");
    document.getElementById("input-admin-code").value = "";
    document.getElementById("modal-login").classList.remove("hidden");

    const { clientId } = getRuntimeConfig();
    const gsiWrap = document.getElementById("google-gsi-wrap");
    if (clientId) {
      gsiWrap.classList.remove("hidden");
      renderGoogleSignInButton(clientId);
    } else {
      gsiWrap.classList.add("hidden");
    }
  }

  function closeLoginModal() {
    document.getElementById("modal-login").classList.add("hidden");
  }

  function renderGoogleSignInButton(clientId) {
    const container = document.getElementById("google-signin-button");
    if (!container) return;
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      setTimeout(function () {
        renderGoogleSignInButton(clientId);
      }, 350);
      return;
    }
    if (state.gsiInitializedWithId !== clientId) {
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: handleGoogleCredentialResponse,
        itp_support: true
      });
      state.gsiInitializedWithId = clientId;
    }
    container.innerHTML = "";
    window.google.accounts.id.renderButton(container, {
      theme: "outline",
      size: "large",
      text: "signin_with",
      shape: "rectangular",
      width: 300
    });
  }

  async function handleGoogleCredentialResponse(response) {
    if (!response || !response.credential) return;
    try {
      const res = await callApi("authGoogle", { idToken: response.credential });
      completeAuthenticatedLogin(res);
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  async function handleEmailLoginSubmit(ev) {
    ev.preventDefault();
    const emailInput = document.getElementById("input-login-email");
    const btn = document.getElementById("btn-submit-email-login");
    const email = (emailInput.value || "").trim().toLowerCase();
    if (!email) return;

    btn.disabled = true;
    const origText = btn.textContent;
    btn.textContent = "กำลังตรวจสอบบัญชี...";

    try {
      const res = await callApi("authGoogle", { email: email });
      if (res.requireAdminVerify) {
        state.pendingAdminEmail = res.email;
        document.getElementById("admin-verify-email-label").textContent = res.email;
        document.getElementById("admin-verify-box").classList.remove("hidden");
        document.getElementById("input-admin-code").focus();
        showToast("กรุณากรอกรหัส PIN ครู หรือกดส่งรหัส OTP เข้า Gmail", "info");
      } else {
        completeAuthenticatedLogin(res);
      }
    } catch (err) {
      showToast(err.message, "danger");
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  }

  async function handleSendAdminOtp() {
    if (!state.pendingAdminEmail) return;
    const btn = document.getElementById("btn-send-admin-otp");
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "กำลังส่ง OTP...";
    try {
      const res = await callApi("requestAdminOtp", { email: state.pendingAdminEmail });
      showToast(res.message, "success", 6000);
    } catch (err) {
      showToast(err.message, "danger");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }

  async function handleVerifyAdminSubmit(ev) {
    ev.preventDefault();
    const code = (document.getElementById("input-admin-code").value || "").trim();
    if (!code || !state.pendingAdminEmail) return;

    const btn = document.getElementById("btn-verify-admin-code");
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "กำลังตรวจสอบรหัส...";

    try {
      const res = await callApi("verifyAdminAuth", {
        email: state.pendingAdminEmail,
        code: code
      });
      completeAuthenticatedLogin(res);
    } catch (err) {
      showToast(err.message, "danger");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }

  function completeAuthenticatedLogin(res) {
    saveSessionLocally(res.sessionToken, res.email);
    state.isAdmin = Boolean(res.isAdmin);
    state.profile = res.profile || null;
    state.myScores = res.myScores || null;

    if (Array.isArray(res.subjects)) {
      state.subjects = res.subjects.filter(function (s) { return s.visible; });
    }

    closeLoginModal();
    syncAuthHeaderUI();
    applyProfileToFormIfLoggedIn();
    renderSubjectGrid();
    renderSelectedSubjectPanel();

    if (state.isAdmin) {
      showToast("เข้าสู่ระบบผู้ดูแลระบบ (ครู Admin) สำเร็จ!", "success");
      switchTab("admin");
    } else if (state.profile && state.profile.studentId) {
      showToast(`ยินดีต้อนรับ ${state.profile.firstName} — ดึงข้อมูลเดิมให้เรียบร้อยแล้วครับ`, "success");
    } else {
      showToast("เข้าสู่ระบบด้วย Gmail สำเร็จ! กรุณาบันทึกข้อมูลส่วนตัวครั้งแรก", "success");
      openProfileModal(res.googleHint);
    }
  }

  function handleLogout() {
    if (state.quiz.inProgress) {
      if (!window.confirm("คุณกำลังทำข้อสอบอยู่ ยืนยันการออกจากระบบใช่ไหม?")) {
        return;
      }
      resetQuizViewToForm(true);
    }
    clearLocalSession();
    clearStudentFormInputs();
    syncAuthHeaderUI();
    if (state.activeTab === "admin") {
      switchTab("quiz");
    }
    renderSubjectGrid();
    showToast("ออกจากระบบเรียบร้อยแล้ว", "info");
  }

  function openProfileModal(googleHint) {
    if (!state.sessionToken) return;
    document.getElementById("profile-modal-email").textContent = state.email;
    const p = state.profile || {};
    const hint = googleHint || {};
    document.getElementById("prof-room").value = p.room || document.getElementById("input-room").value.trim() || "";
    document.getElementById("prof-student-id").value = p.studentId || document.getElementById("input-student-id").value.trim() || "";
    document.getElementById("prof-first-name").value = p.firstName || document.getElementById("input-first-name").value.trim() || hint.firstName || "";
    document.getElementById("prof-last-name").value = p.lastName || document.getElementById("input-last-name").value.trim() || hint.lastName || "";
    document.getElementById("prof-no").value = p.no || document.getElementById("input-no").value.trim() || "";
    document.getElementById("prof-section").value = p.section || document.getElementById("input-section").value.trim() || "-";
    document.getElementById("modal-profile").classList.remove("hidden");
  }

  function closeProfileModal() {
    document.getElementById("modal-profile").classList.add("hidden");
  }

  async function handleSaveProfileSubmit(ev) {
    ev.preventDefault();
    const profilePayload = {
      room: document.getElementById("prof-room").value.trim(),
      studentId: document.getElementById("prof-student-id").value.trim(),
      firstName: document.getElementById("prof-first-name").value.trim(),
      lastName: document.getElementById("prof-last-name").value.trim(),
      no: document.getElementById("prof-no").value.trim(),
      section: document.getElementById("prof-section").value.trim() || "-"
    };

    const btn = document.getElementById("btn-submit-profile");
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "กำลังบันทึก...";

    try {
      const res = await callApi("saveProfile", {
        sessionToken: state.sessionToken,
        profile: profilePayload
      });
      state.profile = res.profile;
      state.myScores = res.myScores || state.myScores;
      closeProfileModal();
      syncAuthHeaderUI();
      applyProfileToFormIfLoggedIn();
      renderSubjectGrid();
      showToast("บันทึกข้อมูลนักเรียนผูกกับ Gmail เรียบร้อยแล้ว!", "success");
    } catch (err) {
      showToast(err.message, "danger");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }

  /* ==========================================================================
     6. Taking the Quiz & Server-Side Grading
     ========================================================================== */

  async function handleStartQuiz() {
    const sub = getSelectedSubject();
    if (!sub) {
      window.alert("กรุณาเลือกรายวิชาที่ต้องการสอบซ่อมก่อนครับ");
      return;
    }

    if (sub.deadlineMs && getNowMs() > sub.deadlineMs) {
      window.alert("หมดเวลาทำแล้วครับเพ่!!!!");
      updateCountdownTick();
      return;
    }

    const room = document.getElementById("input-room").value.trim();
    const studentId = document.getElementById("input-student-id").value.trim();
    const firstName = document.getElementById("input-first-name").value.trim();
    const lastName = document.getElementById("input-last-name").value.trim();
    const no = document.getElementById("input-no").value.trim();

    if (!room || !firstName || !lastName || !no || !studentId) {
      window.alert("กรุณากรอกข้อมูลส่วนตัวให้ครบถ้วนก่อนเข้าทำข้อสอบครับ");
      return;
    }

    const startBtn = document.getElementById("btn-start-quiz");
    startBtn.disabled = true;
    startBtn.textContent = "กำลังโหลดข้อสอบแบบสุ่ม...";

    try {
      let questions = [];
      let passingScore = sub.passingScore;
      let deadlineMs = sub.deadlineMs;

      if (state.isDemoMode) {
        const cfg = window.APP_CONFIG || {};
        questions = (cfg.DEMO_QUESTIONS || []).slice();
      } else {
        const res = await callApi("getQuestions", {
          subject: sub.sheetName,
          sessionToken: state.sessionToken || ""
        });
        questions = res.questions || [];
        passingScore = res.passingScore || sub.passingScore;
        deadlineMs = res.deadlineMs || null;
        sub.deadlineMs = deadlineMs;
      }

      state.quiz.inProgress = true;
      state.quiz.isSubmitting = false;
      state.quiz.subjectName = sub.sheetName;
      state.quiz.displayTitle = sub.displayTitle;
      state.quiz.passingScore = passingScore;
      state.quiz.deadlineMs = deadlineMs;
      state.quiz.questions = questions;
      state.quiz.selectedChoices = {};

      document.getElementById("subject-selector-wrap").classList.add("hidden");
      document.getElementById("info-section").classList.add("hidden");
      document.getElementById("result-section").classList.add("hidden");
      document.getElementById("quiz-section").classList.remove("hidden");

      renderQuizQuestions(questions);
      updateQuizProgressUI();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      window.alert(err.message);
      if (String(err.message).indexOf("หมดเวลา") !== -1) {
        loadInitialData(false);
      }
    } finally {
      startBtn.disabled = false;
      startBtn.textContent = "พร้อมแล้วกดตรงนี้เลยไอน้อง!!!!!!";
    }
  }

  function buildSafeImageHtml(url, cssClass, allowZoom) {
    const clean = String(url || "").trim();
    if (!clean) return "";
    const zoomAttr = allowZoom ? ` data-zoom-src="${escapeHtml(clean)}"` : "";
    return `<img src="${escapeHtml(clean)}" class="${cssClass}" alt="รูปประกอบข้อสอบ"${zoomAttr} onerror="this.style.display='none';" />`;
  }

  function renderQuizQuestions(questions) {
    const area = document.getElementById("questions-area");
    area.innerHTML = questions.map(function (q, index) {
      const qImgHtml = q.qImg
        ? `<div class="q-image-wrap">${buildSafeImageHtml(q.qImg, "q-img", true)}</div>`
        : "";

      const choices = [
        { idx: 1, text: q.c1, img: q.c1Img },
        { idx: 2, text: q.c2, img: q.c2Img },
        { idx: 3, text: q.c3, img: q.c3Img },
        { idx: 4, text: q.c4, img: q.c4Img }
      ];

      const choicesHtml = choices.map(function (c) {
        const cImgHtml = buildSafeImageHtml(c.img, "choice-img", false);
        const textHtml = c.text ? `<span>${escapeHtml(c.text)}</span>` : "";
        return `
          <label class="choice-option" data-choice-label="${index}_${c.idx}">
            <input
              type="radio"
              name="quiz_q_${index}"
              data-q-index="${index}"
              data-choice-index="${c.idx}"
            />
            <div class="choice-body">
              ${textHtml}
              ${cImgHtml}
            </div>
          </label>`;
      }).join("");

      return `
        <article class="question-card" id="question-card-${index}">
          <span class="question-number-tag">ข้อที่ ${index + 1} จาก ${questions.length}</span>
          <p class="question-stem">${escapeHtml(q.question)}</p>
          ${qImgHtml}
          <div class="choices-stack">
            ${choicesHtml}
          </div>
        </article>`;
    }).join("");

    // ผูก Event เลือกคำตอบ
    area.querySelectorAll('input[type="radio"][data-q-index]').forEach(function (radio) {
      radio.addEventListener("change", function () {
        const qIdx = parseInt(radio.getAttribute("data-q-index"), 10);
        const cIdx = parseInt(radio.getAttribute("data-choice-index"), 10);
        state.quiz.selectedChoices[qIdx] = cIdx;

        const card = document.getElementById("question-card-" + qIdx);
        if (card) {
          card.classList.remove("unanswered-highlight");
          card.querySelectorAll(".choice-option").forEach(function (lbl) {
            lbl.classList.remove("is-checked");
          });
        }
        const activeLbl = area.querySelector(`[data-choice-label="${qIdx}_${cIdx}"]`);
        if (activeLbl) activeLbl.classList.add("is-checked");

        updateQuizProgressUI();
      });
    });

    // ผูก Event ซูมรูปโจทย์ด้วย Lightbox
    area.querySelectorAll("[data-zoom-src]").forEach(function (img) {
      img.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        openLightbox(img.getAttribute("data-zoom-src"));
      });
    });

    renderMathInNode(area);
  }

  function updateQuizProgressUI() {
    const total = state.quiz.questions.length;
    const answered = Object.keys(state.quiz.selectedChoices).length;
    document.getElementById("quiz-progress-label").textContent = `ตอบแล้ว ${answered} / ${total} ข้อ`;
    const pct = total > 0 ? Math.round((answered / total) * 100) : 0;
    document.getElementById("quiz-progress-fill").style.width = pct + "%";
  }

  async function handleSubmitQuiz() {
    if (state.quiz.isSubmitting) return;

    const questions = state.quiz.questions;
    let firstMissingIndex = -1;
    const answersPayload = [];

    for (let i = 0; i < questions.length; i++) {
      const pickedIdx = state.quiz.selectedChoices[i];
      const card = document.getElementById("question-card-" + i);
      if (!pickedIdx) {
        if (firstMissingIndex === -1) firstMissingIndex = i;
        if (card) card.classList.add("unanswered-highlight");
      } else {
        if (card) card.classList.remove("unanswered-highlight");
        const q = questions[i];
        const choiceTextMap = { 1: q.c1, 2: q.c2, 3: q.c3, 4: q.c4 };
        answersPayload.push({
          id: q.id,
          choiceIndex: pickedIdx,
          answer: choiceTextMap[pickedIdx] || ""
        });
      }
    }

    if (firstMissingIndex !== -1) {
      window.alert("คุณยังทำข้อสอบไม่ครบทุกข้อครับ! กรุณาตรวจสอบข้อที่มีกรอบสีแดงอีกครั้ง");
      const missingCard = document.getElementById("question-card-" + firstMissingIndex);
      if (missingCard) {
        missingCard.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      return;
    }

    if (!window.confirm("ยืนยันการส่งข้อสอบชุดนี้ใช่ไหม?")) {
      return;
    }

    const studentInfo = {
      room: document.getElementById("input-room").value.trim(),
      studentId: document.getElementById("input-student-id").value.trim(),
      firstName: document.getElementById("input-first-name").value.trim(),
      lastName: document.getElementById("input-last-name").value.trim(),
      no: document.getElementById("input-no").value.trim(),
      section: document.getElementById("input-section").value.trim() || "-"
    };

    const submitBtn = document.getElementById("btn-submit-quiz");
    state.quiz.isSubmitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "กำลังตรวจคะแนนและบันทึกข้อมูล...";

    try {
      if (state.isDemoMode) {
        // โหมดตัวอย่างหน้าจอก่อนวางลิงก์ GAS
        showQuizResultScreen({
          score: 2,
          totalQuestions: questions.length,
          passingScore: 2,
          passed: true,
          studentInfo: studentInfo
        });
        return;
      }

      const res = await callApi("submitQuiz", {
        subject: state.quiz.subjectName,
        studentInfo: studentInfo,
        answers: answersPayload,
        sessionToken: state.sessionToken || ""
      });

      if (res.status === "TIMEOUT") {
        window.alert("หมดเวลาทำแล้วครับเพ่!!!!");
        state.quiz.inProgress = false;
        document.getElementById("subject-selector-wrap").classList.remove("hidden");
        await loadInitialData(false);
        return;
      }

      if (res.profile && state.sessionToken) {
        state.profile = res.profile;
        syncAuthHeaderUI();
      }

      window.alert(`ส่งข้อสอบสำเร็จ! คุณได้คะแนน ${res.score} / ${res.totalQuestions} คะแนน`);

      showQuizResultScreen({
        score: res.score,
        totalQuestions: res.totalQuestions,
        passingScore: res.passingScore,
        passed: res.passed,
        studentInfo: studentInfo
      });

      // อัปเดตคะแนนสูงสุดบนการ์ดวิชาสำหรับคนที่ Login
      if (state.sessionToken) {
        callApi("getSessionData", { sessionToken: state.sessionToken })
          .then(function (sessData) {
            state.myScores = sessData.myScores || state.myScores;
            renderSubjectGrid();
          })
          .catch(function () {});
      }
    } catch (err) {
      window.alert("เกิดข้อผิดพลาดในการส่งข้อสอบ: " + err.message);
    } finally {
      state.quiz.isSubmitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = "ส่งข้อสอบ";
    }
  }

  function showQuizResultScreen(result) {
    state.quiz.inProgress = false;
    state.quiz.lastSubmittedStudent = result.studentInfo;

    document.getElementById("quiz-section").classList.add("hidden");
    document.getElementById("subject-selector-wrap").classList.remove("hidden");
    document.getElementById("result-section").classList.remove("hidden");

    document.getElementById("result-student-line").innerHTML =
      `ระบบได้บันทึกผลสอบของ <strong>${escapeHtml(result.studentInfo.firstName)} ${escapeHtml(result.studentInfo.lastName)} (ห้อง ${escapeHtml(result.studentInfo.room)})</strong> แล้ว`;

    document.getElementById("result-score-num").textContent = result.score;
    document.getElementById("result-score-total").textContent = ` / ${result.totalQuestions} คะแนน`;

    const scoreCard = document.getElementById("result-score-card");
    const badge = document.getElementById("result-pass-badge");
    scoreCard.classList.toggle("passed", Boolean(result.passed));

    if (result.passed) {
      badge.className = "badge badge-pass";
      badge.textContent = `✅ ผ่านเกณฑ์แล้ว (เกณฑ์ ≥ ${result.passingScore} คะแนน)`;
    } else {
      badge.className = "badge badge-fail";
      badge.textContent = `ยังไม่ถึงเกณฑ์ผ่าน (ต้องการ ≥ ${result.passingScore} คะแนน) — สุ่มทำใหม่ได้เลย!`;
    }

    const retryNote = document.getElementById("result-retry-note");
    if (state.sessionToken) {
      retryNote.textContent = "คุณเข้าสู่ระบบด้วย Gmail อยู่แล้ว กดปุ่ม “ทำวิชานี้ซ้ำอีกครั้ง” ได้เลยโดยไม่ต้องกรอกข้อมูลใหม่";
    } else {
      retryNote.textContent = "หมายเหตุ: เนื่องจากไม่ได้เข้าสู่ระบบด้วย Gmail หากกดทำซ้ำจะต้องกรอกข้อมูลนักเรียนใหม่อีกครั้ง";
    }

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function resetQuizViewToForm(enforceGuestClear) {
    state.quiz.inProgress = false;
    state.quiz.questions = [];
    state.quiz.selectedChoices = {};

    document.getElementById("subject-selector-wrap").classList.remove("hidden");
    document.getElementById("quiz-section").classList.add("hidden");
    document.getElementById("result-section").classList.add("hidden");
    document.getElementById("info-section").classList.remove("hidden");

    if (state.sessionToken && state.profile) {
      // Login ด้วย Gmail แล้ว -> เติมข้อมูลเดิมให้อัตโนมัติทันที
      applyProfileToFormIfLoggedIn();
    } else if (enforceGuestClear) {
      // ไม่ได้ Login -> ต้องพิมพ์ข้อมูลใหม่ทุกครั้งตามกติกาของครู
      clearStudentFormInputs();
    }
  }

  /* ==========================================================================
     7. Tab 2: Highest Score Lookup
     ========================================================================== */

  function populateSearchSubjectDropdown() {
    const sel = document.getElementById("select-search-subject");
    if (!sel) return;
    const current = sel.value || "ALL";
    let html = `<option value="ALL">ทุกวิชาที่เคยทำ</option>`;
    state.subjects.forEach(function (s) {
      html += `<option value="${escapeHtml(s.sheetName)}">${escapeHtml(s.sheetName)}</option>`;
    });
    sel.innerHTML = html;
    if ([...sel.options].some(function (o) { return o.value === current; })) {
      sel.value = current;
    }
  }

  async function handleCheckHighestScore() {
    const searchId = document.getElementById("input-search-id").value.trim();
    const subjectFilter = document.getElementById("select-search-subject").value || "ALL";
    if (!searchId) {
      window.alert("กรุณากรอกรหัสนักเรียนก่อนกดค้นหาครับ");
      return;
    }

    if (state.isDemoMode) {
      showToast("กรุณาเชื่อมลิงก์ Google Apps Script หลังบ้านก่อนค้นหาฐานข้อมูลจริง", "warn");
      return;
    }

    const resultArea = document.getElementById("search-result-area");
    resultArea.innerHTML = `
      <div style="text-align: center; padding: 28px;">
        <span class="spinner-inline"></span>
        <p style="margin: 10px 0 0 0; color: var(--ink-muted);">กำลังค้นหาประวัติคะแนนจากฐานข้อมูล...</p>
      </div>`;

    try {
      const res = await callApi("getHighestScore", {
        studentId: searchId,
        subject: subjectFilter
      });

      if (!res.found) {
        resultArea.innerHTML = `
          <div class="timer-banner" style="background: var(--status-warn-bg); border-color: var(--status-warn-border); color: var(--status-warn);">
            ⚠️ ${escapeHtml(res.message || "ไม่เจอรหัสนักเรียนอ่ะ ลองกรอกใหม่อีกที!!!!")}
          </div>`;
        return;
      }

      const cardsHtml = (res.subjects || []).map(function (item) {
        const passBadge = item.passed
          ? `<span class="badge badge-pass">✅ ผ่านเกณฑ์ (≥ ${item.passingScore})</span>`
          : `<span class="badge badge-fail">ยังไม่ผ่าน (เกณฑ์ ≥ ${item.passingScore})</span>`;
        return `
          <div class="subject-score-item${item.passed ? " passed" : ""}">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
              <strong style="font-size: 16px; color: var(--brand-navy);">📝 ${escapeHtml(item.subject)}</strong>
              ${passBadge}
            </div>
            <div style="background: var(--bg-elevated); border-radius: 10px; padding: 14px; text-align: center;">
              <span style="font-size: 13px; color: var(--ink-secondary); display: block;">คะแนนสูงสุดที่บันทึกไว้</span>
              <strong style="font-family: var(--font-mono); font-size: 34px; color: ${item.passed ? "var(--status-success)" : "var(--brand-navy)"};">
                ${escapeHtml(item.maxScore)}
              </strong>
              <span style="font-size: 16px; color: var(--ink-secondary);"> / ${escapeHtml(item.totalQuestions)} คะแนน</span>
            </div>
            <div style="display: flex; justify-content: space-between; font-size: 13px; color: var(--ink-muted);">
              <span>ทำไปแล้ว: <strong>${escapeHtml(item.attempts)} ครั้ง</strong></span>
              <span>ล่าสุด: ${escapeHtml(item.lastTimestamp || "-")}</span>
            </div>
          </div>`;
      }).join("");

      resultArea.innerHTML = `
        <div class="student-summary-banner">
          <div>
            <div style="font-size: 17px; font-weight: 700; color: var(--ink-primary);">
              ชื่อ-นามสกุล: ${escapeHtml(res.name)}
            </div>
            <div style="font-size: 14px; color: var(--ink-secondary);">
              รหัสนักเรียน: <strong>${escapeHtml(res.studentId)}</strong> • ห้องเรียน: <strong>${escapeHtml(res.room)}</strong>
            </div>
          </div>
          <span class="badge badge-neutral" style="font-size: 13.5px; padding: 6px 12px;">
            ส่งข้อสอบรวมทั้งหมด ${escapeHtml(res.totalAttempts)} ครั้ง
          </span>
        </div>
        <div class="subject-score-list">
          ${cardsHtml}
        </div>`;
    } catch (err) {
      resultArea.innerHTML = `
        <div class="timer-banner">
          เกิดข้อผิดพลาดในการค้นหา: ${escapeHtml(err.message)}
        </div>`;
    }
  }

  /* ==========================================================================
     8. Tab 3: Teacher Admin Panel (Deadlines, Visibility, Scores & CSV Export)
     ========================================================================== */

  async function loadAdminDashboard(showSyncToast = false) {
    if (!state.isAdmin || !state.sessionToken) return;
    const container = document.getElementById("admin-subjects-container");
    if (!state.admin.loaded || showSyncToast) {
      container.innerHTML = `
        <div style="text-align: center; padding: 24px;">
          <span class="spinner-inline"></span>
          <p style="margin: 8px 0 0 0; color: var(--ink-muted);">กำลังซิงก์ข้อมูลทุกชีตวิชาและคะแนนจาก Google Sheets...</p>
        </div>`;
    }

    try {
      const res = await callApi("adminGetDashboard", {
        sessionToken: state.sessionToken
      });

      state.admin.loaded = true;
      state.admin.spreadsheetUrl = res.spreadsheetUrl || "";
      state.admin.subjects = res.subjects || [];
      state.admin.records = res.records || [];

      if (state.admin.spreadsheetUrl) {
        document.getElementById("link-open-spreadsheet").href = state.admin.spreadsheetUrl;
      }

      // อัปเดตรายการวิชาฝั่งหน้าสอบด้วย (เฉพาะที่เปิดให้นักเรียนเห็น)
      state.subjects = state.admin.subjects.filter(function (s) { return s.visible; });
      if (state.subjects.length > 0 && !state.subjects.some(function (s) { return s.sheetName === state.selectedSubjectName; })) {
        state.selectedSubjectName = state.subjects[0].sheetName;
      }

      renderSubjectGrid();
      renderSelectedSubjectPanel();
      populateSearchSubjectDropdown();

      renderAdminSubjectConfigs();
      populateAdminScoreFilters();
      renderAdminScoresTable();

      if (showSyncToast) {
        showToast("ซิงก์รายวิชาและข้อมูลคะแนนล่าสุดจาก Google Sheets เรียบร้อย!", "success");
      }
    } catch (err) {
      showToast(err.message, "danger");
      container.innerHTML = `<p style="color: var(--status-danger);">${escapeHtml(err.message)}</p>`;
    }
  }

  function renderAdminSubjectConfigs() {
    const container = document.getElementById("admin-subjects-container");
    const list = state.admin.subjects;

    if (!list || list.length === 0) {
      container.innerHTML = `
        <p style="color: var(--ink-muted); text-align: center; padding: 18px;">
          ยังไม่มีชีตวิชาในไฟล์ Google Sheets (กด “+” เพิ่มชีตใหม่ในไฟล์รวมข้อสอบซ่อม แล้วกด “ซิงก์จากชีตล่าสุด” ได้เลย)
        </p>`;
      return;
    }

    const now = getNowMs();

    container.innerHTML = list.map(function (sub, idx) {
      const localDt = isoToBangkokDatetimeLocal(sub.deadlineIso);
      const isExpired = Boolean(sub.deadlineMs && now > sub.deadlineMs);

      let statusBadge = "";
      if (!sub.visible) {
        statusBadge = `<span class="badge badge-neutral">🙈 ซ่อนจากหน้านักเรียน</span>`;
      } else if (!sub.isReady) {
        statusBadge = `<span class="badge badge-fail">⚠️ ยังไม่มีข้อสอบในชีต (0 ข้อ)</span>`;
      } else if (isExpired) {
        statusBadge = `<span class="badge badge-fail">🛑 ปิดรับแล้ว (เลย Deadline)</span>`;
      } else {
        statusBadge = `<span class="badge badge-pass">🟢 เปิดให้นักเรียนสอบ (${sub.totalQuestionsInBank} ข้อในคลัง)</span>`;
      }

      return `
        <div class="admin-subject-card" data-admin-sub-card="${idx}" data-sheet-name="${escapeHtml(sub.sheetName)}">
          <div class="admin-subject-head">
            <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
              <strong style="font-size: 17px; color: var(--brand-navy);">แท็บชีต: ${escapeHtml(sub.sheetName)}</strong>
              ${statusBadge}
              <span style="font-size: 13px; color: var(--ink-muted);">• คลังข้อสอบมี ${escapeHtml(sub.totalQuestionsInBank)} ข้อ</span>
            </div>

            <div style="display: flex; align-items: center; gap: 14px; flex-wrap: wrap;">
              <label class="switch-label">
                <input type="checkbox" class="adm-input-visible" ${sub.visible ? "checked" : ""} />
                <span>แสดงให้นักเรียนเห็น</span>
              </label>
              <button type="button" class="btn btn-primary btn-sm adm-btn-save-one" data-idx="${idx}">
                💾 บันทึกวิชานี้
              </button>
            </div>
          </div>

          <div class="admin-fields-grid">
            <div class="form-group">
              <label class="form-label">วัน-เวลาปิดระบบ (Deadline เวลาไทย)</label>
              <input type="datetime-local" class="form-input adm-input-deadline" value="${escapeHtml(localDt)}" />
              <div style="display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap;">
                <button type="button" class="btn btn-ghost btn-sm adm-btn-tonight" data-idx="${idx}" style="padding: 3px 8px; min-height: 28px; font-size: 12px;">
                  ตั้งเป็นคืนนี้ 23:59
                </button>
                <button type="button" class="btn btn-ghost btn-sm adm-btn-clear-dl" data-idx="${idx}" style="padding: 3px 8px; min-height: 28px; font-size: 12px;">
                  ล้างเวลา (เปิดตลอด)
                </button>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">จำนวนข้อที่สุ่มให้ทำ</label>
              <input type="number" class="form-input adm-input-qcount" min="1" max="200" value="${escapeHtml(sub.questionCount)}" />
            </div>

            <div class="form-group">
              <label class="form-label">เกณฑ์คะแนนผ่าน</label>
              <input type="number" class="form-input adm-input-pass" min="1" max="200" step="0.5" value="${escapeHtml(sub.passingScore)}" />
            </div>

            <div class="form-group">
              <label class="form-label">ชื่อหัวข้อที่แสดงบนเว็บ</label>
              <input type="text" class="form-input adm-input-title" value="${escapeHtml(sub.displayTitle)}" />
            </div>

            <div class="form-group" style="grid-column: 1 / -1;">
              <label class="form-label">คำชี้แจงใต้หัวข้อ</label>
              <input type="text" class="form-input adm-input-desc" value="${escapeHtml(sub.description)}" />
            </div>
          </div>
        </div>`;
    }).join("");

    // เมื่อครูเปลี่ยนเลขเกณฑ์คะแนนผ่าน หากคำชี้แจงเป็นประโยคมาตรฐาน ให้อัปเดตตัวเลขในคำชี้แจงตามอัตโนมัติ
    container.querySelectorAll(".admin-subject-card").forEach(function (card) {
      const passInput = card.querySelector(".adm-input-pass");
      const descInput = card.querySelector(".adm-input-desc");
      passInput.addEventListener("input", function () {
        const val = passInput.value.trim();
        if (val && /มากกว่าหรือเท่ากับ\s*[\d.]+\s*คะแนนขึ้นไป/.test(descInput.value)) {
          descInput.value = descInput.value.replace(
            /มากกว่าหรือเท่ากับ\s*[\d.]+\s*คะแนนขึ้นไป/,
            `มากกว่าหรือเท่ากับ ${val} คะแนนขึ้นไป`
          );
        }
      });
    });

    container.querySelectorAll(".adm-btn-clear-dl").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const card = btn.closest(".admin-subject-card");
        card.querySelector(".adm-input-deadline").value = "";
      });
    });

    container.querySelectorAll(".adm-btn-tonight").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const card = btn.closest(".admin-subject-card");
        const todayIso = isoToBangkokDatetimeLocal(new Date(getNowMs()).toISOString());
        const datePart = todayIso.split("T")[0];
        if (datePart) {
          card.querySelector(".adm-input-deadline").value = datePart + "T23:59";
        }
      });
    });

    container.querySelectorAll(".adm-btn-save-one").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        const card = btn.closest(".admin-subject-card");
        const payload = collectCardSubjectConfig(card);
        await saveAdminSubjectConfigs([payload], btn);
      });
    });
  }

  function collectCardSubjectConfig(card) {
    const sheetName = card.getAttribute("data-sheet-name");
    const visible = card.querySelector(".adm-input-visible").checked;
    const dlLocal = card.querySelector(".adm-input-deadline").value;
    const questionCount = parseInt(card.querySelector(".adm-input-qcount").value, 10) || 10;
    const passingScore = parseFloat(card.querySelector(".adm-input-pass").value) || 9;
    const displayTitle = card.querySelector(".adm-input-title").value.trim();
    const description = card.querySelector(".adm-input-desc").value.trim();

    return {
      sheetName: sheetName,
      visible: visible,
      deadlineIso: datetimeLocalToBangkokIso(dlLocal),
      questionCount: questionCount,
      passingScore: passingScore,
      displayTitle: displayTitle,
      description: description
    };
  }

  async function saveAdminSubjectConfigs(subjectsList, triggerBtn) {
    if (!subjectsList || subjectsList.length === 0) return;
    const origText = triggerBtn ? triggerBtn.textContent : "";
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = "กำลังบันทึก...";
    }

    try {
      const res = await callApi("adminSaveSubjectConfig", {
        sessionToken: state.sessionToken,
        subjects: subjectsList
      });

      state.admin.subjects = res.subjects || state.admin.subjects;
      state.subjects = state.admin.subjects.filter(function (s) { return s.visible; });
      if (state.subjects.length > 0 && !state.subjects.some(function (s) { return s.sheetName === state.selectedSubjectName; })) {
        state.selectedSubjectName = state.subjects[0].sheetName;
      }

      renderAdminSubjectConfigs();
      renderSubjectGrid();
      renderSelectedSubjectPanel();
      populateSearchSubjectDropdown();
      populateAdminScoreFilters();
      renderAdminScoresTable();

      showToast(res.message || "บันทึกการตั้งค่าเรียบร้อยแล้ว", "success");
    } catch (err) {
      showToast(err.message, "danger");
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = origText;
      }
    }
  }

  function populateAdminScoreFilters() {
    const subSel = document.getElementById("admin-filter-subject");
    const roomSel = document.getElementById("admin-filter-room");
    const prevSub = subSel.value || "ALL";
    const prevRoom = roomSel.value || "ALL";

    const subjectSet = new Set();
    state.admin.subjects.forEach(function (s) { subjectSet.add(s.sheetName); });
    state.admin.records.forEach(function (r) { if (r.subject) subjectSet.add(r.subject); });

    const roomSet = new Set();
    state.admin.records.forEach(function (r) {
      if (r.room && r.room !== "-") roomSet.add(r.room);
    });

    let subHtml = `<option value="ALL">ทุกวิชา</option>`;
    Array.from(subjectSet).forEach(function (s) {
      subHtml += `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`;
    });
    subSel.innerHTML = subHtml;
    if ([...subSel.options].some(function (o) { return o.value === prevSub; })) {
      subSel.value = prevSub;
    }

    const sortedRooms = Array.from(roomSet).sort(function (a, b) {
      return a.localeCompare(b, "th", { numeric: true });
    });
    let roomHtml = `<option value="ALL">ทุกห้อง</option>`;
    sortedRooms.forEach(function (rm) {
      roomHtml += `<option value="${escapeHtml(rm)}">${escapeHtml(rm)}</option>`;
    });
    roomSel.innerHTML = roomHtml;
    if ([...roomSel.options].some(function (o) { return o.value === prevRoom; })) {
      roomSel.value = prevRoom;
    }
  }

  function getPassThresholdMap() {
    const map = {};
    state.admin.subjects.forEach(function (s) {
      map[s.sheetName] = s.passingScore;
    });
    return map;
  }

  function renderAdminScoresTable() {
    const subFilter = document.getElementById("admin-filter-subject").value || "ALL";
    const roomFilter = document.getElementById("admin-filter-room").value || "ALL";
    const mode = document.getElementById("admin-filter-mode").value || "BEST";
    const statusFilter = document.getElementById("admin-filter-status").value || "ALL";
    const query = (document.getElementById("admin-filter-search").value || "").trim().toLowerCase();

    const passMap = getPassThresholdMap();
    const rawRecords = state.admin.records || [];

    // 1) กรองตามวิชาและห้องเบื้องต้น
    const preFiltered = rawRecords.filter(function (r) {
      if (subFilter !== "ALL" && r.subject !== subFilter) return false;
      if (roomFilter !== "ALL" && r.room !== roomFilter) return false;
      return true;
    });

    let rows = [];
    if (mode === "BEST") {
      // รวมคะแนนสูงสุดของแต่ละคนแยกตามรายวิชา
      const grouped = {};
      preFiltered.forEach(function (r) {
        const key = (r.subject || "") + "::" + (r.studentId || (r.firstName + "_" + r.lastName)).toLowerCase();
        const threshold = Math.min(passMap[r.subject] || 9, r.totalQuestions || 10);
        if (!grouped[key]) {
          grouped[key] = {
            subject: r.subject,
            room: r.room,
            no: r.no,
            studentId: r.studentId,
            fullName: (r.firstName + " " + r.lastName).trim(),
            firstName: r.firstName,
            lastName: r.lastName,
            section: r.section,
            score: r.score,
            totalQuestions: r.totalQuestions || 10,
            passingScore: threshold,
            attempts: 1,
            timestamp: r.timestamp,
            email: r.email
          };
        } else {
          grouped[key].attempts++;
          grouped[key].timestamp = r.timestamp;
          if (r.score >= grouped[key].score) {
            grouped[key].score = r.score;
            grouped[key].totalQuestions = r.totalQuestions || 10;
            grouped[key].room = r.room || grouped[key].room;
            grouped[key].no = r.no || grouped[key].no;
            grouped[key].fullName = (r.firstName + " " + r.lastName).trim() || grouped[key].fullName;
            grouped[key].firstName = r.firstName || grouped[key].firstName;
            grouped[key].lastName = r.lastName || grouped[key].lastName;
          }
        }
      });

      rows = Object.keys(grouped).map(function (k) {
        const item = grouped[k];
        item.passed = item.score >= item.passingScore;
        return item;
      });

      // เรียงตาม วิชา -> ห้อง -> เลขที่
      rows.sort(function (a, b) {
        if (a.subject !== b.subject) return a.subject.localeCompare(b.subject, "th");
        if (a.room !== b.room) return a.room.localeCompare(b.room, "th", { numeric: true });
        return (parseInt(a.no, 10) || 999) - (parseInt(b.no, 10) || 999);
      });
    } else {
      // แสดงประวัติทุกครั้ง (ล่าสุดอยู่บนสุด)
      rows = preFiltered.slice().reverse().map(function (r) {
        const threshold = Math.min(passMap[r.subject] || 9, r.totalQuestions || 10);
        const passed = r.resultLabel
          ? r.resultLabel === "ผ่าน"
          : r.score >= threshold;
        return {
          subject: r.subject,
          room: r.room,
          no: r.no,
          studentId: r.studentId,
          fullName: (r.firstName + " " + r.lastName).trim(),
          firstName: r.firstName,
          lastName: r.lastName,
          section: r.section,
          score: r.score,
          totalQuestions: r.totalQuestions || 10,
          passingScore: threshold,
          passed: passed,
          attempts: null,
          timestamp: r.timestamp,
          email: r.email
        };
      });
    }

    // 2) กรองตามสถานะ ผ่าน/ไม่ผ่าน และคำค้นหา
    const finalRows = rows.filter(function (item) {
      if (statusFilter === "PASS" && !item.passed) return false;
      if (statusFilter === "FAIL" && item.passed) return false;
      if (query) {
        const hay = `${item.studentId} ${item.fullName} ${item.room} ${item.email}`.toLowerCase();
        if (hay.indexOf(query) === -1) return false;
      }
      return true;
    });

    state.admin.filteredRows = finalRows;

    // อัปเดตตัวเลขสถิติ
    const passedCount = finalRows.filter(function (r) { return r.passed; }).length;
    const failedCount = finalRows.length - passedCount;
    const sumScore = finalRows.reduce(function (acc, r) { return acc + (Number(r.score) || 0); }, 0);
    const avgScore = finalRows.length > 0 ? (sumScore / finalRows.length).toFixed(2) : "0.0";

    document.getElementById("admin-stat-count").textContent = finalRows.length;
    document.getElementById("admin-stat-passed").textContent = passedCount;
    document.getElementById("admin-stat-failed").textContent = failedCount;
    document.getElementById("admin-stat-avg").textContent = avgScore;

    const tbody = document.getElementById("admin-scores-tbody");
    if (finalRows.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="9" style="text-align: center; padding: 24px; color: var(--ink-muted);">ไม่พบข้อมูลคะแนนตามเงื่อนไขที่กรอง</td>
        </tr>`;
      return;
    }

    tbody.innerHTML = finalRows.map(function (r) {
      const badgeHtml = r.passed
        ? `<span class="badge badge-pass">ผ่าน</span>`
        : `<span class="badge badge-fail">ไม่ผ่าน</span>`;
      const metaCol = r.attempts !== null
        ? `${r.attempts} ครั้ง (ล่าสุด ${escapeHtml(r.timestamp)})`
        : escapeHtml(r.timestamp);
      return `
        <tr>
          <td><strong>${escapeHtml(r.subject)}</strong></td>
          <td>${escapeHtml(r.room)}</td>
          <td>${escapeHtml(r.no)}</td>
          <td style="font-family: var(--font-mono);">${escapeHtml(r.studentId)}</td>
          <td>${escapeHtml(r.fullName)}</td>
          <td>${escapeHtml(r.section)}</td>
          <td style="font-family: var(--font-mono); font-weight: 700;">${escapeHtml(r.score)} / ${escapeHtml(r.totalQuestions)}</td>
          <td>${badgeHtml}</td>
          <td style="font-size: 13px; color: var(--ink-secondary);">${metaCol}</td>
        </tr>`;
    }).join("");
  }

  function handleExportAdminCsv() {
    const rows = state.admin.filteredRows || [];
    if (rows.length === 0) {
      showToast("ไม่มีข้อมูลในตารางให้ดาวน์โหลด", "warn");
      return;
    }

    const mode = document.getElementById("admin-filter-mode").value || "BEST";
    const subFilter = document.getElementById("admin-filter-subject").value || "ALL";
    const roomFilter = document.getElementById("admin-filter-room").value || "ALL";

    const headers = mode === "BEST"
      ? ["วิชา", "ห้อง", "เลขที่", "รหัสนักเรียน", "ชื่อ", "นามสกุล", "ตอน", "คะแนนสูงสุด", "คะแนนเต็ม", "ผลการสอบ", "จำนวนครั้งที่ทำ", "เวลาส่งล่าสุด", "อีเมล"]
      : ["ประทับเวลา", "วิชา", "ห้อง", "เลขที่", "รหัสนักเรียน", "ชื่อ", "นามสกุล", "ตอน", "คะแนนที่ได้", "คะแนนเต็ม", "ผลการสอบ", "อีเมล"];

    function csvCell(val, forceTextFormula) {
      const str = String(val === undefined || val === null ? "" : val);
      // ป้องกัน Excel แปลงห้อง 5/7 เป็นวันที่ 7 พ.ค. หรือตัดเลข 0 นำหน้ารหัสนักเรียน
      if (forceTextFormula && str && str !== "-") {
        return `="${str.replace(/"/g, '""')}"`;
      }
      return `"${str.replace(/"/g, '""')}"`;
    }

    const lines = [headers.map(function (h) { return csvCell(h, false); }).join(",")];

    rows.forEach(function (r) {
      const statusStr = r.passed ? "ผ่าน" : "ไม่ผ่าน";
      if (mode === "BEST") {
        lines.push([
          csvCell(r.subject, false),
          csvCell(r.room, true),
          csvCell(r.no, false),
          csvCell(r.studentId, true),
          csvCell(r.firstName, false),
          csvCell(r.lastName, false),
          csvCell(r.section, true),
          csvCell(r.score, false),
          csvCell(r.totalQuestions, false),
          csvCell(statusStr, false),
          csvCell(r.attempts, false),
          csvCell(r.timestamp, false),
          csvCell(r.email || "-", false)
        ].join(","));
      } else {
        lines.push([
          csvCell(r.timestamp, false),
          csvCell(r.subject, false),
          csvCell(r.room, true),
          csvCell(r.no, false),
          csvCell(r.studentId, true),
          csvCell(r.firstName, false),
          csvCell(r.lastName, false),
          csvCell(r.section, true),
          csvCell(r.score, false),
          csvCell(r.totalQuestions, false),
          csvCell(statusStr, false),
          csvCell(r.email || "-", false)
        ].join(","));
      }
    });

    // ใส่ UTF-8 BOM (\uFEFF) เพื่อให้เปิดใน Microsoft Excel แล้วภาษาไทยไม่เพี้ยน 100%
    const csvContent = "\uFEFF" + lines.join("\r\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeRoom = roomFilter.replace(/\//g, "-");
    link.href = url;
    link.download = `คะแนนสอบซ่อม_${subFilter}_${safeRoom}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    showToast("ดาวน์โหลดไฟล์ CSV เรียบร้อยแล้ว", "success");
  }

  async function handleAdminSavePin() {
    const pinInput = document.getElementById("input-admin-new-pin");
    const newPin = (pinInput.value || "").trim();
    if (newPin.length < 4) {
      showToast("กรุณาตั้งรหัส PIN อย่างน้อย 4 ตัวอักษร/ตัวเลข", "warn");
      return;
    }

    const btn = document.getElementById("btn-admin-save-pin");
    btn.disabled = true;
    try {
      const res = await callApi("adminChangePin", {
        sessionToken: state.sessionToken,
        newPin: newPin
      });
      pinInput.value = "";
      showToast(res.message, "success");
    } catch (err) {
      showToast(err.message, "danger");
    } finally {
      btn.disabled = false;
    }
  }

  /* ==========================================================================
     9. Setup Modal (Connect GAS Web App URL)
     ========================================================================== */

  function openSetupModal() {
    const { gasUrl, clientId } = getRuntimeConfig();
    document.getElementById("setup-gas-url").value = gasUrl;
    document.getElementById("setup-client-id").value = clientId;
    document.getElementById("modal-setup").classList.remove("hidden");
  }

  function closeSetupModal() {
    document.getElementById("modal-setup").classList.add("hidden");
  }

  async function handleSaveSetupSubmit(ev) {
    ev.preventDefault();
    const gasUrl = document.getElementById("setup-gas-url").value.trim();
    const clientId = document.getElementById("setup-client-id").value.trim();

    if (!gasUrl || !gasUrl.startsWith("https://script.google.com/")) {
      showToast("กรุณาวางลิงก์ Google Apps Script Web App URL ที่ขึ้นต้นด้วย https://script.google.com/", "warn");
      return;
    }

    const btn = document.getElementById("btn-test-setup");
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "กำลังทดสอบการเชื่อมต่อ...";

    try {
      await callApi("publicInit", {}, gasUrl);
      localStorage.setItem(STORAGE_KEYS.GAS_URL_OVERRIDE, gasUrl);
      if (clientId) {
        localStorage.setItem(STORAGE_KEYS.CLIENT_ID_OVERRIDE, clientId);
      } else {
        localStorage.removeItem(STORAGE_KEYS.CLIENT_ID_OVERRIDE);
      }
      closeSetupModal();
      showToast("เชื่อมต่อ Google Sheets สำเร็จแล้ว!", "success");
      await loadInitialData(false);
    } catch (err) {
      showToast("เชื่อมต่อไม่สำเร็จ: " + err.message, "danger", 6000);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }

  function handleClearSetup() {
    localStorage.removeItem(STORAGE_KEYS.GAS_URL_OVERRIDE);
    localStorage.removeItem(STORAGE_KEYS.CLIENT_ID_OVERRIDE);
    closeSetupModal();
    showToast("ล้างค่าลิงก์ในเบราว์เซอร์นี้แล้ว", "info");
    loadInitialData(false);
  }

  /* ==========================================================================
     10. Event Bindings
     ========================================================================== */

  function bindAllEvents() {
    // Tabs
    document.getElementById("tab-btn-quiz").addEventListener("click", function () { switchTab("quiz"); });
    document.getElementById("tab-btn-score").addEventListener("click", function () { switchTab("score"); });
    document.getElementById("tab-btn-admin").addEventListener("click", function () { switchTab("admin"); });

    // Refresh subjects
    document.getElementById("btn-refresh-subjects").addEventListener("click", function () {
      loadInitialData(true);
    });

    // Quiz actions
    document.getElementById("btn-start-quiz").addEventListener("click", handleStartQuiz);
    document.getElementById("btn-submit-quiz").addEventListener("click", handleSubmitQuiz);
    document.getElementById("btn-cancel-quiz").addEventListener("click", function () {
      if (window.confirm("ต้องการยกเลิกข้อสอบชุดนี้แล้วกลับไปหน้ากรอกข้อมูลใช่ไหม?")) {
        resetQuizViewToForm(false);
      }
    });
    document.getElementById("btn-retry-same-subject").addEventListener("click", function () {
      resetQuizViewToForm(true);
    });
    document.getElementById("btn-check-my-max").addEventListener("click", function () {
      const lastSid = (state.quiz.lastSubmittedStudent && state.quiz.lastSubmittedStudent.studentId) ||
                      (state.profile && state.profile.studentId) || "";
      if (lastSid) {
        document.getElementById("input-search-id").value = lastSid;
      }
      switchTab("score");
      if (lastSid) {
        handleCheckHighestScore();
      }
    });

    // Score lookup (Tab 2)
    document.getElementById("btn-search-score").addEventListener("click", handleCheckHighestScore);
    document.getElementById("input-search-id").addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        handleCheckHighestScore();
      }
    });
    document.getElementById("select-search-subject").addEventListener("change", function () {
      if (document.getElementById("input-search-id").value.trim()) {
        handleCheckHighestScore();
      }
    });

    // Login & Profile modals
    document.getElementById("btn-open-login").addEventListener("click", openLoginModal);
    document.getElementById("btn-inline-login").addEventListener("click", openLoginModal);
    document.getElementById("btn-close-login").addEventListener("click", closeLoginModal);
    document.getElementById("form-email-login").addEventListener("submit", handleEmailLoginSubmit);
    document.getElementById("btn-send-admin-otp").addEventListener("click", handleSendAdminOtp);
    document.getElementById("form-admin-verify").addEventListener("submit", handleVerifyAdminSubmit);
    document.getElementById("btn-logout").addEventListener("click", handleLogout);

    document.getElementById("btn-open-profile").addEventListener("click", function () { openProfileModal(); });
    document.getElementById("btn-close-profile").addEventListener("click", closeProfileModal);
    document.getElementById("btn-cancel-profile").addEventListener("click", closeProfileModal);
    document.getElementById("form-save-profile").addEventListener("submit", handleSaveProfileSubmit);

    // Setup modal
    document.getElementById("btn-open-setup").addEventListener("click", openSetupModal);
    document.getElementById("btn-banner-setup").addEventListener("click", openSetupModal);
    document.getElementById("btn-close-setup").addEventListener("click", closeSetupModal);
    document.getElementById("form-save-setup").addEventListener("submit", handleSaveSetupSubmit);
    document.getElementById("btn-clear-setup").addEventListener("click", handleClearSetup);

    // Admin actions
    document.getElementById("btn-admin-sync").addEventListener("click", function () {
      loadAdminDashboard(true);
    });
    document.getElementById("btn-admin-save-all").addEventListener("click", async function (ev) {
      const cards = document.querySelectorAll("#admin-subjects-container .admin-subject-card");
      const payloads = Array.from(cards).map(collectCardSubjectConfig);
      await saveAdminSubjectConfigs(payloads, ev.currentTarget);
    });
    document.getElementById("admin-filter-subject").addEventListener("change", renderAdminScoresTable);
    document.getElementById("admin-filter-room").addEventListener("change", renderAdminScoresTable);
    document.getElementById("admin-filter-mode").addEventListener("change", renderAdminScoresTable);
    document.getElementById("admin-filter-status").addEventListener("change", renderAdminScoresTable);
    document.getElementById("admin-filter-search").addEventListener("input", renderAdminScoresTable);
    document.getElementById("btn-admin-export-csv").addEventListener("click", handleExportAdminCsv);
    document.getElementById("btn-admin-save-pin").addEventListener("click", handleAdminSavePin);

    // Lightbox & Escape key
    document.getElementById("lightbox-overlay").addEventListener("click", closeLightbox);
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") {
        closeLightbox();
        closeLoginModal();
        closeProfileModal();
        closeSetupModal();
      }
    });
  }

  window.addEventListener("DOMContentLoaded", initApp);
})();
