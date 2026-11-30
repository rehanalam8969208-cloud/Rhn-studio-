/**
 * RHN Code Studio — Main Application Controller
 * Integrates CodeMirror 6, Multi-File Tabs, IndexedDB Auto-Save,
 * Live Preview, Error Diagnostics with Quick Fix, Prettier Formatting, and PWA.
 */

import { EditorState, Compartment, StateEffect, StateField } from 'https://esm.sh/@codemirror/state@6.4.1';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  rectangularSelection,
  Decoration
} from 'https://esm.sh/@codemirror/view@6.34.1';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  undo,
  redo
} from 'https://esm.sh/@codemirror/commands@6.7.1';
import {
  syntaxHighlighting,
  defaultHighlightStyle,
  indentOnInput,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentUnit
} from 'https://esm.sh/@codemirror/language@6.10.3';
import {
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap
} from 'https://esm.sh/@codemirror/autocomplete@6.18.3';
import { searchKeymap, openSearchPanel, highlightSelectionMatches } from 'https://esm.sh/@codemirror/search@6.5.8';
import { html, autoCloseTags } from 'https://esm.sh/@codemirror/lang-html@6.4.9';
import { css } from 'https://esm.sh/@codemirror/lang-css@6.3.1';
import { javascript } from 'https://esm.sh/@codemirror/lang-javascript@6.2.2';
import { oneDark } from 'https://esm.sh/@codemirror/theme-one-dark@6.1.2';

import { studioDB, createStarterProject } from './js/db.js';
import { analyzeCode } from './js/linter.js';
import { buildPreviewDocument } from './js/preview.js';
import {
  detectLanguageFromFilename,
  getStarterTemplate,
  exportSingleFile,
  exportProjectAsZip
} from './js/fileManager.js';

const setDiagnosticsEffect = StateEffect.define();

const diagnosticLinesField = StateField.define({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    decorations = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setDiagnosticsEffect)) {
        const items = effect.value || [];
        const decos = [];
        const seenLines = new Set();
        for (const item of items) {
          if (item.line >= 1 && item.line <= tr.state.doc.lines && !seenLines.has(item.line)) {
            seenLines.add(item.line);
            const lineInfo = tr.state.doc.line(item.line);
            const cls = item.severity === 'error' ? 'cm-error-line' : 'cm-warn-line';
            decos.push(Decoration.line({ attributes: { class: cls } }).range(lineInfo.from));
          }
        }
        decorations = Decoration.set(decos, true);
      }
    }
    return decorations;
  },
  provide: (f) => EditorView.decorations.from(f)
});

const DEFAULT_SETTINGS = {
  theme: 'dark',
  fontSize: 15,
  tabSize: 2,
  autoSave: true,
  wordWrap: true,
  autoClose: true,
  livePreview: true
};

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

const compartments = {
  language: new Compartment(),
  theme: new Compartment(),
  tabSize: new Compartment(),
  wordWrap: new Compartment(),
  autoClose: new Compartment(),
  fontSize: new Compartment()
};

let editorView = null;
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

  initCodeMirror();
  bindUIEvents();
  syncSettingsUI();
  renderProjectSelector();
  renderFileTree();
  renderTabs();
  loadActiveFileIntoEditor();
  updateLivePreview();
  setSaveStatus('saved');
}

function getLanguageExtension(lang) {
  if (lang === 'css') return css();
  if (lang === 'javascript') return javascript();
  return html({ matchClosingTags: true, autoCloseTags: state.settings.autoClose });
}

function getAutoCloseExtensions(enabled) {
  if (!enabled) return [];
  return [closeBrackets(), autoCloseTags];
}

function getFontSizeTheme(px) {
  return EditorView.theme({
    '&': { fontSize: `${px}px` },
    '.cm-content': { fontSize: `${px}px`, lineHeight: '1.6' },
    '.cm-gutters': { fontSize: `${Math.max(12, px - 2)}px` }
  });
}

function initCodeMirror() {
  const container = document.getElementById('cmContainer');
  const activeFile = getActiveFileObj();

  const startState = EditorState.create({
    doc: activeFile ? activeFile.content : '',
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      history(),
      foldGutter(),
      drawSelection(),
      rectangularSelection(),
      indentOnInput(),
      bracketMatching(),
      highlightSelectionMatches(),
      autocompletion({ activateOnTyping: true }),
      diagnosticLinesField,
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        indentWithTab
      ]),
      compartments.language.of(getLanguageExtension(activeFile ? activeFile.language : 'html')),
      compartments.theme.of(state.settings.theme === 'dark' ? oneDark : syntaxHighlighting(defaultHighlightStyle)),
      compartments.tabSize.of([
        EditorState.tabSize.of(state.settings.tabSize),
        indentUnit.of(' '.repeat(state.settings.tabSize))
      ]),
      compartments.wordWrap.of(state.settings.wordWrap ? EditorView.lineWrapping : []),
      compartments.autoClose.of(getAutoCloseExtensions(state.settings.autoClose)),
      compartments.fontSize.of(getFontSizeTheme(state.settings.fontSize)),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !isSyncingDoc) {
          onCodeChanged(update.state.doc.toString());
        }
      })
    ]
  });

  editorView = new EditorView({
    state: startState,
    parent: container
  });
}

