'use strict';

window.zoroLibrary = (() => {
  const button = document.getElementById('library-toggle');
  const dialog = document.getElementById('library-dialog');
  const list = document.getElementById('library-list');
  const feedback = document.getElementById('library-feedback');
  const fileInput = document.getElementById('library-files');
  const upload = document.getElementById('library-add');
  let useLibrary = localStorage.getItem('zoro.useLibrary') !== 'off';

  function setToggle() {
    button.setAttribute('aria-pressed', String(useLibrary));
    button.title = useLibrary ? 'Document retrieval on' : 'Document retrieval off';
  }
  function setEnabled(value) {
    useLibrary = Boolean(value);
    localStorage.setItem('zoro.useLibrary', useLibrary ? 'on' : 'off');
    setToggle();
  }
  button.onclick = () => {
    setEnabled(!useLibrary);
    window.zoroSync?.save('settings').catch(error => announce(error.message));
    announce(useLibrary ? 'Zoro will search your documents when you ask a question.' : 'Document retrieval off for new replies.');
  };
  setToggle();
  window.addEventListener('storage', event => {
    if (event.storageArea === localStorage && event.key === 'zoro.useLibrary') {
      useLibrary = event.newValue !== 'off';
      setToggle();
    }
  });

  const node = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  };

  async function request(path = '', options) {
    const response = await fetch('/api/documents' + path, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Document request failed.');
    if (response.status === 202 && data.job) {
      for (let attempt=0; attempt<120; attempt++) {
        await new Promise(resolve => setTimeout(resolve,1000));
        const result = await fetch('/api/document-jobs/' + data.job.id);
        if (!result.ok) throw new Error('Could not check indexing progress.');
        const job = await result.json();
        if (job.state==='done') return {document:job.result};
        if (job.state==='failed') throw new Error(job.error);
      }
      throw new Error('Indexing is still queued. Reopen Documents to check progress.');
    }
    return data;
  }

  function documentRow(document) {
    const row = node('div', undefined, 'library-row');
    const label = node('div');
    label.append(node('strong', document.title), node('small', document.passages + (document.passages === 1 ? ' passage' : ' passages')));
    const actions = node('div', undefined, 'library-actions');
    const remove = control('Remove', () => {
      remove.hidden = true;
      confirm.hidden = false;
      cancel.hidden = false;
      confirm.focus();
    }, 'secondary');
    remove.setAttribute('aria-label', 'Remove ' + document.title);
    const confirm = control('Remove document', async () => {
      confirm.disabled = true;
      try {
        await request('/' + document.id, { method: 'DELETE' });
        row.remove();
        feedback.textContent = 'Document removed from future searches. Excerpts already shown in chats remain there.';
        if (!list.children.length) showDocuments([]);
      } catch (error) {
        feedback.textContent = error.message;
        confirm.disabled = false;
      }
    }, 'danger');
    const cancel = control('Keep', () => {
      confirm.hidden = true;
      cancel.hidden = true;
      remove.hidden = false;
      remove.focus();
    }, 'secondary');
    confirm.hidden = true;
    cancel.hidden = true;
    const edit = control('Edit', () => openEditor(document), 'secondary');
    edit.setAttribute('aria-label', 'Edit ' + document.title);
    if (!document.searchable) label.append(node('small', 'Excluded from search'));
    if (document.downloadable) {
      const download = node('a', 'Download', 'secondary');
      download.href = '/api/documents/' + document.id + '/original';
      download.download = document.title;
      actions.append(download);
    }
    actions.append(edit, remove, confirm, cancel);
    row.append(label, actions);
    return row;
  }

  function showDocuments(documents) {
    list.replaceChildren(...(documents.length ? documents.map(documentRow) : [node('p', 'No documents added yet.', 'activity-empty')]));
  }

  async function refresh() {
    try { showDocuments((await request()).documents); }
    catch (error) { feedback.textContent = error.message; }
  }

  const editor = document.getElementById('document-editor');
  const editForm = document.getElementById('document-edit-form');
  const editStatus = document.getElementById('document-edit-feedback');
  let editingDocument;

  function fileType(file) {
    const pdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
    if (!pdf && !/\.(txt|md|markdown|csv|json)$/i.test(file.name)) throw new Error('Choose a PDF, text, Markdown, CSV, or JSON file.');
    if (file.size > (pdf ? 8_000_000 : 1_000_000)) throw new Error(pdf ? 'PDFs must be under 8 MB.' : 'Text documents must be under 1 MB.');
    return pdf ? 'application/pdf' : 'text/plain';
  }
  function openEditor(item) {
    editingDocument = item;
    editForm.reset();
    document.getElementById('document-name').value = item.title;
    document.getElementById('document-searchable').checked = Boolean(item.searchable);
    editStatus.textContent = '';
    editor.showModal();
  }
  editForm.onsubmit = async event => {
    event.preventDefault();
    const item = editingDocument;
    const title = document.getElementById('document-name').value.trim();
    const searchable = document.getElementById('document-searchable').checked;
    const [file] = document.getElementById('document-replacement').files;
    const submit = editForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    editStatus.textContent = file ? 'Replacing indexed text…' : 'Saving changes…';
    try {
      const options = file ? {
        method: 'PUT', headers: { 'Content-Type': fileType(file), 'X-Document-Name': encodeURIComponent(title),
          'X-Document-Searchable': String(searchable) }, body: file,
      } : {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, searchable }),
      };
      await request('/' + item.id, options);
      if (editingDocument === item && editor.open) editor.close();
      feedback.textContent = 'Document updated.';
      await refresh();
    } catch (error) {
      if (editingDocument === item) editStatus.textContent = error.message;
    } finally { submit.disabled = false; }
  };

  document.getElementById('library-open').onclick = () => {
    if (voiceEnabled) stopVoice();
    feedback.textContent = '';
    dialog.showModal();
    refresh();
  };
  upload.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    if (!files.length) return;
    upload.disabled = true;
    let indexed = 0;
    let saved = 0;
    const errors = [];
    try {
      for (const file of files) {
        try {
          feedback.textContent = 'Indexing ' + file.name + '…';
          const data = await request('', {
            method: 'POST',
            headers: { 'Content-Type': fileType(file), 'X-Document-Name': encodeURIComponent(file.name) },
            body: file,
          });
          if (data.document.duplicate) saved++;
          else indexed++;
        } catch (error) {
          errors.push(file.name + ' — ' + error.message);
        }
      }
      feedback.textContent = [
        indexed ? indexed + (indexed === 1 ? ' document indexed.' : ' documents indexed.') : '',
        saved ? saved + ' already in the library.' : '',
        ...errors,
      ].filter(Boolean).join(' ');
      await refresh();
    } finally {
      upload.disabled = false;
    }
  };

  function renderSources(article, sources) {
    const details = node('details', undefined, 'document-sources');
    details.append(node('summary', 'Retrieved sources (' + sources.length + ')'));
    for (const source of sources) {
      const part = node('div', undefined, 'document-excerpt');
      const location = source.page ? 'page ' + source.page : 'passage ' + source.passage;
      if (source.url && /^https?:\/\//i.test(source.url)) {
        const link = node('a','[' + source.label + '] ' + source.title);
        link.href = source.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        part.append(link, node('p',source.content));
        details.append(part);
        continue;
      }
      part.append(node('strong', '[' + source.label + '] ' + source.title + ' · ' + location), node('p', source.content));
      details.append(part);
    }
    article.append(details);
  }

  return { enabled: () => useLibrary, setEnabled, renderSources };
})();
render();
