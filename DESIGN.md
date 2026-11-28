---
name: Vouch
description: A signed, lifelong record of a worker's exposure to noise and heat. The interface is the protocol of a measurement.
colors:
  ink: "#0e0f12"
  paper: "#f6f4ef"
  ember: "#ff5a1f"
  sheet: "#fcfbf8"
  shade: "#ece9e1"
  rule: "#d8d4c9"
  rule-strong: "#8a877f"
  ink-soft: "#55544f"
  ink-faint: "#c9c6bd"
  ok: "#1b6b3a"
  caution: "#f2c200"
  warn: "#b4500a"
  danger: "#b3261e"
  nodata: "#5f5e59"
  ok-wash: "#e5f0e7"
  caution-wash: "#fbf0cc"
  danger-wash: "#fbe9e6"
  caution-ink: "#4a3600"
  danger-ink: "#7a1410"
typography:
  display:
    fontFamily: "Inter Tight, Inter, system-ui, sans-serif"
    fontSize: "2.5rem"
    fontWeight: 760
    lineHeight: 1
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Inter Tight, Inter, system-ui, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 720
    lineHeight: 1.15
    letterSpacing: "-0.012em"
  title:
    fontFamily: "Inter Tight, Inter, system-ui, sans-serif"
    fontSize: "1.3125rem"
    fontWeight: 680
    lineHeight: 1.25
    letterSpacing: "-0.012em"
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "normal"
  label:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 650
    lineHeight: 1.3
    letterSpacing: "0.08em"
  evidence:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.9em"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "normal"
rounded:
  tag: "3px"
  control: "4px"
  sheet: "8px"
spacing:
  s-1: "4px"
  s-2: "8px"
  s-3: "12px"
  s-4: "16px"
  s-5: "24px"
  s-6: "32px"
  s-7: "48px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.control}"
    padding: "8px 16px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "#2a2b30"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "8px 16px"
    height: "44px"
  button-secondary-hover:
    backgroundColor: "{colors.shade}"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.danger-ink}"
    rounded: "{rounded.control}"
    padding: "8px 16px"
    height: "44px"
  field:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "7px 10px"
    height: "44px"
  status-ok:
    backgroundColor: "{colors.ok}"
    textColor: "#ffffff"
    rounded: "{rounded.tag}"
    padding: "2px 9px"
  status-caution:
    backgroundColor: "{colors.caution}"
    textColor: "{colors.ink}"
    rounded: "{rounded.tag}"
    padding: "2px 9px"
  status-danger:
    backgroundColor: "{colors.danger}"
    textColor: "#ffffff"
    rounded: "{rounded.tag}"
    padding: "2px 9px"
  verdict:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sheet}"
    padding: "16px"
  seal:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.evidence}"
    rounded: "2px"
    padding: "1px 7px"
---

# Design System: Vouch

## 1. Overview

**Creative North Star: "The Protocol" (Протоколът)**

Every screen of Vouch is a page of a signed measurement protocol: paper, ink, thin rules, labelled fields, a stamp where something was sealed. The product's whole claim is that a number can be trusted years later, so the interface looks like the thing people already trust for that: a record filled in at the time, in a fixed form, with nothing decorative on it. PRODUCT.md calls the personality "Evidence: strict, calm, credible"; The Protocol is how that looks.

The system is flat and typographic. Structure comes from rules and labels, not from boxes: a section is a black hairline with a small uppercase label under it, like a field group on a form. A frame is used only where the content is itself a document inside the page: a verdict about a day, a record of 130 bytes, the screen of another device. Colour is almost absent. The page is Paper, the writing is Ink, and the only strong colours are the statuses, because the status is the one thing a worker must read in a glance in the sun and a juror must read from the back of a hall.

It rejects, by name, what PRODUCT.md rejects: the crypto look (dark background, neon green, padlocks), the SaaS landing template (hero metrics, gradient text, identical feature cards), pastel wellness-app friendliness, and any wizard that fakes progress. It also rejects the purple "demo" banner and the emoji-as-icon habits of generated interfaces.

**Key Characteristics:**
- Paper and ink. Two neutrals do the work of twenty.
- Rules and labels instead of cards. Frames only for documents within the page.
- Square shapes: 4 px on controls, 8 px on sheets, no pills.
- One accent with one meaning: Ember is "live, now".
- Statuses are the loudest thing on any screen, and always colour + icon + word.
- Evidence (hashes, ids, bytes, times) is set in mono and never abbreviated without a mark.
- Plain words first; the technical layer ("под капака") is one tap away, on a recessed surface.