function loadActiveFileIntoEditor() {
  const file = getActiveFileObj();
  if (!editorView) return;

  isSyncingDoc = true;
  const newContent = file ? file.content : '';
  const lang = file ? file.language : 'html';

  editorView.dispatch({
    changes: { from: 0, to: editorView.state.doc.length, insert: newContent },
    effects: [
      compartments.language.reconfigure(getLanguageExtension(lang)),
      compartments.autoClose.reconfigure(getAutoCloseExtensions(state.settings.autoClose))
    ]
  });
  isSyncingDoc = false;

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
  }, 320);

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
    }, 750);
  }
}

function runDiagnosticsNow() {
  const file = getActiveFileObj();
  if (!file || !editorView) {
    state.diagnostics = [];
    renderDiagnostics();
    return;
  }

  const results = analyzeCode(file.content, file.language, file.name);
  state.diagnostics = results;

  editorView.dispatch({
    effects: setDiagnosticsEffect.of(results)
  });

  renderDiagnostics();
}

function renderDiagnostics() {
  const errors = state.diagnostics.filter((d) => d.severity === 'error');
  const warnings = state.diagnostics.filter((d) => d.severity !== 'error');

  const errBadge = document.getElementById('errorCountBadge');
  const warnBadge = document.getElementById('warnCountBadge');
  const pill = document.getElementById('problemsToggleBtn');

  errBadge.textContent = `${errors.length} ${errors.length === 1 ? 'Error' : 'Errors'}`;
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
    top.innerHTML = `
      <span class="diag-line-tag">Line ${diag.line}</span>
      <span style="font-size:0.72rem;text-transform:uppercase;font-weight:700;color:${
        diag.severity === 'error' ? '#fca5a5' : '#fcd34d'
      }">${diag.severity}</span>
    `;

    const msg = document.createElement('div');
    msg.className = 'diag-msg';
    msg.textContent = diag.message;

    const sug = document.createElement('div');
    sug.className = 'diag-suggestion';
    sug.textContent = `Suggestion: ${diag.suggestion}`;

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
      fixBtn.textContent = `⚡ Quick Fix: ${diag.quickFix.label}`;
      fixBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        applyQuickFix(diag.quickFix);
      });
      card.appendChild(fixBtn);
    }

    listEl.appendChild(card);
  });
}

function jumpToLine(lineNumber) {
  if (!editorView) return;
  switchView('editor');
  const doc = editorView.state.doc;
  const targetLine = Math.min(Math.max(1, lineNumber), doc.lines);
  const lineInfo = doc.line(targetLine);
  editorView.dispatch({
    selection: { anchor: lineInfo.from },
    effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' })
  });
  editorView.focus();
}

function applyQuickFix(quickFix) {
  const file = getActiveFileObj();
  if (!file || !editorView) return;
  const fixedCode = quickFix.apply(file.content);
  editorView.dispatch({
    changes: { from: 0, to: editorView.state.doc.length, insert: fixedCode }
  });
  showToast('Quick Fix applied');
}

async function formatActiveFile() {
  const file = getActiveFileObj();
  if (!file || !editorView) return;

  if (typeof window.prettier === 'undefined' || !window.prettierPlugins) {
    showToast('Formatter loading or offline');
    return;
  }

  let parser = 'html';
  if (file.language === 'css') parser = 'css';
  if (file.language === 'javascript') parser = 'babel';

  try {
    const formatted = await window.prettier.format(file.content, {
      parser,
      plugins: window.prettierPlugins,
      tabWidth: state.settings.tabSize,
      singleQuote: file.language === 'javascript'
    });
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: formatted }
    });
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

  const htmlDoc = buildPreviewDocument(state.currentProject, entryHtml);
  iframe.srcdoc = htmlDoc;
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
      <span>📁 ${escapeHtml(folderName)}</span>
      <div class="tree-item-actions">
        <button type="button" class="tree-act-btn add-in-folder" title="New file in folder">+</button>
        <button type="button" class="tree-act-btn danger del-folder" title="Delete folder">🗑</button>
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
      empty.style.cssText = 'font-size:0.78rem;color:var(--text-muted);padding:6px 10px;';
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
      <button type="button" class="tree-act-btn rename-btn" title="Rename File">✎</button>
      <button type="button" class="tree-act-btn danger delete-btn" title="Delete File">🗑</button>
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
    closeBtn.setAttribute('aria-label', `Close ${file.name}`);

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
    title: `Create New ${defaultExt.toUpperCase()} File`,
    desc: folderPrefix ? `Inside folder: ${folderPrefix}/` : 'Enter file name (e.g. about.html, main.css, app.js)',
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
  const language = detectLanguageFromFilename(fileNameOnly);
  proj.files[fullPath] = {
    name: fileNameOnly,
    path: fullPath,
    language,
    content: getStarterTemplate(fileNameOnly)
  };

  openFile(fullPath, true);
  showToast(`Created ${fileNameOnly}`);
}

