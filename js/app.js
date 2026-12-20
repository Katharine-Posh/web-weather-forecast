import {
  fetchForecast,
  formatCoordinates,
  formatPlaceSecondary,
  getWeatherIconSrc,
  getWeatherPresentation,
  reverseGeocode,
  searchCities
} from "./api.js";
import {
  getActiveLocation,
  loadState,
  makeCityId,
  saveState,
  upsertCity
} from "./storage.js";

const DEFAULT_GEO_LABEL = "Текущее местоположение";
const GEOLOCATION_TIMEOUT_MS = 10000;
const SUGGESTION_DEBOUNCE_MS = 350;
const MIN_QUERY_LENGTH = 2;
const POPULAR_CITY_QUERIES = [
  "Москва",
  "Санкт-Петербург",
  "Новосибирск",
  "Екатеринбург",
  "Казань",
  "Нижний Новгород"
];

const state = {
  ...loadState(),
  status: "idle", // idle | loading | ready | error
  error: null,
  weather: null,
  lastRequestId: 0,
  suggestions: [],
  selectedSuggestion: null,
  suggestionsQuery: "",
  suggestionRequestId: 0,
  suggestionTimer: null,
  isSuggesting: false
};

const els = {
  refreshBtn: document.getElementById("refresh-btn"),
  retryBtn: document.getElementById("retry-btn"),
  openAddCityBtn: document.getElementById("open-add-city-btn"),
  closeModalBtn: document.getElementById("close-modal-btn"),
  cancelModalBtn: document.getElementById("cancel-modal-btn"),
  modal: document.getElementById("add-city-modal"),
  modalBackdrop: document.getElementById("modal-backdrop"),
  geoDeniedNote: document.getElementById("geo-denied-note"),
  cityForm: document.getElementById("city-form"),
  cityInput: document.getElementById("city-input"),
  cityError: document.getElementById("city-error"),
  suggestions: document.getElementById("city-suggestions"),
  submitCityBtn: document.getElementById("submit-city-btn"),
  locationList: document.getElementById("location-list"),
  locationsEmpty: document.getElementById("locations-empty"),
  locationTitle: document.getElementById("location-title"),
  locationSubtitle: document.getElementById("location-subtitle"),
  statusPill: document.getElementById("status-pill"),
  statusPillText: document.getElementById("status-pill-text"),
  globalError: document.getElementById("global-error"),
  globalErrorMessage: document.getElementById("global-error-message"),
  loadingOverlay: document.getElementById("loading-overlay"),
  loadingMessage: document.getElementById("loading-message"),
  currentIcon: document.getElementById("current-icon"),
  currentTemp: document.getElementById("current-temp"),
  currentDesc: document.getElementById("current-desc"),
  currentFeels: document.getElementById("current-feels"),
  currentWind: document.getElementById("current-wind"),
  currentHumidity: document.getElementById("current-humidity"),
  currentPressure: document.getElementById("current-pressure"),
  forecastGrid: document.getElementById("forecast-grid"),
  srAnnouncer: document.getElementById("sr-announcer")
};

function persistState() {
  saveState({
    activeLocationId: state.activeLocationId,
    geoLocation: state.geoLocation,
    cities: state.cities
  });
}

function setStatus(status, message) {
  state.status = status;
  if (els.statusPill) {
    els.statusPill.dataset.status = status;
  }
  if (els.statusPillText) {
    const labels = {
      idle: "Ожидание",
      loading: "Загрузка",
      ready: "Обновлено",
      error: "Ошибка"
    };
    els.statusPillText.textContent = labels[status] || "Статус";
  }
  if (els.loadingOverlay) {
    els.loadingOverlay.classList.toggle("is-visible", status === "loading");
  }
  if (els.loadingMessage && message) {
    els.loadingMessage.textContent = message;
  }
  if (els.refreshBtn) {
    const isLoading = status === "loading";
    els.refreshBtn.disabled = isLoading;
    els.refreshBtn.classList.toggle("is-loading", isLoading);
    els.refreshBtn.setAttribute("aria-busy", String(isLoading));
    const label = els.refreshBtn.querySelector(".btn__label");
    if (label) {
      label.textContent = isLoading ? "Обновляем..." : "Обновить";
    }
  }
}

function setGlobalError(message) {
  state.error = message || null;
  if (!els.globalError) return;
  if (message) {
    els.globalError.hidden = false;
    if (els.globalErrorMessage) {
      els.globalErrorMessage.textContent = message;
    }
  } else {
    els.globalError.hidden = true;
  }
}

