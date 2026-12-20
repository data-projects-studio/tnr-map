"use strict";

const data = window.TNR_DATA;
const byId = id => document.getElementById(id);
const steps = data.events;
const timeline = byId("timeline-step");
const previous = byId("previous-event");
const next = byId("next-event");
const eventsLayer = byId("events-layer");
const peopleLayer = byId("people-layer");
const historicLayer = byId("historic-layer");
const modernLayer = byId("modern-layer");
const opacity = byId("opacity");
const tileStatus = byId("tile-status");
const osmCredit = byId("osm-credit");
const canLoadModern = ["http:", "https:"].includes(window.location.protocol);

modernLayer.disabled = !canLoadModern;
modernLayer.checked = canLoadModern;
if (!canLoadModern) {
  opacity.value = "100";
  byId("opacity-value").value = "100%";
  tileStatus.textContent = "Для современной подложки нужно открыть карту через сайт.";
  tileStatus.hidden = false;
}
const eventList = byId("event-list");
const peopleList = byId("people-list");
const markers = byId("markers");
const card = byId("card");
let stepIndex = 0;
let selected = null;
let launcher = null;
let markerViews = [];

const map = new TuvaMap({
  container: byId("map"),
  canvas: byId("map-canvas"),
  data,
  showModern: modernLayer.checked,
  opacity: Number(opacity.value) / 100,
  onDraw: positionMarkers,
  onRegionClick: () => {
    const step = steps[stepIndex];
    if (eventsLayer.checked && !step.point) showItem(step, byId("map-canvas"));
  },
  onTilesUnavailable: (unavailable, visible) => {
    osmCredit.hidden = !visible;
    tileStatus.textContent = "Современная подложка недоступна.";
    tileStatus.hidden = !unavailable;
  },
  onTilesDenied: () => {
    osmCredit.hidden = true;
    modernLayer.checked = false;
    modernLayer.disabled = true;
    tileStatus.textContent = "OpenStreetMap ограничил доступ к современной подложке.";
    tileStatus.hidden = false;
  }
});

function element(tag, text, className) {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  if (className) result.className = className;
  return result;
}

function focusPlace(point) {
  const viewportScale = Math.min(1, map.width / 1100, map.height / 660);
  map.focus(point, 7.7 + Math.log2(viewportScale));
}

function focusEvent(step) {
  if (step.point) focusPlace(step.point);
  else map.home(true);
}

function makeEntry(item, onClick) {
  const button = element("button", null, "entry");
  button.type = "button";
  button.dataset.item = item.id;
  button.setAttribute("aria-pressed", String(selected === item.id));
  if (item.date) button.append(element("small", item.date, "entry-date"));
  button.append(element("span", item.title));
  button.addEventListener("click", () => onClick(item, button));
  return button;
}

function setStep(index, move = false) {
  const changed = index !== stepIndex;
  stepIndex = index;
  const step = steps[stepIndex];
  timeline.value = stepIndex;
  timeline.setAttribute("aria-valuetext", step.date);
  byId("current-date").value = step.date;
  previous.disabled = stepIndex === 0;
  next.disabled = stepIndex === steps.length - 1;

  if (changed) {
    map.stopFlight();
    if (!card.hidden) closeCard();
  }

  byId("event-heading").textContent = "События за " + step.yearFrom + " год";
  const sameYear = steps.filter(item => item.yearFrom === step.yearFrom);
  eventList.replaceChildren(...sameYear.map(item => {
    const li = element("li");
    const entry = makeEntry(item, (choice, origin) => {
      if (!eventsLayer.checked) eventsLayer.checked = true;
      const target = steps.indexOf(choice);
      if (target !== stepIndex) {
        setStep(target, true);
        origin = eventList.querySelector('[data-step="' + target + '"]');
      } else {
        refreshLayers();
        focusEvent(choice);
      }
      showItem(choice, origin);
    });
    entry.dataset.step = steps.indexOf(item);
    if (item === step) entry.setAttribute("aria-current", "step");
    if (!item.point && item.place === "ТНР") entry.append(element("small", item.place));
    li.append(entry);
    return li;
  }));
  refreshLayers();
  if (move && eventsLayer.checked) focusEvent(step);
}

function setSelected(id) {
  selected = id;
  for (const button of document.querySelectorAll(".entry[data-item]")) {
    const current = button.dataset.step === undefined || Number(button.dataset.step) === stepIndex;
    button.setAttribute("aria-pressed", String(current && button.dataset.item === id));
  }
  for (const view of markerViews) {
    view.button.setAttribute("aria-pressed", String(view.item.id === id));
  }
  const step = steps[stepIndex];
  map.regionSelected = step.id === id && !step.point;
  map.redraw();
}

function refreshLayers() {
  const step = steps[stepIndex];
  const items = [];
  map.showRegion = eventsLayer.checked && !step.point;
  if (eventsLayer.checked && step.point) items.push(step);
  if (peopleLayer.checked) items.push(...data.people);

  markerViews = items.map(item => {
    const button = element("button", null, "marker");
    button.type = "button";
    button.dataset.marker = item.id;
    button.title = item.title;
    button.setAttribute("aria-label", item.title);
    button.setAttribute("aria-pressed", String(item.id === selected));
    const symbol = element("span", null, item.image ? "person-symbol" : "event-symbol");
    symbol.setAttribute("aria-hidden", "true");
    button.append(symbol);
    button.addEventListener("click", () => showItem(item, button));
    const leader = element("span", null, "marker-leader");
    leader.setAttribute("aria-hidden", "true");
    return { button, leader, point: item.point, item };
  });
  markers.replaceChildren(...markerViews.map(view => view.leader), ...markerViews.map(view => view.button));
  positionMarkers();
  map.redraw();
}

