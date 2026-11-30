import { studioDB, createStarterProject } from './js/db.js';
import { analyzeCode } from './js/linter.js';
import { buildPreviewDocument } from './js/preview.js';
import {
  detectLanguageFromFilename,
  getStarterTemplate,
  exportSingleFile,
  exportProjectAsZip
} from './js/fileManager.js';

const DEFAULT_SETTINGS = {
  theme: 'dark',
  fontSize: 14,
  tabSize: 2,
  autoSave: true,
  wordWrap: true,
  autoClose: true,
  livePreview: true
};

const AUTO_PAIRS = {
  '{': '}',
  '(': ')',
  '[': ']',
  '"': '"',
  "'": "'"
};

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

const state = {
  projects: [],
  currentProject: null,
  settings: { ...DEFAULT_SETTINGS },
  currentView: 'editor',
  splitMode: false,
  diagnostics: [],
  consoleLogs: [],
  deferredInstallPrompt: null
};

let editorTextarea = null;
let autoSaveTimer = null;
let previewTimer = null;
let lintTimer = null;
let isSyncingDoc = false;

async function initApp() {
  registerServiceWorker();
  setupPWAInstallHandler();

  const savedSettings = await studioDB.getMeta('settings', null);
  if (savedSettings) {
    state.settings = { ...DEFAULT_SETTINGS, ...savedSettings };
  }
  applyTheme(state.settings.theme);

  let projects = await studioDB.getAllProjects();
  if (!projects || projects.length === 0) {
    const starter = createStarterProject('Starter Web App');
    await studioDB.saveProject(starter);
    projects = [starter];
  }
  state.projects = projects;

  const lastProjectId = await studioDB.getMeta('activeProjectId', projects[0].id);
  state.currentProject = projects.find((p) => p.id === lastProjectId) || projects[0];

  if (!state.currentProject.files[state.currentProject.activeFile]) {
    const firstKey = Object.keys(state.currentProject.files)[0];
    state.currentProject.activeFile = firstKey || '';
  }

  mountDirectEditor();
  bindUIEvents();
  syncSettingsUI();
  renderProjectSelector();
  renderFileTree();
  renderTabs();
  loadActiveFileIntoEditor();
  updateLivePreview();
  setSaveStatus('saved');
}

function mountDirectEditor() {
  const container = document.getElementById('cmContainer');
  container.innerHTML = '';

  const ta = document.createElement('textarea');
  ta.id = 'directCodeEditor';
  ta.className = 'fallback-editor-textarea';
  ta.spellcheck = false;
  ta.autocapitalize = 'none';
  ta.autocomplete = 'off';
  ta.autocorrect = 'off';
  ta.style.fontSize = `${state.settings.fontSize}px`;
  ta.style.tabSize = String(state.settings.tabSize);
  ta.style.whiteSpace = state.settings.wordWrap ? 'pre-wrap' : 'pre';

  ta.addEventListener('input', (e) => {
    if (isSyncingDoc) return;

    if (state.settings.autoClose && e.inputType === 'insertText' && e.data) {
      const pos = ta.selectionStart;
      const val = ta.value;

      if (AUTO_PAIRS[e.data]) {
        const closer = AUTO_PAIRS[e.data];
        isSyncingDoc = true;
        ta.value = val.slice(0, pos) + closer + val.slice(pos);
        ta.setSelectionRange(pos, pos);
        isSyncingDoc = false;
      } else if (e.data === '>') {
        const before = val.slice(0, pos);
        const tagMatch = before.match(/<([a-zA-Z][a-zA-Z0-9-]*)[^/>]*>$/);
        if (tagMatch && !VOID_TAGS.has(tagMatch[1].toLowerCase())) {
          const closingTag = `</${tagMatch[1]}>`;
          isSyncingDoc = true;
          ta.value = val.slice(0, pos) + closingTag + val.slice(pos);
          ta.setSelectionRange(pos, pos);
          isSyncingDoc = false;
        }
      }
    }

    onCodeChanged(ta.value);
  });

  container.appendChild(ta);
  editorTextarea = ta;
}