function announce(message) {
  if (els.srAnnouncer) {
    els.srAnnouncer.textContent = message;
  }
}

function formatTempNoSign(value, unit = "°C") {
  if (typeof value !== "number" || Number.isNaN(value)) return "—";
  const rounded = Math.round(value);
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return `${normalized}${unit}`;
}

function formatWind(speedMs, unitFromApi) {
  if (typeof speedMs !== "number" || Number.isNaN(speedMs)) return "—";
  // Open-Meteo returns wind_speed_10m in km/h by default. Convert to m/s for readability in RU UI.
  const ms = unitFromApi === "km/h" ? speedMs / 3.6 : speedMs;
  return `${ms.toFixed(1)} м/с`;
}

function formatPressure(value, unitFromApi) {
  if (typeof value !== "number" || Number.isNaN(value)) return "—";
  if (unitFromApi === "hPa") {
    return `${Math.round(value * 0.750062)} мм рт. ст.`;
  }
  return `${Math.round(value)} ${unitFromApi || "мм рт. ст."}`;
}

function formatDayLabel(dateString, index, timeZone) {
  if (index === 0) return "Сегодня";
  if (index === 1) return "Завтра";
  try {
    const date = new Date(`${dateString}T00:00:00`);
    return new Intl.DateTimeFormat("ru-RU", {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone
    }).format(date);
  } catch {
    return dateString;
  }
}

function formatDaySecondary(dateString, timeZone) {
  try {
    const date = new Date(`${dateString}T00:00:00`);
    return new Intl.DateTimeFormat("ru-RU", {
      day: "numeric",
      month: "long",
      timeZone
    }).format(date);
  } catch {
    return "";
  }
}

function formatUpdatedAt(isoString) {
  if (!isoString) return "";
  try {
    const date = new Date(isoString);
    return new Intl.DateTimeFormat("ru-RU", {
      hour: "2-digit",
      minute: "2-digit"
    }).format(date);
  } catch {
    return "";
  }
}

function ensureValidActiveLocation() {
  const active = getActiveLocation(state);
  if (active) {
    state.activeLocationId = active.id;
    return active;
  }

  if (state.geoLocation) {
    state.activeLocationId = "geo";
    return state.geoLocation;
  }

  if (state.cities.length > 0) {
    state.activeLocationId = state.cities[0].id;
    return state.cities[0];
  }

  state.activeLocationId = null;
  return null;
}

function getLocationSecondaryText(location) {
  if (!location) return "";
  if (location.type === "geo") {
    const details = [];
    if (state.geoLocation?.resolvedName) details.push(state.geoLocation.resolvedName);
    details.push(formatCoordinates(location.latitude, location.longitude));
    return details.filter(Boolean).join(" • ");
  }
  const place = formatPlaceSecondary(location);
  const coords = formatCoordinates(location.latitude, location.longitude);
  return [place, coords].filter(Boolean).join(" • ");
}

function normalizeQuery(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function renderLocationList() {
  if (!els.locationList) return;
  els.locationList.innerHTML = "";

  const items = [];
  if (state.geoLocation) {
    items.push(state.geoLocation);
  }
  state.cities.forEach((city) => items.push({ ...city, type: "city" }));

  // Keep active selection valid if storage contained stale id.
  if (state.activeLocationId && !items.some((item) => item.id === state.activeLocationId)) {
    state.activeLocationId = items[0]?.id || null;
    persistState();
  }

  if (els.locationsEmpty) {
    els.locationsEmpty.hidden = items.length > 0;
  }

  items.forEach((location) => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = `location-card${location.id === state.activeLocationId ? " is-active" : ""}`;
    button.dataset.locationId = location.id;
    button.setAttribute("aria-pressed", String(location.id === state.activeLocationId));
    button.setAttribute("aria-label", `Показать погоду: ${location.name}`);

    const icon = document.createElement("div");
    icon.className = "location-card__icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = location.type === "geo"
      ? '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-6-5.33-6-10a6 6 0 1 1 12 0c0 4.67-6 10-6 10Z"/><circle cx="12" cy="11" r="2.5"/></svg>'
      : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"/><path d="M5 21V7l8-4 6 3v15"/><path d="M9 21v-6h4v6"/><path d="M9 9h1m4 0h1M9 13h1m4 0h1"/></svg>';

    const body = document.createElement("div");
    body.className = "location-card__body";

    const titleRow = document.createElement("div");
    titleRow.className = "location-card__title-row";

    const name = document.createElement("p");
    name.className = "location-card__name";
    name.textContent = location.name;
    titleRow.appendChild(name);

    if (location.type === "geo") {
      const badge = document.createElement("span");
      badge.className = "location-card__badge";
      badge.textContent = "Авто";
      titleRow.appendChild(badge);
    }

    const meta = document.createElement("p");
    meta.className = "location-card__meta";
    meta.textContent = location.type === "geo"
      ? (state.geoLocation?.resolvedName || "Текущее местоположение")
      : (formatPlaceSecondary(location) || formatCoordinates(location.latitude, location.longitude));

    const coords = document.createElement("span");
    coords.className = "location-card__coords";
    coords.textContent = formatCoordinates(location.latitude, location.longitude);

    body.append(titleRow, meta, coords);

    const chevron = document.createElement("div");
    chevron.className = "location-card__chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';

    button.append(icon, body, chevron);
    li.appendChild(button);
    els.locationList.appendChild(li);
  });
}

