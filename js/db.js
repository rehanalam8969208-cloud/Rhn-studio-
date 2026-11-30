/**
 * RHN Code Studio - IndexedDB Persistent Storage Engine
 */

const DB_NAME = 'RHNCodeStudioDB';
const DB_VERSION = 1;

class StudioDatabase {
  constructor() {
    this.db = null;
  }

  async init() {
    if (this.db) return this.db;
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };

      request.onsuccess = (event) => {
        this.db = event.target.result;
        resolve(this.db);
      };

      request.onerror = (event) => {
        console.error('IndexedDB error:', event.target.error);
        reject(event.target.error);
      };
    });
  }

  async getAllProjects() {
    await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('projects', 'readonly');
      const store = tx.objectStore('projects');
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async getProject(id) {
    await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('projects', 'readonly');
      const store = tx.objectStore('projects');
      const req = store.get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async saveProject(project) {
    await this.init();
    project.updatedAt = Date.now();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');
      const req = store.put(project);
      req.onsuccess = () => resolve(project);
      req.onerror = () => reject(req.error);
    });
  }

  async deleteProject(id) {
    await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');
      const req = store.delete(id);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  async getMeta(key, defaultValue = null) {
    await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('meta', 'readonly');
      const store = tx.objectStore('meta');
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : defaultValue);
      req.onerror = () => reject(req.error);
    });
  }

  async setMeta(key, value) {
    await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('meta', 'readwrite');
      const store = tx.objectStore('meta');
      const req = store.put({ key, value });
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }
}

export const studioDB = new StudioDatabase();

export function createStarterProject(name = 'Starter Web App') {
  const id = 'proj_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  return {
    id,
    name,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    folders: ['assets'],
    openTabs: ['index.html', 'style.css', 'script.js'],
    activeFile: 'index.html',
    files: {
      'index.html': {
        name: 'index.html',
        path: 'index.html',
        language: 'html',
        content: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RHN Studio Project</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <main class="card">
    <span class="badge">RHN Code Studio</span>
    <h1>Build Anywhere on Android</h1>
    <p>Edit HTML, CSS, and JavaScript with real-time preview, smart autocomplete, and live diagnostics.</p>
    <button id="actionBtn" type="button">Test Interaction</button>
    <p id="statusText" class="status">Ready to code.</p>
  </main>

  <script src="script.js"></script>
</body>
</html>`
      },
      'style.css': {
        name: 'style.css',
        path: 'style.css',
        language: 'css',
        content: `:root {
  --bg: #0b0d12;
  --surface: #151a26;
  --primary: #3b82f6;
  --accent: #8b5cf6;
  --text: #f8fafc;
  --muted: #94a3b8;
}

* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  font-family: system-ui, -apple-system, sans-serif;
  background: radial-gradient(circle at top right, #1e1b4b, var(--bg) 60%);
  color: var(--text);
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.card {
  background: var(--surface);
  border: 1px solid rgba(139, 92, 246, 0.3);
  border-radius: 20px;
  padding: 28px;
  max-width: 420px;
  width: 100%;
  box-shadow: 0 20px 45px rgba(0, 0, 0, 0.45);
}

.badge {
  display: inline-block;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #c4b5fd;
  background: rgba(139, 92, 246, 0.18);
  padding: 6px 12px;
  border-radius: 999px;
  margin-bottom: 14px;
}

h1 {
  font-size: 1.65rem;
  line-height: 1.25;
  margin-bottom: 12px;
  background: linear-gradient(135deg, #60a5fa, #c084fc);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
}

p {
  color: var(--muted);
  line-height: 1.6;
  margin-bottom: 20px;
}

button {
  width: 100%;
  padding: 14px 18px;
  border: none;
  border-radius: 12px;
  font-size: 1rem;
  font-weight: 600;
  color: #ffffff;
  background: linear-gradient(135deg, var(--primary), var(--accent));
  cursor: pointer;
}

.status {
  margin-top: 14px;
  margin-bottom: 0;
  font-size: 0.9rem;
  text-align: center;
  color: #93c5fd;
}`
      },
      'script.js': {
        name: 'script.js',
        path: 'script.js',
        language: 'javascript',
        content: `const btn = document.getElementById('actionBtn');
const statusText = document.getElementById('statusText');
let clicks = 0;

if (btn && statusText) {
  btn.addEventListener('click', () => {
    clicks += 1;
    statusText.textContent = \`Interactive button clicked \${clicks} time\${clicks === 1 ? '' : 's'}!\`;
    console.log('Button clicked:', clicks);
  });
}`
      }
    }
  };
}
