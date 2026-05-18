const authPanel = document.querySelector("#authPanel");
const appPanel = document.querySelector("#appPanel");
const loginForm = document.querySelector("#loginForm");
const signupForm = document.querySelector("#signupForm");
const logoutButton = document.querySelector("#logoutButton");
const userName = document.querySelector("#userName");
const connectionState = document.querySelector("#connectionState");
const form = document.querySelector("#inquiryForm");
const inquiryId = document.querySelector("#inquiryId");
const sourceTypeInput = document.querySelector("#sourceTypeInput");
const vendorNameInput = document.querySelector("#vendorNameInput");
const requesterNameInput = document.querySelector("#requesterNameInput");
const mallRow = document.querySelector("#mallRow");
const mallInput = document.querySelector("#mallInput");
const categoryRow = document.querySelector("#categoryRow");
const categoryInput = document.querySelector("#categoryInput");
const subcategoryRow = document.querySelector("#subcategoryRow");
const subcategoryInput = document.querySelector("#subcategoryInput");
const errorUrlRow = document.querySelector("#errorUrlRow");
const errorUrlInput = document.querySelector("#errorUrlInput");
const contentInput = document.querySelector("#contentInput");
const errorMessageInput = document.querySelector("#errorMessageInput");
const memoInput = document.querySelector("#memoInput");
const submitButton = document.querySelector("#submitButton");
const cancelEditButton = document.querySelector("#cancelEditButton");
const resetFormButton = document.querySelector("#resetFormButton");
const board = document.querySelector("#inquiryBoard");
const statsGrid = document.querySelector("#statsGrid");
const statsTable = document.querySelector("#statsTable");
const statsSummary = document.querySelector("#statsSummary");
const statsDetail = document.querySelector("#statsDetail");
const statsDetailTitle = document.querySelector("#statsDetailTitle");
const statsDetailBoard = document.querySelector("#statsDetailBoard");
const backToStatsButton = document.querySelector("#backToStatsButton");
const searchInput = document.querySelector("#searchInput");
const dateFromFilter = document.querySelector("#dateFromFilter");
const dateToFilter = document.querySelector("#dateToFilter");
const statusFilter = document.querySelector("#statusFilter");
const categoryFilter = document.querySelector("#categoryFilter");
const searchButton = document.querySelector("#searchButton");

const ALL = "전체";
const DEFAULT_MALLS = ["자사몰", "스마트스토어", "쿠팡", "11번가", "G마켓", "옥션"];

let currentUser = null;
let inquiries = [];
let categories = {};
let statuses = [];
let eventSource = null;

document.querySelectorAll("[data-auth-tab]").forEach((button) => {
  button.addEventListener("click", () => switchAuthTab(button.dataset.authTab));
});

loginForm.addEventListener("submit", (event) => handleAuth(event, "/api/login"));
signupForm.addEventListener("submit", (event) => handleAuth(event, "/api/signup"));
logoutButton.addEventListener("click", logout);
form.addEventListener("submit", saveInquiry);
cancelEditButton.addEventListener("click", resetForm);
resetFormButton.addEventListener("click", resetForm);
sourceTypeInput.addEventListener("change", syncSourceType);
categoryInput.addEventListener("change", () => renderSubcategories(categoryInput.value));
searchButton.addEventListener("click", render);
backToStatsButton.addEventListener("click", showStatsSummary);

async function init() {
  const today = dateKey(new Date().toISOString());
  dateFromFilter.value = today;
  dateToFilter.value = today;

  try {
    const session = await requestJson("/api/session");
    if (session.user) {
      await enterApp(session.user);
    } else {
      showAuth();
    }
  } catch (error) {
    connectionState.textContent = "서버 확인 필요";
    showAuth();
  }
}

function switchAuthTab(tab) {
  document.querySelectorAll("[data-auth-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.authTab === tab);
  });
  loginForm.classList.toggle("hidden", tab !== "login");
  signupForm.classList.toggle("hidden", tab !== "signup");
}

