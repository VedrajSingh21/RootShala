import express from "express";
import { GoogleGenAI } from "@google/genai";
import { initializeApp, cert } from "firebase-admin/app";
import { getDatabase, ServerValue } from "firebase-admin/database";
import bcrypt from "bcryptjs";
import { ROLE_PERMISSIONS } from "../src/config/rbac";
import crypto from "crypto";
import 'dotenv/config';

const app = express();

// Vercel serverless functions sometimes pre-parse req.body and consume the stream.
// Calling express.json() again will cause the request to hang forever.
app.use((req, res, next) => {
  if (req.body) {
    next(); // Body is already parsed by Vercel
  } else {
    express.json({ limit: "10mb" })(req, res, next); // Parse it locally
  }
});

// Initialize Gemini Clients (primary + fallback)
const externalAIEnabled = process.env.ROOTSHALA_ENABLE_EXTERNAL_AI === "1";
const apiKey1 = externalAIEnabled ? process.env.GEMINI_API_KEY || "" : "";
const apiKey2 = externalAIEnabled ? process.env.GEMINI_API_KEY_2 || "" : "";
const apiKey = apiKey1 || apiKey2;

function getGeminiInstance(key: string): GoogleGenAI | null {
  if (!key) return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

const ai1: GoogleGenAI | null = getGeminiInstance(apiKey1);
const ai2: GoogleGenAI | null = getGeminiInstance(apiKey2);
const ai: GoogleGenAI | null = ai1 || ai2;

// Wrapper to handle automatic fallback on 429 Quota Exceeded
async function generateGeminiContent(params: any): Promise<any> {
  if (!ai1 && !ai2) throw new Error("No Gemini API keys configured");
  
  try {
    if (!ai1) throw new Error("Key 1 missing");
    return await ai1.models.generateContent(params);
  } catch (err: any) {
    if (ai2 && (err?.status === 429 || err?.message?.includes("429") || err?.message?.includes("quota") || err?.message?.includes("RESOURCE_EXHAUSTED") || !ai1)) {
      console.warn("[RootShala AI] Key 1 failed with Quota/429 error. Falling back to Key 2...");
      return await ai2.models.generateContent(params);
    }
    throw err;
  }
}

// Initialize Firebase Admin
let db: any = null;
let adminServiceAccount: { client_email?: string; private_key?: string } | null = null;
try {
  const emulator = process.env.ROOTSHALA_DEMO_EMULATOR === "1";
  if (emulator) {
    // Never allow demo credentials or fixtures to reach a hosted Firebase project.
    if (process.env.FIREBASE_DATABASE_EMULATOR_HOST !== "127.0.0.1:9000" ||
        process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099") {
      throw new Error("Demo requires loopback-only Firebase emulators");
    }
    const { privateKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" }
    });
    adminServiceAccount = { client_email: "demo@demo-rootshala.iam.gserviceaccount.com", private_key: privateKey };
    initializeApp({ projectId: "demo-rootshala", databaseURL: "http://127.0.0.1:9000?ns=demo-rootshala" });
    db = getDatabase();
  } else if (process.env.FIREBASE_DATABASE_URL &&
             (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 || process.env.FIREBASE_SERVICE_ACCOUNT_KEY)) {
    const databaseURL = process.env.FIREBASE_DATABASE_URL;
    if (!databaseURL.startsWith("https://") || process.env.FIREBASE_DATABASE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      throw new Error("Invalid cloud Firebase configuration");
    }
    const json = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64
      ? Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64, "base64").toString("utf8")
      : process.env.FIREBASE_SERVICE_ACCOUNT_KEY!;
    const serviceAccount = JSON.parse(json.replace(/^\uFEFF/, ""));
    adminServiceAccount = serviceAccount;
    initializeApp({ credential: cert(serviceAccount), databaseURL });
    db = getDatabase();
  }
} catch {
  console.error("Firebase Admin initialization failed; protected APIs will fail closed.");
}

// Helpers
function requireDb(res: express.Response) {
  if (!db) {
    res.status(503).json({ error: "Firebase database not configured." });
    return null;
  }
  return db;
}

