/**
 * ============================================================================
 * ระบบแบบทดสอบออนไลน์สุ่มข้อสอบและตรวจคะแนนสอบซ่อมวิชาฟิสิกส์ (Multi-Subject + Web Editor Edition)
 * Google Apps Script Backend API (CORS-safe JSON API สำหรับ GitHub Pages / Safari)
 *
 * ฟีเจอร์หลังบ้านครบวงจร:
 *  - จัดการหลายรายวิชาในไฟล์ Google Sheets เดียว ("รวมข้อสอบซ่อม")
 *  - เพิ่ม / แก้ไข / ลบ รายวิชา และข้อสอบผ่านหน้าเว็บ Admin ได้โดยตรง (ไม่ต้องเปิดชีต)
 *  - อัปโหลดรูปโจทย์และรูปตัวเลือกจากหน้าเว็บ (รวมถึงกดวางรูปจาก Clipboard) เข้า Google Drive อัตโนมัติ
 *  - ตั้งเวลาปิดระบบ (Deadline), เปิด/ซ่อนวิชา, จำนวนข้อสุ่ม, เกณฑ์คะแนนผ่าน จากหน้าเว็บ Admin
 *  - ระบบ Login ด้วย Gmail จดจำข้อมูลนักเรียน + โหมดไม่ Login + ตรวจคะแนนฝั่ง Server 100%
 * ============================================================================
 */

const CONFIG = {
  // ผูกกับไฟล์ Google Sheets "รวมข้อสอบซ่อม" โดยตรง
  SPREADSHEET_ID: '1V_p8D07pA_L3axNhZJkZMmWe6XTla2oJsbk8vJnlzws',

  // โฟลเดอร์หลักใน Google Drive ("web app งานซ่อม ใหม่") สำหรับสร้างโฟลเดอร์ย่อยเก็บรูปโจทย์อัตโนมัติ
  DRIVE_PROJECT_FOLDER_ID: '1upFdan8BHvsPiOaroUtdor6OEl_t0wsY',
  EXAM_IMAGES_FOLDER_NAME: 'รูปภาพข้อสอบ (อัปโหลดจากเว็บ)',

  // อีเมลครูผู้ดูแลระบบ (มีสิทธิ์เข้าหน้า Admin จัดการโจทย์ ตั้งค่า Deadline และดู/Export คะแนน)
  ADMIN_EMAILS: [
    'chawanon4555@gmail.com'
  ],

  // (ทางเลือก) วาง Google OAuth 2.0 Client ID หากต้องการใช้ปุ่ม Sign in with Google แบบ OAuth เต็มรูปแบบ
  GOOGLE_CLIENT_ID: '',

  // อนุญาตให้นักเรียนเข้าสู่ระบบด้วยอีเมล Gmail ได้ทันทีแม้ยังไม่ตั้งค่า GOOGLE_CLIENT_ID
  // (สำหรับอีเมล Admin จะบังคับยืนยันตัวตนด้วย Google ID Token, รหัส OTP ทาง Gmail หรือรหัส PIN ครูเสมอ)
  ALLOW_EMAIL_LOGIN_WHEN_NO_CLIENT_ID: true,

  // อายุเซสชันการจดจำบัญชี (30 วัน)
  SESSION_TTL_MS: 30 * 24 * 60 * 60 * 1000,

  // ค่าเริ่มต้นของรายวิชาใหม่
  DEFAULT_QUESTION_COUNT: 10,
  DEFAULT_PASSING_SCORE: 9,

  // ชื่อชีตระบบที่จะไม่ถูกนำมาแสดงเป็นรายวิชาสอบ
  SCORE_SHEET_NAME: 'คะแนนนักเรียน',
  SUBJECT_CONFIG_SHEET_NAME: '_ตั้งค่าวิชา',
  USER_PROFILE_SHEET_NAME: '_ข้อมูลผู้ใช้'
};

const QUESTION_SHEET_HEADERS = [
  'โจทย์',
  'ลิงก์รูปภาพของโจทย์',
  'ตัวเลือก 1',
  'ลิงก์รูปภาพตัวเลือก 1',
  'ตัวเลือก 2',
  'ลิงก์รูปภาพตัวเลือก 2',
  'ตัวเลือก 3',
  'ลิงก์รูปภาพตัวเลือก 3',
  'ตัวเลือก 4',
  'ลิงก์รูปภาพตัวเลือก 4',
  'เฉลย'
];

/**
 * Health check & Public bootstrap endpoint (GET)
 */
function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'ping';
    const ss = getSpreadsheet_();
    ensureSystemSheets_(ss);

    if (action === 'ping' || action === 'publicInit') {
      const subjects = getSubjectsWithConfig_(ss, false);
      return jsonResponse_({
        ok: true,
        service: 'Physics Remedial Exam API v2 (Web Question Editor Enabled)',
        spreadsheetTitle: ss.getName(),
        subjects: subjects,
        requireGoogleClientId: Boolean(getGoogleClientId_()),
        googleClientId: getGoogleClientId_(),
        serverTime: new Date().toISOString(),
        serverTimestamp: Date.now()
      });
    }

    return jsonResponse_({ ok: false, error: 'ไม่รองรับคำสั่ง GET: ' + action });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

/**
 * Main JSON API endpoint (POST text/plain;charset=utf-8 เพื่อป้องกัน Safari ติด CORS Preflight 100%)
 */
function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const action = body.action || '';

    switch (action) {
      case 'ping':
      case 'publicInit':
        return jsonResponse_(handlePublicInit_(body));
      case 'authGoogle':
        return jsonResponse_(handleAuthGoogle_(body));
      case 'requestAdminOtp':
        return jsonResponse_(handleRequestAdminOtp_(body));
      case 'verifyAdminAuth':
        return jsonResponse_(handleVerifyAdminAuth_(body));
      case 'getSessionData':
        return jsonResponse_(handleGetSessionData_(body));
      case 'saveProfile':
        return jsonResponse_(handleSaveProfile_(body));
      case 'getQuestions':
        return jsonResponse_(handleGetQuestions_(body));
      case 'submitQuiz':
        return jsonResponse_(handleSubmitQuiz_(body));
      case 'getHighestScore':
        return jsonResponse_(handleGetHighestScore_(body));

      // Admin Endpoints: Dashboard, Settings & PIN
      case 'adminGetDashboard':
        return jsonResponse_(handleAdminGetDashboard_(body));
      case 'adminSaveSubjectConfig':
        return jsonResponse_(handleAdminSaveSubjectConfig_(body));
      case 'adminChangePin':
        return jsonResponse_(handleAdminChangePin_(body));

      // Admin Endpoints: Subject Management & Question Editor + Image Upload
      case 'adminCreateSubject':
        return jsonResponse_(handleAdminCreateSubject_(body));
      case 'adminRenameSubject':
        return jsonResponse_(handleAdminRenameSubject_(body));
      case 'adminDeleteSubject':
        return jsonResponse_(handleAdminDeleteSubject_(body));
      case 'adminListQuestions':
        return jsonResponse_(handleAdminListQuestions_(body));
      case 'adminSaveQuestion':
        return jsonResponse_(handleAdminSaveQuestion_(body));
      case 'adminDeleteQuestion':
        return jsonResponse_(handleAdminDeleteQuestion_(body));
      case 'adminUploadImage':
        return jsonResponse_(handleAdminUploadImage_(body));

      default:
        return jsonResponse_({ ok: false, error: 'ไม่พบคำสั่ง API: ' + action });
    }
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

/**
 * ฟังก์ชันช่วยกระตุ้นสิทธิ์ DriveApp / MailApp / SpreadsheetApp ใน Apps Script Editor (กด Run ครั้งเดียวหากต้องการตรวจสิทธิ์)
 */
