const STORAGE_KEY = "gilnet-hotel-system-v1";
const rooms = ["101", "102", "103", "104", "105", "106"];

const defaultState = {
  settings: { checkoutHour: 10, grace: 1, extraRate: 50, maxHours: 5 },
  bookings: [],
  sales: [],
  audits: []
};

let state = loadState();
let orderItems = [];

function loadState() {
  try {
    return { ...defaultState, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") };
  } catch {
    return structuredClone(defaultState);
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
  })[char]);
}

function addHours(date, hours) {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

function businessDayStart(date = new Date()) {
  const start = new Date(date);
  if (start.getHours() < 10) start.setDate(start.getDate() - 1);
  start.setHours(10, 0, 0, 0);
  return start;
}

function formatDate(date) {
  return new Date(date).toLocaleString();
}

function formatMoney(amount) {
  return `K${Number(amount).toLocaleString("en-ZM", { maximumFractionDigits: 2 })}`;
}

function showPage(pageId, button) {
  document.querySelectorAll(".page").forEach((page) => page.classList.toggle("active", page.id === pageId));
  document.querySelectorAll("nav button").forEach((item) => item.classList.toggle("active", item === button));
  render();
}

function populateSelectors() {
  const roomSelect = document.getElementById("roomNo");
  roomSelect.innerHTML = rooms.map((room) => `<option value="${room}">${room}</option>`).join("");

  const tableSelect = document.getElementById("orderTable");
  tableSelect.innerHTML = [
    "Table 1", "Table 2", "Table 3", "Table 4",
    ...rooms.map((room) => `Room ${room}`), "Walk-In"
  ].map((option) => `<option>${escapeHtml(option)}</option>`).join("");
}

function setDefaultDates() {
  const now = new Date();
  document.getElementById("checkInDate").value = toLocalInput(now);
  document.getElementById("plannedOutDate").value = toLocalInput(addHours(now, 24));
}

function toLocalInput(date) {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 16);
}

function createBooking() {
  const name = document.getElementById("guestName").value.trim();
  const phone = document.getElementById("guestPhone").value.trim();
  const room = document.getElementById("roomNo").value;
  const rate = Number(document.getElementById("nightlyRate").value);
  const checkIn = new Date(document.getElementById("checkInDate").value);
  const plannedOut = new Date(document.getElementById("plannedOutDate").value);

  if (!name || !phone || !room || !Number.isFinite(rate) || rate < 0) {
    alert("Enter a guest name, phone, room and valid nightly rate.");
    return;
  }
  if (!checkIn.getTime() || !plannedOut.getTime() || plannedOut <= checkIn) {
    alert("Enter valid check-in and check-out dates.");
    return;
  }
  if (state.bookings.some((booking) => booking.room === room && booking.status === "occupied")) {
    alert(`Room ${room} is already occupied.`);
    return;
  }

  state.bookings.push({
    id: crypto.randomUUID(),
    name, phone, room, rate, checkIn: checkIn.toISOString(),
    plannedOut: plannedOut.toISOString(), status: "occupied"
  });
  saveState();
  document.getElementById("guestName").value = "";
  document.getElementById("guestPhone").value = "";
  render();
}

function openCheckout(id) {
  const booking = state.bookings.find((item) => item.id === id);
  if (!booking) return;

  const panel = document.getElementById("checkoutPanel");
  const normalOut = new Date(booking.plannedOut);
  normalOut.setHours(state.settings.checkoutHour, 0, 0, 0);
  const now = new Date();
  const charge = calculateCheckoutCharge(normalOut, now, booking.rate);
  panel.style.display = "block";
  panel.innerHTML = `
    <h3>Check-Out - Room ${escapeHtml(booking.room)}</h3>
    <p><b>Guest:</b> ${escapeHtml(booking.name)}<br><b>Planned:</b> ${formatDate(normalOut)}<br><b>Now:</b> ${formatDate(now)}</p>
    <p><b>Calculated Charge:</b> ${formatMoney(charge)}</p>
    <div class="waiveBox"><label><input type="checkbox" id="waiveCharge"> Waive extra charge</label></div>
    <div class="action-row">
      <button type="button" class="btn btn-green" id="confirmCheckout">COMPLETE CHECK-OUT</button>
      <button type="button" class="btn btn-grey" id="cancelCheckout">CANCEL</button>
    </div>`;

  document.getElementById("cancelCheckout").addEventListener("click", () => {
    panel.style.display = "none";
  });
  document.getElementById("confirmCheckout").addEventListener("click", () => {
    const waived = document.getElementById("waiveCharge").checked;
    completeCheckout(id, waived ? 0 : charge);
  });
}

