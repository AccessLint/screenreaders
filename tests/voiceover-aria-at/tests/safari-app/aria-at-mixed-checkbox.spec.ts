import { afterLink, beforeLink } from '../../fixtures/aria-at/aria-at-page.js';
import {
  announcesCheckbox,
  announcesCheckboxStateChange,
} from '../../fixtures/aria-at/checkbox.js';
import { safariTest as test } from '../../fixtures/aria-at/safari-announcement.js';

const checkbox = 'All condiments';

test.use({ ariaAtPlan: 'checkbox-tri-state', safariWindowTitle: 'Checkbox Example (Mixed-State)' });
test.skip(process.env.ACCESSLINT_SAFARI_LIVE !== '1', 'Requires a dedicated graphical Mac.');

test('navForwardsToMixedCheckbox — Tab announces the mixed checkbox', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(beforeLink);
    await press('Tab', announcesCheckbox(checkbox, 'mixed'));
  });
});

test('navBackToMixedCheckbox — Shift+Tab announces the mixed checkbox', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(afterLink);
    await press('Shift+Tab', announcesCheckbox(checkbox, 'mixed'));
  });
});

test('operateMixedCheckbox — VO+Space announces each state in the cycle', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    await tabTo(checkbox);
    await press('VO+Space', announcesCheckboxStateChange(checkbox, 'checked'));
    await press('VO+Space', announcesCheckboxStateChange(checkbox, 'not checked'));
    await press('VO+Space', announcesCheckboxStateChange(checkbox, 'mixed'));
  });
});

test('repeats the mixed checkbox cycle in one Safari session', async ({ safari }) => {
  await safari.context(async ({ tabTo, press }) => {
    for (const cycle of [1, 2]) {
      await test.step(`Mixed checkbox cycle ${cycle}`, async () => {
        await tabTo(checkbox);
        await press('VO+Space', announcesCheckboxStateChange(checkbox, 'checked'));
        await press('VO+Space', announcesCheckboxStateChange(checkbox, 'not checked'));
        await press('VO+Space', announcesCheckboxStateChange(checkbox, 'mixed'));
      });
    }
  });
});