function authorizePermissions() {
  const ss = getSpreadsheet_();
  DriveApp.getRootFolder().getName();
  MailApp.getRemainingDailyQuota();
  Logger.log('เชื่อมต่อสำเร็จ: ' + ss.getName());
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getSpreadsheet_() {
  if (CONFIG.SPREADSHEET_ID) {
    try {
      return SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    } catch (_) {}
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

function getGoogleClientId_() {
  const propId = PropertiesService.getScriptProperties().getProperty('GOOGLE_CLIENT_ID');
  return (propId || CONFIG.GOOGLE_CLIENT_ID || '').trim();
}

function isAdminEmail_(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return false;
  return CONFIG.ADMIN_EMAILS.some(function(a) {
    return String(a).trim().toLowerCase() === normalized;
  });
}

function isSystemSheetName_(name) {
  const s = String(name || '').trim();
  if (!s) return true;
  if (s === CONFIG.SCORE_SHEET_NAME) return true;
  if (s === CONFIG.SUBJECT_CONFIG_SHEET_NAME) return true;
  if (s === CONFIG.USER_PROFILE_SHEET_NAME) return true;
  if (s.charAt(0) === '_') return true;
  return false;
}

/* ============================================================================
   1. Session & Admin Security (HMAC-SHA256 + OTP / PIN Protection)
   ============================================================================ */

function getHmacSecret_() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('SESSION_HMAC_SECRET');
  if (!secret) {
    secret = Utilities.getUuid() + '-' + Utilities.getUuid();
    props.setProperty('SESSION_HMAC_SECRET', secret);
  }
  return secret;
}

function createSessionToken_(email, isAdminConfirmed) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const payloadObj = {
    email: normalizedEmail,
    adm: Boolean(isAdminConfirmed && isAdminEmail_(normalizedEmail)),
    exp: Date.now() + CONFIG.SESSION_TTL_MS
  };
  const payloadB64 = Utilities.base64EncodeWebSafe(JSON.stringify(payloadObj));
  const sigBytes = Utilities.computeHmacSha256Signature(payloadB64, getHmacSecret_());
  const sigB64 = Utilities.base64EncodeWebSafe(sigBytes);
  return payloadB64 + '.' + sigB64;
}

function verifySessionToken_(token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') === -1) {
    throw new Error('เซสชันหมดอายุหรือไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่อีกครั้ง');
  }
  const parts = token.split('.');
  const payloadB64 = parts[0];
  const sigB64 = parts[1];
  const expectedSig = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(payloadB64, getHmacSecret_())
  );
  if (sigB64 !== expectedSig) {
    throw new Error('ลายเซ็นเซสชันไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่');
  }
  const payloadJson = Utilities.newBlob(Utilities.base64DecodeWebSafe(payloadB64)).getDataAsString();
  const payload = JSON.parse(payloadJson);
  if (!payload.email || Date.now() > Number(payload.exp)) {
    throw new Error('เซสชันหมดอายุแล้ว กรุณาเข้าสู่ระบบด้วย Gmail ใหม่อีกครั้ง');
  }
  return {
    email: String(payload.email).toLowerCase().trim(),
    isAdmin: Boolean(payload.adm && isAdminEmail_(payload.email))
  };
}

function requireAdmin_(token) {
  const session = verifySessionToken_(token);
  if (!session.isAdmin) {
    throw new Error('บัญชีนี้ไม่มีสิทธิ์ผู้ดูแลระบบ (Admin)');
  }
  return session;
}

function ensureAdminPinInitialized_(ss) {
  const props = PropertiesService.getScriptProperties();
  let pin = props.getProperty('ADMIN_MASTER_PIN');
  if (!pin) {
    pin = String(Math.floor(100000 + Math.random() * 900000));
    props.setProperty('ADMIN_MASTER_PIN', pin);
  }
  try {
    const cfgSheet = ss.getSheetByName(CONFIG.SUBJECT_CONFIG_SHEET_NAME);
    if (cfgSheet) {
      const currentNote = cfgSheet.getRange('J1').getDisplayValue();
      if (!currentNote) {
        cfgSheet.getRange('J1:K2').setValues([
          ['🔐 รหัส PIN เข้าหน้า Admin (เฉพาะครู)', 'เปลี่ยนรหัสนี้ได้ในหน้า Admin บนเว็บ'],
          [pin, 'หรือกดรับรหัส OTP ทาง Gmail ก็ได้']
        ]);
        cfgSheet.getRange('J2').setNumberFormat('@');
      }
    }
  } catch (_) {}
  return pin;
}

function handleAuthGoogle_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);

  let email = '';
  let googleGivenName = '';
  let googleFamilyName = '';
  let picture = '';
  let verifiedByGoogleOAuth = false;

  const configuredClientId = getGoogleClientId_();

  if (body.idToken) {
    const resp = UrlFetchApp.fetch(
      'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(body.idToken),
      { muteHttpExceptions: true }
    );
    if (resp.getResponseCode() !== 200) {
      throw new Error('ไม่สามารถยืนยันบัญชี Google ได้ กรุณาลองเข้าสู่ระบบใหม่อีกครั้ง');
    }
    const info = JSON.parse(resp.getContentText());
    if (String(info.email_verified) !== 'true') {
      throw new Error('บัญชี Gmail นี้ยังไม่ได้ยืนยันอีเมล');
    }
    if (configuredClientId && info.aud !== configuredClientId) {
      throw new Error('Google Client ID ไม่ตรงกับระบบหลังบ้าน');
    }
    email = String(info.email || '').toLowerCase().trim();
    googleGivenName = info.given_name || '';
    googleFamilyName = info.family_name || '';
    picture = info.picture || '';
    verifiedByGoogleOAuth = true;
  } else if (CONFIG.ALLOW_EMAIL_LOGIN_WHEN_NO_CLIENT_ID && body.email) {
    email = String(body.email || '').toLowerCase().trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('รูปแบบอีเมลไม่ถูกต้อง กรุณากรอกอีเมลให้ครบถ้วน');
    }
  } else {
    throw new Error('กรุณาเข้าสู่ระบบด้วยปุ่ม Sign in with Google');
  }

  if (isAdminEmail_(email) && !verifiedByGoogleOAuth) {
    ensureAdminPinInitialized_(ss);
    return {
      ok: true,
      requireAdminVerify: true,
      email: email,
      message: 'ตรวจพบบัญชีผู้ดูแลระบบ (ครู) กรุณายืนยันรหัส PIN หรือกดรับรหัส OTP ทาง Gmail'
    };
  }

  const isAdmin = isAdminEmail_(email) && verifiedByGoogleOAuth;
  const sessionToken = createSessionToken_(email, isAdmin);
  const userPayload = buildUserPayload_(ss, email, isAdmin);

  return {
    ok: true,
    sessionToken: sessionToken,
    email: email,
    isAdmin: isAdmin,
    googleHint: {
      firstName: googleGivenName,
      lastName: googleFamilyName,
      picture: picture
    },
    ...userPayload
  };
}

function handleRequestAdminOtp_(body) {
  const email = String(body.email || '').toLowerCase().trim();
  if (!isAdminEmail_(email)) {
    throw new Error('อีเมลนี้ไม่ใช่บัญชีผู้ดูแลระบบ');
  }
  const otp = String(Math.floor(100000 + Math.random() * 900000));
  CacheService.getScriptCache().put('ADMIN_OTP_' + email, otp, 600);

  MailApp.sendEmail({
    to: email,
    subject: '[รหัส OTP ' + otp + '] ยืนยันเข้าหน้าผู้ดูแลระบบสอบซ่อมฟิสิกส์',
    body:
      'รหัส OTP สำหรับเข้าสู่โหมดผู้ดูแลระบบ (Admin) ของคุณคือ: ' + otp + '\n\n' +
      'รหัสนี้มีอายุใช้งาน 10 นาที\n' +
      '(สามารถดูหรือเปลี่ยนรหัส PIN ถาวรได้ในหน้า Admin หรือที่ชีต _ตั้งค่าวิชา เซลล์ J2)'
  });

  return {
    ok: true,
    message: 'ส่งรหัส OTP 6 หลักไปยัง ' + email + ' เรียบร้อยแล้วครับ (เช็กในกล่องจดหมายได้เลย)'
  };
}

function handleVerifyAdminAuth_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);

  const email = String(body.email || '').toLowerCase().trim();
  const code = String(body.code || '').trim();
  if (!isAdminEmail_(email)) {
    throw new Error('อีเมลนี้ไม่ใช่บัญชีผู้ดูแลระบบ');
  }
  if (!code) {
    throw new Error('กรุณากรอกรหัส PIN หรือรหัส OTP 6 หลัก');
  }

  const masterPin = ensureAdminPinInitialized_(ss);
  const cachedOtp = CacheService.getScriptCache().get('ADMIN_OTP_' + email);

  const matchedPin = (code === String(masterPin).trim());
  const matchedOtp = (cachedOtp && code === String(cachedOtp).trim());

  if (!matchedPin && !matchedOtp) {
    throw new Error('รหัส PIN หรือ OTP ไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง');
  }

  if (matchedOtp) {
    CacheService.getScriptCache().remove('ADMIN_OTP_' + email);
  }

  const sessionToken = createSessionToken_(email, true);
  const userPayload = buildUserPayload_(ss, email, true);

  return {
    ok: true,
    sessionToken: sessionToken,
    email: email,
    isAdmin: true,
    ...userPayload
  };
}

/* ============================================================================
   2. System Sheets & Dynamic Multi-Subject Discovery
   ============================================================================ */

