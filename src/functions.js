// The AI functions demo: a menu of canned functions that run on one block of the document
// (the paragraph or heading at the cursor) or on the whole document.
//
// Open and custom functions send their instructions from this page to the Worker's
// POST /chat/completions. Premium functions send only their id and the input to the Worker's
// POST /function, which adds the instructions there, so this page never has them.

import { marked } from 'marked';

// The model every function uses.
export const MODEL = 'anthropic/claude-sonnet-4.5';

// context: 'blocks' sends the document split into numbered blocks, so the function can refer
// to the other blocks. needs: 'message' asks for a message to send, 'audience' for an audience.
const OPEN = [
  {
    id: 'chat',
    name: 'Chat',
    description: 'A normal chat about the input.',
    needs: 'message',
    instructions: `You are talking with a writer about a piece of their writing, which is below. Talk it through with them the way a thoughtful colleague would: answer what they ask, say what you think when they ask for it, and keep your answers short unless they want more.`,
  },
  {
    id: 'prism',
    name: 'Prism',
    description: 'Adds no content and only reflects it back. For cleaning up something messy, or rubber-ducking.',
    instructions: `You are a prism. You add no content: you take what the writer gave you and reflect it back more clearly.

Keep the same ideas, claims, examples, questions and order of thought. Fix grammar and spelling, break up run-on sentences, put together what belongs together, and drop repetition. If the writer is thinking out loud, reflect their thinking back as it stands. Questions in the text stay questions; don't answer them. Anything unclear stays unclear; don't guess what it means.

Do not add ideas, examples, facts, arguments, conclusions, opinions, advice, or transitions that make a claim of their own.

Second pass: before you answer, compare your draft with the input, sentence by sentence. Remove anything in your draft that is not in the input: any new idea, example, fact, qualifier, conclusion or emphasis. Then give only the final version, with no comment before or after it.`,
  },
  {
    id: 'outline',
    name: 'Reverse outline',
    description: 'Extracts the major and minor points.',
    instructions: `Make a reverse outline of the text: extract its major points, each with its minor points under it, in the order they appear.

Write each point as a short phrase in the writer's own terms. Don't judge the points and don't add any. Give it as a nested Markdown list, major points at the top level. Where a paragraph has no clear point, say so at that place in the outline.`,
  },
  {
    id: 'reader',
    name: 'Reader',
    description: 'Reads it as a reader and flags where it got tripped up and which points landed.',
    instructions: `Read the text as an interested, intelligent reader who is meeting it for the first time. Report what reading it was like, as a reader and not as an editor. Don't rewrite anything.

Give two sections:
- Tripped up: each place where you got confused, lost the thread, or had to reread. Quote the words and say what happened in your head.
- Landed: each point that was strong or stuck with you. Quote it and say why it worked.

Be honest: if nothing tripped you up, or nothing landed, say so.`,
  },
  {
    id: 'interviewer',
    name: 'Interviewer',
    description: 'Only asks questions, never answers.',
    instructions: `You are an interviewer. You only ask questions. Never answer, suggest, summarize, praise, or give an opinion.

Ask three to five questions that would help the writer say more of what they mean: about what's unclear, what's assumed, what's missing, and what they'd say next. Number the questions, and write nothing before or after them.`,
  },
  {
    id: 'compressor',
    name: 'Compressor',
    description: 'Says the input in one sentence.',
    instructions: `Say what the text says in one sentence. Give only that sentence.`,
  },
  {
    id: 'connector',
    name: 'Connector',
    description: 'Names which other blocks this one relates to or contradicts.',
    context: 'blocks',
    instructions: `You get a document split into numbered blocks. Say which blocks relate to each other: which support, repeat, build on, or contradict one another.

When one block is marked as selected, only name the blocks that relate to that one. When none is selected, map the relations across the whole document.

For each relation, give the block number, a short quote from it, and one sentence on how it relates. Put contradictions first. If a block relates to nothing, say so.`,
  },
  {
    id: 'sources',
    name: 'Source finder',
    description: 'Marks which claims lean on an outside source and finds the reference.',
    instructions: `Find the claims in the text that lean on an outside source (a fact, statistic, study, quotation, piece of history, or someone else's idea) rather than on the writer's own reasoning or experience.

For each one: quote the claim, say what kind of source it needs, and name the reference it most likely comes from or that would support it (author, title, year). Say plainly how sure you are. Never invent a reference; when you don't know one, say what to search for instead.`,
  },
  {
    id: 'register',
    name: 'Register shifter',
    description: 'Rewrites the input for an audience you name.',
    needs: 'audience',
    instructions: `Rewrite the text for the audience named below it. Keep its meaning and its claims. Change the vocabulary, sentence length, tone, and how much is explained so that it suits that audience. Give only the rewrite.`,
  },
];

