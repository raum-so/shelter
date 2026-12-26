# Panel UI regression checks

Use a disposable local installation with synthetic data. Do not use production
credentials, connect providers, or submit deployment/update actions for these checks.
Run `npm run check` in addition to these browser checks.

## Guidance and display preferences

Compare the [default settings view](images/settings-simple-light.png) with [expert mode enabled](images/settings-expert-dark.png). On a phone, check the open Hugging Face hint in [light mode](images/model-help-mobile-light.png) and [dark mode](images/model-help-mobile-dark.png). These screenshots use synthetic data.

1. Open Settings from the menu and by searching for Expert mode. Check all eight destinations, the link back and the legacy Cloudflare callback with its query and fragment intact.
2. Start with a new browser profile. Confirm the switch is off. Open project settings, Supabase setup, a completed publication and Server. Expand a single section and verify the preference stays off. A failed or running publication must show its output immediately. A finished publication loads its log on request.
3. Turn on Expert mode, reload and repeat. Check the branch, version identifiers, server measurements and build options. Confirm other accounts in the browser still start simple. With storage blocked, check the session-only notice. No mode change should submit a form or start a deployment.
4. Switch between project, database and model tabs. Check the sentence below the title, including unknown tabs. On a narrow screen, keep the information icon beside the title. Hover, use Tab and Escape, tap twice and tap outside. Keep validation errors visible, the control label unchanged and the current draft intact.
5. Check every route in German and English, light and dark. Include 320 px, long titles, both account states and the Codex permission dialog. Ensure warnings and recovery links are available without opening a hint.

## Home and navigation

1. Open a fresh workspace, then one with active, pending and failed deployments.
   Check the greeting with an empty display name, a long name and a name with
   accents. Save a name from the account menu, reload and clear it. An email
   address must never appear in the greeting.
2. Pin from the project list, open the folder by its preview and unpin from the
   detail page. Verify the home shelf, sidebar and **Pinned** filter after
   reloading on a second viewport. A failed pin request leaves the previous
   selection intact. A click on a pin must never open the project.
3. Check stale, missing and failed screenshot responses. Folders fall back to
   paper and a project mark. No preview outside the authenticated endpoint
   for that project's active version may load.
4. Search by domain, then by **MCP**, **Hugging Face** and **Supabase**.
   Confirm arrow keys and Enter work, Escape returns focus and the Codex
   shortcut opens only the installation instructions. Copy both commands.
5. On a narrow viewport, open **All sections**, jump to the last tab and
   confirm its label and focus ring are visible. Check the same behavior in
   settings. Switch themes with a menu open and test keyboard navigation.
6. In portrait and short landscape viewports, verify the create-project and
   create-database actions remain reachable. Check focus on the last field.
   The navigation bar and form actions must never compete for the same space.
7. Verify a public password page on an isolated project host with the default
   brand, a custom wordmark and a missing asset. Test wrong-password feedback.
   Verify the MCP resources in a local iframe with both host themes, without
   fetching fonts or images from a remote host.

## Supabase function editor

- Check the network log on Home and the database overview. The editor and its
  language workers should load only after a function is opened or created.
- On a touch device, check the source field and the additional **Show keyboard**
  control with a screen reader. Switch languages and verify both labels.
- Open a saved function, edit a comment, then compare the draft with the
  published source. Long lines should wrap. Test light and dark mode while
  each editor is open. Check the names of both read-only fields and the
  contrast of changed comments, strings and keywords. Return to the draft
  and confirm it is unchanged. Discard the test draft without deploying.

## Missing GitHub connection

1. With GitHub disconnected, open **Projects → New project** with GitHub selected.
2. Submit the empty form.
3. Expect inline project-name validation and keyboard focus on **Set up GitHub**.
4. Switch to the public HTTPS URL option and submit again. Expect focus on the
   repository URL field and its inline validation.

Regression: the disconnected GitHub state has no repository selector. Focusing
that absent selector previously left focus on the submit button.

## Branding and page titles

1. Open **Settings → Branding** and wait for its saved profile to load.
2. Expect the browser title to remain `Branding · <platform name>`.
3. Navigate to another settings page and change the language.
4. Expect the title to name the current page in the selected language, while the
   branding and navigation remain consistent.

Regression: loading the saved profile previously replaced the current page title
with the platform's generic name and claim.

## Resource controls

- Show server capacity, available memory, system headroom, and other project limits.
- Use keyboard Home/End and arrow keys on RAM and CPU sliders. Their endpoints
  follow the current project budget; exact inputs preserve fractional limits.
- Switching between MB and GB changes the display without creating unsaved changes.
- Values below 64 MB RAM or 0.1 vCPU show validation and prevent saving.
- Saved values remain distinct from running deployment limits. Build RAM is separate;
  the build settings page reports pending worker application until acknowledged.
