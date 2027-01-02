// The editor. The document is plain Markdown text, shown Obsidian style:
// Live Preview styles the Markdown in place and hides its symbols, except
// where the cursor is, and the reading view shows the document rendered.
//
// index.html loads editor.js, which is this file bundled with its libraries.
// After changing this file, run `npm install` once and then `npm run build`.

import { EditorState, EditorSelection, StateField, StateEffect, Annotation, Transaction } from '@codemirror/state';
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

// ---- Sections ----

// The document shows as a stack of sections. A section starts at each heading
// (any level) and runs to the next one. Text before the first heading is a
// section of its own. Each section is a row with an arrow that collapses or
// expands it in place, and a panel button that opens it in the side view.
// The text itself stays one Markdown document.

const toggleSection = StateEffect.define();
const setSide = StateEffect.define();

function findSections(state) {
  const { doc } = state;
  const starts = [];
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    if (/^(ATX|Setext)Heading\d$/.test(node.name)) {
      starts.push({ from: doc.lineAt(node.from).from, headEnd: doc.lineAt(node.to).to });
    }
  }
  const sections = [];
  if (!starts.length || starts[0].from > 0) {
    sections.push({ from: 0, headEnd: -1, to: starts.length ? starts[0].from - 1 : doc.length, title: 'Untitled' });
  }
  starts.forEach((start, i) => {
    const to = i + 1 < starts.length ? starts[i + 1].from - 1 : doc.length;
    const title = doc.lineAt(start.from).text.replace(/^#{1,6}\s*/, '').replace(/\s+#+\s*$/, '').trim();
    sections.push({ ...start, to, title: title || 'Untitled' });
  });
  return sections;
}

function icon(paths) {
  return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}
const chevronIcon = icon('<path d="M6 3.5 10.5 8 6 12.5"/>');
const panelIcon = icon('<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5"/><path d="M9.5 2.75v10.5"/>');

function sectionButton(view, kind, from, on) {
  const button = document.createElement('span');
  button.className = `cm-sec-${kind}` + (on ? ' cm-sec-on' : '');
  button.innerHTML = kind === 'chevron' ? chevronIcon : panelIcon;
  button.title = kind === 'chevron' ? (on ? 'Collapse' : 'Expand') : (on ? 'Close side view' : 'Open in side view');
  button.setAttribute('role', 'button');
  button.setAttribute('aria-label', button.title);
  button.onmousedown = e => {
    e.preventDefault();
    if (kind === 'chevron') toggleCollapse(view, from);
    else openSide(from);
  };
  return button;
}

class ButtonWidget extends WidgetType {
  constructor(kind, from, on) { super(); this.kind = kind; this.from = from; this.on = on; }
  eq(other) { return other.kind === this.kind && other.from === this.from && other.on === this.on; }
  toDOM(view) { return sectionButton(view, this.kind, this.from, this.on); }
}

// The row for the text before the first heading, which has no heading line of its own.
class IntroRowWidget extends WidgetType {
  constructor(collapsed, open) { super(); this.collapsed = collapsed; this.open = open; }
  eq(other) { return other.collapsed === this.collapsed && other.open === this.open; }
  toDOM(view) {
    const row = document.createElement('div');
    row.className = 'cm-sec-introrow' + (this.collapsed ? ' cm-sec-end' : '') + (this.open ? ' cm-sec-open' : '');
    const title = document.createElement('span');
    title.className = 'cm-sec-introtitle';
    title.textContent = 'Untitled';
    row.append(sectionButton(view, 'chevron', 0, !this.collapsed), title, sectionButton(view, 'panel', 0, this.open));
    return row;
  }
}

const hiddenBody = Decoration.replace({ block: true });

