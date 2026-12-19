export const STORAGE_KEY = "weather-app-state-v1";

const DEFAULT_STATE = {
  activeLocationId: null,
  geoLocation: null,
  cities: []
};

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeCity(candidate) {
  if (!isObject(candidate)) return null;

  const latitude = Number(candidate.latitude);
  const longitude = Number(candidate.longitude);
  const name = typeof candidate.name === "string" ? candidate.name.trim() : "";

  if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }

  return {
    id: typeof candidate.id === "string" && candidate.id ? candidate.id : makeCityId(candidate),
    type: "city",
    name,
    country: typeof candidate.country === "string" ? candidate.country : "",
    admin1: typeof candidate.admin1 === "string" ? candidate.admin1 : "",
    latitude,
    longitude
  };
}

function normalizeGeoLocation(candidate) {
  if (!isObject(candidate)) return null;

  const latitude = Number(candidate.latitude);
  const longitude = Number(candidate.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }

  return {
    id: "geo",
    type: "geo",
    name: "Текущее местоположение",
    latitude,
    longitude
  };
}

export function makeCityId(place) {
  const name = String(place.name || "").trim().toLowerCase();
  const country = String(place.country_code || place.country || "").trim().toLowerCase();
  const admin1 = String(place.admin1 || "").trim().toLowerCase();
  const lat = Number(place.latitude).toFixed(2);
  const lon = Number(place.longitude).toFixed(2);
  return `city:${name}:${country}:${admin1}:${lat}:${lon}`;
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE };

    const parsed = JSON.parse(raw);
    if (!isObject(parsed)) return { ...DEFAULT_STATE };

    const geoLocation = normalizeGeoLocation(parsed.geoLocation);
    const cities = Array.isArray(parsed.cities)
      ? parsed.cities.map(normalizeCity).filter(Boolean)
      : [];

    const availableIds = new Set([
      ...(geoLocation ? ["geo"] : []),
      ...cities.map((city) => city.id)
    ]);

    let activeLocationId = typeof parsed.activeLocationId === "string" ? parsed.activeLocationId : null;
    if (!activeLocationId || !availableIds.has(activeLocationId)) {
      if (geoLocation) {
        activeLocationId = "geo";
      } else if (cities.length > 0) {
        activeLocationId = cities[0].id;
      } else {
        activeLocationId = null;
      }
    }

    return {
      activeLocationId,
      geoLocation,
      cities
    };
  } catch (error) {
    console.warn("Не удалось прочитать сохраненное состояние:", error);
    return { ...DEFAULT_STATE };
  }
}

export function saveState(state) {
  const safeState = {
    activeLocationId: typeof state.activeLocationId === "string" ? state.activeLocationId : null,
    geoLocation: normalizeGeoLocation(state.geoLocation),
    cities: Array.isArray(state.cities) ? state.cities.map(normalizeCity).filter(Boolean) : []
  };

  localStorage.setItem(STORAGE_KEY, JSON.stringify(safeState));
}

export function clearState() {
  localStorage.removeItem(STORAGE_KEY);
}

export function getActiveLocation(state) {
  if (!state) return null;
  if (state.activeLocationId === "geo") {
    return state.geoLocation;
  }
  return state.cities.find((city) => city.id === state.activeLocationId) || state.geoLocation || state.cities[0] || null;
}

export function upsertCity(state, city) {
  const normalized = normalizeCity(city);
  if (!normalized) return state;

  const existingIndex = state.cities.findIndex((item) => item.id === normalized.id);
  const nextCities = [...state.cities];

  if (existingIndex >= 0) {
    nextCities[existingIndex] = { ...nextCities[existingIndex], ...normalized };
  } else {
    nextCities.push(normalized);
  }

  return {
    ...state,
    cities: nextCities
  };
}
