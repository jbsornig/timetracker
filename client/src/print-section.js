// Prints one part of the page on its own. The element is copied into a container at the end
// of <body>, and a body class lets print CSS hide everything else with display:none, so the
// rest of the page can't add blank pages. Each caller supplies its own class and container id
// and the matching @media print rules in index.css.
export function printSection(source, { bodyClass, containerId }) {
  if (!source) return;
  document.getElementById(containerId)?.remove();
  const container = document.createElement('div');
  container.id = containerId;
  container.appendChild(source.cloneNode(true));
  document.body.appendChild(container);
  document.body.classList.add(bodyClass);
  // Both only take effect when printing, so cleaning up late (or never) is harmless on screen.
  window.addEventListener('afterprint', () => {
    document.body.classList.remove(bodyClass);
    container.remove();
  }, { once: true });
  window.print();
}
