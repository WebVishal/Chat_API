export function logInfo(scope, message, meta) {
  const entry = {
    ts: new Date().toISOString(),
    level: 'info',
    scope,
    message,
    ...(meta || {}),
  };
  console.log(JSON.stringify(entry));
}

export function logError(scope, message, meta) {
  const entry = {
    ts: new Date().toISOString(),
    level: 'error',
    scope,
    message,
    ...(meta || {}),
  };
  console.error(JSON.stringify(entry));
}
