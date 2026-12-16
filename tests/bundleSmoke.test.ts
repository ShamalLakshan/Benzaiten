import { existsSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as obsidianMock from "./mocks/obsidian";

describe("Production Bundle (main.js) Smoke & Startup Latency", () => {
  it("loads main.js cleanly in JSDOM and completes onload() in < 30ms without Node/Electron requires", async () => {
    const mainJsPath = path.resolve(import.meta.dirname, "..", "main.js");
    expect(existsSync(mainJsPath)).toBe(true);

    const origLoad = (Module as unknown as {
      _load: (req: string, parent: unknown, isMain: boolean) => unknown;
    })._load;

    (Module as unknown as {
      _load: (req: string, parent: unknown, isMain: boolean) => unknown;
    })._load = function (req: string, parent: unknown, isMain: boolean) {
      if (req === "obsidian") return obsidianMock;
      return origLoad.call(this, req, parent, isMain);
    };

    try {
      const mod = require(mainJsPath) as { default: new () => unknown };
      const PluginCtor = mod.default as new () => {
        app: unknown;
        manifest: unknown;
        loadData: () => Promise<unknown>;
        saveData: (d: unknown) => Promise<void>;
        registerView: (id: string, cb: unknown) => void;
        registerExtensions: (exts: string[], viewType: string) => void;
        addRibbonIcon: () => void;
        addSettingTab: () => void;
        addCommand: (cmd: unknown) => void;
        registerHoverLinkSource: () => void;
        registerObsidianProtocolHandler: () => void;
        onload: () => Promise<void>;
        onunload: () => void;
      };

      const registeredViews: string[] = [];
      const registeredExts: string[][] = [];
      const commands: unknown[] = [];

      const instance = new PluginCtor();
      instance.manifest = { id: "benzaiten", dir: ".obsidian/plugins/benzaiten" };
      instance.app = {
        vault: {
          configDir: ".obsidian",
          adapter: { exists: async () => false, read: async () => "", write: async () => {}, mkdir: async () => {} },
          on: () => ({}),
        },
        workspace: {
          on: () => ({}),
          getLeavesOfType: () => [],
        },
      };
      instance.loadData = async () => null;
      instance.saveData = async () => {};
      instance.registerView = (id: string) => registeredViews.push(id);
      instance.registerExtensions = (exts: string[]) => registeredExts.push(exts);
      instance.addRibbonIcon = () => {};
      instance.addSettingTab = () => {};
      instance.addCommand = (cmd: unknown) => commands.push(cmd);
      instance.registerHoverLinkSource = () => {};
      instance.registerObsidianProtocolHandler = () => {};

      const start = performance.now();
      await instance.onload();
      const elapsedMs = performance.now() - start;

      expect(registeredViews).toEqual(["benzaiten-reader-view", "benzaiten-library-view"]);
      expect(registeredExts).toEqual([["epub"]]);
      expect(commands.length).toBeGreaterThanOrEqual(8);
      expect(elapsedMs).toBeLessThan(30);

      instance.onunload();
    } finally {
      (Module as unknown as { _load: unknown })._load = origLoad;
    }
  });
});
