const GEOCODING_BASE_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_BASE_URL = "https://api.open-meteo.com/v1/forecast";
const REVERSE_GEOCODING_BASE_URL = "https://geocoding-api.open-meteo.com/v1/reverse";
const REQUEST_TIMEOUT_MS = 10000;

const WEATHER_CODE_MAP = {
  0: { description: "Ясно", icon: "sun" },
  1: { description: "Преимущественно ясно", icon: "partly-cloudy" },
  2: { description: "Переменная облачность", icon: "partly-cloudy" },
  3: { description: "Пасмурно", icon: "cloud" },
  45: { description: "Туман", icon: "fog" },
  48: { description: "Изморозь", icon: "fog" },
  51: { description: "Лёгкая морось", icon: "drizzle" },
  53: { description: "Морось", icon: "drizzle" },
  55: { description: "Сильная морось", icon: "rain" },
  56: { description: "Ледяная морось", icon: "drizzle" },
  57: { description: "Сильная ледяная морось", icon: "rain" },
  61: { description: "Небольшой дождь", icon: "rain" },
  63: { description: "Дождь", icon: "rain" },
  65: { description: "Сильный дождь", icon: "rain" },
  66: { description: "Ледяной дождь", icon: "rain" },
  67: { description: "Сильный ледяной дождь", icon: "rain" },
  71: { description: "Небольшой снег", icon: "snow" },
  73: { description: "Снег", icon: "snow" },
  75: { description: "Сильный снег", icon: "snow" },
  77: { description: "Снежные зёрна", icon: "snow" },
  80: { description: "Небольшой ливень", icon: "drizzle" },
  81: { description: "Ливень", icon: "rain" },
  82: { description: "Сильный ливень", icon: "rain" },
  85: { description: "Небольшой снегопад", icon: "snow" },
  86: { description: "Сильный снегопад", icon: "snow" },
  95: { description: "Гроза", icon: "thunder" },
  96: { description: "Гроза с градом", icon: "thunder" },
  99: { description: "Сильная гроза с градом", icon: "thunder" }
};

const ICON_FILES = new Set([
  "sun", "moon", "partly-cloudy", "partly-cloudy-night",
  "cloud", "fog", "drizzle", "rain", "snow", "thunder", "unknown"
]);

export class HttpError extends Error {
  constructor(message, { status = 0, url = "", cause = null } = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.url = url;
    this.cause = cause;
  }
}

function buildUrl(baseUrl, params) {
  const url = new URL(baseUrl);
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") return;
    url.searchParams.set(key, String(value));
  });
  return url.toString();
}

async function fetchJson(url, { timeoutMs = REQUEST_TIMEOUT_MS, signal, forceRefresh = false } = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error("timeout")), timeoutMs);

  const abortHandler = () => controller.abort(signal?.reason || new Error("aborted"));
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      throw new HttpError("Запрос был отменён.", { url, cause: signal.reason });
    }
    signal.addEventListener("abort", abortHandler, { once: true });
  }

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { "Accept": "application/json" },
      signal: controller.signal,
      cache: forceRefresh ? "no-store" : "default"
    });

    if (!response.ok) {
      throw new HttpError(`Сервер вернул ошибку (${response.status}).`, {
        status: response.status,
        url
      });
    }

    return await response.json();
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }

    if (error?.name === "AbortError") {
      const reason = controller.signal.reason;
      if (reason && reason.message === "timeout") {
        throw new HttpError("Превышено время ожидания ответа от сервера.", { url, cause: error });
      }
      throw new HttpError("Запрос был отменён.", { url, cause: error });
    }

    throw new HttpError("Не удалось выполнить запрос к серверу погоды.", { url, cause: error });
  } finally {
    clearTimeout(timeoutId);
    if (signal) {
      signal.removeEventListener("abort", abortHandler);
    }
  }
}

export function getWeatherPresentation(weatherCode) {
  return WEATHER_CODE_MAP[Number(weatherCode)] || { description: "Неизвестно", icon: "unknown" };
}

export function getWeatherIconSrc(iconName, { isDay = true } = {}) {
  let name = ICON_FILES.has(iconName) ? iconName : "unknown";
  if (!isDay) {
    if (name === "sun") name = "moon";
    if (name === "partly-cloudy") name = "partly-cloudy-night";
  }
  return `./assets/icons/${name}.svg`;
}

export function formatCoordinates(latitude, longitude) {
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return "";
  const latLabel = `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? "с.ш." : "ю.ш."}`;
  const lonLabel = `${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? "в.д." : "з.д."}`;
  return `${latLabel}, ${lonLabel}`;
}

export function formatPlaceSecondary(place) {
  const parts = [place?.admin1, place?.country].map((part) => (typeof part === "string" ? part.trim() : "")).filter(Boolean);
  return parts.join(", ");
}

