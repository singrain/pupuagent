'use strict';

// A single live region per page. Keep it inside the active modal when the rest of the page is inert.
let toastTimer;
function showToast(message, closeLabel) {
  const box = document.getElementById('error');
  clearTimeout(toastTimer);
  box.replaceChildren();
  box.hidden = !message;
  if (!message) return;
  const host = document.querySelectorAll?.('dialog[open]');
  const parent = host?.[host.length - 1] || document.body;
  if (parent && box.parentNode !== parent) parent.append(box);
  const text = document.createElement('span');
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('aria-label', closeLabel);
  close.textContent = '×';
  close.onclick = () => showToast('');
  box.append(text, close);
  toastTimer = setTimeout(close.onclick, message.length > 36 ? 6000 : 4000);
}