## 2. Colors

Paper, ink, and one ember: the palette of the logo, with the statuses as the only strong colours.

### Primary
- **Ink** (#0e0f12): text, rules, the primary action, the ball of the mark. The board (a wall display) is Ink with Paper type.
- **Paper** (#f6f4ef): the page. Warm on purpose: it is paper, not a white screen.

### Secondary
- **Ember** (#ff5a1f): "live, now". A small dot where something is happening at this moment: the step that is next, a device that is sending, a shift that is running. Nothing else.

### Tertiary
The statuses (SPEC §9.8). Each always appears with its icon and its word.
- **Confirmed Green** (#1b6b3a): normal, valid, done. Icon ✓.
- **Caution Yellow** (#f2c200): attention. Icon !. Carries Ink text, never white.
- **Notice Orange** (#b4500a): above the upper action value; the frame of a day confirmed with notes. Icon !.
- **Alarm Red** (#b3261e): work and rest regime, invalid, destructive actions. Icon ✕.
- **Stop** (Ink, #0e0f12): stop work. Icon ■.
- **No-data Grey** (#5f5e59): no fresh data. Icon —. Grey is never shown as a good value.
- Washes for notes that carry a status: #e5f0e7, #fbf0cc, #fbe9e6, with text in #4a3600 or #7a1410.

### Neutral
- **Sheet** (#fcfbf8): a sheet lying on the page: fields, frames, the tab bar.
- **Shade** (#ece9e1): recessed surfaces: "под капака", honest notes, the column that holds the phones.
- **Rule** (#d8d4c9): hairlines between rows.
- **Strong Rule** (#8a877f): borders of fields and inactive controls (3:1 on Paper).
- **Soft Ink** (#55544f): secondary text and labels (6.8:1 on Paper).
- **Faint Ink** (#c9c6bd): secondary text on Ink.

### Named Rules
**The Ember Rule.** Ember means "live, now" and nothing else. It is never a button, never a link, never a status, never a decoration. If nothing is happening at this moment, there is no ember on the screen.

**The Status Monopoly Rule.** Green, yellow, orange and red belong to statuses. A chart line, a heading or an illustration may not use them. The byte view's field tints are the one exception, they only group, and its legend names every field.

**The Specimen Rule.** Demo mode has no colour of its own. It is marked like a specimen document: hatched paper, an ink border, the words "ДЕМО: 1 минута = 1 час". Never purple.

## 3. Typography

**Display Font:** Inter Tight (with Inter, system-ui)
**Body Font:** Inter (with system-ui)
**Label/Mono Font:** the device's monospace (ui-monospace, SF Mono, Menlo, Consolas) for evidence

**Character:** The wordmark's own grotesque carries headings and numbers, heavy and compact like a title stamped on a form. Inter does the reading. Mono is reserved for things that are evidence: a hash, a device number, a record number, a time in a timestamp.

Both families are served from our own origin (latin and cyrillic subsets, OFL-1.1) and are in the offline cache.

### Hierarchy
- **Display** (760, 2.5rem to 4rem, line-height 1, tracking -0.035em, tabular figures): the one reading of a screen: the dose, the WBGT. Digits only; the unit is set small beside it.
- **Headline** (720, 1.75rem, 1.15): the title of a page, after the mark.
- **Title** (680, 1.3125rem, 1.25): the lead sentence, the name of a day in a verdict.
- **Body** (400, 1rem = 17 px, 1.5): everything that is read. Lines no longer than 68 to 75 characters.
- **Label** (650, 0.75rem, tracking 0.08em, uppercase): the name of a field or a section, in Soft Ink. Never a sentence.
- **Evidence** (mono, 0.9em): hashes, ids, bytes, exact times.

### Named Rules
**The Cyrillic Tracking Rule.** Headings in Cyrillic are never tracked tighter than -0.018em, and carry a little extra word space. The wordmark's -4.5% is for the five Latin letters of "vouch" only.

**The Evidence Rule.** If a value proves something, it is in mono and complete, or shortened with a visible "…". A value that is only described ("a long code") is not evidence.

**The One Reading Rule.** A screen has at most one Display number. If two numbers compete, one of them is a fact, not a reading.

## 4. Elevation

There are no shadows. Depth is tonal and there are three levels only: Shade (recessed, for the technical layer and for notes), Paper (the page) and Sheet (a document lying on the page). Separation is done with rules: 1 px Rule between rows, 1 px Ink above a section, 2 px Ink under a page head and around a verdict.

### Named Rules
**The Flat Paper Rule.** Nothing floats. No box-shadow, no blur, no glass. A thing that must stand apart gets a frame or a rule.

**The Two Rules Rule.** A 2 px Ink rule means "this is a head or a verdict". Everything else is 1 px. A coloured rule appears only as the full frame of a verdict in its status colour; never as a stripe on one side.

## 5. Components

### Buttons
Ink does, an outline offers, red destroys.
- **Shape:** square corners (4 px), at least 44 px high, label in Inter 600. The label is a verb and its object: "Започни смяна", "Сподели с лекар".
- **Primary:** Ink fill, Paper text. One per screen.
- **Secondary:** transparent with a 1.5 px Ink border.
- **Danger:** a 1.5 px Alarm Red border and dark red text; filled red only for the final, confirmed step.
- **Hover / Focus:** hover goes to Shade (or a lighter ink on the primary); focus is a 3 px Ink outline with a 2 px offset, Paper on Ink surfaces.
- **Disabled:** Strong Rule border and Soft Ink text. Never opacity alone.

### Segmented choices
Two to four options of one decision (language, noise level, which phone) are one control: joined squares with a shared 1.5 px Ink border, the chosen one filled with Ink. Never separate pills.

### Status tags
A square tag (3 px) in the status colour with its icon and word, weight 700. It marks a status among other facts: the noise now, a team in the employer's list.

### Status fields
The status a person must act on is not a tag but a field: the whole block (8 px corners) takes the status colour, the word is set large in the display face with its icon, and what follows from the status sits under it in the same field. A timed regime shows its split in large figures at the right ("10 / 50") and the phase that is running with a thin bar of how far it has run.
- In the wallet: the noise band and the heat regime on "Днес". One field per section, under the reading.
- On the board: every team is a field, as tall as the screen allows. STOP is Ink and the board is Ink, so there the STOP row is turned over (Paper with Ink type): it must be the loudest row, not the quietest.
- A field never holds a button and never nests.

### First run (the wallet before pairing)
Not paragraphs: a drawn path (the badge's numbers go to your phone, a struck-through line to the company), three numbered steps with a drawing each, the site's live WBGT under "Обектът е публичен" (real data, ember dot; when the station is silent it says so), and a three-column "who sees what". Drawings are Ink, one stroke weight on a 48 grid; nothing in them uses a status colour.

### Gauge
A reading against a limit is a bar with the limit drawn on it: 22 px high, a 1.5 px Ink border, filled in the status colour of the reading. Up to the limit the scale ends at the limit. Past it the scale grows and the limit mark moves left, so three times the limit looks like three times. The mark carries its label ("100 %") under the bar.

### Motion
Motion says that something changed, and nothing else.
- A reading moves to its new value (about 0.4 s, ease-out), a gauge and a phase bar slide, a field changes colour (0.32 s). The exact value is always in the page for a screen reader; only the picture moves.
- The seal is pressed on once, when the timestamp arrives while the day is on the screen. A day that was already sealed just has its seal.
- A tab's content fades in (0.2 s). Nothing slides in on load, nothing bounces, nothing loops except the ember dot.
- With reduced motion everything is simply in its final state.

### Sections (what used to be cards)
- **Style:** no box. A 1 px Ink rule on top, then an uppercase Label, then the content.
- **Rows in a list** (the days of a history, shares, the days to choose from): 1 px Rule between them, the whole head of a row is the tap target, and a row that opens carries a chevron at the right.
- **What cannot be undone** (the bankruptcy) stands in its own 1.5 px Alarm Red frame at the end of the page; its button is the only filled red there.
- **Nested cards are not possible** because there are no cards.

### Frames (documents within the page)
- **Verdict:** Sheet background, 8 px corners, a 2 px frame in the status colour (green, orange, red), the status tag at the top right, then the facts as label over value. A red verdict also gets the red wash.
- **Record:** the same frame in Ink around a live record of a device.
- **Device frame:** on the stage the real wallet and the real check page run inside a drawn phone: a 402 pt wide glass with a status bar (the real time), the Dynamic Island and the home indicator, scaled to its column. It is always the live page, never a picture of it. The page receives the phone's bottom safe area as `--safe-bottom`. The frame's own colours (`--device-*`) are a picture of an object and are used nowhere else. The board, a wall screen, keeps a plain thick Ink frame.

### Inputs / Fields
- **Style:** Sheet background, 1.5 px Strong Rule border, 4 px corners, 44 px high, the label above in small bold type.
- **Focus:** the border turns Ink and the 3 px outline appears.
- **Error:** a banner above the form in the danger wash, saying what happened and what to do.

### Navigation
- **Page head:** the mark, the page's name in Headline, the language switch at the right, and a 2 px Ink rule under all of it.
- **Wallet tabs:** a Sheet bar fixed at the bottom with a 1 px Ink rule; four line icons drawn in one stroke weight with a Label under each; the current tab is Ink with a 3 px bar on top.
- **Stage script:** numbered steps in mono (01 to 08); the selected step is an Ink row; a done step shows a green ✓; the next step shows the ember dot.

### Seal (signature component)
A day with an outside timestamp carries a stamp: mono, uppercase, a 1.5 px Ink border, turned by 1.5 degrees, "ПЕЧАТ ✓ FREETSA". A day without one carries the same shape with a dashed border and no turn. The stamp is the only thing in the system that is not perfectly level, because it is the only thing that was pressed on afterwards.

### Under the hood ("Под капака")
A closed disclosure on Shade with a Strong Rule border. Inside: the real bytes with tinted fields and a legend, the Merkle tree of a day, the timestamp's fields, the check list. It never opens by itself.

### Check list
What a process did, one line each: a square mark (✓ green, ✕ red, … dashed while waiting, · not yet), a sentence in plain words, and under it the value that proves it, in mono.

## 6. Do's and Don'ts

### Do:
- **Do** build every screen from Paper (#f6f4ef), Ink (#0e0f12), the neutrals and the statuses. Take every value from `web/src/tokens.css`.
- **Do** show every status as colour + icon + word, and "no data" as grey, never as a good value.
- **Do** use the Ember dot only where something is happening at this moment.
- **Do** separate with rules and labels first; reach for a frame only when the content is a document within the page.
- **Do** write a plain sentence first and put the technical term second, in brackets or under "Под капака".
- **Do** set proofs (hashes, ids, record numbers, exact times) in mono, complete or visibly shortened.
- **Do** say the limits where they apply: demo mode, simulators, what is declared and not proven.
- **Do** keep targets at 44 px or more and text contrast at 4.5:1 or more; the projector view scales its type with the width of the screen.
- **Do** address the worker and the presenter as "ти", the doctor and the employer as "вие", and use one word for one thing: запис, ден, печат, отпечатък, жега, шум, доза, смяна, история.

### Don't:
- **Don't** use the crypto and security clichés: dark background with neon green, padlock icons, "blockchain" glow.
- **Don't** use SaaS landing templates: hero metrics, gradient text, identical feature cards.
- **Don't** build a wizard that fakes progress. Every step shown as done must be done in the real system.
- **Don't** drift into medical-app pastel friendliness. This is evidence for a claim, not a wellness tracker.
- **Don't** use Ember for a button, a link, a heading or a status, and don't use purple or blue anywhere.
- **Don't** add box-shadows, blurs, gradients (the demo hatch is the one pattern), or rounded pills.
- **Don't** use `border-left` or `border-right` wider than 1 px as a coloured stripe. A verdict gets a full frame.
- **Don't** use emoji or symbol characters as icons for navigation. Icons are drawn, one stroke weight. The four status glyphs (✓ ! ✕ ■) are text and are the exception.
- **Don't** put a second Display number on a screen, or two primary buttons.
- **Don't** write em dashes in new copy, exclamation marks, or "просто", "лесно", "мощен". The three board strings quoted by SPEC §9.5 keep their dash.
- **Don't** carry the deck's licence into the product. `/pitch` is the one place where the palette runs at full strength (whole slides in Ink or Ember, status colours as fields, entrance motion), because it is read once, from the back of a hall. It still takes every value from the tokens and still has no gradients or shadows.
- **Don't** stretch, recolour or redraw the logo; the files in `docs/brand/vouch-logo/` are the only source.
