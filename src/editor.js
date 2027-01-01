// The editor. The document is plain Markdown text, shown Obsidian style:
// Live Preview styles the Markdown in place and hides its symbols, except
// where the cursor is, and the reading view shows the document rendered.
//
// index.html loads editor.js, which is this file bundled with its libraries.
// After changing this file, run `npm install` once and then `npm run build`.

import { EditorState, EditorSelection } from '@codemirror/state';
import {
  EditorView, Decoration, ViewPlugin, WidgetType, keymap, drawSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { marked } from 'marked';

// ---- Live Preview ----

const hidden = Decoration.replace({});

class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-bullet';
    span.textContent = '•';
    return span;
  }
}

class RuleWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-rule';
    return span;
  }
}

const bullet = Decoration.replace({ widget: new BulletWidget() });
const rule = Decoration.replace({ widget: new RuleWidget() });

const styles = {
  Emphasis: 'cm-em',
  StrongEmphasis: 'cm-strong',
  Strikethrough: 'cm-strike',
  InlineCode: 'cm-code',
  Link: 'cm-link',
};
const inlineMarks = /^(EmphasisMark|StrikethroughMark|CodeMark|LinkMark|URL|LinkTitle|LinkLabel)$/;

function touches(state, from, to) {
  return state.selection.ranges.some(range => range.from <= to && range.to >= from);
}

function touchesLine(state, pos) {
  const line = state.doc.lineAt(pos);
  return touches(state, line.from, line.to);
}

function buildDecorations(view) {
  const { state } = view;
  const decorations = [];
  const lineClass = (pos, className) => {
    const line = state.doc.lineAt(pos);
    decorations.push(Decoration.line({ class: className }).range(line.from));
  };
  // Hides text, along with the space that follows a heading or quote mark.
  const hide = (from, to, withSpace) => {
    if (withSpace && state.doc.sliceString(to, to + 1) === ' ') to++;
    if (to > from) decorations.push(hidden.range(from, to));
  };

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from, to,
      enter(node) {
        const name = node.name;
        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          lineClass(node.from, 'cm-h cm-h' + heading[1]);
          if (!touchesLine(state, node.from)) {
            for (let mark = node.node.firstChild; mark; mark = mark.nextSibling) {
              if (mark.name === 'HeaderMark') hide(mark.from, mark.to, mark.from === node.from);
            }
          }
          return;
        }
        if (name === 'Blockquote') {
          for (let pos = node.from; pos <= node.to;) {
            const line = state.doc.lineAt(pos);
            lineClass(line.from, 'cm-quote');
            pos = line.to + 1;
          }
          return;
        }
        if (name === 'QuoteMark') {
          if (!touchesLine(state, node.from)) hide(node.from, node.to, true);
          return;
        }
        if (name === 'ListMark') {
          const text = state.doc.sliceString(node.from, node.to);
          if (/^[-*+]$/.test(text) && !touches(state, node.from, node.to + 1)) {
            decorations.push(bullet.range(node.from, node.to));
          }
          return;
        }
        if (name === 'HorizontalRule') {
          if (!touchesLine(state, node.from)) decorations.push(rule.range(node.from, node.to));
          return false;
        }
        if (name === 'FencedCode' || name === 'CodeBlock') {
          for (let pos = node.from; pos <= node.to;) {
            const line = state.doc.lineAt(pos);
            lineClass(line.from, 'cm-codeblock');
            pos = line.to + 1;
          }
          return false;
        }
        if (styles[name]) {
          if (node.to > node.from) decorations.push(Decoration.mark({ class: styles[name] }).range(node.from, node.to));
          if (!touches(state, node.from, node.to)) {
            for (let mark = node.node.firstChild; mark; mark = mark.nextSibling) {
              if (inlineMarks.test(mark.name)) hide(mark.from, mark.to);
            }
            // A link shows only its words: "[words](address)" hides from "](" on.
            if (name === 'Link') {
              const close = node.node.getChildren('LinkMark')[1];
              if (close) hide(close.from, node.to);
            }
          }
        }
      },
    });
  }
  return Decoration.set(decorations, true);
}

const livePreview = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = buildDecorations(view); }
  update(update) {
    if (update.docChanged || update.selectionSet || update.viewportChanged ||
        syntaxTree(update.state) !== syntaxTree(update.startState)) {
      this.decorations = buildDecorations(update.view);
    }
  }
}, { decorations: plugin => plugin.decorations });

// ---- Formatting commands ----