function getEditorContent() {
  if (editorTextarea) return editorTextarea.value;
  const file = getActiveFileObj();
  return file ? file.content : '';
}

function setEditorContent(newContent) {
  isSyncingDoc = true;
  if (editorTextarea) {
    editorTextarea.value = newContent;
  }
  isSyncingDoc = false;
}

function loadActiveFileIntoEditor() {
  const file = getActiveFileObj();
  setEditorContent(file ? file.content : '');
  runDiagnosticsNow();
}

function onCodeChanged(newContent) {
  const file = getActiveFileObj();
  if (!file || !state.currentProject) return;

  file.content = newContent;
  setSaveStatus('unsaved');

  clearTimeout(lintTimer);
  lintTimer = setTimeout(() => {
    runDiagnosticsNow();
  }, 300);

  if (state.settings.livePreview) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      updateLivePreview();
    }, 450);
  }

  if (state.settings.autoSave) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
      persistCurrentProject();
    }, 700);
  }
}

function runDiagnosticsNow() {
  const file = getActiveFileObj();
  if (!file) {
    state.diagnostics = [];
    renderDiagnostics();
    return;
  }

  const currentCode = getEditorContent();
  file.content = currentCode;
  state.diagnostics = analyzeCode(currentCode, file.language, file.name);
  renderDiagnostics();
}

function renderDiagnostics() {
  const errors = state.diagnostics.filter((d) => d.severity === 'error');
  const warnings = state.diagnostics.filter((d) => d.severity !== 'error');

  const errBadge = document.getElementById('errorCountBadge');
  const warnBadge = document.getElementById('warnCountBadge');
  const pill = document.getElementById('problemsToggleBtn');

  errBadge.textContent = `${errors.length} Err`;
  warnBadge.textContent = `${warnings.length} Warn`;

  pill.classList.remove('clean', 'has-errors', 'has-warnings');
  if (errors.length > 0) {
    pill.classList.add('has-errors');
  } else if (warnings.length > 0) {
    pill.classList.add('has-warnings');
  } else {
    pill.classList.add('clean');
  }

  const listEl = document.getElementById('diagnosticsList');
  if (state.diagnostics.length === 0) {
    listEl.innerHTML = '<div class="empty-diag">No syntax errors or warnings detected.</div>';
    return;
  }

  listEl.innerHTML = '';
  state.diagnostics.forEach((diag) => {
    const card = document.createElement('div');
    card.className = `diag-item ${diag.severity === 'warning' ? 'warning' : 'error'}`;

    const top = document.createElement('div');
    top.className = 'diag-top';
    top.innerHTML = `<span class="diag-line-tag">Line ${diag.line}</span>`;

    const msg = document.createElement('div');
    msg.className = 'diag-msg';
    msg.textContent = diag.message;

    const sug = document.createElement('div');
    sug.className = 'diag-suggestion';
    sug.textContent = `Fix: ${diag.suggestion}`;

    card.appendChild(top);
    card.appendChild(msg);
    card.appendChild(sug);

    card.addEventListener('click', (e) => {
      if (e.target.closest('.quick-fix-btn')) return;
      jumpToLine(diag.line);
    });

    if (diag.quickFix) {
      const fixBtn = document.createElement('button');
      fixBtn.type = 'button';
      fixBtn.className = 'quick-fix-btn';
      fixBtn.textContent = `Quick Fix: ${diag.quickFix.label}`;
      fixBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const fixedCode = diag.quickFix.apply(getEditorContent());
        setEditorContent(fixedCode);
        onCodeChanged(fixedCode);
        runDiagnosticsNow();
        showToast('Quick Fix applied');
      });
      card.appendChild(fixBtn);
    }

    listEl.appendChild(card);
  });
}

function jumpToLine(lineNumber) {
  switchView('editor');
  if (!editorTextarea) return;
  const lines = editorTextarea.value.split('\n');
  let pos = 0;
  for (let i = 0; i < Math.min(lineNumber - 1, lines.length); i++) {
    pos += lines[i].length + 1;
  }
  editorTextarea.focus();
  editorTextarea.setSelectionRange(pos, pos);
}

