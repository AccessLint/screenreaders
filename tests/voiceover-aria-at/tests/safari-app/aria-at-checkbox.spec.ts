import { afterLink, beforeLink } from '../../fixtures/aria-at/aria-at-page.js';
import {
  announcesCheckbox,
  announcesCheckboxStateChange,
} from '../../fixtures/aria-at/checkbox.js';
import { safariTest as test } from '../../fixtures/aria-at/safari-announcement.js';

const checkbox = 'Lettuce';

test.use({ ariaAtPlan: 'checkbox', safariWindowTitle: 'Checkbox Example (Two State)' });
test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

test('navForwardsToNotCheckedCheckbox — Tab announces the unchecked checkbox', async ({
  safari,
}) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(beforeLink);
    await press('Tab', announcesCheckbox(checkbox, 'not checked'));
  });
});

test('navBackToNotCheckedCheckbox — Shift+Tab announces the unchecked checkbox', async ({
  safari,
}) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(afterLink);
    await press('Shift+Tab', announcesCheckbox(checkbox, 'not checked'));
  });
});

test('navForwardsToCheckedCheckbox — Tab announces the checked checkbox', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(checkbox);
    await press('VO+Space');
    await tabTo(beforeLink, 'Shift+Tab');
    await press('Tab', announcesCheckbox(checkbox, 'checked'));
  });
});

test('navBackToCheckedCheckbox — Shift+Tab announces the checked checkbox', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(checkbox);
    await press('VO+Space');
    await tabTo(afterLink);
    await press('Shift+Tab', announcesCheckbox(checkbox, 'checked'));
  });
});

test('operateNotCheckedCheckbox — VO+Space announces the change to checked', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(checkbox);
    await press('VO+Space', announcesCheckboxStateChange(checkbox, 'checked'));
  });
});

test('operateCheckedCheckbox — VO+Space announces the change to not checked', async ({
  safari,
}) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(checkbox);
    await press('VO+Space');
    await press('VO+Space', announcesCheckboxStateChange(checkbox, 'not checked'));
  });
});
