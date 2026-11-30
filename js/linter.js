/**
 * RHN Code Studio - Multi-Language Error & Warning Detection Engine
 */

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

export function analyzeCode(code, language, filename = '') {
  const lang = (language || '').toLowerCase();
  if (lang === 'html' || filename.endsWith('.html') || filename.endsWith('.htm')) {
    return analyzeHTML(code);
  }
  if (lang === 'css' || filename.endsWith('.css')) {
    return analyzeCSS(code);
  }
  if (lang === 'javascript' || lang === 'js' || filename.endsWith('.js')) {
    return analyzeJS(code);
  }
  return [];
}

function analyzeHTML(code) {
  const diagnostics = [];
  const lines = code.split('\n');

  if (typeof window !== 'undefined' && window.HTMLHint) {
    try {
      const rules = {
        'tagname-lowercase': true,
        'attr-lowercase': true,
        'attr-value-double-quotes': true,
        'doctype-first': false,
        'tag-pair': true,
        'spec-char-escape': false,
        'id-unique': true,
        'src-not-empty': true,
        'attr-no-duplication': true,
        'alt-require': true
      };
      const hints = window.HTMLHint.verify(code, rules);
      for (const h of hints) {
        const lineNum = Math.max(1, h.line || 1);
        let quickFix = null;
        let suggestion = 'Check HTML syntax and tag attributes.';

        if (h.rule && h.rule.id === 'alt-require') {
          suggestion = 'Add an alt="" attribute to <img> tags for accessibility.';
          quickFix = {
            label: 'Add alt="" attribute',
            apply: (src) => {
              const arr = src.split('\n');
              arr[lineNum - 1] = arr[lineNum - 1].replace(/<img\b/i, '<img alt=""');
              return arr.join('\n');
            }
          };
        } else if (h.rule && h.rule.id === 'attr-value-double-quotes') {
          suggestion = 'Wrap attribute values in double quotes (").';
          quickFix = {
            label: 'Convert single quotes to double quotes',
            apply: (src) => {
              const arr = src.split('\n');
              arr[lineNum - 1] = arr[lineNum - 1].replace(/=\s*'([^']*)'/g, '="$1"');
              return arr.join('\n');
            }
          };
        } else if (h.rule && h.rule.id === 'tagname-lowercase') {
          suggestion = 'Use lowercase HTML tag names (e.g., <div> instead of <DIV>).';
          quickFix = {
            label: 'Lowercase tag name',
            apply: (src) => {
              const arr = src.split('\n');
              arr[lineNum - 1] = arr[lineNum - 1].replace(/<(\/?)([A-Z0-9-]+)/g, (_, slash, tag) => `<${slash}${tag.toLowerCase()}`);
              return arr.join('\n');
            }
          };
        } else if (h.rule && h.rule.id === 'tag-pair') {
          suggestion = 'Ensure every opening HTML tag has a matching closing tag.';
          const unclosedMatch = h.message.match(/\[\s*([a-zA-Z0-9-]+)\s*\]/);
          if (unclosedMatch) {
            const tagName = unclosedMatch[1];
            quickFix = {
              label: `Insert </${tagName}> at end of line`,
              apply: (src) => {
                const arr = src.split('\n');
                arr[lineNum - 1] = arr[lineNum - 1] + `</${tagName}>`;
                return arr.join('\n');
              }
            };
          }
        }

        diagnostics.push({
          line: lineNum,
          col: h.col || 1,
          severity: h.type === 'error' ? 'error' : 'warning',
          message: h.message,
          suggestion,
          quickFix
        });
      }
    } catch (err) {
      console.warn('HTMLHint check fallback:', err);
    }
  }

  if (diagnostics.length === 0) {
    const stack = [];
    const tagRegex = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
    lines.forEach((lineStr, idx) => {
      const lineNo = idx + 1;
      const cleanLine = lineStr.replace(/<!--.*?-->/g, '');
      let match;
      while ((match = tagRegex.exec(cleanLine)) !== null) {
        const isClosing = match[1] === '/';
        const tag = match[2].toLowerCase();
        const attrs = match[3] || '';
        const isSelfClosing = attrs.trim().endsWith('/') || VOID_TAGS.has(tag);

        if (isSelfClosing) continue;

        if (!isClosing) {
          stack.push({ tag, line: lineNo });
        } else {
          if (stack.length === 0) {
            diagnostics.push({
              line: lineNo,
              col: match.index + 1,
              severity: 'error',
              message: `Unexpected closing tag </${tag}> with no matching opening tag.`,
              suggestion: `Remove </${tag}> or add an opening <${tag}> tag above.`,
              quickFix: {
                label: `Remove stray </${tag}>`,
                apply: (src) => {
                  const arr = src.split('\n');
                  arr[lineNo - 1] = arr[lineNo - 1].replace(new RegExp(`</${tag}>`, 'i'), '');
                  return arr.join('\n');
                }
              }
            });
          } else {
            const top = stack[stack.length - 1];
            if (top.tag === tag) {
              stack.pop();
            } else {
              diagnostics.push({
                line: lineNo,
                col: match.index + 1,
                severity: 'error',
                message: `Mismatched closing tag </${tag}>. Expected </${top.tag}> (opened on line ${top.line}).`,
                suggestion: `Replace </${tag}> with </${top.tag}>.`,
                quickFix: {
                  label: `Change to </${top.tag}>`,
                  apply: (src) => {
                    const arr = src.split('\n');
                    arr[lineNo - 1] = arr[lineNo - 1].replace(new RegExp(`</${tag}>`, 'i'), `</${top.tag}>`);
                    return arr.join('\n');
                  }
                }
              });
              stack.pop();
            }
          }
        }
      }
    });

    while (stack.length > 0) {
      const unclosed = stack.pop();
      diagnostics.push({
        line: unclosed.line,
        col: 1,
        severity: 'error',
        message: `Unclosed tag <${unclosed.tag}>.`,
        suggestion: `Close <${unclosed.tag}> with </${unclosed.tag}>.`,
        quickFix: {
          label: `Append </${unclosed.tag}>`,
          apply: (src) => {
            const arr = src.split('\n');
            arr[unclosed.line - 1] = arr[unclosed.line - 1] + `</${unclosed.tag}>`;
            return arr.join('\n');
          }
        }
      });
    }
  }

  return diagnostics;
}