async function formatActiveFile() {
  const file = getActiveFileObj();
  if (!file) return;

  if (typeof window.prettier === 'undefined' || !window.prettierPlugins) {
    showToast('Formatter unavailable');
    return;
  }

  let parser = 'html';
  if (file.language === 'css') parser = 'css';
  if (file.language === 'javascript') parser = 'babel';

  try {
    const formatted = await window.prettier.format(getEditorContent(), {
      parser,
      plugins: window.prettierPlugins,
      tabWidth: state.settings.tabSize,
      singleQuote: file.language === 'javascript'
    });
    setEditorContent(formatted);
    onCodeChanged(formatted);
    showToast('Code formatted');
  } catch (err) {
    showToast('Fix syntax errors before formatting');
  }
}

function updateLivePreview() {
  const iframe = document.getElementById('previewIframe');
  if (!iframe || !state.currentProject) return;

  clearConsole();
  const activeFile = getActiveFileObj();
  const entryHtml =
    activeFile && activeFile.language === 'html' ? activeFile.path : 'index.html';

  iframe.srcdoc = buildPreviewDocument(state.currentProject, entryHtml);
}

function clearConsole() {
  state.consoleLogs = [];
  const out = document.getElementById('consoleOutput');
  const badge = document.getElementById('consoleCount');
  if (out) out.innerHTML = '';
  if (badge) {
    badge.textContent = '0';
    badge.classList.add('hidden');
  }
}

function appendConsoleMessage(level, message) {
  state.consoleLogs.push({ level, message });
  const out = document.getElementById('consoleOutput');
  const badge = document.getElementById('consoleCount');
  if (badge) {
    badge.textContent = String(state.consoleLogs.length);
    badge.classList.remove('hidden');
  }
  if (out) {
    const row = document.createElement('div');
    row.className = `console-line ${level}`;
    row.textContent = `[${level.toUpperCase()}] ${message}`;
    out.appendChild(row);
    out.scrollTop = out.scrollHeight;
  }
}

function getActiveFileObj() {
  if (!state.currentProject) return null;
  return state.currentProject.files[state.currentProject.activeFile] || null;
}

async function persistCurrentProject() {
  if (!state.currentProject) return;
  const activeFile = getActiveFileObj();
  if (activeFile) {
    activeFile.content = getEditorContent();
  }
  setSaveStatus('saving');
  await studioDB.saveProject(state.currentProject);
  await studioDB.setMeta('activeProjectId', state.currentProject.id);
  setSaveStatus('saved');
}

function setSaveStatus(status) {
  const badge = document.getElementById('saveStatus');
  const text = document.getElementById('saveStatusText');
  badge.classList.remove('saved', 'saving', 'unsaved');
  badge.classList.add(status);
  if (status === 'saving') text.textContent = 'Saving...';
  else if (status === 'unsaved') text.textContent = 'Unsaved';
  else text.textContent = 'Saved';
}

function renderProjectSelector() {
  const select = document.getElementById('projectSelect');
  const badge = document.getElementById('projectNameBadge');
  select.innerHTML = '';
  state.projects.forEach((proj) => {
    const opt = document.createElement('option');
    opt.value = proj.id;
    opt.textContent = proj.name;
    if (state.currentProject && proj.id === state.currentProject.id) {
      opt.selected = true;
    }
    select.appendChild(opt);
  });
  if (badge && state.currentProject) {
    badge.textContent = state.currentProject.name;
  }
}

