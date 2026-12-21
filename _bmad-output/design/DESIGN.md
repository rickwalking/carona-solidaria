# Carona Solidária: design system

For the developers of the React Native (Expo) app. Values live in `tokens.json`; this file explains them.
If the two disagree, `tokens.json` wins.

**Status: approved by Pedro on 2026-12-21, look and wording.** This file is the source for the look of the app. Flows,
states and the rest of the copy are in `CS-003.ux-spec.md`. All sizes are in dp. Quoted Portuguese is what the member
reads or hears; in the app it goes through i18n keys.

| Path | What it is |
| --- | --- |
| `tokens.json` | Colours, type, spacing, sizes, motion, accent limits |
| `screens/` | The 14 reference screens, 390 x 844 dp at 2x |
| `system.png` | Every component on one sheet |
| `mobile/src/ui/draw/` | The tile, car, icon and cut-edge generator of the app |
| `mobile/assets/fonts/` | The four fonts and their licences |
| `mobile/src/ui/` | The components of section 5 |

## 1. The idea

**A person is half a figure. A confirmed ride joins two halves.** The figures come from Portuguese-Brazilian wall
tiles (azulejo), cut like lino. The second symbol is a **car seen from above**, which shows two facts: which way it
travels and which seats are free.

Each symbol answers one question:

| Symbol | Question it answers | Where |
| --- | --- | --- |
| Two halves | With whom, and is it settled? | Requests, invitations, confirmed rides |
| Car | Which way, and how many seats? | Offers, seat counters |
| Whole figure | Which event? | Event list, event header, church on the map |

## 2. Colour

### Tokens

| Token | Light | Dark | Job |
| --- | --- | --- | --- |
| `text` | #161616 | #F2F2F2 | Text, lines, icons, car body, figures |
| `page` | #FDFDFD | #161616 | Page, free seats, gouges |
| `header` | #BCD1E4 | #161616 | Header field |
| `onHeader` | #161616 | #F2F2F2 | Text and figures on the header |
| `action` | #161616 | #F2F2F2 | Main action |
| `onAction` | #FDFDFD | #161616 | Text on the main action |
| `you` | #BCD1E4 | #BCD1E4 | You (see below) |
| `onYou` | #161616 | #161616 | Text and figures on `you` |
| `other` | #FDFDFD | #161616 | Ground of the other person's half |
| `onOther` | #161616 | #F2F2F2 | Figure and name on that half |
| `seam` | #FDFDFD | transparent | Line where two halves meet |
| `mapBlock` | #E4E7EA | #24272A | Map: city blocks |
| `mapRoad` | #FDFDFD | #3A3E42 | Map: streets |
| `mapNature` | #D0D5DA | #1C1F22 | Map: water and parks |

### Contrast (WCAG 2 ratio, calculated)

| Pair | Ratio |
| --- | --- |
| Light: text on page; onAction on action | 17.8 |
| Light: text on header; both modes: onYou on you | 11.5 |
| Dark: text on page; onAction on action | 16.2 |
| Light: text on mapBlock / mapNature | 14.6 / 12.3 |
| Dark: text on mapBlock / mapRoad / mapNature | 13.4 / 9.6 / 14.8 |
| **Light: blue on page** | **1.5** |

Blue on white is too weak to carry meaning. Never use blue for text, icons, lines or borders on the page.
Blue is always a surface with black on it.

### Blue has two jobs

1. **Header: where you are.** One field per screen, at the top. In dark mode the header has the page colour and is
   closed by a carved white line.
2. **You.** Your half, your seat, your region on the map, the option you chose, an event you have a ride for.

If a blue surface fits neither line, it must not be blue. Free seats, other people, links, notices, badges and main
actions are never blue.

**Chosen is never shown by colour alone.**

"Black line" in this file means a line in the `text` colour; it is light in dark mode.

| Element | Blue, plus |
| --- | --- |
| Filter, period, route option | Check mark and black line below |
| Tab | Bold label and black line above |
| Event you go to | The words "Você vai de carona" |
| Your seat | A person sitting in it |
| Your region | The label "Sua região" |

There is no red or green. Errors and destructive actions use words and shape.

## 3. Type

| Token | Font | Weight | Size / line | Tracking | Largest scale | Use |
| --- | --- | --- | --- | --- | --- | --- |
| `number` | Piazzolla | 900 | 44 / 44 | -0.02 em | 1.5 | Day of the month, app name |
| `title` | Piazzolla | 900 | 32 / 36 | -0.005 em | 1.75 | Screen or event title, time, counter value |
| `head` | Piazzolla | 800 | 24 / 28 | 0 | 2 | Section, name in a list, main action |
| `strong` | Alegreya Sans | 800 | 18 / 24 | 0 | 2 | Key facts, secondary action |
| `body` | Alegreya Sans | 500 | 18 / 24 | 0 | 2 | Everything else |

