const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { MongoClient } = require("mongodb");

loadEnvFile();

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const MONGODB_URI = process.env.MONGODB_URI || "";
const DB_NAME = process.env.MONGODB_DB || "ec_inquiry_board";

const clients = new Map();
const sessions = new Map();

let db;
let usersCollection;
let inquiriesCollection;

const CATEGORIES = {
  "상품": ["상품등록", "전체품절", "단품수정", "가격수정", "상품명수정", "이미지수정", "상세설명수정", "상품고시정보수정", "기타수정", "QnA"],
  "주문": ["신규주문", "교환요청", "취소요청 다운로드", "배송처리", "회수처리", "CS"],
  "EC모니터 사용법": ["사용문의"],
  "EC모니터 시스템오류": ["오류신고"],
  "기타": ["기타"]
};
const STATUSES = ["접수", "처리중", "완료", "보류"];

start().catch((error) => {
  console.error(error);
  process.exit(1);
});

async function start() {
  if (!MONGODB_URI) {
    throw new Error("MONGODB_URI 환경변수가 필요합니다. MongoDB Atlas 접속 문자열을 설정해주세요.");
  }

  const mongo = new MongoClient(MONGODB_URI);
  await mongo.connect();

  db = mongo.db(DB_NAME);
  usersCollection = db.collection("users");
  inquiriesCollection = db.collection("inquiries");

  await usersCollection.createIndex({ usernameLower: 1 }, { unique: true });
  await inquiriesCollection.createIndex({ createdAt: -1 });
  await inquiriesCollection.createIndex({ submittedAt: -1 });
  await inquiriesCollection.createIndex({ category: 1, status: 1 });

  const server = http.createServer(handleRequest);
  server.listen(PORT, () => {
    console.log(`EC 문의 게시판 실행 중: http://localhost:${PORT}`);
    console.log(`MongoDB database: ${DB_NAME}`);
  });

  process.on("SIGINT", async () => {
    await mongo.close();
    process.exit(0);
  });
}

async function handleRequest(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && url.pathname === "/") {
      return serveFile(res, path.join(PUBLIC_DIR, "index.html"), "text/html; charset=utf-8");
    }

    if (req.method === "GET" && url.pathname.startsWith("/assets/")) {
      return serveFile(res, path.join(PUBLIC_DIR, url.pathname.replace(/^\/+/, "")), contentType(url.pathname));
    }

    if (req.method === "GET" && url.pathname === "/api/session") {
      return sendJson(res, 200, { user: getSessionUser(req) });
    }

    if (req.method === "POST" && url.pathname === "/api/signup") {
      const user = await createUser(await readBody(req));
      createSession(res, user);
      return sendJson(res, 201, { user: publicUser(user) });
    }

    if (req.method === "POST" && url.pathname === "/api/login") {
      const user = await authenticateUser(await readBody(req));
      createSession(res, user);
      return sendJson(res, 200, { user: publicUser(user) });
    }

    if (req.method === "POST" && url.pathname === "/api/logout") {
      const token = getCookie(req, "session");
      if (token) sessions.delete(token);
      res.setHeader("Set-Cookie", "session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
      return sendJson(res, 200, { ok: true });
    }

    const user = requireUser(req);

    if (req.method === "GET" && url.pathname === "/api/options") {
      return sendJson(res, 200, { categories: CATEGORIES, statuses: STATUSES });
    }

    if (req.method === "GET" && url.pathname === "/api/inquiries") {
      const inquiries = await inquiriesCollection.find({}, { projection: { _id: 0 } }).sort({ createdAt: -1 }).toArray();
      return sendJson(res, 200, inquiries.map(normalizeStoredInquiry));
    }

    if (req.method === "POST" && url.pathname === "/api/inquiries") {
      const inquiry = normalizeInquiry(await readBody(req), user);
      await inquiriesCollection.insertOne(inquiry);
      broadcast({ type: "created", inquiry });
      return sendJson(res, 201, inquiry);
    }

    const inquiryMatch = url.pathname.match(/^\/api\/inquiries\/([^/]+)$/);
    if (inquiryMatch && req.method === "PATCH") {
      const updated = await updateInquiry(decodeURIComponent(inquiryMatch[1]), await readBody(req), user);
      broadcast({ type: "updated", inquiry: updated });
      return sendJson(res, 200, updated);
    }

    if (inquiryMatch && req.method === "DELETE") {
      const deleted = await deleteInquiry(decodeURIComponent(inquiryMatch[1]));
      broadcast({ type: "deleted", id: deleted.id });
      return sendJson(res, 200, deleted);
    }

    if (req.method === "GET" && url.pathname === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
      clients.set(res, user.id);
      req.on("close", () => clients.delete(res));
      return;
    }

    sendJson(res, 404, { error: "요청 경로를 찾을 수 없습니다." });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    if (statusCode >= 500) console.error(error);
    sendJson(res, statusCode, { error: statusCode === 500 ? "서버 오류가 발생했습니다." : error.message });
  }
}

