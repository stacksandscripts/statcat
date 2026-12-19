// Small conveniences only: the site reads in full without this file.

// A Copy button on every command block.
for (const block of document.querySelectorAll('.code')) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'copy';
  button.textContent = 'Copy';
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(block.querySelector('code').textContent);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Select and copy';
    }
    setTimeout(() => (button.textContent = 'Copy'), 1600);
  });
  block.append(button);
}

// The contents stay open beside the page on a wide screen, and fold into a menu on a narrow one.
const menu = document.querySelector('.menu');
const wide = window.matchMedia('(min-width: 900px)');
const place = () => {
  if (menu) menu.open = wide.matches;
};
place();
wide.addEventListener('change', place);
