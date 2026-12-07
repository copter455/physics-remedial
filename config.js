/**
 * ============================================================================
 * ไฟล์ตั้งค่าหน้าเว็บสอบซ่อมเก็บคะแนนวิชาฟิสิกส์ (GitHub Pages Frontend)
 * หมายเหตุความปลอดภัย: ทั้ง Repository นี้ไม่มีการเก็บเฉลยข้อสอบไว้อย่างเด็ดขาด
 * ระบบสุ่มโจทย์และตรวจคะแนนทำงานที่ฝั่ง Server (Google Apps Script) 100%
 * ============================================================================
 */
window.APP_CONFIG = {
  // วางลิงก์ Web App URL (/exec) ที่ได้จากการ Deploy Google Apps Script ในไฟล์ "รวมข้อสอบซ่อม"
  GAS_WEB_APP_URL: "https://script.google.com/macros/s/AKfycbwHBgkYPunTyxDALfWVMgDZWDvZluGSIxO95B445xgsDvgYiy45OsUahel_Gbbh8fTV/exec",

  // (ทางเลือก) วาง Google OAuth 2.0 Client ID (Web application) หากต้องการแสดงปุ่ม Sign in with Google แบบ OAuth
  // หากเว้นว่างไว้ ระบบจะเปิดโหมดเข้าสู่ระบบด้วยอีเมล Gmail สำหรับนักเรียน และระบบยืนยัน PIN/OTP สำหรับครูให้อัตโนมัติ
  GOOGLE_CLIENT_ID: "",

  // อีเมลผู้ดูแลระบบหลัก (ตรวจสอบสิทธิ์จริงฝั่ง Server อีกชั้นด้วย HMAC + Google OAuth / OTP / PIN)
  ADMIN_EMAIL: "chawanon4555@gmail.com",

  // ข้อมูลวิชาจำลองสำหรับทดสอบหน้าจอบน Safari ก่อนวางลิงก์ GAS_WEB_APP_URL (ไม่มีเฉลยจริง)
  DEMO_SUBJECTS: [
    {
      sheetName: "SHM",
      displayTitle: "งานสอบซ่อมเก็บคะแนน SHM",
      visible: true,
      deadlineIso: "2027-07-09T23:59:00+07:00",
      deadlineMs: new Date("2027-07-09T23:59:00+07:00").getTime(),
      isExpired: false,
      questionCount: 10,
      effectiveQuestionCount: 2,
      passingScore: 9,
      description: "ให้นักเรียนทำโจทย์ชุดนี้ ให้ได้คะแนนมากกว่าหรือเท่ากับ 9 คะแนนขึ้นไป",
      totalQuestionsInBank: 2,
      isReady: true
    }
  ],

  DEMO_QUESTIONS: [
    {
      id: 0,
      question: "[ตัวอย่างทดสอบหน้าจอ] ลูกตุ้มนาฬิกาอย่างง่ายแกว่งแบบฮาร์มอนิกอย่างง่ายด้วยคาบ $T = 2\\pi\\sqrt{\\dfrac{L}{g}}$ หากเพิ่มความยาวเชือกเป็น $4$ เท่าของเดิม คาบการแกว่งจะเป็นกี่เท่าของเดิม?",
      qImg: "",
      c1: "เท่าเดิม",
      c1Img: "",
      c2: "เพิ่มขึ้นเป็น 2 เท่า",
      c2Img: "",
      c3: "เพิ่มขึ้นเป็น 4 เท่า",
      c3Img: "",
      c4: "ลดลงเหลือครึ่งหนึ่ง",
      c4Img: ""
    },
    {
      id: 1,
      question: "[ตัวอย่างทดสอบหน้าจอ] มวลติดปลายสปริงเคลื่อนที่แบบ SHM บนพื้นลื่น ที่ตำแหน่งสมดุล ($x = 0$) ปริมาณใดมีค่าสูงสุด?",
      qImg: "",
      c1: "ขนาดของความเร่ง",
      c1Img: "",
      c2: "ขนาดของแรงดึงกลับ",
      c2Img: "",
      c3: "อัตราเร็วของวัตถุ",
      c3Img: "",
      c4: "พลังงานศักย์ยืดหยุ่น",
      c4Img: ""
    }
  ]
};