async function handleAuth(event, endpoint) {
  event.preventDefault();
  const authForm = event.currentTarget;
  const payload = Object.fromEntries(new FormData(authForm).entries());

  if (endpoint === "/api/signup" && payload.password !== payload.passwordConfirm) {
    alert("패스워드와 패스워드 확인이 일치하지 않습니다.");
    return;
  }

  try {
    const result = await requestJson(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    authForm.reset();
    await enterApp(result.user);
  } catch (error) {
    alert(error.message);
  }
}

async function enterApp(user) {
  currentUser = user;
  authPanel.classList.add("hidden");
  appPanel.classList.remove("hidden");
  userName.textContent = user.name;
  userName.classList.remove("hidden");
  logoutButton.classList.remove("hidden");
  connectionState.textContent = "연결 준비";

  const options = await requestJson("/api/options");
  categories = options.categories;
  statuses = options.statuses;
  buildOptions();
  await loadInquiries();
  connectEvents();
}

function showAuth() {
  authPanel.classList.remove("hidden");
  appPanel.classList.add("hidden");
  userName.classList.add("hidden");
  logoutButton.classList.add("hidden");
  if (connectionState.textContent !== "서버 확인 필요") connectionState.textContent = "로그인 필요";
}

async function logout() {
  await requestJson("/api/logout", { method: "POST" });
  if (eventSource) eventSource.close();
  currentUser = null;
  inquiries = [];
  showAuth();
}

function buildOptions() {
  mallInput.innerHTML = DEFAULT_MALLS.map((mall) => optionTemplate(mall)).join("");
  categoryFilter.innerHTML = `<option value="${ALL}">전체 분류</option>${Object.keys(categories).map((item) => optionTemplate(item)).join("")}`;
  statusFilter.innerHTML = `<option value="${ALL}">전체 상태</option>${statuses.map((item) => optionTemplate(item)).join("")}`;
  syncSourceType();
}

function shoppingCategories() {
  return Object.keys(categories).filter((category) => !category.includes("EC모니터"));
}

function ecMonitorCategory() {
  return Object.keys(categories).find((category) => category.includes("EC모니터")) || Object.keys(categories)[0];
}

function syncSourceType() {
  const isMall = sourceTypeInput.value === "쇼핑몰";
  mallRow.classList.toggle("hidden", !isMall);
  categoryRow.classList.toggle("hidden", !isMall);
  subcategoryRow.classList.toggle("hidden", !isMall);
  errorUrlRow.classList.toggle("hidden", !isMall);

  if (isMall) {
    categoryInput.disabled = false;
    subcategoryInput.disabled = false;
    errorUrlInput.disabled = false;
    mallInput.disabled = false;
    categoryInput.innerHTML = shoppingCategories().map((category) => optionTemplate(category)).join("");
    renderSubcategories(categoryInput.value || shoppingCategories()[0]);
    return;
  }

  const category = ecMonitorCategory();
  categoryInput.innerHTML = optionTemplate(category);
  categoryInput.value = category;
  renderSubcategories(category);
  categoryInput.disabled = true;
  subcategoryInput.disabled = true;
  errorUrlInput.disabled = true;
  mallInput.disabled = true;
  errorUrlInput.value = "";
}

function renderSubcategories(category, selected = "") {
  const values = categories[category] || [];
  subcategoryInput.innerHTML = values.map((subcategory) => optionTemplate(subcategory)).join("");
  subcategoryInput.value = selected && values.includes(selected) ? selected : values[0] || "";
}

async function loadInquiries() {
  inquiries = await requestJson("/api/inquiries");
  render();
}

function connectEvents() {
  if (eventSource) eventSource.close();
  eventSource = new EventSource("/events");

  eventSource.addEventListener("ready", () => {
    connectionState.textContent = "실시간 연결됨";
    connectionState.classList.add("connected");
  });

  eventSource.addEventListener("message", (event) => {
    const payload = JSON.parse(event.data);
    if (payload.type === "created") inquiries = [payload.inquiry, ...inquiries.filter((item) => item.id !== payload.inquiry.id)];
    if (payload.type === "updated") inquiries = inquiries.map((item) => (item.id === payload.inquiry.id ? payload.inquiry : item));
    if (payload.type === "deleted") inquiries = inquiries.filter((item) => item.id !== payload.id);
    render();
  });

  eventSource.onerror = () => {
    connectionState.textContent = "재연결 중";
    connectionState.classList.remove("connected");
  };
}

async function saveInquiry(event) {
  event.preventDefault();
  contentInput.value = makeContentSummary();
  const payload = Object.fromEntries(new FormData(form).entries());
  const id = payload.id;
  delete payload.id;

  if (payload.sourceType === "EC-모니터") {
    payload.mallName = "";
    payload.errorUrl = "";
    payload.category = categoryInput.value;
    payload.subcategory = subcategoryInput.value;
  }

  try {
    await requestJson(id ? `/api/inquiries/${encodeURIComponent(id)}` : "/api/inquiries", {
      method: id ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    resetForm();
  } catch (error) {
    alert(error.message);
  }
}

function editInquiry(id) {
  const item = inquiries.find((inquiry) => inquiry.id === id);
  if (!item) return;
  inquiryId.value = item.id;
  sourceTypeInput.value = item.sourceType || (item.mallName ? "쇼핑몰" : "EC-모니터");
  syncSourceType();
  vendorNameInput.value = item.vendorName || "";
  requesterNameInput.value = item.requesterName || "";
  mallInput.value = item.mallName || DEFAULT_MALLS[0];
  categoryInput.value = item.category;
  renderSubcategories(item.category, item.subcategory);
  errorUrlInput.value = item.errorUrl || "";
  errorMessageInput.value = item.errorMessage || item.content || "";
  memoInput.value = item.memo || "";
  submitButton.textContent = "수정 저장";
  cancelEditButton.classList.remove("hidden");
  form.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function deleteInquiry(id) {
  if (!confirm("문의 내용을 삭제할까요?")) return;
  try {
    await requestJson(`/api/inquiries/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (error) {
    alert(error.message);
  }
}

async function updateStatus(id, status) {
  try {
    await requestJson(`/api/inquiries/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status })
    });
  } catch (error) {
    alert(error.message);
  }
}

function resetForm() {
  inquiryId.value = "";
  sourceTypeInput.value = "쇼핑몰";
  vendorNameInput.value = "";
  requesterNameInput.value = "";
  mallInput.value = DEFAULT_MALLS[0];
  errorUrlInput.value = "";
  errorMessageInput.value = "";
  memoInput.value = "";
  submitButton.textContent = "저장";
  cancelEditButton.classList.add("hidden");
  syncSourceType();
}

function render() {
  showStatsSummary();
  renderStats();
  renderBoard();
}

function filteredInquiries() {
  const search = searchInput.value.trim().toLowerCase();
  const status = statusFilter.value;
  const category = categoryFilter.value;
  const from = dateFromFilter.value;
  const to = dateToFilter.value;

  return inquiries.filter((item) => {
    const savedDate = dateKey(item.submittedAt || item.createdAt);
    const haystack = [
      item.sourceType,
      item.vendorName,
      item.requesterName,
      item.mallName,
      item.category,
      item.subcategory,
      item.content,
      item.errorUrl,
      item.errorMessage,
      item.memo,
      item.authorName
    ].join(" ").toLowerCase();

    return (!search || haystack.includes(search))
      && (status === ALL || item.status === status)
      && (category === ALL || item.category === category)
      && (!from || savedDate >= from)
      && (!to || savedDate <= to);
  });
}

function renderStats() {
  const list = filteredInquiries();
  const today = dateKey(new Date().toISOString());
  const todayCount = list.filter((item) => dateKey(item.submittedAt || item.createdAt) === today).length;
  const openCount = list.filter((item) => item.status !== "완료").length;

  statsGrid.innerHTML = [
    statTemplate("조회 결과", list.length, "all", ""),
    statTemplate("오늘 등록", todayCount, "date", today),
    statTemplate("진행 중", openCount, "status", "open"),
    statTemplate("완료", list.filter((item) => item.status === "완료").length, "status", "완료")
  ].join("");

  statsGrid.querySelectorAll("[data-stat]").forEach((button) => {
    button.addEventListener("click", () => showStatDetail(button.dataset.stat, button.dataset.value));
  });

  statsTable.innerHTML = Object.keys(categories).map((category) => {
    const categoryList = list.filter((item) => item.category === category);
    return `
      <tr>
        <th>${escapeHtml(category)}</th>
        <td>${statCell(categoryList.length, "category", category)}</td>
        ${statuses.map((status) => statCell(categoryList.filter((item) => item.status === status).length, "category-status", `${category}||${status}`)).join("")}
      </tr>
    `;
  }).join("");

  statsTable.querySelectorAll("[data-stat]").forEach((button) => {
    button.addEventListener("click", () => showStatDetail(button.dataset.stat, button.dataset.value));
  });
}

function renderBoard() {
  const list = filteredInquiries();
  board.innerHTML = list.length ? list.map(cardTemplate).join("") : `<div class="empty">조회된 문의가 없습니다.</div>`;
  bindCardActions(board);
}

function showStatDetail(type, value) {
  const base = filteredInquiries();
  let list = base;
  let title = "조회된 문의";

  if (type === "date") {
    list = base.filter((item) => dateKey(item.submittedAt || item.createdAt) === value);
    title = `${value} 등록 문의`;
  }
  if (type === "status") {
    list = value === "open" ? base.filter((item) => item.status !== "완료") : base.filter((item) => item.status === value);
    title = value === "open" ? "진행 중 문의" : `${value} 문의`;
  }
  if (type === "category") {
    list = base.filter((item) => item.category === value);
    title = `${value} 문의`;
  }
  if (type === "category-status") {
    const [category, status] = value.split("||");
    list = base.filter((item) => item.category === category && item.status === status);
    title = `${category} / ${status} 문의`;
  }

  statsDetailTitle.textContent = `${title} (${list.length})`;
  statsDetailBoard.innerHTML = list.length ? list.map(cardTemplate).join("") : `<div class="empty">문의 내용이 없습니다.</div>`;
  bindCardActions(statsDetailBoard);
  statsSummary.classList.add("hidden");
  statsDetail.classList.remove("hidden");
}

function showStatsSummary() {
  statsDetail.classList.add("hidden");
  statsSummary.classList.remove("hidden");
}

function bindCardActions(root) {
  root.querySelectorAll("[data-status]").forEach((select) => {
    select.addEventListener("change", () => updateStatus(select.dataset.id, select.value));
  });
  root.querySelectorAll("[data-edit]").forEach((button) => {
    button.addEventListener("click", () => editInquiry(button.dataset.edit));
  });
  root.querySelectorAll("[data-delete]").forEach((button) => {
    button.addEventListener("click", () => deleteInquiry(button.dataset.delete));
  });
}

function cardTemplate(item) {
  const savedAt = item.submittedAt || item.createdAt;
  const source = item.sourceType || "쇼핑몰";
  const mall = item.mallName ? ` · ${escapeHtml(item.mallName)}` : "";
  const errorUrl = item.errorUrl ? `<a href="${escapeHtml(item.errorUrl)}" target="_blank" rel="noreferrer">${escapeHtml(item.errorUrl)}</a>` : "없음";
  const message = item.errorMessage || item.content || "";

  return `
    <article class="inquiry-card">
      <div class="card-head">
        <div class="card-title">
          <strong>${escapeHtml(item.vendorName || "문의업체 미입력")} <span>${escapeHtml(item.requesterName || "문의자 미입력")}</span></strong>
          <p>${escapeHtml(source)}${mall} · ${escapeHtml(item.category)} · ${escapeHtml(item.subcategory)}</p>
        </div>
        <div class="card-side">
          <span class="badge status-${escapeHtml(item.status)}">${escapeHtml(item.status)}</span>
          <time>${formatDate(savedAt)}</time>
        </div>
      </div>
      <dl class="detail-list">
        <div><dt>오류문구</dt><dd class="message">${escapeHtml(message)}</dd></div>
        <div><dt>오류 URL</dt><dd>${errorUrl}</dd></div>
        <div><dt>등록자</dt><dd>${escapeHtml(item.authorName)}</dd></div>
      </dl>
      ${item.memo ? `<p class="memo">${escapeHtml(item.memo)}</p>` : ""}
      <div class="card-actions">
        <select data-status data-id="${escapeHtml(item.id)}" aria-label="처리 상태">
          ${statuses.map((status) => optionTemplate(status, item.status)).join("")}
        </select>
        <button class="ghost-button" data-edit="${escapeHtml(item.id)}" type="button">수정</button>
        <button class="danger-button" data-delete="${escapeHtml(item.id)}" type="button">삭제</button>
      </div>
    </article>
  `;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "요청 처리에 실패했습니다.");
  return data;
}