function renderFileTree() {
  const treeEl = document.getElementById('fileTree');
  if (!treeEl || !state.currentProject) return;
  treeEl.innerHTML = '';

  const proj = state.currentProject;
  const allPaths = Object.keys(proj.files).sort();
  const folders = Array.isArray(proj.folders) ? [...proj.folders].sort() : [];

  folders.forEach((folderName) => {
    const group = document.createElement('div');
    group.className = 'tree-folder-group';

    const header = document.createElement('div');
    header.className = 'tree-folder-header';
    header.innerHTML = `
      <span>${escapeHtml(folderName)}/</span>
      <div class="tree-item-actions">
        <button type="button" class="tree-act-btn add-in-folder" title="New file">+</button>
        <button type="button" class="tree-act-btn danger del-folder" title="Delete folder">✕</button>
      </div>
    `;

    header.querySelector('.add-in-folder').addEventListener('click', () => {
      promptCreateFile('html', folderName);
    });
    header.querySelector('.del-folder').addEventListener('click', () => {
      deleteFolder(folderName);
    });

    const itemsWrap = document.createElement('div');
    itemsWrap.className = 'tree-folder-items';

    const folderFiles = allPaths.filter((p) => p.startsWith(folderName + '/'));
    if (folderFiles.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:0.74rem;color:var(--text-muted);padding:4px 8px;';
      empty.textContent = 'Empty folder';
      itemsWrap.appendChild(empty);
    } else {
      folderFiles.forEach((path) => {
        itemsWrap.appendChild(createFileRowElement(proj.files[path]));
      });
    }

    group.appendChild(header);
    group.appendChild(itemsWrap);
    treeEl.appendChild(group);
  });

  const rootFiles = allPaths.filter((p) => !p.includes('/'));
  rootFiles.forEach((path) => {
    treeEl.appendChild(createFileRowElement(proj.files[path]));
  });
}

function createFileRowElement(file) {
  const row = document.createElement('div');
  const isActive = state.currentProject.activeFile === file.path;
  row.className = `tree-item ${isActive ? 'active' : ''}`;

  const extBadge = file.language === 'css' ? 'CSS' : file.language === 'javascript' ? 'JS' : 'HTML';
  const extClass = file.language === 'css' ? 'css' : file.language === 'javascript' ? 'js' : 'html';

  row.innerHTML = `
    <div class="tree-item-left">
      <span class="file-tag ${extClass}">${extBadge}</span>
      <span class="tree-item-name">${escapeHtml(file.name)}</span>
    </div>
    <div class="tree-item-actions">
      <button type="button" class="tree-act-btn rename-btn" title="Rename">✎</button>
      <button type="button" class="tree-act-btn danger delete-btn" title="Delete">✕</button>
    </div>
  `;

  row.addEventListener('click', (e) => {
    if (e.target.closest('.tree-act-btn')) return;
    openFile(file.path, true);
  });

  row.querySelector('.rename-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    promptRenameFile(file.path);
  });

  row.querySelector('.delete-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    deleteFile(file.path);
  });

  return row;
}

function renderTabs() {
  const tabsList = document.getElementById('tabsList');
  if (!tabsList || !state.currentProject) return;
  tabsList.innerHTML = '';

  const proj = state.currentProject;
  proj.openTabs = proj.openTabs.filter((p) => Boolean(proj.files[p]));

  proj.openTabs.forEach((path) => {
    const file = proj.files[path];
    const tab = document.createElement('div');
    tab.className = `editor-tab ${proj.activeFile === path ? 'active' : ''}`;
    tab.setAttribute('role', 'tab');

    const nameSpan = document.createElement('span');
    nameSpan.textContent = file.name;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tab-close';
    closeBtn.textContent = '✕';

    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(path);
    });

    tab.addEventListener('click', () => {
      openFile(path, false);
    });

    tab.appendChild(nameSpan);
    tab.appendChild(closeBtn);
    tabsList.appendChild(tab);
  });
}

function openFile(path, switchToEditor = false) {
  const proj = state.currentProject;
  if (!proj || !proj.files[path]) return;

  const currentFile = getActiveFileObj();
  if (currentFile) {
    currentFile.content = getEditorContent();
  }

  proj.activeFile = path;
  if (!proj.openTabs.includes(path)) {
    proj.openTabs.push(path);
  }

  renderFileTree();
  renderTabs();
  loadActiveFileIntoEditor();
  persistCurrentProject();

  if (switchToEditor) {
    switchView('editor');
  }
}