function calculateCheckoutCharge(normalOut, actualOut, nightlyRate) {
  if (actualOut <= normalOut) return 0;
  const extraHours = (actualOut - normalOut) / 3600000;
  if (extraHours <= state.settings.grace) return 0;
  if (extraHours >= state.settings.maxHours) return nightlyRate;
  return Math.ceil(extraHours - state.settings.grace) * state.settings.extraRate;
}

function completeCheckout(id, extraCharge) {
  const booking = state.bookings.find((item) => item.id === id);
  if (!booking) return;
  booking.status = "checked-out";
  booking.checkedOut = new Date().toISOString();
  booking.extraCharge = extraCharge;

  if (extraCharge > 0) {
    state.sales.push({
      id: crypto.randomUUID(), name: `Extra charge - Room ${booking.room}`,
      amount: extraCharge, category: "ROOM", date: new Date().toISOString()
    });
  }
  state.sales.push({
    id: crypto.randomUUID(), name: `Room ${booking.room} - ${booking.name}`,
    amount: booking.rate, category: "ROOM", date: new Date().toISOString()
  });
  saveState();
  document.getElementById("checkoutPanel").style.display = "none";
  document.getElementById("receiptArea").innerHTML = `
    <b>Check-Out Receipt</b><br>Guest: ${escapeHtml(booking.name)}<br>
    Room: ${escapeHtml(booking.room)}<br>Room charge: ${formatMoney(booking.rate)}<br>
    Extra charge: ${formatMoney(extraCharge)}<br>Total: ${formatMoney(booking.rate + extraCharge)}`;
  render();
}

function addItem(name, price, quantity, category) {
  const existing = orderItems.find((item) => item.name === name);
  if (existing) existing.quantity += quantity;
  else orderItems.push({ name, price: Number(price), quantity, category });
  renderOrder();
}

function removeItem(name) {
  orderItems = orderItems.filter((item) => item.name !== name);
  renderOrder();
}

function renderOrder() {
  const sheet = document.getElementById("orderSheet");
  const submit = document.getElementById("submitOrder");
  if (!orderItems.length) {
    sheet.textContent = "No items yet.";
    submit.style.display = "none";
    return;
  }
  const total = orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
  sheet.innerHTML = `
    <table><thead><tr><th>Item</th><th>Qty</th><th>Amount</th><th>Action</th></tr></thead>
    <tbody>${orderItems.map((item) => `<tr><td>${escapeHtml(item.name)}</td><td>${item.quantity}</td><td>${formatMoney(item.price * item.quantity)}</td><td><button type="button" class="btn btn-red remove-item" data-name="${escapeHtml(item.name)}">Remove</button></td></tr>`).join("")}</tbody></table>
    <p><b>Total:</b> ${formatMoney(total)}</p>`;
  submit.style.display = "block";
  sheet.querySelectorAll(".remove-item").forEach((button) => {
    button.addEventListener("click", () => removeItem(button.dataset.name));
  });
}

function submitOrder() {
  const table = document.getElementById("orderTable").value;
  const guest = document.getElementById("orderGuest").value.trim() || "Walk-In";
  if (!orderItems.length) return;
  const amount = orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
  state.sales.push({
    id: crypto.randomUUID(), name: `${table} - ${guest}`,
    amount, category: "RESTAURANT", date: new Date().toISOString(), items: [...orderItems]
  });
  saveState();
  orderItems = [];
  document.getElementById("orderGuest").value = "";
  renderOrder();
  render();
  alert(`Order submitted - ${formatMoney(amount)}`);
}