async function promptCreateFolder() {
  const raw = await showModal({
    title: 'Create New Folder',
    desc: 'Enter folder name (e.g. components, scripts, styles)',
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
  showToast(`Folder "${folderName}" created`);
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
    showToast('A file with that name already exists');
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
    title: 'Save File As',
    desc: 'Create a copy of the active file with a new name:',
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
    content: file.content
  };
  openFile(clean, false);
  showToast(`Saved as ${clean}`);
}

async function deleteFile(path) {
  const proj = state.currentProject;
  const keys = Object.keys(proj.files);
  if (keys.length <= 1) {
    showToast('Cannot delete the last remaining file');
    return;
  }

  const confirmed = await showModal({
    title: 'Delete File?',
    desc: `Are you sure you want to delete "${path}"?`,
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
    desc: `Delete folder "${folderName}" and all files inside it?`,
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
  showToast(`Folder "${folderName}" deleted`);
}

async function promptNewProject() {
  const name = await showModal({
    title: 'New Project',
    desc: 'Enter a name for your new web project:',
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
    showToast('Split Editor + Preview');
  } else {
    showToast('Single Panel View');
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', theme === 'dark' ? '#0b0d12' : '#f1f5f9');
  }
  if (editorView) {
    editorView.dispatch({
      effects: compartments.theme.reconfigure(
        theme === 'dark' ? oneDark : syntaxHighlighting(defaultHighlightStyle)
      )
    });
  }
}

function updateSetting(key, value) {
  state.settings[key] = value;
  studioDB.setMeta('settings', state.settings);

  if (key === 'theme') {
    applyTheme(value);
  } else if (key === 'fontSize' && editorView) {
    editorView.dispatch({
      effects: compartments.fontSize.reconfigure(getFontSizeTheme(value))
    });
  } else if (key === 'tabSize' && editorView) {
    editorView.dispatch({
      effects: compartments.tabSize.reconfigure([
        EditorState.tabSize.of(value),
        indentUnit.of(' '.repeat(value))
      ])
    });
  } else if (key === 'wordWrap' && editorView) {
    editorView.dispatch({
      effects: compartments.wordWrap.reconfigure(value ? EditorView.lineWrapping : [])
    });
  } else if (key === 'autoClose' && editorView) {
    const file = getActiveFileObj();
    editorView.dispatch({
      effects: [
        compartments.autoClose.reconfigure(getAutoCloseExtensions(value)),
        compartments.language.reconfigure(getLanguageExtension(file ? file.language : 'html'))
      ]
    });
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
      showToast('Project exported as ZIP');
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
    showToast('Project saved to IndexedDB');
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
    if (editorView) {
      undo(editorView);
      editorView.focus();
    }
  });
  document.getElementById('redoBtn').addEventListener('click', () => {
    if (editorView) {
      redo(editorView);
      editorView.focus();
    }
  });
  document.getElementById('findBtn').addEventListener('click', () => {
    if (editorView) {
      openSearchPanel(editorView);
      editorView.focus();
    }
  });
  document.getElementById('formatBtn').addEventListener('click', formatActiveFile);

  document.getElementById('problemsToggleBtn').addEventListener('click', () => {
    const drawer = document.getElementById('diagnosticsDrawer');
    drawer.classList.toggle('collapsed');
    runDiagnosticsNow();
  });
  document.getElementById('closeDiagnosticsBtn').addEventListener('click', () => {
    document.getElementById('diagnosticsDrawer').classList.add('collapsed');
  });

  document.getElementById('symbolBar').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-insert]');
    if (!btn || !editorView) return;
    const token = btn.dataset.insert;
    if (token === 'Tab') {
      indentWithTab(editorView);
    } else {
      const sel = editorView.state.selection.main;
      editorView.dispatch({
        changes: { from: sel.from, to: sel.to, insert: token },
        selection: { anchor: sel.from + token.length }
      });
    }
    editorView.focus();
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
    showToast('Preview refreshed');
  });

  document.getElementById('fullscreenPreviewBtn').addEventListener('click', () => {
    const panel = document.getElementById('previewPanel');
    panel.classList.toggle('fullscreen-active');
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
    const next = Math.max(11, state.settings.fontSize - 1);
    updateSetting('fontSize', next);
  });
  document.getElementById('fontIncBtn').addEventListener('click', () => {
    const next = Math.min(24, state.settings.fontSize + 1);
    updateSetting('fontSize', next);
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
    showToast('Starter sample created');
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
  }, 2400);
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
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('SW registration skipped:', err);
      });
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
        showToast('In Chrome Android, tap ⋮ Menu → "Install app" or "Add to Home screen"');
      }
    });
  }
}

initApp();