function closeTab(path) {
  const proj = state.currentProject;
  if (!proj) return;
  proj.openTabs = proj.openTabs.filter((p) => p !== path);

  if (proj.activeFile === path) {
    proj.activeFile = proj.openTabs[proj.openTabs.length - 1] || Object.keys(proj.files)[0] || '';
    if (proj.activeFile && !proj.openTabs.includes(proj.activeFile)) {
      proj.openTabs.push(proj.activeFile);
    }
    loadActiveFileIntoEditor();
  }

  renderTabs();
  renderFileTree();
  persistCurrentProject();
}

async function promptCreateFile(defaultExt = 'html', folderPrefix = '') {
  const defaultName =
    defaultExt === 'css' ? 'styles.css' : defaultExt === 'js' ? 'app.js' : 'page.html';
  const rawName = await showModal({
    title: `New ${defaultExt.toUpperCase()} File`,
    desc: folderPrefix ? `In folder: ${folderPrefix}/` : 'Enter file name',
    defaultValue: defaultName,
    showInput: true
  });
  if (!rawName) return;

  const cleanName = rawName.trim().replace(/^\/+/, '');
  if (!cleanName) return;

  const fullPath = folderPrefix ? `${folderPrefix}/${cleanName}` : cleanName;
  const proj = state.currentProject;
  if (proj.files[fullPath]) {
    showToast('File already exists');
    return;
  }

  const fileNameOnly = fullPath.split('/').pop();
  proj.files[fullPath] = {
    name: fileNameOnly,
    path: fullPath,
    language: detectLanguageFromFilename(fileNameOnly),
    content: getStarterTemplate(fileNameOnly)
  };

  openFile(fullPath, true);
  showToast(`Created ${fileNameOnly}`);
}

async function promptCreateFolder() {
  const raw = await showModal({
    title: 'New Folder',
    desc: 'Enter folder name',
    defaultValue: 'components',
    showInput: true
  });
  if (!raw) return;

  const folderName = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!folderName) return;

  const proj = state.currentProject;
  if (!proj.folders) proj.folders = [];
  if (proj.folders.includes(folderName)) {
    showToast('Folder already exists');
    return;
  }

  proj.folders.push(folderName);
  renderFileTree();
  persistCurrentProject();
  showToast(`Created ${folderName}/`);
}

async function promptRenameFile(oldPath) {
  const proj = state.currentProject;
  const file = proj.files[oldPath];
  if (!file) return;

  const newNameRaw = await showModal({
    title: 'Rename File',
    desc: `Current: ${oldPath}`,
    defaultValue: file.name,
    showInput: true
  });
  if (!newNameRaw) return;

  const cleanNewName = newNameRaw.trim();
  if (!cleanNewName || cleanNewName === file.name) return;

  const parts = oldPath.split('/');
  parts[parts.length - 1] = cleanNewName;
  const newPath = parts.join('/');

  if (proj.files[newPath]) {
    showToast('Name already exists');
    return;
  }

  proj.files[newPath] = {
    ...file,
    name: cleanNewName,
    path: newPath,
    language: detectLanguageFromFilename(cleanNewName)
  };
  delete proj.files[oldPath];

  proj.openTabs = proj.openTabs.map((t) => (t === oldPath ? newPath : t));
  if (proj.activeFile === oldPath) {
    proj.activeFile = newPath;
  }

  renderFileTree();
  renderTabs();
  loadActiveFileIntoEditor();
  persistCurrentProject();
  showToast(`Renamed to ${cleanNewName}`);
}

async function promptSaveAs() {
  const file = getActiveFileObj();
  if (!file) return;
  const newName = await showModal({
    title: 'Save As',
    desc: 'New file name:',
    defaultValue: `copy-${file.name}`,
    showInput: true
  });
  if (!newName) return;

  const clean = newName.trim();
  if (!clean) return;
  const proj = state.currentProject;
  proj.files[clean] = {
    name: clean.split('/').pop(),
    path: clean,
    language: detectLanguageFromFilename(clean),
    content: getEditorContent()
  };
  openFile(clean, false);
  showToast(`Saved as ${clean}`);
}

