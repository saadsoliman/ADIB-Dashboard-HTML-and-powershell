var DATA_URL = 'dashboard-data.json';
var POLL_INTERVAL_MS = 10000;
var MAX_HISTORY_POINTS = 90;

var startDate = new Date();
var endDate = new Date();
var dashboardData = null;
var trendChart = null;
var liveAllChart = null;
var donutChart = null;
var selectedProcess = null;
var pollInFlight = false;

startDate.setDate(startDate.getDate() - 29);

function fmt(value) {
  return Number(value || 0).toLocaleString();
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function toISO(date) {
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

function parseISODate(value) {
  return new Date(value + 'T00:00:00');
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function(character) {
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[character];
  });
}

function setText(id, value) {
  var element = document.getElementById(id);
  if (element) element.textContent = value;
}

function setHtml(id, value) {
  var element = document.getElementById(id);
  if (element) element.innerHTML = value;
}

function chartOptions() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: {duration: 350},
    interaction: {intersect: false, mode: 'index'},
    plugins: {
      legend: {display: true, labels: {color: '#96B9DD', boxWidth: 10, usePointStyle: true}},
      tooltip: {backgroundColor: '#071426', borderColor: '#173C66', borderWidth: 1}
    },
    scales: {
      x: {ticks: {color: '#5A7FA8', maxTicksLimit: 10}, grid: {color: 'rgba(23,60,102,.35)'}, border: {display: false}},
      y: {beginAtZero: true, ticks: {color: '#5A7FA8'}, grid: {color: 'rgba(23,60,102,.35)'}, border: {display: false}},
      y1: {beginAtZero: true, position: 'right', ticks: {color: '#5A7FA8'}, grid: {drawOnChartArea: false}, border: {display: false}}
    }
  };
}

function makeLineChart(canvasId, labels) {
  var canvas = document.getElementById(canvasId);
  if (!canvas || typeof Chart === 'undefined') return null;
  return new Chart(canvas, {
    type: 'line',
    data: {
      labels: labels || [],
      datasets: [
        {label: 'Queue Items', data: [], borderColor: '#00A7E8', backgroundColor: 'rgba(0,167,232,.10)', fill: true, tension: .3, pointRadius: 1, borderWidth: 2},
        {label: 'Queue Exceptions', data: [], yAxisID: 'y1', borderColor: '#F5A623', backgroundColor: 'transparent', tension: .3, pointRadius: 1, borderWidth: 1.5},
        {label: 'Session Exceptions', data: [], yAxisID: 'y1', borderColor: '#E74C3C', backgroundColor: 'transparent', tension: .3, pointRadius: 1, borderWidth: 1.5}
      ]
    },
    options: chartOptions()
  });
}

function initCharts() {
  liveAllChart = makeLineChart('liveAllTrendChart', []);
  trendChart = makeLineChart('processTrendChart', []);

  var canvas = document.getElementById('donutChart');
  if (canvas && typeof Chart !== 'undefined') {
    donutChart = new Chart(canvas, {
      type: 'doughnut',
      data: {
        labels: ['Queue Items', 'Queue Exceptions', 'Session Exceptions'],
        datasets: [{data: [0, 0, 0], backgroundColor: ['#00A7E8', '#F5A623', '#E74C3C'], borderColor: '#0B1E38', borderWidth: 4}]
      },
      options: {responsive: true, maintainAspectRatio: false, cutout: '72%', plugins: {legend: {display: false}}}
    });
  }
}

function eachDayInRange() {
  var days = [];
  var day = new Date(startDate);
  day.setHours(0, 0, 0, 0);
  var lastDay = new Date(endDate);
  lastDay.setHours(0, 0, 0, 0);
  while (day <= lastDay && days.length < MAX_HISTORY_POINTS) {
    days.push(new Date(day));
    day.setDate(day.getDate() + 1);
  }
  return days;
}

function rowInSelectedRange(row) {
  if (!row.ActivityDate) return false;
  var date = parseISODate(row.ActivityDate);
  return date >= startDate && date <= endDate;
}

function sumRows(rows, predicate, field) {
  return rows.reduce(function(total, row) {
    return total + (predicate(row) ? Number(row[field] || 0) : 0);
  }, 0);
}

function allProcesses() {
  if (!dashboardData) return [];
  var result = dashboardData.processes.map(function(process) {
    return {id: process.ProcessId, name: process.ProcessName};
  });
  var known = {};
  result.forEach(function(process) { known[process.name] = true; });
  dashboardData.queueTransactions.forEach(function(row) {
    if (!known[row.ProcessName]) {
      known[row.ProcessName] = true;
      result.push({id: null, name: row.ProcessName});
    }
  });
  dashboardData.queueExceptions.forEach(function(row) {
    if (!known[row.ProcessName]) {
      known[row.ProcessName] = true;
      result.push({id: null, name: row.ProcessName});
    }
  });
  return result;
}