- Missing or stale capacity measurements show an explicit unavailable state.

## Responsive and state coverage

Check English/light and German/dark at 390 px and at a desktop breakpoint:
dashboard, project list/search/view switch, new-project form, setup, server metrics,
all settings pages, all project tabs, source upload, deployment ready/building/failed,
and not-found screens. Verify no document-wide horizontal overflow, readable helper
text, visible keyboard focus, and working navigation. Search with no matches and
reset it; show worker-offline/busy build controls and failed-deployment recovery copy.
Provider-dependent states may be checked with synthetic responses; these checks
verify UI behavior and do not constitute live provider, routing, or VPS tests.

## Project services

Use fixture responses for all changes. Follow the production effect shown in the
review without sending a real deployment.

- Delay and then fail both service lookups in the project overview. Check
  that each row has its own accessible retry action. Retry one service at a
  time. The failed lookup must not suggest creating a duplicate resource.
- After changing the managed public key, open **Update app** on the project.
  Check the destination and revised variable in **Review changes**. Cancel
  without sending an update. Reopen and confirm once. Both the project and
  the database should reflect the live check. Repeat with a concurrent
  disconnect and with a different linked instance to invalidate a stale review.
- Open a project without a database. Choose **Add database**. A sole running
  instance is selected. With several instances, pick one explicitly. Confirm
  that stopped instances have a path to start and cannot be submitted.
- Change a mapped variable, pause for review and verify focus stays in the same
  input. An occupied key needs explicit replacement. Stale reviews and
  double-clicks must never publish an app.
- On a new and an existing database, check that **Prepare for the next publication**
  is selected. Choose **Publish and test now** by touch and keyboard. Confirm
  that the review names the app and source. Navigate to a different app and
  check that permission to publish was reset.
- Follow the same app in a project dialog, the database overview, the Apps
  tab and the Codex card. A second tab starting a deployment or test should
  retire any outstanding update form. Reload during both phases. Only offer
  a test after publication lost its grant. Check the old and new sign-in
  addresses after a successful probe and a primary-domain change.
- Simulate two missed observations. Verify a pending recheck, no restart
  prompt and no manual backup until health is known. After a missed backup
  window, verify the next start and the list of apps affected by a manual pause.
- On a narrow project page the address and database action precede the
  preview. A failed automatic rollback must never claim a healthy version.
  Check empty logs, first useful error, full output and a later successful release.
- Simulate missing database storage and follow **Review backups**. Confirm that
  incompatible versions cannot be tested or restored and that a failed upload
  leaves the separate restore-test result visible. Open a restore confirmation,
  try a different name, then enter the exact name. Cancel and reopen. Check that
  confirmation is empty and that keyboard focus, contrast and scrolling work.
- With external storage saved, check that the full destination fits and that
  **Copy externally** shows the recovery point, time and host. Decline the
  dialog and verify no request was sent. Change the target in another session
  and confirm a stale request is refused. A schedule-only edit preserves valid
  copy evidence. Check the separate memory notice for a test on a small host.
  Keep a draft open in one tab and change the schedule or replace a credential
  in another. Saving the old draft should keep the edits visible. Use **Discard
  edits and reload** to see the latest values. A historical restore time without
  matching archive evidence cannot make a database appear protected.
- Connect Codex in Settings. Check both device pairing and the browser-based
  authorization flow. Select **Connect Supabase** and **Host AI models** in turn.
  Only granted resources and the selected profile's permissions may be listed
  on review. Check two identically named resources and the optional external
  copy permission. Navigate back, change access, then cancel. Confirm no token
  is issued. Verify the header, scrolling list and final action in portrait
  and landscape with the keyboard and at large text sizes.
- Open **Add AI** with a project selected. Exercise a repository name, the
  Hugging Face model page URL, an invalid URL, insufficient RAM and an
  expired review. Editing the input invalidates the previous decision. When
  load is high but capacity is sufficient, surface the timing risk and leave the
  real installation test available.
- Check download progress, cancellation, an unavailable test service, a
  successful prediction, a stale server check and a failed update with
  the previous model available. Switching examples must clear private text.
  The connection review excludes static sites and names the live app.
- Check deployment queue and rollback dialogs with a changed live version.
  Distinguish stale measurements from low disk or memory. Preserve visible
  links to the active app and to server details.
- On **Server**, verify that named tasks open the matching deployment, model or
  database. Use a long name and a missing display label. Check both loading
  and disconnected states before the first sample. Verify that a stale worker
  cannot produce an “All systems operational” badge.

Review 320, 390, 768 and desktop widths. At narrow sizes the final action must
remain reachable while scrolling. Check keyboard navigation, focus restoration
after closing dialogs, long repository names, translations, and both themes.
Run automated accessibility checks on each open dialog and after async results.