function normalizeGeocodingResult(item) {
  if (!item || typeof item !== "object") return null;
  const name = typeof item.name === "string" ? item.name.trim() : "";
  const latitude = Number(item.latitude);
  const longitude = Number(item.longitude);
  if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }

  return {
    id: typeof item.id !== "undefined" ? String(item.id) : `${name}-${latitude}-${longitude}`,
    name,
    latitude,
    longitude,
    country: typeof item.country === "string" ? item.country : "",
    countryCode: typeof item.country_code === "string" ? item.country_code : "",
    admin1: typeof item.admin1 === "string" ? item.admin1 : "",
    timezone: typeof item.timezone === "string" ? item.timezone : ""
  };
}

export async function searchCities(query, { count = 6, language = "ru", signal } = {}) {
  const normalizedQuery = String(query || "").trim();
  if (normalizedQuery.length < 2) {
    return [];
  }

  const url = buildUrl(GEOCODING_BASE_URL, {
    name: normalizedQuery,
    count,
    language,
    format: "json"
  });

  const data = await fetchJson(url, { signal });
  const results = Array.isArray(data?.results) ? data.results : [];
  return results.map(normalizeGeocodingResult).filter(Boolean);
}

export async function reverseGeocode(latitude, longitude, { language = "ru", signal } = {}) {
  const url = buildUrl(REVERSE_GEOCODING_BASE_URL, {
    latitude,
    longitude,
    count: 1,
    language,
    format: "json"
  });

  try {
    const data = await fetchJson(url, { signal });
    const results = Array.isArray(data?.results) ? data.results : [];
    return normalizeGeocodingResult(results[0]) || null;
  } catch (error) {
    // Reverse geocoding is optional for the "current location" label.
    console.warn("Reverse geocoding failed:", error);
    return null;
  }
}

function normalizeForecastResponse(data) {
  const current = data?.current;
  const daily = data?.daily;
  const hourly = data?.hourly;

  if (!current || !daily || !Array.isArray(daily.time)) {
    throw new HttpError("Сервер вернул неожиданный формат данных о погоде.");
  }

  const currentUnits = data?.current_units || {};
  const dailyUnits = data?.daily_units || {};
  const hourlyUnits = data?.hourly_units || {};

  const currentWeather = {
    time: current.time,
    temperature: current.temperature_2m,
    apparentTemperature: current.apparent_temperature,
    humidity: current.relative_humidity_2m,
    windSpeed: current.wind_speed_10m,
    weatherCode: current.weather_code,
    isDay: current.is_day,
    pressure: null,
    units: {
      temperature: currentUnits.temperature_2m || "°C",
      apparentTemperature: currentUnits.apparent_temperature || "°C",
      humidity: currentUnits.relative_humidity_2m || "%",
      windSpeed: currentUnits.wind_speed_10m || "км/ч",
      pressure: hourlyUnits.surface_pressure || "гПа"
    }
  };

  // Open-Meteo current block does not always include pressure; take nearest hourly value.
  if (Array.isArray(hourly?.time) && Array.isArray(hourly?.surface_pressure)) {
    const currentTime = String(current.time);
    let index = hourly.time.findIndex((time) => String(time) === currentTime);
    if (index < 0) {
      // Fallback: find the last hourly slot not later than current time.
      for (let i = hourly.time.length - 1; i >= 0; i -= 1) {
        if (String(hourly.time[i]) <= currentTime) {
          index = i;
          break;
        }
      }
    }
    if (index >= 0 && typeof hourly.surface_pressure[index] === "number") {
      currentWeather.pressure = hourly.surface_pressure[index];
    }
  }

  const days = daily.time.slice(0, 3).map((date, index) => ({
    date,
    weatherCode: daily.weather_code?.[index],
    tempMax: daily.temperature_2m_max?.[index],
    tempMin: daily.temperature_2m_min?.[index],
    apparentMax: daily.apparent_temperature_max?.[index],
    apparentMin: daily.apparent_temperature_min?.[index],
    windSpeedMax: daily.wind_speed_10m_max?.[index],
    units: {
      temperature: dailyUnits.temperature_2m_max || "°C",
      windSpeed: dailyUnits.wind_speed_10m_max || "км/ч"
    }
  }));

  return {
    latitude: data.latitude,
    longitude: data.longitude,
    timezone: data.timezone,
    timezoneAbbreviation: data.timezone_abbreviation,
    fetchedAt: new Date().toISOString(),
    current: currentWeather,
    daily: days
  };
}

export async function fetchForecast(latitude, longitude, { signal, forceRefresh = false } = {}) {
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error("Некорректные координаты для запроса погоды.");
  }

  const url = buildUrl(FORECAST_BASE_URL, {
    latitude: lat,
    longitude: lon,
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day",
    hourly: "surface_pressure",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,wind_speed_10m_max",
    timezone: "auto",
    forecast_days: 3
  });

  const data = await fetchJson(url, { signal, forceRefresh });
  return normalizeForecastResponse(data);
}
