import { describe, expect, it } from "vitest";
import { makeBook } from "foliate-js/view.js";
import { computePartialHash8kb } from "../src/persistence/fingerprint";
import { ReadingStateStore } from "../src/persistence/readingStateStore";
import { applyWebViewPolyfills } from "../src/utils/polyfills";

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Builds a valid uncompressed (STORE) EPUB ZIP archive in memory so foliate-js
 * can be exercised end-to-end without relying on external files.
 */
function buildTestEpubBytes(files: Array<{ name: string; content: string }>): ArrayBuffer {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const data = encoder.encode(file.content);
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const ldv = new DataView(local.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0, true);
    ldv.setUint16(8, 0, true); // STORE
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, data.length, true);
    ldv.setUint32(22, data.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(central.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(10, 0, true); // STORE
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, data.length, true);
    cdv.setUint32(24, data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, files.length, true);
  edv.setUint16(10, files.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const p of centralParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out.buffer;
}

describe("EPUB Parsing via foliate-js & ReadingStateStore Persistence", () => {
  it("parses a real EPUB archive with foliate-js metadata, TOC, and sections", async () => {
    applyWebViewPolyfills();

    const epubBuffer = buildTestEpubBytes([
      { name: "mimetype", content: "application/epub+zip" },
      {
        name: "META-INF/container.xml",
        content: `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
      },
      {
        name: "OEBPS/content.opf",
        content: `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:test-epub-12345</dc:identifier>
    <dc:title>Test Philosophy Book</dc:title>
    <dc:creator>Ada Lovelace</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`,
      },
      {
        name: "OEBPS/nav.xhtml",
        content: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Chapter 1: Foundations</a></li></ol></nav></body>
</html>`,
      },
      {
        name: "OEBPS/ch1.xhtml",
        content: `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body><h1>Chapter 1: Foundations</h1><p>This is an EPUB reading test paragraph.</p></body>
</html>`,
      },
    ]);

    const hash = await computePartialHash8kb(epubBuffer);
    expect(hash).toMatch(/^sha256:/);

    const file = new File([epubBuffer], "Test_Philosophy.epub", {
      type: "application/epub+zip",
    });
    const book = (await makeBook(file)) as {
      metadata: { title?: string; author?: unknown; identifier?: string };
      toc: Array<{ label: string; href: string }>;
      sections: Array<{ createDocument?: () => Promise<Document> }>;
    };

    expect(book.metadata.title).toBe("Test Philosophy Book");
    expect(book.metadata.identifier).toBe("urn:uuid:test-epub-12345");
    expect(book.toc[0].label).toBe("Chapter 1: Foundations");
    expect(book.sections.length).toBe(1);

    const doc = await book.sections[0].createDocument?.();
    expect(doc?.body.textContent).toContain("EPUB reading test paragraph");
  });

  it("persists, queries by fingerprint, renames, and flushes ReadingStateStore", async () => {
    const files = new Map<string, string>();
    const dirs = new Set<string>();
    const fakeApp = {
      vault: {
        adapter: {
          exists: async (p: string) => files.has(p) || dirs.has(p),
          read: async (p: string) => files.get(p) ?? "",
          write: async (p: string, data: string) => {
            files.set(p, data);
          },
          mkdir: async (p: string) => {
            dirs.add(p);
          },
        },
      },
    };

    const store = new ReadingStateStore(
      fakeApp as never,
      ".obsidian/plugins/benzaiten"
    );
    await store.load();
    store.upsertEntry(
      {
        filePath: "Books/1984.pdf",
        format: "pdf",
        title: "1984",
        author: "George Orwell",
        readingStatus: "reading",
        lastPage: 88,
        totalPages: 294,
        lastCfi: null,
        lastScrollRatio: 0.2,
        progressPercent: 29.9,
        viewMode: "fixed",
        layoutMode: "single-scroll",
        fitMode: "width",
        zoomLevel: 1.0,
        cropBox: null,
        autoCrop: true,
        columnOverride: "auto",
        contentHash: "sha256:deadbeef",
        pdfFingerprint: "fp-1984",
        totalReadingMinutes: 42,
        lastOpened: "2026-12-08T15:00:00Z",
        annotationCount: 3,
      },
      true
    );
    await store.flush();

    // Reload from simulated disk
    const reloaded = new ReadingStateStore(
      fakeApp as never,
      ".obsidian/plugins/benzaiten"
    );
    await reloaded.load();
    const hit = reloaded.findByFingerprintOrHash({ contentHash: "sha256:deadbeef" });
    expect(hit?.lastPage).toBe(88);

    reloaded.renamePath("Books/1984.pdf", "Archive/Orwell_1984.pdf");
    await reloaded.flush();
    expect(reloaded.getEntry("Archive/Orwell_1984.pdf")?.lastPage).toBe(88);
    expect(reloaded.getEntry("Books/1984.pdf")).toBeNull();
  });
});