// Puts a marker such as ** around each selection, or takes it off again.
function wrap(marker) {
  return view => {
    const { state } = view;
    const n = marker.length;
    view.dispatch(state.changeByRange(range => {
      const before = state.sliceDoc(range.from - n, range.from);
      const after = state.sliceDoc(range.to, range.to + n);
      if (before === marker && after === marker) {
        return {
          changes: [{ from: range.from - n, to: range.from }, { from: range.to, to: range.to + n }],
          range: EditorSelection.range(range.from - n, range.to - n),
        };
      }
      return {
        changes: [{ from: range.from, insert: marker }, { from: range.to, insert: marker }],
        range: EditorSelection.range(range.from + n, range.to + n),
      };
    }));
    view.focus();
    return true;
  };
}

const PREFIX = /^(#{1,6} |> |[-*+] |\d+[.)] )*/;

// Sets the start of each selected line: '# ' for a heading, '> ' for a quote, and so on.
// With toggle, lines that already start that way go back to plain text.
function linePrefix(prefix, toggle) {
  return view => {
    const { state } = view;
    const lines = [];
    for (const range of state.selection.ranges) {
      for (let pos = range.from; pos <= range.to;) {
        const line = state.doc.lineAt(pos);
        if (!lines.some(l => l.from === line.from)) lines.push(line);
        pos = line.to + 1;
      }
    }
    const has = old => (typeof prefix === 'function' ? /^\d+[.)] $/.test(old) : old === prefix);
    const undo = toggle && lines.every(line => has(line.text.match(PREFIX)[0]));
    const changes = lines.map((line, i) => {
      const old = line.text.match(PREFIX)[0];
      const insert = undo ? '' : typeof prefix === 'function' ? prefix(i) : prefix;
      return { from: line.from, to: line.from + old.length, insert };
    });
    view.dispatch({ changes });
    view.focus();
    return true;
  };
}

const commands = {
  bold: wrap('**'),
  italic: wrap('*'),
  text: linePrefix(''),
  h1: linePrefix('# '),
  h2: linePrefix('## '),
  h3: linePrefix('### '),
  quote: linePrefix('> ', true),
  bullets: linePrefix('- ', true),
  numbers: linePrefix(i => `${i + 1}. `, true),
};

// ---- Reading view ----

const escapeHtml = text => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const safeUrl = href => (/^\s*(javascript|vbscript|data):/i.test(href) ? '' : href);

// HTML typed into the document is shown as text, as it is in Live Preview.
marked.use({
  gfm: true,
  breaks: false,
  renderer: {
    html: token => escapeHtml(token.text),
    link(token) {
      const href = safeUrl(token.href);
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
      return `<a href="${escapeHtml(href)}"${title}>${this.parser.parseInline(token.tokens)}</a>`;
    },
    image(token) {
      return `<img src="${escapeHtml(safeUrl(token.href))}" alt="${escapeHtml(token.text)}">`;
    },
  },
});

// ---- Page ----

const editorView = new EditorView({
  parent: document.getElementById('editor'),
  state: EditorState.create({
    doc: '',
    extensions: [
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      markdownLanguage,
      livePreview,
      keymap.of([
        { key: 'Mod-b', run: commands.bold },
        { key: 'Mod-i', run: commands.italic },
        { key: 'Mod-e', run: () => { toggleReading(); return true; } },
        ...markdownKeymap,
        ...historyKeymap,
        ...defaultKeymap,
        indentWithTab,
      ]),
      EditorView.contentAttributes.of({ 'aria-label': 'Document', spellcheck: 'true' }),
    ],
  }),
});
editorView.focus();

const reading = document.getElementById('reading');
const readingButton = document.getElementById('readingToggle');

function toggleReading() {
  const show = reading.hidden;
  if (show) reading.innerHTML = marked.parse(editorView.state.doc.toString());
  reading.hidden = !show;
  document.getElementById('editor').hidden = show;
  readingButton.textContent = show ? 'Edit' : 'Reading view';
  for (const button of document.querySelectorAll('[data-cmd]')) button.disabled = show;
  if (!show) editorView.focus();
}

readingButton.onclick = toggleReading;
document.addEventListener('keydown', e => {
  if (!reading.hidden && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
    e.preventDefault();
    toggleReading();
  }
});

document.getElementById('toolbar').addEventListener('mousedown', e => e.preventDefault()); // keep the selection
for (const button of document.querySelectorAll('[data-cmd]')) {
  button.onclick = () => commands[button.dataset.cmd](editorView);
}

// The document is already Markdown, so it's saved as it is.
document.getElementById('export').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([editorView.state.doc.toString()], { type: 'text/markdown' }));
  link.download = 'document.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