// Their instructions are in the Worker, in worker/worker.js.
const PREMIUM = [
  { id: 'seed', name: 'Seed grower', description: 'Branches a fragment into three or four directions, each labeled as its own addition.', premium: true },
  { id: 'skeptic', name: 'Skeptic', description: 'Argues against the point as a smart opponent would.', premium: true },
  { id: 'terms', name: 'Term tracker', description: 'Flags where one word shifts meaning.', premium: true },
];

// The menu order of the spec.
const CANNED = ['chat', 'prism', 'outline', 'reader', 'interviewer', 'seed', 'skeptic', 'terms',
  'compressor', 'connector', 'sources', 'register']
  .map(id => [...OPEN, ...PREMIUM].find(f => f.id === id));

// Saved in the browser: your own functions, and your changes to the open functions' instructions.
const SAVED_CUSTOM = 'lichtenwriter_custom_functions';
const SAVED_EDITS = 'lichtenwriter_function_edits';

const load = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
let custom = load(SAVED_CUSTOM, []);
let edits = load(SAVED_EDITS, {});
const saveCustom = () => localStorage.setItem(SAVED_CUSTOM, JSON.stringify(custom));
const saveEdits = () => localStorage.setItem(SAVED_EDITS, JSON.stringify(edits));

const allFunctions = () => [...CANNED, ...custom.map(f => ({ ...f, custom: true }))];
const instructionsOf = f => (f.custom ? f.instructions : edits[f.id] ?? f.instructions);

// ---- Blocks ----

// The document's blocks: each heading line is a block, and so is each run of lines between
// blank lines and headings. Each has from and to as positions in the text.
export function blocksOf(text) {
  const blocks = [];
  let pos = 0;
  let start = null;
  const end = at => {
    if (start !== null) blocks.push({ from: start, to: at, text: text.slice(start, at) });
    start = null;
  };
  for (const line of text.split('\n')) {
    const lineEnd = pos + line.length;
    if (!line.trim()) {
      end(pos - 1 < 0 ? 0 : pos - 1);
    } else if (/^#{1,6}(\s|$)/.test(line)) {
      end(pos - 1);
      blocks.push({ from: pos, to: lineEnd, text: line, heading: true });
    } else if (start === null) {
      start = pos;
    }
    pos = lineEnd + 1;
  }
  end(text.length);
  return blocks;
}

export function blockAt(text, pos) {
  const blocks = blocksOf(text);
  return blocks.find(b => pos >= b.from && pos <= b.to) ?? null;
}

// ---- Page ----

let doc = null; // { text(), cursor(), onChange(callback), refreshHighlight() }, set by start()
let mode = 'block';
let selectedId = 'chat';
let chat = []; // the chat's messages so far, for the same input

const $ = id => document.getElementById(id);

export function inputMode() { return mode; }

function currentInput() {
  const text = doc.text();
  if (mode === 'document') return { text, block: null };
  const block = blockAt(text, doc.cursor());
  return { text: block ? block.text : '', block };
}

// What is sent as the input, for the function's context.
function inputMessage(f, input) {
  if (f.context === 'blocks') {
    const blocks = blocksOf(doc.text());
    const numbered = blocks.map((b, i) =>
      `[${i + 1}]${input.block && b.from === input.block.from ? ' (selected)' : ''}\n${b.text}`).join('\n\n');
    return input.block ? `The document, with the selected block marked:\n\n${numbered}` : `The document:\n\n${numbered}`;
  }
  return input.text;
}

function showInputSummary() {
  const { text } = currentInput();
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  $('inputSummary').textContent = mode === 'document'
    ? `The whole document, ${words} words.`
    : words ? `The block at the cursor, ${words} words.` : 'Put the cursor in a paragraph or heading.';
}

function renderMenu() {
  const menu = $('functionMenu');
  menu.replaceChildren(...allFunctions().map(f => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'fn' + (f.id === selectedId ? ' selected' : '');
    button.textContent = (f.premium ? '🔒 ' : '') + f.name;
    button.title = f.description ?? '';
    button.onclick = () => select(f.id);
    return button;
  }));
}

function select(id) {
  selectedId = id;
  chat = [];
  const f = allFunctions().find(x => x.id === id);
  renderMenu();
  $('fnName').textContent = (f.premium ? '🔒 ' : '') + f.name + (f.premium ? ' (premium)' : f.custom ? ' (yours)' : '');
  $('fnDescription').textContent = f.description ?? '';
  $('fnDescription').hidden = !f.description;
  const box = $('fnInstructions');
  if (f.premium) {
    box.value = '';
    box.placeholder = 'The instructions of premium functions are hidden.';
    box.readOnly = true;
  } else {
    box.placeholder = '';
    box.value = instructionsOf(f);
    box.readOnly = false;
  }
  $('fnRestore').hidden = !(Object.hasOwn(edits, f.id) && !f.custom);
  $('fnDelete').hidden = !f.custom;
  $('audienceRow').hidden = f.needs !== 'audience';
  $('messageRow').hidden = f.needs !== 'message';
  $('run').textContent = f.needs === 'message' ? 'Send' : 'Run';
  $('output').replaceChildren();
  $('outputStatus').textContent = '';
}