function getProcessTotals(name) {
  var sessions = dashboardData.sessionDaily;
  var sessionErrors = dashboardData.sessionExceptions;
  var transactions = dashboardData.queueTransactions;
  var queueErrors = dashboardData.queueExceptions;
  return {
    sessions: sumRows(sessions, function(row) {
      return row.ProcessName === name && rowInSelectedRange(row);
    }, 'SessionCount'),
    sessionExceptions: sumRows(sessionErrors, function(row) {
      return row.ProcessName === name && rowInSelectedRange(row);
    }, 'ExceptionCount'),
    transactions: sumRows(transactions, function(row) {
      return row.ProcessName === name && rowInSelectedRange(row);
    }, 'TransactionCount'),
    queueExceptions: sumRows(queueErrors, function(row) {
      return row.ProcessName === name && rowInSelectedRange(row);
    }, 'ExceptionCount')
  };
}

function getTotals(name) {
  var processes = name ? [name] : allProcesses().map(function(process) { return process.name; });
  return processes.reduce(function(total, processName) {
    var current = getProcessTotals(processName);
    total.sessions += current.sessions;
    total.sessionExceptions += current.sessionExceptions;
    total.transactions += current.transactions;
    total.queueExceptions += current.queueExceptions;
    return total;
  }, {sessions: 0, sessionExceptions: 0, transactions: 0, queueExceptions: 0});
}

function getDailySeries(name) {
  var days = eachDayInRange();
  return days.map(function(day) {
    var date = toISO(day);
    var match = function(row) {
      return row.ActivityDate === date && (!name || row.ProcessName === name);
    };
    return {
      label: pad2(day.getMonth() + 1) + '/' + pad2(day.getDate()),
      transactions: sumRows(dashboardData.queueTransactions, match, 'TransactionCount'),
      queueExceptions: sumRows(dashboardData.queueExceptions, match, 'ExceptionCount'),
      sessionExceptions: sumRows(dashboardData.sessionExceptions, match, 'ExceptionCount')
    };
  });
}

function updateLineChart(chart, series) {
  if (!chart) return;
  chart.data.labels = series.map(function(item) { return item.label; });
  chart.data.datasets[0].data = series.map(function(item) { return item.transactions; });
  chart.data.datasets[1].data = series.map(function(item) { return item.queueExceptions; });
  chart.data.datasets[2].data = series.map(function(item) { return item.sessionExceptions; });
  chart.update();
}

function renderKpis() {
  var totals = getTotals();
  setText('kpiBizExc', fmt(totals.queueExceptions));
  setText('kpiSysExc', fmt(totals.sessionExceptions));
  setText('kpiTotalTx', fmt(totals.transactions));
  setText('rangeDays', eachDayInRange().length);
  setText('txDurationBadge', eachDayInRange().length + ' days');
  setText('liveTx', fmt(totals.transactions));
  setText('liveBiz', fmt(totals.queueExceptions));
  setText('liveSys', fmt(totals.sessionExceptions));
  setText('liveUpdated', 'Data as of ' + new Date(dashboardData.generatedAt).toLocaleTimeString());
}

function renderProcessWidgets() {
  var html = allProcesses().map(function(process) {
    var totals = getProcessTotals(process.name);
    var active = selectedProcess === process.name ? ' active' : '';
    return '<div class="pp-card' + active + '" data-process="' + escapeHtml(process.name) + '">' +
      '<div class="pp-name">' + escapeHtml(process.name) + '</div>' +
      '<div class="pp-metrics">' +
      '<div class="pp-metric tx"><div class="pp-metric-lbl">Queue Items</div><div class="pp-metric-val">' + fmt(totals.transactions) + '</div></div>' +
      '<div class="pp-metric biz"><div class="pp-metric-lbl">Queue Exc</div><div class="pp-metric-val">' + fmt(totals.queueExceptions) + '</div></div>' +
      '<div class="pp-metric sys"><div class="pp-metric-lbl">Session Exc</div><div class="pp-metric-val">' + fmt(totals.sessionExceptions) + '</div></div>' +
      '</div></div>';
  }).join('');
  setHtml('perProcessGrid', html || '<div class="data-empty">No process-type P entries were returned.</div>');
}