function setWeatherIcon(img, iconName, description = "", options = {}) {
  if (!img) return;
  img.src = getWeatherIconSrc(iconName, options);
  if (description) {
    img.alt = description;
    img.title = description;
  } else {
    img.alt = "";
    img.removeAttribute("title");
  }
}

function renderCurrentWeather(location, weather) {
  if (!els.locationTitle || !els.locationSubtitle) return;

  els.locationTitle.textContent = location?.name || "Локация не выбрана";

  const secondary = getLocationSecondaryText(location);
  const updated = weather?.fetchedAt ? `Обновлено: ${formatUpdatedAt(weather.fetchedAt)}` : "";
  els.locationSubtitle.textContent = [secondary, updated].filter(Boolean).join(" • ");

  if (!weather) {
    setWeatherIcon(els.currentIcon, "unknown");
    if (els.currentTemp) els.currentTemp.textContent = "--";
    if (els.currentDesc) els.currentDesc.textContent = "Нет данных";
    if (els.currentFeels) els.currentFeels.textContent = "—";
    if (els.currentWind) els.currentWind.textContent = "—";
    if (els.currentHumidity) els.currentHumidity.textContent = "—";
    if (els.currentPressure) els.currentPressure.textContent = "—";
    return;
  }

  const presentation = getWeatherPresentation(weather.current.weatherCode);
  setWeatherIcon(els.currentIcon, presentation.icon, presentation.description, {
    isDay: weather.current.isDay !== 0
  });
  if (els.currentTemp) {
    els.currentTemp.textContent = formatTempNoSign(weather.current.temperature, "");
  }
  if (els.currentDesc) {
    els.currentDesc.textContent = presentation.description;
  }
  if (els.currentFeels) {
    els.currentFeels.textContent = formatTempNoSign(weather.current.apparentTemperature, "°C");
  }
  if (els.currentWind) {
    els.currentWind.textContent = formatWind(weather.current.windSpeed, weather.current.units?.windSpeed);
  }
  if (els.currentHumidity) {
    els.currentHumidity.textContent = `${Math.round(weather.current.humidity)}%`;
  }
  if (els.currentPressure) {
    els.currentPressure.textContent = formatPressure(weather.current.pressure, weather.current.units?.pressure);
  }
}

