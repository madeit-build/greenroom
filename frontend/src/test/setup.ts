import "@testing-library/jest-dom/vitest";

// jsdom has no matchMedia; the app's theme resolver and Radix components need it.
if (!window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList;
}

// jsdom has no ResizeObserver; Radix's ScrollArea (used by the inbox pane and
// the context drawer) needs one on mount. Promoted here from the per-test
// polyfills those two seams' own test files used to carry.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
}