const SESSION_MS = 60 * 60 * 1000;
const staffIdValid = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(value);
const passwordValid = (value: unknown): value is string => typeof value === "string" && value.length >= 10 && Buffer.byteLength(value) <= 72;
const knownRole = (role: unknown): role is string => typeof role === "string" && Object.hasOwn(ROLE_PERMISSIONS, role);

async function verifyPassword(plain: unknown, stored?: string): Promise<boolean> {
  return typeof plain === "string" && Buffer.byteLength(plain) <= 72 &&
    typeof stored === "string" && /^\$2[aby]\$/.test(stored) && await bcrypt.compare(plain, stored);
}

export function requireSession(roles?: readonly string[], allowReset = false): express.RequestHandler {
  return async (req, res, next) => {
    const token = req.headers.authorization?.match(/^Bearer ([0-9a-f-]{36})$/i)?.[1];
    if (!token) { res.status(401).json({ error: "Authentication required" }); return; }
    const database = requireDb(res);
    if (!database) return;
    try {
      const session = (await database.ref(`sessions/${token}`).once("value")).val();
      if (!session || !staffIdValid(session.staffId) || !Number.isFinite(session.createdAt) ||
          session.createdAt > Date.now() || session.createdAt <= Date.now() - SESSION_MS) {
        res.status(401).json({ error: "Session expired or invalid" }); return;
      }
      const user = (await database.ref(`users/${session.staffId}`).once("value")).val();
      if (!user || user.id !== session.staffId || !knownRole(user.role) || user.role !== session.role) {
        res.status(401).json({ error: "Session expired or invalid" }); return;
      }
      if ((!allowReset && user.mustResetPassword) || (roles && !roles.includes(user.role))) {
        res.status(403).json({ error: "Insufficient permissions" }); return;
      }
      res.locals.user = user; res.locals.sessionToken = token;
      res.set("Cache-Control", "no-store");
      next();
    } catch {
      res.status(503).json({ error: "Authentication unavailable" });
    }
  };
}

const staffRoles = Object.keys(ROLE_PERMISSIONS).filter(role => role !== "Student" && role !== "Parent");
const management = ["Super Admin", "Principal"];
const finance = ["Super Admin", "Accountant"];
const teaching = ["Super Admin", "Principal", "Class Teacher", "Subject Teacher"];
const classOf = (student: any) => typeof student?.grade === "string" && typeof student?.section === "string" ? student.grade + "-" + student.section : null;

function toSafeUser(userData: any, includeResetFlag = false) {
  const base: Record<string, any> = {
    id: userData.id,
    name: userData.name,
    role: userData.role,
    class_id: userData.class_id ?? null,
  };
  if (includeResetFlag) {
    base.mustResetPassword = Boolean(userData.mustResetPassword);
  }
  return base;
}

function createFirebaseCustomToken(uid: string, claims: Record<string, any> = {}): string {
  if (!adminServiceAccount?.client_email || !adminServiceAccount?.private_key) {
    throw new Error("Service account credentials unavailable for custom token signing.");
  }
  const now = Math.floor(Date.now() / 1000);
  const encode = (obj: Record<string, any>) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");

  const header = encode({ alg: "RS256", typ: "JWT" });
  const payload = encode({
    iss: adminServiceAccount.client_email,
    sub: adminServiceAccount.client_email,
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    iat: now,
    exp: now + 3600,
    uid,
    claims
  });
  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .createSign("RSA-SHA256")
    .update(signingInput)
    .sign(adminServiceAccount.private_key, "base64url");

  return `${signingInput}.${signature}`;
}

// 1. Health check
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", geminiEnabled: !!(ai1 || ai2), app: "RootShala" });
});

// Do not disclose whether a staff ID exists or its profile before login.
app.get("/api/auth/lookup/:staffId", (_req, res) => {
  res.status(404).json({ found: false });
});