function renderProcessTable() {
  var html = allProcesses().map(function(process) {
    var totals = getProcessTotals(process.name);
    return '<tr><td class="proc-name">' + escapeHtml(process.name) + '</td>' +
      '<td class="right biz-exc">' + fmt(totals.queueExceptions) + '</td>' +
      '<td class="right sys-exc">' + fmt(totals.sessionExceptions) + '</td>' +
      '<td class="right tx">' + fmt(totals.transactions) + '</td></tr>';
  }).join('');
  setHtml('procTableBody', html || '<tr><td colspan="4" class="data-empty">No process data.</td></tr>');
}

function renderTotalTable() {
  var html = allProcesses().map(function(process) {
    var totals = getProcessTotals(process.name);
    return '<tr><td class="proc-name">' + escapeHtml(process.name) + '</td>' +
      '<td class="right tx-count">' + fmt(totals.transactions) + '</td>' +
      '<td class="right">' + fmt(totals.queueExceptions) + '</td>' +
      '<td class="right">' + fmt(totals.sessionExceptions) + '</td>' +
      '<td class="right">' + fmt(totals.sessions) + '</td></tr>';
  }).join('');
  var totals = getTotals();
  setHtml('totalTableBody', html || '<tr><td colspan="5" class="data-empty">No process data.</td></tr>');
  setHtml('totalTableFoot', '<tr><td class="total-label">Total</td><td class="right tx-count">' + fmt(totals.transactions) +
    '</td><td class="right">' + fmt(totals.queueExceptions) + '</td><td class="right">' + fmt(totals.sessionExceptions) +
    '</td><td class="right">' + fmt(totals.sessions) + '</td></tr>');
}

function renderResources() {
  var resources = dashboardData.resources;
  var statusCounts = {};
  resources.forEach(function(resource) {
    var status = resource.DisplayStatus || ('Unknown (' + resource.StatusId + ')');
    statusCounts[status] = (statusCounts[status] || 0) + 1;
  });
  var summary = Object.keys(statusCounts).sort().map(function(status) {
    return '<span class="resource-status-summary">' + escapeHtml(status) + ': <b>' + fmt(statusCounts[status]) + '</b></span>';
  }).join('');
  setHtml('resourceStatusSummary', summary || '<span class="data-empty">No resources returned.</span>');

  var html = resources.map(function(resource) {
    var status = resource.DisplayStatus || ('Unknown status ' + resource.StatusId);
    var updated = resource.LastUpdated ? new Date(resource.LastUpdated).toLocaleString() : 'No update timestamp';
    return '<div class="resource-row"><span class="res-status unknown"></span><div>' +
      '<div class="res-name">' + escapeHtml(resource.ResourceName) + '</div>' +
      '<div class="res-meta">Status ID ' + escapeHtml(resource.StatusId) + ' · Updated ' + escapeHtml(updated) + '</div></div>' +
      '<span class="res-badge unknown">' + escapeHtml(status) + '</span>' +
      '<div class="res-count"><b>' + fmt(resource.ProcessesRunning) + '</b><br>running</div></div>';
  }).join('');
  setHtml('resourceList', html || '<div class="data-empty">No resources returned.</div>');
  setText('resourceCountBadge', resources.length + ' resources');
}

function renderOpenSessions() {
  var sessions = dashboardData.activeSessions;
  var html = sessions.map(function(session) {
    var lastUpdated = session.LastUpdated ? new Date(session.LastUpdated) : null;
    var status = session.Status || ('Status ' + session.StatusId);
    var time = lastUpdated ? lastUpdated.toLocaleTimeString() : 'Unknown update time';
    return '<div class="alert-row sev-low">' +
      '<div class="alert-time">' + escapeHtml(time) + '</div><div class="alert-body">' +
      '<div class="alert-proc">' + escapeHtml(session.ProcessName) + '</div>' +
      '<div class="alert-msg">No end time recorded · ' + escapeHtml(status) + '</div></div>' +
      '<div class="alert-sev low">open</div></div>';
  }).join('');
  setHtml('alertFeed', html || '<div class="data-empty">No sessions without an end time.</div>');
  setText('alertCountBadge', sessions.length + ' open records');
}

function renderUnsupportedPanels() {
  setHtml('paretoList', '<div class="data-empty">Root-cause categories are not mapped to the aggregated database fields.</div>');
  setText('paretoBadge', 'Not mapped');
  setText('paretoTotal', 'N/A');
  setText('paretoCoverage', 'N/A');
  setHtml('slaTableBody', '<tr><td colspan="2" class="data-empty">SLA targets are not available in the selected database sources.</td></tr>');
  setText('slaAvgBadge', 'Not mapped');
  setHtml('ageingList', '<div class="data-empty">Queue ageing requires item-level timestamps; this poller returns aggregates only.</div>');
  setHtml('heatTable', '<tbody><tr><td class="data-empty">Heat-map data is not included in the selected database queries.</td></tr></tbody>');
}

