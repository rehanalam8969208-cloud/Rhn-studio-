/**
 * RHN Code Studio - Multi-File Live Preview & Console Capture Engine
 */

export function buildPreviewDocument(project, entryHtmlPath = 'index.html') {
  if (!project || !project.files) {
    return '<!DOCTYPE html><html><body style="background:#0b0d12;color:#94a3b8;font-family:sans-serif;padding:24px;">No project loaded.</body></html>';
  }

  const files = project.files;
  let htmlFile = files[entryHtmlPath];

  if (!htmlFile) {
    const htmlKey = Object.keys(files).find((k) => k.endsWith('.html') || k.endsWith('.htm'));
    htmlFile = htmlKey ? files[htmlKey] : null;
  }

  let rawHtml = htmlFile
    ? htmlFile.content
    : `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><p style="font-family:sans-serif;padding:20px;color:#64748b;">Create an <strong>index.html</strong> file to render live preview.</p></body></html>`;

  rawHtml = rawHtml.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi, (tag) => {
    const hrefMatch = tag.match(/href=["']([^"']+)["']/i);
    if (!hrefMatch) return tag;
    const cleanPath = normalizeRelPath(hrefMatch[1]);
    if (files[cleanPath]) {
      return `<style data-source="${cleanPath}">\n${files[cleanPath].content}\n</style>`;
    }
    return tag;
  });

  rawHtml = rawHtml.replace(/<script\b[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi, (tag, srcVal) => {
    const cleanPath = normalizeRelPath(srcVal);
    if (files[cleanPath]) {
      const safeJs = files[cleanPath].content.replace(/<\/script>/gi, '<\\/script>');
      return `<script data-source="${cleanPath}">\n${safeJs}\n</script>`;
    }
    return tag;
  });

  const bridgeScript = `<script>
(function() {
  function sendToParent(level, args) {
    try {
      const msg = Array.from(args).map(a => {
        if (typeof a === 'object' && a !== null) {
          try { return JSON.stringify(a); } catch (e) { return String(a); }
        }
        return String(a);
      }).join(' ');
      window.parent.postMessage({ source: 'rhn-preview-console', level: level, message: msg }, '*');
    } catch (e) {}
  }
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  console.log = function() { sendToParent('log', arguments); origLog.apply(console, arguments); };
  console.warn = function() { sendToParent('warn', arguments); origWarn.apply(console, arguments); };
  console.error = function() { sendToParent('error', arguments); origError.apply(console, arguments); };
  window.addEventListener('error', function(ev) {
    sendToParent('error', [ev.message + (ev.lineno ? ' (Line ' + ev.lineno + ')' : '')]);
  });
  window.addEventListener('unhandledrejection', function(ev) {
    sendToParent('error', ['Unhandled Promise Rejection: ' + (ev.reason && ev.reason.message ? ev.reason.message : ev.reason)]);
  });
})();
<\/script>`;

  if (/<head[^>]*>/i.test(rawHtml)) {
    rawHtml = rawHtml.replace(/<head[^>]*>/i, (m) => `${m}\n${bridgeScript}`);
  } else if (/<html[^>]*>/i.test(rawHtml)) {
    rawHtml = rawHtml.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${bridgeScript}</head>`);
  } else {
    rawHtml = `${bridgeScript}\n${rawHtml}`;
  }

  return rawHtml;
}

function normalizeRelPath(p) {
  return p.replace(/^\.\//, '').replace(/^\//, '').split('?')[0].split('#')[0];
}