// Auth: Login
app.post("/api/auth/login", async (req, res) => {
  const database = requireDb(res);
  if (!database) return;

  const { staffId, password } = req.body;
  if (!staffIdValid(staffId) || typeof password !== "string" || !password || Buffer.byteLength(password) > 72) {
    res.status(400).json({ error: "Missing staffId or password" });
    return;
  }

  try {
    const snapshot = await database.ref(`users/${staffId}`).once("value");
    if (!snapshot.exists()) {
      res.status(401).json({ error: "Invalid credentials" });
      return;
    }

    const userData = snapshot.val();
    const isMatch = await verifyPassword(password, userData.password);


    if (!isMatch || userData.id !== staffId || !knownRole(userData.role)) {
      res.status(401).json({ error: "Invalid credentials" });
      return;
    }

    const sessionToken = crypto.randomUUID();
    const firebaseToken = createFirebaseCustomToken(userData.id, { role: userData.role, sessionId: sessionToken });
    await database.ref(`sessions/${sessionToken}`).set({
      staffId: userData.id,
      role: userData.role,
      createdAt: ServerValue.TIMESTAMP
    });
    res.set("Cache-Control", "no-store");

    res.json({
      success: true,
      user: toSafeUser(userData, true),
      token: sessionToken,
      firebaseToken
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Auth: Register; only a live Super Admin session can create staff.
app.post("/api/auth/register", requireSession(["Super Admin"]), async (req, res) => {
  const { staffId, name, role, password, email, class_id } = req.body;
  if (!staffIdValid(staffId) || typeof name !== "string" || !name.trim() || name.length > 120 ||
      !knownRole(role) || !passwordValid(password) ||
      (role === "Class Teacher" && (typeof class_id !== "string" || !/^Class (?:[1-9]|1[0-2])-[A-Z]$/.test(class_id)))) {
    return res.status(400).json({ error: "Invalid staff details; passwords must be 10–72 bytes and class teachers require a homeroom." });
  }
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const result = await db.ref(`users/${staffId}`).transaction((existing: any) => existing == null ? {
      id: staffId, name: name.trim(), role, password: hashedPassword,
      mustResetPassword: true,
      email: typeof email === "string" && email.length <= 254 ? email : `${staffId.toLowerCase()}@example.invalid`,
      ...(role === "Class Teacher" ? { class_id } : {})
    } : undefined);
    if (!result.committed) return res.status(409).json({ error: "User already exists" });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: "Registration failed" });
  }
});

app.post("/api/auth/logout", requireSession(undefined, true), async (_req, res) => {
  try {
    await db.ref(`sessions/${res.locals.sessionToken}`).remove();
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: "Logout failed" });
  }
});

app.post("/api/auth/reset-password", requireSession(undefined, true), async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const user = res.locals.user;
  if (!passwordValid(newPassword) || !(await verifyPassword(currentPassword, user.password))) {
    return res.status(400).json({ error: "Incorrect current password or invalid new password" });
  }
  try {
    const sessions = (await db.ref("sessions").orderByChild("staffId").equalTo(user.id).once("value")).val() || {};
    const updates: Record<string, any> = {
      [`users/${user.id}/password`]: await bcrypt.hash(newPassword, 10),
      [`users/${user.id}/mustResetPassword`]: false
    };
    for (const token of Object.keys(sessions)) updates[`sessions/${token}`] = null;
    await db.ref().update(updates);
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: "Password reset failed" });
  }
});

app.post("/api/profile/name", requireSession(), async (req, res) => {
  const name = req.body?.name;
  if (typeof name !== "string" || !name.trim() || name.length > 120) return res.status(400).json({error:"Invalid name"});
  try {
    await db.ref(`users/${res.locals.user.id}/name`).set(name.trim());
    res.json({success:true});
  } catch { res.status(500).json({error:"Profile update failed"}); }
});

