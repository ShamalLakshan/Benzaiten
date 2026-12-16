/**
 * Runtime polyfills for older Android System WebView versions (prior to Chrome 119 / 128)
 * used by modern pdfjs-dist and foliate-js builds.
 */
export function applyWebViewPolyfills(): void {
  const promiseCtor = Promise as unknown as {
    withResolvers?: <T>() => {
      promise: Promise<T>;
      resolve: (value: T | PromiseLike<T>) => void;
      reject: (reason?: unknown) => void;
    };
  };

  if (typeof promiseCtor.withResolvers !== "function") {
    promiseCtor.withResolvers = function <T>() {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
  }

  const mapProto = Map.prototype as unknown as {
    getOrInsertComputed?: <K, V>(
      this: Map<K, V>,
      key: K,
      callbackFn: (key: K) => V
    ) => V;
    getOrInsert?: <K, V>(this: Map<K, V>, key: K, defaultValue: V) => V;
  };

  if (typeof mapProto.getOrInsertComputed !== "function") {
    mapProto.getOrInsertComputed = function <K, V>(
      this: Map<K, V>,
      key: K,
      callbackFn: (key: K) => V
    ): V {
      if (this.has(key)) {
        return this.get(key) as V;
      }
      const value = callbackFn(key);
      this.set(key, value);
      return value;
    };
  }

  if (typeof mapProto.getOrInsert !== "function") {
    mapProto.getOrInsert = function <K, V>(
      this: Map<K, V>,
      key: K,
      defaultValue: V
    ): V {
      if (this.has(key)) {
        return this.get(key) as V;
      }
      this.set(key, defaultValue);
      return defaultValue;
    };
  }

  const urlCtor = URL as unknown as {
    parse?: (url: string | URL, base?: string | URL) => URL | null;
  };

  if (typeof urlCtor.parse !== "function") {
    urlCtor.parse = function (url: string | URL, base?: string | URL): URL | null {
      try {
        return base !== undefined ? new URL(url, base) : new URL(url);
      } catch {
        return null;
      }
    };
  }

  const objCtor = Object as unknown as {
    groupBy?: <T, K extends PropertyKey>(
      items: Iterable<T>,
      keySelector: (item: T, index: number) => K
    ) => Record<PropertyKey, T[]>;
  };

  if (typeof objCtor.groupBy !== "function") {
    objCtor.groupBy = function <T, K extends PropertyKey>(
      items: Iterable<T>,
      keySelector: (item: T, index: number) => K
    ): Record<PropertyKey, T[]> {
      const out: Record<PropertyKey, T[]> = Object.create(null);
      let idx = 0;
      for (const item of items) {
        const key = keySelector(item, idx++);
        if (!out[key]) out[key] = [];
        out[key].push(item);
      }
      return out;
    };
  }

  const mapCtor = Map as unknown as {
    groupBy?: <T, K>(
      items: Iterable<T>,
      keySelector: (item: T, index: number) => K
    ) => Map<K, T[]>;
  };

  if (typeof mapCtor.groupBy !== "function") {
    mapCtor.groupBy = function <T, K>(
      items: Iterable<T>,
      keySelector: (item: T, index: number) => K
    ): Map<K, T[]> {
      const out = new Map<K, T[]>();
      let idx = 0;
      for (const item of items) {
        const key = keySelector(item, idx++);
        const bucket = out.get(key);
        if (bucket) bucket.push(item);
        else out.set(key, [item]);
      }
      return out;
    };
  }

  const arrProto = Array.prototype as unknown as {
    findLastIndex?: <T>(
      this: T[],
      predicate: (value: T, index: number, obj: T[]) => unknown,
      thisArg?: unknown
    ) => number;
    findLast?: <T>(
      this: T[],
      predicate: (value: T, index: number, obj: T[]) => unknown,
      thisArg?: unknown
    ) => T | undefined;
  };

  if (typeof arrProto.findLastIndex !== "function") {
    Object.defineProperty(Array.prototype, "findLastIndex", {
      value: function <T>(
        this: T[],
        predicate: (value: T, index: number, obj: T[]) => unknown,
        thisArg?: unknown
      ): number {
        for (let i = this.length - 1; i >= 0; i--) {
          if (predicate.call(thisArg, this[i], i, this)) return i;
        }
        return -1;
      },
      configurable: true,
      writable: true,
    });
  }

  if (typeof arrProto.findLast !== "function") {
    Object.defineProperty(Array.prototype, "findLast", {
      value: function <T>(
        this: T[],
        predicate: (value: T, index: number, obj: T[]) => unknown,
        thisArg?: unknown
      ): T | undefined {
        for (let i = this.length - 1; i >= 0; i--) {
          if (predicate.call(thisArg, this[i], i, this)) return this[i];
        }
        return undefined;
      },
      configurable: true,
      writable: true,
    });
  }

  if (typeof globalThis.visualViewport === "undefined") {
    try {
      Object.defineProperty(globalThis, "visualViewport", {
        value: { scale: 1 },
        configurable: true,
        writable: true,
      });
    } catch {
      // Ignore if environment forbids defining visualViewport
    }
  }
}

/**
 * Self-contained polyfill snippet prepended to the inlined PDF.js Web Worker
 * so worker threads inside older Android WebViews also have modern builtins.
 */
export const WORKER_POLYFILL_PREAMBLE = `
(function() {
  if (typeof Promise.withResolvers !== "function") {
    Promise.withResolvers = function() {
      var resolve, reject;
      var promise = new Promise(function(res, rej) {
        resolve = res;
        reject = rej;
      });
      return { promise: promise, resolve: resolve, reject: reject };
    };
  }
  if (typeof Map.prototype.getOrInsertComputed !== "function") {
    Map.prototype.getOrInsertComputed = function(key, callbackFn) {
      if (this.has(key)) return this.get(key);
      var value = callbackFn(key);
      this.set(key, value);
      return value;
    };
  }
  if (typeof Map.prototype.getOrInsert !== "function") {
    Map.prototype.getOrInsert = function(key, defaultValue) {
      if (this.has(key)) return this.get(key);
      this.set(key, defaultValue);
      return defaultValue;
    };
  }
  if (typeof URL.parse !== "function") {
    URL.parse = function(u, base) {
      try {
        return base !== undefined ? new URL(u, base) : new URL(u);
      } catch (e) {
        return null;
      }
    };
  }
})();
`;
