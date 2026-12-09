'use strict';
const $ = id => document.getElementById(id);
const read = (store, key, fallback) => {
  try { return JSON.parse(store.getItem(key)) ?? fallback; } catch { return fallback; }
};
const conversations = read(localStorage, 'zoro.conversations', []);
const notes = read(localStorage, 'zoro.notes', []);
let voiceOptions = read(localStorage, 'zoro.voice', { voice:'af_heart', speed:1 });
let profile = read(localStorage, 'zoro.profile', {});
let privacy = { history: true, memory: true, ...read(localStorage, 'zoro.privacy', {}) };
const stored = read(sessionStorage, 'zoro.prefs', read(localStorage, 'oni.providers', {}));
const prefs = stored.profiles ? stored : {
  ...(stored.key || stored.model ? { provider: 'openai' } : {}),
  profiles: { openai: stored },
};
// Migrate earlier tab preferences without retaining interactive provider credentials.
delete prefs.key;
for (const entry of Object.values(prefs.profiles)) delete entry.key;
sessionStorage.setItem('zoro.prefs', JSON.stringify(prefs));
const interfaceDefaults = {theme:'dark', font:'sans', motion:'system', sidebar:'closed', sound:'device', style:'', language:'', instructions:''};
let interfacePrefs = {...interfaceDefaults, ...read(localStorage, 'oni.interface', {})};
const lightDevice = matchMedia('(prefers-color-scheme: light)');
function applyInterface() {
  const root = document.documentElement;
  root.dataset.theme = interfacePrefs.theme === 'system' ? (lightDevice.matches ? 'light' : 'dark') : interfacePrefs.theme;
  root.dataset.font = interfacePrefs.font;
  root.dataset.motion = interfacePrefs.motion;
}
function fillInterface(values) {
  for (const key of Object.keys(interfaceDefaults)) $('pref-' + key).value = values[key];
}
lightDevice.addEventListener('change', applyInterface);
applyInterface();
$('pref-reset').onclick = () => fillInterface(interfaceDefaults);
const providerNames = { openai: 'OpenAI', ollama: 'Ollama', compatible: 'Compatible API' };
const providerHints = {
  openai: 'Configure OPENAI_API_KEY on the Oni server.',
  ollama: 'Reads models from the Ollama server reachable by Oni. Start Ollama and pull a model first.',
  compatible: 'Use an OpenAI-compatible endpoint such as LM Studio, llama.cpp, or vLLM. Oni’s server sets the API base URL.',
};
let active = conversations.find(chat => chat.id === sessionStorage.getItem('zoro.active'));
let attached = null;
let attachmentRequest;
let transcriptRequest;
let pending = null;
let streamedText = '';
let archiveView = false;
let replyController;
let selectedChat;
let error = null;
let server = {};
let voiceEnabled = false;
let recognition;
let recording = false;
let transcribing = false;
let speaking = false;
let workingOnTask = false;
let wakeArmed = false;
let wakeTimer;
let wakeSession = false;
let speechTurn = 0;

function updateActivityStatus() {
  const workspace = window.zoroWorkspace;
  const [phase, label] = speaking ? ['speaking', 'Speaking']
    : transcribing ? ['working', 'Transcribing']
    : recognition && !pending && !wakeSession ? ['listening', recording ? 'Recording' : 'Listening']
    : workspace?.needsApproval() ? ['approval', 'Awaiting approval']
    : workingOnTask || workspace?.hasWork() ? ['working', 'Working']
    : pending ? ['planning', 'Planning']
    : wakeArmed ? ['standby', 'Wake word on'] : ['standby', ''];
  document.body.dataset.phase = phase;
  $('activity-status').textContent = label;
  $('activity-status').hidden = !label;
}
const prompt = $('prompt');
const feedback = $('feedback');
const thread = $('thread');
const fallback = feedback.textContent;
const chatDrafts = new Map();

function svg(name) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(icon.namespaceURI, 'use');
  use.setAttribute('href', '#' + name);
  icon.append(use);
  return icon;
}

function announce(message = fallback) { feedback.textContent = message; }
function updateSendState() {
  document.querySelector('.send').disabled = Boolean(pending || attachmentRequest);
}
function clearAttachment() {
  attachmentRequest?.abort();
  attachmentRequest = undefined;
  setAttachment(null);
  updateSendState();
}
function leaveChat() {
  if (voiceEnabled || recognition || speaking) stopVoice();
  clearAttachment();
}
function persist() {
  if (!server.account) localStorage.setItem('zoro.conversations', JSON.stringify(conversations.filter(chat => !chat.temporary)));
  window.zoroSync?.save('chats').catch(() => {});
  if (active && !active.temporary) sessionStorage.setItem('zoro.active', active.id);
  else sessionStorage.removeItem('zoro.active');
}
window.addEventListener('storage', event => {
  if (event.storageArea !== localStorage) return;
  if (event.key === 'oni.interface' && !server.account) {
    interfacePrefs = {...interfaceDefaults, ...read(localStorage, 'oni.interface', {})};
    applyInterface();
    return;
  }
  if (event.key === 'zoro.profile') {
    profile = read(localStorage, 'zoro.profile', {});
    renderProfile();
    return;
  }
  if (event.key === 'zoro.privacy') {
    privacy = { history: true, memory: true, ...read(localStorage, 'zoro.privacy', {}) };
    return;
  }
  if (event.key !== 'zoro.conversations' || server.account) return;
  const previous = active;
  const incoming = [...conversations.filter(chat => chat.temporary), ...read(localStorage, 'zoro.conversations', [])];
  const storedPending = pending && incoming.find(chat => chat.id === pending.id);
  if (pending && !storedPending) stopResponse();
  if (storedPending) {
    pending.title = storedPending.title;
    pending.pinned = storedPending.pinned;
    pending.archived = storedPending.archived;
  }
  conversations.splice(0, conversations.length, ...incoming.map(chat => chat.id === pending?.id ? pending : chat));
  active = conversations.find(chat => chat.id === previous?.id);
  if (selectedChat) {
    selectedChat = conversations.find(chat => chat.id === selectedChat.id);
    if (!selectedChat) $('chat-dialog').close();
  }
  if (previous && !active) {
    leaveChat();
    prompt.value = '';
    resize();
    chatDrafts.delete(previous.id);
    sessionStorage.removeItem('zoro.active');
  }
  render();
});
function resize() {
  prompt.style.height = 'auto';
  prompt.style.height = Math.min(prompt.scrollHeight, 130) + 'px';
}
function control(text, action, className = 'copy') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = text;
  button.onclick = action;
  return button;
}
function copyText(text, button) {
  if (!navigator.clipboard) return announce('Clipboard access is unavailable.');
  navigator.clipboard.writeText(text).then(() => {
    button.textContent = 'Copied';
  }).catch(() => announce('Clipboard access is unavailable.'));
}

