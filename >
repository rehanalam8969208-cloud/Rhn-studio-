/**
 * RHN Code Studio - File Manager, Import/Export & ZIP Packaging Module
 */

export function detectLanguageFromFilename(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.css')) return 'css';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'javascript';
  return 'html';
}

export function getStarterTemplate(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${filename}</title>
</head>
<body>
  <h1>New Page</h1>
</body>
</html>`;
  }
  if (lower.endsWith('.css')) {
    return `/* Styles for ${filename} */\nbody {\n  margin: 0;\n  padding: 0;\n}\n`;
  }
  if (lower.endsWith('.js')) {
    return `// Script: ${filename}\ndocument.addEventListener('DOMContentLoaded', () => {\n  console.log('${filename} loaded');\n});\n`;
  }
  return '';
}

export function exportSingleFile(file) {
  if (!file) return;
  const blob = new Blob([file.content], { type: 'text/plain;charset=utf-8' });
  triggerDownload(blob, file.name);
}

export async function exportProjectAsZip(project) {
  if (!project) return;
  if (typeof window.JSZip === 'undefined') {
    throw new Error('JSZip library not loaded yet. Please check your connection once to cache offline libraries.');
  }
  const zip = new window.JSZip();
  const rootFolder = zip.folder(sanitizeName(project.name || 'RHN-Project'));

  if (Array.isArray(project.folders)) {
    for (const folderPath of project.folders) {
      rootFolder.folder(folderPath);
    }
  }

  for (const [path, fileObj] of Object.entries(project.files)) {
    rootFolder.file(path, fileObj.content || '');
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  triggerDownload(blob, `${sanitizeName(project.name || 'RHN-Project')}.zip`);
}

export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 200);
}

export function sanitizeName(name) {
  return name.trim().replace(/[^a-zA-Z0-9._-]/g, '_') || 'project';
}
