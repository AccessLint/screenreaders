window.addEventListener('load', () => {
  const heading = document.getElementById('id-group-label');
  const checkboxes = Array.from(document.querySelectorAll('#ex1 [role="checkbox"]'));
  const initialStates = checkboxes.map((checkbox) => checkbox.getAttribute('aria-checked'));
  const [lettuce] = checkboxes;

  heading.tabIndex = -1;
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

      heading.focus();
      activeId = id;
    }

    fetch(`/ready?id=${encodeURIComponent(id)}`);
  });
});