function openChatOptions(chat) {
  selectedChat = chat;
  $('chat-name').value = chat.title;
  $('chat-pin').textContent = chat.pinned ? 'Unpin chat' : 'Pin chat';
  $('chat-archive').textContent = chat.archived ? 'Restore chat' : 'Archive chat';
  $('chat-dialog').showModal();
}
$('thread-options').onclick = () => openChatOptions(active);
$('chat-dialog-close').onclick = () => $('chat-dialog').close();
$('chat-rename').onsubmit = event => {
  event.preventDefault();
  const value = $('chat-name').value.trim();
  if (!selectedChat || !value) return;
  selectedChat.title = value;
  persist();
  render();
  $('chat-dialog').close();
};
$('chat-pin').onclick = () => {
  if (!selectedChat) return;
  selectedChat.pinned = !selectedChat.pinned;
  persist();
  render();
  $('chat-dialog').close();
};
$('archive-view').onclick = () => {
  archiveView = !archiveView;
  $('archive-view').setAttribute('aria-pressed', String(archiveView));
  render(false);
};
$('chat-archive').onclick = () => {
  if (!selectedChat) return;
  selectedChat.archived = !selectedChat.archived;
  $('chat-dialog').close();
  if (active === selectedChat && selectedChat.archived) newChat();
  else { persist(); render(); }
};
$('chat-export').onclick = () => {
  if (!selectedChat) return;
  const body = '# ' + selectedChat.title + '\n\n' + selectedChat.messages.map(item =>
    '## ' + (item.role === 'user' ? 'You' : 'Oni') + '\n\n' + (item.display ?? item.content)).join('\n\n');
  const url = URL.createObjectURL(new Blob([body], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = selectedChat.title.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 60) + '.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};
let undoChat;
let undoTimer;
function dismissUndo() {
  clearTimeout(undoTimer);
  undoChat = undefined;
  $('chat-toast').hidden = true;
}
$('chat-delete').onclick = () => {
  const index = conversations.indexOf(selectedChat);
  if (index < 0) return;
  const chat = selectedChat;
  if (pending === chat) stopResponse();
  if (error?.chat === chat) error = null;
  conversations.splice(index, 1);
  chatDrafts.delete(chat.id);
  const wasActive = active === chat;
  selectedChat = undefined;
  $('chat-dialog').close();
  if (wasActive) newChat();
  else { persist(); render(); }

  dismissUndo();
  undoChat = { chat, index, wasActive };
  $('chat-toast-message').textContent = 'Chat deleted.';
  $('chat-toast').hidden = false;
  undoTimer = setTimeout(dismissUndo, 12000);
};
$('chat-undo').onclick = () => {
  if (!undoChat) return;
  const { chat, index, wasActive } = undoChat;
  if (!conversations.some(item => item.id === chat.id)) conversations.splice(index, 0, chat);
  if (wasActive && !active) active = chat;
  persist();
  render();
  dismissUndo();
  announce('Chat restored.');
};

function renderProfile() {
  const name = profile.name || 'You';
  $('profile-name').textContent = name;
  $('profile-workspace').textContent = profile.workspace || 'Personal workspace';
  $('profile-avatar').textContent = [...name][0].toUpperCase();
}
function openProfile() {
  if (voiceEnabled || recognition || speaking) stopVoice();
  $('profile-edit-name').value = profile.name || '';
  $('profile-edit-workspace').value = profile.workspace || '';
  $('privacy-history').checked = privacy.history;
  $('privacy-memory').checked = privacy.memory;
  $('privacy-docs').checked = window.zoroLibrary?.enabled() ?? true;
  $('profile-feedback').textContent = '';
  $('profile-dialog').showModal();
}
$('profile-open').onclick = openProfile;
$('settings-profile').onclick = () => { $('preferences').close(); openProfile(); };
$('profile-form').onsubmit = async event => {
  event.preventDefault();
  profile = { name: $('profile-edit-name').value.trim(), workspace: $('profile-edit-workspace').value.trim() };
  privacy = { history: $('privacy-history').checked, memory: $('privacy-memory').checked };
  localStorage.setItem('zoro.profile', JSON.stringify(profile));
  localStorage.setItem('zoro.privacy', JSON.stringify(privacy));
  window.zoroLibrary?.setEnabled($('privacy-docs').checked);
  renderProfile();
  $('profile-feedback').textContent = 'Saving…';
  try {
    await window.zoroSync?.save('settings');
    $('profile-feedback').textContent = 'Profile and privacy settings saved.';
  } catch (error) { $('profile-feedback').textContent = error.message; }
};
$('clear-history').onclick = async () => {
  if (!conversations.length) { $('profile-feedback').textContent = 'History is empty.'; return; }
  if (!window.confirm('Delete every conversation, including archived chats? This cannot be undone.')) return;
  if (pending) stopResponse();
  dismissUndo();
  conversations.length = 0;
  chatDrafts.clear();
  selectedChat = undefined;
  newChat();
  try {
    await window.zoroSync?.save('chats');
    $('profile-feedback').textContent = 'Conversation history cleared.';
  } catch (error) { $('profile-feedback').textContent = error.message; }
};
$('pref-notifications').onclick = () => {
  $('preferences').close();
  window.zoroWorkspace.openWorkspace('routines');
};
$('profile-export').onclick = async () => {
  let data = { profile, privacy: { ...privacy, documentRetrieval: window.zoroLibrary?.enabled() ?? true },
    chats: conversations.filter(chat => !chat.temporary) };
  if (server.account) {
    try {
      const response = await fetch('/api/owner/export');
      if (!response.ok) throw new Error('Could not export account data.');
      data = await response.json();
    } catch(error) { $('profile-feedback').textContent = error.message; return; }
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = server.account ? 'zoro-account-export.json' : 'zoro-profile-and-chats.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  $('profile-feedback').textContent = server.account ? 'Exported your account and workspace data.' : 'Exported your profile, privacy preferences, and saved chats.';
};
renderProfile();

function writableChat(chat) {
  if (privacy.history || chat.temporary) return chat;
  const temporary = { ...chat, id: crypto.randomUUID(), messages: chat.messages.map(message => ({ ...message })), temporary: true, pinned: false };
  conversations.unshift(temporary);
  if (active === chat) active = temporary;
  return temporary;
}
$('chat-search').oninput = () => render(false);

let editingTurn;
function openEdit(chat, message) {
  let text = message.text ?? message.display ?? message.content;
  let attachment = message.attachment;
  if (!attachment && message.text === undefined) {
    const marker = text.lastIndexOf('Attached · ');
    if (marker >= 0) {
      const name = text.slice(marker + 'Attached · '.length);
      const separator = '\n\nReference file ' + name + ':\n';
      const start = message.content.indexOf(separator);
      if (start >= 0) {
        attachment = { name, content: message.content.slice(start + separator.length) };
        text = text.slice(0, marker).trimEnd();
      }
    }
  }
  editingTurn = { chat, message, attachment };
  $('edit-message').value = text;
  $('edit-dialog').showModal();
}
$('edit-cancel').onclick = () => $('edit-dialog').close();
$('edit-form').onsubmit = event => {
  event.preventDefault();
  if (!editingTurn || pending) return;
  const { chat: originalChat, message, attachment } = editingTurn;
  if (!conversations.includes(originalChat)) return;
  const value = $('edit-message').value.trim();
  if (!value) return;
  const index = originalChat.messages.indexOf(message);
  if (index < 0) return;
  const mode = message.mode || $('mode').value;
  const chat = writableChat(originalChat);
  chat.messages.splice(index, chat.messages.length - index, buildMessage(value, attachment, mode));
  $('edit-dialog').close();
  persist();
  requestReply(chat, mode);
};
function retryLast(chat) {
  if (pending) return;
  const user = chat.messages.findLast(item => item.role === 'user');
  if (!user) return;
  chat = writableChat(chat);
  if (chat.messages.at(-1)?.role === 'assistant') chat.messages.pop();
  persist();
  requestReply(chat, user.mode || $('mode').value);
}

function addMessage(role, value, source, message) {
  const article = document.createElement('article');
  article.className = role;
  if (role === 'assistant') {
    const title = document.createElement('strong');
    title.className = 'reply-heading';
    title.textContent = 'ONI';
    if (source) {
      const model = document.createElement('small');
      model.textContent = source;
      title.append(model);
    }
    article.append(title);
  }
  if (role === 'assistant' && window.zoroMarkdown) window.zoroMarkdown.render(article, value, control, copyText);
  else {
    const span = document.createElement('span');
    span.textContent = value;
    article.append(span);
  }
  if (message) {
    const chat = active;
    if (message.interrupted) {
      const status = document.createElement('small');
      status.className = 'context-note';
      status.textContent = 'Partial reply · ' + message.interrupted;
      article.append(status);
    }
    if (message.contextReduced) {
      const context = document.createElement('small');
      context.className = 'context-note';
      context.textContent = 'Some chat history or attachment text was omitted to fit this model.';
      article.append(context);
    }
    if (message.sources?.length) window.zoroLibrary?.renderSources(article, message.sources);
    const actions = document.createElement('div');
    actions.className = 'message-actions';
    actions.append(control(role === 'assistant' ? 'Copy reply' : 'Copy message', event => copyText(value, event.currentTarget)));
    if (navigator.share) actions.append(control('Share', async () => {
      try { await navigator.share({ text: value }); }
      catch (error) { if (error.name !== 'AbortError') announce('Sharing is unavailable. Use Copy instead.'); }
    }));
    else actions.append(control('Copy to share', event => copyText(value, event.currentTarget)));
    if (role === 'assistant') {
      for (const label of ['Like', 'Dislike']) {
        const button = control(label, () => {
          message.rating = message.rating === label ? undefined : label;
          for (const option of actions.querySelectorAll('[data-rating]')) {
            option.setAttribute('aria-pressed', String(option.dataset.rating === message.rating));
          }
          persist();
        });
        button.dataset.rating = label;
        button.setAttribute('aria-pressed', String(message.rating === label));
        actions.append(button);
      }
      if (server.speech?.synthesize || window.speechSynthesis) actions.append(control('Read aloud', () => {
        if (voiceEnabled || recognition) return announce('End voice input before reading this reply aloud.');
        speak(value);
      }));
      if (window.zoroWorkspace) actions.append(control('Save note', async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await window.zoroWorkspace.saveReply(value, 'Reply · ' + chat.title);
          button.textContent = 'Saved';
        } catch (error) {
          announce(error.message);
          button.disabled = false;
        }
      }));
      if (!pending && message === chat.messages.at(-1)) actions.append(control('Retry reply', () => retryLast(chat)));
    } else if (!pending) {
      actions.append(control('Edit message', () => openEdit(chat, message)));
    }
    if (actions.children.length > 3) {
      const more = document.createElement('details');
      more.className = 'message-more';
      const summary = document.createElement('summary');
      summary.textContent = 'More actions';
      more.append(summary);
      for (const button of [...actions.children]) {
        if (['Read aloud', 'Save note', 'Share', 'Copy to share'].includes(button.textContent)) more.append(button);
      }
      if (more.children.length > 1) actions.append(more);
    }
    if (actions.children.length) article.append(actions);
  }

  thread.append(article);
}
function render(scroll = true) {
  $('welcome').hidden = Boolean(active);
  $('quick-actions').hidden = Boolean(active);
  thread.hidden = !active;
  $('thread-bar').hidden = !active;
  $('thread-title').textContent = active ? active.title + (active.temporary ? ' · Temporary' : '') : '';
  $('recent').replaceChildren();
  const term = $('chat-search').value.trim().toLowerCase();
  const visible = conversations.filter(chat => Boolean(chat.archived) === archiveView).filter(chat => !term || chat.title.toLowerCase().includes(term) ||
    chat.messages.some(message => (message.display ?? message.content).toLowerCase().includes(term)))
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!visible.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = term ? 'No matching conversations' : archiveView ? 'No archived conversations' : 'No conversations yet';
    $('recent').append(empty);
  }
  let previousGroup;
  const today = new Date().setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  for (const chat of visible) {
    const group = chat.pinned ? 'Pinned' : chat.updatedAt >= today ? 'Today' : chat.updatedAt >= yesterday ? 'Yesterday' : 'Earlier';
    if (group !== previousGroup) {
      const heading = document.createElement('div');
      heading.className = 'section-label';
      heading.textContent = group;
      $('recent').append(heading);
      previousGroup = group;
    }
    const row = document.createElement('div');
    row.className = 'chat-row' + (chat === active ? ' active' : '');
    const button = document.createElement('button');
    button.className = 'history';
    const title = document.createElement('span');
    title.textContent = chat.title;
    button.append(svg('chat'), title);
    button.onclick = () => {
      if (chat !== active) {
        if (active) chatDrafts.set(active.id, prompt.value);
        leaveChat();
        active = chat;
        prompt.value = chatDrafts.get(chat.id) || '';
        resize();
      }
      if (sidebarCompact.matches) showSidebar(false);
      persist();
      render();
    };
    const options = control(chat.pinned ? '◆' : '•••', () => openChatOptions(chat), 'chat-options');
    options.setAttribute('aria-label', 'Options for ' + chat.title);
    row.append(button, options);
    $('recent').append(row);
  }
  if (!scroll) return;
  thread.replaceChildren();
  if (active) {
    for (const message of active.messages) addMessage(message.role, message.display ?? message.content, message.source, message);
    if (pending === active) {
      const progress = document.createElement('article');
      progress.className = 'assistant';
      progress.id = 'stream-progress';
      progress.textContent = streamedText || 'Working on it…';
      thread.append(progress);
    }
    if (!pending && active.messages.at(-1)?.role === 'user') {
      if (error?.chat === active) addMessage('error', error.message);
      const retry = document.createElement('button');
      retry.className = 'copy';
      retry.textContent = 'Retry';
      const chat = active;
      const message = chat.messages.at(-1);
      retry.onclick = () => requestReply(writableChat(chat), error?.chat === chat ? error.mode : message.mode || $('mode').value);
      thread.append(retry);
    }
    thread.scrollTop = thread.scrollHeight;
  }
  updateSendState();
  $('stop-response').hidden = !pending || workingOnTask;
  updateActivityStatus();
}

