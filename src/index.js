#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { chromium } from "playwright";

// ── Config ──────────────────────────────────────────────────────────
const MAX_PER_SECTION = 30;
const MAX_LABEL_LEN = 80;
const MAX_TEXT_LEN = 4000;
const MAX_TABLE_ROWS = 50;

// ── Persistent browser session ──────────────────────────────────────
let browser = null;
let page = null;

async function ensureBrowser() {
  if (!browser || !browser.isConnected()) {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    });
    page = await context.newPage();
  }
  return page;
}

// ── DOM Filter ──────────────────────────────────────────────────────
function filterDOM() {
  const MAX_PER = 30;
  const MAX_LBL = 80;
  const INTERACTIVE = "a, button, input, select, textarea, [role='button'], [role='link'], [role='menuitem'], [role='tab'], [role='checkbox'], [role='radio'], [role='switch'], [role='combobox'], [role='searchbox'], [role='textbox'], [role='option'], [role='dialog'], [role='alert'], [role='alertdialog'], summary, details";

  function getSection(el) {
    if (el.closest("dialog, [role='dialog'], [role='alertdialog']")) return "dialog";
    if (el.closest("[role='alert'], [role='status']")) return "alert";
    if (el.closest("header, [role='banner']")) return "header";
    if (el.closest("nav, [role='navigation']")) return "nav";
    if (el.closest("main, [role='main']")) return "main";
    if (el.closest("aside, [role='complementary']")) return "sidebar";
    if (el.closest("footer, [role='contentinfo']")) return "footer";
    return "page";
  }

  function getLabel(el) {
    var a = el.getAttribute("aria-label");
    if (a) return a.trim();
    var lb = el.getAttribute("aria-labelledby");
    if (lb) { var le = document.getElementById(lb); if (le) return le.textContent.trim(); }
    var t = el.textContent ? el.textContent.trim() : "";
    if (t && t.length < 100) return t;
    if (el.title) return el.title.trim();
    if (el.placeholder) return el.placeholder.trim();
    if (el.name) return el.name;
    if (el.value && el.value.length < 60) return el.value;
    return "";
  }

  var elements = document.querySelectorAll(INTERACTIVE);
  var sections = {};
  var sectionTotal = {};
  var idx = 0;
  var seen = {};

  for (var i = 0; i < elements.length; i++) {
    var el = elements[i];
    if (el.offsetParent === null && el.tagName !== "INPUT" && el.getAttribute("type") !== "hidden") continue;

    var section = getSection(el);
    if (!sections[section]) { sections[section] = []; sectionTotal[section] = 0; }
    sectionTotal[section]++;

    var label = getLabel(el).slice(0, MAX_LBL);
    var role = el.getAttribute("role") || el.tagName.toLowerCase();
    var key = section + "|" + role + "|" + label;
    if (seen[key]) continue;
    seen[key] = true;

    if (sections[section].length >= MAX_PER) continue;

    var ref = "@e" + idx;
    el.setAttribute("data-smartdom-ref", ref);

    var entry = { ref: ref, role: role, label: label };
    var type = el.getAttribute("type") || "";
    if (type) entry.type = type;
    if (el.disabled || el.getAttribute("aria-disabled") === "true") entry.disabled = true;
    if (el.checked) entry.checked = true;
    var tag = el.tagName.toLowerCase();
    if ((tag === "input" || tag === "textarea" || tag === "select") && el.value && el.value !== "") {
      entry.value = el.value.slice(0, 60);
    }

    sections[section].push(entry);
    idx++;
  }

  var overflow = {};
  for (var sec in sectionTotal) {
    var hidden = sectionTotal[sec] - sections[sec].length;
    if (hidden > 0) overflow[sec] = hidden;
  }

  var result = { url: location.href, title: document.title, sections: sections, totalShown: idx };
  if (Object.keys(overflow).length > 0) result.overflow = overflow;
  return result;
}