function renderForecast(weather) {
  if (!els.forecastGrid) return;
  els.forecastGrid.innerHTML = "";

  const days = Array.isArray(weather?.daily) ? weather.daily.slice(0, 3) : [];
  const timezone = weather?.timezone;

  if (days.length === 0) {
    for (let i = 0; i < 3; i += 1) {
      const card = document.createElement("article");
      card.className = "forecast-card is-skeleton";
      card.innerHTML = `
        <p class="forecast-card__day">${i === 0 ? "Сегодня" : i === 1 ? "Завтра" : "Послезавтра"}</p>
        <div class="forecast-card__icon"></div>
        <p class="forecast-card__temps"><span class="forecast-card__max">--°</span> <span class="forecast-card__min">--°</span></p>
        <p class="forecast-card__desc">Нет данных</p>
      `;
      els.forecastGrid.appendChild(card);
    }
    return;
  }

  days.forEach((day, index) => {
    const presentation = getWeatherPresentation(day.weatherCode);
    const card = document.createElement("article");
    card.className = "forecast-card";

    const dayEl = document.createElement("p");
    dayEl.className = "forecast-card__day";
    dayEl.textContent = formatDayLabel(day.date, index, timezone);

    const iconEl = document.createElement("img");
    iconEl.className = "forecast-card__icon";
    setWeatherIcon(iconEl, presentation.icon, presentation.description);

    const tempsEl = document.createElement("p");
    tempsEl.className = "forecast-card__temps";

    const maxEl = document.createElement("span");
    maxEl.className = "forecast-card__max";
    maxEl.textContent = formatTempNoSign(day.tempMax, "°");

    const minEl = document.createElement("span");
    minEl.className = "forecast-card__min";
    minEl.textContent = formatTempNoSign(day.tempMin, "°");

    tempsEl.append(maxEl, minEl);

    const descEl = document.createElement("p");
    descEl.className = "forecast-card__desc";
    descEl.textContent = presentation.description;

    const rangeEl = document.createElement("p");
    rangeEl.className = "forecast-card__range";
    rangeEl.textContent = formatDaySecondary(day.date, timezone);

    card.append(dayEl, iconEl, tempsEl, descEl, rangeEl);
    els.forecastGrid.appendChild(card);
  });
}

function render() {
  renderLocationList();
  renderCurrentWeather(getActiveLocation(state), state.weather);
  renderForecast(state.weather);
}

function showCityError(message) {
  if (els.cityError) {
    els.cityError.textContent = message;
  }
  if (els.cityInput) {
    els.cityInput.classList.toggle("has-error", Boolean(message));
  }
}

function clearCityError() {
  showCityError("");
}

function setSuggestionsLoading(isLoading) {
  state.isSuggesting = isLoading;
  renderSuggestionState();
}

function clearSuggestions() {
  state.suggestions = [];
  state.selectedSuggestion = null;
  state.suggestionsQuery = "";
  state.isSuggesting = false;
  if (state.suggestionTimer) {
    window.clearTimeout(state.suggestionTimer);
    state.suggestionTimer = null;
  }
  renderSuggestionState();
}

function getSuggestionMeta(place) {
  return [place.admin1, place.country].filter(Boolean).join(", ") || "Город";
}

function renderSuggestionState() {
  if (!els.suggestions) return;
  els.suggestions.innerHTML = "";

  const query = String(els.cityInput?.value || "").trim();

  if (!query) {
    const label = document.createElement("p");
    label.className = "suggestions__label";
    label.textContent = "Популярные города";
    els.suggestions.appendChild(label);

    POPULAR_CITY_QUERIES.forEach((name) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "suggestion-item";
      btn.dataset.suggestionQuery = name;
      btn.innerHTML = `
        <span class="suggestion-item__main">
          <span class="suggestion-item__name">${escapeHtml(name)}</span>
          <span class="suggestion-item__meta">Быстрый выбор</span>
        </span>
        <span class="suggestion-item__type">Подсказка</span>
      `;
      els.suggestions.appendChild(btn);
    });
    return;
  }

  if (query.length < MIN_QUERY_LENGTH) {
    const hint = document.createElement("p");
    hint.className = "suggestions__empty";
    hint.textContent = "Введите минимум 2 символа, чтобы увидеть подсказки.";
    els.suggestions.appendChild(hint);
    return;
  }

  if (state.isSuggesting) {
    const status = document.createElement("div");
    status.className = "suggestions__status";
    status.innerHTML = '<span class="suggestions__spinner" aria-hidden="true"></span><span>Ищем подходящие города…</span>';
    els.suggestions.appendChild(status);
    return;
  }

  if (state.suggestions.length === 0) {
    const empty = document.createElement("p");
    empty.className = "suggestions__empty";
    empty.textContent = "Подходящих городов не найдено. Можно попробовать другое название или выбрать вариант из подсказок.";
    els.suggestions.appendChild(empty);
    return;
  }

  const label = document.createElement("p");
  label.className = "suggestions__label";
  label.textContent = "Выберите город из списка";
  els.suggestions.appendChild(label);

  state.suggestions.forEach((place) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `suggestion-item${state.selectedSuggestion && String(state.selectedSuggestion.id) === String(place.id) ? " is-active" : ""}`;
    btn.dataset.suggestionId = String(place.id);

    const meta = getSuggestionMeta(place);
    btn.innerHTML = `
      <span class="suggestion-item__main">
        <span class="suggestion-item__name">${escapeHtml(place.name)}</span>
        <span class="suggestion-item__meta">${escapeHtml(meta)}</span>
      </span>
      <span class="suggestion-item__type">${escapeHtml(place.countryCode || "Город")}</span>
    `;
    els.suggestions.appendChild(btn);
  });
}