function ensureSystemSheets_(ss) {
  let scoreSheet = ss.getSheetByName(CONFIG.SCORE_SHEET_NAME);
  if (!scoreSheet) {
    scoreSheet = ss.insertSheet(CONFIG.SCORE_SHEET_NAME);
  }
  if (scoreSheet.getLastRow() === 0) {
    scoreSheet.appendRow([
      'ประทับเวลา',
      'วิชา',
      'ห้อง',
      'ชื่อ',
      'นามสกุล',
      'เลขที่',
      'ตอน',
      'รหัสนักเรียน',
      'คะแนนที่ได้',
      'คะแนนเต็ม',
      'ผลการสอบ',
      'อีเมล (กรณี Login)'
    ]);
  }

  let cfgSheet = ss.getSheetByName(CONFIG.SUBJECT_CONFIG_SHEET_NAME);
  if (!cfgSheet) {
    cfgSheet = ss.insertSheet(CONFIG.SUBJECT_CONFIG_SHEET_NAME);
  }
  if (cfgSheet.getLastRow() === 0) {
    cfgSheet.appendRow([
      'ชื่อชีตวิชา',
      'ชื่อที่แสดงบนเว็บ',
      'เปิดให้นักเรียนเห็น',
      'วันเวลาปิดระบบ (Deadline)',
      'จำนวนข้อที่สุ่ม',
      'เกณฑ์คะแนนผ่าน',
      'คำชี้แจงรายวิชา',
      'อัปเดตล่าสุด'
    ]);
  }

  let userSheet = ss.getSheetByName(CONFIG.USER_PROFILE_SHEET_NAME);
  if (!userSheet) {
    userSheet = ss.insertSheet(CONFIG.USER_PROFILE_SHEET_NAME);
  }
  if (userSheet.getLastRow() === 0) {
    userSheet.appendRow([
      'อีเมล',
      'รหัสนักเรียน',
      'ชื่อ',
      'นามสกุล',
      'ห้อง',
      'เลขที่',
      'ตอน',
      'อัปเดตล่าสุด'
    ]);
  }
}

function normalizeImageUrl_(val) {
  if (!val) return '';
  const raw = val.toString().trim();
  if (!raw.startsWith('http://') && !raw.startsWith('https://')) {
    return '';
  }

  const fileMatch = raw.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (fileMatch && fileMatch[1]) {
    return 'https://lh3.googleusercontent.com/d/' + fileMatch[1];
  }

  const idParamMatch = raw.match(/drive\.google\.com\/(?:open|uc|thumbnail)\?[^#]*?(?:id=)([a-zA-Z0-9_-]+)/);
  if (idParamMatch && idParamMatch[1]) {
    return 'https://lh3.googleusercontent.com/d/' + idParamMatch[1];
  }

  return raw;
}

function countValidQuestionsInSheet_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const maxCols = Math.min(2, Math.max(1, sheet.getLastColumn()));
  const values = sheet.getRange(2, 1, lastRow - 1, maxCols).getDisplayValues();
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const qText = values[i][0] ? values[i][0].toString().trim() : '';
    const qImg = (maxCols > 1 && values[i][1]) ? values[i][1].toString().trim() : '';
    if (qText !== '' || qImg !== '') {
      count++;
    }
  }
  return count;
}

function parseDeadlineValue_(rawVal, displayVal) {
  if (rawVal instanceof Date && !isNaN(rawVal.getTime())) {
    return {
      deadlineIso: Utilities.formatDate(rawVal, 'Asia/Bangkok', "yyyy-MM-dd'T'HH:mm:ss'+07:00'"),
      deadlineMs: rawVal.getTime()
    };
  }
  const str = String(displayVal || rawVal || '').trim();
  if (!str) {
    return { deadlineIso: '', deadlineMs: null };
  }
  let normalized = str;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)) {
    normalized += ':00+07:00';
  } else if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(:\d{2})?$/.test(normalized)) {
    normalized = normalized.replace(/\s+/, 'T');
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)) {
      normalized += ':00';
    }
    normalized += '+07:00';
  }
  const parsed = new Date(normalized);
  if (!isNaN(parsed.getTime())) {
    return {
      deadlineIso: Utilities.formatDate(parsed, 'Asia/Bangkok', "yyyy-MM-dd'T'HH:mm:ss'+07:00'"),
      deadlineMs: parsed.getTime()
    };
  }
  return { deadlineIso: '', deadlineMs: null };
}

function getSubjectsWithConfig_(ss, includeHidden) {
  const cfgSheet = ss.getSheetByName(CONFIG.SUBJECT_CONFIG_SHEET_NAME);
  const cfgMap = {};
  const lastCfgRow = cfgSheet.getLastRow();

  if (lastCfgRow >= 2) {
    const rawVals = cfgSheet.getRange(2, 1, lastCfgRow - 1, 8).getValues();
    const dispVals = cfgSheet.getRange(2, 1, lastCfgRow - 1, 8).getDisplayValues();
    for (let i = 0; i < dispVals.length; i++) {
      const sheetName = String(dispVals[i][0] || '').trim();
      if (!sheetName) continue;

      const visRaw = String(dispVals[i][2] || '').trim().toUpperCase();
      const visible = !(visRaw === 'FALSE' || visRaw === '0' || visRaw === 'ซ่อน' || visRaw === 'NO');
      const dl = parseDeadlineValue_(rawVals[i][3], dispVals[i][3]);
      const qCount = Math.max(1, parseInt(dispVals[i][4], 10) || CONFIG.DEFAULT_QUESTION_COUNT);
      const passScore = Math.max(1, parseFloat(dispVals[i][5]) || CONFIG.DEFAULT_PASSING_SCORE);
      const displayTitle = String(dispVals[i][1] || '').trim() || ('งานสอบซ่อมเก็บคะแนน ' + sheetName);
      const description = String(dispVals[i][6] || '').trim() ||
        ('ให้นักเรียนทำโจทย์ชุดนี้ ให้ได้คะแนนมากกว่าหรือเท่ากับ ' + passScore + ' คะแนนขึ้นไป');

      cfgMap[sheetName] = {
        rowIndexInCfg: i + 2,
        sheetName: sheetName,
        displayTitle: displayTitle,
        visible: visible,
        deadlineIso: dl.deadlineIso,
        deadlineMs: dl.deadlineMs,
        questionCount: qCount,
        passingScore: passScore,
        description: description,
        updatedInfo: String(dispVals[i][7] || '').trim()
      };
    }
  }

  const allSheets = ss.getSheets();
  const subjects = [];
  const newConfigRows = [];

  for (let s = 0; s < allSheets.length; s++) {
    const sh = allSheets[s];
    const name = sh.getName();
    if (isSystemSheetName_(name)) continue;

    const totalInBank = countValidQuestionsInSheet_(sh);
    let item = cfgMap[name];

    if (!item) {
      const defaultTitle = 'งานสอบซ่อมเก็บคะแนน ' + name;
      const defaultPass = CONFIG.DEFAULT_PASSING_SCORE;
      const defaultQCount = CONFIG.DEFAULT_QUESTION_COUNT;
      const defaultDesc = 'ให้นักเรียนทำโจทย์ชุดนี้ ให้ได้คะแนนมากกว่าหรือเท่ากับ ' + defaultPass + ' คะแนนขึ้นไป';

      item = {
        sheetName: name,
        displayTitle: defaultTitle,
        visible: true,
        deadlineIso: '',
        deadlineMs: null,
        questionCount: defaultQCount,
        passingScore: defaultPass,
        description: defaultDesc,
        updatedInfo: 'ซิงก์อัตโนมัติ'
      };

      newConfigRows.push([
        name,
        defaultTitle,
        'TRUE',
        '',
        defaultQCount,
        defaultPass,
        defaultDesc,
        'ซิงก์ชีตใหม่อัตโนมัติ'
      ]);
    }

    const effectiveSampleCount = totalInBank > 0 ? Math.min(item.questionCount, totalInBank) : item.questionCount;
    const isExpired = Boolean(item.deadlineMs && Date.now() > item.deadlineMs);

    if (includeHidden || item.visible) {
      subjects.push({
        sheetName: item.sheetName,
        displayTitle: item.displayTitle,
        visible: item.visible,
        deadlineIso: item.deadlineIso,
        deadlineMs: item.deadlineMs,
        isExpired: isExpired,
        questionCount: item.questionCount,
        effectiveQuestionCount: effectiveSampleCount,
        passingScore: item.passingScore,
        description: item.description,
        totalQuestionsInBank: totalInBank,
        isReady: totalInBank > 0,
        updatedInfo: item.updatedInfo
      });
    }
  }

  if (newConfigRows.length > 0) {
    try {
      const startRow = cfgSheet.getLastRow() + 1;
      cfgSheet.getRange(startRow, 1, newConfigRows.length, 8).setValues(newConfigRows);
    } catch (_) {}
  }

  return subjects;
}

function handlePublicInit_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  const subjects = getSubjectsWithConfig_(ss, false);

  let sessionResult = null;
  if (body && body.sessionToken) {
    try {
      const sess = verifySessionToken_(body.sessionToken);
      sessionResult = {
        email: sess.email,
        isAdmin: sess.isAdmin,
        ...buildUserPayload_(ss, sess.email, sess.isAdmin)
      };
    } catch (_) {
      sessionResult = null;
    }
  }

  return {
    ok: true,
    subjects: subjects,
    requireGoogleClientId: Boolean(getGoogleClientId_()),
    googleClientId: getGoogleClientId_(),
    serverTime: new Date().toISOString(),
    serverTimestamp: Date.now(),
    session: sessionResult
  };
}