function makeContentSummary() {
  const parts = [
    sourceTypeInput.value,
    vendorNameInput.value,
    requesterNameInput.value,
    sourceTypeInput.value === "쇼핑몰" ? mallInput.value : "",
    sourceTypeInput.value === "쇼핑몰" ? categoryInput.value : "",
    sourceTypeInput.value === "쇼핑몰" ? subcategoryInput.value : "",
    sourceTypeInput.value === "쇼핑몰" ? errorUrlInput.value : "",
    errorMessageInput.value
  ].filter(Boolean);
  return parts.join(" / ");
}

function statTemplate(label, value, type, statValue) {
  return `
    <button class="stat" type="button" data-stat="${escapeHtml(type)}" data-value="${escapeHtml(statValue)}">
      <span>${escapeHtml(label)}</span>
      <strong>${value}</strong>
    </button>
  `;
}

function statCell(value, type, statValue) {
  return `<button class="stat-link" type="button" data-stat="${escapeHtml(type)}" data-value="${escapeHtml(statValue)}">${value}</button>`;
}

function optionTemplate(value, selected = "") {
  return `<option value="${escapeHtml(value)}" ${value === selected ? "selected" : ""}>${escapeHtml(value)}</option>`;
}

function dateKey(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatDate(value) {
  return new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

init();