function openModal({ showGeoDeniedNote = false } = {}) {
  if (!els.modal) return;
  els.modal.classList.add("is-open");
  els.modal.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
  if (els.geoDeniedNote) {
    els.geoDeniedNote.hidden = !showGeoDeniedNote;
  }
  clearCityError();
  renderSuggestionState();
  if (els.cityInput) {
    window.setTimeout(() => els.cityInput.focus(), 30);
  }
}

function closeModal() {
  if (!els.modal) return;
  els.modal.classList.remove("is-open");
  els.modal.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
  clearCityError();
  clearSuggestions();
  if (els.cityInput) {
    els.cityInput.classList.remove("has-error");
  }
  if (els.submitCityBtn) {
    els.submitCityBtn.disabled = false;
  }
}

function getCurrentPosition() {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      const error = new Error("Геолокация не поддерживается браузером.");
      error.code = "UNSUPPORTED";
      reject(error);
      return;
    }

    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: false,
      timeout: GEOLOCATION_TIMEOUT_MS,
      maximumAge: 5 * 60 * 1000
    });
  });
}

async function resolveGeoLocationName(latitude, longitude) {
  const place = await reverseGeocode(latitude, longitude, { language: "ru" });
  if (!place) return "";
  return [place.name, place.country].filter(Boolean).join(", ");
}

async function loadWeatherForActiveLocation({ silent = false, forceRefresh = false, keepExistingOnError = false } = {}) {
  const location = ensureValidActiveLocation();
  if (!location) {
    setStatus("idle");
    setGlobalError("");
    state.weather = null;
    render();
    openModal({ showGeoDeniedNote: !state.geoLocation });
    return;
  }

  const requestId = ++state.lastRequestId;
  setStatus("loading", silent ? "Обновляем данные о погоде…" : "Получаем данные о погоде…");
  setGlobalError("");
  render();

  try {
    const weather = await fetchForecast(location.latitude, location.longitude, { forceRefresh });
    if (requestId !== state.lastRequestId) return;

    state.weather = weather;
    setStatus("ready");
    setGlobalError("");
    render();
    announce(`Погода обновлена: ${location.name}`);
  } catch (error) {
    if (requestId !== state.lastRequestId) return;
    console.error("Ошибка загрузки погоды:", error);
    setStatus("error");
    const message = error?.message || "Не удалось загрузить прогноз. Попробуйте ещё раз.";
    if (keepExistingOnError && state.weather) {
      setGlobalError(`${message} Показаны последние загруженные данные.`);
    } else {
      setGlobalError(message);
    }
    render();
  }
}

async function initGeolocationFlow() {
  const hasSavedLocation = Boolean(ensureValidActiveLocation());

  if (hasSavedLocation) {
    persistState();
    render();
    await loadWeatherForActiveLocation({ silent: false });
    return;
  }

  setStatus("loading", "Запрашиваем доступ к геолокации…");
  render();

  try {
    const position = await getCurrentPosition();
    const latitude = position.coords.latitude;
    const longitude = position.coords.longitude;
    const resolvedName = await resolveGeoLocationName(latitude, longitude);

    state.geoLocation = {
      id: "geo",
      type: "geo",
      name: DEFAULT_GEO_LABEL,
      resolvedName,
      latitude,
      longitude
    };
    state.activeLocationId = "geo";
    persistState();
    render();

    await loadWeatherForActiveLocation({ silent: false });
  } catch (error) {
    console.warn("Геолокация недоступна:", error);

    // If a saved city exists, use it. Otherwise ask user to enter a city manually.
    if (state.cities.length > 0) {
      state.activeLocationId = state.cities[0].id;
      persistState();
      render();
      await loadWeatherForActiveLocation({ silent: false });
      return;
    }

    state.weather = null;
    setStatus("idle");
    setGlobalError("");
    render();
    openModal({ showGeoDeniedNote: true });
  }
}