function activeProvider() {
  return prefs.provider || server.defaultProvider || 'openai';
}
function providerRequest() {
  const provider = activeProvider();
  return { ...prefs.profiles[provider], provider, model: prefs.profiles[provider]?.model || server.providers?.[provider]?.model || '' };
}
function canChat() {
  const { provider, model } = providerRequest();
  return provider === 'openai' ? Boolean(server.configured) : Boolean(model);
}
function updateStatus() {
  const { provider, model } = providerRequest();
  const ready = canChat();
  $('status').classList.toggle('live', ready);
  $('status').querySelector('span').textContent = ready ? providerNames[provider] : 'Connect AI';
  $('status').title = ready ? (model || providerNames[provider]) : 'Configure a model';
  $('capability-search').textContent = server.integrations?.search ? 'Available when enabled in chat' : 'Not configured';
  $('capability-calendar').textContent = server.integrations?.calendar ? 'Configured · read-only' : 'Not configured';
  const inputEngine = server.speech?.transcribe ? 'English transcription runs on the Oni server.' : 'Transcription uses your browser.';
  const outputEngine = server.speech?.voice ? ' Playback voice: ' + server.speech.voice + '.' : ' Playback uses your browser voice.';
  $('voice-engine').textContent = inputEngine + outputEngine;
  $('voice-file').disabled = !server.speech?.transcribe;
  $('web-search').hidden = !server.integrations?.search;
  $('sign-out').hidden = !server.account;
  $('profile-export').textContent = server.account ? 'Export account and workspace' : 'Export profile and chats';
  for (const option of $('voice-choice').options) {
    option.disabled = option.value === 'piper' ? Boolean(server.speech?.kokoro && !server.speech?.piper) : !server.speech?.kokoro;
  }
  if (server.speech?.kokoro && !server.speech?.piper && voiceOptions.voice === 'piper') voiceOptions.voice = 'af_heart';
  $('voice-choice').value = server.speech?.kokoro ? voiceOptions.voice : 'piper';
  $('voice-speed').value = voiceOptions.speed ?? 1;
  $('voice-style').value = voiceOptions.style ?? (Number(voiceOptions.speed) === 1 ? 'natural' : 'custom');
  $('voice-sample').disabled = !server.speech?.synthesize;
}
const statusReady = fetch('/api/status', { signal: AbortSignal.timeout(7000) }).then(response => {
  if (!response.ok) throw new Error('Could not load app settings.');
  return response.json();
}).then(data => {
  server = data;
  updateStatus();
}).catch(updateStatus);
updateStatus();