function computeSections(state, collapsed, side) {
  const { doc } = state;
  const sections = findSections(state);
  collapsed = new Set([...collapsed].filter(pos => sections.some(s => s.from === pos)));
  const decorations = [];
  const hidden = [];
  const lineClass = (pos, className) => decorations.push(Decoration.line({ class: className }).range(doc.lineAt(pos).from));
  for (const s of sections) {
    const isCollapsed = collapsed.has(s.from);
    const open = side && side.from === s.from ? ' cm-sec-open' : '';
    const bodyFrom = s.headEnd < 0 ? s.from : s.headEnd + 1;
    const hasBody = bodyFrom <= s.to;
    if (s.headEnd < 0) {
      decorations.push(Decoration.widget({ widget: new IntroRowWidget(isCollapsed, !!open), block: true, side: -1 }).range(0));
    } else {
      for (let pos = s.from; pos <= s.headEnd;) {
        const line = doc.lineAt(pos);
        const last = line.to >= s.headEnd && (isCollapsed || !hasBody);
        lineClass(pos, (pos === s.from ? 'cm-sec-head' : 'cm-sec-headmore') + open + (last ? ' cm-sec-end' : ''));
        pos = line.to + 1;
      }
      decorations.push(Decoration.widget({ widget: new ButtonWidget('chevron', s.from, !isCollapsed), side: -1 }).range(s.from));
      decorations.push(Decoration.widget({ widget: new ButtonWidget('panel', s.from, !!open), side: 1 }).range(doc.lineAt(s.from).to));
    }
    if (!hasBody) continue;
    if (isCollapsed) {
      decorations.push(hiddenBody.range(bodyFrom, s.to));
      hidden.push(hiddenBody.range(bodyFrom, s.to));
      continue;
    }
    for (let pos = bodyFrom; pos <= s.to;) {
      const line = doc.lineAt(pos);
      lineClass(pos, 'cm-sec-body' + open + (line.to >= s.to ? ' cm-sec-end' : ''));
      pos = line.to + 1;
    }
  }
  return {
    sections, collapsed, side,
    decorations: Decoration.set(decorations, true),
    hidden: Decoration.set(hidden, true),
  };
}

const sectionField = StateField.define({
  create: state => computeSections(state, new Set(), null),
  update(value, tr) {
    let { collapsed, side } = value;
    if (tr.docChanged) {
      collapsed = new Set([...collapsed].map(pos => tr.changes.mapPos(pos, -1)));
      // The side view's text grows with typing at either of its ends.
      if (side) side = { from: tr.changes.mapPos(side.from, -1), to: tr.changes.mapPos(side.to, 1) };
    }
    for (const effect of tr.effects) {
      if (effect.is(toggleSection)) {
        collapsed = new Set(collapsed);
        if (collapsed.has(effect.value)) collapsed.delete(effect.value);
        else collapsed.add(effect.value);
      }
      if (effect.is(setSide)) side = effect.value;
    }
    if (!tr.docChanged && collapsed === value.collapsed && side === value.side &&
        syntaxTree(tr.state) === syntaxTree(tr.startState)) return value;
    return computeSections(tr.state, collapsed, side);
  },
  provide: field => [
    EditorView.decorations.from(field, value => value.decorations),
    EditorView.atomicRanges.of(view => view.state.field(field).hidden),
  ],
});

// Collapsing a section with the cursor in it moves the cursor to its heading.
function toggleCollapse(view, from) {
  const { sections, collapsed } = view.state.field(sectionField);
  const s = sections.find(s => s.from === from);
  if (!s) return;
  const spec = { effects: toggleSection.of(from) };
  if (!collapsed.has(from)) {
    const bodyFrom = s.headEnd < 0 ? s.from : s.headEnd + 1;
    const head = view.state.selection.main.head;
    if (head >= bodyFrom && head <= s.to) {
      spec.selection = { anchor: s.headEnd < 0 ? Math.min(s.to + 1, view.state.doc.length) : s.headEnd };
    }
  }
  view.dispatch(spec);
}

// ---- Page ----

// Until documents can be opened, the page starts with a short example so the sections show.
const example = `This text comes before the first heading, so it's a section of its own.

# Chapter one

Each heading starts a section. The arrow on its row collapses or expands it, and the panel button at the right end of the row opens it in the side view.

## A scene

A section runs to the next heading, whatever the heading's level.

# Chapter two

Edits in the side view show up here, and edits here show up in the side view.
`;

const fromSide = Annotation.define();
const fromMain = Annotation.define();
let activeView = null;
let sideView = null;

const sharedExtensions = [
  history(),
  drawSelection(),
  EditorView.lineWrapping,
  markdownLanguage,
  livePreview,
  EditorView.contentAttributes.of({ spellcheck: 'true' }),
  EditorView.updateListener.of(update => {
    if (update.focusChanged && update.view.hasFocus) activeView = update.view;
  }),
];

const editKeys = [
  { key: 'Mod-b', run: commands.bold },
  { key: 'Mod-i', run: commands.italic },
  { key: 'Mod-e', run: () => { toggleReading(); return true; } },
  ...markdownKeymap,
  ...historyKeymap,
  ...defaultKeymap,
  indentWithTab,
];