function positionMarkers() {
  if (!map.width) return;
  const placed = [];
  const offsets = [[0, 0], [0, -36], [0, 36], [36, 0], [-36, 0],
    [36, -36], [-36, -36], [36, 36], [-36, 36], [0, -72], [0, 72]];
  for (const { button, leader, point } of markerViews) {
    const [x, y] = map.pixel(point);
    button.hidden = x < 0 || y < 0 || x > map.width || y > map.height;
    leader.hidden = true;
    if (button.hidden) continue;
    const offset = offsets.find(([dx, dy]) => {
      const tx = x + dx;
      const ty = y + dy;
      return tx >= 16 && ty >= 16 && tx <= map.width - 16 && ty <= map.height - 16 &&
        placed.every(([px, py]) => Math.abs(tx - px) >= 32 || Math.abs(ty - py) >= 32);
    }) || offsets[0];
    const [dx, dy] = offset;
    placed.push([x + dx, y + dy]);
    button.style.transform = "translate(" + (x + dx - 16) + "px," + (y + dy - 16) + "px)";
    if (dx || dy) {
      leader.hidden = false;
      leader.style.width = Math.hypot(dx, dy) + "px";
      leader.style.transform = "translate(" + x + "px," + y + "px) rotate(" + Math.atan2(dy, dx) + "rad)";
    }
  }
}

function openCard(title, contents, origin, id = null) {
  if (origin) launcher = origin;
  setSelected(id);
  const heading = element("h2", title);
  heading.id = "card-title";
  heading.tabIndex = -1;
  const dismiss = element("button", "×", "close-card");
  dismiss.type = "button";
  dismiss.setAttribute("aria-label", "Закрыть карточку");
  dismiss.addEventListener("click", () => closeCard(true));
  card.replaceChildren(heading, dismiss, ...contents);
  card.hidden = false;
  card.scrollTop = 0;
  heading.focus({ preventScroll: true });
}

function closeCard(restoreFocus = false) {
  card.hidden = true;
  setSelected(null);
  if (restoreFocus) {
    const markerId = launcher?.dataset.marker;
    const replacement = markerId && markers.querySelector('[data-marker="' + CSS.escape(markerId) + '"]');
    const target = launcher?.isConnected && !launcher.hidden ? launcher : replacement;
    (target && !target.hidden ? target : byId("map-canvas")).focus({ preventScroll: true });
  }
  launcher = null;
}

function showItem(item, origin) {
  const fields = element("dl");
  const text = item.image ? [
    ["Место рождения", item.place],
    ["Дата рождения", item.birth],
    ["Дата смерти", item.death]
  ] : [
    ["Дата", item.date],
    ["Место", item.place]
  ];
  for (const [label, value] of text) {
    const field = element("div");
    field.append(element("dt", label), element("dd", value));
    fields.append(field);
  }
  const contents = [fields, element("p", item.description)];
  if (item.image) {
    const portrait = element("img", null, "portrait");
    portrait.src = item.image;
    portrait.alt = item.title;
    contents.unshift(portrait);
  }
  const note = item.note || (!item.point ? "В таблице указан только регион." : null);
  if (note) contents.push(element("p", note, "fine-print"));
  if (item.pages) contents.push(element("p", "Страницы учебника · " + item.pages, "fine-print"));
  openCard(item.title, contents, origin, item.id);
}

function locatePerson(item, origin) {
  if (!peopleLayer.checked) {
    peopleLayer.checked = true;
    refreshLayers();
  }
  focusPlace(item.point);
  showItem(item, origin);
}

byId("timeline-date-sizing").replaceChildren(...steps.map(step => element("span", step.date)));
timeline.max = steps.length - 1;
timeline.addEventListener("input", () => setStep(Number(timeline.value)));
timeline.addEventListener("change", () => {
  if (eventsLayer.checked) focusEvent(steps[stepIndex]);
});
previous.addEventListener("click", () => setStep(stepIndex - 1, true));
next.addEventListener("click", () => setStep(stepIndex + 1, true));

eventsLayer.addEventListener("change", () => {
  if (!eventsLayer.checked && (!selected || selected.startsWith("tnr-"))) closeCard();
  refreshLayers();
});
peopleLayer.addEventListener("change", () => {
  if (!peopleLayer.checked && selected?.startsWith("person-")) closeCard();
  refreshLayers();
});
historicLayer.addEventListener("change", () => {
  map.showHistoric = historicLayer.checked;
  opacity.disabled = !map.showHistoric;
  map.redraw();
});
modernLayer.addEventListener("change", () => {
  map.showModern = modernLayer.checked;
  osmCredit.hidden = true;
  tileStatus.hidden = true;
  if (map.showModern) map.retryTiles();
  else map.redraw();
});
opacity.addEventListener("input", () => {
  map.opacity = Number(opacity.value) / 100;
  byId("opacity-value").value = opacity.value + "%";
  map.redraw();
});
byId("home").addEventListener("click", () => {
  closeCard();
  map.home(true);
});
byId("zoom-in").addEventListener("click", () => map.zoomBy(1));
byId("zoom-out").addEventListener("click", () => map.zoomBy(-1));
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !card.hidden) closeCard(true);
});

peopleList.replaceChildren(...data.people.map(person => {
  const li = element("li");
  li.append(makeEntry(person, locatePerson));
  return li;
}));
setStep(0);