function selectLocation(locationId) {
  if (!locationId || locationId === state.activeLocationId) return;
  const exists = locationId === "geo"
    ? Boolean(state.geoLocation)
    : state.cities.some((city) => city.id === locationId);

  if (!exists) return;

  state.activeLocationId = locationId;
  persistState();
  render();
  void loadWeatherForActiveLocation({ silent: false });
}

function handleLocationListClick(event) {
  const button = event.target.closest("[data-location-id]");
  if (!button) return;
  const { locationId } = button.dataset;
  if (locationId) {
    selectLocation(locationId);
  }
}

async function handleRefresh() {
  if (state.status === "loading") return;
  const hadWeather = Boolean(state.weather);
  await loadWeatherForActiveLocation({ silent: true, forceRefresh: true, keepExistingOnError: hadWeather });
}

function handleRetry() {
  void loadWeatherForActiveLocation({ silent: false, forceRefresh: true });
}

function handleModalOpen() {
  clearCityError();
  if (els.cityInput) {
    els.cityInput.value = "";
  }
  clearSuggestions();
  openModal({ showGeoDeniedNote: !state.geoLocation && !state.cities.length });
}

function handleModalClose() {
  closeModal();
}

function handleModalBackdropClick(event) {
  if (event.target === els.modalBackdrop) {
    closeModal();
  }
}

function handleDocumentKeydown(event) {
  if (event.key === "Escape" && els.modal?.classList.contains("is-open")) {
    closeModal();
  }
}

function handleGlobalErrorClick(event) {
  const button = event.target.closest("#retry-btn");
  if (button) {
    handleRetry();
  }
}

function createCityFromSuggestion(suggestion) {
  return {
    id: makeCityId(suggestion),
    type: "city",
    name: suggestion.name,
    country: suggestion.country || "",
    admin1: suggestion.admin1 || "",
    latitude: suggestion.latitude,
    longitude: suggestion.longitude
  };
}

function addCityAndSelect(city) {
  state.cities = upsertCity(state, city).cities;
  state.activeLocationId = city.id;
  persistState();
  render();
}

function findExistingCityByQuery(query) {
  const normalized = normalizeQuery(query);
  if (!normalized) return null;
  return state.cities.find((city) => normalizeQuery(city.name) === normalized) || null;
}

async function fetchSuggestions(query) {
  const normalized = normalizeQuery(query);
  if (normalized.length < MIN_QUERY_LENGTH) {
    state.suggestions = [];
    state.suggestionsQuery = normalized;
    state.selectedSuggestion = null;
    renderSuggestionState();
    return;
  }

  const requestId = ++state.suggestionRequestId;
  setSuggestionsLoading(true);
  try {
    const results = await searchCities(query, { count: 6, language: "ru" });
    if (requestId !== state.suggestionRequestId) return;
    state.suggestions = results;
    state.suggestionsQuery = normalized;

    if (state.selectedSuggestion) {
      const stillExists = results.find((item) => String(item.id) === String(state.selectedSuggestion.id));
      state.selectedSuggestion = stillExists || null;
    }

    setSuggestionsLoading(false);
  } catch (error) {
    if (requestId !== state.suggestionRequestId) return;
    console.warn("Ошибка загрузки подсказок:", error);
    state.suggestions = [];
    state.suggestionsQuery = normalized;
    state.selectedSuggestion = null;
    setSuggestionsLoading(false);
  }
}

function scheduleSuggestionsFetch(query) {
  if (state.suggestionTimer) {
    window.clearTimeout(state.suggestionTimer);
  }
  state.suggestionTimer = window.setTimeout(() => {
    void fetchSuggestions(query);
  }, SUGGESTION_DEBOUNCE_MS);
}

function handleCityInput() {
  clearCityError();
  const value = String(els.cityInput?.value || "");
  if (state.selectedSuggestion && normalizeQuery(state.selectedSuggestion.name) !== normalizeQuery(value)) {
    state.selectedSuggestion = null;
  }
  scheduleSuggestionsFetch(value);
  renderSuggestionState();
}

function pickSuggestionById(id) {
  const found = state.suggestions.find((item) => String(item.id) === String(id));
  if (!found) return;
  state.selectedSuggestion = found;
  if (els.cityInput) {
    els.cityInput.value = found.name;
  }
  clearCityError();
  renderSuggestionState();
}