const editorView = new EditorView({
  parent: document.getElementById('editor'),
  state: EditorState.create({
    doc: example,
    extensions: [
      ...sharedExtensions,
      sectionField,
      keymap.of(editKeys),
      EditorView.contentAttributes.of({ 'aria-label': 'Document' }),
      EditorView.updateListener.of(update => {
        if (!update.docChanged || !sideView) return;
        if (!update.transactions.some(tr => tr.annotation(fromSide))) {
          const side = update.state.field(sectionField).side;
          if (side) showInSide(update.state.sliceDoc(side.from, side.to));
        }
        showSideTitle();
      }),
    ],
  }),
});
activeView = editorView;
editorView.focus();

// ---- Side view ----

const sidePanel = document.getElementById('side');
const sideTitle = document.getElementById('sideTitle');

// The side view edits one section's text. Its edits go into the document, and the
// document's edits to that section come back into it.
function sideDispatch(transactions, view) {
  view.update(transactions);
  for (const tr of transactions) {
    if (!tr.docChanged || tr.annotation(fromMain)) continue;
    const side = editorView.state.field(sectionField).side;
    if (!side) continue;
    const changes = [];
    tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
      changes.push({ from: side.from + fromA, to: side.from + toA, insert: inserted });
    });
    editorView.dispatch({ changes, annotations: fromSide.of(true) });
  }
  if (transactions.some(tr => tr.docChanged)) showSideTitle();
}

// Replaces only the part of the side view's text that differs, so its cursor stays put.
function showInSide(text) {
  const old = sideView.state.doc.toString();
  if (old === text) return;
  let start = 0;
  while (start < old.length && start < text.length && old[start] === text[start]) start++;
  let end = 0;
  while (end < old.length - start && end < text.length - start &&
         old[old.length - 1 - end] === text[text.length - 1 - end]) end++;
  sideView.dispatch({
    changes: { from: start, to: old.length - end, insert: text.slice(start, text.length - end) },
    annotations: [fromMain.of(true), Transaction.addToHistory.of(false)],
  });
}

function showSideTitle() {
  const first = sideView.state.doc.line(1).text;
  const heading = /^#{1,6}\s/.test(first) ? first.replace(/^#{1,6}\s*/, '').replace(/\s+#+\s*$/, '').trim() : '';
  sideTitle.textContent = heading || 'Untitled';
}

function openSide(from) {
  const { sections, side } = editorView.state.field(sectionField);
  if (side && side.from === from && !sidePanel.hidden) {
    closeSide();
    return;
  }
  const s = sections.find(s => s.from === from);
  if (!s) return;
  editorView.dispatch({ effects: setSide.of({ from: s.from, to: s.to }) });
  const state = EditorState.create({
    doc: editorView.state.sliceDoc(s.from, s.to),
    extensions: [
      ...sharedExtensions,
      keymap.of([{ key: 'Escape', run: () => { closeSide(); return true; } }, ...editKeys]),
      EditorView.contentAttributes.of({ 'aria-label': 'Section in the side view' }),
    ],
  });
  if (sideView) sideView.setState(state);
  else sideView = new EditorView({ parent: document.getElementById('sideEditor'), state, dispatchTransactions: sideDispatch });
  sidePanel.hidden = false;
  showSideTitle();
  sideView.focus();
}

function closeSide() {
  sidePanel.hidden = true;
  editorView.dispatch({ effects: setSide.of(null) });
  editorView.focus();
}

document.getElementById('sideClose').onclick = closeSide;

// ---- Reading view and toolbar ----

const reading = document.getElementById('reading');
const readingButton = document.getElementById('readingToggle');

function toggleReading() {
  const show = reading.hidden;
  if (show) reading.innerHTML = marked.parse(editorView.state.doc.toString());
  reading.hidden = !show;
  document.getElementById('editor').hidden = show;
  document.body.classList.toggle('reading', show);
  readingButton.textContent = show ? 'Edit' : 'Reading view';
  for (const button of document.querySelectorAll('[data-cmd]')) button.disabled = show;
  if (!show) (activeView || editorView).focus();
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
  button.onclick = () => commands[button.dataset.cmd](activeView || editorView);
}

// The toolbar's height, so the side view sits below it.
const toolbar = document.getElementById('toolbar');
new ResizeObserver(() => document.body.style.setProperty('--toolbar', toolbar.offsetHeight + 'px')).observe(toolbar);

// The document is already Markdown, so it's saved as it is.
document.getElementById('export').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([editorView.state.doc.toString()], { type: 'text/markdown' }));
  link.download = 'document.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
