# Design system — "warm workbench"

Build dashboard pages in TypeScript with the components and helpers in `src/ui/index.ts`. Use `Logo` for the crowned E and `ProviderLogo` for provider artwork. Compose classes with `cn`.

## Principles

1. **Status first.** Every surface answers "is my routing healthy?" before anything else. Problems are pinned to the top and colored; healthy things are quiet.
2. **Work in place.** Prefer a list → detail workbench. On Providers, press Enter to open the full page.
3. **Live by default.** Show changes in place without moving the reader's selection or scroll position.
4. **One accent.** Use Regent's dusty rose for the primary action and current location.
5. **Keyboard reachable.** In workbenches, ↑/↓ and j/k move the selection, `/` focuses search and Esc clears the selection outside fields, menus and dialogs. While an item is lifted to reorder it, these keys leave the selection and the search alone. In Playground, Esc keeps the chat selected; below `md` it returns to the list.

## Tokens

Use Elizabeth Design's [tokens, type, shape and motion](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/design.md) and [component catalogue](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md). The [app-specific patterns](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md#what-stays-in-each-app) below describe Regent's workflows.

`elizabeth-design.json` pins the repository and revision. `src/app/globals.css` imports `src/app/fonts.css` and the generated `src/app/elizabeth.css`. Regent serves Inter, Literata and JetBrains Mono from `public/fonts/`, with an `OFL.txt` per family.

From the repo root, substitute the desired tag or commit for `v100.2.0` in `bun run design:update v100.2.0`. Commit the pin, CSS and font assets together and point all Elizabeth Design links in this file at the same revision. Don't edit the generated CSS by hand. Run `bun run design:check` to compare the CSS, fonts and licences byte for byte with the pin. Both commands fetch from GitHub.

### Type slots

`src/ui/type.css` defines classes for these shared type slots: `text-headline-large`, `text-headline-small`, `text-title-large`, `text-title-medium`, `text-body-large`, `text-body-medium`, `text-body-small`, `text-label-large`, `text-label-medium`, `text-label-small` and `text-code`. Each sets the family, weight, tracking, size and line height, with the touch size below 1024px and the dense size from there up, so it needs no size or weight class beside it.