async function createUser(body) {
  const username = cleanText(body.username, 32);
  const password = String(body.password || "");
  const passwordConfirm = String(body.passwordConfirm || "");
  const name = cleanText(body.name, 40);

  if (!username || !password || !passwordConfirm || !name) {
    throwHttp(400, "아이디, 패스워드, 패스워드 확인, 이름을 모두 입력해주세요.");
  }
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    throwHttp(400, "아이디는 영문, 숫자, _, ., - 조합 3~32자로 입력해주세요.");
  }
  if (password.length < 4) throwHttp(400, "패스워드는 4자 이상 입력해주세요.");
  if (password !== passwordConfirm) throwHttp(400, "패스워드와 패스워드 확인이 일치하지 않습니다.");

  const existing = await usersCollection.findOne({ usernameLower: username.toLowerCase() });
  if (existing) throwHttp(409, "이미 사용 중인 아이디입니다.");

  const now = new Date().toISOString();
  const user = {
    id: crypto.randomUUID(),
    username,
    usernameLower: username.toLowerCase(),
    name,
    passwordHash: hashPassword(password),
    createdAt: now,
    updatedAt: now
  };

  await usersCollection.insertOne(user);
  return user;
}

async function authenticateUser(body) {
  const username = cleanText(body.username, 32);
  const password = String(body.password || "");
  const user = await usersCollection.findOne({ usernameLower: username.toLowerCase() });
  if (!user || !verifyPassword(password, user.passwordHash)) throwHttp(401, "아이디 또는 패스워드가 올바르지 않습니다.");
  return user;
}

function createSession(res, user) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, publicUser(user));
  res.setHeader("Set-Cookie", `session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 14}`);
}

function getSessionUser(req) {
  const token = getCookie(req, "session");
  return token && sessions.has(token) ? sessions.get(token) : null;
}

function requireUser(req) {
  const user = getSessionUser(req);
  if (!user) throwHttp(401, "로그인이 필요합니다.");
  return user;
}

function getCookie(req, name) {
  const cookies = String(req.headers.cookie || "").split(";").map((item) => item.trim());
  const found = cookies.find((item) => item.startsWith(`${name}=`));
  return found ? decodeURIComponent(found.slice(name.length + 1)) : "";
}

