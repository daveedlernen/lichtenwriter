// The editor. The document is plain Markdown text, shown Obsidian style:
// Live Preview styles the Markdown in place and hides its symbols, except
// where the cursor is, and the reading view shows the document rendered.
// Threads mode shows the document read-only, and a right-click or a long press
// on a paragraph, heading or footnote attaches a plain text thread to it.
//
// index.html loads editor.js, which is this file bundled with its libraries.
// After changing this file, run `npm install` once and then `npm run build`.

import { EditorState, EditorSelection, RangeSetBuilder } from '@codemirror/state';
import {
  EditorView, Decoration, ViewPlugin, WidgetType, keymap, drawSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown';
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';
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

// ---- Thread tags ----

// A thread is tied to its block by a tag such as <!-- t3 --> at the end of the
// block's text. The tag is part of the block, so it moves with the block when the
// document is edited, and it goes when the block is deleted. Live Preview hides it.

const TAG = /[ \t]*<!-- (t\d+) -->/g;
const stripTags = text => text.replace(TAG, '');

// Where each tag is, with the space before it.
function tagSpans(text, offset = 0) {
  const spans = [];
  for (const m of text.matchAll(TAG)) {
    spans.push({ from: offset + m.index, to: offset + m.index + m[0].length, id: m[1] });
  }
  return spans;
}

const hiddenTags = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(update) {
    if (update.docChanged || update.viewportChanged) this.decorations = this.build(update.view);
  }
  build(view) {
    const builder = new RangeSetBuilder();
    for (const { from, to } of view.visibleRanges) {
      const start = view.state.doc.lineAt(from).from;
      for (const span of tagSpans(view.state.sliceDoc(start, to), start)) {
        builder.add(span.from, span.to, hidden);
      }
    }
    return builder.finish();
  }
}, {
  decorations: plugin => plugin.decorations,
  // The cursor steps over a tag as if it were one character.
  provide: plugin => EditorView.atomicRanges.of(view => view.plugin(plugin)?.decorations ?? Decoration.none),
});

// Backspace or Delete next to a hidden tag deletes the character beyond it, not the
// tag, so a thread isn't detached by accident. Deleting the whole block still deletes it.
const keepTags = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || !tr.isUserEvent('delete')) return tr;
  const { doc } = tr.startState;
  const changes = [];
  tr.changes.iterChanges((from, to) => changes.push({ from, to }));
  if (changes.length !== 1) return tr;
  const { from, to } = changes[0];
  const line = doc.lineAt(from);
  const span = tagSpans(line.text, line.from).find(s => s.from === from && s.to === to);
  if (!span) return tr;
  if (tr.isUserEvent('delete.backward')) {
    if (span.from <= line.from) return [];
    return { changes: { from: span.from - 1, to: span.from }, selection: { anchor: span.from - 1 }, userEvent: 'delete.backward' };
  }
  if (span.to >= doc.length) return [];
  return { changes: { from: span.to, to: span.to + 1 }, selection: { anchor: span.from }, userEvent: 'delete.forward' };
});

// ---- Saved state ----

const SAVED = 'lichtenwriter_block_threads';
const SAMPLE = `# A short document

This is a paragraph. Switch to Threads, then right-click it or press and hold on it, and pick Attach thread.

## A heading

This paragraph already has a thread. The small marker beside it shows that in Threads mode. <!-- t1 -->

Each paragraph, heading and footnote can have one thread.[^1]

[^1]: Footnotes are blocks too.
`;

let saved = null;
try { saved = JSON.parse(localStorage.getItem(SAVED)); } catch {}
// Text of each thread, by tag. A thread whose tag was deleted stays here and goes in the export.
let threads = saved?.threads ?? { t1: 'A thread is a plain text field. Write anything here.' };
const startDoc = saved?.doc ?? SAMPLE;

function save() {
  localStorage.setItem(SAVED, JSON.stringify({ doc: editorView.state.doc.toString(), threads }));
}

// ---- Page ----

const editorView = new EditorView({
  parent: document.getElementById('editor'),
  state: EditorState.create({
    doc: startDoc,
    extensions: [
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      markdownLanguage,
      livePreview,
      hiddenTags,
      keepTags,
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
      EditorView.updateListener.of(update => { if (update.docChanged) save(); }),
    ],
  }),
});
editorView.focus();

// ---- Modes ----

const editorBox = document.getElementById('editor');
const reading = document.getElementById('reading');
const threadsView = document.getElementById('threads');
const panel = document.getElementById('threadPanel');
let mode = 'edit';