async function handleSuggestionClick(event) {
  if (els.submitCityBtn?.disabled) return;

  const queryBtn = event.target.closest("[data-suggestion-query]");
  if (queryBtn) {
    const query = queryBtn.dataset.suggestionQuery || "";
    if (els.cityInput) {
      els.cityInput.value = query;
      els.cityInput.focus();
    }
    clearCityError();
    scheduleSuggestionsFetch(query);
    await fetchSuggestions(query);
    return;
  }

  const itemBtn = event.target.closest("[data-suggestion-id]");
  if (!itemBtn) return;

  pickSuggestionById(itemBtn.dataset.suggestionId);
  if (state.selectedSuggestion) {
    await submitCitySelection();
  }
}

async function submitCitySelection() {
  clearCityError();

  const query = String(els.cityInput?.value || "").trim();
  if (query.length < MIN_QUERY_LENGTH) {
    showCityError("Введите название города (минимум 2 символа).");
    els.cityInput?.focus();
    return;
  }

  if (els.submitCityBtn?.disabled) {
    return;
  }

  const existing = findExistingCityByQuery(query);
  if (existing && !state.selectedSuggestion) {
    state.activeLocationId = existing.id;
    persistState();
    closeModal();
    if (els.cityInput) els.cityInput.value = "";
    clearSuggestions();
    render();
    await loadWeatherForActiveLocation({ silent: false });
    return;
  }

  if (els.submitCityBtn) {
    els.submitCityBtn.disabled = true;
  }
  setStatus("loading", "Ищем город и загружаем прогноз…");

  try {
    let selected = state.selectedSuggestion;

    if (!selected || normalizeQuery(selected.name) !== normalizeQuery(query)) {
      const results = await searchCities(query, { count: 6, language: "ru" });
      state.suggestions = results;
      state.suggestionsQuery = normalizeQuery(query);
      renderSuggestionState();

      if (results.length === 0) {
        setStatus(state.weather ? "ready" : "idle");
        showCityError("Город не найден. Проверьте название и выберите город из подсказок.");
        return;
      }

      const exactMatches = results.filter((item) => normalizeQuery(item.name) === normalizeQuery(query));
      if (exactMatches.length === 1) {
        selected = exactMatches[0];
      } else if (exactMatches.length > 1) {
        setStatus(state.weather ? "ready" : "idle");
        showCityError("Найдено несколько городов с таким названием. Выберите нужный вариант из списка.");
        return;
      } else {
        setStatus(state.weather ? "ready" : "idle");
        showCityError("Уточните город: выберите подходящий вариант из подсказок.");
        return;
      }
    }

    const city = createCityFromSuggestion(selected);
    const duplicate = state.cities.find((item) => item.id === city.id);
    addCityAndSelect(city);
    closeModal();
    if (els.cityInput) {
      els.cityInput.value = "";
    }
    clearSuggestions();
    await loadWeatherForActiveLocation({ silent: false });

    if (duplicate) {
      announce(`Город уже был в списке: ${city.name}`);
    }
  } catch (error) {
    console.error("Ошибка при добавлении города:", error);
    setStatus(state.weather ? "ready" : "error");
    showCityError(error?.message || "Не удалось проверить город. Попробуйте ещё раз.");
  } finally {
    if (els.submitCityBtn) {
      els.submitCityBtn.disabled = false;
    }
  }
}

async function handleCitySubmit(event) {
  event.preventDefault();
  await submitCitySelection();
}

function bindEvents() {
  els.refreshBtn?.addEventListener("click", handleRefresh);
  els.openAddCityBtn?.addEventListener("click", handleModalOpen);
  els.closeModalBtn?.addEventListener("click", handleModalClose);
  els.cancelModalBtn?.addEventListener("click", handleModalClose);
  els.modalBackdrop?.addEventListener("click", handleModalBackdropClick);
  els.locationList?.addEventListener("click", handleLocationListClick);
  els.cityForm?.addEventListener("submit", handleCitySubmit);
  els.globalError?.addEventListener("click", handleGlobalErrorClick);
  document.addEventListener("keydown", handleDocumentKeydown);

  els.cityInput?.addEventListener("input", handleCityInput);
  els.suggestions?.addEventListener("click", (event) => {
    void handleSuggestionClick(event);
  });
}

async function init() {
  bindEvents();
  render();
  await initGeolocationFlow();
}

init().catch((error) => {
  console.error("Критическая ошибка инициализации:", error);
  setStatus("error");
  setGlobalError("Произошла ошибка при запуске приложения. Обновите страницу.");
});