function saveSettings() {
  state.settings = {
    checkoutHour: Number(document.getElementById("setCheckoutHour").value),
    grace: Number(document.getElementById("setGrace").value),
    extraRate: Number(document.getElementById("setExtraRate").value),
    maxHours: Number(document.getElementById("setMaxHours").value)
  };
  saveState();
  alert("Settings saved.");
  render();
}

function runNightAudit() {
  const now = new Date();
  const start = businessDayStart(now);
  const closingDate = new Date(start);
  const closingLabel = closingDate.toISOString().slice(0, 10);
  state.audits.push({ id: crypto.randomUUID(), date: now.toISOString(), closingDate: closingLabel });
  saveState();
  render();
  alert(`Night audit closed ${closingLabel}. Sales remain available.`);
}

function clearAllData() {
  if (!confirm("Clear all bookings, sales and audit history?")) return;
  state = structuredClone(defaultState);
  orderItems = [];
  saveState();
  render();
  renderOrder();
}

function render() {
  const now = new Date();
  const start = businessDayStart(now);
  const activeBookings = state.bookings.filter((booking) => booking.status === "occupied");
  const daySales = state.sales.filter((sale) => new Date(sale.date) >= start);
  const totalSales = daySales.reduce((sum, sale) => sum + Number(sale.amount), 0);

  document.getElementById("topInfo").textContent = `${now.toLocaleString()} | Business day starts ${formatDate(start)}`;
  document.getElementById("dashBusiness").textContent =
    `10:00 AM ${start.toLocaleDateString()} to 09:59 AM ${addHours(start, 24).toLocaleDateString()}`;
  document.getElementById("dashStats").textContent =
    `${activeBookings.length} occupied room(s) | ${formatMoney(totalSales)} sales today`;

  const roomsHtml = rooms.map((room) => {
    const occupied = activeBookings.find((booking) => booking.room === room);
    return `<div><b>Room ${room}</b>: ${occupied
      ? `<span class="badge occupied">Occupied - ${escapeHtml(occupied.name)}</span>`
      : `<span class="badge free">Free</span>`}</div>`;
  }).join("");
  document.getElementById("dashRooms").innerHTML = roomsHtml;

  document.getElementById("dashSales").innerHTML = daySales.length
    ? `<table><thead><tr><th>Sale</th><th>Category</th><th>Amount</th></tr></thead><tbody>${daySales.slice().reverse().map((sale) =>
      `<tr><td>${escapeHtml(sale.name)}</td><td>${escapeHtml(sale.category)}</td><td>${formatMoney(sale.amount)}</td></tr>`).join("")}</tbody></table>`
    : `<p class="empty">No sales in the current business day.</p>`;

  document.getElementById("bookingList").innerHTML = activeBookings.length
    ? `<table><thead><tr><th>Guest</th><th>Room</th><th>Check-In</th><th>Action</th></tr></thead><tbody>${activeBookings.map((booking) =>
      `<tr><td>${escapeHtml(booking.name)}</td><td>${escapeHtml(booking.room)}</td><td>${formatDate(booking.checkIn)}</td><td><button type="button" class="btn btn-orange checkout-booking" data-id="${booking.id}">Check-Out</button></td></tr>`).join("")}</tbody></table>`
    : `<p class="empty">No current guests.</p>`;
  document.querySelectorAll(".checkout-booking").forEach((button) => {
    button.addEventListener("click", () => openCheckout(button.dataset.id));
  });

  document.getElementById("auditInfo").textContent =
    `Current business day closes ${businessDayStart(now).toLocaleDateString()}.`;
  document.getElementById("auditHistory").innerHTML = state.audits.length
    ? `<table><thead><tr><th>Closed Date</th><th>Audit Run</th></tr></thead><tbody>${state.audits.slice().reverse().map((audit) =>
      `<tr><td>${escapeHtml(audit.closingDate)}</td><td>${formatDate(audit.date)}</td></tr>`).join("")}</tbody></table>`
    : `<p class="empty">No audit history.</p>`;

  document.getElementById("setCheckoutHour").value = state.settings.checkoutHour;
  document.getElementBy("setGrace").value = state.settings.grace;
  document.getElementById("setExtraRate").value = state.settings.extraRate;
  document.getElementById("setMaxHours").value = state.settings.maxHours;
}