18 is the smallest size. Do not add a caption style. React Native takes `letterSpacing` in dp, so multiply the em
value by the size: `number` is -0.88 and `title` is -0.16.

Use lining figures (`fontVariant: ['lining-nums']`), plus `tabular-nums` for `number`.

**Ship these four files** (about 1.06 MB before subsetting):

- `Piazzolla-ExtraBold.ttf` (800), `Piazzolla-Black.ttf` (900)
- `AlegreyaSans-Medium.ttf` (500), `AlegreyaSans-ExtraBold.ttf` (800)

Register each file as its own family and do not also set `fontWeight`; otherwise Android may draw a false bold.
The Piazzolla files are static cuts of the variable font at optical size 30. All four contain every pt-BR letter.
Both families use the SIL Open Font License 1.1: ship the `OFL-*.txt` files and list them on the licences screen.
Google Sans is not one of our fonts: do not ship it. The Google button comes from Google (section 11).

## 4. Space, size and shape

- Spacing: 4, 8, 12, 20, 32, 48. Screen margin: 20.
- Touch target: at least 48 x 48, at least 8 apart. Tab bar items may sit closer because each is full height.
- Heights: main action 56, crossroads sign 72, tab bar 88 including the safe area in the pictures. In the app, use
  64 for the items plus the real bottom inset.
- Lines: 2.5 between rows, 5 under a field or secondary action, 3 for focus.
- Edges are **cut by hand**: slightly uneven, straight between cuts. No corner radius, shadow, gradient or blur.
- Generate each cut shape at its real size with `slabPath`, `blockPath` or `rule`. Do not stretch an SVG in both
  directions. The seed is fixed text per component, so an edge never changes between renders.
- Fields and lists have no box. Group with space, a line and a heading.

## 5. Components

States that apply everywhere:

| State | Look |
| --- | --- |
| Pressed | A carved line inside the shape, 100 ms. For a row or a line action, the line below thickens to 5 (7 if already 5) |
| Focus (keyboard, switch control) | A 3 dp line in `text` colour, 4 dp outside the element |
| Disabled | Outline only, no ink. Text keeps full contrast. Say in words why, next to it |
| Loading | See each component. No spinner and no grey skeleton blocks |

| Component | Normal | Selected | Disabled | Error | Loading |
| --- | --- | --- | --- | --- | --- |
| **Signpost** (main action, one per decision) | Black slab, right end cut to a point | n/a | 1.5 outline | Stays active; bold sentence above it | The tip comes loose, label becomes "Enviando"; ignore further taps |
| **Crossroads** (S-31) | Two arms of equal size, pointing apart | n/a | Hide both when the event is over and say so | n/a | n/a |
| **Line action** (secondary) | Bold word on a 5 line; 2.5 line and medium weight for quiet or destructive ones | n/a | Remove it | Bold sentence below | Word becomes "Enviando" |
| **Filter / period** | Icon and word | Blue, check, black line | Remove it | n/a | List below shows "Carregando" |
| **Route option** | Arrow, name, explanation | Blue, check, black line | No ink, with the reason: "Marcos só oferece ida" | Bold sentence below the group | n/a |
| **Counter** | Two black keys, value between | n/a | At the limit the key becomes an outlined bar | Bold sentence below | n/a |
| **Field** | Value on a 5 line, heading above, help below | Focus: line becomes 7 | Value with no line | Line breaks in two, bold sentence below; focus moves to it | "Carregando" as value |
| **Event row** | Day, week strokes, name, figure, tip | Blue figure and "Você vai de carona" | Past events move to "Anteriores" | n/a | First load: "Carregando eventos" |
| **Ride row** | Name, time and seats, route and distance, car, tip | n/a | Full: car shows all seats taken, text "Sem lugares", no tip | n/a | "Carregando caronas" |
| **Notice** | Small pair or your half, with the text; always directly above its button | n/a | n/a | n/a | n/a |
| **Continue bar** (S-34, S-35) | Names the next part; tip points down | n/a | Goes away once that part is on screen | n/a | n/a |
| **Map region** | Circle, 2.5 ring, name plate | 6 ring and black name plate | n/a | Map fails: show the list | List stays usable |
| **Tab bar** | Figure and word | Blue, bold, line above | n/a | n/a | n/a |

