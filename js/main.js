// Startup, switching screens, and saving.

import { History, addBox, newBox, newProject, readBox, readProject, removeBox, updateBox } from './model.js';
import { BOX_CSS, ROW_CSS, closeButton, exportFiles } from './render.js';
import { DrawScreen } from './draw.js';
import { Editor } from './editor.js';
import { PreviewScreen } from './preview.js';
import { readImage } from './images.js';
import { zip } from './zip.js';
import * as store from './store.js';
import { $, $$, make } from './dom.js';

document.head.append(make('style', { textContent: `${BOX_CSS}\n${ROW_CSS}` }));

const history = new History(newProject(navigator.language));
const editor = new Editor(history, { onChange: saveSoon, onRedraw: (box) => draw({ box }) });
const drawing = new DrawScreen({ onDraft: (box) => saveDraft(box) });
const preview = new PreviewScreen({
  onFix: ({ pageId, boxId }) => {
    editor.openPage(pageId, boxId);
    show('editor');
  },
});

let screen = 'editor';
let draft = null; // details of the drawing in progress, saved so a reload doesn't lose it

function show(name) {
  screen = name;
  for (const el of $$('[data-screen]')) el.hidden = el.dataset.screen !== name;
  window.scrollTo(0, 0);
}

function notify(text) {
  $('#notice').textContent = text;
  $('#notice').hidden = !text;
}

// ---------- drawing ----------

/** Open the drawing screen. purpose is 'add', 'edit' or 'close' (the popup close button). */
function draw({ box, purpose = 'edit', pageId = editor.page.id, after = editor.selected }) {
  draft = { purpose, pageId, after };
  const { paper, ink } = history.now;
  // Show the screen first: the pad needs to know how wide it is.
  show('draw');
  drawing.open(box, {
    title: { add: 'Draw a box', edit: 'Redraw', close: 'Draw the popup close button' }[purpose],
    lockType: purpose === 'close',
    paper,
    ink,
    onSave: finishDrawing,
    onCancel: endDrawing,
  });
}

function finishDrawing(box) {
  const { purpose, pageId, after } = draft;
  const project = history.now;
  if (purpose === 'close') {
    editor.change({ ...project, closeBox: box.id, boxes: { ...project.boxes, [box.id]: box } });
  } else if (purpose === 'edit' && Object.hasOwn(project.boxes, box.id)) {
    editor.change(updateBox(project, box.id, box));
  } else {
    const page = project.pages.find((p) => p.id === pageId) ?? project.pages[0];
    editor.pageId = page.id;
    editor.selected = box.id;
    editor.change(addBox(project, page.id, box, after));
  }
  endDrawing();
}

function endDrawing() {
  draft = null;
  store.save('draft', null).catch(saveFailed);
  show('editor');
}

function saveDraft(box) {
  if (draft) store.save('draft', { ...draft, box }).catch(saveFailed);
}

$('#add-drawing').addEventListener('click', () => draw({ box: newBox('paragraph'), purpose: 'add' }));
$('#close-button-draw').addEventListener('click', () => {
  const own = history.now.boxes[history.now.closeBox];
  draw({ box: own ?? newBox('button', closeButton(history.now)), purpose: 'close' });
});
$('#close-button-reset').addEventListener('click', () => {
  editor.change({ ...removeBox(history.now, history.now.closeBox), closeBox: null });
});

// ---------- pictures ----------

$('#add-image').addEventListener('click', () => $('#image-file').click());
$('#image-file').addEventListener('change', async (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (!file) return;
  const pageId = editor.page.id;
  const after = editor.selected;
  try {
    const image = await readImage(file);
    const box = newBox('image', { ...image, size: Math.max(40, Math.min(400, image.w)) });
    if (!history.now.pages.some((p) => p.id === pageId)) return;
    editor.pageId = pageId;
    editor.selected = box.id;
    editor.change(addBox(history.now, pageId, box, after));
    notify('');
  } catch (error) {
    notify(error.message);
  }
});

// ---------- preview and files ----------

$('#open-preview').addEventListener('click', () => {
  show('preview');
  preview.open(history.now, editor.page.id);
});
$('#close-preview').addEventListener('click', () => show('editor'));

function fileName(extension) {
  const name = history.now.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/^\.+/, '').trim();
  return `${name || 'my-site'}.${extension}`;
}

$('#download').addEventListener('click', () => {
  store.downloadFile(fileName('zip'), zip(exportFiles(history.now)), 'application/zip');
});
$('#save-file').addEventListener('click', () => {
  store.downloadFile(fileName('json'), JSON.stringify(history.now), 'application/json');
});
$('#open-file').addEventListener('click', () => $('#project-file').click());
$('#project-file').addEventListener('change', async (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (!file) return;
  let project;
  try {
    project = readProject(JSON.parse(await file.text()));
  } catch (error) {
    notify(error instanceof SyntaxError ? 'That isn’t a site file made with this tool.' : error.message);
    return;
  }
  // Opening is an ordinary change, so Undo brings the previous site back.
  editor.pageId = project.pages[0].id;
  editor.change(project);
  notify(`Opened “${project.name}”. Undo brings back the site you had before.`);
});

// ---------- saving ----------

let timer = null;

function saveSoon() {
  $('#save-status').textContent = 'Saving…';
  clearTimeout(timer);
  timer = setTimeout(saveNow, 400);
}

function saveNow() {
  clearTimeout(timer);
  timer = null;
  store
    .save('project', history.now)
    .then(() => {
      if (!timer) $('#save-status').textContent = 'Saved in this browser';
    })
    .catch(saveFailed);
}

function saveFailed() {
  $('#save-status').textContent = 'Not saved';
  notify('This browser couldn’t save your work. Use “Save a copy” to keep it as a file.');
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && timer) saveNow();
});

document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
  if (e.target.matches('input[type="text"]')) return; // text fields have their own undo
  const target = { editor, draw: drawing.pad }[screen];
  if (!target) return;
  e.preventDefault();
  if (e.shiftKey) target.redo();
  else target.undo();
});

// ---------- startup ----------

async function start() {
  let unfinished = null;
  try {
    const saved = await store.load('project');
    if (saved) history.reset(readProject(saved));
    unfinished = await store.load('draft');
  } catch (error) {
    console.error(error);
    notify('Work saved in this browser couldn’t be opened.');
  }
  editor.render();
  show('editor');
  const box = unfinished && readBox(unfinished.box?.id, unfinished.box);
  if (box?.strokes?.length) {
    draw({ ...unfinished, box });
    drawing.touched = true;
  }
}

start();
