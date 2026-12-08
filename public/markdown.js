'use strict';

window.zoroMarkdown = (() => {
  const inlineToken = /\x60([^\x60]+)\x60|\*\*([^*]+)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*([^*]+)\*|\$([^$\n]+?)\$/gi;
  function inline(parent, text) {
    let start = 0;
    for (const match of text.matchAll(inlineToken)) {
      parent.append(text.slice(start, match.index));
      if (match[6]) {
        renderMath(parent, match[6], false);
        start = match.index + match[0].length;
        continue;
      }
      const tag = match[1] ? 'code' : match[2] ? 'strong' : match[3] ? 'a' : 'em';
      const child = document.createElement(tag);
      child.textContent = match[1] ?? match[2] ?? match[3] ?? match[5];
      if (tag === 'a') {
        child.href = match[4];
        child.target = '_blank';
        child.rel = 'noopener noreferrer';
      }
      parent.append(child);
      start = match.index + match[0].length;
    }
    parent.append(text.slice(start));
  }

  function renderMath(parent, expression, displayMode) {
    const element = document.createElement(displayMode ? 'div' : 'span');
    window.katex.render(expression, element, {output:'mathml', displayMode, throwOnError:false, trust:false});
    parent.append(element);
  }
  const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
  function render(target, value, control, copyText) {
    const body = document.createElement('div');
    body.className = 'markdown-body';
    const lines = value.split(/\r?\n/);
    let group;
    let groupType;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (line.trimStart().startsWith('$$')) {
        const parts = [line.trimStart().slice(2)];
        while (!parts.at(-1).trimEnd().endsWith('$$') && index + 1 < lines.length) parts.push(lines[++index]);
        renderMath(body, parts.join('\n').trimEnd().replace(/\$\$$/, ''), true);
        group = undefined;
        continue;
      }
      if (line.includes('|') && lines[index+1]?.includes('|') && cells(lines[index+1]).every(cell => /^:?-{3,}:?$/.test(cell))) {
        const wrapper = document.createElement('div');
        wrapper.className = 'table-scroll';
        const table = document.createElement('table');
        const headers = cells(line);
        const header = table.createTHead().insertRow();
        for (const title of headers) {
          const th = document.createElement('th');
          th.scope = 'col';
          inline(th, title);
          header.append(th);
        }
        const rows = table.createTBody();
        index++;
        while (lines[index+1]?.includes('|')) {
          const values = cells(lines[++index]);
          const row = rows.insertRow();
          headers.forEach((_, column) => inline(row.insertCell(), values[column] || ''));
        }
        wrapper.append(table);
        body.append(wrapper);
        group = undefined;
        continue;
      }
      if (line.startsWith('```')) {
        group = undefined;
        const codeLines = [];
        const language = line.slice(3).trim();
        while (index + 1 < lines.length && !lines[index + 1].startsWith('```')) {
          codeLines.push(lines[++index]);
        }
        index++;
        const code = codeLines.join('\n');
        const block = document.createElement('div');
        block.className = 'formatted-code';
        const bar = document.createElement('div');
        bar.className = 'code-bar';
        const label = document.createElement('span');
        label.textContent = language || 'Code';
        const actions = document.createElement('div');
        actions.className = 'code-actions';
        actions.append(control('Copy code', event => copyText(code, event.currentTarget)));
        if (/^(?:js|javascript|mjs|node)$/i.test(language) && window.zoroWorkspace) {
          actions.append(control('Open in Studio', () => window.zoroWorkspace.openCodeFile(code)));
        }
        bar.append(label, actions);
        const pre = document.createElement('pre');
        const content = document.createElement('code');
        content.textContent = code;
        if (Object.hasOwn(Prism.languages, language) && typeof Prism.languages[language] === 'object') {
          content.className = 'language-' + language;
          Prism.highlightElement(content);
        }
        pre.append(content);
        block.append(bar, pre);
        body.append(block);
        continue;
      }
      if (!line.trim()) {
        group = undefined;
        continue;
      }
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      const bullet = line.match(/^\s*(?:([-+*])|(\d+)[.)])\s+(.+)$/);
      const quote = line.match(/^>\s?(.*)$/);
      if (heading || quote) {
        const node = document.createElement(heading ? 'h' + Math.min(6, heading[1].length + 2) : 'blockquote');
        inline(node, heading?.[2] ?? quote[1]);
        body.append(node);
        group = undefined;
        continue;
      }
      const tag = bullet ? (bullet[2] ? 'ol' : 'ul') : 'p';
      if (!group || groupType !== tag) {
        group = document.createElement(tag);
        groupType = tag;
        if (tag === 'ol' && Number(bullet[2]) > 1) group.start = Number(bullet[2]);
        body.append(group);
      }
      if (bullet) {
        const item = document.createElement('li');
        inline(item, bullet[3]);
        group.append(item);
      } else {
        if (group.hasChildNodes()) group.append(document.createElement('br'));
        inline(group, line);
      }
    }
    target.append(body);
  }
  return { render };
})();