/* ============================================================================
   3. User Profile & Personal History (Gmail Login)
   ============================================================================ */

function findUserProfile_(ss, email) {
  const target = String(email || '').trim().toLowerCase();
  if (!target) return null;

  const sheet = ss.getSheetByName(CONFIG.USER_PROFILE_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return null;

  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 8).getDisplayValues();
  for (let i = data.length - 1; i >= 0; i--) {
    const rowEmail = String(data[i][0] || '').trim().toLowerCase();
    if (rowEmail === target) {
      return {
        rowIndex: i + 2,
        email: target,
        studentId: String(data[i][1] || '').trim(),
        firstName: String(data[i][2] || '').trim(),
        lastName: String(data[i][3] || '').trim(),
        room: String(data[i][4] || '').trim(),
        no: String(data[i][5] || '').trim(),
        section: String(data[i][6] || '').trim() || '-'
      };
    }
  }
  return null;
}

function upsertUserProfile_(ss, email, profile) {
  const target = String(email || '').trim().toLowerCase();
  if (!target) return null;

  const sheet = ss.getSheetByName(CONFIG.USER_PROFILE_SHEET_NAME);
  const existing = findUserProfile_(ss, target);

  const cleanStudentId = String(profile.studentId || '').trim();
  const cleanFirstName = String(profile.firstName || '').trim();
  const cleanLastName = String(profile.lastName || '').trim();
  const cleanRoom = String(profile.room || '').trim();
  const cleanNo = String(profile.no || '').trim();
  const cleanSection = String(profile.section || '').trim() || '-';
  const nowStr = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'dd/MM/yyyy HH:mm:ss');

  const rowValues = [
    target,
    cleanStudentId,
    cleanFirstName,
    cleanLastName,
    cleanRoom,
    cleanNo,
    cleanSection,
    nowStr
  ];

  const targetRow = (existing && existing.rowIndex) ? existing.rowIndex : (sheet.getLastRow() + 1);

  sheet.getRange(targetRow, 2).setNumberFormat('@');
  sheet.getRange(targetRow, 5).setNumberFormat('@');
  sheet.getRange(targetRow, 7).setNumberFormat('@');
  sheet.getRange(targetRow, 1, 1, 8).setValues([rowValues]);

  return {
    email: target,
    studentId: cleanStudentId,
    firstName: cleanFirstName,
    lastName: cleanLastName,
    room: cleanRoom,
    no: cleanNo,
    section: cleanSection
  };
}

function buildUserPayload_(ss, email, isAdmin) {
  const profile = findUserProfile_(ss, email);
  const subjects = getSubjectsWithConfig_(ss, Boolean(isAdmin));
  let myScores = null;

  if (profile && profile.studentId) {
    myScores = queryStudentScoreSummary_(ss, profile.studentId, email);
  } else {
    myScores = queryStudentScoreSummary_(ss, '', email);
  }

  return {
    profile: profile,
    subjects: subjects,
    myScores: myScores
  };
}

function handleGetSessionData_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  const sess = verifySessionToken_(body.sessionToken);
  return {
    ok: true,
    email: sess.email,
    isAdmin: sess.isAdmin,
    ...buildUserPayload_(ss, sess.email, sess.isAdmin)
  };
}

function handleSaveProfile_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  const sess = verifySessionToken_(body.sessionToken);

  const p = body.profile || {};
  if (!String(p.room || '').trim() ||
      !String(p.studentId || '').trim() ||
      !String(p.firstName || '').trim() ||
      !String(p.lastName || '').trim() ||
      !String(p.no || '').trim()) {
    throw new Error('กรุณากรอกข้อมูลส่วนตัวให้ครบทุกช่องก่อนบันทึกครับ');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const saved = upsertUserProfile_(ss, sess.email, p);
    const myScores = queryStudentScoreSummary_(ss, saved.studentId, sess.email);
    return {
      ok: true,
      profile: saved,
      myScores: myScores
    };
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
   4. Random Exam Fetching & Server-Side Grading (Zero Answer Leakage)
   ============================================================================ */

function getSubjectConfigByName_(ss, subjectName, allowHidden) {
  const target = String(subjectName || '').trim();
  if (!target || isSystemSheetName_(target)) {
    throw new Error('ไม่พบรายวิชาที่เลือก กรุณารีเฟรชหน้าเว็บแล้วลองใหม่ครับ');
  }
  const allSubjects = getSubjectsWithConfig_(ss, true);
  for (let i = 0; i < allSubjects.length; i++) {
    if (allSubjects[i].sheetName === target) {
      if (!allowHidden && !allSubjects[i].visible) {
        throw new Error('รายวิชานี้ถูกปิดซ่อนชั่วคราวโดยอาจารย์ผู้สอนครับ');
      }
      return allSubjects[i];
    }
  }
  throw new Error('ไม่พบชีตข้อสอบของวิชา "' + target + '" ในระบบ');
}

function handleGetQuestions_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);

  let isAdmin = false;
  if (body.sessionToken) {
    try {
      const sess = verifySessionToken_(body.sessionToken);
      isAdmin = sess.isAdmin;
    } catch (_) {}
  }

  const subjectName = String(body.subject || '').trim();
  const subCfg = getSubjectConfigByName_(ss, subjectName, isAdmin);

  if (subCfg.deadlineMs && Date.now() > subCfg.deadlineMs) {
    throw new Error('หมดเวลาทำแล้วครับเพ่!!!!');
  }

  const sheet = ss.getSheetByName(subjectName);
  if (!sheet) {
    throw new Error('ไม่พบชีตวิชา "' + subjectName + '"');
  }

  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    throw new Error('วิชานี้ยังไม่มีข้อสอบในคลังครับ กรุณารออาจารย์เพิ่มโจทย์ก่อนนะ');
  }

  // อ่านเฉพาะ 10 คอลัมน์แรก (A–J) ห้ามส่งคอลัมน์ K (เฉลย) ไปฝั่ง Client เด็ดขาด
  const data = sheet.getRange(2, 1, lastRow - 1, 10).getDisplayValues();
  const cleanedData = [];

  for (let i = 0; i < data.length; i++) {
    const qText = data[i][0] ? data[i][0].toString().trim() : '';
    const qImg = normalizeImageUrl_(data[i][1]);
    if (!qText && !qImg) continue;

    cleanedData.push({
      id: i,
      question: qText,
      qImg: qImg,
      c1: data[i][2] ? data[i][2].toString().trim() : '',
      c1Img: normalizeImageUrl_(data[i][3]),
      c2: data[i][4] ? data[i][4].toString().trim() : '',
      c2Img: normalizeImageUrl_(data[i][5]),
      c3: data[i][6] ? data[i][6].toString().trim() : '',
      c3Img: normalizeImageUrl_(data[i][7]),
      c4: data[i][8] ? data[i][8].toString().trim() : '',
      c4Img: normalizeImageUrl_(data[i][9])
    });
  }

  if (cleanedData.length === 0) {
    throw new Error('วิชานี้ยังไม่มีข้อสอบในคลังครับ กรุณารออาจารย์เพิ่มโจทย์ก่อนนะ');
  }

  for (let i = cleanedData.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = cleanedData[i];
    cleanedData[i] = cleanedData[j];
    cleanedData[j] = temp;
  }

  const sampleSize = Math.min(subCfg.questionCount, cleanedData.length);
  return {
    ok: true,
    subject: subCfg.sheetName,
    displayTitle: subCfg.displayTitle,
    passingScore: subCfg.passingScore,
    deadlineMs: subCfg.deadlineMs,
    deadlineIso: subCfg.deadlineIso,
    totalSampled: sampleSize,
    questions: cleanedData.slice(0, sampleSize)
  };
}

/**
 * หาเลขข้อเฉลย (1..4) จากแถวข้อมูล A–K สำหรับทั้งการตรวจคำตอบและการแสดงผลในหน้าแก้ไขโจทย์ของครู
 */