function renderCharts() {
  var allSeries = getDailySeries(null);
  updateLineChart(liveAllChart, allSeries);

  var processName = selectedProcess || (allProcesses()[0] && allProcesses()[0].name);
  setText('chartProcessBadge', processName || 'No process');
  updateLineChart(trendChart, processName ? getDailySeries(processName) : []);

  var totals = getTotals(selectedProcess);
  if (donutChart) {
    donutChart.data.datasets[0].data = [totals.transactions, totals.queueExceptions, totals.sessionExceptions];
    donutChart.update();
  }
  setText('donutScopeBadge', selectedProcess || 'All Processes');
  setText('donutCenterVal', fmt(totals.transactions));
  setText('legendTx', fmt(totals.transactions));
  setText('legendBiz', fmt(totals.queueExceptions));
  setText('legendSys', fmt(totals.sessionExceptions));
}

function renderDashboard() {
  renderKpis();
  renderProcessWidgets();
  renderProcessTable();
  renderTotalTable();
  renderResources();
  renderOpenSessions();
  renderUnsupportedPanels();
  renderCharts();
}

function setConnectionStatus(message, isError) {
  var status = document.getElementById('dataStatus');
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('error', Boolean(isError));
}

async function pollDashboardData() {
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    var response = await fetch(DATA_URL + '?_=' + Date.now(), {cache: 'no-store'});
    if (!response.ok) throw new Error('Data file request failed (' + response.status + ').');
    var payload = await response.json();
    if (!payload || !payload.generatedAt || !Array.isArray(payload.processes) ||
        !Array.isArray(payload.sessionDaily) || !Array.isArray(payload.queueTransactions) ||
        !Array.isArray(payload.resources)) {
      throw new Error('The data file is missing required dashboard fields.');
    }
    dashboardData = payload;
    renderDashboard();
    var generatedAt = new Date(payload.generatedAt);
    var stale = Date.now() - generatedAt.getTime() > POLL_INTERVAL_MS * 3;
    setConnectionStatus((stale ? 'Stale snapshot · ' : 'Database snapshot · ') + generatedAt.toLocaleTimeString(), stale);
  } catch (error) {
    console.error('Dashboard data refresh failed:', error);
    setConnectionStatus('Data unavailable · ' + error.message, true);
  } finally {
    pollInFlight = false;
  }
}

function applyDateRange() {
  var start = document.getElementById('startDate');
  var end = document.getElementById('endDate');
  if (start && start.value) startDate = parseISODate(start.value);
  if (end && end.value) endDate = parseISODate(end.value);
  if (endDate < startDate) {
    endDate = new Date(startDate);
    if (end) end.value = toISO(endDate);
  }
  if (dashboardData) renderDashboard();
}

document.addEventListener('DOMContentLoaded', function() {
  var today = new Date();
  endDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  startDate = new Date(endDate);
  startDate.setDate(startDate.getDate() - 29);
  var start = document.getElementById('startDate');
  var end = document.getElementById('endDate');
  if (start) start.value = toISO(startDate);
  if (end) end.value = toISO(endDate);

  initCharts();
  document.querySelectorAll('.preset-btn').forEach(function(button) {
    button.addEventListener('click', function() {
      document.querySelectorAll('.preset-btn').forEach(function(item) { item.classList.remove('active'); });
      button.classList.add('active');
      var now = new Date();
      endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      startDate = new Date(endDate);
      startDate.setDate(endDate.getDate() - Number(button.getAttribute('data-preset')) + 1);
      if (start) start.value = toISO(startDate);
      if (end) end.value = toISO(endDate);
      if (dashboardData) renderDashboard();
    });
  });
  if (start) start.addEventListener('change', applyDateRange);
  if (end) end.addEventListener('change', applyDateRange);

  var processGrid = document.getElementById('perProcessGrid');
  if (processGrid) {
    processGrid.addEventListener('click', function(event) {
      var card = event.target.closest('.pp-card');
      if (!card) return;
      selectedProcess = selectedProcess === card.getAttribute('data-process') ? null : card.getAttribute('data-process');
      renderDashboard();
    });
  }

  pollDashboardData();
  window.setInterval(pollDashboardData, POLL_INTERVAL_MS);
});