let drafts;
let editingProvider;
function formProfile() {
  return { model: $('model').value.trim(), tools: $('tools').checked };
}
function showProvider(provider) {
  editingProvider = provider;
  const profile = drafts[provider] || {};
  $('provider-hint').textContent = providerHints[provider];
  $('model').value = profile.model || server.providers?.[provider]?.model || '';
  $('model').placeholder = provider === 'ollama' ? 'Find an installed model' : 'Enter the model ID';
  $('tools-label').hidden = provider === 'openai';
  $('tools').checked = Boolean(profile.tools);
  $('model-options').replaceChildren();
  $('connection-result').textContent = '';
}
const settingsPanels = [...document.querySelectorAll('[data-settings-panel]')];
function showSettingsPanel(id) {
  for (const button of settingsPanels) {
    const selected = button.dataset.settingsPanel === id;
    button.setAttribute('aria-pressed', String(selected));
    $(button.dataset.settingsPanel).hidden = !selected;
  }
  $('preferences').querySelector('.settings-content').scrollTop = 0;
}
for (const button of settingsPanels) {
  button.onclick = () => showSettingsPanel(button.dataset.settingsPanel);
}
$('model').addEventListener('invalid', () => showSettingsPanel('settings-model'));

function settings() {
  if (voiceEnabled || recognition || speaking) stopVoice();
  fillInterface(interfacePrefs);
  updateStatus();
  drafts = { ...prefs.profiles };
  const provider = activeProvider();
  $('config').elements.provider.value = provider;
  showProvider(provider);
  $('notes').replaceChildren();
  if (!notes.length) $('notes').textContent = 'Saved notes will appear here.';
  for (const note of notes) {
    const item = document.createElement('details');
    const title = document.createElement('summary');
    title.textContent = note.title;
    const body = document.createElement('pre');
    body.textContent = note.body;
    item.append(title, body);
    $('notes').append(item);
  }
  showSettingsPanel('settings-model');
  $('preferences').showModal();
}
$('settings').onclick = $('status').onclick = settings;
$('close').onclick = () => $('preferences').close();
$('preferences').addEventListener('close', () => window.zoroVoice.stopPlayback());
$('config').onchange = event => {
  if (event.target.name !== 'provider') return;
  drafts[editingProvider] = formProfile();
  showProvider(event.target.value);
};
$('discover').onclick = async () => {
  const provider = editingProvider;
  const currentDrafts = drafts;
  $('discover').disabled = true;
  $('connection-result').textContent = 'Checking the model server…';
  try {
    const response = await fetch('/api/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider }),
    });
    const result = await response.json();
    if (provider !== editingProvider || currentDrafts !== drafts || !$('preferences').open) return;
    if (!response.ok) throw new Error(result.error);
    $('model-options').replaceChildren(...result.models.map(model => {
      const option = document.createElement('option');
      option.value = model;
      return option;
    }));
    if (!$('model').value && result.models.length) $('model').value = result.models[0];
    $('connection-result').textContent = result.models.length
      ? 'Model server connected. Type in the model field to see available IDs.'
      : 'Model server connected. No installed models were returned.';
  } catch (error) {
    if (provider === editingProvider && currentDrafts === drafts) $('connection-result').textContent = error.message;
  } finally {
    $('discover').disabled = false;
  }
};
const voiceStyles = { natural:1, calm:.85, brisk:1.15 };
$('voice-style').onchange = () => {
  const speed = voiceStyles[$('voice-style').value];
  if (speed !== undefined) $('voice-speed').value = speed;
};
$('voice-speed').oninput = () => { $('voice-style').value = 'custom'; };