function detectCorrectChoiceIndex_(row) {
  const rawKey = row[10] !== undefined && row[10] !== null
    ? row[10].toString().trim().toLowerCase()
    : '';
  if (!rawKey) return 0;

  const choiceTexts = [
    row[2] ? row[2].toString().trim().toLowerCase() : '',
    row[4] ? row[4].toString().trim().toLowerCase() : '',
    row[6] ? row[6].toString().trim().toLowerCase() : '',
    row[8] ? row[8].toString().trim().toLowerCase() : ''
  ];

  // 1) ถ้าระบุเป็น "ตัวเลือก 1..4" หรือ "ตัวเลือกที่ 1..4" โดยที่ไม่มีตัวเลือกใดมีข้อความนั้นจริงๆ
  const explicitChoiceMap = {
    'ตัวเลือก 1': 1, 'ตัวเลือกที่ 1': 1,
    'ตัวเลือก 2': 2, 'ตัวเลือกที่ 2': 2,
    'ตัวเลือก 3': 3, 'ตัวเลือกที่ 3': 3,
    'ตัวเลือก 4': 4, 'ตัวเลือกที่ 4': 4
  };
  if (explicitChoiceMap[rawKey] && choiceTexts.indexOf(rawKey) === -1) {
    return explicitChoiceMap[rawKey];
  }

  // 2) ตรวจข้อความตรงกับตัวเลือก (มาตรฐานเดิม)
  const matchedIndices = [];
  for (let i = 0; i < 4; i++) {
    if (choiceTexts[i] !== '' && choiceTexts[i] === rawKey) {
      matchedIndices.push(i + 1);
    }
  }
  if (matchedIndices.length === 1) {
    return matchedIndices[0];
  }

  // 3) ตรวจจาก URL รูปภาพของตัวเลือก
  const normalizedKeyImg = normalizeImageUrl_(row[10]).toLowerCase();
  if (normalizedKeyImg) {
    const choiceImgs = [
      normalizeImageUrl_(row[3]).toLowerCase(),
      normalizeImageUrl_(row[5]).toLowerCase(),
      normalizeImageUrl_(row[7]).toLowerCase(),
      normalizeImageUrl_(row[9]).toLowerCase()
    ];
    for (let i = 0; i < 4; i++) {
      if (choiceImgs[i] && choiceImgs[i] === normalizedKeyImg) {
        return i + 1;
      }
    }
  }

  // 4) ตรวจรหัสย่อ 1-4 หรือ ก-ง (กรณีตัวเลือกเป็นรูปภาพล้วน)
  const shortAliasMap = {
    '1': 1, 'ก': 1, 'ก.': 1,
    '2': 2, 'ข': 2, 'ข.': 2,
    '3': 3, 'ค': 3, 'ค.': 3,
    '4': 4, 'ง': 4, 'ง.': 4
  };
  if (shortAliasMap[rawKey] && matchedIndices.length === 0) {
    return shortAliasMap[rawKey];
  }

  return matchedIndices.length > 0 ? matchedIndices[0] : 0;
}

function isStudentAnswerCorrect_(row, choiceIndex, fallbackAnswerText) {
  const rawKey = row[10] !== undefined && row[10] !== null
    ? row[10].toString().trim().toLowerCase()
    : '';
  if (!rawKey) return false;

  const idx = parseInt(choiceIndex, 10);
  const detectedIdx = detectCorrectChoiceIndex_(row);
  if (detectedIdx >= 1 && detectedIdx <= 4 && idx >= 1 && idx <= 4) {
    return idx === detectedIdx;
  }

  const choiceTexts = [
    row[2] ? row[2].toString().trim().toLowerCase() : '',
    row[4] ? row[4].toString().trim().toLowerCase() : '',
    row[6] ? row[6].toString().trim().toLowerCase() : '',
    row[8] ? row[8].toString().trim().toLowerCase() : ''
  ];
  const selectedText = (idx >= 1 && idx <= 4)
    ? choiceTexts[idx - 1]
    : String(fallbackAnswerText || '').trim().toLowerCase();

  return selectedText !== '' && selectedText === rawKey;
}

function handleSubmitQuiz_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);

  let loggedInEmail = '';
  let isAdmin = false;
  if (body.sessionToken) {
    try {
      const sess = verifySessionToken_(body.sessionToken);
      loggedInEmail = sess.email;
      isAdmin = sess.isAdmin;
    } catch (_) {}
  }

  const subjectName = String(body.subject || '').trim();
  const subCfg = getSubjectConfigByName_(ss, subjectName, isAdmin);

  if (subCfg.deadlineMs && Date.now() > subCfg.deadlineMs) {
    return {
      ok: true,
      status: 'TIMEOUT',
      message: 'หมดเวลาทำแล้วครับเพ่!!!!'
    };
  }

  const info = body.studentInfo || {};
  const room = String(info.room || '').trim();
  const firstName = String(info.firstName || '').trim();
  const lastName = String(info.lastName || '').trim();
  const no = String(info.no || '').trim();
  const section = String(info.section || '').trim() || '-';
  const studentId = String(info.studentId || '').trim();

  if (!room || !firstName || !lastName || !no || !studentId) {
    throw new Error('ข้อมูลนักเรียนไม่ครบถ้วน กรุณาตรวจสอบอีกครั้ง');
  }

  const studentAnswers = Array.isArray(body.answers) ? body.answers : [];
  if (studentAnswers.length === 0) {
    throw new Error('ไม่พบข้อมูลคำตอบที่ส่งมา');
  }

  const sheet = ss.getSheetByName(subjectName);
  if (!sheet || sheet.getLastRow() < 2) {
    throw new Error('ไม่พบคลังข้อสอบของวิชา "' + subjectName + '"');
  }

  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 11).getDisplayValues();
  let score = 0;
  const seenRowIds = {};

  for (let i = 0; i < studentAnswers.length; i++) {
    const ans = studentAnswers[i];
    const rowIdx = parseInt(ans.id, 10);
    if (isNaN(rowIdx) || rowIdx < 0 || rowIdx >= data.length) continue;
    if (seenRowIds[rowIdx]) continue;
    seenRowIds[rowIdx] = true;

    if (isStudentAnswerCorrect_(data[rowIdx], ans.choiceIndex, ans.answer)) {
      score++;
    }
  }

  const totalQuestions = studentAnswers.length;
  const effectivePassScore = Math.min(subCfg.passingScore, totalQuestions);
  const passed = score >= effectivePassScore;
  const resultLabel = passed ? 'ผ่าน' : 'ไม่ผ่าน';

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const scoreSheet = ss.getSheetByName(CONFIG.SCORE_SHEET_NAME);
    const nextRow = scoreSheet.getLastRow() + 1;

    scoreSheet.getRange(nextRow, 3).setNumberFormat('@');
    scoreSheet.getRange(nextRow, 7).setNumberFormat('@');
    scoreSheet.getRange(nextRow, 8).setNumberFormat('@');

    scoreSheet.getRange(nextRow, 1, 1, 12).setValues([[
      new Date(),
      subjectName,
      room,
      firstName,
      lastName,
      no,
      section,
      studentId,
      score,
      totalQuestions,
      resultLabel,
      loggedInEmail || '-'
    ]]);

    let updatedProfile = null;
    if (loggedInEmail) {
      updatedProfile = upsertUserProfile_(ss, loggedInEmail, {
        studentId: studentId,
        firstName: firstName,
        lastName: lastName,
        room: room,
        no: no,
        section: section
      });
    }

    return {
      ok: true,
      status: 'GRADED',
      subject: subjectName,
      displayTitle: subCfg.displayTitle,
      score: score,
      totalQuestions: totalQuestions,
      passingScore: effectivePassScore,
      passed: passed,
      profile: updatedProfile
    };
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
   5. Score Lookup (ใช้ .getDisplayValues() 100% ป้องกันบั๊กห้องกลายเป็นวันที่)
   ============================================================================ */

function readAllScoreRecords_(ss) {
  const scoreSheet = ss.getSheetByName(CONFIG.SCORE_SHEET_NAME);
  if (!scoreSheet) return [];
  const lastRow = scoreSheet.getLastRow();
  if (lastRow < 2) return [];

  const lastCol = Math.max(8, Math.min(12, scoreSheet.getLastColumn()));
  const header = scoreSheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const isLegacy8Col = (String(header[1] || '').trim() === 'ห้อง');

  const data = scoreSheet.getRange(2, 1, lastRow - 1, lastCol).getDisplayValues();
  const records = [];

  for (let i = 0; i < data.length; i++) {
    const row = data[i];
    if (isLegacy8Col) {
      if (!row[6] && row[6] !== 0) continue;
      const sid = row[6].toString().trim();
      if (!sid) continue;
      const sc = row[7] !== '' ? parseFloat(row[7]) : 0;
      records.push({
        timestamp: String(row[0] || '').trim(),
        subject: 'SHM',
        room: String(row[1] || '-').trim() || '-',
        firstName: String(row[2] || '').trim(),
        lastName: String(row[3] || '').trim(),
        no: String(row[4] || '').trim(),
        section: String(row[5] || '-').trim() || '-',
        studentId: sid,
        score: isNaN(sc) ? 0 : sc,
        totalQuestions: 10,
        resultLabel: (!isNaN(sc) && sc >= 9) ? 'ผ่าน' : 'ไม่ผ่าน',
        email: '-'
      });
    } else {
      if (!row[7] && row[7] !== 0 && !row[11]) continue;
      const sid = row[7] !== undefined && row[7] !== null ? row[7].toString().trim() : '';
      const rowEmail = row[11] ? row[11].toString().trim().toLowerCase() : '-';
      if (!sid && (!rowEmail || rowEmail === '-')) continue;

      const sc = row[8] !== '' ? parseFloat(row[8]) : 0;
      const tot = row[9] !== '' ? parseFloat(row[9]) : 10;
      records.push({
        timestamp: String(row[0] || '').trim(),
        subject: String(row[1] || '-').trim() || '-',
        room: String(row[2] || '-').trim() || '-',
        firstName: String(row[3] || '').trim(),
        lastName: String(row[4] || '').trim(),
        no: String(row[5] || '').trim(),
        section: String(row[6] || '-').trim() || '-',
        studentId: sid,
        score: isNaN(sc) ? 0 : sc,
        totalQuestions: isNaN(tot) ? 10 : tot,
        resultLabel: String(row[10] || '').trim(),
        email: rowEmail
      });
    }
  }
  return records;
}

