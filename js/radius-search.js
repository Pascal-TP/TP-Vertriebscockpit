"use strict";

const radiusPageSize = 50;
const radiusCollator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });
const radiusDistanceFormat = new Intl.NumberFormat("de-DE", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const radiusStatusClasses = new Map([
  ["Bestandskunde", "radius-existing"],
  ["Altkunde", "radius-former"],
  ["Interessent", "radius-lead"],
  ["Kaltakquise", "radius-cold"],
]);
let radiusZipIndex = null;
let radiusZipRequest = null;
let radiusHasSearched = false;
let radiusPageNumber = 0;
let radiusResult = null;
let radiusSessionReady = false;

// Reuse the same customer scope as the existing customer list. Firestore rules
// and the existing state bridge determine which records reach this browser.
function radiusEligibleCustomers() {
  if (!radiusSessionReady || currentUserProfile?.active === false ||
      !["admin", "user"].includes(currentUserProfile?.role)) return [];
  return data.customers.filter((customer) => customer.archived !== true);
}

function radiusNormalizeZip(value) {
  const zip = String(value ?? "").trim();
  return /^[0-9]{4,5}$/.test(zip) ? zip.padStart(5, "0") : "";
}

function radiusParseKm(value) {
  const input = String(value).trim();
  if (!/^(?:[0-9]+(?:[.,][0-9]+)?|[.,][0-9]+)$/.test(input)) return NaN;
  const km = Number(input.replace(",", "."));
  return Number.isFinite(km) && km > 0 ? km : NaN;
}

function radiusLookup(index, zip) {
  const point = index?.[zip];
  return Array.isArray(point) && Number.isFinite(point[0]) &&
    Number.isFinite(point[1]) && Math.abs(point[0]) <= 90 &&
    Math.abs(point[1]) <= 180 ? point : null;
}

function radiusDistanceKm(a, b) {
  const rad = Math.PI / 180;
  const halfLatitude = Math.sin((b[0] - a[0]) * rad / 2);
  const halfLongitude = Math.sin((b[1] - a[1]) * rad / 2);
  const haversine = halfLatitude ** 2 +
    Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * halfLongitude ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

function radiusFindCustomers(customers, index, origin, km, filters) {
  const rows = [];
  const distances = new Map();
  let skipped = 0;
  for (const customer of customers) {
    if (!filters.types.has(customer.type) ||
        (filters.group && customer.customerGroup !== filters.group) ||
        (filters.owner && customer.owner !== filters.owner)) continue;

    const zip = radiusNormalizeZip(customer.zip);
    const point = radiusLookup(index, zip);
    if (!point) {
      skipped++;
      continue;
    }

    if (!distances.has(zip)) distances.set(zip, radiusDistanceKm(origin, point));
    const distance = distances.get(zip);
    if (distance <= km) rows.push({ customer, zip, point, distance });
  }
  return { rows, skipped };
}

function radiusSortRows(rows, sort) {
  const byName = (a, b) => radiusCollator.compare(a.customer.name || "", b.customer.name || "");
  const byDistance = (a, b) => a.distance - b.distance;
  const byRevenue = (a, b) => (Number(a.customer.revenue) || 0) - (Number(b.customer.revenue) || 0);
  const comparators = {
    distance: byDistance,
    "distance-desc": (a, b) => byDistance(b, a),
    name: byName,
    "name-desc": (a, b) => byName(b, a),
    revenue: (a, b) => byRevenue(b, a),
    "revenue-asc": byRevenue,
  };
  return [...rows].sort((a, b) => comparators[sort](a, b) || byName(a, b) ||
    byDistance(a, b) || radiusCollator.compare(a.customer.id, b.customer.id));
}

function radiusElement(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function radiusAddress(customer) {
  return [customer.street, [radiusNormalizeZip(customer.zip) || customer.zip, customer.city]
    .filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

function radiusReplaceOptions(select, options, placeholder) {
  const selected = select.value;
  const items = [new Option(placeholder, ""), ...options.map(([value, name]) => new Option(name, value))];
  select.replaceChildren(...items);
  select.value = items.some((option) => option.value === selected) ? selected : "";
}

function radiusRefreshCustomerPicker() {
  const query = $("#radiusCustomerQuery").value.trim().toLocaleLowerCase("de");
  const select = $("#radiusCustomer");
  const customers = radiusEligibleCustomers()
    .filter((customer) => customer.id === select.value || [customer.name, customer.customerNumber,
      customer.city, customer.zip, radiusNormalizeZip(customer.zip), customer.street]
      .join(" ").toLocaleLowerCase("de").includes(query))
    .sort((a, b) => radiusCollator.compare(a.name || "", b.name || ""));
  radiusReplaceOptions(select, customers.map((customer) => [
    customer.id,
    [customer.name || "Unbenannter Kunde", customer.customerNumber, radiusAddress(customer)]
      .filter(Boolean).join(" · "),
  ]), customers.length ? "Bitte auswählen" : "Keine passenden Kunden");
}

function radiusRefreshFilters() {
  const customers = radiusEligibleCustomers();
  const groups = [...new Set([...customerGroups, ...customers.map((c) => c.customerGroup).filter(Boolean)])]
    .sort(radiusCollator.compare);
  radiusReplaceOptions($("#radiusGroup"), groups.map((group) => [group, group]), "Alle Kundengruppen");
  $("#radiusOwnerField").hidden = !isAdmin();
  const allowedOwners = isAdmin() ? owners : [];
  radiusReplaceOptions($("#radiusOwner"), allowedOwners.map((owner) => [owner, owner]), "Alle Vertriebsmitarbeiter");
  if ($("#radiusOriginMode").value === "customer") radiusRefreshCustomerPicker();
}

function radiusOriginInput() {
  const useCustomer = $("#radiusOriginMode").value === "customer";
  const customer = useCustomer
    ? radiusEligibleCustomers().find((record) => record.id === $("#radiusCustomer").value)
    : null;
  const rawZip = useCustomer ? customer?.zip : $("#radiusZip").value;
  return { useCustomer, customer, rawZip, zip: radiusNormalizeZip(rawZip) };
}

function radiusDescribeOrigin(input) {
  const point = radiusLookup(radiusZipIndex, input.zip);
  const customerText = input.customer
    ? [input.customer.name, radiusAddress(input.customer)].filter(Boolean).join(" · ")
    : "";
  const zipText = point ? `${input.zip} · ${point[2].join(", ")}` : "";
  const invalid = radiusZipIndex && (input.customer || input.rawZip)
    ? "Keine gültige, bekannte deutsche Postleitzahl." : "";
  $("#radiusOriginInfo").textContent = [customerText, zipText || invalid].filter(Boolean).join(" — ");
}

function radiusClearResults() {
  radiusResult = null;
  $("#radiusResults").hidden = true;
  $("#radiusRows").replaceChildren();
  $("#radiusMapPanel").hidden = true;
  unmountRadiusMap();
}

function radiusRunSearch() {
  const input = radiusOriginInput();
  radiusDescribeOrigin(input);
  if (!radiusZipIndex || !radiusHasSearched || !radiusSessionReady) return;

  const origin = radiusLookup(radiusZipIndex, input.zip);
  const km = radiusParseKm($("#radiusKm").value);
  let error = "";
  if (input.useCustomer && !input.customer) error = "Bitte wählen Sie einen Kunden aus.";
  else if (!input.zip) error = "Bitte geben Sie eine gültige deutsche Postleitzahl ein oder prüfen Sie die Kundenanschrift.";
  else if (!origin) error = `Die Postleitzahl ${input.zip} ist in der PLZ-Datenbank nicht vorhanden.`;
  else if (!Number.isFinite(km)) error = "Bitte geben Sie einen positiven Suchradius in km ein.";
  $("#radiusStatus").textContent = error;
  if (error) {
    radiusClearResults();
    return;
  }

  const filters = {
    types: new Set($$('input[name="radiusType"]:checked').map((input) => input.value)),
    group: $("#radiusGroup").value,
    owner: isAdmin() ? $("#radiusOwner").value : "",
  };
  radiusResult = {
    ...radiusFindCustomers(radiusEligibleCustomers(), radiusZipIndex, origin, km, filters),
    origin, zip: input.zip, km,
    originLabel: input.customer?.name ? `${input.customer.name} · ${input.zip}` : input.zip,
    followups: new Map(),
  };
  for (const item of data.followups) {
    if (item.status === "Erledigt") continue;
    radiusResult.followups.set(item.customerId, (radiusResult.followups.get(item.customerId) || 0) + 1);
  }
  radiusRenderTable();
  renderRadiusMap(radiusResult);
}

function radiusCreateActions(customer) {
  const actions = radiusElement("div", undefined, "radius-row-actions");
  for (const [label, action] of [["Kundenkartei", "detail"], ["Google Maps", "maps"]]) {
    const button = radiusElement("button", label, "secondary-button");
    button.type = "button";
    button.onclick = () => {
      if (!radiusEligibleCustomers().some((record) => record.id === customer.id)) return;
      if (action === "maps") {
        openMaps(customer.id);
        return;
      }
      showView("customers");
      $("#radiusReturn").hidden = false;
      renderCustomerDetail(customer.id);
      $("#customerDetail").scrollIntoView({ block: "start" });
    };
    actions.append(button);
  }
  return actions;
}

function radiusRenderTable() {
  const result = radiusResult;
  if (!result) return;
  const { rows, skipped, followups } = result;
  result.sorted = radiusSortRows(rows, $("#radiusSort").value);
  const count = rows.length;
  const pages = Math.max(1, Math.ceil(count / radiusPageSize));
  radiusPageNumber = Math.min(radiusPageNumber, pages - 1);
  const from = radiusPageNumber * radiusPageSize;
  const nodes = result.sorted.slice(from, from + radiusPageSize).map((row) => {
    const { customer, zip, distance } = row;
    const values = [radiusDistanceFormat.format(distance), customer.customerNumber, customer.name,
      customer.type, customer.customerGroup, customer.street, zip, customer.city,
      formatRevenue(customer.revenue), formatDate(customer.revenueAsOf),
      customer.owner, followups.get(customer.id) || 0];

    const tr = radiusElement("tr");
    values.forEach((value) => tr.append(radiusElement("td", value ?? "–")));
    const actions = radiusElement("td");
    actions.append(radiusCreateActions(customer));
    tr.append(actions);
    return tr;
  });
  if (!nodes.length) {
    const empty = radiusElement("tr");
    const cell = radiusElement("td", "Keine Kunden im gewählten Umkreis und mit diesen Filtern.");
    cell.colSpan = 13;
    empty.append(cell);
    nodes.push(empty);
  }

  $("#radiusRows").replaceChildren(...nodes);
  $("#radiusCount").textContent = count === 1 ? "1 Kunde gefunden" : `${count.toLocaleString("de-DE")} Kunden gefunden`;
  $("#radiusSkipped").textContent = `${skipped.toLocaleString("de-DE")} wegen fehlender, ungültiger oder unbekannter PLZ nicht berücksichtigt.`;
  $("#radiusResults").hidden = false;
  $("#radiusExport").disabled = count === 0;
  $("#radiusPaging").hidden = pages <= 1;
  $("#radiusPage").textContent = `${from + 1}–${Math.min(from + radiusPageSize, count)} von ${count}`;
  $("#radiusPrevious").disabled = radiusPageNumber === 0;
  $("#radiusNext").disabled = radiusPageNumber >= pages - 1;
}

function radiusExportCell(value) {
  const text = Array.isArray(value) ? value.join(", ") : value;
  // Neutralize text that spreadsheet software might evaluate as a formula.
  return typeof text === "string" && (/^[\s\uFEFF]*[=+@-]/u.test(text) || /^[\t\r\n]/.test(text))
    ? "'" + text : text;
}

function radiusExportResults() {
  if (!radiusSessionReady || !radiusResult?.sorted.length) return;
  const { sorted, zip: originZip, km, followups } = radiusResult;
  const headers = ["Luftlinienentfernung (km)", "Ausgangspostleitzahl", "Suchradius (km)",
    ...exportCustomerHeaders.map(([label]) => label), "Offene Wiedervorlagen"];
  const values = customerExportRows(sorted.map((row) => row.customer));
  const rows = sorted.map(({ customer, zip, distance }, index) => {
    const customerValues = values[index].map(radiusExportCell);
    customerValues[exportCustomerHeaders.findIndex(([, field]) => field === "zip")] = zip;
    if (Number.isFinite(Number(customer.revenue)) && customer.revenue !== "" && customer.revenue != null) {
      customerValues[exportCustomerHeaders.findIndex(([, field]) => field === "revenue")] =
        Number(customer.revenue).toFixed(2).replace(".", ",");
    }
    return [distance.toFixed(1).replace(".", ","), originZip, String(km).replace(".", ","),
      ...customerValues, followups.get(customer.id) || 0];
  });
  downloadCsvFile(`umkreissuche-${exportFileDate()}.csv`, headers, rows);
}

async function radiusLoadZipIndex() {
  if (radiusZipIndex) return true;
  $("#radiusStatus").textContent = "PLZ-Datenbank wird geladen …";
  if (!radiusZipRequest) {
    radiusZipRequest = fetch("data/postleitzahlen.json")
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((index) => {
        if (!index || typeof index !== "object" || Array.isArray(index) || !Object.keys(index).length) {
          throw new Error("Leere oder ungültige PLZ-Datenbank");
        }
        radiusZipIndex = index;
      })
      .finally(() => { radiusZipRequest = null; });
  }
  try {
    await radiusZipRequest;
    $("#radiusStatus").textContent = "";
    return true;
  } catch (error) {
    $("#radiusStatus").textContent = "Die PLZ-Datenbank konnte nicht geladen werden. Bitte erneut auf „Umkreis suchen“ klicken.";
    console.error("PLZ-Datenbank konnte nicht geladen werden", error);
    return false;
  }
}

async function openRadiusSearch() {
  if (!radiusSessionReady) return;
  radiusRefreshFilters();
  if (await radiusLoadZipIndex() && $("#view-radius").classList.contains("active")) {
    radiusRunSearch();
  }
}

function bindRadiusSearch() {
  const form = $("#radiusForm");
  const run = () => {
    radiusPageNumber = 0;
    radiusRunSearch();
  };
  const submit = async () => {
    radiusHasSearched = true;
    if (await radiusLoadZipIndex() && $("#view-radius").classList.contains("active")) run();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    submit();
  };
  form.onchange = (event) => {
    if (event.target.matches('[name="radiusType"], #radiusGroup, #radiusOwner, #radiusKm, #radiusZip')) run();
  };
  $("#radiusZip").oninput = () => {
    radiusDescribeOrigin(radiusOriginInput());
    if (radiusHasSearched) run();
  };
  $("#radiusKm").oninput = run;
  $("#radiusOriginMode").onchange = () => {
    const useCustomer = $("#radiusOriginMode").value === "customer";
    $("#radiusZipFields").hidden = useCustomer;
    $("#radiusCustomerFields").hidden = !useCustomer;
    if (useCustomer) radiusRefreshCustomerPicker();
    run();
  };
  $("#radiusCustomerQuery").oninput = radiusRefreshCustomerPicker;
  $("#radiusCustomer").onchange = run;
  $$("[data-radius-km]").forEach((button) => {
    button.onclick = () => {
      $("#radiusKm").value = button.dataset.radiusKm;
      submit();
    };
  });
  $("#radiusSort").onchange = () => {
    radiusPageNumber = 0;
    radiusRenderTable();
  };
  $("#radiusPrevious").onclick = () => { radiusPageNumber--; radiusRenderTable(); };
  $("#radiusNext").onclick = () => { radiusPageNumber++; radiusRenderTable(); };
  $("#radiusReturn").onclick = () => showView("radius");
  $("#radiusExport").onclick = radiusExportResults;
  window.addEventListener("crm-data-updated", (event) => {
    if (!$("#view-radius").classList.contains("active")) return;
    if (!["customers", "employees", "followups"].includes(event.detail.collectionName)) return;
    if (event.detail.collectionName !== "followups") radiusRefreshFilters();
    radiusRunSearch();
  });
  window.addEventListener("crm-auth-cleared", () => {
    radiusSessionReady = false;
    radiusHasSearched = false;
    radiusPageNumber = 0;
    form.reset();
    $("#radiusSort").selectedIndex = 0;
    $("#radiusCustomer").replaceChildren();
    $("#radiusOwner").replaceChildren();
    $("#radiusOriginInfo").textContent = "";
    $("#radiusStatus").textContent = "";
    $("#radiusZipFields").hidden = false;
    $("#radiusCustomerFields").hidden = true;
    $("#radiusReturn").hidden = true;
    radiusClearResults();
  });
}
