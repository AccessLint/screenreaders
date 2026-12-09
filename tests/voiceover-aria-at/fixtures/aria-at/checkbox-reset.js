window.addEventListener('load', () => {
  const checkboxes = Array.from(document.querySelectorAll('#ex1 [role="checkbox"]'));
  const initialStates = checkboxes.map((checkbox) => checkbox.getAttribute('aria-checked'));
  const [lettuce] = checkboxes;

  const startControls = {
    before: document.getElementById('beforelink'),
    after: document.getElementById('afterlink'),
    lettuce,
  };
  const updates = new EventSource('/updates');
  let activeId;

  updates.addEventListener('message', (event) => {
    const { id, checked, start } = JSON.parse(event.data);

    if (activeId !== id) {
      for (const [index, checkbox] of checkboxes.entries()) {
        checkbox.setAttribute(
          'aria-checked',
          checkbox === lettuce ? String(checked) : initialStates[index],
        );
      }

      const control = startControls[start];
      control.focus();
      if (document.activeElement !== control) {
        return;
      }

      activeId = id;
    }

    fetch(`/ready?id=${encodeURIComponent(id)}`);
  });
});
