"use strict";

const radiusTileUrl = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const radiusAttribution = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">Kartenfehler melden</a>';
const radiusGermanyBounds = [[47, 5], [56, 16]];
let radiusMapAssets = null;
let radiusMap = null;
let radiusMapOverlays = null;
let radiusMapViewportKey = "";
let radiusMapRequest = 0;
let radiusTileTimer = null;
let radiusTileMessage = "";

function radiusLoadMapAssets() {
  if (!radiusMapAssets) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "vendor/leaflet/leaflet.css";
    const script = document.createElement("script");
    script.src = "vendor/leaflet/leaflet.js";
    radiusMapAssets = Promise.all([css, script].map((element) => new Promise((resolve, reject) => {
      element.onload = resolve;
      element.onerror = reject;
      document.head.append(element);
    }))).then(() => {
      if (!window.L) throw new Error("Leaflet fehlt");
      return window.L;
    }).catch((error) => {
      css.remove();
      script.remove();
      radiusMapAssets = null;
      throw error;
    });
  }
  return radiusMapAssets;
}

function radiusGroupMarkers(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.point[0]},${row.point[1]}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function radiusBuildPopup(rows, result) {
  const popup = radiusElement("div", undefined, "radius-popup");
  const content = radiusElement("div");
  function showCustomer({ customer, distance }) {
    const fields = [
      ["Kundennummer", customer.customerNumber],
      ["Kundenstatus", customer.type],
      ["Kundengruppe", customer.customerGroup],
      ["Anschrift", radiusAddress(customer)],
      ["Luftlinie (ca.)", `${radiusDistanceFormat.format(distance)} km`],
      ["Umsatz", formatRevenue(customer.revenue)],
      ["Vertriebsmitarbeiter", customer.owner],
      ["Offene Wiedervorlagen", result.followups.get(customer.id) || 0],
    ];
    const details = radiusElement("dl");
    fields.forEach(([label, value]) => details.append(
      radiusElement("dt", label),
      radiusElement("dd", value === 0 ? 0 : value || "–"),
    ));
    content.replaceChildren(
      radiusElement("strong", customer.name || "Unbenannter Kunde"),
      details,
      radiusCreateActions(customer),
    );
  }
  if (rows.length > 1) {
    const points = [...new Set(rows.map(({ zip }) => zip))].join(", ");
    const label = radiusElement("label", `${rows.length} Kunden · PLZ ${points}`);
    const select = radiusElement("select");
    const sorted = radiusSortRows(rows, "name");
    for (const [index, { customer }] of sorted.entries()) {
      select.add(new Option([customer.name || "Unbenannter Kunde", customer.customerNumber, customer.street]
        .filter(Boolean).join(" · "), index));
    }
    select.onchange = () => showCustomer(sorted[Number(select.value)]);
    label.append(select);
    popup.append(label);
    showCustomer(sorted[0]);
  } else {
    showCustomer(rows[0]);
  }
  popup.append(content);
  return popup;
}

function radiusMapStatus() {
  const largeRadius = radiusResult?.km > 2000
    ? "Der Suchradius reicht über die dargestellte Deutschlandkarte hinaus." : "";
  $("#radiusMapStatus").textContent = [radiusTileMessage, largeRadius].filter(Boolean).join(" ");
}

function radiusInitializeMap(L) {
  radiusMap = L.map("radiusMap", {
    maxZoom: 19,
    scrollWheelZoom: false,
    // Leaflet's animated zoom can finish after the view has been removed.
    zoomAnimation: false,
  });
  radiusMap.attributionControl.setPrefix(false);
  radiusMap.attributionControl.addAttribution(radiusAttribution);
  L.control.scale({ imperial: false }).addTo(radiusMap);
  const tiles = L.tileLayer(radiusTileUrl, {
    maxZoom: 19,
    updateWhenIdle: true,
    referrerPolicy: "strict-origin-when-cross-origin",
  });
  const tileError = "Kartenhintergrund teilweise oder vollständig nicht verfügbar. Suche, Ergebnisliste und CSV bleiben nutzbar.";
  let tileFailed = false;
  tiles.on("loading", () => {
    tileFailed = false;
    clearTimeout(radiusTileTimer);
    radiusTileTimer = setTimeout(() => {
      radiusTileMessage = tileError;
      radiusMapStatus();
    }, 8000);
  });
  tiles.on("tileerror", () => {
    tileFailed = true;
    radiusTileMessage = tileError;
    radiusMapStatus();
  });
  tiles.on("load", () => {
    clearTimeout(radiusTileTimer);
    radiusTileMessage = tileFailed ? tileError : "";
    radiusMapStatus();
  });
  tiles.addTo(radiusMap);
  radiusMapOverlays = L.layerGroup().addTo(radiusMap);
}