async function deleteFile(path) {
  const proj = state.currentProject;
  if (Object.keys(proj.files).length <= 1) {
    showToast('Cannot delete last file');
    return;
  }

  const confirmed = await showModal({
    title: 'Delete File?',
    desc: `Delete "${path}"?`,
    showInput: false
  });
  if (!confirmed) return;

  delete proj.files[path];
  closeTab(path);
  showToast(`Deleted ${path}`);
}

async function deleteFolder(folderName) {
  const confirmed = await showModal({
    title: 'Delete Folder?',
    desc: `Delete "${folderName}/" and its files?`,
    showInput: false
  });
  if (!confirmed) return;

  const proj = state.currentProject;
  proj.folders = (proj.folders || []).filter((f) => f !== folderName);
  Object.keys(proj.files).forEach((p) => {
    if (p.startsWith(folderName + '/')) {
      delete proj.files[p];
    }
  });
  if (!proj.files[proj.activeFile]) {
    proj.activeFile = Object.keys(proj.files)[0] || '';
  }
  renderFileTree();
  renderTabs();
  loadActiveFileIntoEditor();
  persistCurrentProject();
  showToast(`Deleted ${folderName}/`);
}

async function promptNewProject() {
  const name = await showModal({
    title: 'New Project',
    desc: 'Project name:',
    defaultValue: `Project ${state.projects.length + 1}`,
    showInput: true
  });
  if (!name) return;

  const newProj = createStarterProject(name.trim());
  await studioDB.saveProject(newProj);
  state.projects.push(newProj);
  state.currentProject = newProj;

  renderProjectSelector();
  renderFileTree();
  renderTabs();
  loadActiveFileIntoEditor();
  updateLivePreview();
  switchView('editor');
  showToast(`Created "${newProj.name}"`);
}

function handleFileImport(event) {
  const files = Array.from(event.target.files || []);
  if (files.length === 0) return;

  const proj = state.currentProject;
  let lastImported = null;

  Promise.all(
    files.map(
      (f) =>
        new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => {
            const path = f.name;
            proj.files[path] = {
              name: f.name,
              path,
              language: detectLanguageFromFilename(f.name),
              content: String(reader.result || '')
            };
            lastImported = path;
            resolve();
          };
          reader.readAsText(f);
        })
    )
  ).then(() => {
    if (lastImported) openFile(lastImported, true);
    showToast(`Imported ${files.length} file(s)`);
    event.target.value = '';
  });
}

function switchView(viewName) {
  state.currentView = viewName;
  const workspace = document.getElementById('workspace');

  if (viewName === 'files' || viewName === 'settings') {
    state.splitMode = false;
    workspace.classList.remove('layout-split');
  }

  workspace.classList.remove('view-files', 'view-editor', 'view-preview', 'view-settings');
  workspace.classList.add(`view-${viewName}`);

  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'preview') {
    updateLivePreview();
  }
}

function toggleSplitLayout() {
  state.splitMode = !state.splitMode;
  const workspace = document.getElementById('workspace');
  workspace.classList.toggle('layout-split', state.splitMode);
  if (state.splitMode) {
    switchView('editor');
    workspace.classList.add('layout-split');
    updateLivePreview();
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', theme === 'dark' ? '#0b0d12' : '#f1f5f9');
  }
}

function updateSetting(key, value) {
  state.settings[key] = value;
  studioDB.setMeta('settings', state.settings);

  if (key === 'theme') {
    applyTheme(value);
  } else if (key === 'fontSize' && editorTextarea) {
    editorTextarea.style.fontSize = `${value}px`;
  } else if (key === 'tabSize' && editorTextarea) {
    editorTextarea.style.tabSize = String(value);
  } else if (key === 'wordWrap' && editorTextarea) {
    editorTextarea.style.whiteSpace = value ? 'pre-wrap' : 'pre';
  }

  syncSettingsUI();
}