// Scoped read gateway: RTDB rules are not filters; never give broad collection reads
// to roles with only per-class or per-document-type permissions.
app.get("/api/scoped/:collection", requireSession(), async (req, res) => {
  const user = res.locals.user;
  const collection = req.params.collection;
  try {
    let rows: any[] = [];
    if (collection === "students" && ["Class Teacher", "Accountant", "Receptionist"].includes(user.role)) {
      const all: any[] = Object.values((await db.ref("students").once("value")).val() || {});
      if (user.role === "Class Teacher") rows = user.class_id ? all.filter(student => classOf(student) === user.class_id) : [];
      else rows = all.map(({id,name,grade,section,rollNo,feeStatus}) => ({
        id,name,grade,section,rollNo, ...(user.role === "Accountant" ? {feeStatus} : {})
      }));
    } else if (collection === "attendance" && user.role === "Class Teacher") {
      const all: any[] = Object.values((await db.ref("attendance").once("value")).val() || {});
      const students = (await db.ref("students").once("value")).val() || {};
      rows = user.class_id ? all.filter(record => record.gradeClass === user.class_id && classOf(students[record.studentId]) === user.class_id) : [];
    } else if (collection === "documents" && ["Accountant", "Receptionist"].includes(user.role)) {
      const all: any[] = Object.values((await db.ref("documents").once("value")).val() || {});
      rows = all.filter(doc => doc.type === (user.role === "Accountant" ? "FEE_RECEIPT" : "ADMISSION_FORM"));
    } else if (collection === "escalations" && user.role === "Accountant") {
      const all: any[] = Object.values((await db.ref("escalations").once("value")).val() || {});
      rows = all.filter(row => row.category === "FEE_MISMATCH");
    } else return res.status(403).json({ error: "Insufficient permissions" });
    res.json(rows);
  } catch { res.status(500).json({ error: "Scoped data unavailable" }); }
});

// 2. AI Command Center Endpoint

// Fetch all users for Super Admin
app.get("/api/users", requireSession(["Super Admin"]), async (_req, res) => {
  if (!db) {
    return res.status(500).json({ error: "Firebase DB not initialized." });
  }
  try {
    const usersSnapshot = await db.ref('users').once("value");
    const usersData = usersSnapshot.exists() ? usersSnapshot.val() : {};
    res.json(Object.values(usersData).map((user: any) => ({...toSafeUser(user), email: user.email ?? null})));
  } catch (error) {
    console.error("Error fetching users:", error);
    res.status(500).json({ error: "Failed to fetch users" });
  }
});

app.post("/api/ai/command", requireSession(staffRoles), async (req, res) => {
  const { prompt } = req.body;
  const role = res.locals.user.role;

  if (!prompt || typeof prompt !== "string") {
    res.status(400).json({ error: "Prompt is required" });
    return;
  }

  const normalizedPrompt = prompt.toLowerCase().trim();

  // Primary Gemini Execution if available
  if (ai1 || ai2) {
    try {
      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: `You are RootShala AI Command Center engine for a school operations platform.
User Role: ${role}
Query: "${prompt}"

Analyze the prompt and return JSON with the following structure:
{
  "text": "A clear concise summary response for the user",
  "summary": "Brief 1-line headline of action taken or report generated",
  "confidenceScore": number (80 to 99),
  "reason": "Clear explanation for the decision/action",
  "source": "Source database or sub-agent responsible (e.g., Finance Agent, Timetable Agent, Admission Agent, Operations Agent)",
  "actionType": "TIMETABLE_GENERATE" | "FEE_DEFAULTERS" | "OCR_PROCESS" | "ABSENT_TEACHERS" | "FEE_REMINDER" | "SUPPLY_ORDER" | "GENERAL_QUERY",
  "requiresApproval": boolean (true if confidence < 90 or high monetary/schedule risk)
}
Return STRICT valid JSON only.`,
        config: {
          responseMimeType: "application/json",
        },
      });

      const responseText = response.text;
      if (responseText) {
        try {
          const parsed = JSON.parse(responseText);
          if (parsed.actionType === "TIMETABLE_GENERATE" && role !== "Super Admin" && role !== "Principal") {
            res.json({
              text: "I cannot generate timetables for you. Only Super Admins and Principals have permission to do this.",
              summary: "Permission Denied",
              confidenceScore: 100,
              reason: "Role-based access control restriction.",
              source: "Security Module",
              actionType: "GENERAL_QUERY",
              requiresApproval: false
            });
            return;
          }
          res.json({ ...parsed, actionType: "GENERAL_QUERY", requiresApproval: true });
          return;
        } catch {
          // If JSON parse fails, fallback to structured output below
        }
      }
    } catch (err) {
      console.error("Gemini API call error in command center:", err);
      // Fallback to local intelligent rule engine
    }
  }

  // No demo action is performed just by processing text; do not invent a dispatch.
  res.json({
    text: "External AI is unavailable. Use the permitted module to review or perform an operation manually.",
    summary: "No action performed", confidenceScore: 0,
    reason: "No external model response; no database or communication action was executed.",
    source: "Offline demo", actionType: "GENERAL_QUERY", requiresApproval: true
  });
});

