# Product

## Register

product

## Users

- **The jury and the presenter (primary surface for the event).** Five people watch one projector in a lit hall from 5 to 10 metres while a student runs a three-minute demo. They have never seen the product and nobody explains the interface to them. The presenter must never have to remember what comes next.
- **The worker.** A construction worker on their own phone, outdoors, often with gloves and glare. Starts and ends a shift, sees the dose, shares days with a doctor.
- **The doctor or lawyer.** Opens a QR link on their own phone, years later, with no account and no trust in our server. Needs a verdict and the reasons.
- **The foreman and the employer.** A wall screen with the heat status per team; an admin view with the station, the teams and the "bankruptcy" button.

## Product Purpose

Vouch gives a worker a signed, lifelong record of the noise and heat they were exposed to. The record is theirs, lives in their phone, survives the employer's bankruptcy and can be checked by anyone in a browser. Black Ball is the WBGT station on the site; the badge measures noise on the shoulder.

Success for the event: a person who opens the platform cold understands, without help, what each party does, what happens to a measurement from the sensor to the doctor, and why the result can be trusted. Every step can be run from the platform itself, and every claim on screen is backed by the real data behind it.

## Brand Personality

Evidence: strict, calm, credible. The tone of an official record or a lab protocol, not of a startup landing page. Plain Bulgarian first; the technical term second, for those who want it. It never oversells: what is not proven is said as plainly as what is.

### Voice

- **Plain words first.** One sentence a worker understands; the technical term second, in brackets or under "Под капака".
- **Short.** One idea per sentence. No exclamation marks, no "просто", "лесно", "мощен".
- **One word for one thing:** запис (a packet), ден, печат (a timestamp; "времеви печат" the first time on a screen), отпечатък (a hash), издател, значка, станция, жега (heat; WBGT is its measure), шум, доза, смяна, история, споделяне, проверка.
- **Who is spoken to:** the worker and the presenter as "ти"; the doctor and the employer as "вие".
- **Buttons** are a verb and its object: "Започни смяна", "Сподели с лекар". **Statuses** are a word in capitals, always with their icon.
- **Errors** say what happened and what to do next, and never blame.
- **Limits are stated where they apply:** demo mode, simulators, what is declared and not proven.
- Texts quoted by SPEC §9 (the statuses, the board's phrases, "Печат ✓") stay as the spec has them.

## Anti-references

- Crypto and security clichés: dark background with neon green, padlock icons, "blockchain" glow.
- SaaS landing templates: hero metrics, gradient text, identical feature cards.
- A wizard that fakes progress. Every step shown as done must be done in the real system.
- Medical-app pastel friendliness. This is evidence for a claim, not a wellness tracker.

## Design Principles

1. **Show the real thing.** Every number, hash and status on screen comes from the live system. No mock-ups, no canned animation.
2. **Plain words first, proof one tap away.** One sentence a non-engineer understands, then "под капака" with the actual bytes, hashes and signatures.
3. **The screen says what to do next.** One primary action at a time, derived from the real state, so a cold visitor and a nervous presenter both know the next step.
4. **Say who sees what.** At every step it is visible which party holds which data. Privacy is shown, not claimed.
5. **Honest limits.** Demo mode, simulators and what is not proven are labelled where they apply.

## Accessibility & Inclusion

WCAG 2.1 AA: contrast at least 4.5:1 for text, targets at least 44 px, status is always colour plus icon plus word (SPEC §9.8). Readable from the back of a hall: the projector view uses large type and never relies on colour alone. `prefers-reduced-motion` is respected. Bulgarian and English.