function queryStudentScoreSummary_(ss, studentId, emailFilter) {
  const targetId = String(studentId || '').trim().toLowerCase();
  const targetEmail = String(emailFilter || '').trim().toLowerCase();
  if (!targetId && (!targetEmail || targetEmail === '-')) {
    return { found: false, totalAttempts: 0, subjects: [] };
  }

  const allSubjectCfgs = getSubjectsWithConfig_(ss, true);
  const passMap = {};
  const titleMap = {};
  for (let i = 0; i < allSubjectCfgs.length; i++) {
    passMap[allSubjectCfgs[i].sheetName] = allSubjectCfgs[i].passingScore;
    titleMap[allSubjectCfgs[i].sheetName] = allSubjectCfgs[i].displayTitle;
  }

  const records = readAllScoreRecords_(ss);
  let studentName = '';
  let studentRoom = '';
  let resolvedStudentId = '';
  let totalAttempts = 0;
  const bySubject = {};

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const rId = r.studentId.toLowerCase();
    const rEmail = (r.email && r.email !== '-') ? r.email.toLowerCase() : '';

    const matchedById = Boolean(targetId && rId && rId === targetId);
    const matchedByEmail = Boolean(targetEmail && targetEmail !== '-' && rEmail && rEmail === targetEmail);

    if (!matchedById && !matchedByEmail) continue;

    totalAttempts++;
    if (r.firstName || r.lastName) {
      studentName = (r.firstName + ' ' + r.lastName).trim();
    }
    if (r.room && r.room !== '-') {
      studentRoom = r.room;
    }
    if (r.studentId) {
      resolvedStudentId = r.studentId;
    }

    if (!bySubject[r.subject]) {
      bySubject[r.subject] = {
        subject: r.subject,
        displayTitle: titleMap[r.subject] || ('งานสอบซ่อมเก็บคะแนน ' + r.subject),
        maxScore: -1,
        totalQuestions: r.totalQuestions || 10,
        passingScore: passMap[r.subject] || CONFIG.DEFAULT_PASSING_SCORE,
        attempts: 0,
        lastTimestamp: r.timestamp
      };
    }

    const sub = bySubject[r.subject];
    sub.attempts++;
    sub.lastTimestamp = r.timestamp;
    if (r.score > sub.maxScore) {
      sub.maxScore = r.score;
      sub.totalQuestions = r.totalQuestions || 10;
    }
  }

  if (totalAttempts === 0) {
    return {
      found: false,
      totalAttempts: 0,
      subjects: [],
      message: 'ไม่เจอรหัสนักเรียนอ่ะ ลองกรอกใหม่อีกที!!!!'
    };
  }

  const subjectList = Object.keys(bySubject).map(function(k) {
    const item = bySubject[k];
    const effectivePass = Math.min(item.passingScore, item.totalQuestions);
    item.passingScore = effectivePass;
    item.passed = item.maxScore >= effectivePass;
    return item;
  });

  return {
    found: true,
    studentId: resolvedStudentId || studentId,
    name: studentName || '-',
    room: studentRoom || '-',
    totalAttempts: totalAttempts,
    subjects: subjectList
  };
}

function handleGetHighestScore_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);

  const studentId = String(body.studentId || '').trim();
  if (!studentId) {
    return {
      ok: true,
      found: false,
      message: 'กรุณาระบุรหัสนักเรียนที่ต้องการค้นหา'
    };
  }

  const scoreSheet = ss.getSheetByName(CONFIG.SCORE_SHEET_NAME);
  if (!scoreSheet || scoreSheet.getLastRow() < 2) {
    return {
      ok: true,
      found: false,
      message: 'ยังไม่มีประวัติการทำแบบทดสอบในระบบ'
    };
  }

  const summary = queryStudentScoreSummary_(ss, studentId, '');
  if (!summary.found) {
    return {
      ok: true,
      found: false,
      message: 'ไม่เจอรหัสนักเรียนอ่ะ ลองกรอกใหม่อีกที!!!!'
    };
  }

  const subjectFilter = String(body.subject || 'ALL').trim();
  let filteredSubjects = summary.subjects;
  if (subjectFilter && subjectFilter !== 'ALL') {
    filteredSubjects = summary.subjects.filter(function(s) {
      return s.subject === subjectFilter;
    });
    if (filteredSubjects.length === 0) {
      return {
        ok: true,
        found: false,
        message: 'ไม่เจอรหัสนักเรียนอ่ะ ลองกรอกใหม่อีกที!!!!'
      };
    }
  }

  return {
    ok: true,
    found: true,
    studentId: summary.studentId,
    name: summary.name,
    room: summary.room,
    totalAttempts: summary.totalAttempts,
    subjects: filteredSubjects
  };
}

/* ============================================================================
   6. Admin Dashboard: Manage Deadlines, Subject Visibility, Scores & PIN
   ============================================================================ */

function handleAdminGetDashboard_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  const admin = requireAdmin_(body.sessionToken);

  const subjects = getSubjectsWithConfig_(ss, true);
  const records = readAllScoreRecords_(ss);

  return {
    ok: true,
    adminEmail: admin.email,
    spreadsheetUrl: ss.getUrl(),
    spreadsheetTitle: ss.getName(),
    subjects: subjects,
    records: records,
    serverTimestamp: Date.now()
  };
}

function handleAdminSaveSubjectConfig_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  const admin = requireAdmin_(body.sessionToken);

  const updates = Array.isArray(body.subjects) ? body.subjects : (body.subject ? [body.subject] : []);
  if (updates.length === 0) {
    throw new Error('ไม่มีข้อมูลการตั้งค่าที่ส่งมาบันทึก');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const cfgSheet = ss.getSheetByName(CONFIG.SUBJECT_CONFIG_SHEET_NAME);
    const lastRow = cfgSheet.getLastRow();
    const rowMap = {};

    if (lastRow >= 2) {
      const existingNames = cfgSheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
      for (let i = 0; i < existingNames.length; i++) {
        const sName = String(existingNames[i][0] || '').trim();
        if (sName) rowMap[sName] = i + 2;
      }
    }

    const nowStamp = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'dd/MM/yyyy HH:mm') + ' (' + admin.email + ')';

    for (let u = 0; u < updates.length; u++) {
      const item = updates[u];
      const sheetName = String(item.sheetName || '').trim();
      if (!sheetName || isSystemSheetName_(sheetName)) continue;

      const qCount = Math.max(1, parseInt(item.questionCount, 10) || CONFIG.DEFAULT_QUESTION_COUNT);
      const passScore = Math.max(1, parseFloat(item.passingScore) || CONFIG.DEFAULT_PASSING_SCORE);
      const displayTitle = String(item.displayTitle || '').trim() || ('งานสอบซ่อมเก็บคะแนน ' + sheetName);
      const visibleStr = item.visible === false ? 'FALSE' : 'TRUE';
      const dlParsed = parseDeadlineValue_(null, item.deadlineIso || '');
      const description = String(item.description || '').trim() ||
        ('ให้นักเรียนทำโจทย์ชุดนี้ ให้ได้คะแนนมากกว่าหรือเท่ากับ ' + passScore + ' คะแนนขึ้นไป');

      const rowData = [
        sheetName,
        displayTitle,
        visibleStr,
        dlParsed.deadlineIso,
        qCount,
        passScore,
        description,
        nowStamp
      ];

      const targetRow = rowMap[sheetName] || (cfgSheet.getLastRow() + 1);
      cfgSheet.getRange(targetRow, 4).setNumberFormat('@');
      cfgSheet.getRange(targetRow, 1, 1, 8).setValues([rowData]);
      rowMap[sheetName] = targetRow;
    }

    const refreshedSubjects = getSubjectsWithConfig_(ss, true);
    return {
      ok: true,
      message: 'บันทึกการตั้งค่ารายวิชาและ Deadline เรียบร้อยแล้วครับ',
      subjects: refreshedSubjects
    };
  } finally {
    lock.releaseLock();
  }
}

function handleAdminChangePin_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  requireAdmin_(body.sessionToken);

  const newPin = String(body.newPin || '').trim();
  if (newPin.length < 4) {
    throw new Error('กรุณาตั้งรหัส PIN อย่างน้อย 4 ตัวอักษร/ตัวเลข');
  }

  PropertiesService.getScriptProperties().setProperty('ADMIN_MASTER_PIN', newPin);
  try {
    const cfgSheet = ss.getSheetByName(CONFIG.SUBJECT_CONFIG_SHEET_NAME);
    if (cfgSheet) {
      cfgSheet.getRange('J1:K2').setValues([
        ['🔐 รหัส PIN เข้าหน้า Admin (เฉพาะครู)', 'เปลี่ยนรหัสนี้ได้ในหน้า Admin บนเว็บ'],
        [newPin, 'หรือกดรับรหัส OTP ทาง Gmail ก็ได้']
      ]);
      cfgSheet.getRange('J2').setNumberFormat('@');
    }
  } catch (_) {}

  return {
    ok: true,
    message: 'เปลี่ยนรหัส PIN สำหรับเข้าโหมดครู (Admin) เรียบร้อยแล้วครับ'
  };
}