// 3. Document OCR Endpoint
app.post("/api/documents/extract", requireSession(["Super Admin", "Accountant", "Receptionist"]), async (req, res) => {
  const { imageBase64, mimeType, documentType, fileName } = req.body;
  if ((res.locals.user.role === "Accountant" && documentType !== "FEE_RECEIPT") || (res.locals.user.role === "Receptionist" && documentType !== "ADMISSION_FORM")) return res.status(403).json({error:"Document type not permitted"});

  if (!ai || !apiKey) {
    return res.status(500).json({ error: "Gemini API key not configured." });
  }

  const ocrSpaceKey = process.env.OCR_SPACE_API_KEY;
  if (!ocrSpaceKey && documentType === "FEE_RECEIPT") {
    return res.status(500).json({ error: "OCR_SPACE_API_KEY is missing." });
  }

  if (!imageBase64) {
    return res.status(400).json({ error: "No image provided." });
  }

  try {
    let extractedText = "";

    if (documentType === "FEE_RECEIPT") {
      const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');
      const blob = new Blob([buffer], { type: mimeType || 'image/png' });
      
      const formData = new FormData();
      formData.append('file', blob, fileName || 'receipt.png');
      formData.append('isTable', 'true');
      formData.append('OCREngine', '2');

      const ocrSpaceRes = await fetch("https://api.ocr.space/parse/image", {
        method: "POST",
        headers: {
          "apikey": ocrSpaceKey!
        },
        body: formData as any
      });

      const ocrData = await ocrSpaceRes.json();

      if (ocrData.IsErroredOnProcessing || !ocrData.ParsedResults || ocrData.ParsedResults.length === 0) {
        console.error("OCR.space extraction failed");
        return res.status(500).json({ error: "OCR.space failed to extract text from the image." });
      }

      extractedText = ocrData.ParsedResults.map((pr: any) => pr.ParsedText).join("\n");
      
      if (!extractedText.trim()) {
         return res.status(500).json({ error: "OCR returned no text. Please try a clearer image." });
      }

      // 2. Use Gemini to structure the text
      const schema = `{
        "vendor": "string",
        "receiptNumber": "string",
        "invoiceNumber": "string",
        "date": "YYYY-MM-DD",
        "time": "string",
        "customer": "string",
        "items": [
          { "description": "string", "quantity": number, "unitPrice": number, "amount": number }
        ],
        "subtotal": number,
        "discount": number,
        "cgst": number,
        "sgst": number,
        "igst": number,
        "tax": number,
        "total": number,
        "paymentMethod": "string",
        "transactionId": "string",
        "rawText": "string"
      }`;

      const prompt = `You are a receipt structuring assistant. Extract information from the following OCR text of a receipt into the specified JSON format.
      Do not hallucinate data. If a field is missing or cannot be inferred, return null or empty string.
      
      Schema:
      ${schema}
      
      OCR Text:
      ${extractedText}
      
      Return a JSON object with this exact structure:
      {
        "extractedFields": ${schema},
        "confidenceScores": { "fieldName": number (0-100) },
        "status": "APPROVED" | "NEEDS_REVIEW",
        "reason": "Explain any low confidence fields or issues"
      }
      `;

      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: prompt,
        config: {
          responseMimeType: "application/json",
        },
      });

      const responseText = response.text;
      if (responseText) {
        const parsed = JSON.parse(responseText);
        parsed.extractedFields.rawText = extractedText;
        const scores = Object.values(parsed.confidenceScores || {}) as number[];
        const avgScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + (b as number), 0) / scores.length) : 0;
        parsed.confidenceScore = avgScore;
        return res.json(parsed);
      } else {
        console.error("Gemini returned empty response Text:", response);
        return res.status(500).json({ error: "Empty response from Gemini API during structuring." });
      }
    } else {
      // Legacy handling for other document types
      let schema = "";
      if (documentType === "ADMISSION_FORM") {
        schema = `{"studentName": "string", "dateOfBirth": "YYYY-MM-DD", "parentName": "string", "parentPhone": "string", "parentEmail": "string"}`;
      } else if (documentType === "LEAVE_APPLICATION") {
        schema = `{"studentName": "string", "leaveStartDate": "YYYY-MM-DD", "leaveEndDate": "YYYY-MM-DD", "reason": "string"}`;
      } else {
        return res.status(400).json({ error: "Unsupported document type: " + documentType });
      }

      const prompt = `Analyze this ${documentType} image and extract the requested fields. 
Return a JSON object with this exact structure:
{
  "extractedFields": ${schema},
  "confidenceScores": { "fieldName": number (0-100) },
  "status": "APPROVED" | "NEEDS_REVIEW",
  "reason": "Explain any low confidence fields or issues"
}
If any field's confidence is below 90, set status to "NEEDS_REVIEW". Otherwise "APPROVED".
If a field cannot be found, return empty string or null and a confidence of 0.`;

      const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, '');

      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [
          {
            role: 'user', parts: [
              { text: prompt },
              { inlineData: { data: base64Data, mimeType: mimeType || "image/jpeg" } }
            ]
          }
        ],
        config: {
          responseMimeType: "application/json",
        },
      });

      const responseText = response.text;
      if (responseText) {
        const parsed = JSON.parse(responseText);
        const scores = Object.values(parsed.confidenceScores || {}) as number[];
        const avgScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + (b as number), 0) / scores.length) : 0;
        parsed.confidenceScore = avgScore;
        return res.json(parsed);
      } else {
        return res.status(500).json({ error: "Empty response from Gemini API" });
      }
    }
  } catch (e: any) {
    console.error("Extraction error:", e);
    res.status(500).json({ error: "Extraction failed" });
  }
});

