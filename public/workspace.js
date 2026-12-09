'use strict';

const workspaceUI = (() => {
  const select = id => document.getElementById(id);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const localDate = (date = new Date()) => {
    const year = date.getFullYear();
    return [year, String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  };
  const element = (tag, content, className) => {
    const item = document.createElement(tag);
    if (content !== undefined) item.textContent = content;
    if (className) item.className = className;
    return item;
  };
  const labels = {
    queued: 'Queued', running: 'Working', paused: 'Paused', stopped: 'Stopped',
    completed: 'Completed', failed: 'Needs attention',
  };
  const actions = {
    queued: ['pause', 'stop'], running: ['pause', 'stop'], paused: ['resume', 'stop'],
    failed: ['resume', 'stop'],
  };
  const formatDue = timestamp => new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let current = { tasks: [], notes: [], memory: [], events: [], routines: [] };
  let lastSnapshot = '';
  let refreshing = false;
  let hasSnapshot = false;
  const notifyButton = select('routine-notify');
  const notificationsOn = () => window.Notification?.permission === 'granted' &&
    localStorage.getItem('zoro.notifications') === 'on';
  function refreshNotificationButton() {
    notifyButton.setAttribute('aria-pressed', String(notificationsOn()));
    notifyButton.textContent = notificationsOn() ? 'Disable browser notifications' : 'Enable browser notifications';
  }
  notifyButton.onclick = async () => {
    if (!window.Notification) {
      select('workspace-feedback').textContent = 'Browser notifications are unavailable here.';
      return;
    }
    if (notificationsOn()) localStorage.removeItem('zoro.notifications');
    else {
      try {
        if (await Notification.requestPermission() === 'granted') localStorage.setItem('zoro.notifications', 'on');
        else select('workspace-feedback').textContent = 'Allow notifications in your browser to enable alerts.';
      } catch {
        select('workspace-feedback').textContent = 'Open the preview in its own tab to enable browser alerts.';
      }
    }
    refreshNotificationButton();
  };
  refreshNotificationButton();
  let activityOpen = false;

  async function api(path, body, signal) {
    const response = await fetch(path, body === undefined ? { signal } : {
      signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Request failed.');
    return result;
  }

  const send = body => api('/api/workspace', body);
  function showActivity(open, returnFocus = false) {
    if (open && activityCompact.matches) showSidebar(false);
    activityOpen = open;
    select('activity').hidden = !open;
    select('activity-toggle').setAttribute('aria-expanded', String(open));
    syncDrawers();
    if (returnFocus) select(open ? 'activity-close' : 'activity-toggle').focus();
  }
  select('activity-toggle').onclick = () => showActivity(!activityOpen, activityCompact.matches);
  select('activity-close').onclick = () => showActivity(false, true);
  showActivity(activityOpen);

  function button(label, callback) {
    const control = element('button', label, 'secondary');
    control.type = 'button';
    control.onclick = callback;
    return control;
  }

  function list(id, entries, makeItem, empty) {
    const container = select(id);
    const opened = new Set([...container.querySelectorAll('details[open]')].map(detail => detail.dataset.id));
    container.replaceChildren(...(entries.length ? entries.map(entry => {
      const item = makeItem(entry);
      if (item.tagName === 'DETAILS') {
        item.dataset.id = entry.id;
        item.open = opened.has(entry.id);
      }
      return item;
    }) : [element('p', empty, 'activity-empty')]));
  }

  function taskItem(task) {
    const card = element('details', undefined, 'task-card');
    card.dataset.state = task.state;
    const summary = element('summary', task.goal);
    const scheduled = task.kind === 'reminder' && task.state === 'queued' && task.due > Date.now();
    summary.append(element('small', scheduled ? formatDue(task.due) : labels[task.state]));
    card.append(summary);
    const progress = element('ol');
    task.steps.forEach((step, index) => {
      progress.append(element('li', step, index < task.step ? 'done' : index === task.step ? 'current' : ''));
    });
    card.append(progress);
    if (task.result) {
      card.append(element('pre', task.result));
      if (task.kind === 'brief' && task.state === 'completed' && window.speechSynthesis) {
        card.append(button('Read aloud', () => {
          if (voiceEnabled) return announce('End the voice conversation before reading this briefing.');
          window.speechSynthesis.cancel();
          speak(task.result);
        }));
      }
    }
    for (const action of actions[task.state] ?? []) {
      card.append(button(action[0].toUpperCase() + action.slice(1), async () => {
        try { await send({ action, id: task.id }); await refresh(); }
        catch (error) { select('activity-summary').textContent = error.message; }
      }));
    }
    return card;
  }

  function renderWorkspace() {
    const running = current.tasks.filter(task => task.state === 'running').length;
    const waiting = current.tasks.filter(task => task.state === 'queued' || task.state === 'paused').length;
    select('activity-summary').textContent = running || waiting
      ? [running && running + ' running', waiting && waiting + ' waiting'].filter(Boolean).join(' · ')
      : current.tasks.length ? 'No active tasks' : 'No tasks yet';
    list('activity-feed', current.tasks, taskItem, 'Ask for a briefing or schedule a reminder to see its progress here.');
    list('calendar-items', current.events, event => {
      const item = element('div', event.day + ' · ' + (event.time || 'All day') + ' · ' + event.title + ' ');
      if (!event.id.startsWith('feed:')) item.append(button('Edit', () => openWorkspaceEditor('event', event)));
      return item;
    }, 'Your calendar is empty.');
    list('workspace-notes', current.notes, note => {
      const item = element('details');
      item.append(element('summary', note.title), element('pre', note.body), button('Edit note', () => openWorkspaceEditor('note', note)));
      return item;
    }, 'No saved workspace notes.');
    list('routines-list', current.routines, routine => {
      const item = element('div', 'Daily briefing · ' + routine.time + ' (' + routine.zone + ') ');
      item.append(button('Edit', () => openWorkspaceEditor('routine', routine)), button('Stop routine', () => update({ action: 'remove-routine', id: routine.id }, 'Routine stopped.')));
      return item;
    }, 'No daily routines.');
    list('memory-list', current.memory, preference => {
      const item = element('div', preference.body + ' ');
      item.append(button('Edit', () => openWorkspaceEditor('memory', preference)), button('Forget', () => update({ action: 'forget', id: preference.id }, 'Preference removed.')));
      return item;
    }, 'No saved preferences.');
    updateActivityStatus();
  }

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const snapshot = await api('/api/workspace');
      const signature = JSON.stringify(snapshot);
      if (hasSnapshot && notificationsOn()) {
        const completed = new Set(current.tasks.filter(task => task.state === 'completed').map(task => task.id));
        for (const task of snapshot.tasks) {
          if (task.state !== 'completed' || completed.has(task.id) ||
              (task.kind !== 'reminder' && !task.goal.startsWith('Daily briefing · '))) continue;
          try { new Notification(task.kind === 'reminder' ? 'Oni reminder' : 'Oni briefing ready', {
            body: task.kind === 'reminder' ? task.goal : 'Open Activity to read your daily briefing.',
            tag: task.id, silent: interfacePrefs.sound === 'silent' ? true : undefined,
          }); } catch { /* Activity still shows the scheduled result. */ }
        }
      }
      const feed = select('calendar-sync');
      feed.hidden = !server.integrations?.calendar;
      feed.textContent = [snapshot.calendar?.synced ? 'Calendar synced ' + formatDue(snapshot.calendar.synced) : 'Waiting for calendar sync.',
        snapshot.calendar?.error].filter(Boolean).join(' ');
      current = snapshot;
      hasSnapshot = true;
      if (signature !== lastSnapshot) {
        lastSnapshot = signature;
        renderWorkspace();
      }
    } catch {
      lastSnapshot = '';
      select('activity-summary').textContent = 'Task activity is unavailable.';
    } finally {
      refreshing = false;
    }
  }
  setInterval(refresh, 1100);

  async function update(data, success) {
    try {
      const value = await send(data);
      select('workspace-feedback').textContent = success;
      await refresh();
      return value;
    } catch (error) {
      select('workspace-feedback').textContent = error.message;
    }
  }

  for (const [id, prepare, message] of [
    ['event-form', values => ({ ...values, action: 'event' }), 'Event added.'],
    ['note-form', values => ({ ...values, action: 'note' }), 'Note saved.'],
    ['reminder-form', values => ({ action: 'run', kind: 'reminder', goal: values.goal, due: new Date(values.when).getTime() }), 'Reminder scheduled.'],
    ['routine-form', values => ({ ...values, action: 'routine', zone }), 'Daily briefing enabled.'],
    ['memory-form', values => ({ ...values, action: 'remember' }), 'Preference saved.'],
  ]) {
    const form = select(id);
    form.onsubmit = async event => {
      event.preventDefault();
      const submit = form.querySelector('button');
      submit.disabled = true;
      try {
        const result = await update(prepare(Object.fromEntries(new FormData(form))), message);
        if (result) form.reset();
      } finally {
        submit.disabled = false;
      }
    };
  }

  let workspaceEdit;
  function openWorkspaceEditor(kind, item) {
    workspaceEdit = { kind, ...item };
    select('workspace-edit-title').textContent = 'Edit ' + ({ memory: 'saved preference', routine: 'routine', note: 'note', event: 'event' })[kind];
    select('workspace-edit-feedback').textContent = '';
    const fields = {
      name: [item.title, kind === 'event' || kind === 'note'],
      body: [item.body, kind === 'note' || kind === 'memory'],
      day: [item.day, kind === 'event'],
      time: [item.time, kind === 'event' || kind === 'routine'],
    };
    for (const [field, [value, visible]] of Object.entries(fields)) {
      select('workspace-edit-' + field + '-row').hidden = !visible;
      const input = select('workspace-edit-' + field);
      input.value = value ?? '';
      input.required = visible && !(field === 'time' && kind === 'event');
    }
    select('workspace-edit-body').maxLength = kind === 'memory' ? 1000 : 20000;
    select('workspace-editor').showModal();
  }
  select('workspace-edit-form').onsubmit = async event => {
    event.preventDefault();
    const item = workspaceEdit;
    const submit = event.currentTarget.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      await send({
        action: 'edit-' + item.kind, id: item.id,
        title: select('workspace-edit-name').value, body: select('workspace-edit-body').value,
        day: select('workspace-edit-day').value, time: select('workspace-edit-time').value,
      });
      if (workspaceEdit === item && select('workspace-editor').open) select('workspace-editor').close();
      select('workspace-feedback').textContent = 'Changes saved.';
      await refresh();
    } catch (error) {
      if (workspaceEdit === item) select('workspace-edit-feedback').textContent = error.message;
    } finally { submit.disabled = false; }
  };

  function parseCalendar(text) {
    const unfolded = text.replace(/\r?\n[ \t]/g, '');
    const entries = [];
    const dates = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/;
    for (const match of unfolded.matchAll(/BEGIN:VEVENT\r?\n([\s\S]*?)\r?\nEND:VEVENT/g)) {
      const event = match[1];
      if (/^STATUS:CANCELLED\r?$/m.test(event)) continue;
      const title = event.match(/^SUMMARY(?:;[^:\r\n]*)?:(.+)$/m)?.[1]?.replace(/\\([nN,;\\])/g, (_, escaped) => /n/i.test(escaped) ? ' ' : escaped);
      const start = event.match(/^DTSTART(?:;([^:\r\n]*))?:([^\r\n]+)$/m);
      const value = dates.exec(start?.[2] ?? '');
      if (!title || !value) continue;
      const [, year, month, date, hour, minute, second, utc] = value;
      const sourceZone = start[1]?.match(/(?:^|;)TZID="?([^";]+)/)?.[1];
      const target = Date.UTC(+year, +month - 1, +date, +hour, +minute, +second);
      let timestamp = target;
      if (hour && !utc && sourceZone) {
        try {
          const formatter = new Intl.DateTimeFormat('en-GB', {
            timeZone: sourceZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric',
            minute: 'numeric', second: 'numeric', hourCycle: 'h23',
          });
          for (let iteration = 0; iteration < 3; iteration++) {
            const p = Object.fromEntries(formatter.formatToParts(timestamp).map(part => [part.type, +part.value]));
            timestamp += target - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
          }
        } catch { timestamp = NaN; }
      }
      const zoned = hour && (utc || sourceZone) && Number.isFinite(timestamp) ? new Date(timestamp) : null;
      const day = zoned ? localDate(zoned) : year + '-' + month + '-' + date;
      const time = zoned
        ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(zoned)
        : hour ? hour + ':' + minute : '';
      entries.push({ title: title.slice(0, 180), day, time });
    }
    return entries;
  }

  select('calendar-file').onchange = async event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    if (file.size > 1_000_000) {
      select('workspace-feedback').textContent = 'Choose an .ics file under 1 MB.';
      return;
    }
    try {
      const entries = parseCalendar(await file.text());
      await update({ action: 'import-events', entries }, 'Calendar imported. Recurring entries include their first occurrence.');
    } catch {
      select('workspace-feedback').textContent = 'Could not read the calendar file.';
    }
  };

  for (const control of document.querySelectorAll('[data-page]')) {
    control.onclick = () => {
      for (const section of document.querySelectorAll('[data-section]')) section.hidden = section.dataset.section !== control.dataset.page;
      for (const tab of document.querySelectorAll('[data-page]')) tab.setAttribute('aria-pressed', String(tab === control));
      select('workspace-feedback').textContent = '';
    };
  }
  function openWorkspace(page) {
    if (page) document.querySelector('[data-page="' + page + '"]').click();
    if (!select('workspace-dialog').open) select('workspace-dialog').showModal();
    refresh();
  }
  select('workspace-open').onclick = () => openWorkspace();
  document.querySelector('[data-open="workspace"]').onclick = () => openWorkspace('routines');
  for (const closer of document.querySelectorAll('[data-close]')) closer.onclick = () => select(closer.dataset.close).close();

  function workflow(text, mode) {
    const command = text.trim();
    if (/^(?:hey (?:oni|zoro)[,.! ]+)?(?:brief me|give me (?:a|my) briefing)(?:\s+(?:for\s+)?(?:today|tomorrow))?[.!?]*$/i.test(command)) {
      const date = new Date();
      if (/tomorrow/i.test(command)) date.setDate(date.getDate() + 1);
      return { kind: 'brief', day: localDate(date) };
    }
    const reminder = command.match(/^(?:hey (?:oni|zoro)[,.! ]+)?remind me in (\d{1,4}) (minutes?|hours?|days?) to (.+)$/i);
    if (reminder && Number(reminder[1]) > 0) {
      const [, amount, unit, goal] = reminder;
      const factor = /^day/i.test(unit) ? 86_400_000 : /^hour/i.test(unit) ? 3_600_000 : 60_000;
      return { kind: 'reminder', goal: goal.slice(0, 180), due: Date.now() + Number(amount) * factor };
    }
    if (mode === 'Agent' && /^(?:plan:|(?:make|create|draft) (?:me )?a plan (?:for|to)\b|run in background:)/i.test(command)) {
      return { kind: 'plan', goal: command.replace(/^(?:plan:|run in background:)\s*/i, '').slice(0, 2000) };
    }
    return null;
  }

  async function importNotes() {
    for (const note of notes.slice(0, 20)) {
      if (!note.title || !note.body) continue;
      const id = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
        new TextEncoder().encode(JSON.stringify([note.title, note.body])))), value => value.toString(16).padStart(2, '0')).join('');
      await send({ action: 'note', id, title: note.title.slice(0, 180), body: note.body.slice(0, 20_000) });
    }
  }

  async function run(work, id, signal) {
    if (work.kind === 'brief') await importNotes();
    let task = await api('/api/workspace', { action: 'run', ...work, id }, signal);
    if (task.state === 'failed') task = await api('/api/workspace', { action: 'resume', id: task.id }, signal);
    refresh();
    if (task.kind === 'reminder') return 'Reminder scheduled for ' + formatDue(task.due) + '. You can manage it in Activity.';
    for (let attempt = 0; attempt < 260; attempt++) {
      signal?.throwIfAborted();
      const state = await api('/api/tasks/' + task.id, undefined, signal);
      if (state.state === 'completed') return state.result;
      if (state.state === 'failed') throw new Error(state.result);
      if (state.state === 'stopped') return 'Task stopped.';
      if (state.state === 'paused') return 'Task paused. Resume it from Activity.';
      await new Promise(resolve => setTimeout(resolve, 800));
    }
    return 'Task queued. Follow its progress in Activity.';
  }

  const code = select('studio-code');
  code.value = localStorage.getItem('zoro.studio') ?? 'function square(value) {\n  return value * value;\n}\n\nconsole.log(square(5));';
  code.oninput = () => { localStorage.setItem('zoro.studio', code.value); };
  select('studio-name').textContent = localStorage.getItem('zoro.studioName') || 'scratch.js';
  function openCodeFile(source, name = 'zoro-snippet.js') {
    if (code.value && code.value !== source && !window.confirm('Replace the current studio file?')) return false;
    code.value = source;
    code.oninput();
    select('studio-name').textContent = name;
    localStorage.setItem('zoro.studioName', name);
    select('studio-discard').click();
    showOutput('Opened ' + name + '.');
    if (!select('studio-dialog').open) select('studio-dialog').showModal();
    return true;
  }
  async function saveReply(value, title) {
    await send({ action: 'note', title: title.slice(0, 180), body: value.slice(0, 20_000) });
    await refresh();
  }
  select('studio-import').onclick = () => select('studio-file').click();
  select('studio-file').onchange = async event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    if (!/\.(?:js|mjs|cjs)$/i.test(file.name) || file.size > 50_000) return showOutput('Choose a JavaScript file under 50 KB.');
    try {
      const value = await file.text();
      if (value.includes('\0')) throw new Error('Binary file');
      openCodeFile(value, file.name);
    } catch { showOutput('Could not open this JavaScript file.'); }
  };
  select('studio-export').onclick = () => {
    const url = URL.createObjectURL(new Blob([code.value], { type: 'text/javascript' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = select('studio-name').textContent;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };
  select('studio-open').onclick = () => select('studio-dialog').showModal();
  select('studio-dialog').addEventListener('close', () => {
    if (!runId) return;
    select('studio-frame').contentWindow.postMessage({ type: 'stop' }, '*');
    runId = undefined;
    if (select('studio-output').textContent === 'Running…') showOutput('Run stopped.');
  });
  let runId;
  let proposed;
  function showOutput(text) {
    select('studio-output').hidden = false;
    select('studio-output').textContent = text;
  }
  select('studio-run').onclick = () => {
    if (code.value.length > 50_000) return showOutput('Shorten this file to 50,000 characters before running it.');
    runId = crypto.randomUUID();
    showOutput('Running…');
    select('studio-frame').contentWindow.postMessage({ type: 'run', id: runId, code: code.value }, '*');
  };
  window.addEventListener('message', event => {
    if (event.source !== select('studio-frame').contentWindow || event.data?.type !== 'result' || event.data.id !== runId) return;
    runId = undefined;
    showOutput(String(event.data.text).slice(0, 20_000));
  });
  select('studio-propose').onclick = async () => {
    const instruction = select('studio-request').value.trim();
    if (!instruction) return showOutput('Describe the change to propose.');
    const original = code.value;
    if (original.length > 50_000) return showOutput('Shorten this file to 50,000 characters before proposing changes.');
    select('studio-propose').disabled = true;
    select('studio-discard').click();
    showOutput('Asking the model for a change…');
    try {
      const result = await api('/api/chat', {
        ...providerRequest(), mode: 'Code', requireFullContext: true, memory: privacy.memory,
        messages: [{ role: 'user', content: 'Return the complete revised JavaScript source inside one fenced JavaScript block. Request: ' + instruction +
          '\n\nCurrent source:\n' + original }],
      });
      const replacement = result.reply.match(/```(?:javascript|js)?\s*\n([\s\S]*?)```/i)?.[1]?.trimEnd();
      if (!replacement) throw new Error('The model did not return a complete JavaScript block.');
      if (code.value !== original) throw new Error('The source changed before the proposal arrived. Request a new proposal.');
      proposed = { original, replacement };
      const before = original.split('\n');
      const after = replacement.split('\n');
      let first = 0;
      while (first < Math.min(before.length, after.length) && before[first] === after[first]) first++;
      let suffix = 0;
      while (suffix < Math.min(before.length, after.length) - first &&
        before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
      const diff = select('studio-diff');
      diff.replaceChildren(element('span', 'Change starts at line ' + (first + 1) + '\n'));
      for (const line of before.slice(first, before.length - suffix)) diff.append(element('span', '- ' + line + '\n', 'removed'));
      for (const line of after.slice(first, after.length - suffix)) diff.append(element('span', '+ ' + line + '\n', 'added'));
      if (original === replacement) {
        select('studio-discard').click();
        return showOutput('The model returned the current source without changes.');
      }
      select('studio-proposal').hidden = false;
      select('studio-output').hidden = true;
      updateActivityStatus();
    } catch (error) { showOutput(error.message); }
    finally { select('studio-propose').disabled = false; }
  };
  select('studio-apply').onclick = () => {
    if (!proposed || code.value !== proposed.original) return showOutput('The source changed. Request a new proposal.');
    code.value = proposed.replacement;
    code.oninput();
    select('studio-discard').click();
    showOutput('Change applied. Select Run code to try it.');
  };
  select('studio-discard').onclick = () => {
    proposed = undefined;
    select('studio-proposal').hidden = true;
    updateActivityStatus();
  };

  return { openWorkspace, workflow, run, refresh, closeActivity: returnFocus => showActivity(false, returnFocus), importNotes, openCodeFile, saveReply, hasWork: () => current.tasks.some(task => task.state === 'running'),
    needsApproval: () => Boolean(proposed) };
})();
window.zoroWorkspace = workspaceUI;
render();
workspaceUI.refresh();
