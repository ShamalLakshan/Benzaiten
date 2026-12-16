import { App, PluginSettingTab, Setting } from "obsidian";
import { BUILTIN_PALETTES } from "../ergonomics/palettes";
import type BookReaderPlugin from "../main";
import {
  FontFamilyChoice,
  LayoutMode,
  PaletteId,
  SidecarTopology,
  ViewMode,
} from "../types";

export class BookReaderSettingTab extends PluginSettingTab {
  private plugin: BookReaderPlugin;

  constructor(app: App, plugin: BookReaderPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.plugin.settings;

    // 1. Format Handling & Sidecars
    new Setting(containerEl)
      .setName("Files, interception, and Markdown sidecars")
      .setHeading();

    new Setting(containerEl)
      .setName("Open PDFs in Benzaiten by default")
      .setDesc(
        "Intercept PDF files automatically into Benzaiten (you can always switch back to Obsidian's native PDF viewer via context menu or the More menu)."
      )
      .addToggle((t) =>
        t.setValue(s.interceptPdfByDefault).onChange(async (v) => {
          s.interceptPdfByDefault = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Open EPUBs in Benzaiten")
      .setDesc("Associate .epub files with Benzaiten.")
      .addToggle((t) =>
        t.setValue(s.interceptEpubByDefault).onChange(async (v) => {
          s.interceptEpubByDefault = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Sidecar Storage Mode")
      .setDesc("Co-located puts Book.notes.md beside the book; Centralized puts all notes in one folder.")
      .addDropdown((d) =>
        d
          .addOption("co-located", "Co-Located (beside book)")
          .addOption("centralized", "Centralized Mirror Folder")
          .setValue(s.sidecarTopology)
          .onChange(async (v) => {
            s.sidecarTopology = v as SidecarTopology;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Sidecar Filename Suffix")
      .setDesc("Default: .notes.md")
      .addText((t) =>
        t.setValue(s.sidecarSuffix).onChange(async (v) => {
          s.sidecarSuffix = v.trim() || ".notes.md";
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Centralized Notes Folder")
      .setDesc("Used when Sidecar Storage Mode is Centralized.")
      .addText((t) =>
        t.setValue(s.centralizedFolder).onChange(async (v) => {
          s.centralizedFolder = v.trim() || "ReadingNotes";
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Snips Subfolder Name")
      .setDesc("Folder for exported PNG area snips.")
      .addText((t) =>
        t.setValue(s.snipsSubfolder).onChange(async (v) => {
          s.snipsSubfolder = v.trim() || "Snips";
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Keep co-located sidecars renamed with book")
      .addToggle((t) =>
        t.setValue(s.keepSidecarRenamedWithBook).onChange(async (v) => {
          s.keepSidecarRenamedWithBook = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Auto-relink moved books by fingerprint & partial hash")
      .addToggle((t) =>
        t.setValue(s.autoRelinkByFingerprint).onChange(async (v) => {
          s.autoRelinkByFingerprint = v;
          await this.plugin.saveSettings();
        })
      );

    // 2. Eye-Safe Palettes & Display
    new Setting(containerEl)
      .setName("Eye-safe palettes and PDF rendering")
      .setHeading();

    new Setting(containerEl)
      .setName("Reading Palette")
      .addDropdown((d) => {
        for (const p of Object.values(BUILTIN_PALETTES)) {
          d.addOption(p.id, `${p.name} (${p.contrastRatio}:1)`);
        }
        d.addOption("custom", "Custom Hex Palette");
        d.setValue(s.paletteId).onChange(async (v) => {
          s.paletteId = v as PaletteId;
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenReaders();
        });
      });

    new Setting(containerEl)
      .setName("Custom Palette Colors (Background / Foreground / Accent)")
      .addText((t) =>
        t.setValue(s.customBackground).onChange(async (v) => {
          s.customBackground = v.trim();
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenReaders();
        })
      )
      .addText((t) =>
        t.setValue(s.customForeground).onChange(async (v) => {
          s.customForeground = v.trim();
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenReaders();
        })
      )
      .addText((t) =>
        t.setValue(s.customAccent).onChange(async (v) => {
          s.customAccent = v.trim();
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenReaders();
        })
      );

    new Setting(containerEl)
      .setName("Enable 256-Entry Image-Safe LUT for Fixed PDFs")
      .setDesc("Remaps paper and ink colors cleanly while protecting photos & diagrams.")
      .addToggle((t) =>
        t.setValue(s.lutEnabled).onChange(async (v) => {
          s.lutEnabled = v;
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenReaders();
        })
      );

    new Setting(containerEl)
      .setName("Ink Weight / Gamma Control")
      .setDesc("Increase above 1.0 to thicken thin or washed-out PDF fonts.")
      .addSlider((sl) =>
        sl
          .setLimits(0.6, 2.2, 0.05)
          .setValue(s.inkWeightGamma)
          .setDynamicTooltip()
          .onChange(async (v) => {
            s.inkWeightGamma = v;
            await this.plugin.saveSettings();
            await this.plugin.refreshOpenReaders();
          })
      );

    new Setting(containerEl)
      .setName("Preserve Original Images in Dark/Sepia LUT")
      .addToggle((t) =>
        t.setValue(s.preserveImagesInDarkLut).onChange(async (v) => {
          s.preserveImagesInDarkLut = v;
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenReaders();
        })
      );

    new Setting(containerEl)
      .setName("Auto-Skip Already Dark Pages (Covers / Dark Plates)")
      .addToggle((t) =>
        t.setValue(s.darkPageAutoSkip).onChange(async (v) => {
          s.darkPageAutoSkip = v;
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenReaders();
        })
      );

    new Setting(containerEl)
      .setName("Auto-Crop PDF Margins by Default")
      .addToggle((t) =>
        t.setValue(s.autoCropByDefault).onChange(async (v) => {
          s.autoCropByDefault = v;
          await this.plugin.saveSettings();
        })
      );

    // 3. Layout, Typography & Liquid Mode
    new Setting(containerEl)
      .setName("Layout, typography, and Liquid Mode")
      .setHeading();

    new Setting(containerEl)
      .setName("Default Desktop PDF View Mode")
      .addDropdown((d) =>
        d
          .addOption("fixed", "Fixed Auto-Cropped")
          .addOption("liquid", "Reflowable Liquid Mode")
          .setValue(s.defaultDesktopPdfViewMode)
          .onChange(async (v) => {
            s.defaultDesktopPdfViewMode = v as ViewMode;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Auto-Liquid Mode on Phone-Width Viewports (< 640px)")
      .addToggle((t) =>
        t.setValue(s.autoLiquidOnNarrowViewport).onChange(async (v) => {
          s.autoLiquidOnNarrowViewport = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Default Layout Mode")
      .addDropdown((d) =>
        d
          .addOption("single-scroll", "Single Page Continuous Scroll")
          .addOption("single-snap", "Single Page Discrete Snap")
          .addOption("two-page-spread", "Two-Page Spread")
          .setValue(s.defaultLayoutMode)
          .onChange(async (v) => {
            s.defaultLayoutMode = v as LayoutMode;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Font Family (EPUB & Liquid Mode)")
      .addDropdown((d) =>
        d
          .addOption("literata", "Literata (Book Serif)")
          .addOption("atkinson", "Atkinson Hyperlegible")
          .addOption("charis", "Charis SIL")
          .addOption("system-serif", "System Serif")
          .addOption("system-sans", "System Sans")
          .setValue(s.fontFamily)
          .onChange(async (v) => {
            s.fontFamily = v as FontFamilyChoice;
            await this.plugin.saveSettings();
            await this.plugin.refreshOpenReaders();
          })
      );

    new Setting(containerEl)
      .setName("Line Measure (Characters per Line, 100+ fills full width)")
      .addSlider((sl) =>
        sl
          .setLimits(45, 110, 1)
          .setValue(s.lineMeasureCh)
          .setDynamicTooltip()
          .onChange(async (v) => {
            s.lineMeasureCh = v;
            await this.plugin.saveSettings();
            await this.plugin.refreshOpenReaders();
          })
      );

    new Setting(containerEl)
      .setName("Font Size (px)")
      .addSlider((sl) =>
        sl
          .setLimits(12, 32, 1)
          .setValue(s.fontSizePx)
          .setDynamicTooltip()
          .onChange(async (v) => {
            s.fontSizePx = v;
            await this.plugin.saveSettings();
            await this.plugin.refreshOpenReaders();
          })
      );

    new Setting(containerEl)
      .setName("Line Height")
      .addSlider((sl) =>
        sl
          .setLimits(1.3, 2.1, 0.05)
          .setValue(s.lineHeight)
          .setDynamicTooltip()
          .onChange(async (v) => {
            s.lineHeight = v;
            await this.plugin.saveSettings();
            await this.plugin.refreshOpenReaders();
          })
      );

    new Setting(containerEl)
      .setName("Hyphenation (EPUB & Liquid Mode)")
      .addToggle((t) =>
        t.setValue(s.hyphenation).onChange(async (v) => {
          s.hyphenation = v;
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenReaders();
        })
      );

    new Setting(containerEl)
      .setName("Dark-Mode Optical Font Compensation")
      .setDesc("Slightly softens weight and widens letter-spacing on dark backgrounds to curb halation.")
      .addToggle((t) =>
        t.setValue(s.darkModeOpticalCompensation).onChange(async (v) => {
          s.darkModeOpticalCompensation = v;
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenReaders();
        })
      );

    // 4. Comfort & Mobile
    new Setting(containerEl)
      .setName("Eye comfort, mobile touch, and templates")
      .setHeading();

    new Setting(containerEl)
      .setName("Viewport Brightness Overlay")
      .addSlider((sl) =>
        sl
          .setLimits(0.4, 1.0, 0.05)
          .setValue(s.viewportBrightness)
          .setDynamicTooltip()
          .onChange(async (v) => {
            s.viewportBrightness = v;
            await this.plugin.saveSettings();
            await this.plugin.refreshOpenReaders();
          })
      );

    new Setting(containerEl)
      .setName("Viewport Warmth (Blue-Light Filter)")
      .addSlider((sl) =>
        sl
          .setLimits(0, 0.55, 0.05)
          .setValue(s.viewportWarmth)
          .setDynamicTooltip()
          .onChange(async (v) => {
            s.viewportWarmth = v;
            await this.plugin.saveSettings();
            await this.plugin.refreshOpenReaders();
          })
      );

    new Setting(containerEl)
      .setName("20-20-20 Eye-Break Reminder")
      .addToggle((t) =>
        t.setValue(s.eyeBreakReminderEnabled).onChange(async (v) => {
          s.eyeBreakReminderEnabled = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Track Active Reading Time")
      .addToggle((t) =>
        t.setValue(s.trackSessionTime).onChange(async (v) => {
          s.trackSessionTime = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Mobile immersive reading")
      .setDesc(
        "Auto-hide Obsidian top header, reader toolbar, and bottom navbar while reading on mobile (tap center of page or bottom bar to toggle controls)."
      )
      .addToggle((t) =>
        t.setValue(s.mobileImmersiveMode).onChange(async (v) => {
          s.mobileImmersiveMode = v;
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenReaders();
        })
      );

    new Setting(containerEl)
      .setName("Mobile Tap Zones (Left=Prev, Center=HUD, Right=Next)")
      .addToggle((t) =>
        t.setValue(s.mobileTapZonesEnabled).onChange(async (v) => {
          s.mobileTapZonesEnabled = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Mobile Horizontal Swipe Navigation")
      .addToggle((t) =>
        t.setValue(s.mobileSwipeNavigation).onChange(async (v) => {
          s.mobileSwipeNavigation = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Mobile Max Canvas DPR")
      .setDesc("Caps pixel ratio on phones to prevent WebView OOM crashes (default 2.0).")
      .addSlider((sl) =>
        sl
          .setLimits(1, 3, 0.25)
          .setValue(s.mobileMaxDpr)
          .setDynamicTooltip()
          .onChange(async (v) => {
            s.mobileMaxDpr = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Library Include Folders (comma-separated, blank = whole vault)")
      .addText((t) =>
        t.setValue(s.libraryIncludeFolders.join(", ")).onChange(async (v) => {
          s.libraryIncludeFolders = v
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean);
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Library Exclude Folders (comma-separated)")
      .addText((t) =>
        t.setValue(s.libraryExcludeFolders.join(", ")).onChange(async (v) => {
          s.libraryExcludeFolders = v
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean);
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Citation Copy Template")
      .setDesc("Variables: {{quote}}, {{title}}, {{author}}, {{location}}, {{page}}, {{sidecarFile}}, {{anchorId}}")
      .addTextArea((t) =>
        t.setValue(s.citationTemplate).onChange(async (v) => {
          s.citationTemplate = v;
          await this.plugin.saveSettings();
        })
      );

    // 5. Semantic Highlight Slots
    new Setting(containerEl)
      .setName("Semantic highlight categories (keys 1–6)")
      .setHeading();
    for (const cat of s.highlightCategories) {
      new Setting(containerEl)
        .setName(`Slot ${cat.slot} (Key ${cat.slot})`)
        .addText((t) =>
          t
            .setPlaceholder("Label")
            .setValue(cat.label)
            .onChange(async (v) => {
              cat.label = v.trim() || cat.label;
              await this.plugin.saveSettings();
            })
        )
        .addColorPicker((cp) =>
          cp.setValue(cat.color).onChange(async (v) => {
            cat.color = v;
            await this.plugin.saveSettings();
            await this.plugin.refreshOpenReaders();
          })
        );
    }
  }
}