// 4. Timetable Generation Endpoint (CSP Solver)
app.post("/api/timetable/generate", requireSession(management), (req, res) => {
  let teachers = req.body?.teachers;
  if (typeof req.body === 'string') {
    try {
      teachers = JSON.parse(req.body).teachers;
    } catch (e) {
      // Ignore
    }
  }

  if (!teachers || !Array.isArray(teachers)) {
    return res.status(400).json({ error: "Invalid teachers data" });
  }


  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  const periods = [1, 2, 3, 4, 5];
  const timeSlots = ['08:00 AM', '09:00 AM', '10:00 AM', '11:00 AM', '12:00 PM'];

  interface Lesson {
    id: string;
    teacherId: string;
    teacherName: string;
    subject: string;
    gradeClass: string;
    maxLecturesPerDay: number;
  }

  const lessons: Lesson[] = [];
  const LECTURES_PER_CLASS_PER_WEEK = 4;

  teachers.forEach(t => {
    let classes = t.teachingClasses || [];
    if (classes.length === 0) {
      // Fallback classes if none assigned, to prevent 0-lesson failure
      classes = ["Class 10-A", "Class 9-B"];
    }
    classes.forEach((c: string) => {
      for (let i = 0; i < LECTURES_PER_CLASS_PER_WEEK; i++) {
        lessons.push({
          id: `L-${t.id}-${c}-${i}`,
          teacherId: t.id,
          teacherName: t.name,
          subject: t.subject,
          gradeClass: c,
          maxLecturesPerDay: t.maxLecturesPerDay || 5
        });
      }
    });
  });

  const teacherSchedule: Record<string, Record<string, Record<number, boolean>>> = {};
  const classSchedule: Record<string, Record<string, Record<number, boolean>>> = {};
  const teacherLoad: Record<string, Record<string, number>> = {};

  const allTeacherIds = Array.from(new Set(lessons.map(l => l.teacherId)));
  const allClasses = Array.from(new Set(lessons.map(l => l.gradeClass)));

  allTeacherIds.forEach(t => {
    teacherSchedule[t] = {};
    teacherLoad[t] = {};
    days.forEach(d => {
      teacherSchedule[t][d] = {};
      teacherLoad[t][d] = 0;
    });
  });

  allClasses.forEach(c => {
    classSchedule[c] = {};
    days.forEach(d => {
      classSchedule[c][d] = {};
    });
  });

  const assignments: any[] = [];
  
  // Sort lessons to assign the most constrained teachers first
  const teacherLessonCount: Record<string, number> = {};
  lessons.forEach(l => teacherLessonCount[l.teacherId] = (teacherLessonCount[l.teacherId] || 0) + 1);
  lessons.sort((a, b) => teacherLessonCount[b.teacherId] - teacherLessonCount[a.teacherId]);

  // Greedy Assignment (more forgiving than strict backtracking)
  let unassignedCount = 0;
  
  lessons.forEach((lesson, index) => {
    let assigned = false;
    for (const day of days) {
      if (assigned) break;
      // Allow slight overload if needed to fit the schedule in MVP
      const maxLoad = lesson.maxLecturesPerDay + 1; 
      
      if (teacherLoad[lesson.teacherId][day] >= maxLoad) continue;

      for (let p = 0; p < periods.length; p++) {
        const period = periods[p];

        if (teacherSchedule[lesson.teacherId][day][period]) continue;
        if (classSchedule[lesson.gradeClass][day][period]) continue;

        // Assign
        teacherSchedule[lesson.teacherId][day][period] = true;
        classSchedule[lesson.gradeClass][day][period] = true;
        teacherLoad[lesson.teacherId][day]++;

        assignments.push({
          id: `SLOT-${Date.now()}-${index}`,
          day,
          period,
          timeSlot: timeSlots[p],
          gradeClass: lesson.gradeClass,
          subject: lesson.subject,
          teacherId: lesson.teacherId,
          teacherName: lesson.teacherName,
          room: `Room ${lesson.gradeClass.replace('Grade ', '')}`
        });
        
        assigned = true;
        break;
      }
    }
    if (!assigned) {
      unassignedCount++;
    }
  });

  if (assignments.length > 0) {
    res.json({ status: 'ok', timetable: assignments, unassigned: unassignedCount });
  } else {
    res.status(400).json({ error: "Failed to generate timetable. Check teacher capacities." });
  }
});

