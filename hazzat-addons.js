/* Hazzat POS add-ons: KOT + pending queue auto-sync + unique order id */
if (typeof window.RECENT_ORDER_IDS_KEY === 'undefined') window.RECENT_ORDER_IDS_KEY = 'hazzat_pos_recent_order_ids';
function randomPosCode_(len) {
  var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', out = '';
  try {
    var arr = new Uint8Array(len);
    (window.crypto || window.msCrypto).getRandomValues(arr);
    for (var i = 0; i < len; i++) out += chars[arr[i] % chars.length];
  } catch (e) {
    for (var j = 0; j < len; j++) out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}
function generateUniquePosOrderId_(nowObj) {
  var d = nowObj || new Date();
  var pad2 = function(n) { return ('0' + n).slice(-2); };
  var base = 'ORD-' + String(d.getFullYear()).slice(-2) + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
    '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  var recent = [];
  try { recent = JSON.parse(localStorage.getItem(RECENT_ORDER_IDS_KEY) || '[]') || []; } catch (e) { recent = []; }
  var id = '';
  for (var k = 0; k < 20; k++) {
    id = base + '-' + randomPosCode_(4);
    if (recent.indexOf(id) === -1) break;
  }
  recent.push(id);
  if (recent.length > 300) recent = recent.slice(-300);
  try { localStorage.setItem(RECENT_ORDER_IDS_KEY, JSON.stringify(recent)); } catch (e) {}
  return id;
}
function printKitchenTicket() {
  var st = document.getElementById('posStatus');
  if (!cart || !cart.length) {
    if (st) { st.style.color = '#dc2626'; st.innerText = '⚠️ Add items to cart first!'; }
    return;
  }
  var area = document.getElementById('receiptPrintArea');
  if (!area) return;
  var br = getActivePosBranch();
  var noteEl = document.getElementById('customerNotesInput');
  var carEl = document.getElementById('driveThruCarInput');
  var noteText = (noteEl ? noteEl.value : '').trim();
  var carText = (orderType === 'Drive Thru') ? (carEl ? carEl.value : '').trim() : '';
  var nowObj = new Date();
  var pad2 = function(n) { return ('0' + n).slice(-2); };
  var dateStr = getLocalDateIso();
  var timeStr = pad2(nowObj.getHours()) + ':' + pad2(nowObj.getMinutes()) + ':' + pad2(nowObj.getSeconds());
  var totalQty = 0;
  var rowsHtml = cart.map(function(c) {
    var q = Number(c.qty || 0) || 0;
    totalQty += q;
    var enName = String(c.name || '').trim();
    var arName = getItemArabicName(c.id || '', enName, c.nameAr || '');
    return '<tr><td>' +
      '<span class="z-item-en" style="font-size:15px; font-weight:800;">' + escapeHtml(enName) + '</span>' +
      (arName ? '<span class="z-item-ar" dir="rtl">' + escapeHtml(arName) + '</span>' : '') +
      '</td><td style="text-align:center; font-size:18px; font-weight:900;">' + q + '</td></tr>';
  }).join('');
  area.innerHTML =
    '<div class="z-header-ar">مطبخ</div>' +
    '<div class="z-header-en">KITCHEN ORDER TICKET</div>' +
    '<div class="z-inv-title-en" style="font-size:12px; font-weight:800;">NOT A TAX INVOICE</div>' +
    '<div class="z-meta-row"><span>Type: <b>' + escapeHtml(orderType || 'Takeaway') + '</b></span><span>Branch: <b>' + escapeHtml(br) + '</b></span></div>' +
    '<div class="z-meta-row"><span>Date: ' + escapeHtml(dateStr) + '</span><span>Time: ' + escapeHtml(timeStr) + '</span></div>' +
    (carText ? '<div class="z-meta-note"><b>Car Info:</b> ' + escapeHtml(carText) + '</div>' : '') +
    (noteText ? '<div class="z-meta-note"><b>Customer Note:</b> ' + escapeHtml(noteText) + '</div>' : '') +
    '<table class="z-items-table"><thead><tr><th>Item / الصنف</th><th style="text-align:center;">Qty</th></tr></thead>' +
    '<tbody>' + rowsHtml + '</tbody></table>' +
    '<div class="z-footer-info"><div><b>Total Items: ' + totalQty + '</b></div></div>';
  openModal('receiptModal');
}
function pendingActionKey_(action, payload) {
  var p = payload || {};
  var ref = p.orderId || p.wasteId || p.product || p.productName || p.id || '';
  return [action, String(ref), String(p.date || ''), String(p.branch || '')].join('|');
}
function enqueuePendingAction(action, payload, metaLabel) {
  var q = loadPendingQueue();
  var safePayload = (payload && typeof payload === 'object') ? payload : {};
  var newKey = pendingActionKey_(action, safePayload);
  var alreadyQueued = q.some(function(item) {
    return item && pendingActionKey_(item.action, item.payload) === newKey;
  });
  if (alreadyQueued) { renderPendingQueueBanner(); return; }
  var cashierName = String((currentCashier && (currentCashier.name || currentCashier.cashierName)) || '').trim();
  var branchName = String(safePayload.branch || posLockedBranch || getActivePosBranch() || '').trim();
  q.push({
    id: 'Q-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
    action: action,
    payload: Object.assign({}, safePayload, {
      cashierName: cashierName || safePayload.cashierName || '',
      branch: branchName || safePayload.branch || ''
    }),
    cashierName: cashierName,
    branch: branchName,
    label: metaLabel || action,
    createdAt: new Date().toISOString()
  });
  savePendingQueue(q);
  renderPendingQueueBanner();
}
var pendingQueueFlushing = false;
async function flushPendingQueue() {
  if (pendingQueueFlushing) return;
  var q = loadPendingQueue();
  if (!q.length) { renderPendingQueueBanner(); return; }
  pendingQueueFlushing = true;
  try {
    setBgBadge('saving', '⏳ Syncing pending...');
    var remaining = [];
    for (var i = 0; i < q.length; i++) {
      var item = q[i];
      try { await callGasApiWithRetry(item.action, item.payload || {}, 1, { allowFallback: false }); }
      catch (e) { remaining.push(item); }
    }
    savePendingQueue(remaining);
    renderPendingQueueBanner();
    if (remaining.length) {
      setBgBadge('saved', '⏳ ' + remaining.length + ' pending — will sync when server is back');
    } else {
      clearSalesReportCaches();
      setBgBadge('saved', 'Pending Synced ✓');
      var reportsView = document.getElementById('viewReports');
      if (reportsView && reportsView.classList.contains('active')) loadSalesReport(true);
    }
  } finally { pendingQueueFlushing = false; }
}
async function autoSyncPendingQueue() {
  if (pendingQueueFlushing) return;
  if (!loadPendingQueue().length) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  try { await flushPendingQueue(); } catch (e) {}
}
window.addEventListener('online', function() { setTimeout(autoSyncPendingQueue, 1500); });
setInterval(function() { autoSyncPendingQueue(); }, 60000);
setTimeout(function() { autoSyncPendingQueue(); }, 6000);
(function() {
  try {
    var css = document.createElement('style');
    css.textContent = '.btn-kot{grid-column:1/-1;width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;color:#0f172a;font-size:12px;font-weight:800;cursor:pointer;}.btn-kot:hover{background:#f1f5f9;}';
    document.head.appendChild(css);
  } catch (e) {}
  var row = document.querySelector('.action-pay-row');
  if (row && !document.getElementById('btnKot')) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'btnKot';
    btn.className = 'btn-kot';
    btn.textContent = '🍳 Print KOT (Kitchen Ticket)';
    btn.addEventListener('click', function() { printKitchenTicket(); });
    row.insertBefore(btn, row.firstChild);
  }
})();