// ── DOM Read ────────────────────────────────────────────────────────
function readDOM(selector) {
  var root = selector ? document.querySelector(selector) : document.body;
  if (!root) return { error: "Selector not found: " + selector };

  var result = { url: location.href };

  var tables = root.querySelectorAll("table");
  if (tables.length > 0) {
    result.tables = [];
    for (var t = 0; t < tables.length && t < 5; t++) {
      var rows = [];
      var trs = tables[t].querySelectorAll("tr");
      for (var r = 0; r < trs.length && r < 50; r++) {
        var cells = trs[r].querySelectorAll("td, th");
        var row = [];
        for (var c = 0; c < cells.length; c++) {
          row.push(cells[c].textContent.trim().slice(0, 200));
        }
        rows.push(row);
      }
      if (rows.length > 0) result.tables.push(rows);
    }
  }

  var headings = root.querySelectorAll("h1, h2, h3, h4, h5");
  if (headings.length > 0) {
    result.headings = [];
    for (var h = 0; h < headings.length && h < 30; h++) {
      result.headings.push({
        level: parseInt(headings[h].tagName[1]),
        text: headings[h].textContent.trim().slice(0, 120)
      });
    }
  }

  var alerts = root.querySelectorAll("[role='alert'], [role='status'], .error, .alert, .warning, .notification");
  if (alerts.length > 0) {
    result.alerts = [];
    for (var a = 0; a < alerts.length && a < 10; a++) {
      result.alerts.push(alerts[a].textContent.trim().slice(0, 200));
    }
  }

  var forms = root.querySelectorAll("form");
  if (forms.length > 0) {
    result.forms = [];
    for (var f = 0; f < forms.length; f++) {
      var fields = {};
      var inputs = forms[f].querySelectorAll("input, select, textarea");
      for (var i = 0; i < inputs.length; i++) {
        var name = inputs[i].name || inputs[i].id || inputs[i].getAttribute("aria-label") || "unnamed";
        fields[name] = inputs[i].value;
      }
      result.forms.push(fields);
    }
  }

  if (!result.tables && !result.forms && !result.alerts) {
    result.text = root.innerText.slice(0, 4000);
  }

  return result;
}

// ── MCP Server ──────────────────────────────────────────────────────
const server = new McpServer({
  name: "smart-dom",
  version: "0.2.0",
  description: "Token-efficient browser automation. Filters DOM to interactive elements only (~30x less tokens than Playwright MCP). Navigate pages, click/type/select elements, read content, take screenshots.",
});

