# Theme guide

Plexus comes with five themes, and you can add your own by editing one file.

| Theme | Kind |
|---|---|
| Light, Fern | Light |
| Dark, Blueprint, Aubergine | Dark |

## Choose a theme

The switch at the top of the dashboard shows it light, dark, or as your system does. That choice belongs to the browser you are in.

Settings > **Appearance** decides which theme is your light one and which is your dark one, for every browser.

## Make your own

In Settings > **Appearance**, press **Edit your own themes**. It opens `custom/themes.yaml` from your [config folder](user-guide.md#where-things-are). A theme needs only the colours you want to change:

```yaml
ocean:
  name: Ocean
  parent: dark
  colours:
    background: "#06202b"
    accent: "#4fd1c5"
```

| Part | Meaning |
|---|---|
| `ocean` | The theme's id: small letters, digits and hyphens, and not the id of a built-in theme |
| `name` | What Settings calls it, up to 40 characters |
| `parent` | A built-in theme: `light`, `fern`, `dark`, `blueprint` or `aubergine`. Your theme takes every colour you leave out from it, and is light or dark as it is. |
| `colours` | The colours to change. `colors` works too. |

Write each colour as `"#rrggbb"` or `"#rgb"`. **Keep the quotes:** without them, YAML treats `#` as the start of a comment.

Save, then pick your theme under **Appearance**. Open pages change at once. If you edit the file outside Plexus, reload the page.

A file can hold as many themes as you like, one after another.

## The colours

| Name | What it is | Where you see it |
|---|---|---|
| `background` | Behind everything | The page itself and the header. |
| `surface` | Bars and quiet blocks | The bar of each board row, the bar along the bottom, group headings on the Sessions screen, and buttons and menus as you point at them. |
| `panel` | Columns | The columns that hold cards, closed rows, the ask box at the bottom of a card's popup, and the menu entry you are pointing at. |
| `card` | Cards and boxes | Cards, popups and dialogs, menus, the Chat panel, the boxes in Settings, text fields and buttons. |
| `text` | Main text | Titles, card text and most icons. |
| `muted` | Quiet text | Dates, counts, column names, help text and the `Next:` line. |
| `line` | Thin lines | Borders of cards, boxes and buttons, and the lines between parts. |
| `control` | Stronger lines | Borders of text fields and tick boxes, borders as you point at a card or button, and the lines that join workers to their orchestrator. |
| `accent` | The main colour | The main button of a dialog, links and reference pills, the chosen tab in Settings, ticked boxes, where a dragged card will land, and your own messages. |
| `accent-text` | Text on `accent` | The label of a main button, and the text of your own messages in a card's popup. |
| `ok` | Good | The `ready` and connected dots, finished results, and added lines in a change. |
| `warning` | Take care | Cards that wait on someone, overdue mail, plugins with trouble, the backup reminder, yolo tags and `Less safe`. |
| `danger` | Wrong | Errors, failed results, cards with a problem, removed lines in a change, and buttons that end or reject something. |
| `info` | Working | The **Working** line on a card while an agent runs, and logs in the storage chart. |
| `focus` | Keyboard position | The outline around what you reach with the keyboard. Left out, it follows `accent`. |
| `attention` | Needs you | The **For your attention** bar when something waits, the flag in the header, the **Needs you** group on Sessions, and the **New answer** mark. |
| `attention-text` | Text on `attention` | The words on that bar and flag. |
| `error` | Needs you: failed | The same bar and flag when something has failed, and error messages at the bottom of the page. |
| `error-text` | Text on `error` | The words on those. |

`background`, `surface`, `panel` and `card` are the layers of the page. Keep them close to each other, and easy to tell apart.

### Their values in the built-in themes

Useful as a starting point, or to see what you inherit:

| Name | Light | Fern | Dark | Blueprint | Aubergine |
|---|---|---|---|---|---|
| `background` | `#f8f8f6` | `#edf3ea` | `#0f1114` | `#0a1f4d` | `#1a1020` |
| `surface` | `#ebebe7` | `#d5e2d0` | `#1b1f25` | `#15336f` | `#2f1e38` |
| `panel` | `#e4e4de` | `#dfe9da` | `#15181d` | `#0e2861` | `#23162a` |
| `card` | `#ffffff` | `#fbfdfa` | `#22272f` | `#1a3d84` | `#38253f` |
| `text` | `#141517` | `#132019` | `#eef1f5` | `#f2f6ff` | `#f8effa` |
| `muted` | `#54585e` | `#465749` | `#a3adbb` | `#b9ccf2` | `#c8b3cf` |
| `line` | `#cfcfc8` | `#b3c5ad` | `#363d49` | `#3a60aa` | `#573d61` |
| `control` | `#7c7f84` | `#6f8272` | `#7d8797` | `#8fa9dc` | `#9d84a6` |
| `accent` | `#1f4fd8` | `#0d5c3b` | `#7aa7ff` | `#8fe0ff` | `#e3a3ff` |
| `accent-text` | `#ffffff` | `#ffffff` | `#081430` | `#04203a` | `#26062f` |
| `ok` | `#17653a` | `#12592f` | `#7fd6a0` | `#9be8b4` | `#9fdcae` |
| `warning` | `#7d4c00` | `#744500` | `#f2bd52` | `#ffc79c` | `#f4c26e` |
| `danger` | `#a81c16` | `#9c1a14` | `#ff9a94` | `#ffb8b2` | `#ffa3a3` |
| `info` | `#0a5f8a` | `#0b5b80` | `#62ccff` | `#8fe6ff` | `#93daff` |
| `focus` | `#1f4fd8` | `#0d5c3b` | `#7aa7ff` | `#8fe0ff` | `#e3a3ff` |
| `attention` | `#f3c14b` | `#e9b949` | `#e8a93c` | `#ffd84d` | `#ff8f9c` |
| `attention-text` | `#1b1300` | `#1b1300` | `#1b1300` | `#1a1400` | `#2c040a` |
| `error` | `#a81c16` | `#9c1a14` | `#ff9a94` | `#ffb8b2` | `#ffa3a3` |
| `error-text` | `#ffffff` | `#ffffff` | `#2a0503` | `#2a0503` | `#2c040a` |

## Keep it readable

Plexus compares each text colour with what it is written on, and wants a contrast of at least 4.5 to 1:

- `text`, `muted`, `accent`, `ok`, `warning`, `danger` and `info` are each checked on `background`, `surface`, `panel` and `card`.
- `accent-text`, `attention-text` and `error-text` are checked on their own backgrounds. If you change `accent`, `attention` or `error` and leave out its text colour, Plexus picks one that can be read.

Anything too faint is listed when you save, and under **Appearance**. The theme still works. So does the rest of a theme with a mistake in it: only the wrong part is left out.

## A full example: Nord

This one sets every colour, using the [Nord](https://www.nordtheme.com/) palette. Nord's own reds and greys are too faint for small text, so the colours marked `*` are lighter or darker versions.

```yaml
nord:
  name: Nord
  parent: dark
  colours:
    background: "#2e3440" # nord0
    panel: "#323947" # * nord0
    surface: "#363d4c" # * nord1
    card: "#3b4252" # nord1
    text: "#eceff4" # nord6
    muted: "#b8c2d3" # * nord4
    line: "#4c566a" # nord3
    control: "#8491aa" # * nord3
    accent: "#88c0d0" # nord8
    accent-text: "#2e3440" # nord0
    focus: "#88c0d0" # nord8
    info: "#8fbcbb" # nord7
    ok: "#a3be8c" # nord14
    warning: "#ebcb8b" # nord13
    danger: "#e59fa6" # * nord11
    attention: "#ebcb8b" # nord13
    attention-text: "#2e3440" # nord0
    error: "#e0848d" # * nord11
    error-text: "#2e3440" # nord0
```
