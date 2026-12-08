document.querySelector('form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const status = form.querySelector('p');
  try {
    const response = await fetch('/api/login', {method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({password:form.elements.password.value})});
    if (response.ok) location.replace('/');
    else status.textContent = (await response.json()).error;
  } catch { status.textContent = 'Could not reach Zoro.'; }
};
