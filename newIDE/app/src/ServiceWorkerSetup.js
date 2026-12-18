// Service Workers are disabled in Nimi Apps (managed-web and web carriers).

export function isServiceWorkerSupported() {
  return false;
}

export function registerServiceWorker() {
  // No-op: Service Workers must not be registered inside Nimi.
}