Rules that a table cannot hold:

- **Week strokes** run Monday to Sunday. The long stroke is the event's day. They are decoration for the screen reader.
- **Small signposts in S-40** ("Responder") are labels inside a row. The whole row is the touch target.
- **Continue bar** scrolls; it does not submit or validate. The real button comes after the notice at the end, so a
  member cannot confirm without passing it. Hide the bar with a screen reader on, where the reading order does the job.

### The pair

| Situation | Drawing | Words |
| --- | --- | --- |
| You asked | Your half, gap, empty outline | "Aguardando motorista" |
| You were invited | Empty outline, gap, their half | "Convite de Paulo" |
| About to confirm | Two halves, 8 gap | The notice |
| Confirmed | Two halves closed | "Confirmada" |
| Finished | Whole outline, no ink | "Concluída" |
| Cancelled | Two halves in swapped places, back to back | "Cancelada" |

**Your half is always on the left, on blue. The other person is on the right, on the page colour**, whether you
drive or ride. The words always come with the drawing.

### The car

- Points up for ida, down for volta. For ida e volta, a U-turn track runs around it.
- Always the same car. It does not show the real model or colour; those are private until the ride is confirmed.
- White seat: free. Person: taken. Blue seat: yours. Seats that are not offered are not drawn.
- The driver always sits in the front left seat, with a steering wheel.
- Drawn for up to 4 offered seats. For more, show the car with 4 and let the text give the number.
- The seat positions say how many, not who sits where.

### Tab bar

Shown only on the four root screens: Eventos, Minhas caronas, Avisos, Perfil. Every screen opened from them has
"Voltar" and no tab bar. Sign-in and waiting for approval have neither.

### Map

- Other people and you are **regions, never points**. Do not add a dot, pin or half-figure in the centre: it would
  suggest an exact place.
- Draw the circle at 52 dp or at its true size on the ground, whichever is larger. The touch area is never below 48.
- When two regions overlap, a tap opens a short list of the names.
- Use a pin only for the exact meeting point after acceptance (S-41).
- The list is the equal alternative. "Ver em lista" is always available.
- For Google Maps, build the style JSON from the three map tokens, and hide shops and transit. Keep Google's logo
  and attribution visible.

## 6. Screen readers (TalkBack and VoiceOver)

| Element | Role | Spoken text |
| --- | --- | --- |
| Car, someone else's | image | "Carro de Marcos, ida e volta. Seu lugar é na frente. 3 lugares livres." |
| Car, yours | image | "Seu carro, ida e volta. 1 de 4 lugares ocupados." |
| Car in a ride row | hidden | The row already says it |
| Ride row | button | "Marcos, ida e volta, sai às 8 e 15, a cerca de 2 quilômetros de você, 4 lugares livres." |
| Event row | button | "Reunião de oração, quarta-feira, 6 de janeiro, 19 e 30, Igreja Exemplo. Você vai de carona." |
| Closed pair | image | "Sua metade e a metade de Marcos formam uma figura. Carona confirmada." |
| Open pair | image | "Sua metade espera a outra. Aguardando motorista." |
| Tile next to a name | hidden | The name is enough |
| Figure in a header | hidden | |
| Counter | adjustable | "Adultos, 1. Mínimo." Up and down change the value; announce the car's new count |
| Filter, route option | radio | "Ida e volta, os dois trajetos, selecionado, 3 de 3" |
| Tab | tab | "Minhas caronas, 2 para responder, selecionada" |
| Map region | button | "Marcos, região a cerca de 2 quilômetros de você" |
| Signpost while sending | button, busy | "Enviando" |

- Never describe the pattern ("flower with beads"). It means nothing to someone who cannot see it.
- Never read "~". Say "cerca de".
- Name the direction in words; an arrow alone is not enough.
- Announce the change to "Confirmada" once, politely. Do not move the focus.
- Group each row into one element, then offer its secondary actions as accessibility actions.

## 7. The tile of a person

The tile is a **number from 0 to 167**, a pure function of the opaque member id (a UUID). Same member, same tile, on
every phone, with nothing to store.

**The server computes it and sends only the number** (`tile`, an integer) with every person shown to somebody else. The
phone never needs the member id of another person to draw them, so no id is added to the API for the tile. The
member's own tile uses the same number, from the API or computed on the phone from their own id with the function
below; both give the same result.

