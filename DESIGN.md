---
name: OmniKey
description: An obsidian vault workspace built around the check-in clock.
colors:
  page: "#0B0D10"
  surface: "#12151B"
  line: "#1F242D"
  control-line: "#53616A"
  ink: "#F3EFE8"
  muted: "#BAC0C6"
  accent: "#ACDACB"
  accent-ink: "#10201D"
  clock-field: "#102522"
  clock-line: "#2E5149"
  grace: "#E5B675"
  error: "#F0B5B3"
typography:
  display:
    fontFamily: "Sora, system-ui, sans-serif"
    fontSize: "3.75rem"
    fontWeight: 500
    lineHeight: 1.06
    letterSpacing: "-0.04em"
  body:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.55
rounded:
  control: "6px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.control}"
    height: "44px"
---

## Overview

A vault is an operating surface. Put the next useful action at the same level as the information needed to take it. The check-in dial gives the app its identity; the rest of the workspace uses familiar browser controls and direct language.

## Colors

Use `page` for the canvas and `surface` for forms and summaries that need separation. The dial and beneficiary card share `clock-field` and `clock-line`. Mint identifies signed primary actions, focus, and the selected timing state. Amber is for the grace interval and time-sensitive states; use text and position as well as color to distinguish them.

## Typography

Sora carries page and section titles and the dial’s large elapsed time. Manrope carries prose, controls, and data labels. Use tabular numerals where values change. Reserve monospace for sequence markers and technical values, not explanatory copy.

## Layout

The masthead, primary work area, and footer align to the same measure, up to 1,200px. My Vault pairs the action and clock on desktop and puts the action first on smaller screens. Create Vault keeps the live summary beside the form on wide screens and before it on narrow screens. Claim puts the release status, ticket verification, and note recovery before the share card on phones.

## Elevation & Depth

Surfaces are flat and separated by tonal shifts or hairlines. The wallet status message uses a shadow because it floats above the page. Avoid enclosing one panel in another.

## Shapes

Use the small control radius for buttons, fields, and standalone panels. Use rules for lists and forms. The beneficiary card uses a dashed seam between the public details and share controls.

## Components

- **Masthead:** Three routes with an underlined current item. The wallet remains accessible above the links on narrow screens.
- **Check-in dial:** A read-only SVG reflection of the preview slider’s state. It never changes the actual vault or represents an unconfirmed network event. Stage buttons and the slider remain keyboard-accessible.
- **Sections:** Titles and open rows do most of the work. Disclosure rows are for technical details, wallet activity, and less frequent actions.
- **Feedback:** Give errors a specific recovery action. Keep wallet confirmations visible after a user returns from the wallet. Respect reduced motion.

## Do's and Don'ts

- Do use check-in, grace buffer, beneficiaries, and shares in the main interface.
- Do keep simulation, wallet approval, and network confirmation distinct.
- Don’t place contract addresses or watcher telemetry in the primary task area.
- Don’t include recovery secrets in public links, copies, or shares.