function syncSettingsUI() {
  document.getElementById('themeDarkBtn').classList.toggle('active', state.settings.theme === 'dark');
  document.getElementById('themeLightBtn').classList.toggle('active', state.settings.theme === 'light');
  document.getElementById('fontSizeVal').textContent = state.settings.fontSize;
  document.getElementById('fontSizeDisplay').textContent = `${state.settings.fontSize}px`;
  document.querySelectorAll('.tab-size-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.tab) === state.settings.tabSize);
  });
  document.getElementById('autoSaveToggle').checked = state.settings.autoSave;
  document.getElementById('wordWrapToggle').checked = state.settings.wordWrap;
  document.getElementById('autoCloseToggle').checked = state.settings.autoClose;
  document.getElementById('livePreviewToggle').checked = state.settings.livePreview;
}

function bindUIEvents() {
  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  document.getElementById('layoutToggleBtn').addEventListener('click', toggleSplitLayout);
  document.getElementById('quickRunBtn').addEventListener('click', () => {
    updateLivePreview();
    if (!state.splitMode) switchView('preview');
  });

  document.getElementById('projectSelect').addEventListener('change', async (e) => {
    const chosen = state.projects.find((p) => p.id === e.target.value);
    if (chosen) {
      state.currentProject = chosen;
      renderProjectSelector();
      renderFileTree();
      renderTabs();
      loadActiveFileIntoEditor();
      updateLivePreview();
      await studioDB.setMeta('activeProjectId', chosen.id);
    }
  });

  document.getElementById('newProjectBtn').addEventListener('click', promptNewProject);
  document.getElementById('exportZipBtn').addEventListener('click', async () => {
    try {
      await exportProjectAsZip(state.currentProject);
      showToast('Exported ZIP');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('newHtmlBtn').addEventListener('click', () => promptCreateFile('html'));
  document.getElementById('newCssBtn').addEventListener('click', () => promptCreateFile('css'));
  document.getElementById('newJsBtn').addEventListener('click', () => promptCreateFile('js'));
  document.getElementById('newFolderBtn').addEventListener('click', promptCreateFolder);

  document.getElementById('importFileBtn').addEventListener('click', () => {
    document.getElementById('fileImportInput').click();
  });
  document.getElementById('fileImportInput').addEventListener('change', handleFileImport);

  document.getElementById('saveFileBtn').addEventListener('click', async () => {
    await persistCurrentProject();
    showToast('Saved');
  });
  document.getElementById('saveAsBtn').addEventListener('click', promptSaveAs);
  document.getElementById('exportFileBtn').addEventListener('click', () => {
    const file = getActiveFileObj();
    if (file) {
      exportSingleFile(file);
      showToast(`Exported ${file.name}`);
    }
  });

  document.getElementById('undoBtn').addEventListener('click', () => {
    if (editorTextarea) {
      document.execCommand('undo');
      onCodeChanged(editorTextarea.value);
      editorTextarea.focus();
    }
  });

  document.getElementById('redoBtn').addEventListener('click', () => {
    if (editorTextarea) {
      document.execCommand('redo');
      onCodeChanged(editorTextarea.value);
      editorTextarea.focus();
    }
  });

  document.getElementById('findBtn').addEventListener('click', () => {
    showToast('Use Chrome menu ⋮ -> Find in page');
  });

  document.getElementById('formatBtn').addEventListener('click', formatActiveFile);

  document.getElementById('problemsToggleBtn').addEventListener('click', () => {
    document.getElementById('diagnosticsDrawer').classList.toggle('collapsed');
    runDiagnosticsNow();
  });
  document.getElementById('closeDiagnosticsBtn').addEventListener('click', () => {
    document.getElementById('diagnosticsDrawer').classList.add('collapsed');
  });

  document.querySelectorAll('.vp-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.vp-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('iframeFrameWrap').style.width = btn.dataset.vp;
    });
  });

  document.getElementById('refreshPreviewBtn').addEventListener('click', () => {
    updateLivePreview();
    showToast('Refreshed');
  });

  document.getElementById('fullscreenPreviewBtn').addEventListener('click', () => {
    document.getElementById('previewPanel').classList.toggle('fullscreen-active');
  });

  document.getElementById('consoleToggleBtn').addEventListener('click', () => {
    document.getElementById('consoleDrawer').classList.toggle('collapsed');
  });
  document.getElementById('closeConsoleBtn').addEventListener('click', () => {
    document.getElementById('consoleDrawer').classList.add('collapsed');
  });
  document.getElementById('clearConsoleBtn').addEventListener('click', clearConsole);

  window.addEventListener('message', (event) => {
    if (event.data && event.data.source === 'rhn-preview-console') {
      appendConsoleMessage(event.data.level, event.data.message);
    }
  });

  document.getElementById('themeDarkBtn').addEventListener('click', () => updateSetting('theme', 'dark'));
  document.getElementById('themeLightBtn').addEventListener('click', () => updateSetting('theme', 'light'));

  document.getElementById('fontDecBtn').addEventListener('click', () => {
    updateSetting('fontSize', Math.max(11, state.settings.fontSize - 1));
  });
  document.getElementById('fontIncBtn').addEventListener('click', () => {
    updateSetting('fontSize', Math.min(24, state.settings.fontSize + 1));
  });

  document.querySelectorAll('.tab-size-btn').forEach((btn) => {
    btn.addEventListener('click', () => updateSetting('tabSize', Number(btn.dataset.tab)));
  });

  document.getElementById('autoSaveToggle').addEventListener('change', (e) => {
    updateSetting('autoSave', e.target.checked);
  });
  document.getElementById('wordWrapToggle').addEventListener('change', (e) => {
    updateSetting('wordWrap', e.target.checked);
  });
  document.getElementById('autoCloseToggle').addEventListener('change', (e) => {
    updateSetting('autoClose', e.target.checked);
  });
  document.getElementById('livePreviewToggle').addEventListener('change', (e) => {
    updateSetting('livePreview', e.target.checked);
  });

  document.getElementById('resetSampleBtn').addEventListener('click', async () => {
    const sample = createStarterProject('Starter Sample');
    await studioDB.saveProject(sample);
    state.projects.push(sample);
    state.currentProject = sample;
    renderProjectSelector();
    renderFileTree();
    renderTabs();
    loadActiveFileIntoEditor();
    updateLivePreview();
    switchView('editor');
    showToast('Sample created');
  });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      persistCurrentProject().then(() => showToast('Saved'));
    }
  });
}