- **Never** use a name, e-mail, phone, church or location as the seed.
- Do not log the id or the number, and do not send either to analytics.
- Draw it on the phone. There is no image to store or upload.
- The tile helps people recognise each other. It **does not identify** anyone: there are 168 variants. In a group of
  8, the chance that two people share one is about 16%; in a group of 16, about 52%. Always show the name with it.

Steps (32-bit unsigned arithmetic; the id is the lowercase UUID with hyphens):

```js
let h = 2166136261;                                   // FNV-1a
for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
h = (h ^ (h >>> 15)) >>> 0;
const v      = h % 168;
const cut    = CUTS[v % 7];                           // outline
const band   = BANDS[Math.floor(v / 7) % 6];          // carved ring
const centre = CENTRES[Math.floor(v / 42)];           // middle
```

The lists and their order are in `tokens.json` under `tile`. **Changing the order changes everyone's tile**, and the
server and the app must keep the same function: both test the vectors below.

One quarter is drawn from `cut`, `band` and `centre`; the half is that quarter plus its mirror image. All outlines
meet the joint at 0.86 of the radius, so any two halves join. The slight wobble uses the number as text for its seeds:
`v + 'a'` and `v + 'b'` (for 66: `66a` and `66b`). The right half is mirrored. See `mobile/src/ui/draw/tile.ts`.

Test vectors:

| id | h | v | cut | band | centre |
| --- | --- | --- | --- | --- | --- |
| `00000000-0000-4000-8000-000000000001` | 3480331074 | 66 | oitavada | raios | anel |
| `00000000-0000-4000-8000-000000000002` | 3463553263 | 79 | placa | aro | anel |
| `3f2504e0-4f89-41d3-9a0c-0305e82c3301` | 3905277369 | 105 | arco | raios | duplo |

The reference screens use first names as seeds because the people are fictional, so their tiles differ from the
app's. Never do that in the app.

**Performance:** cache the paths by number and detail level. Below 24 dp the corners are left out; below 60 dp so are the small
ridges.

## 8. Text at 200%

Test at 100, 150 and 200%. Scale limits are in the type table (`maxFontSizeMultiplier`). Tab labels stop at 1.5.

- Heights in the pictures are **minimum** heights. Nothing with text has a fixed height.
- **Above 150%:** route options and filters become a vertical list, one per line. The crossroads sign stacks, with
  "Preciso de carona" first. Two actions on one line stack, main action first.
- Ride and event rows stack: name, time, seats, route. The car stays on the right while the text has at least
  200 dp; after that it goes below.
- Header figures shrink to 72 dp, then disappear. Text never runs under a figure.
- S-45: the names go below the pair.
- Line heights scale with the text. Never cut a name, time, place or notice with an ellipsis.
- Icons next to text scale with it, up to 1.5.

## 9. Motion

| Moment | What moves | Time |
| --- | --- | --- |
| Press | Carved line appears | 100 ms |
| Ride confirmed | The halves slide together, once | 280 ms |
| Map sheet, Continue | Slides or scrolls | 220 ms |
| Counter | A person appears in the next seat (opacity) | 100 ms |

Easing: `cubic-bezier(0.22, 1, 0.36, 1)`. No bounce, no loop, nothing moves on entry.
**Reduce motion on:** nothing slides or scrolls by animation. Only opacity changes, in 100 ms, and Continue jumps.

## 10. What a church can configure

| Setting | Where it shows | Rule |
| --- | --- | --- |
| Name | Event place, map label, profile, waiting screen contact | From `/config`. Never in code. Allow two lines |
| Logo | Profile and "about" only | Shown as supplied on the page colour, up to 96 x 48. It does not replace the app mark |
| Accent | `header` and `you` in light, `you` in dark | Must pass the check below |

"Igreja Exemplo" in the pictures is a placeholder. S-10 shows the app's name because the church is not known before
sign-in. Everything else is fixed: black, white, fonts, tiles, car.

### Accent check

This replaces the `deriveAccent` rule of the UX spec, which was made for a dark accent with light text on it.

A valid accent is a **light surface colour**. It needs both:

- at least **7:1** against #161616, because black text sits on it;
- at least **1.25:1** against #FDFDFD, so that the header is still visible.

1. If the colour passes, use it.
2. If it is too dark, raise only its OKLCH lightness, in steps of 0.01, reducing chroma to stay in sRGB, until it
   reaches 7:1.
3. If it is too pale, lower the lightness the same way until it reaches 1.25:1.
4. If the value is not a valid hex or no step passes, use #BCD1E4 and record `config-accent-rejected` without
   personal data.