app.post("/api/ai/predict-risk", requireSession(management), async (req, res) => {
  try {
    if (!ai1 && !ai2) return res.status(503).json({ error: "Gemini AI not configured" });
    const { students, attendance, tasks } = req.body;
    
    const prompt = `You are EduPredict, an AI Student Success predictor. Analyze the following student data. Return a JSON object mapping each student ID to a prediction object. The object must match this schema:
    {
      "Student_ID": {
        "riskLevel": "Low" | "Medium" | "High",
        "riskScore": number (0-100, where 100 is highest risk),
        "reasoning": "1 sentence explaining why",
        "interventionPlan": "2 actionable steps for the teacher"
      }
    }
    
    Data:
    Students: ${JSON.stringify(students).slice(0, 1000)}
    Attendance: ${JSON.stringify(attendance).slice(0, 1000)}
    Tasks: ${JSON.stringify(tasks).slice(0, 1000)}
    `;

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: `System Instruction: You are an AI data analyst for schools. Always return valid JSON.\n\n${prompt}`,
      config: { responseMimeType: "application/json" }
    });

    let result = {};
    try {
      result = JSON.parse(response.text);
    } catch (e) {
      console.warn("Failed to parse Gemini response:", response.text);
    }
    res.json(result);
  } catch (e) {
    console.error("Predict Risk Error:", e);
    res.status(500).json({ error: "Failed to predict risks" });
  }
});

