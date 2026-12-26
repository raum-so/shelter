# Workspace design

Home should answer three questions at a glance. Which sites are live? Which project needs help? What can I do next?

[Light home](images/workspace-light.png) · [Dark home](images/workspace-dark.png) · [Mobile home](images/workspace-mobile.png) · [First setup](images/setup-guide-light.png) · [Supabase setup](images/database-setup.png)

The screenshots use fictional projects and local fixtures. Never capture private project previews, server names, credentials or account details for public documentation.

## Visual language

- Use the Shelter symbol from [shelter.host](https://shelter.host). The panel, installation icons and plugin artwork share the files in `apps/web/public/brand` and `plugins/shelter/assets`. Use `Brand` for the configurable wordmark and `ShelterIcon` for a standalone symbol. Keep custom logos and palettes intact.
- DM Sans carries controls, labels and body text. Newsreader gives a page its headline. Geist Mono is reserved for code, commands and identifiers. The panel serves all three locally. The MCP cards embed the display and body fonts and the symbol. Public password pages use a fixed list of same-origin assets.
- The default light palette uses warm paper, white cards and a pine accent. Dark mode uses deep green surfaces with a light mint accent. Use semantic tokens in `apps/web/src/styles.css` for both. The light, dark and system preferences share layout and interaction rules.
- A soft raised edge identifies the primary action. Separate rows with thin dividers. Reserve larger panels for groups that belong together, such as a form and its summary. Avoid putting a separate box around every value.
- Use `WorkspaceIcon` for a destination and simple line icons for actions. The landscape belongs to the home, sign-in, missing page and default site access views. Let the selected theme choose the illustration. Keep it decorative, away from text, and outside the focus order.
- Use `ProjectMark` and `ProjectFolder` to carry the same color and symbol through home, search, project lists and detail pages. Identity comes from a stable project ID. The name, address and written status remain visible without an image. Colors alone never indicate health.

## Navigation and content

Group daily work above administration in the sidebar. On small screens the bottom bar keeps home, projects, creation, services and server one tap away. The menu exposes settings and pinned projects. When a form owns a bottom action bar, give it the space normally used by navigation. On low landscape screens, let the form action scroll with its content.

Use the visible home counts to open the corresponding project filters. A failed candidate can appear under **Needs attention** while an older version remains live. Explain both outcomes. Show the top three pinned projects first. With no pins, use the most recently changed projects. The account menu controls an optional personal name. Never infer it from an email address.

Quick search works against the local project list and translated destinations. Queries stay in memory. Selecting a result uses normal in-app navigation, including unsaved-change checks. Searching for Codex or MCP can open the plugin instructions directly. Only an explicit user action can start a connection.

For beginners, lead with the task and one next action. Explain the effect on the live site before publishing or changing a connection. Hide implementation details under named disclosures. Keep warnings, permissions, downtime, known limitations and recovery actions visible. The server page can show detailed measurements. Supabase Studio remains the full database administration surface.

## Explanations and expert mode

Use the first sentence below the title to say what the person can do here and what happens next. Change this sentence with the selected project, database or model tab. Keep it visible in both modes. Keep examples and definitions next to the relevant control with `Help`, `WithHelp` or the `help` prop on `Field`, `SelectField` and `PageIntro`. Keep errors, limits, permission requests, recovery steps and effects on live data visible without hovering.

The settings landing page links to each category. Previous links with Cloudflare return parameters still resolve to the Cloudflare page. Search also recognizes the original technical terms, such as SMTP and CLI.

The simple view is the default. **Settings → Expert mode** expands optional settings and shows additional diagnostic information. It is local to the account and browser. If storage is unavailable, the selection lasts for the current page session. Use `TechnicalDetails` for optional content that can be opened in either mode. Its `lazy` option defers mounting until first use. Never reveal secrets, start a connection or grant access when the display mode changes.

## Shared controls

- Start a page with `PageIntro`, an optional mark, a short description and its main action. Detail pages provide a return link. Use `SectionTabs` within projects and services. Keep the current tab in view and offer an alternate menu when the strip overflows.
- Use the shared card header, title, description, content and optional footer. Default content padding grows from 16 px on small screens to 24 px on wider screens. Put a short summary beside the main form when space permits.
- Compose forms with `FieldGroup` and `Field`. The convenience wrappers in `components/ui.tsx` use the same primitives. Associate labels, hints and validation errors with the actual control. Preserve the user's input when a request fails.
- Use `Dialog` for forms and `AlertDialog` for confirmations. Keep focus inside modal dialogs, restore focus on close and keep long forms scrollable. Give touch menus larger targets. Respect reduced motion.
- Use shared status badges, alerts and empty states. Account for loading, stale data and unavailable services. Prefer a brief explanation and a recovery action. Keep protected previews behind the authenticated endpoint for the exact active version.

Before changing shared controls, follow the [UI checks](UI-TESTS.md) in both languages and themes.
