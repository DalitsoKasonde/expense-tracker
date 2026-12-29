/** jsdom here runs without localStorage, so tests that need one install this. */
export function installTestStorage(entries: Array<[string, string]> = []) {
  const store = new Map(entries);
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
  });
  return store;
}
