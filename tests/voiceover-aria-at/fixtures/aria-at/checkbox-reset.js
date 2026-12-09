window.addEventListener('load', () => {
  const beforeLink = document.getElementById('beforelink');
  const checkboxes = Array.from(document.querySelectorAll('#ex1 [role="checkbox"]'));
  const initialStates = checkboxes.map((checkbox) => checkbox.getAttribute('aria-checked'));
  const [lettuce] = checkboxes;

  const updates = new EventSource('/updates');
  let activeId;

  updates.addEventListener('message', (event) => {
    const { id, checked } = JSON.parse(event.data);

    if (activeId !== id) {
      for (const [index, checkbox] of checkboxes.entries()) {
        checkbox.setAttribute(
          'aria-checked',
          checkbox === lettuce ? String(checked) : initialStates[index],
        );
      }

      beforeLink.focus();
      activeId = id;
    }

    fetch(`/ready?id=${encodeURIComponent(id)}`);
  });
});
