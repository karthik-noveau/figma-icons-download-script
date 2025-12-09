/**
 * download-assets.cjs
 * Download COMPONENT variants from Figma as SVG, grouped by component set.
 *
 * Result structure (example):
 * icons/
 *   dt-icons/
 *     size-22x22-stroke-width-bold.svg
 *     size-24x24-stroke-width-bold.svg
 *     size-32x32-stroke-width-bold.svg
 */

const fs = require("fs-extra");
const path = require("path");

// ==========================
// CONFIG
// ==========================

// ⛔️ In real use, move these to env vars and rotate this token.
const FIGMA_TOKEN = "figd_gzmS3ZzyG36w5CeLV1PY6Yn9QS-acDBH5DX1PLRf";
const FILE_ID = "BcV6RdjyVjPO91TTG0P7rw";

// base output dir
const OUTPUT_DIR = path.join(process.cwd(), "icons");

const headers = {
  "X-Figma-Token": FIGMA_TOKEN,
};

// ==========================
// UTILS
// ==========================

function sanitize(name) {
  if (!name) return "asset";
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Helper to call fetch and parse JSON with error handling
async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (e) {
    console.error("❌ Failed to parse JSON from:", url);
    console.error("Raw response:", text);
    throw e;
  }
}

// ==========================
// FETCH FIGMA DOCUMENT
// ==========================

async function fetchDocument() {
  const url = `https://api.figma.com/v1/files/${FILE_ID}?depth=3`;

  try {
    const body = await fetchJson(url, {
      method: "GET",
      headers,
    });

    if (!body || !body.document) {
      console.error("❌ No document in Figma response");
      return null;
    }

    return body.document; // has .children = pages (CANVAS nodes)
  } catch (err) {
    console.error("❌ Error fetching Figma document:", err.message);
    return null;
  }
}

// ==========================
// GET PAGES FROM DOCUMENT
// ==========================

function getPagesFromDocument(document) {
  if (!document || !Array.isArray(document.children)) return [];
  // All pages (CANVAS)
  return document.children.filter((node) => node.type === "CANVAS");
}

// ==========================
// GET COMPONENT VARIANTS FROM PAGES
// ==========================
//
// We are interested in:
//  - COMPONENT_SET (e.g. "DT - Icon")
//      - COMPONENT children (each variant)
//

function getComponentsFromPages(pages) {
  const nodes = [];
  if (!Array.isArray(pages)) return nodes;

  function walk(node, currentPageName, currentSetFolder) {
    if (!node || typeof node !== "object") return;

    // If this node is a COMPONENT_SET, treat it as a group/folder
    if (node.type === "COMPONENT_SET") {
      const rawSetName = node.name || "component-set";
      let setFolder = sanitize(rawSetName); // e.g. "dt-icon"

      // Optional: tweak specific set names
      if (setFolder === "dt-icon") {
        setFolder = "dt-icons"; // your example: icons/dt-icons/...
      }

      // Walk its children with this setFolder
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          walk(child, currentPageName, setFolder);
        }
      }
      return; // don't treat the set itself as an export target
    }

    // If this node is a COMPONENT inside a COMPONENT_SET
    if (node.type === "COMPONENT" && currentSetFolder) {
      const variantName = sanitize(node.name || "variant");
      nodes.push({
        id: node.id,
        folder: currentSetFolder, // e.g. "dt-icons"
        fileName: `${variantName}.svg`,
        page: sanitize(currentPageName || "root"),
      });
    }

    // Continue walking children
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        walk(child, currentPageName, currentSetFolder);
      }
    }
  }

  for (const page of pages) {
    const pageName = page.name || "page";
    walk(page, pageName, null);
  }

  return nodes;
}

// ==========================
// FETCH IMAGE URLS (SVG)
// ==========================

async function fetchUrls(ids, format) {
  const CHUNK = 100;
  const results = {};

  if (!ids.length) return results;

  for (let i = 0; i < 1; i += CHUNK) {
    const batchIds = ids.slice(i, i + CHUNK);
    const batch = batchIds.join(",");

    console.log("result ", results);

    const params = new URLSearchParams({
      ids: batch,
      format,
    });

    const url = `https://api.figma.com/v1/images/${FILE_ID}?${params.toString()}`;

    try {
      const body = await fetchJson(url, {
        method: "GET",
        headers,
      });

      if (!body) {
        console.warn("⚠️ /images API returned no data for batch:", batchIds);
      } else if (body.err) {
        console.warn(
          "⚠️ /images API error for batch:",
          batchIds,
          "err:",
          body.err
        );
      } else if (!body.images) {
        console.warn(
          "⚠️ /images API returned no 'images' field for batch:",
          batchIds
        );
        console.warn("   Raw response:", JSON.stringify(body, null, 2));
      } else {
        Object.assign(results, body.images);
      }
    } catch (err) {
      console.error(`❌ Error fetching ${format} URLs for batch`, batchIds);
      console.error(err.message);
    }

    await sleep(300);
  }

  console.log("final result ", results);

  return results;
}

// ==========================
// DOWNLOAD FILES
// ==========================

async function downloadAssets(urlMap, nodes) {
  if (!nodes.length) return;

  for (const node of nodes) {
    const url = urlMap[node.id];
    if (!url) continue; // not exportable / no URL

    // icons/<folder>/<fileName>
    const dir = path.join(OUTPUT_DIR, node.folder);
    fs.ensureDirSync(dir);

    const filePath = path.join(dir, node.fileName);

    try {
      const res = await fetch(url);
      if (!res.ok) {
        console.warn(
          `❌ Failed to download (${res.status}): ${filePath} -> ${url}`
        );
        continue;
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      await fs.writeFile(filePath, buffer);
      console.log(`✅ ${filePath}`);
    } catch (err) {
      console.warn(`❌ Failed to download: ${filePath}`);
      console.warn(err.message);
    }
  }
}

// ==========================
// MAIN
// ==========================

async function run() {
  console.log("📥 Fetching Figma document...");
  const document = await fetchDocument();

  if (!document) {
    console.error(
      "❌ No document returned. Check FIGMA_TOKEN and FILE_ID (access, team/org, etc)."
    );
    process.exit(1);
  }

  console.log("📄 Getting pages from document...");
  const pages = getPagesFromDocument(document);
  console.log(`✅ Found ${pages.length} page(s)`);

  if (!pages.length) {
    console.warn("⚠️ No pages found – check the FILE_ID or permissions.");
    return;
  }

  console.log("🔍 Getting components (variants) from pages...");
  const nodes = getComponentsFromPages(pages);
  console.log(`✅ Found ${nodes.length} variant components`);

  if (!nodes.length) {
    console.warn(
      "⚠️ 0 components collected – check that your icons are COMPONENT_SET → COMPONENT."
    );
    return;
  }

  const ids = nodes.map((n) => n.id);

  console.log("🖼 Fetching SVG urls for components...");
  const svgMap = await fetchUrls(ids, "svg");
  console.log("   SVG URLs resolved:", Object.keys(svgMap).length);

  console.log("⬇ Downloading SVG assets (by component set)...");
  await downloadAssets(svgMap, nodes);

  console.log("🎉 DONE! All component variants downloaded.");
}

run().catch((err) => {
  console.error("❌ Fatal Error:", err.message);
});