function showModal({ title, desc = '', defaultValue = '', showInput = true }) {
  return new Promise((resolve) => {
    const backdrop = document.getElementById('modalBackdrop');
    const titleEl = document.getElementById('modalTitle');
    const descEl = document.getElementById('modalDesc');
    const inputEl = document.getElementById('modalInput');
    const cancelBtn = document.getElementById('modalCancelBtn');
    const confirmBtn = document.getElementById('modalConfirmBtn');

    titleEl.textContent = title;
    descEl.textContent = desc;
    inputEl.classList.toggle('hidden', !showInput);
    inputEl.value = defaultValue;
    backdrop.classList.remove('hidden');

    if (showInput) {
      setTimeout(() => {
        inputEl.focus();
        inputEl.select();
      }, 40);
    }

    const cleanup = (val) => {
      backdrop.classList.add('hidden');
      cancelBtn.removeEventListener('click', onCancel);
      confirmBtn.removeEventListener('click', onConfirm);
      inputEl.removeEventListener('keydown', onKey);
      resolve(val);
    };

    const onCancel = () => cleanup(showInput ? null : false);
    const onConfirm = () => cleanup(showInput ? inputEl.value : true);
    const onKey = (e) => {
      if (e.key === 'Enter') onConfirm();
      if (e.key === 'Escape') onCancel();
    };

    cancelBtn.addEventListener('click', onCancel);
    confirmBtn.addEventListener('click', onConfirm);
    inputEl.addEventListener('keydown', onKey);
  });
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('hidden');
  }, 2000);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

function setupPWAInstallHandler() {
  const installBtn = document.getElementById('installPwaBtn');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
  });

  if (installBtn) {
    installBtn.addEventListener('click', async () => {
      if (state.deferredInstallPrompt) {
        state.deferredInstallPrompt.prompt();
        await state.deferredInstallPrompt.userChoice;
        state.deferredInstallPrompt = null;
      } else {
        showToast('Chrome ⋮ Menu -> Install app');
      }
    });
  }
}

initApp();