function setMode(next) {
  mode = next;
  closeMenu();
  closeThread();
  editorBox.hidden = mode !== 'edit';
  reading.hidden = mode !== 'reading';
  threadsView.hidden = mode !== 'threads';
  if (mode === 'reading') reading.innerHTML = marked.parse(stripTags(editorView.state.doc.toString()));
  if (mode === 'threads') renderThreads();
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  }
  for (const button of document.querySelectorAll('[data-cmd]')) button.disabled = mode !== 'edit';
  if (mode === 'edit') editorView.focus();
}

function toggleReading() { setMode(mode === 'edit' ? 'reading' : 'edit'); }

for (const button of document.querySelectorAll('[data-mode]')) {
  button.onclick = () => setMode(button.dataset.mode);
}
document.addEventListener('keydown', e => {
  if (mode !== 'edit' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
    e.preventDefault();
    toggleReading();
  }
  if (e.key === 'Escape') closeMenu();
});

document.getElementById('toolbar').addEventListener('mousedown', e => {
  if (e.target.closest('[data-cmd]')) e.preventDefault(); // keep the selection
});
for (const button of document.querySelectorAll('[data-cmd]')) {
  button.onclick = () => commands[button.dataset.cmd](editorView);
}

// ---- Threads mode ----

const FOOTNOTE = /^\[\^([^\]]+)\]:\s*/;

// The document's top-level blocks. Paragraphs, headings and footnotes can take a thread.
function blocks() {
  const { state } = editorView;
  const tree = ensureSyntaxTree(state, state.doc.length, 5000) ?? syntaxTree(state);
  const list = [];
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    const text = state.sliceDoc(node.from, node.to);
    let kind = null;
    if (FOOTNOTE.test(text) && (node.name === 'Paragraph' || node.name === 'LinkReference')) kind = 'footnote';
    else if (node.name === 'Paragraph') kind = 'paragraph';
    else if (/^(ATX|Setext)Heading\d$/.test(node.name)) kind = 'heading';
    // A tag goes at the end of the block's text. For a heading underlined with === or ---,
    // that's the end of the line above the underline.
    let end = node.to;
    if (node.name.startsWith('SetextHeading')) end = state.doc.lineAt(node.to).from - 1;
    const tag = tagSpans(text)[0]?.id ?? null;
    list.push({ from: node.from, to: node.to, end, text, kind, tag });
  }
  return list;
}

function renderBlock(block) {
  const text = stripTags(block.text);
  if (block.kind === 'footnote') {
    const label = FOOTNOTE.exec(text)[1];
    return `<p><sup>${escapeHtml(label)}</sup> ${marked.parseInline(text.replace(FOOTNOTE, ''))}</p>`;
  }
  return marked.parse(text);
}

let shown = [];
let openTag = null;

function renderThreads() {
  shown = blocks();
  threadsView.innerHTML = '';
  shown.forEach((block, i) => {
    const div = document.createElement('div');
    div.className = 'block';
    div.innerHTML = renderBlock(block);
    div.dataset.index = i;
    if (block.kind) div.classList.add('attachable');
    if (block.tag) {
      div.classList.add('has-thread');
      const marker = document.createElement('span');
      marker.className = 'marker';
      marker.title = 'Has a thread';
      div.prepend(marker);
    }
    if (block.tag && block.tag === openTag) div.classList.add('open');
    threadsView.append(div);
  });
}

// The menu for a block, from a right-click or a long press.
const menu = document.getElementById('blockMenu');
const menuButton = menu.querySelector('button');
let menuBlock = null;

function openMenu(div, x, y) {
  menuBlock = shown[div.dataset.index];
  menuButton.textContent = menuBlock.tag ? 'Open thread' : 'Attach thread';
  menu.hidden = false;
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, innerWidth - width - 8) + 'px';
  menu.style.top = Math.min(y, innerHeight - height - 8) + 'px';
  menuButton.focus();
}

function closeMenu() {
  menu.hidden = true;
  menuBlock = null;
}

threadsView.addEventListener('contextmenu', e => {
  const div = e.target.closest('.attachable');
  if (!div) return;
  e.preventDefault();
  openMenu(div, e.clientX, e.clientY);
});

let press = null;
threadsView.addEventListener('pointerdown', e => {
  const div = e.target.closest('.attachable');
  if (!div || e.button !== 0) return;
  const { clientX: x, clientY: y } = e;
  press = { x, y, timer: setTimeout(() => { press = null; openMenu(div, x, y); }, 500) };
});
const cancelPress = () => { if (press) clearTimeout(press.timer); press = null; };
threadsView.addEventListener('pointermove', e => {
  if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancelPress();
});
threadsView.addEventListener('pointerup', cancelPress);
threadsView.addEventListener('pointercancel', cancelPress);

