import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => cleanup());

// Node 26's incomplete native localStorage can shadow jsdom's Storage.
const localValues = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
        getItem: (key: string) => localValues.get(key) ?? null,
        setItem: (key: string, value: string) => localValues.set(key, String(value)),
        removeItem: (key: string) => localValues.delete(key),
        clear: () => localValues.clear(),
        key: (index: number) => [...localValues.keys()][index] ?? null,
        get length() {
            return localValues.size;
        },
    },
});

// jsdom lacks these browser APIs; Radix UI and our layout hooks call them.
Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
    }),
});

globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

Element.prototype.scrollIntoView = vi.fn();
Element.prototype.hasPointerCapture = vi.fn(() => false);
Element.prototype.releasePointerCapture = vi.fn();
document.execCommand = vi.fn(() => true);