function publicUser(user) {
  return { id: user.id, username: user.username, name: user.name };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.pbkdf2Sync(password, salt, 120000, 32, "sha256").toString("hex");
  return `pbkdf2:${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || "").split(":");
  if (parts.length === 3 && parts[0] === "pbkdf2") {
    const [, salt, hash] = parts;
    const candidate = crypto.pbkdf2Sync(password, salt, 120000, 32, "sha256").toString("hex");
    return crypto.timingSafeEqual(Buffer.from(candidate, "hex"), Buffer.from(hash, "hex"));
  }

  const legacyHash = crypto.createHash("sha256").update(`ec-board:${password}`).digest("hex");
  return storedHash === legacyHash;
}

function normalizeInquiry(body, user) {
  const now = new Date().toISOString();
  const category = normalizeCategory(body.category);
  const subcategory = normalizeSubcategory(category, body.subcategory);
  const content = cleanText(body.content || quickContent(category, subcategory), 1200, true);
  const sourceType = normalizeSourceType(body.sourceType);
  const errorMessage = cleanText(body.errorMessage || content, 1200, true);

  if (!errorMessage) throwHttp(400, "오류문구를 입력해주세요.");

  return {
    id: crypto.randomUUID(),
    sourceType,
    mallName: sourceType === "쇼핑몰" ? cleanText(body.mallName, 80, false) : "",
    vendorName: cleanText(body.vendorName, 120, false),
    requesterName: cleanText(body.requesterName, 80, false),
    category,
    subcategory,
    status: normalizeStatus(body.status),
    authorId: user.id,
    authorName: user.name,
    content,
    errorUrl: sourceType === "쇼핑몰" ? cleanText(body.errorUrl, 500, false) : "",
    errorMessage,
    memo: cleanText(body.memo, 1000, true),
    submittedAt: now,
    createdAt: now,
    updatedAt: now,
    updatedBy: ""
  };
}

async function updateInquiry(id, body, user) {
  const current = await inquiriesCollection.findOne({ id }, { projection: { _id: 0 } });
  if (!current) throwHttp(404, "문의 내용을 찾을 수 없습니다.");

  const category = body.category === undefined ? current.category : normalizeCategory(body.category);
  const sourceType = body.sourceType === undefined ? normalizeSourceType(current.sourceType) : normalizeSourceType(body.sourceType);
  const update = {
    sourceType,
    mallName: sourceType === "쇼핑몰"
      ? (body.mallName === undefined ? cleanText(current.mallName, 80, false) : cleanText(body.mallName, 80, false))
      : "",
    vendorName: body.vendorName === undefined ? cleanText(current.vendorName, 120, false) : cleanText(body.vendorName, 120, false),
    requesterName: body.requesterName === undefined ? cleanText(current.requesterName, 80, false) : cleanText(body.requesterName, 80, false),
    category,
    subcategory: body.subcategory === undefined ? current.subcategory : normalizeSubcategory(category, body.subcategory),
    status: body.status === undefined ? current.status : normalizeStatus(body.status),
    content: body.content === undefined ? current.content : cleanText(body.content, 1200, true),
    errorUrl: sourceType === "쇼핑몰"
      ? (body.errorUrl === undefined ? current.errorUrl : cleanText(body.errorUrl, 500, false))
      : "",
    errorMessage: body.errorMessage === undefined ? current.errorMessage : cleanText(body.errorMessage, 1200, true),
    memo: body.memo === undefined ? current.memo : cleanText(body.memo, 1000, true),
    updatedAt: new Date().toISOString(),
    updatedBy: user.name
  };

  if (!update.errorMessage && !update.content) throwHttp(400, "오류문구를 입력해주세요.");

  await inquiriesCollection.updateOne({ id }, { $set: update });
  const updated = await inquiriesCollection.findOne({ id }, { projection: { _id: 0 } });
  return normalizeStoredInquiry(updated);
}

async function deleteInquiry(id) {
  const deleted = await inquiriesCollection.findOneAndDelete({ id }, { projection: { _id: 0 } });
  const inquiry = deleted && (deleted.value || deleted);
  if (!inquiry) throwHttp(404, "문의 내용을 찾을 수 없습니다.");
  return normalizeStoredInquiry(inquiry);
}

function normalizeStoredInquiry(item) {
  return {
    id: item.id || crypto.randomUUID(),
    sourceType: normalizeSourceType(item.sourceType),
    mallName: cleanText(item.mallName, 80, false),
    vendorName: cleanText(item.vendorName, 120, false),
    requesterName: cleanText(item.requesterName, 80, false),
    category: normalizeCategory(item.category),
    subcategory: normalizeSubcategory(normalizeCategory(item.category), item.subcategory),
    status: normalizeStatus(item.status),
    authorId: item.authorId || "",
    authorName: item.authorName || "작성자",
    content: cleanText(item.content, 1200, true),
    errorUrl: cleanText(item.errorUrl, 500, false),
    errorMessage: cleanText(item.errorMessage || item.content, 1200, true),
    memo: cleanText(item.memo, 1000, true),
    submittedAt: item.submittedAt || item.createdAt || new Date().toISOString(),
    createdAt: item.createdAt || new Date().toISOString(),
    updatedAt: item.updatedAt || item.createdAt || new Date().toISOString(),
    updatedBy: item.updatedBy || ""
  };
}

function normalizeSourceType(value) {
  return value === "EC-모니터" ? "EC-모니터" : "쇼핑몰";
}

function normalizeCategory(value) {
  return Object.hasOwn(CATEGORIES, value) ? value : "기타";
}

function normalizeSubcategory(category, value) {
  const allowed = CATEGORIES[category] || CATEGORIES["기타"];
  return allowed.includes(value) ? value : allowed[0];
}

function normalizeStatus(value) {
  return STATUSES.includes(value) ? value : "접수";
}

function quickContent(category, subcategory) {
  if (category === "상품") return `${subcategory} 요청드립니다.`;
  if (category === "주문") return `${subcategory} 확인 부탁드립니다.`;
  if (category === "EC모니터 사용법") return "EC모니터 사용 방법 안내가 필요합니다.";
  if (category === "EC모니터 시스템오류") return "EC모니터 시스템 오류 확인 부탁드립니다.";
  return "문의 확인 부탁드립니다.";
}

function cleanText(value, maxLength, preserveLines = false) {
  const text = String(value || "").trim();
  if (preserveLines) return text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").slice(0, maxLength);
  return text.replace(/\s+/g, " ").slice(0, maxLength);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1024 * 1024) {
        req.destroy();
        reject(new Error("Request body too large"));
      }
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function serveFile(res, filePath, type) {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(PUBLIC_DIR))) return sendJson(res, 403, { error: "허용되지 않은 경로입니다." });

  fs.readFile(resolved, (error, data) => {
    if (error) return sendJson(res, 404, { error: "파일을 찾을 수 없습니다." });
    res.writeHead(200, { "Content-Type": type });
    res.end(data);
  });
}

function contentType(filePath) {
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".js")) return "application/javascript; charset=utf-8";
  return "application/octet-stream";
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function broadcast(payload) {
  const data = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients.keys()) client.write(data);
}

function throwHttp(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}

function loadEnvFile() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index === -1) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, "");
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}