$('config').onsubmit = async event => {
  event.preventDefault();
  drafts[editingProvider] = formProfile();
  interfacePrefs = Object.fromEntries(Object.keys(interfaceDefaults).map(key => [key, $('pref-' + key).value]));
  localStorage.setItem('oni.interface', JSON.stringify(interfacePrefs));
  applyInterface();
  prefs.provider = editingProvider;
  prefs.profiles = drafts;
  sessionStorage.setItem('zoro.prefs', JSON.stringify(prefs));
  voiceOptions = { voice:$('voice-choice').value, speed:Number($('voice-speed').value), style:$('voice-style').value };
  localStorage.setItem('zoro.voice', JSON.stringify(voiceOptions));
  if (!server.account) localStorage.setItem('oni.providers', JSON.stringify(prefs));
  updateStatus();
  $('connection-result').textContent = 'Saving…';
  try {
    await window.zoroSync?.save('settings');
    $('preferences').close();
  } catch (error) { $('connection-result').textContent = error.message; }
};
$('voice-sample').onclick = () => {
  const output = $('settings-voice-output');
  window.zoroVoice.play('I’m Oni. Let’s tackle something impossible.', output,
    () => { $('connection-result').textContent = 'Press Play to hear the sample.'; },
    {voice:$('voice-choice').value,speed:Number($('voice-speed').value)})
    .catch(error => { $('connection-result').textContent = error.message; });
};
$('sign-out').onclick = async () => {
  const response = await fetch('/api/logout', {method:'POST'});
  if (response.ok) { sessionStorage.removeItem('zoro.prefs'); location.reload(); }
};
$('web-search').onclick = event => {
  const button = event.currentTarget;
  button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
};
function setAttachment(value) {
  attached = value;
  const area = $('attachment');
  area.hidden = !value;
  area.replaceChildren();
  if (!value) return;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'icon';
  remove.textContent = '×';
  remove.setAttribute('aria-label', 'Remove attachment');
  remove.onclick = () => setAttachment(null);
  const preview = document.createElement('details');
  const name = document.createElement('summary');
  name.textContent = value.name;
  const excerpt = document.createElement('pre');
  excerpt.textContent = value.content.slice(0, 2000);
  preview.append(name, excerpt);
  area.append(preview, remove);
}
$('attach').onclick = () => $('file').click();
$('file').onchange = async () => {
  const [file] = $('file').files;
  $('file').value = '';
  await attachFile(file);
};
$('compose').addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
$('compose').addEventListener('drop', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  if (event.dataTransfer.files.length !== 1) return announce('Attach one file at a time.');
  attachFile(event.dataTransfer.files[0]);
});
function extractAttachment(file, signal) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    request.open('POST', '/api/pdf');
    request.responseType = 'json';
    request.setRequestHeader('Content-Type', 'application/pdf');
    request.upload.onprogress = event => {
      if (event.lengthComputable) announce('Uploading PDF · ' + Math.round(event.loaded * 100 / event.total) + '%');
    };
    request.upload.onload = () => announce('Extracting PDF text…');
    request.onload = () => {
      if (request.status === 200 && typeof request.response?.text === 'string') resolve(request.response);
      else reject(new Error(request.response?.error || 'Could not extract PDF text.'));
    };
    request.onerror = () => reject(new Error('PDF upload failed. Check the connection and retry.'));
    request.onabort = () => reject(new DOMException('Upload canceled.', 'AbortError'));
    request.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, {once:true});
    request.send(file);
  });
}
async function attachFile(file) {
  if (!file) return;
  if (file.type.startsWith('image/')) return announce('This chat accepts text and searchable PDFs. Image input is unavailable.');
  clearAttachment();
  const controller = new AbortController();
  attachmentRequest = controller;
  updateSendState();
  try {
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      if (file.size > 8_000_000) return announce('Choose a PDF under 8 MB.');
      announce('Extracting PDF text…');
      const result = await extractAttachment(file, controller.signal);
      if (controller.signal.aborted) return;
      setAttachment({ name: file.name, content: result.text });
      announce(result.truncated ? 'PDF attached. Text limited to 48,000 characters.' : 'PDF attached. Text extracted from up to 20 pages.');
      return;
    }
    if (file.size > 64_000) return announce('Choose a text file under 64 KB.');
    const content = await file.text();
    if (controller.signal.aborted) return;
    if (content.includes('\0') || content.includes('\uFFFD')) return announce('Choose a UTF-8 text file or a searchable PDF.');
    setAttachment({ name: file.name, content });
    announce();
  } catch (error) {
    if (!controller.signal.aborted) announce(error.message || 'Could not read that file.');
  } finally {
    if (attachmentRequest === controller) {
      attachmentRequest = undefined;
      updateSendState();
    }
  }
}

function stopResponse() {
  replyController?.abort();
  announce('Response stopped.');
}
$('stop-response').onclick = stopResponse;