function analyzeCSS(code) {
  const diagnostics = [];
  const lines = code.split('\n');
  let braceStack = [];
  let inComment = false;

  lines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    let line = rawLine;

    if (inComment) {
      const endIdx = line.indexOf('*/');
      if (endIdx !== -1) {
        line = line.slice(endIdx + 2);
        inComment = false;
      } else {
        return;
      }
    }
    line = line.replace(/\/\*[\s\S]*?\*\//g, '');
    const startComment = line.indexOf('/*');
    if (startComment !== -1) {
      line = line.slice(0, startComment);
      inComment = true;
    }

    const trimmed = line.trim();
    if (!trimmed) return;

    for (let i = 0; i < line.length; i++) {
      if (line[i] === '{') {
        braceStack.push(lineNo);
      } else if (line[i] === '}') {
        if (braceStack.length === 0) {
          diagnostics.push({
            line: lineNo,
            col: i + 1,
            severity: 'error',
            message: 'Unexpected closing brace "}" without matching "{".',
            suggestion: 'Remove the extra "}" or add an opening selector block.',
            quickFix: {
              label: 'Remove extra "}"',
              apply: (src) => {
                const arr = src.split('\n');
                arr[lineNo - 1] = arr[lineNo - 1].replace('}', '');
                return arr.join('\n');
              }
            }
          });
        } else {
          braceStack.pop();
        }
      }
    }

    if (braceStack.length > 0 && !trimmed.includes('{') && !trimmed.includes('}') && !trimmed.startsWith('@')) {
      if (!trimmed.includes(':')) {
        diagnostics.push({
          line: lineNo,
          col: 1,
          severity: 'error',
          message: `Invalid CSS declaration "${trimmed}" (missing colon ":").`,
          suggestion: 'Use "property: value;" syntax inside CSS rule blocks.',
          quickFix: null
        });
      } else if (!trimmed.endsWith(';') && !trimmed.endsWith(',')) {
        diagnostics.push({
          line: lineNo,
          col: rawLine.length,
          severity: 'warning',
          message: 'Missing trailing semicolon ";" at end of CSS declaration.',
          suggestion: 'Add a semicolon ";" at the end of the property line.',
          quickFix: {
            label: 'Add semicolon ";"',
            apply: (src) => {
              const arr = src.split('\n');
              arr[lineNo - 1] = arr[lineNo - 1].replace(/\s*$/, ';');
              return arr.join('\n');
            }
          }
        });
      }

      if (/:\s*;/.test(trimmed)) {
        diagnostics.push({
          line: lineNo,
          col: trimmed.indexOf(':') + 1,
          severity: 'error',
          message: 'CSS property is missing a value before ";".',
          suggestion: 'Provide a valid CSS value after the colon.',
          quickFix: null
        });
      }
    }
  });

  while (braceStack.length > 0) {
    const openLine = braceStack.pop();
    diagnostics.push({
      line: openLine,
      col: 1,
      severity: 'error',
      message: `Unclosed CSS block "{" opened on line ${openLine}.`,
      suggestion: 'Add a closing "}" for this CSS rule block.',
      quickFix: {
        label: 'Append "}" at end of file',
        apply: (src) => src + '\n}'
      }
    });
  }

  return diagnostics;
}