The other slots, such as `headline-medium` and `title-small`, have no class. Use their `--type-*` tokens, as [Lint rules](#lint-rules) describes.

To add a class for a slot, define its utility in `type.css` and list its name in `TYPE_SLOTS` in `src/ui/cn.ts`. Otherwise `cn` takes the class for a text colour and drops it when a colour class follows.

## Controls

The [catalogue](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md) says when to use each control and how it looks. The names in parentheses are the catalogue's variant names:

- **`Button`**: `variant` is `primary` (Filled), `secondary` (Outlined; the default), `ghost` (Text), `tonal`, `inverse`, `danger` or `dangerTonal` (Danger, tonal). For `size`, see [Control sizes](#control-sizes). `shape` is `round` (the default) or `square`. `icon` (or `trailingIcon`) sets the trailing icon; labeled `primary` buttons default to `arrow_forward` inside the accent chip. `phoneIcon` shows only an icon below `sm`, and the label, translated or not, stays the accessible name. Alone, it reuses the `icon` or `trailingIcon` you set. With neither, the label stays, even on a `primary` button with its default arrow. `phoneIcon="undo"` names one to show there instead, such as for a button that has no icon from `sm`. `loading` keeps the label and swaps the trailing slot (inside the chip on `primary`, or in place on an icon-only button) for an arc, spinning unless motion is reduced, at the same width; a labeled button without a trailing icon reserves an empty trailing slot and centers the label while idle.
- **`Button` as a link**: with an `href`, a `Button` is a real link (`<a>`) with the same look. It passes on a link's attributes, such as `target`, `rel` and `download`, and takes no `loading` or `disabled`. With `href` alone, Next's router opens the page. For a new tab or a file, set `target` or `download`, which makes it a plain link that Next doesn't load ahead.
- **`IconButton`**: the same variants and sizes, `ghost` by default. It needs `icon` and `label`, the accessible name and tooltip. `width` is `uniform` (the default), `narrow` or `wide`. `pressed` makes a `ghost`, `primary`, `tonal` or `secondary` button a toggle. It takes no `href`.
- **`CopyButton`**: `value` to copy, `label` for its name and `size`.
- **`FileButton`**: a `Button` that opens the file picker. `onSelect` gets the chosen file and `accept` limits the types. It takes no `onClick`. The other props are those of a `Button` without an `href`.
- **`Checkbox`**: `indeterminate` shows the mixed mark and `invalid` the error colour. **`Switch`**: `checked`, `onChange` and `label`. For an on/off setting in a `SettingRow`, use a [switch row](#settings-rows).
- **`FilterChip`** has three modes: a toggle (`selected`), a clearable filter (`onClear`) or a picker (`picker`, with `expanded` while its list is open).
- **`AddButton`**: creates the first or next item of a collection. Put the verb and item in `children` ("Add proxy pool"). In a workbench list, use [`ListAddRow`](#workbench-list--detail).
- **`BackButton`**: `destination` names where it goes ("All providers"). It is the visible label, and the accessible name is "Back to All providers". `iconOnly` leaves only the arrow and keeps that name. Navigate in `onClick`. `WorkbenchDetail` brings its own back button.
- **`Segmented`**: one choice from a few short `options` (`value` and `label`), with `value` and `onChange`. When the segments don't fit, the track scrolls sideways and keeps the chosen one in view.
- **`Kbd`**: pass the keys as one string. Each symbol gets its own cap and a word shares one: `⌃⇧K` draws three caps, `esc` one. Screen readers hear ⌘, ⌃, ⌥ and ⇧ by name.

### Control sizes

Every control has a size, and S is the default. Controls of one size are equally high, and that height is the same at every screen width. The catalogue's [Control sizes](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md#control-sizes) gives the heights, the tap areas, the distances between controls and the parts that are exceptions. In Regent, the sizes are:

| Size | Token | Controls |
| --- | --- | --- |
| XS | `--control-xs` | `FilterChip`, and the `xs` buttons below |
| S (the default) | `--control-s` | the `s` buttons below, `BackButton` and the button of a [`ModelPicker`](#model-picker); `Input`, `Select`, `SearchInput` and [`ValueField`](#fields); the track of a `Segmented`; the header of an `ExpandablePanel` |
| M | `--control-m` | an `Input` or `Select` in a [`Field`](#fields) with its label inside; the `AddButton` in a [`ListAddRow`](#workbench-list--detail) |

Don't set a height on a control. For a skeleton or a part you draw yourself, use the token. `Switch`, `Checkbox` and the × of a `Tag` have one size of their own.

**Buttons:** only `Button`, `IconButton`, `CopyButton`, `FileButton` and `AddButton` take a `size`. Use the same one at every screen width:

| `size` | Use it for |
| --- | --- |
| `s` (the default) | every button the other two rows don't name, in forms, dialogs, the top bar, settings rows and empty states alike; also a copy button among the actions of a row, heading or toolbar, in a code block's header or on a chat message |
| `xs` | Clear inside a `SearchInput` (built in) or an `Input`; a `CopyButton` right after the value it copies, and the icon buttons beside it on that line, such as Show key; the drag handle of a combo step |
| `m` | the `AddButton` in a [`ListAddRow`](#workbench-list--detail), which sets it itself |

**Tap areas:** `--ui-target` is the smallest width and height of a tap area: the catalogue's touch size below `lg` and its dense size from there up. To keep the catalogue's distances below `lg`, between controls that are stacked and between `uniform` icon buttons side by side, use at least:

| Between | Class |
| --- | --- |
| two S controls | `max-lg:gap-2` |
| an S and an XS control | `max-lg:gap-3` |
| two XS controls, such as wrapped lines of `FilterChip`s | `max-lg:gap-4` |
| an S control and a list row | `max-lg:gap-1` |

At 375, 800 and 1440 px, `bun run smoke` compares the tap areas of visible links, buttons, fields, `<summary>` elements, tabs, checkboxes, radios, switches and menu items, and reports each pair that overlaps as `tap-overlap`. It doesn't compare the options in the open menu of a `Select` or `ModelPicker`: check those yourself. It skips a control with `aria-hidden="true"`, such as the hidden field of a `Select`. It also skips a pair when one is inside the other, or when one is in a fixed or sticky element that the other is outside of. It doesn't measure the distances in the table: check those yourself.

**Text links:** the link's place in the text decides its height.

- **Inside a sentence** that isn't complete without it, such as “Spend limits don't count them; set pricing or add a token or request limit”, write a plain link without a `HitArea`. It keeps the height of its line, because a larger tap area would cover the lines around it. Never put such a link on another control or its tap area, such as a [switch row](#settings-rows).
- **Any other text link**, such as one after a finished sentence or a list of facts (“Get token →”) or one that follows no text, is a **`LinkBelow`**. It stands on its own line and is at least `--ui-target` high and wide. The rest of its line does nothing. After a text, it stands below it and starts level with it: put it right after the text in the same block, such as a paragraph or a field's `hint`, not in a flex row, where it would stand beside the text.
- **What `LinkBelow` takes:** `href` and the link's text as `children`. `newTab` opens it in a new tab. Without it, Next's router opens the page. `tone` is `accent` (the default, underlined) or `quiet` (small and subdued), the look of a [switch row's link](#settings-rows). It takes no `className`.

**`HitArea`** gives the same tap area to any other small element that a page draws itself, such as a chip, or a value that is itself a link. Put it directly inside that element and make the element `relative`. The controls in `src/ui` bring their own.

**Marks too close together** for a tap area each, such as the dots on a timeline or the pieces of a bar, share one. Quota's `AccountsTarget.tsx` does this for its reset timeline and limit bars:

- **Target:** the whole strip or bar is one button, at least `--ui-target` high and wide. The marks are drawn inside it and don't take a press of their own. On a page, it is a raw `<button>`, which counts against the file's allowance in the [Lint rules](#lint-rules).
- **Press:** it opens a [`Popover`](#menus) with a `MenuItem` for each thing the marks stand for, including those that share a mark: on the timeline, one for each reset. When all of them would open the same item, such as resets of one account, the press opens it at once, without a list.
- **While the list is open:** its rows keep their order and number, so a refresh doesn't move one under a finger. In Quota, `heldAccounts.ts` holds back new data until the list closes.
- **After a pick:** when the opened item replaces the content that held the button, move focus to the item's heading, as `useAccountOpening.ts` does.

### Fields

- **`Field`** wraps one `Input`, `Textarea` or `Select` and takes `label`, `hint` and `error`. The label sits inside the box and rises on focus or once there is a value. On a `Select` it rests only while nothing is chosen and a `placeholder` is set. Around another control, such as `Segmented`, it stays above.
- **Label above:** `labelAbove` puts the label above the box and makes the field S instead of M. Use it when the field stands beside a button, a search or a `Segmented`, so that both are equally high. In a row of fields, set it on all of them or on none.
- **Errors:** pass the message as `error`. It takes the hint's place. On an `Input`, `Textarea` or `Select`, it also marks the control invalid and becomes its description for screen readers. Any other control only shows the message below it.
- **Placeholders:** in a `Field` with its label inside, a placeholder shows only during focus. Put anything the reader needs beforehand in `hint`.
- **`Input`** and **`Textarea`** take `mono` for keys, URLs and code. On these and `SearchInput`, `className` styles the box around the control, while `ref` and the other props go to the control itself.
- **`Select`** opens the shared menu. Pass `<option>` and `<optgroup>` children, `value` and `onChange`; it takes no `defaultValue`. For no choice yet, pass `value=""` and a `placeholder`. Without options, it shows "Nothing to choose yet" and can't be opened. Pass `loading` until the options are there: it shows "Loading options". Pass `busy` while a pick is being saved: it keeps showing the option in `value` and keeps keyboard focus. In both, the arrow turns into a spinner and the menu can't be opened.
- **`Select`'s parts:** `className` styles the box. The reader uses a button, which gets `id`, `title` and the `aria-*` props. `ref` points to a hidden native `<select>` beside it, which holds the value, sends it with a form under `name` and fires `onChange`.
- **`SearchInput`** stands alone, without a `Field`. It needs `value` (a string) and `onChange`, which also runs when the reader clears it. Write the `placeholder` as its name ("Search providers"): it is the accessible name unless you pass `aria-label`. Escape clears a filled search and blurs an empty one. In a dialog, Escape clears the search before it closes the dialog.
- **Search shortcut:** `shortcut="/"` shows the key from `md` up and announces it at every width, but doesn't bind it. Pass the same ref to `SearchInput` and to `useListKeyboard` as `searchRef` to make `/` focus the search.
- **`ValueField`**: a value the reader copies but doesn't type, such as a key, URL or command. Pass it as a string in `children`. It stays on one line, shortened with an ellipsis and whole in the tooltip. `wrap` breaks it over as many lines as it needs instead.
- **A `ValueField`'s `buttons`**: XS buttons at its end, the `CopyButton` last. The field sets the distance between them. A `CopyButton` copies its own `value`, so pass it the whole value even when the field shows a masked one.
- **No value to show**: `ValueFieldMessage` puts words in the same box, such as why there is no key. `tone="danger"` is for a failure. While the value loads, show a `ValueFieldSkeleton`.
- **Values without a `ValueField`**: in a row of a list of items, such as models or profiles, and in a compact group of names and values, such as the URLs an identity provider needs, write the value as plain text with an XS `CopyButton` after it. Use a `ValueField` for a value on a line of its own, in a form row beside its label or in a numbered step.

### Shared states

`src/ui/states.css` gives controls their hover, focus, pressed, disabled and busy looks. `globals.css` imports it once. To give a new control in `src/ui` these states:

1. Add `ui-control` to the interactive element. Hover, focus and press then lay a layer of its text colour over it, and keyboard focus draws the ring in `--accent`. On an inverse surface, add `ui-on-inverse` to the control or the surface for the `--inverse-accent` ring.
2. Add `ui-press-shape` if its corners tighten on press, with the radii in `--ui-rest-radius` and `--ui-press-radius`.
3. Set `--ui-layer-inset` to move the edge of the layer and ring together. To change the ring alone, set `--ui-outline-inset` for its edge and `--ui-outline-radius` for its corners. Without them, the ring keeps the layer's inset and the control's corners. A control needs `--ui-outline-inset` when it fills a container that clips its overflow, as the rows of Usage's request list do: the ring is drawn outside its edge, so the container would cut it off. An inset of at least `--focus-offset` plus `--focus-width` keeps the whole ring inside the control. Add `--ui-outline-radius` when the container's rounded corners would still cut the ring's.
4. Disable it with `disabled`, `aria-disabled="true"`, or a disabled `input`, `select`, `textarea` or `button` as a direct child. The whole control fades. For the split look (container and content faded separately), also add `ui-disabled-contained`, `ui-disabled-outlined` or `ui-disabled-text`.
5. For a busy state, set `aria-busy="true"` on the control and pair `ui-busy-content` with `ui-busy-indicator` inside a positioned container (either the control itself or a `relative` slot inside it, such as `Button`'s trailing icon or chip). Only `ui-busy-content` fades out while keeping its width, and `ui-busy-indicator` fades in over it; anything outside that slot stays visible. On a box around the control, such as a `Select`'s, set `data-busy` instead; the control inside keeps `aria-busy`.
6. Wrap its `onClick` and `onPointerDown` in `guardActivation`, and its `onKeyDown` in `guardKeyActivation`, from `@/ui/activation`. A busy or `aria-disabled` control then ignores pointer, Enter and Space.

`ui-no-state-layer` and `ui-no-focus-ring` turn off the layer or the ring: `Switch` and `Checkbox` draw their own halo instead of the layer, and fields draw an edge instead of the ring. `data-hover`, `data-focus` and `data-pressed` show a state without input, such as on the highlighted option in a `Select` or `ModelPicker`, or on a drag handle while its item moves. Under `prefers-reduced-motion: reduce`, the state changes are instant.

## Content and feedback

See the [catalogue](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md#content-and-feedback) for how each component looks. For `StatusDot`, `StatusLabel` and `RunningLine`, see [Status](#status).

### Panels and headings

- **`Panel`**: the plain surface. `interactive` adds the [shared states](#shared-states)' looks, but no role or keyboard handling.
- **`LinkedPanel`**: a panel that is one link, with a chevron at the far edge. It takes the props of Next's `Link`. Don't put other links or buttons inside.
- **`ExpandablePanel`**: `title` is the header button that opens and closes the body. It starts closed unless you pass `defaultOpen`. The closed body stays mounted but can't be focused.
- **`SectionTitle`**: `title`, with an optional `icon`, `count` and `action`. `tone="danger"` colours the heading for “Needs attention”.
- **`Eyebrow`**: a small, subdued label above a figure or a group, such as “Requests / min” over a chart in a panel. It isn't a heading, so use `SectionTitle` to title a section.

### Facts and figures

- **`Tag`**: a compact fact. `tone` is `neutral` (the default), `accent`, `success`, `warning`, `danger`, `info`, `paused` or `solid-danger`. `mono` is for codes and numbers. Pass a short, fixed text as `children`.
- **`Tag` with a `name`**: for text that can be too long for its place, such as a model id or a key's name, pass `name` instead of `children`. The tag then shortens it with an ellipsis and shows it whole in the tooltip. Only a tag with a `name` takes `icon`, shown before it, and `remove`.
- **`Tag` with a ×**: pass `remove` when the reader can take the item off, such as a model a key may call. Its `label` names the action and the item (“Remove gpt-4o”) and its `onClick` removes it. The tag keeps room for the tap area of its ×, so wrapped rows need no gap between them.
- **`StatGrid`** and **`InlineStat`**: pass `null` for a value you don't have, which shows a dash, and `0` only for a measured zero. `tone="danger"` colours a value only when it is above zero. An `InlineStat` with a `tone` and a value also gets a dot: red for `danger` above zero, otherwise green. Give each `StatGrid` cell at least 152px, which fits six digits; a narrower cell can cut its value. `compactOnMobile` is for drawers and narrow panels: below `md` it tightens the cells, shrinks the value and its `sub` line, and ends either with an ellipsis when it is too long.
- **`ProgressBar`**: how much of a limit is used. For work in progress, use [`RunningLine`](#status). For a budget, use `BudgetBar` from `src/ui/budget/BudgetBar.tsx`, which picks the limit, tone and word. Render a bar only when there is a limit above zero.
- **What a `ProgressBar` takes**: `label` names the limit. `ratio` is the share used, where 1 is the limit: pass it unrounded and uncapped, because the bar writes the percentage itself. Pass a `tone` (`success`, `warning` or `danger`) and the `word` that goes with it from the [catalogue](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md#progressbar). `value` shows a text, such as the amounts, in place of the percentage. When a page has several bars with the same label, pass `spokenSubject`, such as the key's name: only screen readers hear it, before the label. The bar announces a move to a worse tone, so don't wrap it in a live region.
- **`Sentence`**: a line with numbers or bold names in it, translated whole. Pass it as one string in `text`, such as `"<b>{count} {count|key|keys}</b> of {total}"` (the first word is for exactly 1), with the numbers in `values` and a renderer for each tag in `marks`, and add that exact string as a key to every file in `public/i18n/literals/`; a language without it shows the line in English.
- **`ProviderLogo`**: `size="row"` is the circle for list rows and cards, 40px at every width, and `size="tile"` the larger rounded tile for detail headers. Pass a number of pixels for a mark inside a line of text (22 by default). Set the image with `src`, or with `providerId` for the bundled icon; `src` wins when both are set. For a custom OpenAI-compatible provider, pass its current `apiType` beside `providerId`; without it, the icon shows the type the provider was created with. `name` is the alternative text, and its first letter replaces a missing or failed image.
- **Dark logos:** in dark, the bundled icons listed in `DARK_MARKS_ON_CLEAR_GROUND` (`ProviderLogo.tsx`) get a light backing at every size. Add a new icon from `public/providers/` when at least 40% of its square is clear and at least two thirds of its mark has less than 3:1 contrast with the dark `--surface`. `tests/unit/provider-logo.browser.test.js` fails when the list and the icons disagree. Custom icons never get the backing.
- **`CodeBlock`**: a panel of its own. Pass `inset` when it sits inside another panel, a dialog or a drawer. `text` is the code and `copy` the string its copy button copies. `wrap` breaks long lines instead of scrolling. Screen readers hear `label`, or `title` when that is a string.

### Notes and empty states

- **`Note`**: a sentence in `tone` `neutral`, `success`, `warning`, `info` or `danger`, with an optional `action`. `onDismiss` adds the Dismiss button. It announces itself, as an alert for `danger` and a status otherwise, so don't wrap it in another live region.
- **A `Note`'s `action`**: pass only the button. The note places it by itself: beside the text while that leaves the text at least half the width it has without the button, otherwise below the text at its end edge. Dismiss stays beside the text.
- **Closing a `Note`**: keep it mounted and set `open={false}`. The note fades out while its space closes with the shared motion, so what is below moves up without a jump. A note removed from the page outright, as with `{error && <Note>}`, skips this and goes at once.
- **`ResultNote`**: the `Note` for the outcome of an action. Keep a `Result` (`tone` and `text`) or `null` in state and pass it as `result`. Setting it to `null` closes the note as `open={false}` does, with its last words. Keep the `ResultNote` itself mounted, or it goes at once too. `onGone` is called once a closed note has gone. Use it for what must wait until then, such as “Unsaved changes” in `Sso.tsx`, which takes the note's place. It takes `onDismiss` but no `action`; for an outcome that needs a button, use `Note`.
- **Space around a note that closes**: in a flex column, a `gap` closes with the note. In a grid, even one with a single column, or in a wrapping row, a `gap` between lines can't shrink with the note and goes in a jump at the end. There, set only the column gap and give the children margins, such as `gap-x-2 *:my-1` in place of `gap-2`. The margins also add space above the first line and below the last, so take that off the container's padding or margin.
- **`EmptyState`**: pass a `variant` when the message stands in for the whole content of a page or pane: `empty`, `filtered` (a filter hides everything) or `failed` (nothing could load). Each needs a `title` and picks its own icon unless you pass `icon`. `children` is the line below and `action` the button. Leave `variant` out for a short message in a section that has its own heading. That form is a dashed box with the message as `children` and no title. It takes `action` too, and shows an icon only if you pass `icon`.
- **`ListMessage`**: one line in place of a list's rows when the list is empty for any reason but a search, such as “No providers in use yet.” Pass the sentence as `children`.
- **`NoMatches`**: the `ListMessage` for a search that finds nothing. It writes the sentence itself: pass only the search text as `query`, which the line quotes.
- **`SettingRowSkeleton`** and **`ListSkeleton`**: placeholders for [settings rows](#settings-rows) and [workbench lists](#workbench-list--detail).

Under `prefers-reduced-motion: reduce`, panels and the space of notes open and close instantly, and notes, empty states and tag colours change without a fade.

## Overlays

See the [catalogue](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md#overlays) for how each one looks and moves.

| To | Use |
| --- | --- |
| offer actions or choices from a button | `Popover` with `MenuItem`s |
| pick one value in a form | [`Select`](#fields) |
| show a form or details | `Dialog` |
| show details beside a page that stays usable | [`StandingPanel`](#standing-panel) |
| ask before an action, above all a destructive one | `ConfirmDialog` |
| pick a model | [`ModelPicker`](#model-picker) |
| report an outcome the reader can miss | a [toast](#toasts) |
| report an outcome that must stay on the page | [`ResultNote` or `Note`](#notes-and-empty-states) |
| name an icon-only button | `IconButton`, which shows its `label` as a tooltip |

The overlay opened last is on top. Escape closes only that one, and a press outside a menu opened from a dialog closes only the menu. Closing a dialog or menu returns focus to the control that opened it; a [standing panel](#standing-panel) follows its own rule. When a delete removes that control with the open item, focus goes to the workbench list only if the page follows [Focus after a delete](#workbench-list--detail). Under `prefers-reduced-motion: reduce`, overlays open and close instantly.

### Dialogs

- **`Dialog`**: keep `open` in state and clear it in `onClose`, which the ×, Escape and a press on the scrim call. It needs a `title` and takes a `description`, `children` and a `footer`. `size` is `sm`, `md` (the default), `lg` or `xl`. Below `md` every size is a bottom sheet.
- **Title row:** `headerControls` puts controls before the ×. `showClose={false}` leaves the × out. Escape and the scrim still close the dialog, but give the reader another visible way to close it.
- **Toolbar:** `toolbar` stays in view under the title while the body scrolls. Put a search field or filters there, not in a `sticky` element in the body. The dialog adds no padding around it, so bring your own.
- **Scrolling:** the body [fades out](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md#dialog-confirmdialog-sheet-drawer) under the title or toolbar and above the footer by itself, and a control that gets focus scrolls clear of the fades. Add nothing for either.
- **Body attributes:** `bodyProps` passes `ref`, `role`, `aria-label` and `tabIndex` to the scrolling part. When long content has no controls, pass `tabIndex: 0`, `role: "group"` and an `aria-label`, so it is a named Tab stop that the arrow keys scroll.
- **Height:** when its content changes height, a bottom sheet moves to the new height by itself, so don't animate it. It changes at once while the reader types in a field, when the window is resized and under `prefers-reduced-motion: reduce`. From `md` up, a dialog always changes at once.
- **Footer:** put the `ghost` button that dismisses first and the `primary` or `danger` one that commits last.
- **Lock:** pass `dismissible={false}` while a request runs. Escape and the scrim then do nothing and the × is disabled. Disable your own footer buttons yourself.
- **Mounted only while open:** if you render `{editing && <Dialog open … />}`, also pass a fixed `identity`, such as `"combo-name"`, that no other dialog uses. A dialog reopened while it is closing then continues from where it is.
- **First focus:** with a mouse, focus goes to the first text field in the body, or to the first control there if it has no text field. If the body has no controls, focus goes to the dialog itself, not to the × or a footer button. On touch it goes to the dialog itself, so the keyboard stays closed. Mark another control, such as a search field in `toolbar`, with `data-autofocus` to change this; on touch, a marked text field is ignored. Don't use `autoFocus`.
- **`ConfirmDialog`**: pass `title`, `message`, `onConfirm` and `onClose`. `confirmText` and `confirmIcon` set the commit button, and `variant` is `danger` (the default) or `primary`. It has no ×, and focus starts on Cancel. Confirming doesn't close it: set `loading` while the request runs, which locks it, then clear `open`. When it deletes the open item of a workbench, clear `open` before `selected` or in the same update, and follow [Focus after a delete](#workbench-list--detail), so that focus goes to the list. It takes no `identity`, so keep it mounted and switch `open`; otherwise a reopen starts the opening motion from the beginning.

### Standing panel

From `md`, `StandingPanel` stands at the end edge below the top bar, whose height is `--top-bar-height` in `globals.css`. The page stays usable: Tab can leave the panel, a press outside keeps it open, and the [workbench keys](#workbench-list--detail) except Escape work while focus is on the page. Escape calls the panel's `onClose` and never reaches the workbench keys. Below `md` it is a modal bottom sheet. The request details on Usage (`RequestDrawer.tsx`) use it.

- **Opening:** it has no `open`, so mount it while there is something to show. Pass `title`, `onClose` and a fixed `identity`, as on a [`Dialog`](#dialogs). Its × is built in.
- **Parts:** `toolbar` stays in view above the scrolling `children`. The panel adds the padding around it and the line under it. `children` scroll and fade as in a [`Dialog`](#dialogs). The scrolling part is a Tab stop named after `title`. `footer` shows only from `md`, so put nothing there that a phone needs.
- **Room on the page:** the panel covers the end of the page, so make room for content the reader still needs. `LiveTraffic.tsx` measures how much of the feed the panel covers and adds 16px. From `lg` it pads the whole feed by that much. From `md` to `lg` it pads only the table inside its sideways scroll, so the reader can scroll the end of each row out from under the panel.
- **Focus:** pass `surfaceRef` and `bodyRef`, refs to the panel and its scrolling part. Opening focuses the panel. When the reader picks another item on the page, swap the content and call `surfaceRef.current?.focus()`. On close, focus goes to the element `findReturnTarget` returns, or to whatever had it before the panel opened if that is `null`. From `md`, focus that is already on the page stays there.

### Model picker

`ModelPicker` draws the button with the current model and the dialog it opens. Pass `groups`, `value` (a model id or `null`) and `onChange`. `title` names the dialog and `placeholder` fills the button while nothing is chosen. The picker has no loading or error state: pass `disabled` until the models are there, and show a failed load in a `Note` on the page. For multiple combo steps, see `ModelSelectModal` in `ComboDetail.tsx`.

- **Groups:** one per provider, in the order to show them, with `providerId`, `providerName` and `models`. For a custom provider, add its current `apiType`, as on [`ProviderLogo`](#facts-and-figures). A model has an `id` and a `name`. Its `detail`, such as the id sent upstream, shows below when it differs from the name, and `note` adds a caution.
- **Recent:** `recent` takes model ids, newest first. The first five that are in `groups` lead the list until the reader searches. Keep the ids in the page and add each pick with `pushRecent` from `@/ui`.
- **Search:** each word must occur in the model's name, id or `detail`, or in the provider's name. A provider shows at most 50 models at once, and the reader types to reach the rest.
- **Keys:** in the search field, ↑, ↓, Home and End move the highlight and Enter picks the highlighted model. The list is a Tab stop between the search field and Cancel, where the arrow keys scroll it.
- **Closing:** a pick calls `onChange` and closes the dialog, even on the current model. Cancel in the footer, Escape and the scrim keep the choice. There is no ×.

### Menus

- **`Popover`**: pass `open`, `onClose` and `anchorRef`, a ref to the button that toggles it. It names the menu after that button and sets the button's `aria-haspopup` and `aria-expanded`. `side` is `bottom-end` (the default), `bottom-start` or `end`; a bottom menu opens above when it fits better there. Set a width with `className`. Screen readers hear a menu, so put forms in a `Dialog`.
- **`MenuItem`**: `icon`, the label as `children`, and `onClick` or `href` (with `external` for a new tab). A label that is too long ends in an ellipsis; `wrap` breaks it over as many lines as it needs, for names that may differ only at the end. `detail` adds a line below, `trailing` puts something at the end of the row, such as a time, `danger` colours the item as destructive, and `disabled` blocks it but leaves it in the arrow-key order. Pass `checked` as `true` or `false` for an item that can be ticked.
- **Keys:** `Popover` adds these to the trigger and the menu. ↓ on the trigger opens the menu on its first item and ↑ on its last, by clicking the trigger, so open the menu in its `onClick`. Keep `Popover` mounted and switch `open`: while it is unmounted, the arrows do nothing. Tab closes the menu and moves on from the trigger, inside the dialog if the menu was opened from one.
- **Closing:** picking an item doesn't close the menu. Close it in the item's `onClick`, before you open a dialog from there.
- **Groups:** `MenuLabel` heads a group and `MenuSeparator` divides two.

### Toasts

Call `useNotificationStore.getState()` from `@/store/notificationStore`, then `success`, `info`, `warning` or `error` with a message and an optional title. `AppFrame` shows the toasts, so they appear only on pages under `src/app/(dashboard)`.

A toast leaves after `--motion-snackbar-timeout`, an error after twice that. It stays while hovered or focused, and the full time starts again once both the pointer and focus have left. Three show at once and later ones wait. Toasts take no action button and sit above every dialog. Pressing one leaves the overlays below it open.

### Adding an overlay

An overlay is a modal, a menu or a standing panel. For a standing panel, use [`StandingPanel`](#standing-panel). Build any other in `src/ui` on the shared layer, as `Popover.tsx` does:

1. Portal a `fixed z-[100]` root into `document.body`, from a component mounted only while the overlay is open. The root is the surface itself or, for a modal, the element that holds the scrim and the surface. Give the surface `tabIndex={-1}`. For the rows of a listbox, use `ListboxOption` from `OptionRow.tsx`, which has the look of a `MenuItem`. Pass it `checked`, an optional `detail` for a line below, and `highlight` as `"focus"` or `"hover"` on the highlighted row: the row shows no hover by itself. `listboxHighlight.ts` picks between the two and keeps the row in view.
2. Call `useOverlay(surfaceRef, onClose, triggerRef, tab, findReturnTarget)` for the stacking order, Escape, Tab and focus return. `tab` is `"stays inside"` (the default: Tab goes round the surface's controls), `"closes and moves on"` (for menus: Tab calls `onClose` and moves on from the trigger) or `"leaves it open"` (Tab may leave the surface, which stays open, and closing it leaves focus that is already on the page there). Without `triggerRef`, focus returns to whatever had it when `useOverlay`'s effect ran. The optional `findReturnTarget` runs on close and names another element to return to; `null` keeps the usual one. Move focus into the surface in a `useEffect` declared after this call: an earlier one makes the overlay record itself as the place to return to. A listbox never takes focus: it stays on the trigger, as in `SelectMenu.tsx`, or in the search field, as in `ModelPicker.tsx`, and that control names the highlighted row in `aria-activedescendant`. Inside the overlay, put `data-owns-escape` on a control that handles Escape itself.
3. Handle presses outside and the page's keys:
   - **Modal:** set `aria-modal="true"` on the surface, which stops the page scrolling and pauses the workbench keys. Draw a scrim behind the surface with an `onClick` that closes the overlay unless it is locked, and make the `onClose` you pass to `useOverlay` respect the lock too. In `Dialog.tsx`, `ModalSurface` checks the lock for both and `OverlaySurface` draws the scrim.
   - **Menu:** call `usePressOutside(surfaceRef, onClose, triggerRef)`. The press also acts on what it hits, unless the menu was opened over a modal. Give the surface an `onKeyDown` that calls `e.stopPropagation()`, as `Popover` does. Otherwise the [workbench keys](#workbench-list--detail) also act behind it: j, k and the arrow keys move the selection, `/` focuses the search and Enter calls `onEnter` for the selected row.
4. To place it beside a control, call `useAnchoredPlacement(surfaceRef, anchorRef, placement)`. `placement` is `bottom-start`, `bottom-end`, `bottom-center`, `end` or `end-center`. To size the surface, use the variables it sets on it: `--anchor-width`, the control's width, and, with a `bottom-*` placement, `--anchor-room`, the height free on the surface's side of the control.
5. Call `useClosingMotion(rootRef, identity)`, with a string or the trigger's ref as `identity`. It keeps the closed overlay on the page, inert, until its motion ends. Put `data-overlay-part` on each element that moves.
6. Animate `opacity`, `scale`, `translate` or `transform` with `--motion-*` tokens, in a stylesheet that `globals.css` imports after `overlay.css`. Put the opening animation under `prefers-reduced-motion: no-preference` and the closing one under `[data-closing]`. Without a closing animation, the parts fade out.
7. Export it from `src/ui/index.ts` and add its [smoke state](../REVIEW.md#4-tests-and-ci).

## Status

One vocabulary for everything with health (`src/ui/status.ts`):

Sort with `STATUS_ORDER`. Group `error` (not routing) and `degraded` (some accounts failing, still routing) under “Needs attention”.

Then list `pending` (checking, or work in flight), `ok` (working), `ready` (works without setup), `paused` (user turned it off) and `none` (not configured).

- **`StatusDot`** draws the mark alone, so put words beside it. Every dot sits on its soft halo except `none`, a hollow ring.
- **`StatusLabel`** draws the dot with the status's own word, or with your `label`.
- **`RunningLine`** draws the `pending` dot with a `verb` in the accent colour and the rest of the sentence as `children`.

See the [catalogue](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md#statusdot-statuslabel-runningline) for the colours.

## Right-to-left languages

In Arabic, Hebrew, Persian and Urdu, `<html>` has `dir="rtl"` and every page is mirrored: start is the right side and end the left.

- **Sides:** write start and end instead of left and right: `ms-`, `pe-`, `start-`, `text-end`, `border-s` or `rounded-e`, and `insetInlineStart` or `paddingInlineEnd` in inline styles. Use `ltr:` and `rtl:` only where no such class exists.
- **Icons:** `Icon` mirrors the arrows and chevrons listed in `ALONG_READING_DIRECTION` (`Icon.tsx`). Other icons, and a `material-symbols-outlined` span without `Icon`, stay as they are.
- **Arrows in text:** type `→`. Between inline pieces, as in `<b>Settings</b> → <b>Reset</b>`, or at the start or end of a text, it turns to `←` when any piece of its chain is translated. An arrow inside one text doesn't turn: in the `ar`, `he`, `fa` and `ur` files in `public/i18n/literals/`, write `←` for it. A chain of only untranslated words keeps `→`, and so does an arrow under `data-i18n-skip`. A mono element, `<bdi>` or inline block is not a piece: an arrow beside one chains to the next text past it, so put values joined by an arrow in one element, as **Values** says. A label that names the parts of a left-to-right value keeps `→`, even when its words are translated, if you write it as `<bdi dir="ltr"><bdi>In</bdi> → <bdi>out</bdi></bdi>`.
- **Code:** `code`, `pre`, `kbd`, `font-mono` and `text-code` read from left to right by themselves. Put `font-mono` on the text, not on a row with buttons, or the row doesn't mirror. Give a multi-line field for code, keys or URLs `mono` or `dir="ltr"`.
- **Values:** outside mono text, wrap a model name, key, URL or number with its sign or unit in `<bdi dir="ltr">`. Values joined by an arrow or a sign share one element, mono or not, as in `<code>openai → claude</code>` or `<bdi dir="ltr">openai → claude</bdi>`: in separate ones beside translated text, they line up from the right and the arrow can turn. On an element with `dir="ltr"` or a mono class, `ms-` and `start-` count from the left, so put them on its parent.
- **Text people or models write:** `running-text` gives each paragraph the direction of its own language.
- **Direction in code:** to compute a position or read ← and →, call `isRightToLeft(element)` from `@/ui/direction`. To render by direction on a dashboard page, use `useRightToLeft()` from `src/app/(dashboard)/dashboard/useRightToLeft.ts`, which follows a language change. Don't derive a side from the locale.

## App frame (`src/ui/frame/`)

```
┌────┬──────────────────────────────────────────────┐
│rail│ Title   [page KPI strip…]           [actions] │ ← TopBar (--top-bar-height)
│    ├──────────────────────────────────────────────┤
│ E  │                                              │
│ ▣  │   page content                               │
│ ▣  │   (padded, max-w-7xl — or full-bleed panes)  │
│ …  │                                              │
│ ☾ ⚙│                                              │
└────┴──────────────────────────────────────────────┘
```

- **Rail** (`Rail.tsx`, md+): logo, navigation groups, theme toggle and account menu. Look in the menu for the version and available updates. A pill marks the current page's entry and slides when the reader moves to another entry in the navigation groups. On Settings, the account button has its own pill, which appears without a slide.
- **Drawer** (`MobileNav.tsx`, below `md`): the top bar's menu button opens the labeled navigation, with Settings, the theme toggle and Log out at the end. Following a link, Close, Escape or a press on the scrim closes it.
- **TopBar**: title from `pageMeta.ts` (or breadcrumbs). Pages add to it with portals:
  ```jsx
  <TopBarContent><InlineStat value={10} label="live" /></TopBarContent>
  <TopBarActions><Button icon="monitor_heart" phoneIcon>Health check</Button></TopBarActions>
  ```
  `TopBarContent` shows from `md` up. Show each figure whole or leave it out: the bar cuts off what doesn't fit, without an ellipsis. When the figures don't all fit beside the page's actions at 768px, leave some out below `lg`: wrap each in `<span className="hidden lg:contents">`, as `ProvidersWorkbench.tsx` does with two of its figures. Show those figures on the page too. Never leave out the stream indicator at the end of the strip, the `StatusDot` with “Live” or “Reconnecting”.

  Give a button in `TopBarActions` [`phoneIcon`](#controls) when its label would cut the page's name below `sm`. Check every state of the page, including buttons that appear only with unsaved changes or a selection.
- **Content**: padded & centered by default. Workbench pages that own their panes are listed in `isFullBleed` (`nav.ts`).
- New nav entries go in `nav.ts`; new page titles in `pageMeta.ts`.
- **Page change:** the frame moves the page, so add no entrance of your own. A page further down the rail comes from below, one further up from above, and Settings counts as last. To or from a page outside the rail, the page only fades in, and within one rail entry the page itself doesn't move. The top bar title fades whenever it changes. Under `prefers-reduced-motion: reduce`, the page, title, pill, drawer and workbench detail change instantly.

## Patterns

### Page layout
- **Workbench pages** (list → detail) are full-bleed: add the route to `isFullBleed` in `nav.ts` and own both panes.
- **Single-pane pages** use the padded frame with a title and one-sentence introduction. Keep settings forms at `max-w-3xl` and dashboards and tools at the frame's `max-w-7xl`.

### Workbench (list → detail)
- **Panes:** [WorkbenchList and WorkbenchDetail](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md#workbenchlist-workbenchdetail). Pass the page's title to `WorkbenchList` as `label`, which is required and names the list for screen readers. Put “Needs attention” first in the list.
- **Rows:** give each selectable `ListRow` an `id` and set `active` on the selected one. Pass the same id to `WorkbenchList` as `selected`: the list scrolls to that row, and the detail moves in row order. `disabled` fades a row and blocks it. A row is at least 56px high at every width. `tone="danger"` on a `ListGroup` colours its heading. A group without rows shows nothing.
- **Width of the detail:** to put things side by side in a `WorkbenchDetail`, or to show more in a row, use the variant `wide-pane:`, not `sm:` or `md:`. It applies while the pane is at least 600px wide. `sm:` and `md:` follow the window, but beside the list the pane is much narrower: 414px in a window of 800px, where both already apply. The padding around the content and the type sizes do follow the window. Outside a `WorkbenchDetail`, and in a dialog opened from one, `wide-pane:` never applies.
  - Write the narrow layout without a variant and the wide one with it. `ComboSetting.tsx` shows the usual shape: the title and hint stand above the control, and beside it from `wide-pane:`.
  - For a further step on a large window, combine the two, as `xl:wide-pane:grid-cols-3` does for the cards in `ProviderOverview.tsx`.
  - Check the page in a window of 800px too.
- **Names in the detail:** a name beside other elements keeps at least 96px before it ends in an ellipsis. When it would get less, move something beside it to the line below. In a `flex flex-wrap` row, `max-w-max grow basis-24 truncate` on the name does this, as in `ProviderOverview.tsx`. For a fixed second line, use a grid that turns into one row with `wide-pane:flex`, as `MediaComboDetail.tsx` does. Make the name's column `minmax(0,1fr)`, so the name can shrink and truncate inside the grid.
- **List motion:** `WorkbenchList` animates its rows, group headings, `ListAddRow` and empty line by itself, so add no motion of your own. In view, new ones fade in, removed ones fade out, and the rest slide to their new place, or fade when it is further away than the list is high. None of this plays while `loading` is true or when it ends; the [skeleton](#live-data) has its own fade. Under `prefers-reduced-motion: reduce`, every change is instant. For this to work:
  - Make each row's `id` unique in the list and keep it the same when the row moves or changes group. The row then slides there and keeps its focus and its [flash](#live-data). A row with a changed `id` counts as a new one.
  - Give each `ListGroup` in a mapped list a `key` that stays the same while it is the same group. Otherwise its heading fades out and in.
  - Put rows directly in a `ListGroup`, and groups, `ListAddRow` and the empty line directly in `WorkbenchList`. Fragments are fine, but any other element around them moves and fades as one, and changes inside it are instant.
  - To hide any of these, leave it out of the render. Hidden with CSS, it disappears without a fade.
- **Creating items:** pair a secondary “New” beside search with a `ListAddRow`, an M `AddButton`. Put it after the last `ListGroup` of what it adds, never inside the group. Show it on an empty list and hide it during a search. Disable both when creation is unavailable. Omit both for read-only lists.
- **The browser's Back:** with an item open, Back shows the list, and Back again the page before it. Moving to another item adds no step. An item closed in the page isn't in the history behind the list. An item opened by a link from another page goes Back to that page.
  - Keep the open item in the address and change it only with the functions that `useWorkbenchHistory(detailParams)` from `@/ui` returns: `goTo(address)` and, [after a delete](#workbench-list--detail), `closeDeleted(detailParam, id)`. `goTo` opens, changes and closes the item, and decides whether to add a history entry, replace the current one or go back to the list. Don't call `router.push` or `router.replace` for this.
  - `detailParams` names the query parameters that stand for an open item, with `view` if the page has a `WorkbenchOverviewRow`, such as `["combo", "view"]`. Define it as a constant outside the component.
  - To close the item, pass the address without these parameters. Leave in what else the address holds, such as Quota's `range`.
  - A panel or link that opens an item in the same workbench goes through `goTo` too. On a `LinkedPanel`, keep the `href`, and in `onNavigate` call `preventDefault()` and then `goTo`, as `ProviderOverview.tsx` does through `onSelect`.
  - In a browser without the Navigation API, closing an item opened from the list leaves the list in the history twice, so Back shows it once more.
  - Playground is the exception: its open chat has no address, so Back leaves the page.
- **After a delete:** a finished delete closes the detail only if the deleted item is still open. If the reader has opened another item or the overview, gone back to the list or left the page while the delete was being sent, that stays as it is.
  - When the server confirms the delete, take the row out of the list and call `closeDeleted(detailParam, id)`, as `ProxyPoolsWorkbench.tsx` does with `closeDeleted("pool", current.id)`. `detailParam` is the query parameter that names the item and `id` its value there, which in Combos is the combo's name. `closeDeleted` checks whether the item is open and closes it. Don't call `goTo` for this: it would close whatever is open.
  - A page that deletes without waiting for an answer, as Request Pipelines does, closes the item with `goTo` at once.
- **Focus after a delete:** when the deleted item is still open, its row must leave the list and `selected` become `null` in the same update. When focus is lost with the detail, `WorkbenchList` then moves it to the first enabled row with an `id`, or to the list itself when there is none. If either change renders before the other, focus is lost. Focus the reader has moved elsewhere on the page stays there. `closeDeleted` and `goTo` can change the address after the list has changed, so don't take `selected` from the address alone:
  - When the page removes the row itself, look the selected item up in the list and pass `selected={current?.id ?? null}`, as `ProxyPoolsWorkbench.tsx` does.
  - When the row goes only with a reload, keep the deleted ids in state and leave them out of both the list and `selected`, as `ProvidersWorkbench.tsx` does. This also works when the reload fails.
- **Loading:** name the page's loading condition once. Pass it to `WorkbenchList` as `loading`, which is required, and show a `ListSkeleton` while it is true. Render `WorkbenchOverviewRow` outside that condition, so the rows don't drop when the list loads.
- **Overview on mobile:** open the [overview](#overview) from `WorkbenchOverviewRow` at `?view=overview`, with `goTo`. Pass `detailOpen={!!sel || overview}` to both panes and only the selected item to the list as `selected`, as `ProvidersWorkbench.tsx` does. Closing the overview, or an item opened from it, clears `view` and shows the list.

- `useListKeyboard` takes row ids in display order. It ignores keys while a dialog is open, focus is in a menu, or an item of a sortable list anywhere on the page is lifted, by keyboard or pointer. Inside a field only Esc works: it blurs the field, or first clears a filled [`SearchInput`](#fields). `onEnter` is optional (Providers opens the full page).
- **Sortable lists:** `useListKeyboard` needs no option to notice a lifted item. Spread `attributes` and `listeners` from `useSortable` on the handle, a `Button`, as `StepRow` in `ComboDetail.tsx` does, and keep the default `role` and `roleDescription`: the hook looks for the ARIA attributes they set. Give each item an id that stays the same when it moves, not one made from its place in the list, or the handle loses focus after a drop. The key press that lifts an item still reaches the hook: on a page that passes `onEnter`, lifting with Enter also calls it.

### Kind switch
- Media Providers puts `KindSwitch`, a three-column radio grid for media kinds, above search.

### Overview
Every overview has a headline, in `font-display` on every page but Request Pipelines, and a short summary below it. What follows depends on the page:

- **Providers:** the summary is one sentence ("**10 providers** and **39 healthy accounts** in rotation · 2 need attention."). Then come a `StatGrid`, "Needs attention" when a provider does (danger-tinted panels with *Re-test* and *Inspect accounts*), and "Live" with the other providers in use.
- **Media Providers:** a line with the kind's icon, HTTP method and endpoint path sits above the headline. The rest follows the Providers order, with one button, *Inspect*, on each "Needs attention" panel and "Healthy" in place of "Live". Media kinds that have combos list them above "Healthy".
- **Proxy Pools:** once there is a pool, a `StatGrid`, then a list of the pools with checkboxes and bulk actions. Without one, an `EmptyState` with *Add proxy pool*.
- **Quota:** a reset timeline, then a capacity card per provider with a bar for each limit. The timeline and each bar open an account through a [shared tap area](#control-sizes), and a card's header opens the provider.
- **Request Pipelines:** a "What runs, for whom" table, then recipes to start from.
- **Combos and CLI Tools:** an `EmptyState` that says what the page is for.

### Sections
- For settings, follow [SettingsSection and SettingRow](https://github.com/dev-marzahn/elizabeth-design/blob/v100.2.0/docs/catalogue.md#settingssection-settingrow-settingrowskeleton).
- Use `SectionTitle` above free-form `Panel`s.
- Don't add a third heading style.

### Settings rows
A row is at least 56px high at every width.

**Switch rows:** for an on/off setting, pass `toggle={{ checked, onChange, disabled }}` to `SettingRow` instead of a `Switch` as its child. A click anywhere on the row flips it. `title` names the switch for screen readers and `hint` describes it. `disabled` is optional and fades the whole row. A switch row takes no `children` or `stack`. When the row needs another button or several switches, use `Switch` in `children`.

**A switch row's link:** pass `link={{ label, href }}`, such as for the source of a tool. It stands on its own line below the row and opens in a new tab. Don't put a link in `title` or `hint`: its tap area would lie on top of the switch's.

**Other rows:** the control sits beside the text and drops below it when there is no room. Pass `stack` to keep a wide control, such as a form, below the text at all widths. Show `SettingRowSkeleton` while loading, with `stack` if the row has it, and a [`ResultNote`](#notes-and-empty-states) with the result of an action.

### Rotating a secret
For any secret that dies the moment it is replaced and is shown only once:

1. A **secondary** trigger in a settings-style row, away from what the page is read for.
2. `ConfirmDialog` with `variant="danger"`. The message says the old secret stops at once and the new one is shown once. The dialog stays open with `loading` while the request runs.
3. A **one-time reveal**: a `Dialog` with `dismissible={false}`, the secret in a [`ValueField`](#fields) with `wrap` and a `CopyButton`, and one primary button that closes it.
4. Afterwards, a success `Note` under the row. It never shows the secret.
5. Distinguish rate limits, failed requests and rejected credentials. Say that the current secret still works only after checking it. Tell the reader where to get a replacement if the page can't issue one.

The key holder's page (`/customer`) is the reference:

- **Where:** the last section of the page, `SectionTitle` "Your key" (icon `key`) over a `Panel px-5` with one `SettingRow`: "Rotate key", hint "Get a new key and turn this one off at once. Do this if the key may have leaked.", and a **secondary** `Button` "Rotate key" (icon `autorenew`). Last, so it is found when looked for and never hit while reading usage. The button sits beside the text while the text keeps at least half the row's width, and drops below the hint when it can't.
- **Confirm:** `ConfirmDialog`, `variant="danger"`, title "Rotate this key?", message "Your current key stops working the moment you confirm. You get a new key, shown only once: put it in every tool that used the old one. Your usage and budget carry over.", confirm "Rotate key" (icon `autorenew`). It stays open with `loading` while the request runs.
- **Reveal:** a `Dialog` with `dismissible={false}` (Esc and scrim do nothing; the × is disabled), title "Your new key", description "Copy it now. It's shown only this once and can't be shown again." The body is a `ValueField` with `wrap`, so the whole key shows, and an XS `CopyButton` labelled "Copy new key", then `Note tone="warning"` "Your old key has stopped working. Replace it in every tool that uses it." The only way out is the primary "I've saved it" (icon `check`).
- **After:** the page keeps the new key in place of the old one for this tab's session (the same `sessionStorage` slot), so it stays signed in. Under the row, `Note tone="success"` "Rotated at `<time>`. This tab now uses the new key; the old one no longer works." `<time>` is when the rotation happened, formatted by the page's `utc()` helper (for example "9 Dec, 14:02 UTC"). The key itself is never shown again.
- **Errors** after the confirm dialog closes:
  - Rate-limited (429): `danger`, "Too many attempts. Try again in `<wait>`." It doesn't mention the current key, because the page doesn't check it here and the server can answer 429 before looking at it. `<wait>` comes from `Retry-After`: "1 minute" for up to 60 seconds, otherwise "`<n>` minutes" rounded up. The button stays disabled until the wait is over, and then the note goes too. If `Retry-After` is missing or not a whole number above zero, `<wait>` is "a moment" and the button stays enabled.
  - Failed (no answer, any other error status, or an answer without a key): the rotation may have happened without the new key reaching the page, so the page checks the current key once with the usage request. The button stays enabled in the first two cases:
    - Checked, and it works: `danger`, "Couldn't rotate the key. Nothing changed: your current key still works. Try again."
    - Not checked, because the usage request got no answer or an error other than 401: `danger`, "No new key reached this page, and your current key couldn't be checked, so it may no longer work. Wait a moment, then rotate the key again. If the current key no longer works, this page will say what to do."
    - Refused (401): the rejected case below.
  - Rejected (401): the current key no longer works, so the page signs out to the key form with the field error "This key no longer works. It may have been rotated in another tab or turned off. Enter your current key. If you don't have it, ask whoever gave you the key for a new one."

## Live data

- Follow a live feed instead of polling, with `followStream(url, subscribe, onDown?)` from `@/ui`, not your own `EventSource`. Usage, Providers and Console Log do.
  - `subscribe` gets each `EventSource` that `followStream` opens. Set `onopen`, `onmessage` or named events on it, but not `onerror`, which `followStream` uses.
  - `onDown` runs each time the stream drops or is refused.
  - Call the returned function when the page unmounts: it closes the stream and stops the retries.
- A changed row flashes: pass a primitive `version` (e.g. `` `${status}:${connected}/${total}` ``) to `ListRow`. Elsewhere, put `<LiveHighlight value={version} />` inside a `relative isolate` element; `flashOnMount` also flashes it on first render.
- Changing numbers count to their new value with `LiveNumber` (used by `StatGrid` / `InlineStat`).
- Work in flight gets `status="pending"` with words beside the dot (“Testing”, “Streaming”). [`RunningLine`](#status) draws the dot and the words together.
- A `Skeleton` fades in after `--motion-skeleton-delay`. Once it has started to show, it fades out when it unmounts (`useSkeletonExit`), unless the page's path has changed.
- Under `prefers-reduced-motion: reduce`, the flash, the status colour fade, the count and the skeleton fades are skipped.
- **Open streams:** limit every live feed with `src/lib/streamLimit.js`, as `/api/usage/stream`, `/api/providers/stream` and `/api/translator/console-logs/stream` do. `takeStreamPlace(feed)` allows 16 open streams per feed, counted across all browsers. It returns a function that frees the place, or `null` when none is left: then answer with `refuseStream()`, a 429. Free the place when the stream ends, and pass the same cleanup to `whenClientLeaves`.
- **Refused streams:** a browser reconnects a dropped `EventSource`, but not one that got a 429. `followStream` tries a refused stream again every 5 seconds until it opens. If a feed's events only say that something changed, load the data without waiting for the stream, and again when the stream reopens, as `useProviders` does.
- **Security:** guard dashboard streams, and keep credentials and raw upstream errors out of events.

## Lint rules

Run `bun run lint:design` from the repo root. It checks TS, TSX and CSS under `src/ui` and `src/app`, except declaration files, `src/app/globals.css` and `src/app/elizabeth.css`; the last three rules name their own files. Keep counts at or below each file's allowance per rule in `scripts/ci/design-lint-baseline.txt`.

- **No raw controls outside `src/ui`.** Pages use `Button` / `IconButton` / `Input` / `Select` / `Switch` etc., not `<button>`, `<input>`, `<select>`, `<textarea>`.
- **No raw colors.** Use semantic tokens instead of color literals or Tailwind palette classes.
- **No raw font sizes.** Use [type slots](#type-slots) or a bare token such as `var(--type-body-large-touch-size)` for CSS and inline styles. Avoid arbitrary Tailwind sizes, literal fallbacks, `calc()` and `clamp()`.
- **No raw durations or delays.** Use `--motion-*` tokens for transitions and animations. The check covers Tailwind, CSS, inline styles and recognized motion timers and props.
- **No font smoothing.** Don't use `antialiased`, `subpixel-antialiased` or the `font-smooth` and `font-smoothing` properties, prefixed or not. The check covers all JS, TS and CSS under `src` except declaration files.
- **No fixed sides.** Use [start and end](#right-to-left-languages) for margins, padding, positions, borders, corners and text alignment; the message names the replacement. A shorthand whose left and right differ, such as `margin: 0 4px 0 8px` or `border-radius: 4px 0 0 4px`, counts too. Centring (`left-1/2` with `-translate-x-1/2` on the same element), `ltr:` and `rtl:` classes and safe-area padding pass. The translate must have no variant or the same variants as the `left-1/2`, so `left-1/2 md:-translate-x-1/2` is reported. The check covers classes, inline styles, CSS rules and styles set from code (`el.style.left = …`, `setProperty`, `Object.assign(el.style, …)`, but not `cssText`) under `src/ui` and `src/app`, `.js` pages included, except `src/app/api`, declaration files, `globals.css` and `elizabeth.css`.
- **No hand-made copies of shared components.** The check covers JS, TS and CSS under `src/app`, except `src/app/api`, declaration files, `globals.css` and `elizabeth.css`. Each element or CSS rule with one of these signs counts once:

  | Sign | Use instead |
  | --- | --- |
  | a `dialog` or `alertdialog` role, `<dialog>`, `bg-scrim`, or `fixed inset-0` without `pointer-events-none` | `Dialog` or `ConfirmDialog` |
  | a role that starts with `menu` | `Popover` with `MenuItem` |
  | a `listbox` or `option` role | `Select` or `ModelPicker` |
  | a `tooltip` role | `Tooltip` |
  | an inverse or `-soft` background that floats | a [toast](#toasts), or `Button`'s `inverse` variant |
  | a surface, page, pane, sidebar or white background that floats, or a `Panel` that is `absolute` with a z-index, `top-full` or `bottom-full` | `Popover` for a menu, `Dialog` for a dialog or sheet, `StandingPanel` for details beside a page that stays usable |
  | `bg-accent-soft` for a selected state, such as `aria-selected:`, or set by a condition or a lookup such as `TONES[tone]` on something the reader can pick | `ListRow`, `MenuItem`, `FilterChip` or `Segmented` |

  A background floats when its element is `fixed`, has a large shadow (`shadow-elev`, or `shadow-md` and up), or is `absolute` with a border or rounded corners and a z-index, `top-full` or `bottom-full`. An `absolute inset-0` element floats only with a large shadow. Hover, focus, active and disabled styles don't count. The check reads CSS rules and the class names written on the element or kept in a `const` in the same file. It doesn't read inline styles, or class names returned by a function or kept in another file.

Run Oxlint on changed TypeScript files (for example, `vp lint src/ui`). The `no-restricted-imports` override in `vite.config.ts` bars `@/shared/components` and relative equivalents in these UI and app paths, with file-specific exceptions.