server.tool(
  "navigate",
  "Navigate to a URL and return filtered interactive elements grouped by page section (header, nav, main, sidebar, footer, dialog). Each element has a ref like @e5 for use with dom_act.",
  { url: z.string().describe("URL to navigate to") },
  async ({ url }) => {
    try {
      const p = await ensureBrowser();
      await p.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
      await p.waitForTimeout(1500);
      const summary = await p.evaluate(filterDOM);
      return { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }] };
    } catch (e) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "dom_summary",
  "Get filtered interactive elements on current page (buttons, links, inputs, selects, dialogs), grouped by section. Max 30 per section, duplicates removed. Use focus to read only one section.",
  {
    focus: z.string().optional().describe("Section to focus on: header, nav, main, sidebar, footer, dialog, alert, page. Omit for all."),
  },
  async ({ focus }) => {
    try {
      const p = await ensureBrowser();
      const summary = await p.evaluate(filterDOM);
      if (focus && summary.sections[focus]) {
        const result = {
          url: summary.url,
          title: summary.title,
          section: focus,
          elements: summary.sections[focus],
          count: summary.sections[focus].length,
        };
        if (summary.overflow && summary.overflow[focus]) result.hiddenElements = summary.overflow[focus];
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }
      return { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }] };
    } catch (e) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "dom_act",
  "Interact with an element by its ref (from navigate/dom_summary). Supports: click, type, select, check, uncheck, focus. Returns tiny confirmation (~100 bytes). After page navigation, call dom_summary to refresh refs.",
  {
    ref: z.string().describe("Element ref, e.g. @e5"),
    action: z.enum(["click", "type", "select", "check", "uncheck", "focus"]).describe("Action to perform"),
    value: z.string().optional().describe("Text to type or option to select"),
  },
  async ({ ref, action, value }) => {
    try {
      const p = await ensureBrowser();
      const sel = `[data-smartdom-ref="${ref}"]`;
      const el = await p.$(sel);
      if (!el) return { content: [{ type: "text", text: JSON.stringify({ error: `${ref} not found. Run dom_summary to refresh.` }) }], isError: true };

      if (action === "click") {
        const label = await el.evaluate(e => (e.textContent ? e.textContent.trim() : e.getAttribute("aria-label") || "").slice(0, 60));
        const tag = await el.evaluate(e => e.tagName.toLowerCase());
        const href = await el.evaluate(e => e.getAttribute("href"));
        if (tag === "a" && href && !href.startsWith("#") && !href.startsWith("javascript:")) {
          await Promise.race([
            Promise.all([p.waitForNavigation({ timeout: 5000 }).catch(() => {}), el.click()]),
            new Promise(resolve => setTimeout(resolve, 5000)),
          ]);
        } else {
          await el.click();
          await p.waitForTimeout(500);
        }
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, action: "clicked", label, url: p.url() }) }] };
      }

      if (action === "type") {
        await el.fill(value || "");
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, action: "typed", value }) }] };
      }

      if (action === "select") {
        await el.selectOption(value || "");
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, action: "selected", value }) }] };
      }

      if (action === "check") {
        await el.check();
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, action: "checked" }) }] };
      }

      if (action === "uncheck") {
        await el.uncheck();
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, action: "unchecked" }) }] };
      }

      if (action === "focus") {
        await el.focus();
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, action: "focused" }) }] };
      }

      return { content: [{ type: "text", text: JSON.stringify({ error: `Unknown action: ${action}` }) }], isError: true };
    } catch (e) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "dom_read",
  "Extract readable content from current page: tables, headings, alerts, form values, or plain text. Use CSS selector to target a region.",
  {
    selector: z.string().optional().describe("CSS selector, e.g. 'main', '.content', '#results'. Omit for whole page."),
  },
  async ({ selector }) => {
    try {
      const p = await ensureBrowser();
      const result = await p.evaluate(readDOM, selector || null);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (e) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "screenshot",
  "Take a screenshot. Use as visual fallback when dom_summary/dom_read aren't enough.",
  {
    fullPage: z.boolean().optional().describe("Capture full scrollable page."),
    selector: z.string().optional().describe("CSS selector to screenshot a specific element."),
  },
  async ({ fullPage, selector }) => {
    try {
      const p = await ensureBrowser();
      let buf;
      if (selector) {
        const el = await p.$(selector);
        if (!el) return { content: [{ type: "text", text: `Not found: ${selector}` }], isError: true };
        buf = await el.screenshot({ type: "png" });
      } else {
        buf = await p.screenshot({ fullPage: fullPage || false, type: "png" });
      }
      return { content: [{ type: "image", data: buf.toString("base64"), mimeType: "image/png" }] };
    } catch (e) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

server.tool(
  "wait",
  "Wait for text to appear/disappear or a fixed delay. Use after dom_act if page needs loading time.",
  {
    text: z.string().optional().describe("Wait for this text to appear."),
    textGone: z.string().optional().describe("Wait for this text to disappear."),
    seconds: z.number().optional().describe("Wait N seconds (max 10)."),
  },
  async ({ text, textGone, seconds }) => {
    try {
      const p = await ensureBrowser();
      if (text) {
        await p.waitForSelector(`text=${text}`, { timeout: 10000 });
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, found: text }) }] };
      }
      if (textGone) {
        await p.waitForSelector(`text=${textGone}`, { state: "hidden", timeout: 10000 });
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, gone: textGone }) }] };
      }
      if (seconds) {
        await p.waitForTimeout(Math.min(seconds, 10) * 1000);
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, waited: seconds }) }] };
      }
      return { content: [{ type: "text", text: '{"error":"Provide text, textGone, or seconds"}' }], isError: true };
    } catch (e) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  }
);

// ── Start ────────────────────────────────────────────────────────────
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.on("SIGINT", async () => { if (browser) await browser.close(); process.exit(0); });
  process.on("SIGTERM", async () => { if (browser) await browser.close(); process.exit(0); });
}

main().catch((e) => { console.error("smart-dom:", e); process.exit(1); });