app.post("/api/ai/lesson-plan", requireSession(teaching), async (req, res) => {
  try {
    if (!ai1 && !ai2) return res.status(503).json({ error: "Gemini AI not configured" });
    const { topic, grade, duration } = req.body;

    const prompt = `Generate a lesson plan and quiz for ${topic} for class ${grade} lasting ${duration} minutes in an Indian CBSE/ICSE context.
    Return JSON matching this schema:
    {
      "title": "string",
      "objectives": ["string", "string"],
      "sections": [
        { "title": "string", "content": "string", "durationMins": number }
      ],
      "quiz": [
        {
          "question": "string",
          "options": ["A", "B", "C", "D"],
          "correctAnswerIndex": number
        }
      ]
    }`;

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: `System Instruction: You are an expert teacher and curriculum designer. Return only valid JSON.\n\n${prompt}`,
      config: { responseMimeType: "application/json" }
    });

    let result = {};
    try {
      result = JSON.parse(response.text);
    } catch (e) {
      console.warn("Failed to parse Gemini response:", response.text);
    }
    res.json(result);
  } catch (e) {
    console.error("Lesson Plan Error:", e);
    res.status(500).json({ error: "Failed to generate lesson plan" });
  }
});

app.post("/api/ai/briefing", requireSession(staffRoles), async (req, res) => {
  try {
    if (!ai1 && !ai2) return res.status(503).json({ error: "Gemini AI not configured" });
    const { stats } = req.body;
    const role = res.locals.user.role;

    const prompt = `You are the AI Operations Director for RootShala school management system.
    The current user logged in is a ${role}.
    Here are the current school stats: ${JSON.stringify(stats)}
    
    Based on their role, generate a short morning briefing (2-3 sentences) summarizing urgent tasks they should care about, and suggest 1-2 actionable 1-click resolutions they can run right now.
    
    Return JSON matching this schema:
    {
      "greeting": "Good morning [Role]!",
      "briefingText": "You have 3 absent teachers today and $4k in pending fees...",
      "suggestedActions": [
        {
          "label": "1-Click: Assign Substitutes",
          "commandToRun": "Find absent teachers and assign substitutes"
        }
      ]
    }`;

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: prompt,
      config: { responseMimeType: "application/json" }
    });

    let result = { greeting: "Hello!", briefingText: "Operations normal.", suggestedActions: [] };
    try {
      result = JSON.parse(response.text);
    } catch (e) {
      console.warn("Failed to parse Gemini response:", response.text);
    }
    res.json(result);
  } catch (e) {
    console.error("Briefing Error:", e);
    res.status(500).json({ error: "Failed to generate briefing" });
  }
});

// Text-to-Speech Endpoint
app.post("/api/tts", requireSession(staffRoles), async (req, res) => {
  const { text } = req.body;
  if (!text) {
    return res.status(400).json({ error: "Missing text" });
  }

  const ttsKey = externalAIEnabled ? process.env.TTS_API_KEY : undefined;
  if (!ttsKey) {
    return res.status(503).json({ error: "TTS API key not configured" });
  }

  try {
    const response = await fetch('https://api.elevenlabs.io/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM', {
      method: 'POST',
      headers: {
        'xi-api-key': ttsKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        text,
        model_id: "eleven_monolingual_v1",
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.5
        }
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error("[TTS Error]", response.status);
      return res.status(response.status).json({ error: "TTS provider error" });
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    
    res.set({
      'Content-Type': 'audio/mpeg',
      'Content-Length': buffer.length
    });
    res.send(buffer);
  } catch (error) {
    console.error("[TTS API Exception]", error);
    res.status(500).json({ error: "Internal server error during TTS" });
  }
});

export default app;