async function renderRadiusMap(result) {
  const request = ++radiusMapRequest;
  $("#radiusMapPanel").hidden = false;
  $("#radiusMap").hidden = false;
  if (!radiusMap) $("#radiusMapStatus").textContent = "Karte wird geladen …";
  try {
    const L = await radiusLoadMapAssets();
    if (request !== radiusMapRequest || !$("#view-radius").classList.contains("active")) return;
    if (!radiusMap) radiusInitializeMap(L);
    radiusMapOverlays.clearLayers();
    radiusMap.closePopup();
    const origin = result.origin.slice(0, 2);
    const groups = radiusGroupMarkers(result.rows);
    const key = `${origin.join(",")}/${result.km}`;
    radiusMap.invalidateSize({ pan: false, debounceMoveend: true });
    if (key !== radiusMapViewportKey) {
      const angularRadius = result.km / 6371;
      const latOffset = angularRadius * 180 / Math.PI;
      const lonOffset = result.km <= 2000
        ? Math.asin(Math.sin(angularRadius) / Math.cos(origin[0] * Math.PI / 180)) * 180 / Math.PI
        : 0;
      const bounds = result.km <= 2000
        ? L.latLngBounds([origin[0] - latOffset, origin[1] - lonOffset],
          [origin[0] + latOffset, origin[1] + lonOffset])
        : L.latLngBounds(radiusGermanyBounds);
      for (const rows of groups.values()) bounds.extend(rows[0].point.slice(0, 2));
      radiusMap.fitBounds(bounds, { padding: [26, 26], maxZoom: 13, animate: false });
      radiusMapViewportKey = key;
    }
    if (result.km <= 2000) {
      L.circle(origin, { radius: result.km * 1000, color: "#1d6f9f", weight: 2, fillOpacity: 0.1, interactive: false })
        .addTo(radiusMapOverlays);
    }
    L.circleMarker(origin, {
      radius: 15, weight: 3, color: "#12354a", fillOpacity: 0, interactive: false,
    }).addTo(radiusMapOverlays);

    if (!groups.has(origin.join(","))) {
      const label = `Ausgangspunkt · ${result.originLabel}`;
      const marker = L.marker(origin, {
        icon: L.divIcon({ className: "radius-pin radius-origin", iconSize: [21, 21] }),
        title: label,
      }).addTo(radiusMapOverlays).bindPopup(radiusElement("strong", label));
      marker.getElement().setAttribute("aria-label", label);
    }

    for (const rows of groups.values()) {
      const [lat, lng] = rows[0].point;
      const types = new Set(rows.map(({ customer }) => customer.type));
      const color = types.size === 1 ? radiusStatusClasses.get(rows[0].customer.type) : "radius-mixed";
      const label = rows.length > 1 ? `${rows.length} Kunden · PLZ ${rows[0].zip}` : rows[0].customer.name || "Kunde";
      const sameAsOrigin = lat === origin[0] && lng === origin[1];
      const title = sameAsOrigin ? `Ausgangspunkt · ${label}` : label;
      const size = rows.length > 1 ? 30 : 20;
      const marker = L.marker([lat, lng], {
        icon: L.divIcon({
          className: `radius-pin ${color}${sameAsOrigin ? " radius-pin-at-origin" : ""}`,
          html: rows.length > 1 ? String(rows.length) : "",
          iconSize: [size, size],
        }),
        title,
      }).addTo(radiusMapOverlays).bindPopup(() => {
        const popup = radiusBuildPopup(rows, result);
        if (sameAsOrigin) popup.prepend(radiusElement("p", `Ausgangspunkt · ${result.originLabel}`));
        return popup;
      }, { maxWidth: 315, minWidth: 205, maxHeight: 260 });
      marker.getElement().setAttribute("aria-label", title);
    }

    radiusMapStatus();
  } catch (error) {
    if (request !== radiusMapRequest) return;
    unmountRadiusMap();
    $("#radiusMap").hidden = true;
    $("#radiusMapStatus").textContent = "Die Karte konnte nicht geladen werden. Suche, Ergebnisliste und CSV bleiben nutzbar.";
    console.error("Umkreiskarte konnte nicht geladen werden", error);
  }
}

function unmountRadiusMap() {
  radiusMapRequest++;
  clearTimeout(radiusTileTimer);
  radiusMap?.remove();
  radiusMap = null;
  radiusMapOverlays = null;
  radiusMapViewportKey = "";
  radiusTileMessage = "";
}