/* ============================================================================
   7. Admin Web Question Bank & Subject Manager + Direct Drive Image Upload
   ============================================================================ */

function validateNewSubjectSheetName_(name) {
  const clean = String(name || '').trim();
  if (!clean) {
    throw new Error('กรุณาระบุชื่อรายวิชา');
  }
  if (clean.length > 80) {
    throw new Error('ชื่อรายวิชายาวเกินไป (ไม่เกิน 80 ตัวอักษร)');
  }
  if (/[\\/?*\[\]:]/.test(clean)) {
    throw new Error('ชื่อรายวิชาห้ามมีอักขระพิเศษ \\ / ? * [ ] :');
  }
  if (isSystemSheetName_(clean)) {
    throw new Error('ชื่อนี้ซ้ำกับชีตระบบและห้ามขึ้นต้นด้วยเครื่องหมายขีดล่าง (_)');
  }
  return clean;
}

function handleAdminCreateSubject_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  const admin = requireAdmin_(body.sessionToken);

  const sheetName = validateNewSubjectSheetName_(body.sheetName);
  if (ss.getSheetByName(sheetName)) {
    throw new Error('มีรายวิชาชื่อ "' + sheetName + '" อยู่ในระบบแล้วครับ');
  }

  const qCount = Math.max(1, parseInt(body.questionCount, 10) || CONFIG.DEFAULT_QUESTION_COUNT);
  const passScore = Math.max(1, parseFloat(body.passingScore) || CONFIG.DEFAULT_PASSING_SCORE);
  const displayTitle = String(body.displayTitle || '').trim() || ('งานสอบซ่อมเก็บคะแนน ' + sheetName);
  const visibleStr = body.visible === false ? 'FALSE' : 'TRUE';
  const description = 'ให้นักเรียนทำโจทย์ชุดนี้ ให้ได้คะแนนมากกว่าหรือเท่ากับ ' + passScore + ' คะแนนขึ้นไป';

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const newSheet = ss.insertSheet(sheetName);
    const headerRange = newSheet.getRange(1, 1, 1, 11);
    headerRange.setValues([QUESTION_SHEET_HEADERS]);
    headerRange
      .setFontWeight('bold')
      .setBackground('#173058')
      .setFontColor('#ffffff')
      .setHorizontalAlignment('center');
    newSheet.setFrozenRows(1);

    const cfgSheet = ss.getSheetByName(CONFIG.SUBJECT_CONFIG_SHEET_NAME);
    const nowStamp = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'dd/MM/yyyy HH:mm') + ' (' + admin.email + ')';
    cfgSheet.appendRow([
      sheetName,
      displayTitle,
      visibleStr,
      '',
      qCount,
      passScore,
      description,
      nowStamp
    ]);

    return {
      ok: true,
      message: 'สร้างรายวิชา "' + sheetName + '" เรียบร้อยแล้ว สามารถเพิ่มข้อสอบได้เลย!',
      createdSubject: sheetName,
      subjects: getSubjectsWithConfig_(ss, true)
    };
  } finally {
    lock.releaseLock();
  }
}

function handleAdminRenameSubject_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  const admin = requireAdmin_(body.sessionToken);

  const oldName = String(body.oldSheetName || '').trim();
  const newName = validateNewSubjectSheetName_(body.newSheetName);

  if (!oldName || isSystemSheetName_(oldName)) {
    throw new Error('ไม่สามารถเปลี่ยนชื่อชีตระบบได้');
  }
  if (oldName === newName) {
    return {
      ok: true,
      message: 'ชื่อรายวิชาเหมือนเดิม',
      renamedSubject: newName,
      subjects: getSubjectsWithConfig_(ss, true)
    };
  }

  const sheet = ss.getSheetByName(oldName);
  if (!sheet) {
    throw new Error('ไม่พบรายวิชา "' + oldName + '"');
  }
  if (ss.getSheetByName(newName)) {
    throw new Error('มีรายวิชาชื่อ "' + newName + '" อยู่ในระบบแล้ว');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    sheet.setName(newName);

    // อัปเดตชื่อใน _ตั้งค่าวิชา
    const cfgSheet = ss.getSheetByName(CONFIG.SUBJECT_CONFIG_SHEET_NAME);
    if (cfgSheet && cfgSheet.getLastRow() >= 2) {
      const vals = cfgSheet.getRange(2, 1, cfgSheet.getLastRow() - 1, 2).getDisplayValues();
      const nowStamp = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'dd/MM/yyyy HH:mm') + ' (' + admin.email + ')';
      for (let i = 0; i < vals.length; i++) {
        if (String(vals[i][0] || '').trim() === oldName) {
          const r = i + 2;
          cfgSheet.getRange(r, 1).setValue(newName);
          const oldDisplay = String(vals[i][1] || '').trim();
          if (!oldDisplay || oldDisplay === ('งานสอบซ่อมเก็บคะแนน ' + oldName)) {
            cfgSheet.getRange(r, 2).setValue('งานสอบซ่อมเก็บคะแนน ' + newName);
          }
          cfgSheet.getRange(r, 8).setValue(nowStamp);
        }
      }
    }

    // อัปเดตชื่อวิชาในชีต คะแนนนักเรียน เพื่อให้ประวัติคะแนนเดิมเชื่อมกับชื่อวิชาใหม่ต่อเนื่อง
    const scoreSheet = ss.getSheetByName(CONFIG.SCORE_SHEET_NAME);
    if (scoreSheet && scoreSheet.getLastRow() >= 2) {
      const subCol = scoreSheet.getRange(2, 2, scoreSheet.getLastRow() - 1, 1);
      const subVals = subCol.getDisplayValues();
      let changed = false;
      for (let i = 0; i < subVals.length; i++) {
        if (String(subVals[i][0] || '').trim() === oldName) {
          subVals[i][0] = newName;
          changed = true;
        }
      }
      if (changed) {
        subCol.setValues(subVals);
      }
    }

    return {
      ok: true,
      message: 'เปลี่ยนชื่อรายวิชาเป็น "' + newName + '" เรียบร้อยแล้วครับ',
      renamedSubject: newName,
      subjects: getSubjectsWithConfig_(ss, true)
    };
  } finally {
    lock.releaseLock();
  }
}

function handleAdminDeleteSubject_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  requireAdmin_(body.sessionToken);

  const sheetName = String(body.sheetName || '').trim();
  if (!sheetName || isSystemSheetName_(sheetName)) {
    throw new Error('ไม่สามารถลบชีตระบบได้');
  }

  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    throw new Error('ไม่พบรายวิชา "' + sheetName + '"');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    ss.deleteSheet(sheet);

    const cfgSheet = ss.getSheetByName(CONFIG.SUBJECT_CONFIG_SHEET_NAME);
    if (cfgSheet && cfgSheet.getLastRow() >= 2) {
      const names = cfgSheet.getRange(2, 1, cfgSheet.getLastRow() - 1, 1).getDisplayValues();
      for (let i = names.length - 1; i >= 0; i--) {
        if (String(names[i][0] || '').trim() === sheetName) {
          cfgSheet.deleteRow(i + 2);
        }
      }
    }

    return {
      ok: true,
      message: 'ลบรายวิชา "' + sheetName + '" เรียบร้อยแล้วครับ',
      subjects: getSubjectsWithConfig_(ss, true)
    };
  } finally {
    lock.releaseLock();
  }
}

function readQuestionsForAdmin_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const data = sheet.getRange(2, 1, lastRow - 1, 11).getDisplayValues();
  const list = [];

  for (let i = 0; i < data.length; i++) {
    const r = data[i];
    const hasAnyContent = r.some(function(cell) {
      return cell !== null && cell !== undefined && String(cell).trim() !== '';
    });
    if (!hasAnyContent) continue;

    list.push({
      seqNo: list.length + 1,
      sheetRow: i + 2, // แถวจริงใน Google Sheets (1-indexed)
      question: String(r[0] || '').trim(),
      qImg: normalizeImageUrl_(r[1]),
      c1: String(r[2] || '').trim(),
      c1Img: normalizeImageUrl_(r[3]),
      c2: String(r[4] || '').trim(),
      c2Img: normalizeImageUrl_(r[5]),
      c3: String(r[6] || '').trim(),
      c3Img: normalizeImageUrl_(r[7]),
      c4: String(r[8] || '').trim(),
      c4Img: normalizeImageUrl_(r[9]),
      answerKey: String(r[10] || '').trim(),
      correctChoiceIndex: detectCorrectChoiceIndex_(r)
    });
  }
  return list;
}