| Accent | On #161616 | On #FDFDFD | Result |
| --- | --- | --- | --- |
| #BCD1E4 (default) | 11.5 | 1.54 | Use |
| #F2C230 gold | 10.8 | 1.65 | Use |
| #C9B6E4 lilac | 9.7 | 1.83 | Use |
| #1E4E8C navy | 2.2 | 8.18 | Lighten |
| #B3261E red | 2.8 | 6.43 | Lighten; becomes pink, so show the church a preview |
| #FFF4C2 cream | 16.4 | 1.09 | Darken |

Do the check on the server when the setting is saved, and again on the phone. The accent never colours text, lines,
the main action, the map or the Google button. The map greys are almost neutral and work with any accent.

## 11. Google sign-in button

S-10 follows Google's rules instead of our button shape. Do not recut, recolour or restyle it.

Source: [Sign in with Google Branding Guidelines](https://developers.google.com/identity/branding-guidelines),
page marked "Last updated 2026-07-07 UTC", read on 2026-12-21.

> "Following these guidelines on displaying the Sign in with Google button is required for app verification."

> Light theme: "Fill: #FFFFFF", "Stroke: #747775 | 1px | inside", "Font: #1F1F1F | Google Sans Medium | 14/20"

> "you can't change the size or color of the Google 'G' logo. It must be the standard color version (the standard
> color gradient super G logo) and appear on a white background"

> "You can scale the button as needed ... but you must preserve the aspect ratio"

> "Localization of this text ... is permitted and encouraged"

- The S-10 picture draws the light rectangular button for Android, all of it scaled 1.4 times: 56 high, padding 16.8 /
  14 / 16.8, radius 5.6, text 19.6 / 28.
- The app uses the button component of Google's SDK, which follows changes in the rules.
- iOS uses other padding (16 / 12 / 16 at normal size). Dark theme: fill #131314, stroke #8E918F, text #E3E3E3.
- Google must be at least as prominent as any other sign-in option. The approved S-10 shows only Google. When the
  Apple button is added, give both the same size and check Apple's current rules; they were not checked here.
- Read the page again before release.

## 12. Rules that keep it from looking generic

1. No cards. No box around a group; use space, a line or a heading.
2. No rounded corners, pills or circles behind icons. The Google button and map regions are the only exceptions.
3. No shadows, gradients, glass, glow or blur.
4. No purple-blue palette and no extra accent. New meaning needs words or shape, not a new colour.
5. No stock icon set next to the cut icons. Draw a missing icon with the same knife: straight cuts, uneven width.
6. No emoji or stock illustration.
7. No avatar circles with initials. A person is a half figure and a name.
8. No small grey text. Nothing below 18 and no faded black; use weight for hierarchy.
9. No small capitals or label above a title.
10. No rows of equal tiles with icon, title and sentence.
11. No big number with a small label under it as decoration.
12. No badge or status pill. Write the status in bold.
13. No coloured stripe on the side of a row.
14. Do not centre long text. Align left; one figure may run off the edge.
15. One main action per decision. The only pair of equals is the crossroads.
16. No decorative tiles or repeated pattern backgrounds. Every figure is a person, an event or the app.
17. No bounce, entry animation or confetti.
18. Plain, short Portuguese. Say what happens next. No exclamation marks, slogans or "Ops!".

## 13. Copy that changed with this design

Approved by Pedro on 2026-12-21. `CS-003.ux-spec.md` has the same wording.

| Screen | Before | Now |
| --- | --- | --- |
| S-10 | "Igreja Exemplo" as title | "Carona Solidária" |
| S-34 | "Perto da sua região" | "No ponto que você salvou" |
| S-34 | (nothing) | "Até o motorista aceitar, ele só vê a sua região." |
| S-34 | (nothing) | "Continue: onde você vai esperar" |
| S-35 | (nothing) | "Continue: seu carro e observações" |
| S-35, preview | "a ~2 km" | Removed |
| S-35, preview map | (nothing) | "Sua região" |

The texts for states that no screen shows ("Enviando", "Sem lugares", "Carregando", the error sentences and the
screen-reader texts) are approved with it.

## 14. Known limits

- The reference pictures are drawings, not screenshots of the app. The design was not tested with members yet.
- 200% text is one sample on `system.png`; the rest of section 8 is a rule, not a tested layout.
- The map is a drawing, not Google Maps.
- Only S-30 and S-45 were drawn in dark mode.
- No picture shows a consent row, an empty state or a message at the top of a screen. The UX spec (section 5) builds
  them from the parts of this file.
- The left arm of the crossroads sign could be read as "back". Watch for it in the first user test.
