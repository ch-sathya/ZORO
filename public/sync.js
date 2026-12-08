'use strict';

window.zoroSync = (() => {
  const states = new Map();
  const queues = new Map();
  const unsynced = new Map();
  let enabled = false;
  let initialized = false;
  let events;
  let settingsConflict = false;
  let chatSignature;

  const indicator = document.getElementById('sync-state');
  const retry = document.getElementById('sync-retry');
  function show(message, canRetry = false) {
    indicator.textContent = message;
    retry.hidden = !canRetry;
  }
  async function read(kind) {
    const response = await fetch('/api/owner/' + kind);
    if (response.status === 401) { location.reload(); throw new Error('Sign in again.'); }
    if (!response.ok) throw new Error('Could not load account data.');
    return response.json();
  }
  function settings() {
    return { profile, privacy, interface:interfacePrefs, docs: window.zoroLibrary.enabled(), provider: prefs.provider,
      profiles: Object.fromEntries(Object.entries(prefs.profiles).map(([id, entry]) => [id, { model: entry.model, tools: entry.tools }])),
      voice: voiceOptions.voice, speed: voiceOptions.speed, style: voiceOptions.style };
  }
  function apply(kind, value) {
    if (kind === 'settings') {
      if (!value.profile) return;
      interfacePrefs = {...interfaceDefaults, ...value.interface};
      applyInterface();
      profile = value.profile;
      privacy = value.privacy;
      prefs.provider = value.provider;
      for (const id of Object.keys(value.profiles || {})) {
        prefs.profiles[id] = { ...prefs.profiles[id], ...value.profiles[id] };
      }
      voiceOptions = { voice: value.voice, speed: value.speed, style: value.style };
      window.zoroLibrary.setEnabled(value.docs);
      renderProfile();
      updateStatus();
      return;
    }
    if (pending) return false;
    const selected = active;
    const temporary = conversations.filter(chat => chat.temporary);
    conversations.splice(0, conversations.length, ...temporary, ...value);
    active = conversations.find(chat => chat.id === (selected?.id || sessionStorage.getItem('zoro.active')));
    chatSignature = JSON.stringify(value);
    render();
    return true;
  }

  async function write(kind, value) {
    const state = states.get(kind);
    const response = await fetch('/api/owner/' + kind, { method:'PUT',
      headers:{'Content-Type':'application/json'}, body:JSON.stringify({revision:state.revision,value}) });
    const next = await response.json();
    if (response.status === 409) {
      if (kind === 'settings') {
        settingsConflict = true;
        states.set(kind,next.current);
        const restrictive = { ...privacy };
        const allowDocs = window.zoroLibrary.enabled();
        apply(kind,next.current.value);
        privacy.history = restrictive.history && privacy.history;
        privacy.memory = restrictive.memory && privacy.memory;
        if (!allowDocs) window.zoroLibrary.setEnabled(false);
        // Keep a pending privacy reduction active until the owner reloads or chooses Save again.
      }
      const error = new Error(kind === 'settings'
        ? 'Settings changed on another device. Close and reopen settings to review, then save again.'
        : 'Chat history changed on another device. Export your local changes before reloading.');
      error.conflict = true;
      throw error;
    }
    if (!response.ok) throw new Error(next.error || 'Could not save changes.');
    states.set(kind,next);
  }

  function save(kind) {
    if (!enabled) return Promise.resolve();
    if (!initialized) return Promise.reject(new Error('Account sync is still connecting. Try again.'));
    if (kind === 'settings') settingsConflict = false;
    const value = JSON.parse(JSON.stringify(kind === 'chats' ? conversations.filter(chat => !chat.temporary) : settings()));
    if (kind === 'chats' && !unsynced.has(kind) && JSON.stringify(value) === chatSignature) return Promise.resolve();
    unsynced.set(kind,value);
    show('Saving…');
    const operation = (queues.get(kind) || Promise.resolve()).catch(()=>{}).then(async () => {
      if (unsynced.get(kind) !== value) return;
      await write(kind,value);
      if (kind === 'chats') chatSignature = JSON.stringify(value);
      if (unsynced.get(kind) === value) unsynced.delete(kind);
      if (!unsynced.size) show('Saved');
    }).catch(error => {
      show(error.message,!error.conflict);
      throw error;
    }).finally(() => { if (queues.get(kind) === operation) queues.delete(kind); });
    queues.set(kind,operation);
    return operation;
  }

  retry.onclick = () => {
    for (const kind of unsynced.keys()) save(kind).catch(() => {});
  };
  async function start() {
    if (!server.account) return;
    enabled = true;
    indicator.hidden = false;
    show('Connecting…');
    try {
      for (const kind of ['settings','chats']) {
        const state = await read(kind);
        states.set(kind,state);
        apply(kind,state.value);
        if (kind === 'settings' && state.value.interface) showSidebar(interfacePrefs.sidebar === 'open' && !sidebarCompact.matches);
      }
      initialized = true;
      show('Synced');
      events = new EventSource('/api/owner/events');
      events.onmessage = async event => {
        try {
          for (const {kind,revision} of JSON.parse(event.data)) {
            if (revision <= states.get(kind).revision || queues.has(kind) || unsynced.has(kind) ||
                kind === 'settings' && settingsConflict) continue;
            const latest = await read(kind);
            if (latest.revision <= states.get(kind).revision || queues.has(kind) || unsynced.has(kind) ||
                kind === 'settings' && settingsConflict) continue;
            if (apply(kind,latest.value) !== false) states.set(kind,latest);
            else setTimeout(() => refreshChats().catch(()=>{}),1000);
          }
          if (!unsynced.size) show('Synced');
        } catch { show('Sync disconnected'); }
      };
      events.onerror = () => { if (!unsynced.size) show('Reconnecting…'); };
    } catch { show('Account sync unavailable'); }
  }
  async function refreshChats() {
    if (pending || queues.has('chats') || unsynced.has('chats')) return;
    const state = await read('chats');
    if (state.revision > states.get('chats').revision && apply('chats',state.value) !== false) states.set('chats',state);
  }
  return { start, save, refreshChats, enabled: () => enabled, ready: () => !enabled || initialized };
})();
statusReady.then(() => window.zoroSync.start());