function analyzeJS(code) {
  const diagnostics = [];
  const lines = code.split('\n');

  try {
    const testCode = code
      .replace(/^\s*import\s+.*?;?\s*$/gm, '')
      .replace(/^\s*export\s+(default\s+)?/gm, '');
    new Function(testCode);
  } catch (err) {
    let errorLine = 1;
    const lineMatch = (err.stack || err.message || '').match(/<anonymous>:(\d+):(\d+)/);
    if (lineMatch) {
      errorLine = Math.max(1, parseInt(lineMatch[1], 10) - 2);
    } else {
      errorLine = findUnbalancedJSLine(lines);
    }

    diagnostics.push({
      line: Math.min(errorLine, lines.length),
      col: 1,
      severity: 'error',
      message: `SyntaxError: ${err.message}`,
      suggestion: 'Check for missing brackets, parentheses, commas, or unclosed strings.',
      quickFix: null
    });
  }

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('/*')) return;

    if (/\bvar\s+[a-zA-Z_$]/.test(line)) {
      diagnostics.push({
        line: lineNo,
        col: line.indexOf('var') + 1,
        severity: 'warning',
        message: 'Avoid using "var"; prefer "let" or "const" for block scoping.',
        suggestion: 'Replace "var" with "let" or "const".',
        quickFix: {
          label: 'Replace "var" with "let"',
          apply: (src) => {
            const arr = src.split('\n');
            arr[lineNo - 1] = arr[lineNo - 1].replace(/\bvar\b/, 'let');
            return arr.join('\n');
          }
        }
      });
    }

    if (/[^=!]==[^=]/.test(line) || /!=[^=]/.test(line)) {
      diagnostics.push({
        line: lineNo,
        col: 1,
        severity: 'warning',
        message: 'Use strict equality ("===" or "!==") instead of loose equality ("==" or "!=").',
        suggestion: 'Replace "==" with "===" to avoid unexpected type coercion.',
        quickFix: {
          label: 'Convert to strict equality (=== / !==)',
          apply: (src) => {
            const arr = src.split('\n');
            arr[lineNo - 1] = arr[lineNo - 1]
              .replace(/([^=!])==([^=])/g, '$1===$2')
              .replace(/!=([^=])/g, '!==$1');
            return arr.join('\n');
          }
        }
      });
    }
  });

  return diagnostics;
}

function findUnbalancedJSLine(lines) {
  const stack = [];
  const pairs = { '(': ')', '[': ']', '{': '}' };
  const closers = new Set([')', ']', '}']);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let inStr = null;
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (inStr) {
        if (ch === inStr && line[j - 1] !== '\\') inStr = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        inStr = ch;
        continue;
      }
      if (pairs[ch]) {
        stack.push({ expected: pairs[ch], line: i + 1 });
      } else if (closers.has(ch)) {
        if (stack.length === 0 || stack[stack.length - 1].expected !== ch) {
          return i + 1;
        }
        stack.pop();
      }
    }
    if (inStr && inStr !== '`') {
      return i + 1;
    }
  }
  return stack.length > 0 ? stack[stack.length - 1].line : 1;
}