async function readReplyStream(response, signal) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const chunks = [];
  let wake;
  let ended = false;
  let piece = '';
  let result;
  let spoken = 0;
  let streamingSpeech;
  const segments = async function* () {
    while (chunks.length || !ended) {
      if (chunks.length) yield chunks.shift();
      else await new Promise(resolve=>{ wake=resolve; });
    }
  };
  const clean = text => text.replace(/```[\s\S]*?```/g,'Code is in the chat.').replace(/[*#_`]/g,'').trim();
  function queue(text) {
    const content = clean(text).slice(0, Math.max(0,4500-spoken));
    if (!content || !voiceEnabled || !server.speech?.synthesize) return;
    spoken += content.length;
    chunks.push(content);
    wake?.();
    if (!streamingSpeech) {
      speaking = true;
      updateActivityStatus();
      streamingSpeech = window.zoroVoice.play(segments(),$('voice-output'),
        ()=>announce('Press Play to hear Oni’s reply.'),voiceOptions).catch(()=>{
        announce('Spoken playback is unavailable. You can read the reply in chat.');
      }).finally(()=>{
        speaking = false;
        updateActivityStatus();
        if (voiceEnabled && !pending && !recognition) listen(true);
      });
    }
  }
  try {
    let buffered = '';
    for (;;) {
      signal.throwIfAborted();
      const {value,done} = await reader.read();
      if (done) break;
      buffered += value;
      let end;
      while ((end=buffered.indexOf('\n'))>=0) {
        const line = buffered.slice(0,end).trimEnd();
        buffered = buffered.slice(end+1);
        if (!line.startsWith('data:')) continue;
        const event = JSON.parse(line.slice(5));
        if (event.error) throw new Error(event.error);
        if (event.result) result=event.result;
        if (event.delta) {
          streamedText += event.delta;
          const progress = $('stream-progress');
          if (pending === active && progress) {
            const follow = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
            progress.textContent = streamedText;
            if (follow) thread.scrollTop = thread.scrollHeight;
          }
          piece += event.delta;
          const boundary = piece.search(/[.!?](?:\s|$)/);
          // Avoid reading an unfinished fenced code block as spoken text.
          if (boundary >= 0 && (piece.match(/```/g)?.length || 0) % 2 === 0) {
            queue(piece.slice(0,boundary+1));
            piece = piece.slice(boundary+1);
          }
        }
      }
    }
    if (!result) throw new Error('The model stream ended early.');
    queue(piece);
    return {result, spoken:Boolean(streamingSpeech)};
  } finally {
    ended=true;
    wake?.();
    await reader.cancel().catch(()=>{});
  }
}

async function requestReply(chat, mode) {
  if (pending) return;
  const latest = chat.messages.at(-1);
  const workflow = window.zoroWorkspace?.workflow(latest?.display ?? latest?.content ?? '', mode);
  streamedText = '';
  pending = chat;
  const controller = new AbortController();
  replyController = controller;
  workingOnTask = Boolean(workflow);
  if (recording || transcribing) { recognition?.abort(); clearRecording(); }
  if (voiceEnabled) {
    recognition?.abort();
    announce('Oni is thinking…');
  }
  error = null;
  render();
  try {
    const messages = [];
    let remaining = 130_000;
    for (const item of chat.messages.slice(-24).reverse()) {
      if (item.content.length > remaining) break;
      messages.unshift({ role: item.role, content: item.content });
      remaining -= item.content.length;
    }
    await statusReady;
    controller.signal.throwIfAborted();
    const modelConfig = providerRequest();
    let result;
    let streamedSpeech = false;
    if (workflow) {
      latest.taskId ||= crypto.randomUUID();
      persist();
      result = { reply: await window.zoroWorkspace.run(workflow, latest.taskId, controller.signal), notes: [] };
    } else {
      const response = await fetch('/api/chat', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages, mode, preferences: { style:interfacePrefs.style, language:interfacePrefs.language, instructions:interfacePrefs.instructions }, ...modelConfig, library: window.zoroLibrary?.enabled() === true, memory: privacy.memory, stream:true, web:$('web-search').getAttribute('aria-pressed') === 'true' }),
      });
      if (response.headers.get('content-type')?.includes('text/event-stream')) {
        const streamed = await readReplyStream(response,controller.signal);
        result = streamed.result;
        streamedSpeech = streamed.spoken;
      } else {
        result = await response.json();
        if (!response.ok) throw new Error(result.error);
      }
    }
    if (controller.signal.aborted || !conversations.includes(chat)) return;
    chat.messages.push({
      role: 'assistant', content: result.reply,
      ...(result.sources?.length ? { sources: result.sources } : {}),
      ...(result.contextReduced ? { contextReduced: true } : {}),
      source: workflow ? 'Workspace' : modelConfig.model || providerNames[modelConfig.provider],
    });
    if (result.notes.length) {
      notes.unshift(...result.notes);
      if (!server.account) localStorage.setItem('zoro.notes', JSON.stringify(notes));
      window.zoroWorkspace?.importNotes().catch(() => {});
      announce(result.notes.length === 1 ? 'Note saved in Settings.' : 'Notes saved in Settings.');
    }
    persist();
    if (voiceEnabled && active === chat && !streamedSpeech) speak(result.reply);
  } catch (failure) {
    if (voiceEnabled) stopVoice();
    if (streamedText && conversations.includes(chat)) {
      chat.messages.push({role:'assistant', content:streamedText, interrupted:controller.signal.aborted ? 'Stopped' : 'Connection interrupted'});
      persist();
    }
    if (controller.signal.aborted && conversations.includes(chat)) error = { chat, mode, message: 'Response stopped.' };
    else if (conversations.includes(chat)) error = { chat, mode, message: failure.message };
  } finally {
    pending = null;
    replyController = undefined;
    workingOnTask = false;
    render();
    if (voiceEnabled && !speaking && !recognition) listen(true);
    else scheduleWake();
  }
}

function buildMessage(text, attachment, mode) {
  const display = attachment ? [text, 'Attached · ' + attachment.name].filter(Boolean).join('\n') : text;
  const content = attachment ? text + '\n\nReference file ' + attachment.name + ':\n' + attachment.content : text;
  return { role: 'user', content, display, text, attachment, mode };
}

$('compose').onsubmit = async event => {
  event.preventDefault();
  await statusReady;
  const value = prompt.value.trim();
  if ((!value && !attached) || pending || attachmentRequest) return;
  if (window.zoroSync?.ready() === false) return announce('Wait for account sync before sending.');
  if (value.length > 30_000) return announce('Keep your message under 30,000 characters.');
  if (!active) {
    active = { id: crypto.randomUUID(), title: (value || attached.name).slice(0, 55), messages: [], temporary: !privacy.history };
    conversations.unshift(active);
  } else active = writableChat(active);
  const mode = $('mode').value;
  active.updatedAt = Date.now();
  active.messages.push(buildMessage(value, attached, mode));
  persist();
  prompt.value = '';
  setAttachment(null);
  resize();
  announce();
  requestReply(active, mode);
};
prompt.oninput = resize;
prompt.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('compose').requestSubmit();
  }
};
for (const card of document.querySelectorAll('.cards button')) {
  if (!card.dataset.mode) continue;
  card.onclick = () => {
    $('mode').value = card.dataset.mode;
    prompt.value = card.dataset.prompt;
    resize();
    prompt.focus();
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
  };
}
function newChat() {
  if (active && conversations.includes(active)) chatDrafts.set(active.id, prompt.value);
  leaveChat();
  active = null;
  prompt.value = '';
  $('mode').value = 'Auto';
  announce();
  resize();
  persist();
  render();
  if (sidebarCompact.matches) showSidebar(false);
  prompt.focus();
}
$('new').onclick = newChat;
document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    newChat();
  }
});
const sidebarCompact = matchMedia('(max-width: 770px)');
const activityCompact = matchMedia('(max-width: 1060px)');
const panelBackdrop = $('drawer-backdrop');

function syncDrawers() {
  const sidebarOverlay = sidebarCompact.matches && !document.body.classList.contains('collapsed');
  const activityOverlay = activityCompact.matches && !$('activity').hidden;
  panelBackdrop.hidden = !sidebarOverlay && !activityOverlay;
}
function showSidebar(open, returnFocus = false) {
  if (open && activityCompact.matches) window.zoroWorkspace?.closeActivity();
  document.body.classList.toggle('collapsed', !open);
  $('sidebar').inert = !open;
  $('reopen').inert = open;
  $('reopen').setAttribute('aria-expanded', String(open));
  syncDrawers();
  if (returnFocus && !open) $('reopen').focus();
}
function dismissDrawer() {
  if (activityCompact.matches && !$('activity').hidden) {
    window.zoroWorkspace?.closeActivity(true);
  } else if (sidebarCompact.matches && !document.body.classList.contains('collapsed')) {
    showSidebar(false, true);
  }
}
$('collapse').onclick = () => showSidebar(false, true);
$('reopen').onclick = () => {
  showSidebar(true);
  $('collapse').focus();
};
panelBackdrop.onclick = dismissDrawer;
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !panelBackdrop.hidden && !document.querySelector('dialog[open]')) dismissDrawer();
});
$('sidebar').addEventListener('click', event => {
  if (sidebarCompact.matches && event.target.closest('#library-open,#workspace-open,#studio-open,#settings,#profile-open')) {
    showSidebar(false);
  }
});
sidebarCompact.addEventListener('change', syncDrawers);
activityCompact.addEventListener('change', syncDrawers);
showSidebar(interfacePrefs.sidebar === 'open' && !sidebarCompact.matches);

const visualViewport = window.visualViewport;
if (visualViewport) {
  function fitKeyboardViewport() {
    const input = document.activeElement;
    const editing = input?.matches('textarea, input:not([type=checkbox]):not([type=radio]):not([type=file])');
    const keyboardOpen = (sidebarCompact.matches || matchMedia('(pointer: coarse)').matches) &&
      editing && visualViewport.scale === 1 && innerHeight - visualViewport.height > 100;
    if (keyboardOpen) document.documentElement.style.setProperty('--keyboard-height', visualViewport.height + 'px');
    else document.documentElement.style.removeProperty('--keyboard-height');
  }
  visualViewport.addEventListener('resize', fitKeyboardViewport, { passive: true });
  document.addEventListener('focusin', fitKeyboardViewport);
  document.addEventListener('focusout', () => requestAnimationFrame(fitKeyboardViewport));
}

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

function showVoiceState() {
  $('voice').setAttribute('aria-pressed', String(voiceEnabled));
  $('voice').querySelector('span').textContent = voiceEnabled ? 'End voice' : 'Voice';
  $('voice').setAttribute('aria-label', voiceEnabled ? 'End voice conversation' : 'Start voice conversation');
}
function stopVoice(message) {
  voiceEnabled = false;
  speaking = false;
  recognition?.abort();
  if (recording || transcribing) clearRecording();
  speechTurn++;
  window.zoroVoice.stopPlayback();
  window.speechSynthesis?.cancel();
  showVoiceState();
  updateActivityStatus();
  scheduleWake();
  announce(message);
}
function speak(reply) {
  const text = reply.replace(/```[\s\S]*?```/g, 'I’ve included a code block in the chat.').replace(/[*#_`]/g, '');
  const turn = ++speechTurn;
  speaking = true;
  announce('Oni is speaking…');
  updateActivityStatus();
  function stopSpeaking() {
    if (turn !== speechTurn) return;
    speaking = false;
    updateActivityStatus();
    if (voiceEnabled && !pending && !recognition) listen(true);
    else {
      announce();
      scheduleWake();
    }
  }
  function browserSpeech() {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      stopSpeaking();
      announce('Spoken playback is unavailable. You can read the reply in chat.');
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text.slice(0, 4500));
    utterance.lang = navigator.language;
    utterance.rate = voiceOptions.speed;
    utterance.onend = stopSpeaking;
    utterance.onerror = () => {
      if (turn !== speechTurn) return;
      if (voiceEnabled) stopVoice('Could not play the reply. You can read it in chat.');
      else stopSpeaking();
    };
    window.speechSynthesis.speak(utterance);
  }
  if (!server.speech?.synthesize) return browserSpeech();
  window.zoroVoice.play(text, $('voice-output'), () => announce('Press Play to hear Oni’s reply.'), voiceOptions)
    .then(stopSpeaking).catch(() => { if (turn === speechTurn) browserSpeech(); });
}

function clearRecording() {
  recording = false;
  transcribing = false;
  recognition = undefined;
  $('voice-send').hidden = true;
  updateActivityStatus();
}
function listenOnServer(conversation) {
  recording = true;
  recognition = window.zoroVoice.record({
    started() {
      $('voice-send').hidden = false;
      announce('Speak now. Pause to send, or select Send audio.');
      updateActivityStatus();
    },
    converting() {
      recording = false;
      transcribing = true;
      $('voice-send').hidden = true;
      announce('Transcribing your audio…');
      updateActivityStatus();
    },
    complete(text) {
      clearRecording();
      prompt.value = [prompt.value.trim(), text].filter(Boolean).join(' ');
      resize();
      if (conversation && voiceEnabled) $('compose').requestSubmit();
      else {
        announce();
        prompt.focus();
      }
    },
    fail(message) {
      clearRecording();
      if (conversation && voiceEnabled) stopVoice(message);
      else announce(message);
    },
  });
  announce('Requesting microphone access…');
  updateActivityStatus();
}
$('voice-send').onclick = () => recognition?.stop();
$('preferences').addEventListener('close', () => {
  transcriptRequest?.abort();
  transcriptRequest = undefined;
  updateStatus();
});
$('voice-file').onchange = async event => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  transcriptRequest?.abort();
  const controller = new AbortController();
  transcriptRequest = controller;
  $('voice-engine').textContent = 'Transcribing audio…';
  try {
    if (file.size > 3_000_000) throw new Error('Choose audio under 3 MB.');
    const types = { wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'audio/mp4', webm: 'audio/webm', ogg: 'audio/ogg' };
    const type = types[file.name.split('.').at(-1).toLowerCase()] || file.type;
    const text = await window.zoroVoice.transcribe(file.slice(0, file.size, type), controller.signal);
    if (controller.signal.aborted) return;
    prompt.value = [prompt.value.trim(), text].filter(Boolean).join(' ');
    resize();
    $('preferences').close();
    prompt.focus();
    announce('Audio transcribed. Review your message before sending.');
  } catch (error) {
    if (!controller.signal.aborted) $('voice-engine').textContent = error.message;
  } finally {
    if (transcriptRequest === controller) transcriptRequest = undefined;
  }
};

function listen(conversation) {
  if (recognition) return;
  if (server.speech?.transcribe && !wakeArmed && window.zoroVoice.canRecord()) return listenOnServer(conversation);
  if (!SpeechRecognition) return announce('Voice input is unavailable in this browser.');
  const session = new SpeechRecognition();
  recognition = session;
  session.lang = navigator.language;
  if (wakeArmed) session.processLocally = true;
  session.onresult = event => {
    if (conversation && !voiceEnabled) return;
    prompt.value = [prompt.value.trim(), event.results[0][0].transcript].filter(Boolean).join(' ');
    resize();
    if (conversation) $('compose').requestSubmit();
    else {
      prompt.focus();
      announce();
    }
  };
  session.onerror = event => {
    if (event.error === 'aborted') return;
    const message = event.error === 'no-speech'
      ? 'No speech detected. Select Voice to try again.'
      : 'Voice input could not start. Check microphone access and browser support.';
    if (conversation) stopVoice(message);
    else announce(message);
  };
  session.onend = () => {
    recognition = undefined;
    updateActivityStatus();
    if (voiceEnabled && !pending && !speaking) listen(true);
    else {
      if (feedback.textContent === 'Listening…') announce();
      scheduleWake();
    }
  };
  try {
    session.start();
    announce('Listening…');
    updateActivityStatus();
  } catch {
    recognition = undefined;
    if (conversation) stopVoice('Voice input is unavailable.');
    else announce('Voice input is unavailable.');
  }
}
async function toggleVoice() {
  if (voiceEnabled) return stopVoice();
  await statusReady;
  const canListen = (server.speech?.transcribe && window.zoroVoice.canRecord()) || SpeechRecognition;
  if (!canListen) return announce('Live voice is unavailable in this browser. Open Settings to upload a recording.');
  if (!server.speech?.synthesize && !window.speechSynthesis) return announce('Spoken playback is unavailable. Use the microphone to dictate.');
  if (wakeSession) {
    voiceEnabled = true;
    showVoiceState();
    recognition.abort();
    return;
  }
  if (pending || recognition) return announce('Wait for the current turn or dictation to finish.');
  voiceEnabled = true;
  showVoiceState();
  listen(true);
}
function scheduleWake() {
  clearTimeout(wakeTimer);
  if (!wakeArmed || voiceEnabled || pending || recognition || speaking) return;
  wakeTimer = setTimeout(() => {
    if (!wakeArmed || voiceEnabled || pending || recognition || speaking) return;
    const session = new SpeechRecognition();
    wakeSession = true;
    recognition = session;
    session.lang = navigator.language;
    session.processLocally = true;
    session.onresult = event => {
      const words = event.results[0][0].transcript.trim();
      const match = words.match(/^hey[, ]+(?:oni|zoro)\b[,.! ]*(.*)$/i);
      if (!match || !wakeArmed) return;
      if ($('preferences').open) $('preferences').close();
      voiceEnabled = true;
      showVoiceState();
      if (match[1]) {
        prompt.value = match[1];
        $('compose').requestSubmit();
      }
    };
    session.onerror = event => {
      if (!['aborted', 'no-speech'].includes(event.error)) disableWake('On-device listening stopped. Check microphone access.');
    };
    session.onend = () => {
      recognition = undefined;
      wakeSession = false;
      if (voiceEnabled && !pending && !speaking) listen(true);
      else scheduleWake();
      updateActivityStatus();
    };
    try { session.start(); }
    catch { recognition = undefined; wakeSession = false; disableWake('On-device listening could not start.'); }
    updateActivityStatus();
  }, 350);
}
function disableWake(message) {
  wakeArmed = false;
  clearTimeout(wakeTimer);
  if (wakeSession) recognition?.abort();
  $('wake').setAttribute('aria-pressed', 'false');
  $('wake').textContent = 'Enable “Hey Oni”';
  $('wake-feedback').textContent = message || 'On-device wake word in supported browsers while this tab is open.';
  updateActivityStatus();
}
$('wake').onclick = async () => {
  if (wakeArmed) return disableWake();
  if (!SpeechRecognition?.available || !window.speechSynthesis || !('processLocally' in SpeechRecognition.prototype)) {
    $('wake-feedback').textContent = 'This browser does not expose on-device speech recognition.';
    return;
  }
  const options = { langs: [navigator.language], processLocally: true };
  $('wake').disabled = true;
  try {
    const availability = await SpeechRecognition.available(options);
    if (availability !== 'available') {
      if (!['downloadable', 'downloading'].includes(availability) || !await SpeechRecognition.install(options)) {
        $('wake-feedback').textContent = 'An on-device speech pack is unavailable for this language.';
        return;
      }
    }
    wakeArmed = true;
    $('wake').setAttribute('aria-pressed', 'true');
    $('wake').textContent = 'Disable “Hey Oni”';
    $('wake-feedback').textContent = 'Wake word enabled for this tab.';
    scheduleWake();
    updateActivityStatus();
  } catch {
    $('wake-feedback').textContent = 'Could not enable on-device speech recognition.';
  } finally {
    $('wake').disabled = false;
  }
};
$('voice').onclick = toggleVoice;
$('mic-button').onclick = async () => {
  if (voiceEnabled) return stopVoice();
  if (recognition) return recognition.stop();
  await statusReady;
  if (!pending && !recognition && !voiceEnabled) listen(false);
};
const pointerSheen = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
document.addEventListener('pointermove', event => {
  if (!pointerSheen.matches || event.pointerType !== 'mouse') return;
  const target = event.target.closest('.oni-toggle, .launcher-card, .header-actions button, #compose button, .sidebar-tools button, .settings-nav button');
  if (!target || target.disabled) return;
  const bounds = target.getBoundingClientRect();
  target.style.setProperty('--sheen-x', (event.clientX - bounds.left) + 'px');
  target.style.setProperty('--sheen-y', (event.clientY - bounds.top) + 'px');
}, { passive:true });

render();