function handleAdminListQuestions_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  requireAdmin_(body.sessionToken);

  const subjectName = String(body.subject || '').trim();
  if (!subjectName || isSystemSheetName_(subjectName)) {
    throw new Error('กรุณาเลือกรายวิชาที่ต้องการจัดการข้อสอบ');
  }

  const sheet = ss.getSheetByName(subjectName);
  if (!sheet) {
    throw new Error('ไม่พบชีตวิชา "' + subjectName + '"');
  }

  return {
    ok: true,
    subject: subjectName,
    questions: readQuestionsForAdmin_(sheet)
  };
}

function handleAdminSaveQuestion_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  requireAdmin_(body.sessionToken);

  const subjectName = String(body.subject || '').trim();
  if (!subjectName || isSystemSheetName_(subjectName)) {
    throw new Error('รายวิชาไม่ถูกต้อง');
  }

  const sheet = ss.getSheetByName(subjectName);
  if (!sheet) {
    throw new Error('ไม่พบชีตวิชา "' + subjectName + '"');
  }

  const q = body.questionData || {};
  const questionText = String(q.question || '').trim();
  const qImg = normalizeImageUrl_(q.qImg);

  if (!questionText && !qImg) {
    throw new Error('กรุณาพิมพ์ข้อความโจทย์ หรือแนบรูปภาพโจทย์อย่างน้อย 1 อย่างครับ');
  }

  const c1 = String(q.c1 || '').trim();
  const c1Img = normalizeImageUrl_(q.c1Img);
  const c2 = String(q.c2 || '').trim();
  const c2Img = normalizeImageUrl_(q.c2Img);
  const c3 = String(q.c3 || '').trim();
  const c3Img = normalizeImageUrl_(q.c3Img);
  const c4 = String(q.c4 || '').trim();
  const c4Img = normalizeImageUrl_(q.c4Img);

  const choicesCheck = [
    { idx: 1, t: c1, img: c1Img },
    { idx: 2, t: c2, img: c2Img },
    { idx: 3, t: c3, img: c3Img },
    { idx: 4, t: c4, img: c4Img }
  ];
  for (let i = 0; i < 4; i++) {
    if (!choicesCheck[i].t && !choicesCheck[i].img) {
      throw new Error('ตัวเลือกที่ ' + (i + 1) + ' ยังว่างอยู่ กรุณาใส่ข้อความหรือแนบรูปภาพครับ');
    }
  }

  const correctIdx = parseInt(q.correctChoiceIndex, 10);
  if (!(correctIdx >= 1 && correctIdx <= 4)) {
    throw new Error('กรุณาคลิกเลือกข้อที่เป็น “เฉลยที่ถูกต้อง” (ตัวเลือก 1–4) ก่อนบันทึกครับ');
  }

  // สร้างค่าสำหรับบันทึกลงคอลัมน์ K (เฉลย) ให้ทั้งอ่านง่ายในชีตและตรวจแม่นยำ 100%
  const pickedText = choicesCheck[correctIdx - 1].t;
  const sameTextCount = choicesCheck.filter(function(item) {
    return item.t !== '' && item.t.toLowerCase() === pickedText.toLowerCase();
  }).length;

  let answerKeyToStore = '';
  if (pickedText !== '' && sameTextCount === 1) {
    answerKeyToStore = pickedText;
  } else {
    // กรณีตัวเลือกเป็นรูปภาพล้วน หรือมีข้อความซ้ำกันแต่คนละรูป
    answerKeyToStore = 'ตัวเลือก ' + correctIdx;
  }

  const rowValues = [
    questionText,
    qImg,
    c1,
    c1Img,
    c2,
    c2Img,
    c3,
    c3Img,
    c4,
    c4Img,
    answerKeyToStore
  ];

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(QUESTION_SHEET_HEADERS);
      sheet.setFrozenRows(1);
    }

    const editRow = parseInt(body.sheetRow, 10);
    let targetRow = 0;
    let isUpdate = false;

    if (!isNaN(editRow) && editRow >= 2 && editRow <= sheet.getLastRow()) {
      targetRow = editRow;
      isUpdate = true;
    } else {
      targetRow = Math.max(2, sheet.getLastRow() + 1);
    }

    // บังคับฟอร์แมตเป็น Plain Text (@) ทุกช่อง ป้องกันเศษส่วนเช่น 1/2 หรือ 5/7 เพี้ยนเป็นวันที่ใน Google Sheets
    const targetRange = sheet.getRange(targetRow, 1, 1, 11);
    targetRange.setNumberFormat('@');
    targetRange.setValues([rowValues]);

    return {
      ok: true,
      message: isUpdate ? 'บันทึกการแก้ไขข้อสอบเรียบร้อยแล้วครับ' : 'เพิ่มข้อสอบข้อใหม่ลงในคลังเรียบร้อยแล้วครับ',
      savedSheetRow: targetRow,
      questions: readQuestionsForAdmin_(sheet),
      subjects: getSubjectsWithConfig_(ss, true)
    };
  } finally {
    lock.releaseLock();
  }
}

function handleAdminDeleteQuestion_(body) {
  const ss = getSpreadsheet_();
  ensureSystemSheets_(ss);
  requireAdmin_(body.sessionToken);

  const subjectName = String(body.subject || '').trim();
  if (!subjectName || isSystemSheetName_(subjectName)) {
    throw new Error('รายวิชาไม่ถูกต้อง');
  }

  const sheet = ss.getSheetByName(subjectName);
  if (!sheet) {
    throw new Error('ไม่พบชีตวิชา "' + subjectName + '"');
  }

  const sheetRow = parseInt(body.sheetRow, 10);
  if (isNaN(sheetRow) || sheetRow < 2 || sheetRow > sheet.getLastRow()) {
    throw new Error('ไม่พบแถวข้อสอบที่ต้องการลบ กรุณารีเฟรชรายการข้อสอบอีกครั้ง');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    sheet.deleteRow(sheetRow);
    return {
      ok: true,
      message: 'ลบข้อสอบออกจากคลังเรียบร้อยแล้วครับ',
      questions: readQuestionsForAdmin_(sheet),
      subjects: getSubjectsWithConfig_(ss, true)
    };
  } finally {
    lock.releaseLock();
  }
}

function getOrCreateExamImagesFolder_() {
  let parentFolder = null;
  if (CONFIG.DRIVE_PROJECT_FOLDER_ID) {
    try {
      parentFolder = DriveApp.getFolderById(CONFIG.DRIVE_PROJECT_FOLDER_ID);
    } catch (_) {
      parentFolder = null;
    }
  }
  if (!parentFolder) {
    parentFolder = DriveApp.getRootFolder();
  }

  const iter = parentFolder.getFoldersByName(CONFIG.EXAM_IMAGES_FOLDER_NAME);
  if (iter.hasNext()) {
    return iter.next();
  }

  const created = parentFolder.createFolder(CONFIG.EXAM_IMAGES_FOLDER_NAME);
  try {
    created.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (_) {}
  return created;
}

function handleAdminUploadImage_(body) {
  requireAdmin_(body.sessionToken);

  let b64 = String(body.base64Data || '').trim();
  if (!b64) {
    throw new Error('ไม่พบข้อมูลไฟล์รูปภาพที่ส่งมา');
  }
  // ตัด prefix data:image/...;base64, ออกหากติดมาด้วย
  const commaIdx = b64.indexOf(',');
  if (b64.startsWith('data:') && commaIdx !== -1) {
    b64 = b64.substring(commaIdx + 1);
  }

  const allowedMimes = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif'
  };
  const rawMime = String(body.mimeType || 'image/png').toLowerCase().trim();
  const safeMime = allowedMimes[rawMime] ? (rawMime === 'image/jpg' ? 'image/jpeg' : rawMime) : 'image/png';
  const ext = allowedMimes[rawMime] || '.png';

  const subjectTag = String(body.subject || 'EXAM').replace(/[^a-zA-Z0-9ก-๙_-]/g, '_');
  const stamp = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyyMMdd_HHmmss');
  const origName = String(body.fileName || '').replace(/[^a-zA-Z0-9ก-๙._-]/g, '');
  const finalName = origName || (subjectTag + '_' + stamp + ext);

  const bytes = Utilities.base64Decode(b64);
  const blob = Utilities.newBlob(bytes, safeMime, finalName);
  const folder = getOrCreateExamImagesFolder_();
  const file = folder.createFile(blob);

  // เปิดสิทธิ์ให้ทุกคนที่มีลิงก์ดูรูปประกอบข้อสอบได้ (เพื่อให้แสดงบน Safari ของนักเรียนที่ไม่ได้ล็อกอิน Google ได้ 100%)
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  const fileId = file.getId();
  return {
    ok: true,
    fileId: fileId,
    fileName: finalName,
    imageUrl: 'https://lh3.googleusercontent.com/d/' + fileId
  };
}