document.addEventListener('pointerdown', e => {
  if (!menu.hidden && !menu.contains(e.target)) closeMenu();
});
addEventListener('scroll', closeMenu, true);

menuButton.onclick = () => {
  const block = menuBlock;
  closeMenu();
  if (!block) return;
  let tag = block.tag;
  if (!tag) {
    const used = new Set([...Object.keys(threads), ...tagSpans(editorView.state.doc.toString()).map(s => s.id)]);
    let n = 1;
    while (used.has('t' + n)) n++;
    tag = 't' + n;
    threads[tag] = '';
    editorView.dispatch({ changes: { from: block.end, insert: ` <!-- ${tag} -->` } });
  }
  openThread(tag);
};

// ---- Thread panel ----

const panelText = document.getElementById('threadText');
const panelTitle = document.getElementById('threadTitle');

function openThread(tag) {
  openTag = tag;
  renderThreads();
  const block = shown.find(b => b.tag === tag);
  const words = block ? stripTags(block.text).replace(/^#+\s*|^\[\^[^\]]+\]:\s*/, '').replace(/\s+/g, ' ') : '';
  panelTitle.textContent = words.length > 60 ? words.slice(0, 60) + '…' : words;
  panelText.value = threads[tag] ?? '';
  panel.hidden = false;
  panelText.focus();
}

function closeThread() {
  openTag = null;
  panel.hidden = true;
  if (mode === 'threads') renderThreads();
}

panelText.addEventListener('input', () => {
  if (!openTag) return;
  threads[openTag] = panelText.value;
  save();
});
document.getElementById('threadClose').onclick = closeThread;

// ---- Export and import ----

// With tags kept, the threads go in a comment at the end of the file, keyed by tag:
//
//   <!-- lichtenwriter:threads
//   == t1 ==
//   the thread's text
//   -->
//
// Inside it, "-->" is written "--\>" so it can't end the comment early, and a line
// that looks like a "== t1 ==" header gets a backslash in front.
const THREADS_START = '<!-- lichtenwriter:threads';
const HEADER = /^(\\*)== (t\d+) ==$/;

function encodeThread(text) {
  return text
    .replace(/--(\\*)>/g, '--$1\\>')
    .split('\n').map(line => (HEADER.test(line) ? '\\' + line : line)).join('\n');
}

function decodeThread(text) {
  return text
    .split('\n').map(line => (HEADER.test(line) ? line.slice(1) : line)).join('\n')
    .replace(/--(\\*)\\>/g, '--$1>');
}

function exportText(keep) {
  const doc = editorView.state.doc.toString();
  if (!keep) return stripTags(doc);
  const ids = Object.keys(threads).sort((a, b) => a.slice(1) - b.slice(1));
  if (!ids.length) return doc;
  const body = ids.map(id => `== ${id} ==\n${encodeThread(threads[id])}`).join('\n');
  return `${doc.replace(/\s*$/, '')}\n\n${THREADS_START}\n${body}\n-->\n`;
}

function importText(text) {
  text = text.replace(/\r\n?/g, '\n');
  const next = {};
  const at = text.lastIndexOf(THREADS_START);
  const close = text.lastIndexOf('-->');
  if (at !== -1 && close > at && !text.slice(close + 3).trim()) {
    let id = null;
    const lines = text.slice(at + THREADS_START.length, close).replace(/^\n/, '').replace(/\n$/, '').split('\n');
    for (const line of lines) {
      const m = /^== (t\d+) ==$/.exec(line);
      if (m) { id = m[1]; next[id] = []; }
      else if (id) next[id].push(line);
    }
    for (const key in next) next[key] = decodeThread(next[key].join('\n'));
    text = text.slice(0, at).replace(/\s*$/, '\n');
  }
  // A tag in the document with no thread text gets an empty thread.
  for (const span of tagSpans(text)) next[span.id] ??= '';
  threads = next;
  editorView.dispatch({ changes: { from: 0, to: editorView.state.doc.length, insert: text } });
  save();
  setMode(mode);
}

const exportDialog = document.getElementById('exportDialog');
document.getElementById('export').onclick = () => exportDialog.showModal();
document.getElementById('exportCancel').onclick = () => exportDialog.close();
for (const button of exportDialog.querySelectorAll('[data-keep]')) {
  button.onclick = () => {
    exportDialog.close();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([exportText(button.dataset.keep === 'yes')], { type: 'text/markdown' }));
    link.download = 'document.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
}

const importFile = document.getElementById('importFile');
document.getElementById('import').onclick = () => importFile.click();
importFile.onchange = async () => {
  const file = importFile.files[0];
  importFile.value = '';
  if (file) importText(await file.text());
};