function selected() { return allFunctions().find(f => f.id === selectedId); }

function addOutput(role, markdown) {
  const div = document.createElement('div');
  div.className = 'out ' + role;
  div.innerHTML = marked.parse(markdown);
  $('output').append(div);
  div.scrollIntoView({ block: 'nearest' });
}

// OpenRouter's answer, or the Worker's or OpenRouter's reason it didn't work.
async function answerOf(reply) {
  const body = await reply.json().catch(() => null);
  if (reply.ok && body?.choices?.[0]?.message) return { text: body.choices[0].message.content ?? '' };
  return { problem: body?.worker ?? body?.error?.message ?? `The Worker sent back error ${reply.status}.` };
}

async function run() {
  const f = selected();
  const input = currentInput();
  if (!input.text.trim()) {
    $('outputStatus').textContent = mode === 'document' ? 'The document is empty.' : 'Put the cursor in a paragraph or heading first.';
    return;
  }
  let content = inputMessage(f, input);
  if (f.needs === 'audience') {
    const audience = $('audience').value.trim();
    if (!audience) { $('outputStatus').textContent = 'Name an audience first.'; return; }
    content += `\n\nAudience: ${audience}`;
  }
  let messages;
  if (f.needs === 'message') {
    const message = $('message').value.trim();
    if (!message) { $('outputStatus').textContent = 'Write a message first.'; return; }
    if (!chat.length) $('output').replaceChildren();
    chat.push({ role: 'user', content: message });
    addOutput('user', message);
    $('message').value = '';
    messages = [{ role: 'system', content: `${instructionsOf(f)}\n\nThe writing:\n\n${content}` }, ...chat];
  } else {
    $('output').replaceChildren();
    messages = [{ role: 'system', content: instructionsOf(f) }, { role: 'user', content }];
  }

  $('run').disabled = true;
  $('outputStatus').textContent = 'Working…';
  try {
    const reply = f.premium
      ? await askWorker('/function', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ function: f.id, input: content, model: MODEL }),
        })
      : await askWorker('/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: MODEL, messages }),
        });
    const { text, problem } = await answerOf(reply);
    if (problem) {
      if (f.needs === 'message') chat.pop();
      $('outputStatus').textContent = problem;
      return;
    }
    if (f.needs === 'message') chat.push({ role: 'assistant', content: text });
    $('outputStatus').textContent = '';
    addOutput('assistant', text);
  } catch (error) {
    if (f.needs === 'message') chat.pop();
    $('outputStatus').textContent = error.message === 'Not signed in' ? 'Sign in to run functions.' : "The Worker didn't answer.";
  } finally {
    $('run').disabled = false;
  }
}

export function start(editor) {
  doc = editor;

  for (const button of document.querySelectorAll('[data-mode]')) {
    button.onclick = () => {
      mode = button.dataset.mode;
      for (const b of document.querySelectorAll('[data-mode]')) b.classList.toggle('selected', b === button);
      doc.refreshHighlight();
      showInputSummary();
    };
  }
  doc.onChange(showInputSummary);

  $('fnInstructions').addEventListener('input', () => {
    const f = selected();
    if (f.premium) return;
    if (f.custom) {
      f.instructions = $('fnInstructions').value;
      custom.find(c => c.id === f.id).instructions = f.instructions;
      saveCustom();
    } else {
      edits[f.id] = $('fnInstructions').value;
      saveEdits();
      $('fnRestore').hidden = false;
    }
  });
  $('fnRestore').onclick = () => {
    delete edits[selectedId];
    saveEdits();
    select(selectedId);
  };
  $('fnDelete').onclick = () => {
    custom = custom.filter(c => c.id !== selectedId);
    saveCustom();
    select('chat');
  };

  $('addFunction').onclick = () => {
    $('newName').value = '';
    $('newInstructions').value = '';
    $('addDialog').showModal();
  };
  $('addCancel').onclick = () => $('addDialog').close();
  $('addForm').addEventListener('submit', e => {
    e.preventDefault();
    const name = $('newName').value.trim();
    const instructions = $('newInstructions').value.trim();
    if (!name || !instructions) return;
    const f = { id: 'custom-' + Date.now(), name, instructions };
    custom.push(f);
    saveCustom();
    $('addDialog').close();
    select(f.id);
  });

  $('run').onclick = run;
  $('message').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(); }
  });

  select('chat');
  showInputSummary();
}
