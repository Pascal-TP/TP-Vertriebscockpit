"use strict";

let crmInitialized = false;

function renderAll() {
  renderDashboard();
  renderCustomers();
  renderAppointments();
  renderActivities();
  renderFollowups();
}

function initializeCRM() {
  if (window.crmCurrentUserProfile) {
    setCurrentUserProfile(window.crmCurrentUserProfile);
  }
  applyRoleToUi();
  radiusSessionReady = true;
  if (crmInitialized) {
    if ($("#view-radius").classList.contains("active")) openRadiusSearch();
    return;
  }
  crmInitialized = true;

  fillOwnerSelects();
  bindEvents();
  bindRadiusSearch();
  bindDuplicateEvents();
  bindHistoryEvents();
  initializeGlobalHistory();
  setupCanvas();
  renderAll();
}

/*
 * Erst nach erfolgreicher Anmeldung und geladener Firestore-Grundstruktur
 * initialisieren. Zu diesem Zeitpunkt steht auch window.crmFirestore bereit.
 */
window.addEventListener("crm-auth-ready", initializeCRM);
