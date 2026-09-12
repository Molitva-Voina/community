const { errors } = require('../errors/app-error');

async function requestJson(url, options, timeoutMs, dependency) {
  try {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      if (response.status === 404) return null;
      throw new Error(`${dependency} responded ${response.status}`);
    }
    return response.status === 204 ? null : response.json();
  } catch (error) {
    if (error?.statusCode) throw error;
    throw errors.unavailable('DEPENDENCY_UNAVAILABLE', `${dependency} временно недоступен`);
  }
}

module.exports = { requestJson };
