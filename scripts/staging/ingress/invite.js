const fragment = window.location.hash
if (/^#invite=[A-Za-z0-9_-]+$/.test(fragment)) {
  const form = document.querySelector('form')
  form.action += fragment
}
